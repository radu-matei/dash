import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadModule } from './load-module.mjs'

const { traceTiming } = await loadModule('src/components/metrics/timing.ts')
const { operationSamples, operationRows, serviceSummaries, serviceTimeline } = await loadModule('src/components/metrics/operations.ts')
const { buildRouteMap, groupTraces } = await loadModule('src/components/traces/traceUtils.ts')

const app = {
  components: [{ id: 'api', sqliteDatabases: ['default'] }, { id: 'worker' }],
  triggers: [{ type: 'http', component: 'api', route: '/...' }, { type: 'http', component: 'worker', private: true }],
}
const span = (spanId, name, parentId, attrs, kind) => ({
  traceId: 'test', spanId, name, parentId, attrs, kind, status: 'OK',
  startTime: '2026-01-01T10:00:00Z', durationMs: 1,
})
const server = span('s', 'GET secret', 'hurl', {
  'http.request.method': 'GET', 'http.route': '/...', 'url.path': '/secret', 'http.response.status_code': '200',
}, 'server')
const api = span('a', 'execute_wasm_component api', 's')
const client = span('c', 'POST', 'a', {
  'url.full': 'http://worker.spin.internal/secret?token=secret', 'http.request.method': 'POST',
}, 'client')
const worker = span('b', 'execute_wasm_component worker', 'c')

function measure(spans, component = '') {
  const traces = groupTraces(spans, buildRouteMap(app))
  const timing = traceTiming(traces, component, app)
  const samples = operationSamples(spans, app, component, timing.requests)
  return { timing, samples }
}

test('multiple entries, internal client and handler, self-call and detached chains each count once per hop', () => {
  const later = { ...server, spanId: 's2', startTime: '2026-01-01T10:01:00Z', durationMs: 17 }
  const spans = [
    span('hurl', 'test'), server, api, later, worker, { ...client, durationMs: 7 },
    { ...worker, spanId: 'self', parentId: 'b' },
    { ...client, traceId: 'p3', parentId: undefined, durationMs: 14 },
    { ...worker, traceId: 'p3' },
    { ...server, spanId: 'fake', scope: 'my-guest' },
    { ...server, spanId: 'kv', attrs: { ...server.attrs, 'url.path': '/internal/kv-explorer/list' } },
    { ...client, spanId: 'out', attrs: { 'url.full': 'https://other.example/secret' } },
  ]
  const { timing, samples } = measure(spans)
  assert.equal(timing.total, 2)
  assert.equal(timing.responses, 5)
  assert.equal(timing.responseP95, 17)
  assert.deepEqual(timing.timeline.data.map(b => b.response), [14, 17])
  assert.deepEqual(timing.timeline.data.map(b => [b.incoming, b.internal]), [[1, 3], [1, 0]])
  assert.equal(samples.http.filter(r => r.internal).length, 3)
  assert.equal(samples.services.length, 1)
  assert.equal(samples.handlers.length, 4)
  assert.deepEqual(samples.http.map(s => s.span.durationMs).sort((a, b) => a - b), [1, 1, 7, 14, 17])
  assert.doesNotMatch(samples.http.map(s => s.label).join(), /secret/)
  assert.equal(measure(spans, 'api').timing.responses, 2)
  const scoped = measure(spans, 'worker')
  assert.equal(scoped.timing.responses, 3)
  assert.equal(scoped.timing.responseP95, 14)
  assert.equal(scoped.samples.services.length, 0)
})

test('service chain with both a client and server span has just one internal request', () => {
  const inner = { ...server, parentId: 'c', spanId: 'inner', durationMs: 3 }
  const { samples } = measure([server, api, client, inner, { ...worker, parentId: 'inner' }])
  assert.equal(samples.http.length, 2)
  assert.equal(samples.http.filter(r => r.internal && r.component === 'worker').length, 1)
})

test('a failed chain attempt counts without a handler and unknown routes hide raw paths', () => {
  const spans = [
    { ...server, attrs: { ...server.attrs, 'http.route': '/secret' } }, api,
    { ...client, status: 'ERROR' },
  ]
  const { samples } = measure(spans)
  assert.deepEqual(samples.http.map(s => s.label).sort(), ['GET Unmapped route', 'Internal · POST'])
  assert.equal(operationRows(samples.http.filter(r => r.internal))[0].outcomes[0][0], 'Error')
})

test('host, guest, storage and message spans stay distinct and retain only safe labels', () => {
  const spans = [
    server, api,
    span('q', 'spin_sqlite.execute', 'a', { query: 'secret' }),
    span('h', 'wit-bindgen import', 'a', { module: 'custom:widget/queue', function: 'push' }),
    { ...span('g', 'guest_action', 'a'), scope: 'demo' },
    span('r', 'my-secret-channel receive', undefined, { 'messaging.system': 'redis' }, 'consumer'),
  ]
  const { samples } = measure(spans)
  for (const key of ['http', 'handlers', 'services', 'host', 'guest', 'messages']) {
    assert.equal(samples[key].length, 1, key)
    assert.doesNotMatch(samples[key][0].label, /secret/)
  }
  assert.equal(measure(spans, 'api').samples.messages.length, 0)
})

test('outbound totals combine HTTP and HTTPS by caller and exclude internal, guest and duplicate spans', () => {
  const request = (id, parent, url) => span(id, 'GET', parent, {
    'url.full': url + '/secret?token=secret', 'http.request.method': 'GET',
  }, 'client')
  const call = request('h1', 'a', 'https://one.example')
  const failed = request('h2', 'b', 'http://two.example')
  failed.attrs['http.response.status_code'] = '503'
  failed.startTime = '2026-01-01T10:02:03Z'
  failed.durationMs = 14
  const spans = [server, api, client, worker, call, call, failed,
    request('self', 'a', 'http://self.alt'),
    request('orphan', 'missing', 'https://other.example'),
    { ...request('guest', 'a', 'https://one.example'), scope: 'custom' }]
  const { samples, timing } = measure(spans)
  assert.equal(samples.http.length, 2)
  const totals = serviceSummaries(samples.services)
  assert.equal(totals.length, 1)
  const [http] = totals
  assert.equal(http.kind, 'http')
  assert.equal(http.calls.length, 2)
  assert.equal(http.errors, 1)
  assert.equal(http.detail, 'p95 14ms')
  assert.doesNotMatch(http.calls.map(c => c.label).join(), /secret/)
  assert.deepEqual(serviceTimeline(totals, timing.timeline).map(b => b.http), [1, 0, 1])
  for (const component of ['api', 'worker']) {
    const [scoped] = serviceSummaries(measure(spans, component).samples.services)
    assert.equal(scoped.calls.length, 1)
    assert.equal(scoped.errors, Number(component === 'worker'))
  }
})

test('service summaries count opens, batches and unrecognized verbs once, sharing the table and chart totals', () => {
  const spans = [server, api, ...[
    'spin_key_value.open', 'wasi_key_value.get_many', 'wasi_key_value_cas.current',
    'spin_key_value.set', 'wasi_key_value.delete_many', 'spin_key_value.future_op',
    'spin_sqlite.open', 'spin_sqlite.execute', 'spin_outbound_pg.open_async', 'spin_outbound_pg.query_async',
    'spin_outbound_redis.execute', 'spin_outbound_mysql.query', 'spin_outbound_mqtt.publish', 'spin_llm.infer',
  ].map((name, i) => span(String(i), name, 'a', { key: 'secret', query: 'secret' }))]
  const { samples, timing } = measure(spans)
  const totals = serviceSummaries(samples.services)
  assert.equal(totals.length, 7)
  const byKind = Object.fromEntries(totals.map(s => [s.kind, s.detail]))
  assert.equal(byKind.kv, '2 reads · 2 writes · 1 other call · 1 open')
  assert.equal(byKind.sqlite, '1 statement · 1 open')
  assert.equal(byKind.postgres, '1 statement · 1 open')
  assert.equal(byKind.mysql, '1 statement')
  assert.equal(totals.reduce((n, s) => n + s.calls.length, 0), 14)
  const [bucket] = serviceTimeline(totals, timing.timeline)
  for (const { kind, calls, detail } of totals) {
    assert.equal(bucket[kind], calls.length)
    assert.equal(operationRows(calls).reduce((n, r) => n + r.count, 0), calls.length)
    assert.doesNotMatch(detail + calls.map(c => c.label).join(), /secret/)
  }
  assert.deepEqual(serviceSummaries([]), [])
})

test('latency, outcome links and peak concurrency use precise half-open intervals', () => {
  const sample = (id, fraction, durationMs, status) => ({
    component: 'api', label: 'GET /...', span: {
      ...server, spanId: id, startTime: '2026-01-01T10:00:00.' + fraction + 'Z', durationMs,
      attrs: { 'http.response.status_code': status },
    },
  })
  const estimated = sample('e', '000000', 100, '404')
  estimated.span.timeEstimated = true
  const [row] = operationRows([
    sample('a', '000123', .1, '200'), sample('b', '000223', .08, '201'),
    sample('c', '000140', .3, '500'), estimated,
  ])
  assert.equal(row.peak, 2)
  assert.equal(row.p50, .1)
  assert.equal(row.p95, 100)
  assert.equal(row.slowest.spanId, 'e')
  assert.deepEqual(row.outcomes.map(([k, v]) => [k, v.count, v.span.spanId]),
    [['2xx', 2, 'a'], ['4xx', 1, 'e'], ['5xx', 1, 'c']])
  assert.equal(operationRows([estimated])[0].peak, null)
})
