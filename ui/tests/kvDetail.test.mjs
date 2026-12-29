import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadModule } from './load-module.mjs'

const { formatJson, jsonProblem, jsonRoot, jsonChildren, byteRows, bytePageSize } =
  await loadModule('src/components/kv/kvDetail.ts')
const { enrichKeyEntry, detectValueType } = await loadModule('src/components/kv/kvUtils.ts')

test('the tree and formatter preserve large IDs, repeated keys, escaped strings and number notation', () => {
  const value = String.raw`{"id":9007199254740993,"id":1.20e+8,"2":"\u0061\n,:]","1":[false,null,{}]}`
  const { count, children } = jsonChildren(jsonRoot(value), 6)
  const slice = node => value.slice(node.from, node.to)
  assert.equal(count, 4)
  assert.deepEqual(children.map(item => slice(item.name)), ['"id"', '"id"', '"2"', '"1"'])
  assert.deepEqual(children.map(item => slice(item.value)), [
    '9007199254740993', '1.20e+8', String.raw`"\u0061\n,:]"`, '[false,null,{}]',
  ])
  const pretty = formatJson(value)
  assert.equal(pretty, String.raw`{
  "id": 9007199254740993,
  "id": 1.20e+8,
  "2": "\u0061\n,:]",
  "1": [
    false,
    null,
    {}
  ]
}`)
  assert.equal(formatJson(pretty), pretty)
})

test('JSON validation covers scalar, invalid and empty drafts, and formatting keeps CRLF', () => {
  for (const value of ['null', 'true', '[]', '{}', '-0', '"{ [ , \\" ] }"']) {
    assert.equal(jsonProblem(value), '')
    assert.equal(formatJson(value), value)
  }
  for (const value of ['', '  ', 'not JSON', '{"a":1,}', '{"unfinished": ']) {
    assert.ok(jsonProblem(value))
    assert.throws(() => formatJson(value))
  }
  assert.equal(formatJson('[\r\n"example",42]'), '[\r\n  "example",\r\n  42\r\n]')
})

test('large arrays can be expanded progressively without dropping the remaining count', () => {
  const root = jsonRoot(JSON.stringify(Array.from({ length: 720 }, (_, i) => i)))
  const page = jsonChildren(root, 60)
  assert.equal(page.count, 720)
  assert.equal(page.children.length, 60)
  assert.equal(jsonChildren(root, 120).children.length, 120)
})

test('text decoding preserves Unicode and the BOM, with NUL or invalid UTF-8 handled as binary', () => {
  for (const value of ['', '\ufeffheader\r\n🐚', 'café', 'false', 'null']) {
    const bytes = new TextEncoder().encode(value).buffer
    const entry = enrichKeyEntry('key', bytes)
    assert.equal(entry.value, value)
    assert.equal(entry.size, bytes.byteLength)
    assert.equal(entry.type, ['false', 'null'].includes(value) ? 'json' : 'string')
    assert.equal(entry.rawBytes, bytes)
  }
  for (const bytes of [Uint8Array.of(0, 1, 2), Uint8Array.of(255, 254)]) {
    assert.equal(detectValueType(bytes.buffer), 'binary')
    assert.equal(enrichKeyEntry('key', bytes.buffer).rawBytes, bytes.buffer)
  }
})

test('hex pages have exact offsets, printable ASCII and an unpadded final row', () => {
  const bytes = new Uint8Array(bytePageSize + 6)
  bytes.set([0, 32, 65, 126, 127, 255], bytePageSize)
  const rows = byteRows(bytes.buffer, 0)
  assert.equal(rows.length * 8, bytePageSize)
  assert.deepEqual(byteRows(bytes.buffer, 1), [{
    offset: bytePageSize.toString(16).padStart(8, '0'), hex: '00 20 41 7e 7f ff', ascii: '. A~..',
  }])
  assert.deepEqual(byteRows(new ArrayBuffer(0), 0), [])
})
