import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadModule } from './load-module.mjs'

const { serviceOperations, groupServices, withServices } = await loadModule('src/components/overview/trafficServices.ts')
const { invocations, applicationGraph, trafficGraph } = await loadModule('src/components/overview/model.ts')
const { record, seekCall } = await loadModule('src/components/overview/activity.ts')

const router = {
  id: 'api', allowedOutboundHosts: ['{{ model_origin }}', '{{ private_origin }}'],
  keyValueStores: ['sessions'], sqliteDatabases: ['default'],
}
const app = {
  listenAddr: 'http://localhost:3000', triggers: [], components: [
    router,
    { id: 'worker', sqliteDatabases: ['default'], keyValueStores: ['sessions', 'scratch'] },
    { id: 'tools', sqliteDatabases: ['orders', 'inventory'] },
  ],
  overviewVariables: [
    { key: 'model_origin', value: 'http://127.0.0.1:8089' },
    { key: 'private_origin', secret: true },
  ],
}
const span = (spanId, name, parentId, attrs, traceId = 't') => ({
  traceId, spanId, name, parentId, attrs, startTime: '2026-01-01T10:00:00.000Z', durationMs: 0.125, status: 'OK',
})
const sqlite = { 'db.system.name': 'sqlite' }
const api = span('a', 'execute_wasm_component api')
const worker = span('b', 'execute_wasm_component worker', 'a')
const client = (id, url, parent = 'a') => span(id, 'GET', parent, {
  'http.request.method': 'GET', 'code.namespace': 'spin_factor_outbound_http::wasi',
  'http.response.status_code': '503', 'url.full': url,
})

test('only observed external requests become services, with origin and status but no raw URL', () => {
  const ops = serviceOperations([
    api, client('1', 'http://canary:canary@127.0.0.1:8089/canary?q=canary#canary'),
    client('2', 'https://canary.example.org/private'), client('3', 'http://foo.spin.internal/'),
    client('4', 'http://worker.spin.alt/foo'), client('5', 'https://self.alt/data'),
    client('6', '/relative'), client('7', 'http://127.0.0.1:3000/api'),
    span('8', 'GET /api', 'a', { 'http.route': '/api', 'http.request.method': 'GET', 'url.full': 'https://canary' }),
  ], app)
  assert.deepEqual(ops.map(op => op.service.name), ['127.0.0.1:8089', 'Hidden host'])
  assert.deepEqual(ops.map(op => [op.operation, op.failed, op.status]), [['GET', true, '503'], ['GET', true, '503']])
  assert.doesNotMatch(JSON.stringify(ops), /canary/i)
  assert.deepEqual(serviceOperations([api, worker], app), [])
})

test('a concurrent service operation needs a parent handler in its exact trace', () => {
  const spans = [
    api, { ...worker, traceId: 'other' },
    { ...span('same', 'spin_key_value.get', 'a', {}, 'other'), kind: 'client' },
    { ...span('detached', 'sqlite.query', undefined, sqlite), kind: 'client' },
    { ...span('server', 'GET', 'a', { 'http.request.method': 'GET', 'url.full': 'https://other.example/test' }), kind: 'server' },
    { ...span('operation', 'spin_key_value.get', 'b', {}, 'other'), kind: 'client' },
  ]
  const operations = serviceOperations(spans, app)
  assert.deepEqual(operations.map(op => [op.handlerKey, op.component, op.spanId]), [['other/b', 'worker', 'operation']])
})

test('SQLite and KV bindings join across callers and repeated handlers', () => {
  const spans = [
    api, worker, span('c', 'execute_wasm_component tools', 'b'), span('d', 'execute_wasm_component worker', 'a'),
    span('1', 'spin_key_value.get', 'a', { key: 'canary' }),
    span('2', 'spin_key_value.open', 'b', { name: 'sessions' }),
    span('3', 'spin_sqlite.execute', 'b', { 'sqlite.backend': '/canary/app.db', query: 'canary' }),
    span('4', 'spin_sqlite.open', 'd', sqlite),
    span('5', 'spin_sqlite.execute', 'c'), span('6', 'spin_sqlite.execute', 'a'),
  ]
  const ops = serviceOperations(spans, app)
  assert.deepEqual(ops.map(op => op.spanId), ['1', '2', '3', '4', '6'])
  const { nodes, edges } = groupServices(ops)
  assert.equal(nodes.size, 2)
  assert.equal(edges.size, 4)
  assert.equal(ops[0].service.id, ops[1].service.id)
  assert.equal(ops[2].service.id, ops[3].service.id)
  assert.equal(ops[2].service.id, ops[4].service.id)
  assert.doesNotMatch(JSON.stringify(ops), /canary/)
  const manifest = applicationGraph(app, true, false)
  const calls = invocations(spans, app)
  const graph = withServices(trafficGraph(manifest, calls), manifest.nodes, { nodes, edges })
  assert.deepEqual(graph.nodes.filter(n => n.selection.kind === 'activity').map(n => n.name), ['sessions', 'default'])
  const replay = seekCall(record(calls, '', undefined, calls, ops), 0, true)
  assert.equal(replay.calls.length, 4)
  assert.deepEqual(replay.operations.map(op => op.spanId), ['1', '2', '3', '4', '6'])
})

test('only known KV labels resolve when more than one store is bound', () => {
  const ops = serviceOperations([
    worker, span('1', 'spin_key_value.open', 'b', { name: 'sessions' }),
    span('2', 'wasi_key_value.get', 'b'), span('3', 'spin_key_value.open', 'b', { name: 'canary' }),
  ], app)
  assert.deepEqual(ops.map(op => op.service.name), ['sessions', 'Unknown binding', 'Unknown binding'])
  assert.doesNotMatch(JSON.stringify(ops), /canary/)
})

test('database names and paths never disambiguate multiple or missing bindings', () => {
  const hints = { database: 'default', 'sqlite.backend': '/canary/app.db', 'db.namespace': 'default', 'db.name': 'default' }
  const spans = [
    worker, span('1', 'spin_sqlite.open', 'b', hints),
    span('2', 'spin_sqlite.execute', 'b', { 'sqlite.backend': hints['sqlite.backend'] }),
    span('3', 'sqlite.query', 'b', { ...sqlite, ...hints, 'code.namespace': 'spin_factor_sqlite::host' }),
  ]
  for (const sqliteDatabases of [['default', 'orders'], [], undefined]) {
    const components = [{ id: 'worker', sqliteDatabases }]
    assert.deepEqual(serviceOperations(spans, { ...app, components }), [])
  }
  assert.deepEqual(serviceOperations(spans, app).map(op => op.operation), ['Open', 'Execute', 'Query'])
})

test('failed connection attempts remain unattributed, failed statements retain their binding', () => {
  const ops = serviceOperations([
    api, worker, { ...span('1', 'spin_sqlite.open', 'a', { database: 'canary' }), status: 'ERROR' },
    { ...span('2', 'spin_sqlite.execute', 'b', sqlite), status: 'ERROR' },
  ], app)
  assert.deepEqual(ops.map(op => [op.spanId, op.service.binding, op.failed]), [['2', 'default', true]])
})

test('reused span identifiers stay associated with the caller in their trace', () => {
  const spans = [
    worker, span('1', 'spin_sqlite.open', 'b', sqlite),
    span('b', 'execute_wasm_component tools', undefined, {}, 'later'),
    span('2', 'spin_sqlite.execute', 'b', sqlite, 'later'),
  ]
  const ops = serviceOperations(spans.reverse(), app)
  assert.deepEqual(ops.map(op => [op.spanId, op.service.binding]), [['1', 'default']])
  assert.deepEqual(serviceOperations(spans.filter(s => s.traceId === 'later'), app), [])
})

test('a SQLite binding and an HTTP origin coexist with distinct operation counts', () => {
  const spans = [
    api, worker, client('1', 'http://127.0.0.1:8089/v1/models'),
    span('2', 'spin_sqlite.open', 'a', sqlite),
    span('3', 'spin_sqlite.execute', 'a', sqlite),
    span('4', 'spin_sqlite.execute', 'b', sqlite),
  ]
  const ops = serviceOperations(spans, app)
  const activity = groupServices(ops)
  assert.equal(activity.nodes.size, 2)
  assert.deepEqual(ops.map(op => [op.service.name, op.operation, op.handlerKey]), [
    ['127.0.0.1:8089', 'GET', 't/a'], ['default', 'Open', 't/a'],
    ['default', 'Execute', 't/a'], ['default', 'Execute', 't/b'],
  ])
  assert.equal(activity.edges.size, 3)
})

test('legacy SQL names and database attributes cannot identify a Spin operation', () => {
  const ops = serviceOperations([
    api, worker,
    span('1', 'SELECT canary', 'b', { 'db.system.name': 'sqlite', 'db.namespace': 'default' }),
    span('2', 'SELECT canary', 'b', { 'db.system': 'sqlite', 'db.name': 'canary' }),
    span('3', 'SELECT canary', 'a', { 'db.system': 'sqlite', 'db.name': '/canary/other.db' }),
    span('4', 'SELECT canary', 'a', { 'db.system.name': 'sqlite' }),
    span('5', 'SELECT canary', 'a', { 'db.system': 'sqlite', database: 'default' }),
    span('6', 'SELECT canary', 'a', { 'db.system': 'sqlite', 'code.namespace': 'spin_factor_sqlite::host' }),
  ], app)
  assert.deepEqual(ops.map(op => op.spanId), ['6'])
  assert.ok(ops.every(op => op.service.binding === 'default' && op.operation === 'Query'))
  assert.doesNotMatch(JSON.stringify(ops), /canary/)
})

test('identical binding labels in KV and SQLite remain distinct services', () => {
  const ops = serviceOperations([api, span('1', 'spin_key_value.get', 'a'), span('2', 'spin_sqlite.open', 'a')], {
    ...app, components: [{ ...router, keyValueStores: ['default'] }],
  })
  assert.deepEqual(ops.map(op => [op.service.kind, op.service.name]), [['kv', 'default'], ['sqlite', 'default']])
  assert.equal(groupServices(ops).nodes.size, 2)
})

test('nested and partial spans respect trace, handler and explorer boundaries regardless of export order', () => {
  const spans = [
    api, worker, span('x', 'other', 'b'), span('1', 'spin_sqlite.execute', 'x', sqlite),
    span('y', 'execute_wasm_component missing', 'a'), span('2', 'spin_key_value.get', 'y'),
    span('3', 'spin_key_value.open', 'b', { name: 'sessions' }),
    span('m', 'execute_wasm_component dash-kv-explorer', 'a'), span('4', 'spin_key_value.get_keys', 'm'),
    span('5', 'spin_sqlite.execute', 'b', {}, 'no-match'), span('6', 'spin_key_value.get', 'orphan'),
    span('loop', 'wrapper', 'loop'), span('7', 'spin_key_value.get', 'loop'),
  ]
  const ops = serviceOperations(spans, app)
  assert.deepEqual(ops, serviceOperations(spans.reverse(), app))
  assert.deepEqual(ops.map(op => [op.spanId, op.component, op.handlerKey]), [
    ['1', 'worker', 't/b'], ['3', 'worker', 't/b'],
  ])
  const graph = withServices({ nodes: [], edges: [] }, applicationGraph(app, true, false).nodes, groupServices([ops[1]]))
  assert.deepEqual(graph.nodes.map(n => n.name), ['worker', 'sessions'])
  assert.equal(graph.edges.length, 1)
})

test('factor labels never surface renamed SQL, topics, keys or prompts', () => {
  const ops = serviceOperations([
    api, span('1', 'select canary', 'a', { 'db.system.name': 'mysql' }),
    span('2', 'spin_outbound_pg.query', 'a', { statement: 'canary' }),
    span('3', 'GET', 'a', { 'db.system.name': 'redis', key: 'canary' }),
    span('4', 'spin_outbound_mqtt.publish', 'a', { topic: 'canary' }),
    span('5', 'spin_llm.infer', 'a', { model: 'canary', prompt: 'canary' }),
    span('6', 'spin_variables.get', 'a', { name: 'canary' }),
  ], app)
  assert.deepEqual(ops.map(op => op.service.kind), ['mysql', 'postgres', 'redis', 'mqtt', 'llm'])
  assert.doesNotMatch(JSON.stringify(ops), /canary/)
})

test('service volume and arrival order do not change layout, frozen evidence or handler steps', () => {
  const spans = [api, worker, span('1', 'spin_key_value.get', 'a'), span('2', 'spin_sqlite.open', 'b', sqlite)]
  const calls = invocations(spans, app)
  const ops = serviceOperations(spans, app)
  const recording = record(calls, '', undefined, calls, ops)
  const updated = serviceOperations([...spans, span('3', 'spin_key_value.set', 'a')], app)
  const manifest = applicationGraph(app, true, false)
  const graph = activity => withServices(trafficGraph(manifest, calls), manifest.nodes, groupServices(activity))
  assert.deepEqual(graph([...updated].reverse()), graph(ops))
  const playing = seekCall(recording, 0, true)
  assert.equal(playing.calls.length, 2)
  assert.equal(playing.operations.length, 2)
  assert.equal(updated.length, 3)
  assert.equal(playing.operations.filter(op => op.handlerKey === playing.calls[0].key).length, 1)
})
