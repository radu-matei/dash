import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadModule } from './load-module.mjs'

const {
  buildTree, buildRouteMap, waterfallRows, focusCall, groupTraces, handlerOrdinals, handlerRequest,
  traceSummary, spanFailed, isExplorerTrace, matchesSpan, fmtDuration, startDeltaMs,
  traceCallCounts, isGuestSpan, isHandlerSpan, isHttpClientSpan, isHttpServerSpan, hasHttpRoot, flattenTree, waterfallComponents,
} = await loadModule('src/components/traces/traceUtils.ts')
const { matchSpanTrees, deltaText } = await loadModule('src/components/traces/comparison.ts')

const id = 'a'.repeat(32)
const app = {
  triggers: [{ route: '/webhook', component: 'ingress' }, { private: true, component: 'worker' }],
  components: [{id: 'ingress'}, {id: 'worker'}, {id: 'queue'}],
}
const routes = buildRouteMap(app)
function span(n, start, durationMs, name, attrs = {}, parent = 0) {
  return {
    traceId: id,
    spanId: n.toString(16).padStart(16, '0'),
    parentId: parent ? parent.toString(16).padStart(16, '0') : undefined,
    name,
    durationMs,
    startTime: new Date(1700000000000 + start).toISOString(),
    attrs,
    status: 'OK',
    component: attrs.component_id ?? 'spin',
  }
}
const root = span(1, 0, 3, 'POST /webhook', {
  'http.request.method': 'POST',
  'http.route': '/webhook',
  'http.response.status_code': '202',
})
const attrs = { component_id: 'worker', 'url.path': '/process' }
const handler = span(3, 5, 1200, 'execute_wasm_component worker', attrs, 1)

test('list and waterfall search match span and embedded event evidence', () => {
  const logged = { ...handler, events: [{ name: 'Retry', attrs: { app_log: 'Attempt 2' } }] }
  for (const q of ['execute_wasm', 'worker', logged.spanId, 'url.path', '/process', 'retry', 'app_log', 'attempt 2']) {
    assert.equal(matchesSpan(logged, q), true, q)
  }
  assert.equal(matchesSpan({ ...root, component: 'gateway', attrs: undefined }, 'gateway'), true)
  assert.equal(matchesSpan(root, 'attempt 2'), false)
})

test('late worker spans extend elapsed time without changing HTTP response time', () => {
  const [before] = groupTraces([root], routes)
  assert.equal(before.durationMs, 3)
  const [after] = groupTraces([
    span(5, 7, 1, 'execute_wasm_component queue', {}, 3),
    handler, root, span(2, 1, 4, 'POST', { 'url.full': 'http://worker.spin.internal/process' }, 1),
  ], routes)
  assert.equal(after.durationMs, 1205)
  assert.equal(after.responseMs, 3)
  assert.equal(after.component, 'ingress')
  assert.deepEqual([...after.components], ['ingress', 'worker', 'queue'])
})

test('incomplete traces retain component identity and do not invent root timing', () => {
  const [trace] = groupTraces([{ ...handler, timeEstimated: true }], routes)
  assert.equal(trace.incomplete, true)
  assert.equal(trace.timeEstimated, true)
  assert.equal(trace.responseMs, undefined)
  assert.equal(trace.component, 'worker')
  assert.equal(trace.durationMs, 1200)
})

test('a chained request failure is surfaced even with a successful HTTP response', () => {
  const failed = span(2, 1, 7, 'POST', { 'http.response.status_code': '502', 'url.full': 'http://worker.spin.internal/process' }, 1)
  const [trace] = groupTraces([failed, root], routes)
  assert.equal(trace.hasErrors, true)
  assert.equal(trace.httpStatus, '202')
  assert.equal(spanFailed({ ...handler, status: 'ERROR' }), true)
  assert.equal(spanFailed(span(4, 1, 1, 'custom', { outcome: 'failed' })), false)
})

test('copy summary includes timing and diagnostics but excludes raw telemetry', () => {
  const [trace] = groupTraces([
    { ...root, name: 'Private request', attrs: { ...root.attrs, 'url.full': 'https://private/path?token=private' } },
    { ...handler, attrs: { ...attrs, 'url.path': '/private' } },
    {
      ...span(4, 6, 8, 'SELECT * FROM private', { component_id: 'private', 'db.statement': 'secret' }, 3),
      status: 'ERROR', events: [{ name: 'private', attrs: { app_log: 'secret' } }],
    },
  ], routes)
  const summary = traceSummary(trace, app)
  assert.match(summary, /POST 202 · response 3ms/)
  assert.match(summary, /Handlers 1 · longest worker · 1\.20s/)
  assert.match(summary, /Errors 1 · first span · 8ms · 0000000000000004/)
  assert.doesNotMatch(summary, /private|secret|select|token|webhook|https?:/i)
})

test('focus fits the actual subtree including early and late children, excluding overlapping work', () => {
  const call = { ...handler, durationMs: 2 }
  const early = span(4, 4, 1, 'early', {}, 3)
  const late = span(5, 6, 8, 'late', {}, 4)
  const unrelated = span(6, 5, 400, 'overlapping', {}, 1)
  const [trace] = groupTraces([root, call, late, unrelated, early], routes)
  const [tree] = buildTree(trace.spans)
  const focus = focusCall(tree.children.find(n => n.span === call))
  assert.deepEqual(focus.nodes.map(n => n.span), [call, early, late])
  assert.equal(focus.origin, early.startTime)
  assert.equal(focus.durationMs, 10)
  assert.equal(trace.responseMs, 3)
  assert.equal(trace.durationMs, 405)
  assert.equal(focusCall(buildTree([{ ...root, durationMs: 0 }])[0]).durationMs, 0)
})

test('handler rows preserve visible callers through hidden spans and repeated calls', () => {
  const entry = span(2, 1, 50, 'execute_wasm_component ingress', {}, 1)
  const client = span(3, 2, 45, 'HTTP client', { 'url.path': '/process' }, 2)
  const first = span(4, 3, 40, 'execute_wasm_component worker', {}, 3)
  const second = span(5, 4, 15, 'execute_wasm_component worker', attrs, 2)
  const queue = span(6, 9, 2, 'execute_wasm_component queue', {}, 8)
  const wrapper = span(7, 5, 25, 'runtime', {}, 4)
  const inner = span(8, 6, 21, 'client', {}, 7)
  const partial = span(9, 7, 3, 'execute_wasm_component queue', {}, 99)
  const tree = buildTree([root, second, entry, queue, first, client, wrapper, inner, partial])
  const collapsed = new Set([entry.spanId])
  const rows = waterfallRows(tree, true, collapsed)
  assert.deepEqual(rows.map(({ node, guides }) => [node.span, guides]), [
    [entry, []], [first, [true]], [queue, [true, false]], [second, [false]], [partial, []],
  ])
  assert.equal(rows[1].node.request.path, '/process')
  assert.deepEqual([...handlerOrdinals(rows.map(row => row.node))], [[first.spanId, '1/2'], [second.spanId, '2/2']])
  assert.deepEqual(waterfallRows([rows[1].node], true).map(row => row.guides), [[], [false]])
  // Switching back keeps the original collapse state. Search still reaches
  // hidden descendants with all their original ancestors.
  assert.deepEqual(waterfallRows(tree, false, collapsed).map(row => row.node.span), [root, entry, partial])
  const match = waterfallRows(tree, false).find(row => row.node.span === queue)
  assert.equal(match.node, rows[2].node)
  assert.equal(match.guides.length, 6)
  assert.equal(match.node.depth, 6)
})

test('handler occurrence counters are scoped to component, method and path', () => {
  const call = (n, changes = {}, name = 'worker') => span(n, n, 2, 'execute_wasm_component ' + name,
    { ...attrs, 'http.request.method': 'POST', 'url.path': '/step', ...changes })
  const first = call(1)
  const last = call(6, { 'url.path': '/step?retry=1' })
  const handlers = buildTree([first, call(2, { 'url.path': '/other' }), call(3, { 'url.path': '/wake' }),
    call(4, { 'http.request.method': 'GET' }), call(5, {}, 'ingress'), last])
  assert.deepEqual([...handlerOrdinals(handlers)], [[first.spanId, '1/2'], [last.spanId, '2/2']])
})

test('bare private handlers inherit only the method and path of their own HTTP request', () => {
  const bare = span(4, 3, 5, 'execute_wasm_component worker', {}, 3)
  const client = span(3, 2, 6, 'POST', {
    'http.request.method': 'POST', 'url.full': 'https://user:secret@worker.spin.internal/jobs?token=hidden#fragment',
  }, 2)
  const ingress = span(2, 1, 7, 'execute_wasm_component ingress', {}, 1)
  const tree = buildTree([bare, client, ingress, root])
  const entry = tree[0].children[0]
  assert.deepEqual(entry.request, { method: 'POST', path: '/webhook' })
  assert.deepEqual(entry.children[0].children[0].request, { method: 'POST', path: '/jobs' })
  assert.equal(handlerRequest(handler, client).path, '/process')
  assert.equal(handlerRequest(bare, handler).path, undefined)
  assert.equal(handlerRequest(bare, { ...client, attrs: { 'url.full': 'bad url' } }).path, undefined)
  assert.equal(buildRouteMap({ triggers: [{ component: 'worker', private: true, route: '/...' }] }).size, 0)
})

test('comparison pairs private handlers by chained request path even when call order changes', () => {
  const chain = (n, path) => [
    span(n, n, 5, 'GET', { 'http.method': 'GET', 'http.url': 'http://worker.spin.internal' + path }),
    span(n + 1, n + 1, 3, 'execute_wasm_component worker', {}, n),
  ]
  const a = buildTree([...chain(1, '/list'), ...chain(3, '/detail'), ...chain(5, '/list?retry=1')])
  const b = buildTree([...chain(7, '/detail'), ...chain(9, '/list')])
  const rows = matchSpanTrees(a, b)
  const calls = rows.filter(({ a }) => a?.request)
  assert.deepEqual(calls.map(({ a, b }) => [a.request.path, b?.request.path]), [
    ['/list', '/list'], ['/detail', '/detail'], ['/list', undefined],
  ])
  assert.deepEqual(rows.filter(({ a }) => a?.depth === 0).map(({ b }) => b?.span.spanId),
    [b[1].span.spanId, b[0].span.spanId, undefined])
  assert.deepEqual([...handlerOrdinals(a.map(n => n.children[0])).values()], ['1/2', '2/2'])
})

test('summary includes selected handler, failure offsets and nested HTTP errors after a 202', () => {
  const failed = { ...span(4, 5, 8, 'POST', { ...attrs, 'error.message': 'sensitive' }, 1), status: 'ERROR' }
  const nested = span(5, 17, 8, 'GET /private', { 'http.status_code': '503' }, 3)
  const selected = span(6, 18, 8, 'execute_wasm_component worker', attrs, 3)
  const [trace] = groupTraces([nested, root, handler, selected, failed], routes)
  const summary = traceSummary(trace, app, selected.spanId)
  assert.match(summary, /POST 202 · response 3ms/)
  assert.match(summary, /Errors 2 · first worker · 8ms · 0000000000000004 · \+5ms · OTel ERROR/)
  assert.match(summary, /Error 2 · .*\+17ms · HTTP 503/)
  assert.match(summary, /Selected worker · 8ms · 0000000000000006 · \+18ms · handler/)
  assert.doesNotMatch(summary, /process|sensitive|private/)
  const selectedFailure = traceSummary(trace, app, failed.spanId)
  assert.match(selectedFailure, /OTel ERROR · selected/)
  assert.equal(selectedFailure.split(failed.spanId).length, 2)
})

test('summary rejects invented operations, unexpected outcomes and nonstandard IDs', () => {
  const items = ['GET /private', 'private', 'SELECT private', 'execute_wasm_component private']
    .map((name, i) => ({
      ...span(i + 1, i, 1, name, { reason: 'private', outcome: 'private', component_id: 'private', 'http.status_code': 'private' }),
      spanId: 'private-' + i, traceId: 'private', status: 'ERROR',
    }))
  const [trace] = groupTraces(items, routes)
  const summary = traceSummary(trace, app, items[3].spanId)
  assert.match(summary, /Errors 4/)
  assert.match(summary, /Selected span .*handler · OTel ERROR/)
  assert.doesNotMatch(summary, /private/)
  const [zeroIds] = groupTraces([{ ...items[0], traceId: '0'.repeat(32), spanId: '0'.repeat(16) }], routes)
  assert.doesNotMatch(traceSummary(zeroIds, app), /0{16}/)
})

test('comparison pairs repeated handler calls in order and preserves unmatched calls', () => {
  const call = (n, duration, path = '/step') => span(n, n * 10, duration, 'execute_wasm_component worker', { ...attrs, 'url.path': path })
  const a = buildTree([call(1, 13), call(2, 3), call(3, 1, '/wake')])
  const b = buildTree([call(4, 0), call(5, 5), call(6, 20), call(7, 3)])
  assert.deepEqual(matchSpanTrees(a, b).map(({ a, b }) => [a?.span.durationMs, b?.span.durationMs]),
    [[13, 0], [3, 5], [1, undefined], [undefined, 20], [undefined, 3]])
  assert.equal(deltaText(0.125), '+125.0μs')
  assert.equal(deltaText(-13), '−13ms')
  assert.equal(deltaText(1050), '+1.05s')
})

test('sub-millisecond requests preserve span offsets and handler order', () => {
  const request = { ...root, startTime: '2026-01-01T00:00:00.000123456Z', durationMs: 0.1 }
  const child = { ...handler, startTime: '2026-01-01T00:00:00.000423456Z', durationMs: 0.2 }
  const [trace] = groupTraces([child, request], routes)
  assert.equal(trace.spans[0], request)
  assert.equal(trace.durationMs, 0.5)
  assert.equal(fmtDuration(trace.durationMs), '500.0μs')
  assert.equal(startDeltaMs(child.startTime, request.startTime), 0.3)
  assert.equal(startDeltaMs('2026-01-01T00:00:00.001123456Z', child.startTime), 0.7)
})

test('dashboard requests stay distinguishable from ordinary KV use and status is consistent', () => {
  const kv = { ...root, attrs: { 'url.path': '/internal/kv-explorer/api/stores/default', component_id: 'dash-kv-explorer' } }
  assert.equal(isExplorerTrace(groupTraces([kv], routes)[0]), true)
  assert.equal(isExplorerTrace(groupTraces([root], routes)[0]), false)
  assert.equal(spanFailed({ ...root, attrs: { 'http.response.status_code': '500' } }), true)
  assert.equal(spanFailed({ ...root, attrs: { 'http.response.status_code': '400' } }), false)
  assert.equal(spanFailed({ ...root, attrs: { 'http.response.status_code': '600' } }), false)
  assert.equal(spanFailed({ ...root, attrs: { 'http.response.status_code': '', 'http.status_code': '503' } }), true)
})

test('manifest colors stay distinct across views even when component hashes collide', async () => {
  const { manifestColors } = await loadModule('src/componentColors.ts')
  const ids = ['memory', 'router', 'counter', 'all', 'spin', 'batch', 'queue', 'hook'].map(id => ({ id }))
  const colors = manifestColors(ids)
  assert.equal(new Set(colors.values()).size, ids.length)
  assert.deepEqual(manifestColors(ids.reverse()), colors)
})

test('standalone scopes remain searchable without claiming a Spin HTTP root, client or component', () => {
  const guest = {
    ...span(4, 1, 3, 'canary operation', {
      ...root.attrs, component_id: 'ingress', 'url.path': '/canary', 'code.namespace': 'spin_trigger_http::server',
    }), kind: 'server', scope: 'example.Worker',
  }
  assert.equal(isGuestSpan(guest), true)
  assert.equal(matchesSpan(guest, 'example.worker'), true)
  assert.equal(isHttpServerSpan(guest), false)
  const client = { ...guest, kind: 'client', name: 'spin_outbound_http.send_request' }
  assert.equal(isHttpClientSpan(client), false)
  for (const item of [guest, client, { ...guest, parentId: 'missing' }]) {
    const [trace] = groupTraces([item], routes)
    assert.equal(hasHttpRoot(trace), false)
    assert.equal(trace.clientRoot, false)
    assert.equal(trace.httpMethod, undefined)
    assert.equal(trace.httpPath, undefined)
    assert.equal(trace.httpStatus, undefined)
    assert.equal(trace.rootName, 'Scope · example.Worker')
    assert.deepEqual([...trace.components], [])
    assert.doesNotMatch(traceSummary(trace, app, item.spanId), /canary|example|ingress|POST|webhook|handler/)
  }
  for (const scope of [undefined, '', 'spin']) {
    assert.equal(isGuestSpan({ ...guest, scope }), false)
    assert.equal(isHttpServerSpan({ ...guest, scope }), true)
    assert.equal(isHandlerSpan({ ...handler, scope }), true)
  }
})

test('guest spans inherit a recorded handler through wrappers and cannot impersonate a handler or request', () => {
  const guest = {
    ...span(4, 6, 8, 'execute_wasm_component queue', {
      component_id: 'queue', 'http.method': 'PUT', 'url.path': '/canary',
    }, 3), scope: 'private.scope', status: 'ERROR',
  }
  const nested = span(5, 7, 2, 'execute_wasm_component ingress', {}, 4)
  const wrapper = span(6, 8, 1, 'wrapper', {}, 5)
  const leaf = { ...span(7, 8, 1, 'canary operation', {}, 6), scope: 'other' }
  const sibling = { ...span(8, 2, 1, 'canary sibling', { component_id: 'queue' }, 1), scope: 'private.scope' }
  const orphan = { ...span(9, 9, 1, 'canary orphan', {}, 99), scope: 'private.scope' }
  const spans = [leaf, nested, guest, sibling, orphan, wrapper, handler, root]
  const [trace] = groupTraces(spans, routes)
  const tree = buildTree(trace.spans)
  const flat = flattenTree(tree)
  const components = waterfallComponents(flat, trace.component)
  assert.equal(components.get(guest.spanId), 'worker')
  assert.equal(components.get(leaf.spanId), 'ingress')
  assert.equal(components.has(sibling.spanId), false)
  assert.equal(components.has(orphan.spanId), false)
  assert.equal(isHandlerSpan(guest), false)
  assert.equal(traceCallCounts(spans, app).get(id), 2)
  assert.deepEqual([...trace.components], ['ingress', 'worker'])
  assert.deepEqual(waterfallRows(tree, true).map(({ node, guides }) => [node.span, guides]), [
    [handler, []], [nested, [false]],
  ])
  assert.equal(flat.find(n => n.span === guest).request, undefined)
  assert.deepEqual(handlerRequest(nested, guest), { method: undefined, path: undefined })
  const summary = traceSummary(trace, app, guest.spanId)
  assert.match(summary, /Handlers 2/)
  assert.match(summary, /OTel ERROR · selected/)
  assert.doesNotMatch(summary, /canary|queue|private|PUT|other/)
})
