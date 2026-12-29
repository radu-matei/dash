import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadModule } from './load-module.mjs'

const { schemaModel, layoutSchema, tableDDL } = await loadModule('src/components/sqlite/schemaLayout.ts')
const key = (table, from, to = 'id') => ({ table, columns: [{ from, to }] })
const table = (name, foreignKeys = []) => ({
  name, foreignKeys, rowCount: 0,
  columns: [{ name: 'id', type: 'INTEGER', pk: true }, { name: 'owner_id' }, { name: 'other' }],
})

test('SQLite schema follows declared relationships only and preserves composite mappings', () => {
  const model = schemaModel([
    table('Owner'), table('unrelated'),
    table('__proto__', [{ table: 'OWNER', columns: [{ from: 'OWNER_ID', to: 'ID' }, { from: 'other', to: 'other' }] }]),
    table('orphan', [key('missing', 'owner_id')]),
  ])
  assert.equal(model.keys.length, 2)
  assert.equal(model.keys[0].target, 0)
  assert.deepEqual(model.keys[0].pairs.map(p => [p.start, p.end]), [[1, 0], [2, 2]])
  assert.equal(model.keys[1].target, undefined)
  const chart = layoutSchema(model, 940)
  assert.equal(chart.edges.length, 2)
  assert.notEqual(chart.edges[0].path, chart.edges[1].path)
  assert.deepEqual(layoutSchema(model, 940, 0).boxes.map(b => b.id), [0, 2])
})

test('self links, cycles, and independent tables remain navigable on wide and narrow screens', () => {
  const model = schemaModel([
    table('a', [key('b', 'other'), key('a', 'owner_id')]),
    table('b', [key('a', 'owner_id')]),
    ...Array.from({ length: 10 }, (_, i) => table(String(i))),
  ])
  for (const width of [320, 1200]) {
    const chart = layoutSchema(model, width)
    assert.equal(chart.edges.length, 3)
    for (const { path } of chart.edges) assert.doesNotMatch(path, /NaN|undefined/)
    assert.equal(chart.boxes.length, 12)
    assert.ok(chart.width <= width)
    for (const box of chart.boxes) {
      assert.ok(box.left >= 0 && box.top >= 0)
      assert.ok(box.left + box.width <= chart.width && box.top + box.height <= chart.height)
      for (const b of chart.boxes) {
        if (b.id === box.id) continue
        assert.ok(b.left >= box.left + box.width || box.left >= b.left + b.width ||
          b.top >= box.top + box.height || box.top >= b.top + b.height)
      }
    }
  }
})

test('large schemas keep readable columns and support a single-table neighbourhood', () => {
  const model = schemaModel(Array.from({ length: 100 }, (_, i) => table(String(i), i ? [key(String(i-1), 'owner_id')] : [])))
  const chart = layoutSchema(model, 960)
  assert.equal(chart.edges.length, 99)
  assert.equal(chart.boxes.length, 100)
  assert.equal(layoutSchema(model, 960, 42).boxes.length, 3)
})

test('raw DDL lookup quotes table names as a single string literal', () => {
  assert.equal(tableDDL("customer's orders"), "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'customer''s orders'")
})

test('a junction table connects to parent tables in foreign-key column order', () => {
  const model = schemaModel([
    table('catalog'), table('orders'),
    table('items', [key('catalog', 'other'), key('orders', 'owner_id')]),
  ])
  const { boxes } = layoutSchema(model, 1000)
  assert.ok(boxes[1].top + boxes[1].height < boxes[0].top)
})
