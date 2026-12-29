package db

import (
	"context"
	"strings"

	"modernc.org/libc"
	sqlite "modernc.org/sqlite/lib"
)

// QueryColumn describes one output position, not its possibly aliased or
// duplicated label. Computed expressions have no source table or column.
type QueryColumn struct {
	Table  string `json:"table,omitempty"`
	Column string `json:"column,omitempty"`
	Type   string `json:"type,omitempty"`
}

// database/sql exposes declared types, but not SQLite's origin metadata.
// Prepare on a short-lived read-only handle to the same file with the same
// pure-Go engine. Never step the statement or wait for a busy database. A
// lock, changed schema or unavailable metadata leaves the driver types intact.
func columnOrigins(ctx context.Context, uri, query string, names []string, fields []QueryColumn) {
	if ctx.Err() != nil || len(fields) == 0 || len(names) != len(fields) {
		return
	}
	tls := libc.NewTLS()
	defer tls.Close()
	filename, err := libc.CString(uri)
	if err != nil {
		return
	}
	defer libc.Xfree(tls, filename)
	sql, err := libc.CString(query)
	if err != nil {
		return
	}
	defer libc.Xfree(tls, sql)

	// Two aligned pointer slots for SQLite's output handles. VaUintptr
	// reads one native pointer and advances to the next 8-byte slot.
	out := tls.Alloc(16)
	defer tls.Free(16)
	const flags = sqlite.SQLITE_OPEN_READONLY | sqlite.SQLITE_OPEN_URI | sqlite.SQLITE_OPEN_FULLMUTEX
	rc := sqlite.Xsqlite3_open_v2(tls, filename, out, flags, 0)
	db := libc.VaUintptr(&out)
	if db != 0 {
		defer sqlite.Xsqlite3_close_v2(tls, db)
	}
	if rc != sqlite.SQLITE_OK {
		return
	}

	// Share the inspection deadline and finish an in-flight interrupt before
	// closing its handle.
	done := make(chan struct{})
	stop := context.AfterFunc(ctx, func() {
		defer close(done)
		t := libc.NewTLS()
		defer t.Close()
		sqlite.Xsqlite3_interrupt(t, db)
	})
	defer func() {
		if !stop() {
			<-done
		}
	}()
	if sqlite.Xsqlite3_prepare_v2(tls, db, sql, -1, out, 0) != sqlite.SQLITE_OK {
		return
	}
	stmt := libc.VaUintptr(&out)
	if stmt == 0 {
		return
	}
	defer sqlite.Xsqlite3_finalize(tls, stmt)
	if sqlite.Xsqlite3_stmt_isexplain(tls, stmt) != 0 || int(sqlite.Xsqlite3_column_count(tls, stmt)) != len(fields) {
		return
	}
	for i, field := range fields {
		index := int32(i)
		if names[i] != libc.GoString(sqlite.Xsqlite3_column_name(tls, stmt, index)) ||
			field.Type != strings.ToUpper(libc.GoString(sqlite.Xsqlite3_column_decltype(tls, stmt, index))) {
			return
		}
	}
	for i := range fields {
		index := int32(i)
		if libc.GoString(sqlite.Xsqlite3_column_database_name(tls, stmt, index)) == "main" {
			fields[i].Table = libc.GoString(sqlite.Xsqlite3_column_table_name(tls, stmt, index))
			fields[i].Column = libc.GoString(sqlite.Xsqlite3_column_origin_name(tls, stmt, index))
		}
	}
}
