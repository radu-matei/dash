import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadModule } from './load-module.mjs'

const { componentSpans, activityRows } = await loadModule('src/components/overview/componentSpans.ts')
const hostCalls = (spans, app) => componentSpans(spans, app).hosts
const { serviceOperations } = await loadModule('src/components/overview/trafficServices.ts')

const app = {
  components: [
    { id: 'api', sqliteDatabases: ['default'], variables: { canary: 'canary' }, files: [{ source: '/canary' }] },
    { id: 'worker', sqliteDatabases: ['instance-db', 'default'] },
    { id: 'dash-kv-explorer' },
  ],
}
const span = (spanId, name, parentId, attrs) => ({
  traceId: 't', spanId, name, parentId, attrs, status: 'OK',
  startTime: '2026-01-01T10:00:00.000000102Z', durationMs: 0.125,
})
const api = span('a', 'execute_wasm_component api')
const worker = span('b', 'execute_wasm_component worker', 'a')
const wasi = (id, module, fn) => span(id, 'wit-bindgen import', 'b', { module, function: fn })
const local = { 'db.system.name': 'sqlite', 'spin.sqlite.scope': 'instance' }
const shared = { 'db.system.name': 'sqlite', 'spin.sqlite.scope': 'shared' }

test('host calls need an observed span and a recorded parent handler in the same trace', () => {
  const variable = span('v', 'spin_variables.get', 'wrapper', { component_id: 'api', key: 'canary' })
  const spans = [
    api, worker, span('wrapper', 'custom span', 'b'), variable, variable,
    { ...worker, traceId: 'other' }, { ...span('v', 'spin_variables.get', 'b'), traceId: 'other' },
    span('unseen', 'execute_wasm_component unknown', 'a'), span('1', 'spin_variables.get', 'unseen'),
    span('x', 'execute_wasm_component dash-kv-explorer', 'a'), span('2', 'spin_variables.get', 'x'),
    span('3', 'spin_variables.get', 'missing', { component_id: 'api' }),
    span('loop', 'wrapper', 'loop'), span('4', 'spin_variables.get', 'loop'),
    { ...span('5', 'spin_variables.get', 'a'), traceId: 'other' },
    span('6', 'spin_variables.get'),
  ]
  assert.deepEqual(hostCalls([api, worker], app), [])
  assert.deepEqual(hostCalls(spans, app).map(c => [c.handlerKey, c.component, c.spanId]).sort(), [
    ['other/b', 'worker', 'v'], ['t/b', 'worker', 'v'],
  ])
})

test('variable lookups retain precise timing, failure and handler identity without inputs or provider work', () => {
  const failed = {
    ...span('z', 'spin_variables.get', 'b', { key: 'canary', value: 'canary' }),
    startTime: '2026-01-01T10:00:00.000000101Z', status: 'ERROR', events: [{ name: 'canary' }],
  }
  const spans = [
    api, worker, span('a1', 'spin_config.get', 'a'), span('inner', 'spin_variables.get', 'a1'),
    span('a2', 'wasi_config.get', 'a'), span('inner2', 'spin_variables.get', 'a2'),
    span('a3', 'wasi_config.get_all', 'a'), failed,
    span('p', 'spin_variables.get_from_env', 'z'), span('p2', 'spin_variables.get_from_vault', 'z'),
    span('p3', 'spin_variables.get.canary', 'b'),
  ]
  const calls = hostCalls(spans, app)
  assert.deepEqual(calls, hostCalls(spans.reverse(), app))
  assert.deepEqual(calls[0], {
    component: 'worker', handlerKey: 't/b', traceId: 't', spanId: 'z', category: 'Variables', operation: 'Get',
    time: failed.startTime, duration: 0.125, failed: true,
  })
  assert.deepEqual(calls.map(c => [c.spanId, c.operation]), [
    ['z', 'Get'], ['a1', 'Get'], ['a2', 'Get'], ['a3', 'Get all'],
  ])
  assert.doesNotMatch(JSON.stringify(calls), /canary/)
})

test('Wasmtime imports recognize built-ins and keep unfamiliar methods in a generic group', () => {
  const calls = hostCalls([
    api, worker,
    { ...wasi('1', 'types', '[method]descriptor.open-at'), events: [{ name: 'call', attrs: { path: '/canary' } }] },
    wasi('2', 'preopens', 'get-directories'), wasi('3', 'monotonic-clock', 'now'),
    wasi('4', 'random', 'get-random-bytes'), wasi('5', 'streams', '[method]input-stream.blocking-read'),
    wasi('6', 'environment', 'get-environment'), wasi('7', 'types', '[method]descriptor.read-via-stream'),
    wasi('8', 'types', '[method]tcp-socket.connect'), wasi('9', 'types', '[method]descriptor.open-at /canary'),
    wasi('10', 'http', '[method]descriptor.read'), wasi('11', 'types', 'get-environment'),
    { ...wasi('12', 'preopens', 'get-directories'), name: 'wit-bindgen export' },
    span('13', 'wit-bindgen import', 'a'), span('14', 'read /canary', 'a'),
    span('15', 'spin_key_value.get', 'a'), span('16', 'wasi_key_value.get', 'a'),
    span('17', 'spin_outbound_http.send_request', 'a'), span('18', 'spin_outbound_pg.query', 'a'),
    span('19', 'spin_llm.infer', 'a'), span('20', 'spin_outbound_mqtt.publish', 'a'),
  ], app)
  assert.deepEqual(calls.map(c => [c.category, c.operation]), [
    ['Filesystem', 'Open at'], ['Other host calls', 'types · get-environment'],
    ['Filesystem', 'Get directories'], ['Clocks', 'Now'],
    ['Random', 'Get random bytes'], ['I/O', 'Blocking read'], ['CLI', 'Get environment'],
    ['Filesystem', 'Read via stream'],
  ])
  assert.doesNotMatch(JSON.stringify(calls), /canary|descriptor|wit-bindgen/)
})

test('only explicit private SQLite operations are host calls and shared bindings remain services', () => {
  const hints = { database: 'instance-db', 'sqlite.backend': '/canary/worker.db', query: 'SELECT canary' }
  const spans = [
    api, worker, span('1', 'spin_sqlite.open', 'b', { ...local, ...hints }),
    { ...span('2', 'spin_sqlite.execute', 'b', local), status: 'ERROR' },
    span('3', 'sqlite.query', 'b', { ...local, 'code.namespace': 'spin_factor_sqlite::host' }),
    span('4', 'spin_sqlite.execute', 'b', shared), span('5', 'spin_sqlite.execute', 'a', hints),
    span('6', 'spin_sqlite.execute', 'b', hints), span('7', 'spin_sqlite.open', 'b', { 'spin.sqlite.scope': 'private' }),
    span('8', 'sqlite.query', 'b', local), span('9', 'spin_sqlite.canary', 'b', local),
  ]
  const calls = hostCalls(spans, app)
  assert.deepEqual(calls.map(c => [c.spanId, c.category, c.operation, c.failed]), [
    ['1', 'Instance SQLite', 'Open', false], ['2', 'Instance SQLite', 'Execute', true],
    ['3', 'Instance SQLite', 'Query', false],
  ])
  const services = serviceOperations(spans, app)
  assert.deepEqual(services.map(s => [s.spanId, s.service.binding]), [['4', 'default'], ['5', 'default']])
  assert.doesNotMatch(JSON.stringify([calls, services]), /instance-db|canary/)
  const ambiguous = [worker, span('x', 'spin_sqlite.execute', 'b', hints)]
  const single = { components: [{ id: 'worker', sqliteDatabases: ['instance-db'] }] }
  assert.deepEqual(hostCalls(ambiguous, single), [])
  assert.deepEqual(serviceOperations(ambiguous, single), [])
})

test('new WIT interfaces, extension factors and runtime client scopes need no registry update', () => {
  const calls = hostCalls([
    api, worker, wasi('1', 'ledger', '[method]account.reserve'),
    wasi('2', 'example:inventory/warehouse@1.2.0', 'restock'),
    wasi('3', 'types', '[method]descriptor.future-method'),
    span('4', 'spin_future_factor.transcode', 'b'),
    span('5', 'text with canary', 'b', { 'code.module.name': 'example_extension::host::handler' }),
    { ...span('6', 'arbitrary text canary', 'b'), kind: 'client', scope: 'spin' },
    { ...span('7', 'not_a_boundary', 'b'), kind: 'internal', scope: 'spin' },
    { ...span('8', 'client', 'b'), kind: 'client' },
    span('9', 'spin_trigger_future.run', 'b'),
    span('10', 'spin_custom.lookup canary', 'b'),
    { ...span('11', 'spin_custom.lookup', 'b'), scope: 'guest-instrumentation' },
    span('12', 'spin_custom.lookup', 'b', { 'db.system.name': 'something-else' }),
    { ...wasi('13', 'new format', 'canary?args'), scope: 'spin' },
  ], app)
  assert.deepEqual(calls.map(c => [c.spanId, c.category, c.operation]), [
    ['1', 'Other host calls', 'ledger · reserve'], ['13', 'Other host calls', 'WIT import'], ['2', 'Other host calls', 'warehouse · restock'],
    ['3', 'Filesystem', 'Future method'], ['4', 'Other host calls', 'spin_future_factor · transcode'],
    ['5', 'Other host calls', 'example_extension'], ['6', 'Other host calls', 'Host operation'],
  ])
  assert.doesNotMatch(JSON.stringify(calls), /canary/)
})

test('implementation and service spans replace the import boundary exactly once', () => {
  const spans = [api, worker, wasi('a1', 'variables', 'get'), span('impl', 'spin_variables.get', 'a1'),
    wasi('b1', 'storage', 'open'), span('kv', 'spin_key_value.open', 'b1'),
    wasi('c1', 'store', 'query'), span('wrap', 'wrapper', 'c1'), span('op', 'spin_future.query', 'wrap'),
    wasi('d1', 'sqlite', 'execute'), span('db', 'spin_sqlite.execute', 'd1')]
  assert.deepEqual(hostCalls(spans.reverse(), app).map(c => c.spanId), ['impl', 'op'])
  assert.deepEqual(serviceOperations(spans, app).map(s => s.spanId), ['kv'])
})

test('guest spans can call back into Spin without introducing extra handlers or services', async () => {
  const { invocations } = await loadModule('src/components/overview/model.ts')
  const guest = (id, name, parentId, status = 'OK') => ({
    ...span(id, name, parentId, { component_id: 'api', query: 'canary' }), scope: 'demo-library', status,
  })
  const spans = [api, worker, guest('outer', 'run', 'b'), guest('inner', 'execute_wasm_component api', 'outer'),
    guest('event', 'spin_key_value.get', 'inner', 'ERROR'), guest('root', 'standalone'),
    guest('query', 'SELECT canary', 'b'), span('h', 'spin_variables.get', 'inner'),
    span('k', 'spin_key_value.get', 'outer'), { ...span('f', 'spin_config.get', 'b'), status: 'ERROR' }]
  const { hosts, guests } = componentSpans(spans, app)
  assert.equal(guests.length, 4)
  assert.ok([...hosts, ...guests].every(c => c.handlerKey === 't/b' && c.component === 'worker'))
  assert.doesNotMatch(JSON.stringify(guests), /canary/)
  assert.equal(invocations(spans, app).length, 2)
  assert.deepEqual(serviceOperations(spans, app).map(s => [s.handlerKey, s.spanId]), [['t/b', 'k']])
  const collapsed = activityRows(hosts, guests, false, false).get('worker')
  assert.deepEqual(collapsed.map(row => row.calls.map(c => c.spanId)), [['event'], ['f']])
  const open = activityRows(hosts, guests, true, true).get('worker')
  assert.deepEqual(open.map(row => [row.category, row.calls.length]), [['Guest spans', 4], ['Variables', 2]])
})
