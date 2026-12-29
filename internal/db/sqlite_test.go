package db

import (
	"bytes"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

func createInspectionDatabase(t *testing.T, name string) (string, *SQLiteDB) {
	t.Helper()
	path := filepath.Join(t.TempDir(), name)
	// Create the file before using the read-only URI helper for the writer.
	file, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := file.Close(); err != nil {
		t.Fatal(err)
	}
	// The shared legacy opener does not escape file URI delimiters. Use a safe
	// URI for setup too, so this test exercises real unusual filesystem names.
	dsn, err := sqliteFileURI(path, nil)
	if err != nil {
		t.Fatal(err)
	}
	writer, err := OpenSQLite(strings.TrimPrefix(dsn, "file:"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = writer.Close() })
	if _, err := writer.Exec(`PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;
		CREATE TABLE transcript (id TEXT PRIMARY KEY NOT NULL, content TEXT);
		INSERT INTO transcript VALUES ('one', 'old');`); err != nil {
		t.Fatal(err)
	}
	return path, writer
}

func openInspectionDatabase(t *testing.T, path string) *SQLiteDB {
	t.Helper()
	reader, err := OpenSQLiteReadOnly(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = reader.Close() })
	return reader
}

func TestDeclaredForeignKeys(t *testing.T) {
	path, writer := createInspectionDatabase(t, "relationships.db")
	if _, err := writer.Exec(`
		CREATE TABLE "Parent Record" (b TEXT, a TEXT, PRIMARY KEY (a, b));
		CREATE TABLE "agent's ""tasks""" (
			x TEXT, y TEXT, transcript_id TEXT,
			title TEXT GENERATED ALWAYS AS (x || y),
			FOREIGN KEY (x, y) REFERENCES "parent record"
		);
		CREATE TABLE category (id INTEGER PRIMARY KEY,
			parent INTEGER REFERENCES category(id), other REFERENCES missing);
	`); err != nil {
		t.Fatal(err)
	}
	reader := openInspectionDatabase(t, path)
	const table = `agent's "tasks"`
	columns, err := reader.TableColumns(table)
	if err != nil || len(columns) != 4 || columns[3].Name != "title" {
		t.Fatalf("generated column missing: %#v, %v", columns, err)
	}
	keys, err := reader.TableForeignKeys(table)
	if err != nil || len(keys) != 1 || keys[0].Table != "parent record" || len(keys[0].Columns) != 2 {
		t.Fatalf("composite key: %#v, %v", keys, err)
	}
	for i, col := range keys[0].Columns {
		if col.From != []string{"x", "y"}[i] || col.To == nil || *col.To != []string{"a", "b"}[i] {
			t.Fatalf("incorrect primary key order at %d: %+v", i, col)
		}
	}
	keys, err = reader.TableForeignKeys("category")
	if err != nil || len(keys) != 2 {
		t.Fatalf("self-reference and unknown parent: %#v, %v", keys, err)
	}
	for _, k := range keys {
		col := k.Columns[0]
		if k.Table == "category" && (col.From != "parent" || col.To == nil || *col.To != "id") ||
			k.Table == "missing" && (col.From != "other" || col.To != nil) {
			t.Fatalf("unexpected mapping for %s: %+v", k.Table, col)
		}
	}
}

func TestReadOnlySeesLiveWALWithoutRunningTriggers(t *testing.T) {
	path, writer := createInspectionDatabase(t, "orders ;?#% 東京.db")
	if _, err := writer.Exec(`INSERT INTO transcript VALUES ('two', 'latest committed');
		CREATE TRIGGER owner_only AFTER INSERT ON transcript BEGIN
			SELECT function_only_available_in_owner(new.id);
		END;`); err != nil {
		t.Fatal(err)
	}
	mainBefore, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	walBefore, err := os.ReadFile(path + "-wal")
	if err != nil || len(walBefore) == 0 {
		t.Fatalf("expected active WAL: %v", err)
	}
	reader := openInspectionDatabase(t, path)
	tables, err := reader.Tables()
	if err != nil || len(tables) != 1 || tables[0] != "transcript" {
		t.Fatalf("tables = %v, err = %v", tables, err)
	}
	columns, err := reader.TableColumns("transcript")
	if err != nil || len(columns) != 2 {
		t.Fatalf("columns = %v, err = %v", columns, err)
	}
	result, err := reader.Query(`SELECT content FROM transcript WHERE id = 'two'`)
	if err != nil || len(result.Rows) != 1 || result.Rows[0][0] != "latest committed" {
		t.Fatalf("query = %+v, err = %v", result, err)
	}
	grid, err := reader.QueryGrid(`SELECT content AS body FROM transcript WHERE id = 'two'`, 1)
	if err != nil || len(grid.Rows) != 1 || grid.Rows[0][0] != "latest committed" ||
		!slices.Equal(grid.ColumnInfo, []QueryColumn{{Table: "transcript", Column: "content", Type: "TEXT"}}) {
		t.Fatalf("WAL grid = %+v, err = %v", grid, err)
	}
	var queryOnly int
	if err := reader.db.QueryRow(`PRAGMA query_only`).Scan(&queryOnly); err != nil || queryOnly != 1 {
		t.Fatalf("query_only = %d, err = %v", queryOnly, err)
	}
	if err := reader.Close(); err != nil {
		t.Fatal(err)
	}
	for suffix, before := range map[string][]byte{"": mainBefore, "-wal": walBefore} {
		after, err := os.ReadFile(path + suffix)
		if err != nil || !bytes.Equal(before, after) {
			t.Fatalf("inspection changed database%s: %v", suffix, err)
		}
	}
}

func TestGridOriginsFollowProjectionsByOrdinal(t *testing.T) {
	path, writer := createInspectionDatabase(t, "origins.db")
	if _, err := writer.Exec(`CREATE TABLE edits (id INTEGER PRIMARY KEY,
		original TEXT REFERENCES transcript(id), untyped);
		INSERT INTO edits VALUES (7, 'one', 'plain');`); err != nil {
		t.Fatal(err)
	}
	reader := openInspectionDatabase(t, path)
	const query = `WITH t AS (SELECT id AS tid FROM transcript)
		SELECT t.tid AS id, e.id, e.original AS ref, e.id + 1 AS id, NULL, e.untyped
		FROM t JOIN edits AS e ON t.tid = e.original`
	want := []QueryColumn{
		{Table: "transcript", Column: "id", Type: "TEXT"},
		{Table: "edits", Column: "id", Type: "INTEGER"},
		{Table: "edits", Column: "original", Type: "TEXT"},
		{}, {},
		{Table: "edits", Column: "untyped"},
	}
	for _, where := range []string{"", " WHERE 0"} {
		got, err := reader.QueryGrid(query+where, 10)
		if err != nil || !slices.Equal(got.ColumnInfo, want) ||
			!slices.Equal(got.Columns, []string{"id", "id", "ref", "id", "NULL", "untyped"}) {
			t.Fatalf("grid %q = %+v, err = %v", where, got, err)
		}
	}
	// If a handle to the same file is unavailable, the original successful
	// query still returns its declared types. No replacement file is created.
	missing := filepath.Join(t.TempDir(), "missing.db")
	reader.readOnlyURI = missing
	got, err := reader.QueryGrid("SELECT id AS alias FROM transcript", 10)
	if err != nil || !slices.Equal(got.ColumnInfo, []QueryColumn{{Type: "TEXT"}}) || len(got.Rows) != 1 {
		t.Fatalf("type fallback = %+v, err = %v", got, err)
	}
	if _, err := os.Stat(missing); !os.IsNotExist(err) {
		t.Fatalf("read-only metadata open created a file: %v", err)
	}
}

func TestReadOnlyRejectsWritesAndMultipleStatements(t *testing.T) {
	path, _ := createInspectionDatabase(t, "orders.db")
	reader := openInspectionDatabase(t, path)
	for _, statement := range []string{
		`DELETE FROM transcript`,
		`WITH selected AS (SELECT id FROM transcript) DELETE FROM transcript WHERE id IN selected RETURNING id`,
		`SELECT 1; DELETE FROM transcript`,
		`SELECT 1; /* disguised tail */ SELECT 2`,
		`SELECT 1; -- tail\n
		PRAGMA query_only=OFF`,
		`SELECT 1; ATTACH DATABASE ':memory:' AS other`,
		`PRAGMA query_only=OFF`,
		`CREATE TEMP TABLE temp_write (x)`,
	} {
		t.Run(statement, func(t *testing.T) {
			if _, err := reader.Query(statement); err == nil {
				t.Errorf("Query accepted %q", statement)
			}
			if _, err := reader.Exec(statement); err == nil {
				t.Errorf("Exec accepted %q", statement)
			}
			if _, err := reader.QueryGrid(statement, 10); err == nil {
				t.Errorf("QueryGrid accepted %q", statement)
			}
		})
	}
	result, err := reader.Query(`SELECT count(*) FROM transcript`)
	if err != nil || result.Rows[0][0] != int64(1) {
		t.Fatalf("transcript changed: %+v, %v", result, err)
	}
}

func TestReadOnlyAllowsSemicolonsInQuotesAndComments(t *testing.T) {
	path, _ := createInspectionDatabase(t, "orders.db")
	reader := openInspectionDatabase(t, path)
	for _, statement := range []string{
		`/* leading ; comment */ SELECT '; it''s SQL' AS "column;name"; -- trailing ; comment`,
		"-- leading ; comment\nWITH source(x) AS (SELECT ';') SELECT x FROM source /* ; */;",
		"SELECT 1 AS `column;name`;",
		`SELECT 1 AS [column;name];`,
		`EXPLAIN SELECT ';';`,
	} {
		t.Run(statement, func(t *testing.T) {
			if _, err := reader.Query(statement); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestReadOnlyQueryBoundsRows(t *testing.T) {
	path, writer := createInspectionDatabase(t, "orders.db")
	reader := openInspectionDatabase(t, path)
	query := `WITH RECURSIVE numbers(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM numbers WHERE x < 2000) SELECT x FROM numbers`
	result, err := reader.QueryLimited(query, 501)
	if err != nil || len(result.Rows) != 501 {
		t.Fatalf("readonly rows = %+v, err = %v", result, err)
	}
	// Internal readonly metadata discovery must still receive the full set,
	// including databases containing more than 501 key-value entries.
	result, err = reader.Query(query)
	if err != nil || len(result.Rows) != 2000 {
		t.Fatalf("trusted readonly rows = %+v, err = %v", result, err)
	}
	result, err = writer.Query(query)
	if err != nil || len(result.Rows) != 2000 {
		t.Fatalf("shared rows = %+v, err = %v", result, err)
	}
}

func TestReadOnlyQueryDeadlineInterruptsSQLite(t *testing.T) {
	path, _ := createInspectionDatabase(t, "orders.db")
	reader := openInspectionDatabase(t, path)
	reader.queryTimeout = 25 * time.Millisecond
	start := time.Now()
	_, err := reader.Query(`WITH RECURSIVE numbers(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM numbers WHERE x < 1000000000) SELECT sum(x) FROM numbers`)
	if err == nil {
		t.Fatal("expected expensive query to be interrupted")
	}
	if elapsed := time.Since(start); elapsed > time.Second {
		t.Fatalf("query was not promptly interrupted: %s", elapsed)
	}
	if _, err := reader.Query(`SELECT 1`); err != nil {
		t.Fatalf("connection did not recover after interruption: %v", err)
	}
}

func TestReadOnlyDoesNotCreateMissingDatabase(t *testing.T) {
	path := filepath.Join(t.TempDir(), "missing.db")
	if conn, err := OpenSQLiteReadOnly(path); err == nil {
		_ = conn.Close()
		t.Fatal("opened missing database")
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("read-only opener created a database: %v", err)
	}
}
