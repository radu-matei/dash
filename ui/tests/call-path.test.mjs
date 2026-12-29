import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadModule } from './load-module.mjs'

const { applicationGraph, connectionsFor, invocations, trafficGraph } = await loadModule('src/components/overview/model.ts')
const { callPath, record } = await loadModule('src/components/overview/activity.ts')
const { agentSnapshot, formatBrief } = await loadModule('src/components/overview/context.ts')

const component = (id, targets = [], extra = {}) => ({
  id, allowedOutboundHosts: targets.map(to => 'http://' + to + '.spin.internal'), ...extra,
})
const app = {
  status: 'running', name: 'store', listenAddr: 'http://127.0.0.1:8089',
  triggers: [{ type: 'http', component: 'web', route: '/...' }, { type: 'http', component: 'unrelated', route: '/other' }],
  components: [
    component('web', ['worker', 'other'], { keyValueStores: ['unrelated-store'] }),
    component('worker', ['worker', 'runner', 'check']),
    component('runner', ['worker', 'sandbox']),
    component('sandbox', ['other'], { sqliteDatabases: ['shared'] }),
    component('check'), component('other'), component('unrelated'), component('orphan', ['sandbox']),
  ],
}
const graph = applicationGraph(app, true, true)
test('focus follows declared entry paths and keeps only destination bindings', () => {
  const shape = connectionsFor(graph, 'component:sandbox')
  assert.deepEqual(shape.nodes.map(n => n.name), ['HTTP', 'web', 'worker', 'runner', 'sandbox', 'shared'])
  assert.equal(shape.nodes[0].detail, 'Entry point')
  assert.equal(shape.edges.length, 5)
  assert.deepEqual(connectionsFor(graph, 'component:check').nodes.map(n => n.name), ['HTTP', 'web', 'worker', 'check'])
  assert.deepEqual(connectionsFor(graph, 'component:worker').nodes.map(n => n.name), ['HTTP', 'web', 'worker'])
})
test('keeps alternate entry paths and known triggerless chains without inventing triggers', () => {
  const extra = { ...app, triggers: [...app.triggers, { type: 'redis', component: 'orphan' }] }
  const both = connectionsFor(applicationGraph(extra, false, false), 'component:sandbox')
  assert.deepEqual(both.nodes.map(n => n.name), ['HTTP', 'REDIS', 'web', 'worker', 'runner', 'sandbox', 'orphan'])
  const none = connectionsFor(applicationGraph({ ...app, triggers: [] }, false, false), 'component:sandbox')
  assert.deepEqual(none.nodes.map(n => n.name), ['web', 'worker', 'runner', 'sandbox', 'orphan'])
})
test('broad grants can show the one chosen destination', () => {
  const large = { ...app, components: [component('web', ['*']), ...Array.from({ length: 10 }, (_, i) => component('c' + i))] }
  const focused = connectionsFor(applicationGraph(large, false, false, 'c9'), 'component:c9')
  assert.deepEqual(focused.nodes.map(n => n.name), ['HTTP', 'web', 'c9'])
})

const traceId = 'a'.repeat(32)
const spanId = n => String(n).padStart(16, '0')
const span = (n, name, parent, attrs = {}) => ({
  name, traceId, spanId: spanId(n), parentId: parent && spanId(parent), attrs,
  durationMs: n, startTime: '2026-01-01T00:00:00.00' + n + 'Z', status: 'OK',
})
const exec = (n, name, parent) => span(n, 'execute_wasm_component ' + name, parent, { 'url.query': 'never-copy' })
const spans = [span(1, 'http', null, { 'http.route': '/...', 'url.path': '/customer' }), exec(2, 'web', 1),
  exec(3, 'worker', 2), exec(4, 'runner', 3), exec(5, 'worker', 4), exec(6, 'runner', 3),
  span(7, 'client', 5), exec(8, 'check', 7), { ...exec(5, 'other', 2), traceId: 'b'.repeat(32) }]
const calls = invocations([...spans].reverse(), app)
const selected = calls.find(c => c.spanId === spanId(8))
const index = rows => new Map(rows.map(c => [c.key, c]))
const path = callPath(index(calls), selected)
test('follow exact invocation parents across intermediary spans, repeated workers and colliding span IDs', () => {
  assert.deepEqual(path.map(c => c.spanId), [2,3,4,5,8].map(spanId))
  assert.deepEqual(path.map(c => c.component), ['web','worker','runner','worker','check'])
  assert.equal(trafficGraph(graph, path).edges.length, 5)
  const snapshot = record([selected], '', selected.key, calls)
  assert.equal(snapshot.calls.length, 1)
  assert.deepEqual(callPath(index(snapshot.context), selected), path)
})
test('incomplete traces stop at known parents and malformed cycles terminate', () => {
  const partial = invocations(spans.filter(s => s.spanId !== spanId(4)), app)
  assert.deepEqual(callPath(index(partial), partial.at(-1)).map(c => c.component), ['worker', 'check'])
  const cycle = { ...selected, parentKey: selected.key }
  assert.deepEqual(callPath(index([cycle]), cycle), [cycle])
})
test('Brief and JSON carry exact navigation, read-only steps and safe projections', () => {
  const origin = 'http://127.0.0.1:19409'
  const data = agentSnapshot(app, [selected], selected, traceId, spans, true, { path, focus: 'check', origin })
  const { guide } = data
  assert.equal(guide.dashboard, origin)
  assert.equal(guide.links.traffic, '/app?trace=' + traceId + '&span=' + spanId(8) + '&focus=check')
  assert.equal(guide.links.wasm, '/app?component=check&panel=wasm')
  assert.equal(guide.links.logs, '/logs?trace=' + traceId)
  assert.equal(data.handlers, 1)
  assert.deepEqual(data.trace.path.steps.map(c => c.component), path.map(c => c.component))
  const brief = formatBrief(data)
  assert.match(brief,/HTTP → web → worker → runner → worker → check/)
  for (const text of [brief, JSON.stringify(data)]) {
    assert.match(text,/parentId/)
    assert.match(text,/api\/traces/)
    assert.match(text,/api\/wasm/)
    assert.doesNotMatch(text,/customer|never-copy|8089|spin\.internal|api\/vars|api\/restart/)
  }
})
test('non-local origins, credentials and malformed IDs never become instructions', () => {
  for (const origin of ['https://public.example', 'http://name:pass@localhost:3001', 'http://localhost:3001/q', 'abc']) {
    const data = agentSnapshot(app, [], undefined, 'invalid', [], false, { origin, focus: '$(whoami)' })
    assert.equal(data.guide.dashboard, undefined)
    assert.equal(data.guide.links.trace, undefined)
    assert.doesNotMatch(formatBrief(data), /public\.example|whoami|name:pass|invalid/)
  }
})
