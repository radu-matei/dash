import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadModule } from './load-module.mjs'

const { chartSeries, dimensions, runtimeSeries, scopeMetric } = await loadModule('src/components/metrics/series.ts')
const point = (ms, value, attrs, count) => ({ timestamp: new Date(ms).toISOString(), value, attrs, count })

test('histograms weight means by observations and ignore empty exports', () => {
  const points = [
    point(0, 10, { id: 'a' }, 3), point(0, 30, { id: 'b' }, 1),
    point(1, 0, { id: 'a' }, 0), point(1, 50, { id: 'b' }, 1),
  ]
  const { chartData, breakdown } = chartSeries({ kind: 'histogram', points })
  assert.deepEqual(chartData, [{ time: 0, series0: 15 }, { time: 1, series0: 50 }])
  assert.deepEqual(breakdown, [{ name: 'All', value: 20 }])
  const legacy = points.slice(0, 2).map(({ count, ...pt }) => pt)
  assert.deepEqual(chartSeries({ kind: 'histogram', points: legacy }).chartData, [{ time: 0, series0: 20 }])
  assert.deepEqual(chartSeries({ kind: 'histogram', points: [points[2]] }).breakdown, [])
})

test('component scope retains global charts and distinguishes missing measurements from zero', () => {
  const api = point(0, 0, { component_id: 'api' })
  const explorer = point(0, 5, { component: 'dash-kv-explorer' })
  const metrics = runtimeSeries({
    permits: { name: 'outbound_connection_permits_acquired', points: [point(0, 4, { kind: 'http' })] },
    requests: { name: 'spin.request_count', points: [api, explorer] },
    injected: { name: 'injected', points: [explorer] },
    custom: { name: 'custom', points: [point(0, 9, { component: 'worker' })] },
  })
  assert.deepEqual(metrics.map(s => s.name), ['spin.request_count', 'outbound_connection_permits_acquired', 'custom'])
  const [requests, permits, custom] = metrics
  assert.deepEqual(scopeMetric(requests, '').points, [api])
  assert.deepEqual(scopeMetric(requests, 'worker').points, [])
  assert.deepEqual(scopeMetric(permits, 'worker'), permits)
  assert.equal(scopeMetric(custom, 'worker').points.length, 1)
  assert.deepEqual(chartSeries(scopeMetric(requests, 'api')).chartData, [{ time: 0, series0: 0 }])
})

test('all retained samples are ordered by export time with one value per attribute set', () => {
  const points = Array.from({ length: 155 }, (_, i) => [
    point(i, i, { kind: 'http', waited: 'yes' }), point(i, 2, { kind: 'http', waited: 'no' }),
  ]).flat().reverse()
  points.push(point(154, 200, { waited: 'yes', kind: 'http' }))
  const { chartData, breakdown } = chartSeries({ kind: 'counter', points }, 'kind')
  assert.equal(chartData.length, 155)
  assert.deepEqual(chartData[0], { time: 0, series0: 2 })
  assert.deepEqual(chartData[154], { time: 154, series0: 202 })
  assert.deepEqual(breakdown, [{ name: 'http', value: 202 }])
})

test('metric labels stay separate from chart keys and the time axis', () => {
  const names = ['time', 'series0', 'service.api[1]', '__proto__']
  const points = names.map((name, i) => point(7, 4 - i, { 'a.b': name, unit: 'By', component_id: 'api' }))
  assert.deepEqual(dimensions(points), ['component_id', 'a.b'])
  const { chartData, breakdown } = chartSeries({ kind: 'gauge', points }, 'a.b')
  assert.deepEqual(breakdown.map(row => row.name), names)
  assert.deepEqual(chartData, [{ time: 7, series0: 4, series1: 3, series2: 2, series3: 1 }])
})

test('a new component has a visible sample even in an established series', () => {
  const points = Array.from({ length: 10 }, (_, i) => point(i, 2, { component: 'api' }, 1))
  points.push(point(9, 1, { component: 'worker' }, 1), point(10, 0, { component: 'worker' }, 0))
  const { counts, chartData } = chartSeries({ kind: 'histogram', points }, 'component')
  assert.equal(counts.get('worker'), 1)
  assert.equal(counts.get('api'), 10)
  assert.deepEqual(chartData.at(-1), { time: 9, series0: 2, series1: 1 })
})
