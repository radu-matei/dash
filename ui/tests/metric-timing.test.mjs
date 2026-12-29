import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadModule } from './load-module.mjs'

const { traceTiming } = await loadModule('src/components/metrics/timing.ts')
const span = (name, durationMs) => ({ name: 'execute_wasm_component ' + name, durationMs })
const trace = (startMs, durationMs, extra = {}) => ({
  startMs, durationMs, components: new Set(['api']),
  spans: extra.responseMs == null ? [] : [{
    traceId: String(startMs), spanId: 'entry', name: 'GET /', kind: 'server', startTime: new Date(startMs).toISOString(),
    durationMs: extra.responseMs, attrs: { 'http.request.method': 'GET' },
  }], ...extra,
})

test('timing keeps background work separate from HTTP responses, including idle intervals', () => {
  const data = traceTiming([
    trace(120000, 80, { hasErrors: true }),
    trace(500, 300, { responseMs: 2 }),
    trace(1000, 20, { responseMs: 0 }),
  ], '')
  assert.equal(data.total, 3)
  assert.equal(data.responses, 2)
  assert.equal(data.errors, 1)
  assert.equal(data.responseP95, 2)
  assert.equal(data.p95, 300)
  assert.equal(data.avg, 400 / 3)
  assert.deepEqual(data.comparison[0], { label: 'p50', elapsed: 80, response: 0 })
  assert.deepEqual(data.timeline.data, [
    { time: 0, incoming: 2, internal: 0, total: 2, successful: 2, errors: 0, elapsed: 300, response: 2 },
    { time: 60000, incoming: 0, internal: 0, total: 0, successful: 0, errors: 0, elapsed: null, response: null },
    { time: 120000, incoming: 0, internal: 0, total: 1, successful: 0, errors: 1, elapsed: 80, response: null },
  ])
})

test('a component selects entire traces and only its own handlers', () => {
  const traces = [trace(10, 4), trace(11, 100, {
    components: new Set(['api', 'worker']),
    spans: [span('api', 2), span('worker', 12), span('worker', 9),
      span('dash-kv-explorer', 125), { name: 'database', durationMs: 42, component: 'worker' }],
  })]
  const data = traceTiming(traces, 'worker')
  assert.equal(data.total, 1)
  assert.equal(data.p95, 100)
  assert.equal(data.responseP95, undefined)
  assert.deepEqual(data.handlers, [{ name: 'worker', count: 2, p95: 12 }])
  assert.deepEqual(traceTiming(traces, '').handlers.map(h => h.name), ['worker', 'api'])
  assert.equal(traceTiming(traces, 'other'), null)
  assert.equal(traceTiming([], ''), null)
})

test('distribution boundaries and wide time ranges count every trace once', () => {
  const times = [0, 4.99, 5, 10, 4999.99, 5000]
  const data = traceTiming(times.map((d, i) => trace(i * 86_400_000, d)), '')
  assert.deepEqual(data.hist.map(bin => bin.count), [2, 1, 1, 0, 0, 0, 0, 0, 0, 1, 1])
  assert.ok(data.timeline.minutes > 1)
  assert.ok(data.timeline.data.length <= 91)
  assert.equal(data.timeline.data.reduce((sum, b) => sum + b.total, 0), times.length)
})
