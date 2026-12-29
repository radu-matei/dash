package db

import (
	"context"
	"database/sql"
	"encoding/hex"
	"fmt"
	"net/url"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"

	_ "modernc.org/sqlite"
)

// SQLiteDB wraps a connection to a Spin SQLite database file.
type SQLiteDB struct {
	db           *sql.DB
	readOnly     bool
	readOnlyURI  string
	queryTimeout time.Duration
}

// OpenSQLite opens the Spin SQLite database at the given path with a busy
// timeout to ride out locking conflicts with the running spin process.
// The journal mode is left as the owning process set it — the dashboard has no
// business switching journal modes on a database it does not own.
func OpenSQLite(path string) (*SQLiteDB, error) {
	dsn := fmt.Sprintf("file:%s?_pragma=busy_timeout(5000)", path)
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, fmt.Errorf("opening sqlite db: %w", err)
	}
	db.SetMaxOpenConns(1)
	if err := db.Ping(); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("pinging sqlite db: %w", err)
	}
	return &SQLiteDB{db: db}, nil
}

// readOnlyBusyTimeoutMs is how long a read-only open waits for a writer to
// finish before giving up with "database is locked". Deliberately short: an
// ordinary write clears in milliseconds, and an inspection that cannot get its
// turn should say so rather than hang.
const readOnlyBusyTimeoutMs = 750

// readOnlyQueryTimeout bounds one inspection statement, and with it how long
// the dashboard can hold a read lock on a database the running Spin process
// writes to. In SQLite's default rollback-journal mode a writer waits for
// readers to finish before it commits, and Spin's connections give up after 5
// seconds; staying well below that keeps a slow query in the dashboard from
// ever failing a write in the application.
const readOnlyQueryTimeout = 2 * time.Second

func sqliteFileURI(path string, parameters url.Values) (string, error) {
	absolute, err := filepath.Abs(path)
	if err != nil {
		return "", fmt.Errorf("resolving sqlite path: %w", err)
	}
	uri := url.URL{Scheme: "file", Path: filepath.ToSlash(absolute), RawQuery: parameters.Encode()}
	return uri.String(), nil
}

// OpenSQLiteReadOnly opens the SQLite database at the given path in read-only
// mode with a short busy timeout. Used for inspecting databases that the
// running spin process owns: read-only mode guarantees the dashboard never
// changes the file or its journal mode, and a missing file is an error rather
// than a new empty database.
func OpenSQLiteReadOnly(path string) (*SQLiteDB, error) {
	dsn, err := sqliteFileURI(path, url.Values{
		"mode":    {"ro"},
		"_pragma": {fmt.Sprintf("busy_timeout(%d)", readOnlyBusyTimeoutMs), "query_only(1)"},
	})
	if err != nil {
		return nil, err
	}
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, fmt.Errorf("opening sqlite db: %w", err)
	}
	db.SetMaxOpenConns(1)
	if err := db.Ping(); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("pinging sqlite db: %w", err)
	}
	return &SQLiteDB{db: db, readOnly: true, readOnlyURI: dsn, queryTimeout: readOnlyQueryTimeout}, nil
}

// Close closes the underlying database connection.
func (s *SQLiteDB) Close() error {
	return s.db.Close()
}

// Tables returns the names of all user-defined tables (excluding sqlite_ internals).
func (s *SQLiteDB) Tables() ([]string, error) {
	ctx, cancel := s.queryContext()
	defer cancel()
	rows, err := s.db.QueryContext(ctx,
		`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name`,
	)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()

	var tables []string
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return nil, err
		}
		tables = append(tables, name)
	}
	return tables, rows.Err()
}

// ColumnInfo describes one visible column, including generated columns.
type ColumnInfo struct {
	Name string `json:"name"`
	// Type is the declared type ("TEXT", "INTEGER", …). SQLite allows columns
	// with no declared type, in which case this is empty.
	Type    string `json:"type,omitempty"`
	PK      bool   `json:"pk,omitempty"`
	NotNull bool   `json:"notNull,omitempty"`
}

// TableColumns omits hidden virtual table fields (hidden=1), but keeps
// generated columns (2 and 3) which SQLite includes in SELECT *.
func (s *SQLiteDB) TableColumns(table string) ([]ColumnInfo, error) {
	ctx, cancel := s.queryContext()
	defer cancel()
	rows, err := s.db.QueryContext(ctx, `
		SELECT name, type, "notnull", pk
		FROM pragma_table_xinfo(?) WHERE hidden != 1 ORDER BY cid`, table)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()

	var cols []ColumnInfo
	for rows.Next() {
		var (
			notNull, pk int
			name        string
			declType    sql.NullString
		)
		if err := rows.Scan(&name, &declType, &notNull, &pk); err != nil {
			return nil, err
		}
		cols = append(cols, ColumnInfo{
			Name:    name,
			Type:    strings.ToUpper(declType.String),
			PK:      pk > 0,
			NotNull: notNull > 0,
		})
	}
	return cols, rows.Err()
}

// ForeignKey represents one REFERENCES constraint, including multi-column keys.
type ForeignKey struct {
	Table   string          `json:"table"`
	Columns []ColumnMapping `json:"columns"`
}

type ColumnMapping struct {
	From string  `json:"from"`
	To   *string `json:"to,omitempty"`
}

// TableForeignKeys reads only SQLite's declared relationships. REFERENCES
// without an explicit column list follows the parent's primary key order.
// A missing parent keeps the declaration with an unknown target column.
func (s *SQLiteDB) TableForeignKeys(table string) ([]ForeignKey, error) {
	ctx, cancel := s.queryContext()
	defer cancel()
	rows, err := s.db.QueryContext(ctx, `
		SELECT f.id, f."table", f."from", coalesce(f."to", p.name)
		FROM pragma_foreign_key_list(?) AS f
		LEFT JOIN pragma_table_xinfo(f."table") AS p
			ON f."to" IS NULL AND p.pk = f.seq + 1
		ORDER BY f.id, f.seq`, table)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()

	keys := make([]ForeignKey, 0)
	lastID := -1
	for rows.Next() {
		var id int
		var parent string
		var column ColumnMapping
		if err := rows.Scan(&id, &parent, &column.From, &column.To); err != nil {
			return nil, err
		}
		if id != lastID {
			keys = append(keys, ForeignKey{Table: parent})
			lastID = id
		}
		key := &keys[len(keys)-1]
		key.Columns = append(key.Columns, column)
	}
	return keys, rows.Err()
}

// QueryResult holds the column names and rows returned by a query.
type QueryResult struct {
	Columns    []string        `json:"columns"`
	ColumnInfo []QueryColumn   `json:"columnInfo,omitempty"`
	Rows       [][]interface{} `json:"rows"`
}

// blobHexLimit caps how many bytes of a BLOB are hex-encoded for display.
// Enough to recognise a magic number or a small vector, small enough that a
// row of large blobs stays cheap to ship.
const blobHexLimit = 64

// BlobValue is how a binary column value is encoded in a QueryResult row.
// Coercing those bytes into a JSON string would replace every non-UTF-8
// sequence with U+FFFD — unreadable and lossy — so report the shape instead
// and let the client render it (e.g. "BLOB · 32 B" plus a hex preview).
type BlobValue struct {
	Type         string `json:"$type"` // always "blob"
	Size         int    `json:"size"`
	Hex          string `json:"hex"`
	HexTruncated bool   `json:"hexTruncated,omitempty"`
}

// jsonValue converts one scanned column value into something JSON can carry
// without loss. Drivers hand back []byte for both TEXT and BLOB columns, so
// valid UTF-8 becomes a string and anything else becomes a BlobValue.
func jsonValue(v interface{}) interface{} {
	b, ok := v.([]byte)
	if !ok {
		return v
	}
	if utf8.Valid(b) {
		return string(b)
	}
	head := b
	if len(head) > blobHexLimit {
		head = head[:blobHexLimit]
	}
	return BlobValue{
		Type:         "blob",
		Size:         len(b),
		Hex:          hex.EncodeToString(head),
		HexTruncated: len(head) < len(b),
	}
}

// Query executes a read-only SQL statement and returns the results.
// Only SELECT statements are allowed; any other statement returns an error.
func (s *SQLiteDB) Query(sql string) (*QueryResult, error) {
	return s.query(sql, 0, false)
}

// QueryLimited executes a query and stops after maxRows rows. User-facing
// inspection should use this to avoid materializing an arbitrarily large result;
// trusted metadata callers can use Query when they need the complete result.
func (s *SQLiteDB) QueryLimited(sql string, maxRows int) (*QueryResult, error) {
	if maxRows <= 0 {
		return nil, fmt.Errorf("query row limit must be positive")
	}
	return s.query(sql, maxRows, false)
}

// QueryGrid adds per-position source metadata for the read-only browser.
func (s *SQLiteDB) QueryGrid(sql string, maxRows int) (*QueryResult, error) {
	if !s.readOnly || maxRows <= 0 {
		return nil, fmt.Errorf("grid inspection requires a read-only database and a positive row limit")
	}
	return s.query(sql, maxRows, true)
}

func (s *SQLiteDB) query(sql string, maxRows int, describe bool) (*QueryResult, error) {
	if s.readOnly {
		if err := validateReadOnlyStatement(sql); err != nil {
			return nil, err
		}
	} else {
		trimmed := strings.TrimSpace(strings.ToUpper(sql))
		if !strings.HasPrefix(trimmed, "SELECT") && !strings.HasPrefix(trimmed, "WITH") && !strings.HasPrefix(trimmed, "EXPLAIN") {
			return nil, fmt.Errorf("only SELECT / WITH / EXPLAIN statements are allowed in query mode")
		}
	}
	return s.execQuery(sql, maxRows, describe)
}

// Exec executes an arbitrary SQL statement (INSERT, UPDATE, DELETE, etc.).
func (s *SQLiteDB) Exec(statement string) (*QueryResult, error) {
	if s.readOnly {
		return s.Query(statement)
	}
	trimmed := strings.TrimSpace(strings.ToUpper(statement))
	if strings.HasPrefix(trimmed, "DROP") || strings.HasPrefix(trimmed, "TRUNCATE") {
		return nil, fmt.Errorf("DROP and TRUNCATE are not permitted via the dashboard")
	}
	// For write statements that return no rows, use db.Exec directly.
	if !strings.HasPrefix(trimmed, "SELECT") {
		res, err := s.db.Exec(statement)
		if err != nil {
			return nil, err
		}
		affected, _ := res.RowsAffected()
		return &QueryResult{
			Columns: []string{"rows_affected"},
			Rows:    [][]interface{}{{affected}},
		}, nil
	}
	return s.execQuery(statement, 0, false)
}

func (s *SQLiteDB) queryContext() (context.Context, context.CancelFunc) {
	if s.readOnly {
		return context.WithTimeout(context.Background(), s.queryTimeout)
	}
	return context.WithCancel(context.Background())
}

func (s *SQLiteDB) execQuery(query string, maxRows int, describe bool) (*QueryResult, error) {
	ctx, cancel := s.queryContext()
	defer cancel()
	rows, err := s.db.QueryContext(ctx, query)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()

	cols, err := rows.Columns()
	if err != nil {
		return nil, err
	}

	var fields []QueryColumn
	if describe {
		if types, err := rows.ColumnTypes(); err == nil {
			fields = make([]QueryColumn, len(types))
			for i, t := range types {
				fields[i].Type = t.DatabaseTypeName()
			}
			columnOrigins(ctx, s.readOnlyURI, query, cols, fields)
		}
	}

	var result [][]interface{}
	for rows.Next() {
		vals := make([]interface{}, len(cols))
		ptrs := make([]interface{}, len(cols))
		for i := range vals {
			ptrs[i] = &vals[i]
		}
		if err := rows.Scan(ptrs...); err != nil {
			return nil, err
		}
		row := make([]interface{}, len(cols))
		for i, v := range vals {
			row[i] = jsonValue(v)
		}
		result = append(result, row)
		if maxRows > 0 && len(result) >= maxRows {
			break
		}
	}
	return &QueryResult{Columns: cols, ColumnInfo: fields, Rows: result}, rows.Err()
}

// validateReadOnlyStatement prevents a driver from executing statement tails.
// It recognizes SQL quoting and comments, so semicolons inside either are
// harmless. SQLite's query_only setting remains the authority for whether a
// WITH statement actually writes: a keyword check alone cannot establish that.
func validateReadOnlyStatement(statement string) error {
	firstKeyword := ""
	terminated := false
	for i := 0; i < len(statement); {
		c := statement[i]
		if c == ' ' || c == '\t' || c == '\r' || c == '\n' || c == '\f' {
			i++
			continue
		}
		if c == '-' && i+1 < len(statement) && statement[i+1] == '-' {
			i += 2
			for i < len(statement) && statement[i] != '\n' {
				i++
			}
			continue
		}
		if c == '/' && i+1 < len(statement) && statement[i+1] == '*' {
			end := strings.Index(statement[i+2:], "*/")
			if end < 0 {
				break // SQLite permits a block comment to extend to EOF.
			}
			i += end + 4
			continue
		}
		if terminated {
			return fmt.Errorf("only one SQL statement is allowed in query mode")
		}
		if firstKeyword == "" {
			start := i
			for i < len(statement) && ((statement[i] >= 'a' && statement[i] <= 'z') || (statement[i] >= 'A' && statement[i] <= 'Z')) {
				i++
			}
			firstKeyword = strings.ToUpper(statement[start:i])
			if firstKeyword != "SELECT" && firstKeyword != "WITH" && firstKeyword != "EXPLAIN" {
				return fmt.Errorf("only SELECT / WITH / EXPLAIN statements are allowed in query mode")
			}
			continue
		}
		if c == ';' {
			terminated = true
			i++
			continue
		}
		if c == '\'' || c == '"' || c == '`' || c == '[' {
			close := c
			if c == '[' {
				close = ']'
			}
			i++
			for i < len(statement) {
				if statement[i] != close {
					i++
					continue
				}
				i++
				if close != ']' && i < len(statement) && statement[i] == close {
					i++ // SQL quote escaping repeats the delimiter.
					continue
				}
				break
			}
			continue
		}
		i++
	}
	if firstKeyword == "" {
		return fmt.Errorf("a SQL query is required")
	}
	return nil
}
