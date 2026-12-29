package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/spinframework/dash/internal/config"
	"github.com/spinframework/dash/internal/db"
)

func sqliteFixture(t *testing.T) (*http.ServeMux, *config.AppConfig) {
	t.Helper()
	dir := t.TempDir()
	path := filepath.Join(dir, "orders.db")
	conn, err := db.OpenSQLite(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	if _, err := conn.Exec(`CREATE TABLE data (key TEXT PRIMARY KEY, value TEXT);
        INSERT INTO data VALUES ('value', 'hello');`); err != nil {
		t.Fatal(err)
	}
	cfg := &config.AppConfig{Dir: dir, Components: []config.ComponentInfo{{ID: "api", SQLiteDatabases: []string{"default", "missing", "link"}}}}
	mux, err := New(Options{
		Dir: dir, Cfg: cfg, Hub: NewHub(),
		SQLiteFiles: map[string]string{
			"default": path, "unbound": path, "missing": filepath.Join(dir, "missing.db"),
			"link": filepath.Join(dir, "link.db"),
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	return mux, cfg
}

func sqliteRequest(t *testing.T, mux *http.ServeMux, method, url, body string, status int) []byte {
	t.Helper()
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(method, url, strings.NewReader(body)))
	if rec.Code != status {
		t.Fatalf("%s %s: got %d, want %d: %s", method, url, rec.Code, status, rec.Body)
	}
	return rec.Body.Bytes()
}

func TestSQLiteBrowser(t *testing.T) {
	mux, cfg := sqliteFixture(t)
	list := func() map[string]sqliteFile {
		t.Helper()
		var files map[string]sqliteFile
		if err := json.Unmarshal(sqliteRequest(t, mux, "GET", "/api/sqlite", "", 200), &files); err != nil {
			t.Fatal(err)
		}
		return files
	}
	if files := list(); len(files) != 1 || files["default"].Path != "orders.db" {
		t.Fatalf("files: %+v", files)
	}
	var data struct {
		DB     sqliteFile
		Tables []sqliteTable
	}
	if err := json.Unmarshal(sqliteRequest(t, mux, "GET", "/api/sqlite/db?label=default", "", 200), &data); err != nil {
		t.Fatal(err)
	}
	if data.DB.Path != "orders.db" || len(data.Tables) != 1 || data.Tables[0].Name != "data" || data.Tables[0].RowCount != 1 || !data.Tables[0].Columns[0].PK {
		t.Fatalf("schema: %+v", data)
	}
	for _, query := range []string{"", "?label=default&label=unbound", "?path=orders.db", "?label=default&path=orders.db"} {
		sqliteRequest(t, mux, "GET", "/api/sqlite/db"+query, "", 400)
	}
	for _, label := range []string{"missing", "unbound", "orders.db"} {
		sqliteRequest(t, mux, "GET", "/api/sqlite/db?label="+label, "", 404)
	}
	for _, body := range []string{
		`{"label":"default","sql":"DELETE FROM data"}`,
		`{"label":"default","sql":"SELECT 1; SELECT 2"}`,
		`{"label":"unbound","sql":"SELECT 1"}`,
		`{"label":"default","sql":"SELECT 1","path":"orders.db"}`,
		`{"label":"missing","sql":"SELECT 1"}`,
	} {
		sqliteRequest(t, mux, "POST", "/api/sqlite/query", body, 400)
	}
	if _, err := os.Stat(filepath.Join(cfg.Dir, "missing.db")); !os.IsNotExist(err) {
		t.Fatal("missing database created")
	}
	cfg.Components[0].SQLiteDatabases = nil
	if len(list()) != 0 {
		t.Fatal("removed label still listed")
	}
	sqliteRequest(t, mux, "POST", "/api/sqlite/query", `{"label":"default","sql":"SELECT 1"}`, 400)
}

func TestSQLiteBrowserIgnoresSymlinks(t *testing.T) {
	mux, cfg := sqliteFixture(t)
	if err := os.Symlink(filepath.Join(cfg.Dir, "orders.db"), filepath.Join(cfg.Dir, "link.db")); err != nil {
		t.Skip(err)
	}
	sqliteRequest(t, mux, "GET", "/api/sqlite/db?label=link", "", 404)
	sqliteRequest(t, mux, "POST", "/api/sqlite/query", `{"label":"link","sql":"SELECT 1"}`, 400)
}

func TestSQLiteQueryGrid(t *testing.T) {
	mux, _ := sqliteFixture(t)
	for _, option := range []string{"", `"columnInfo":true,`} {
		var result struct{ ColumnInfo []db.QueryColumn }
		body := `{` + option + `"label":"default","sql":"SELECT key AS other, length(value) AS key FROM data"}`
		if err := json.Unmarshal(sqliteRequest(t, mux, "POST", "/api/sqlite/query", body, 200), &result); err != nil {
			t.Fatal(err)
		}
		var want []db.QueryColumn
		if option != "" {
			want = []db.QueryColumn{{Table: "data", Column: "key", Type: "TEXT"}, {}}
		}
		if !slices.Equal(result.ColumnInfo, want) {
			t.Errorf("columnInfo: %+v", result.ColumnInfo)
		}
	}
	body := `{"label":"default","sql":"WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i < 501) SELECT i FROM n"}`
	var result struct {
		Rows      [][]int
		Truncated bool
	}
	if err := json.Unmarshal(sqliteRequest(t, mux, "POST", "/api/sqlite/query", body, 200), &result); err != nil {
		t.Fatal(err)
	}
	if !result.Truncated || len(result.Rows) != 500 {
		t.Fatalf("got %d rows, truncated=%t", len(result.Rows), result.Truncated)
	}
}

func TestSQLiteExactIntegersOptIn(t *testing.T) {
	mux, _ := sqliteFixture(t)
	const sql = `"sql":"SELECT 9007199254740991, -9007199254740991, 9007199254740992, -9007199254740993, ` +
		`9223372036854775807, -9223372036854775808, '9223372036854775807'"`
	const numeric = `[[9007199254740991,-9007199254740991,9007199254740992,-9007199254740993,` +
		`9223372036854775807,-9223372036854775808,"9223372036854775807"]]`
	const exact = `[[9007199254740991,-9007199254740991,` +
		`{"$type":"integer","value":"9007199254740992"},{"$type":"integer","value":"-9007199254740993"},` +
		`{"$type":"integer","value":"9223372036854775807"},{"$type":"integer","value":"-9223372036854775808"},` +
		`"9223372036854775807"]]`
	for option, want := range map[string]string{"": numeric, `"exactIntegers":true,`: exact} {
		body := `{"label":"default",` + option + sql + `}`
		var result struct{ Rows json.RawMessage }
		data := sqliteRequest(t, mux, "POST", "/api/sqlite/query", body, 200)
		if err := json.Unmarshal(data, &result); err != nil || string(result.Rows) != want {
			t.Errorf("%s: %s (%v)", option, data, err)
		}
	}
}
