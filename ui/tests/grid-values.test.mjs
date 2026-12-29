import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadModule } from './load-module.mjs'

const { gridColumns, resultRows, tableFields, formattedJSON, rowJSON, cellText, hexDump } = await loadModule('src/components/sqlite/gridValues.ts')

test('grid pairs declared columns by name and only aligns actual numbers in untyped results', () => {
  const result = { columns: ['total', 'code', 'cnt', 'mixed', 'unknown'], rows: [
    ['2.0', '001', 2, 1, null], [null, '003', null, '1', null],
  ] }
  const fields = gridColumns(result, [{ name: 'code', type: 'TEXT', pk: true }, { name: 'total', type: 'DECIMAL' }])
  assert.deepEqual(fields.map(f => f.numeric), [true, false, true, false, false])
  assert.equal(fields[1].pk, true)
  assert.equal(gridColumns({ columns: ['id'], rows: null }, [{ name: 'id', type: 'INTEGER' }])[0].numeric, true)
})

test('row JSON keeps null, empty strings, text, and duplicate aliases distinct', () => {
  const raw = '{"nested":1}'
  const names = ['__proto__', 'x', 'payload', 'count']
  const values = [null, '', raw, 3]
  const decoded = JSON.parse(rowJSON(names, values))
  assert.deepEqual(names.map(k => decoded[k]), values)
  assert.deepEqual(JSON.parse(rowJSON(['id', 'id'], [1, 2])), [
    { column: 'id', value: 1 }, { column: 'id', value: 2 },
  ])
  assert.equal(cellText(''), '')
  assert.equal(cellText(null), 'NULL')
  assert.equal(cellText(raw), raw)
})

test('64-bit integer display and clipboard retain exact digits for table and SQL results', () => {
  const max = { $type: 'integer', value: '9223372036854775807' }
  const min = { $type: 'integer', value: '-9223372036854775808' }
  assert.equal(cellText(max), max.value)
  assert.equal(cellText(min), min.value)
  assert.equal(gridColumns({ columns: ['id'], rows: [[max], [null], [12]] })[0].numeric, true)
  const json = rowJSON(['big', 'small', 'text'], [max, min, max.value])
  assert.match(json, /"big": 9223372036854775807,/)
  assert.match(json, /"small": -9223372036854775808,/)
  assert.match(json, /"text": "9223372036854775807"/)
  assert.match(rowJSON(['id', 'id'], [max, min]), /"value": 9223372036854775807/)
})

test('formatted previews preserve large integers, escapes and repeated JSON keys', () => {
  const raw = String.raw`{"id":9007199254740993,"id":2,"note":"} \"[x]:,","items":[{}, [], false, null]}`
  const formatted = formattedJSON(raw)
  assert.match(formatted, /\n  "id": 9007199254740993,\n  "id": 2,/)
  assert.deepEqual(JSON.parse(formatted), JSON.parse(raw))
  assert.equal(formattedJSON('not json'), null)
  assert.equal(formattedJSON('{"bad":'), null)
  assert.equal(formattedJSON('['.repeat(60) + '0' + ']'.repeat(60)), null)
})

test('BLOB previews display offsets and printable bytes while retaining truncation in row JSON', () => {
  const blob = { $type: 'blob', size: 48, hex: '00417e1fff6162637879', hexTruncated: true }
  assert.deepEqual(hexDump(blob.hex), [
    { offset: '0000', bytes: '00 41 7e 1f ff 61 62 63', ascii: '·A~··abc' },
    { offset: '0008', bytes: '78 79', ascii: 'xy' },
  ])
  assert.equal(cellText(blob), blob.hex)
  assert.deepEqual(JSON.parse(rowJSON(['data'], [blob])).data, blob)
})

test('table and SQL projections agree on keys and types even with an empty result', () => {
  const links = {
    name: 'links',
    columns: [{ name: 'id', type: 'INTEGER', pk: true }, { name: 'group_id', type: 'INTEGER', pk: true }],
    foreignKeys: [{ table: 'groups', columns: [{ from: 'group_id', to: 'id' }] }],
  }
  const groups = { name: 'groups', columns: [{ name: 'id', type: 'TEXT', pk: true }] }
  const plain = { columns: ['id','group_id'], rows: null }
  const projected = { ...plain, columnInfo: plain.columns.map(column => ({table:'links',column})) }
  const schema = [links, groups]
  assert.deepEqual(gridColumns(projected, undefined, schema), gridColumns(plain, tableFields(links)))
  const joined = gridColumns({
    columns: ['alias','id','id','id'],
    columnInfo: [projected.columnInfo[1], { table: 'groups', column: 'id' }, {}, { type:'REAL' }],
    rows: null,
  }, undefined, schema)
  assert.deepEqual(joined.map(f => !!f.pk), [true,true,false,false])
  assert.deepEqual(joined.map(f => !!f.numeric), [true,false,false,true])
  assert.equal(joined[0].name, 'alias')
  assert.deepEqual(joined[0].references, ['groups.id'])
  assert.equal(joined[1].source, 'groups.id')
  assert.equal(joined[2].source, undefined)
  assert.equal(gridColumns(plain, undefined, schema)[0].pk, undefined)
})

test('custom results sort by position, keep exact integers and search only the returned rows', () => {
  const large = value => ({ $type: 'integer', value })
  const rows = [
    [1, large('9223372036854775807'), 'A_B'],
    [2, large('9223372036854775806'), 'a%b'],
    [3, 5, null],
    [4, null, { $type:'blob', hex:'abcd', size:2 }],
  ]
  const sort = { index: 1, column: 'id', direction: 'asc' }
  assert.deepEqual(resultRows(rows, '', sort).map(r => r[0]), [4,3,2,1])
  assert.deepEqual(resultRows(rows, '', { ...sort, direction:'desc' }).map(r => r[0]), [1,2,3,4])
  assert.deepEqual(resultRows(rows, 'a_', null), [rows[0]])
  assert.deepEqual(resultRows(rows, 'abcd', null), [])
  assert.deepEqual(resultRows(rows, '5806', null), [rows[1]])
  assert.equal(resultRows(rows, '', null), rows)
})
