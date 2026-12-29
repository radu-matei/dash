import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadModule } from './load-module.mjs'

const { groupTraces, hasHttpRoot, traceCallCounts } = await loadModule('src/components/traces/traceUtils.ts')
const { invocations, applicationGraph, trafficGraph } = await loadModule('src/components/overview/model.ts')
const { activityView, callBreakdown, callPath, filterCalls, record } = await loadModule('src/components/overview/activity.ts')
const { traceTiming } = await loadModule('src/components/metrics/timing.ts')

const app = {
  components: [{ id: 'api' }, { id: 'worker' }],
  triggers: [{ type: 'http', component: 'api', route: '/...' }, { type: 'http', component: 'worker', private: true }],
}
const span = (spanId, name, parentId, attrs) => ({
  traceId: 'request', spanId, name, parentId, attrs, durationMs: 1, startTime: '2026-01-01T00:00:00Z',
})
const http = span('root', 'GET /', undefined, { 'http.route': '/...', 'http.request.method': 'GET' })
const api = span('a', 'execute_wasm_component api', 'root')
const worker = span('b', 'execute_wasm_component worker', 'a')

test('one HTTP trace includes entry, private service and self calls while other spans do not add calls', () => {
  const spans = [
    { ...span('root', 'load_manifest'), traceId: 'startup' },
    span('db', 'spin_sqlite.execute', 'c'), { ...worker, spanId: 'c', parentId: 'b' },
    { ...worker, parentId: 'client' }, api, http, span('x', 'execute_wasm_component dash-kv-explorer', 'root'),
    span('client', 'POST', 'a', { 'http.request.method': 'POST', 'url.full': 'http://worker.spin.internal/process' }),
  ]
  const traces = groupTraces(spans, new Map())
  assert.equal(traces.length, 2)
  assert.deepEqual(traces.filter(hasHttpRoot).map(t => t.traceId), ['request'])
  const counts = traceCallCounts(spans, app)
  const calls = invocations(spans, app)
  assert.equal(counts.get('request'), 3)
  assert.equal(counts.has('startup'), false)
  assert.equal(counts.get('request'), calls.length)
  assert.deepEqual(callBreakdown(calls), { traces: 1, entries: 1, internal: 2, unknown: 0 })
  assert.deepEqual(filterCalls(calls, 'internal worker', false).map(c => c.spanId), ['c', 'b'])
  assert.equal(calls.find(c => c.spanId === 'b').operation, 'POST /process')
})

test('one test trace can contain multiple HTTP entries without an HTTP root', () => {
  const spans = [span('test', 'Hurl sample'), { ...http, parentId: 'test' }, api,
    { ...http, spanId: 'second', parentId: 'test' }, { ...api, spanId: 'other', parentId: 'second' }]
  assert.equal(hasHttpRoot(groupTraces(spans, new Map())[0]), false)
  assert.deepEqual(callBreakdown(invocations(spans, app)), { traces: 1, entries: 2, internal: 0, unknown: 0 })
})

test('concurrent WASI 0.3 calls keep detached service traces separate from incoming requests', () => {
  // Spin 4.4.0 shape. The two workers export on different traces and their
  // source paths look related. Give them identical times and reused span IDs.
  const service = {
    components: [{ id: 'quotes', allowedOutboundHosts: ['http://pricing.spin.internal'] }, { id: 'pricing' }],
    triggers: [{ type: 'http', component: 'quotes', route: '/...' }, { type: 'http', component: 'pricing', private: true }],
  }
  const spans = ['tea', 'coffee', 'cocoa'].flatMap(item => {
    const handler = id => span('handler', 'execute_wasm_component ' + id, 'http', { 'code.namespace': 'spin_trigger_http::wasip3' })
    const request = span('http', 'GET /...', 'upstream', {
      'code.namespace': 'spin_trigger_http::server', 'http.request.method': 'GET',
      'http.response.status_code': '200', 'http.route': '/...', 'url.path': '/' + item,
    })
    const chained = span('http', 'GET', undefined, {
      'code.namespace': 'spin_factor_outbound_http::wasi', 'http.request.method': 'GET',
      'url.full': 'http://pricing.spin.internal/price/' + item,
    })
    return [
      { ...handler('pricing'), traceId: 'client-' + item },
      { ...chained, durationMs: 42, traceId: 'client-' + item },
      { ...handler('quotes'), traceId: 'entry-' + item },
      { ...request, durationMs: 85, traceId: 'entry-' + item },
    ]
  })
  const calls = invocations(spans, service)
  assert.deepEqual(callBreakdown(calls), { traces: 6, entries: 3, internal: 3, unknown: 0 })
  const internal = filterCalls(calls, 'internal', false)
  assert.deepEqual(filterCalls(calls, 'detached pricing', false), internal)
  const index = new Map(calls.map(c => [c.key, c]))
  assert.deepEqual(internal.map(c => c.operation), ['GET /price/tea', 'GET /price/coffee', 'GET /price/cocoa'])
  for (const call of internal) {
    assert.equal(call.source, undefined)
    assert.equal(call.parentKey, undefined)
    assert.deepEqual(callPath(index, call), [call])
  }
  const graph = trafficGraph(applicationGraph(service, true, false), calls)
  assert.deepEqual(graph.edges, [{ from: 'trigger:http', to: 'component:quotes' }])
  assert.ok(graph.nodes.some(n => n.id === 'component:pricing'))
  const traces = groupTraces(spans, new Map([['/...', 'quotes']]))
  assert.equal(traces.length, 6)
  assert.equal(traces.filter(t => t.clientRoot && t.responseMs == null).length, 3)
  assert.equal(traces.filter(t => t.incomplete && hasHttpRoot(t)).length, 3)
  assert.equal(traceTiming(traces, '').responseP95, 85)
  const pricing = traceTiming(traces, 'pricing', service)
  assert.equal(pricing.responses, 3)
  assert.equal(pricing.responseP95, 42)
  assert.ok(pricing.requests.every(r => r.internal))
})

test('a late caller fills in a chain only inside the same trace, even for a public target', () => {
  const client = {
    ...span('client', 'GET', 'a', {
      'http.route': '/...', 'http.request.method': 'GET', 'url.full': 'http://api.spin.alt/process',
    }),
    kind: 'client',
  }
  const inner = { ...api, spanId: 'callee', parentId: 'client' }
  const detached = [client, inner, { ...api, traceId: 'unrelated' }]
  const [before] = invocations(detached, app)
  assert.equal(before.chained, true)
  assert.equal(before.source, undefined)
  assert.equal(before.operation, 'GET /process')
  const [after] = invocations([...detached, api, http], app)
  assert.equal(after.source, 'component:api')
  assert.equal(after.parentKey, 'request/a')
  assert.equal(before.source, undefined)
})

test('a failed parent handler does not mark its direct child as failed', () => {
  const calls = invocations([{ ...api, status: 'ERROR' }, worker], app)
  assert.deepEqual(calls.map(c => c.failed), [true, false])
})

test('server role preserves the local response with a missing upstream parent but multiple entries are ambiguous', () => {
  const server = { ...http, kind: 'server', parentId: 'remote', durationMs: 42 }
  const [trace] = groupTraces([api, server], new Map())
  assert.equal(trace.incomplete, true)
  assert.equal(trace.responseMs, 42)
  assert.equal(invocations([server, api], app)[0].source, 'trigger:http')
  const second = { ...server, spanId: 'second', durationMs: 23 }
  assert.equal(groupTraces([api, server, second], new Map())[0].responseMs, undefined)
  const root = { ...server, parentId: undefined, kind: 'client' }
  const [outbound] = groupTraces([api, root], new Map())
  assert.equal(outbound.clientRoot, true)
  assert.equal(hasHttpRoot(outbound), false)
  assert.equal(invocations([root, api], app)[0].source, undefined)
})

test('origin filters distinguish the caller from words in the operation path', () => {
  const calls = invocations([{ ...http, attrs: { ...http.attrs, 'url.path': '/internal' } },
    api, { ...worker, attrs: { 'url.path': '/entry' } }], app)
  assert.deepEqual(filterCalls(calls, 'entry', false).map(c => c.component), ['api'])
  assert.deepEqual(filterCalls(calls, 'internal', false).map(c => c.component), ['worker'])
  assert.deepEqual(filterCalls(calls, '/internal', false).map(c => c.component), ['api'])
})

test('a late parent resolves a public route as an internal call without changing a paused view', () => {
  const partial = [{ ...http, parentId: 'caller' }, api]
  assert.equal(hasHttpRoot(groupTraces(partial, new Map())[0]), false)
  const snapshot = record(invocations(partial, app), '')
  const calls = invocations([...partial, { ...api, spanId: 'caller', parentId: 'outer' },
    { ...http, spanId: 'outer' }], app)
  assert.deepEqual(callBreakdown(activityView(calls, snapshot).mapCalls), { traces: 1, entries: 0, internal: 0, unknown: 1 })
  assert.deepEqual(filterCalls(calls, 'internal', false).map(c => c.component), ['api'])
  assert.deepEqual(callBreakdown(calls), { traces: 1, entries: 1, internal: 1, unknown: 0 })
})

test('the 60-call playback window does not truncate counts for a busy application', () => {
  const spans = Array.from({ length: 9 }, (_, i) => [http, api, ...Array.from({ length: i ? 10 : 7 },
    (_, n) => ({ ...worker, spanId: 'b' + n }))].map(s => ({ ...s, traceId: String(i) }))).flat()
  const view = activityView(invocations(spans, app), null)
  assert.equal(view.steps.length, 60)
  assert.deepEqual(callBreakdown(view.mapCalls), { traces: 9, entries: 9, internal: 87, unknown: 0 })
  assert.equal([...traceCallCounts(spans, app).values()].reduce((a, b) => a + b), 96)
})
