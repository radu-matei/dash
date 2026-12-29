import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadModule } from './load-module.mjs'

const { selectTableSQL, tableQuery } = await loadModule('src/components/sqlite/tableQuery.ts')
const table = {
  name: 'agent\'s "tasks"; --',
  rowCount: -1,
  columns: [
    { name: 'key', type: 'INTEGER', pk: true },
    { name: 'order', type: 'TEXT' },
    { name: 'lower("title")' },
    { name: 'needle', type: 'INTEGER' },
    { name: 'bytes', type: 'blob' },
  ],
}
const descending = { column: 'needle', direction: 'desc' }

test('starter and browse queries quote identifiers and reserve one row for pagination', () => {
  assert.equal(selectTableSQL(table.name), 'SELECT * FROM "agent\'s ""tasks""; --" LIMIT 100')
  assert.match(tableQuery(table, '', null, 0, 50), / LIMIT 51 OFFSET 0$/)
  assert.match(tableQuery(table, '', null, 1, 50, false), / LIMIT 50 OFFSET 50$/)
  assert.ok(tableQuery(table, 'needle', descending, 2, 25, false).endsWith('ORDER BY t."needle" DESC, t."key" LIMIT 25 OFFSET 50'))
  const sql = tableQuery(table, "O'Brien", { column: 'lower("title")', direction: 'asc' }, 4, 25)
  assert.match(sql, /lower\('O''Brien'\)/)
  assert.ok(sql.includes('t."order"'))
  assert.ok(sql.endsWith('ORDER BY t."lower(""title"")" ASC, t."key" LIMIT 26 OFFSET 100'))
  assert.ok(!sql.includes('t."bytes"'))
})

test('stale or invalid sort settings cannot introduce expressions or directions', () => {
  const plain = tableQuery(table, '', null, 1, 50)
  for (const sort of [{ column: 'random()', direction: 'asc' }, { column: 'key', direction: 'sideways' }]) {
    assert.equal(tableQuery(table, '', sort, 1, 50), plain)
  }
  for (const [page, size] of [[-1, 50], [0, 0], [1.5, 50], [Infinity, 50], [Number.MAX_SAFE_INTEGER, 50]]) {
    assert.throws(() => tableQuery(table, '', null, page, size), RangeError)
  }
  for (const columns of [undefined, [{ name: 'bytes', type: 'BLOB(64)' }]]) {
    assert.match(tableQuery({ ...table, columns }, 'x', descending, 0, 50), /WHERE 0 LIMIT 51 OFFSET 0$/)
  }
})

// Run actual SQL on Node versions with built-in SQLite. The dashboard's
// Node 20 build can still run the dependency-free query checks above.
const SQLite = process.getBuiltinModule?.('node:sqlite')
const sqliteTest = SQLite ? test : test.skip

sqliteTest('SQLite searches every page, preserves literal characters and ignores BLOB values', t => {
  const db = new SQLite.DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec(`CREATE TABLE "agent's ""tasks""; --" ("key" INTEGER PRIMARY KEY, "order" TEXT, "lower(""title"")", "needle" INTEGER, bytes BLOB)`)
  const insert = db.prepare(`INSERT INTO "agent's ""tasks""; --" VALUES (?, ?, ?, ?, ?)`)
  const term = "O'Brien%_\\!; --"
  insert.run(1, 'other', null, 1, term)
  insert.run(2, null, Buffer.from(term), 2, null)
  insert.run(3, "O'BrienAA\\!; --", null, 3, null)
  insert.run(4, term, null, 8, null)
  insert.run(5, null, 'prefix ' + term.toLowerCase(), 12, null)
  insert.run(6, term, null, 12, null)
  insert.run(7, 'end', 'a\0b', 42, null)
  db.exec('PRAGMA query_only = ON')
  const ids = (search, page = 0, size = 10) =>
    db.prepare(tableQuery(table, search, descending, page, size)).all().map(row => row.key)
  assert.deepEqual(ids(term, 0, 1), [5, 6])
  assert.deepEqual(ids(term, 1, 1), [6, 4])
  assert.deepEqual(ids(term, 2, 1), [4])
  assert.deepEqual(ids('42'), [7])
  assert.deepEqual(ids('A\0B'), [7])
  assert.deepEqual(ids(' '), [5, 6, 4, 3])
  assert.equal(db.prepare(selectTableSQL(table.name)).all().length, 7)
})

sqliteTest('wide tables include the last column without overflowing SQLite expression depth', t => {
  const db = new SQLite.DatabaseSync(':memory:')
  t.after(() => db.close())
  const columns = Array.from({ length: 2000 }, (_, i) => ({ name: 'c' + i }))
  db.exec(`CREATE TABLE wide (${columns.map(c => c.name).join(',')})`)
  db.exec("INSERT INTO wide (c1999) VALUES ('last cell')")
  const sql = tableQuery({ name: 'wide', rowCount: -1, columns }, 'LAST CELL', null, 0, 20)
  assert.equal(sql.split('LAST CELL').length, 2)
  assert.equal(db.prepare(sql).get().c1999, 'last cell')
})
