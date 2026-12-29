package server

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/spinframework/dash/internal/config"
	"github.com/spinframework/dash/internal/db"
)

// sqliteBrowser accepts manifest labels only. Paths come from the runtime
// configuration used to start Spin, never from HTTP requests.
type sqliteBrowser struct {
	dir   string
	paths map[string]string
	cfg   *config.AppConfig
	mu    *sync.RWMutex
}

type sqliteFile struct {
	Path       string    `json:"path"`
	SizeBytes  int64     `json:"sizeBytes"`
	ModifiedAt time.Time `json:"modifiedAt"`
}

// Read current bindings on each request so manifest edits take effect without
// holding the configuration lock during file access or query execution.
func (b sqliteBrowser) bindings() map[string]string {
	b.mu.RLock()
	defer b.mu.RUnlock()
	paths := make(map[string]string)
	for _, component := range b.cfg.Components {
		for _, label := range component.SQLiteDatabases {
			if path := b.paths[label]; label != "" && path != "" {
				paths[label] = path
			}
		}
	}
	return paths
}

func (b sqliteBrowser) file(path string) (sqliteFile, error) {
	stat, err := os.Lstat(path)
	if err != nil {
		return sqliteFile{}, err
	}
	if !stat.Mode().IsRegular() {
		return sqliteFile{}, fmt.Errorf("database must be a regular file")
	}
	if rel, err := filepath.Rel(b.dir, path); err == nil && filepath.IsLocal(rel) {
		path = rel
	}
	return sqliteFile{Path: path, SizeBytes: stat.Size(), ModifiedAt: stat.ModTime()}, nil
}

func (b sqliteBrowser) list(w http.ResponseWriter, _ *http.Request) {
	files := make(map[string]sqliteFile)
	for label, path := range b.bindings() {
		if file, err := b.file(path); err == nil {
			files[label] = file
		}
	}
	jsonOK(w, files)
}

func (b sqliteBrowser) open(label string) (*db.SQLiteDB, sqliteFile, error) {
	path, ok := b.bindings()[label]
	if !ok {
		return nil, sqliteFile{}, fmt.Errorf("no local database for label %q", label)
	}
	file, err := b.file(path)
	if err != nil {
		return nil, sqliteFile{}, err
	}
	conn, err := db.OpenSQLiteReadOnly(path)
	return conn, file, err
}

type sqliteTable struct {
	Name string `json:"name"`
	// -1 when the table can be listed but the count was unavailable.
	RowCount    int64           `json:"rowCount"`
	Columns     []db.ColumnInfo `json:"columns,omitempty"`
	ForeignKeys []db.ForeignKey `json:"foreignKeys"`
}

func (b sqliteBrowser) tables(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	if len(q) != 1 || len(q["label"]) != 1 || q.Get("label") == "" {
		jsonErr(w, http.StatusBadRequest, "specify a database label")
		return
	}
	conn, file, err := b.open(q.Get("label"))
	if err != nil {
		jsonErr(w, http.StatusNotFound, err.Error())
		return
	}
	defer func() { _ = conn.Close() }()

	names, err := conn.Tables()
	if err != nil {
		jsonErr(w, http.StatusNotFound, err.Error())
		return
	}
	tables := make([]sqliteTable, 0, len(names))
	for _, name := range names {
		table := sqliteTable{Name: name, RowCount: -1}
		count := fmt.Sprintf(`SELECT COUNT(*) FROM "%s"`, strings.ReplaceAll(name, `"`, `""`))
		if res, err := conn.Query(count); err == nil && len(res.Rows) == 1 && len(res.Rows[0]) == 1 {
			if n, ok := res.Rows[0][0].(int64); ok {
				table.RowCount = n
			}
		}
		// Metadata can be unavailable for an otherwise readable table.
		table.Columns, _ = conn.TableColumns(name)
		table.ForeignKeys, _ = conn.TableForeignKeys(name)
		tables = append(tables, table)
	}
	jsonOK(w, map[string]any{"db": file, "tables": tables})
}

// Tag only integers a JavaScript client cannot safely decode as numbers.
// The tag distinguishes the exact decimal value from SQLite TEXT.
type sqliteInteger struct {
	Type  string `json:"$type"`
	Value int64  `json:"value,string"`
}

func (b sqliteBrowser) query(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Label         string `json:"label"`
		SQL           string `json:"sql"`
		ExactIntegers bool   `json:"exactIntegers"`
		ColumnInfo    bool   `json:"columnInfo"`
	}
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&body); err != nil || body.Label == "" || body.SQL == "" {
		jsonErr(w, http.StatusBadRequest, "expected a database label and SQL query")
		return
	}
	conn, _, err := b.open(body.Label)
	if err != nil {
		jsonErr(w, http.StatusBadRequest, err.Error())
		return
	}
	defer func() { _ = conn.Close() }()

	run := conn.QueryLimited
	if body.ColumnInfo {
		run = conn.QueryGrid
	}
	// Read one extra row to distinguish an exact fit from a truncated result.
	const maxRows = 500
	result, err := run(body.SQL, maxRows+1)
	if err != nil {
		jsonErr(w, http.StatusBadRequest, err.Error())
		return
	}
	truncated := len(result.Rows) > maxRows
	if truncated {
		result.Rows = result.Rows[:maxRows]
	}
	if body.ExactIntegers {
		const maxSafe = 1<<53 - 1
		for _, row := range result.Rows {
			for i, cell := range row {
				if n, ok := cell.(int64); ok && (n < -maxSafe || n > maxSafe) {
					row[i] = sqliteInteger{Type: "integer", Value: n}
				}
			}
		}
	}
	jsonOK(w, struct {
		*db.QueryResult
		Truncated bool `json:"truncated,omitempty"`
	}{result, truncated})
}
