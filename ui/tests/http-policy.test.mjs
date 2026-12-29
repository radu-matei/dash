import test from 'node:test'
import assert from 'node:assert/strict'
import { loadModule } from './load-module.mjs'

const { httpPolicy } = await loadModule('src/components/wasm/httpPolicy.ts')
const p3 = { status: 'ok', wasi: ['Preview 2', 'Preview 3'], exports: [{ name: 'wasi:http/handler@0.3.2' }] }
const p2 = { status: 'ok', exports: [{ name: 'wasi:http/incoming-handler@0.2.0' }] }

test('only Preview 3 HTTP handlers show request limits', () => {
  assert.deepEqual(httpPolicy(p2, { version: '4.4.0' }).fields, [])
  assert.equal(httpPolicy(p3).version, 3)
  assert.equal(httpPolicy({ ...p3, exports: [] }), undefined)
  assert.equal(httpPolicy({ ...p3, status: 'unsupported' }), undefined)
  assert.equal(httpPolicy({ ...p3, exports: [...p3.exports, ...p2.exports] }), undefined)
})

test('preserves explicit limits and only displays defaults for verified versions', () => {
  const values = runtime => httpPolicy(p3, runtime).fields.map(([, v]) => v)
  assert.deepEqual(values({ version: '4.4.0' }), ['128', '16', '1s', 'None'])
  assert.deepEqual(values({ reuse: '1' }), ['1', 'Spin default', 'Spin default', 'Spin default'])
  assert.deepEqual(values({ reuse: '2..8', idleTimeout: '20ms' }), ['2..8', 'Spin default', '20ms', 'Spin default'])
})
