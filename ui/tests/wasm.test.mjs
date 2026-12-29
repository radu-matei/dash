import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadModule } from './load-module.mjs'

const { inspectWasm } = await loadModule('src/components/wasm/client.ts')
const { bindingCounts, declaration, filterBindings } = await loadModule('src/components/wasm/wasmView.ts')

test('inspection requests only identify a component and optional dependency, including reserved characters', async t => {
  const signal = new AbortController().signal
  const get = t.mock.method(globalThis, 'fetch', async () => Response.json({
    component: 'worker', status: 'ok', format: 'component', wasi: ['Preview 2', 'Preview 3'],
    imports: null, exports: null, cached: true, wit: 'world example {}',
  }))
  const dependency = 'wasi:http/types@0.3.2+local&next'
  const result = await inspectWasm('worker', dependency, signal)
  const [url, options] = get.mock.calls[0].arguments
  assert.deepEqual(Object.fromEntries(new URL(url, 'http://localhost').searchParams), { component: 'worker', dependency })
  assert.equal(options.signal, signal)
  assert.deepEqual(result.imports, [])
  assert.deepEqual(result.exports, [])
  assert.deepEqual(result.wasi, ['Preview 2', 'Preview 3'])
  assert.equal(result.cached, true)
  assert.equal(result.wit, 'world example {}')
  await inspectWasm('worker')
  assert.equal(get.mock.calls[1].arguments[0], '/api/wasm?component=worker')
})

test('inspection distinguishes missing local builds and server errors from empty binaries', async t => {
  const get = t.mock.method(globalThis, 'fetch', async () => Response.json({
    component: 'worker', status: 'missing', message: 'Build this component first.',
  }))
  const result = await inspectWasm('worker')
  assert.equal(result.status, 'missing')
  assert.deepEqual(result.wasi, [])
  get.mock.mockImplementation(async () => Response.json({ error: 'Unknown dependency' }, { status: 404 }))
  await assert.rejects(inspectWasm('worker', 'missing'), /Unknown dependency/)
})

const bindings = [
  { kind: 'interface', name: 'wasi:http/types@0.3.2', functions: [
    { name: 'request.get-method', signature: 'func() -> method' },
    { name: 'request.get-headers', signature: 'func() -> headers' },
  ] },
  { kind: 'interface', name: 'wasi:http/types@0.2.9', functions: [
    { name: 'request.get-method', signature: 'func() -> method' },
  ] },
  { kind: 'interface', name: 'wasi:clocks/types@0.3.2' },
  { kind: 'function', name: 'tick', signature: 'async func(how-long: duration)' },
]

test('search combines package versions, methods and signatures without losing the full interface', () => {
  assert.deepEqual(bindingCounts(bindings), { interfaces: 3, functions: 4, other: 0 })
  const result = filterBindings(bindings, '  HTTP 0.3 GET-meTHoD ')
  assert.deepEqual(result, [{ ...bindings[0], functions: [bindings[0].functions[0]] }])
  assert.deepEqual(bindingCounts(result), { interfaces: 1, functions: 1, other: 0 })
  assert.deepEqual(filterBindings(bindings, 'wasi:http'), bindings.slice(0, 2))
  assert.deepEqual(filterBindings(bindings, 'duration'), [bindings[3]])
  assert.deepEqual(filterBindings(bindings, 'request.get-method get-headers'), [])
  assert.equal(filterBindings(bindings, '  '), bindings)
  assert.equal(bindings[0].functions.length, 2)
  assert.equal(declaration(bindings[3]), 'tick: async func(how-long: duration)')
})

test('core module imports match by namespace and function type, with memory and tables kept distinct', () => {
  const module = [
    { module: 'wasi_snapshot_preview1', name: 'fd_write', kind: 'function', signature: 'func(i32, i32, i32, i32) -> i32' },
    { module: 'env', name: 'memory', kind: 'memory' },
    { module: 'env', name: '__indirect_function_table', kind: 'table' },
  ]
  assert.deepEqual(bindingCounts(module), { interfaces: 0, functions: 1, other: 2 })
  assert.deepEqual(filterBindings(module, 'preview1 i32'), [module[0]])
  assert.deepEqual(filterBindings(module, 'env table'), [module[2]])
  assert.deepEqual(filterBindings(module, 'env'), module.slice(1))
})
