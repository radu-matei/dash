import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadModule } from './load-module.mjs'

const { applicationGraph, trafficGraph, invocations } = await loadModule('src/components/overview/model.ts')
const { serviceOperations } = await loadModule('src/components/overview/trafficServices.ts')
const { traceCallCounts, groupTraces, buildRouteMap } = await loadModule('src/components/traces/traceUtils.ts')
const { operationSamples } = await loadModule('src/components/metrics/operations.ts')
const { traceTiming } = await loadModule('src/components/metrics/timing.ts')

const http = { type: 'http', component: 'inbox', route: '/latest' }
const redis = { type: 'redis', component: 'subscriber', channel: 'dash.messages', address: '{{ redis_url }}' }
const app = {
  triggers: [http, redis], variableKeys: ['redis_url'],
  components: [
    { id: 'inbox', triggers: [http], keyValueStores: ['default'] },
    { id: 'subscriber', triggers: [redis], keyValueStores: ['default'] },
  ],
}
const span = (spanId, name, parentId, attrs, kind) => ({
  traceId: 'message', scope: 'spin', spanId, name, parentId, attrs, kind,
  component: 'spin', startTime: '2026-01-01T10:00:00Z', durationMs: 1, status: 'OK',
})
// Spin 4.4.0 records a receive span around the delivery and KV operations.
const receive = span('r', 'dash.messages receive', undefined, {
  'code.namespace': 'spin_trigger_redis', 'messaging.operation': 'receive', 'messaging.system': 'redis',
}, 'consumer')
const store = span('s', 'spin_key_value.set', 'r')
const request = { ...span('r', 'GET /latest', undefined, {
  'http.request.method': 'GET', 'http.route': '/latest',
}, 'server'), traceId: 'request' }
const httpCall = { ...span('h', 'execute_wasm_component inbox', 'r'), traceId: 'request' }

test('HTTP and Redis enter separately and a broker variable belongs to the trigger', () => {
  const structure = applicationGraph(app, true, true)
  assert.ok(structure.edges.some(e => e.from === 'trigger:redis' && e.to === 'variable:redis_url'))
  assert.equal(structure.nodes.find(n => n.id === 'component:subscriber').detail, 'Redis subscriber')
  const spans = [store, httpCall, receive, request]
  const calls = invocations(spans, app)
  const traffic = trafficGraph(structure, calls)
  assert.deepEqual(traffic.edges, [
    { from: 'trigger:http', to: 'component:inbox' }, { from: 'trigger:redis', to: 'component:subscriber' },
  ])
  assert.equal(calls.find(c => c.spanId === 'r').operation, 'Receive message')
  assert.equal(traceCallCounts(spans, app).get('message'), 1)
  assert.deepEqual(serviceOperations(spans, app).map(op => [op.component, op.handlerKey]),
    [['subscriber', 'message/r']])
  const traces = groupTraces(spans, buildRouteMap(app), app)
  assert.equal(traces.find(t => t.traceId === 'message').component, 'subscriber')
  assert.equal(traceTiming(traces, 'subscriber', app).responses, 0)
  assert.equal(traceTiming(traces, '', app).responses, 1)
  const samples = operationSamples(spans, app, '', [])
  assert.deepEqual(samples.handlers.map(s => s.component), ['inbox'])
  assert.deepEqual(samples.messages.map(s => s.component), ['subscriber'])
})

test('service chaining from a message subscriber retains the caller and counts one internal request', () => {
  const request = span('client', 'GET', 'r', {
    'http.request.method': 'GET', 'url.full': 'http://inbox.spin.internal/latest',
  }, 'client')
  const spans = [receive, request, span('h', 'execute_wasm_component inbox', 'client')]
  const calls = invocations(spans, app)
  assert.deepEqual(calls.map(c => c.source), ['trigger:redis', 'component:subscriber'])
  assert.equal(calls[1].parentKey, calls[0].key)
  const traces = groupTraces(spans, buildRouteMap(app), app)
  const requests = traceTiming(traces, '', app).requests
  assert.deepEqual(requests.map(r => [r.label, r.internal]), [['GET from subscriber', true]])
  assert.equal(operationSamples(spans, app, '', requests).handlers[0].label, 'From subscriber')
})

test('an explicit handler supersedes delivery timing even if it arrives later', () => {
  const child = span('h', 'execute_wasm_component subscriber', 'r')
  const spans = [child, receive]
  assert.deepEqual(invocations(spans, app).map(c => [c.source, c.spanId]), [['trigger:redis', 'h']])
  assert.equal(traceCallCounts(spans, app).get('message'), 1)
})

test('unknown, ambiguous and guest deliveries never imply a component or a KV caller', () => {
  for (const [event, manifest] of [
    [{ ...receive, name: 'other receive' }, app],
    [{ ...receive, scope: 'guest' }, app],
    [receive, { ...app, triggers: [redis, { ...redis, component: 'inbox' }] }],
    [receive, { ...app, triggers: [redis, { ...redis, channel: '{{ channel }}', component: 'inbox' }] }],
  ]) {
    assert.deepEqual(invocations([event], manifest), [])
    assert.deepEqual(serviceOperations([event, store], manifest), [])
    assert.equal(operationSamples([event], manifest, '', []).messages.length, event.scope === 'guest' ? 0 : 1)
  }
})
