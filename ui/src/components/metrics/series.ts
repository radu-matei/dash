import type { MetricPoint, MetricSeries } from '../../api/client'

export const instruments = new Map([
  ['spin.request_count', {
    title: 'Trigger invocations',
    description: 'Requests or messages dispatched through Spin triggers. A single trace can include several invocations.',
  }],
  ['outbound_connection_permits_acquired', {
    title: 'Outbound connection permits',
    description: 'Permits acquired for outbound connections. Group by “Waited” to see how often Spin waited for capacity.',
  }],
  ['spin.component_memory_used', {
    title: 'Runtime memory',
    description: 'Memory used by a WebAssembly component when Spin releases it.',
  }],
  ['spin.component_memory_used_on_init', {
    title: 'Initial memory',
    description: 'Memory used by a WebAssembly component just after initialization.',
  }],
  ['spin.component_cpu_time', {
    title: 'CPU time',
    description: 'CPU time consumed by components. Requires a Spin build with cpu-time-metrics.',
  }],
  ['outbound_connection_permits_rejected', { title: 'Rejected connection permits' }],
  ['outbound_connection_permit_wait_duration_ms', { title: 'Connection wait time' }],
  ['outbound_connection_factor_utilization', { title: 'Connection utilization by factor' }],
  ['outbound_connection_global_utilization', { title: 'Global connection utilization' }],
  ['spin.llm_infer', { title: 'LLM inference' }],
])

export const metricComponent = (pt: MetricPoint) => pt.attrs?.component_id ?? pt.attrs?.component

export function runtimeSeries(metrics: Record<string, MetricSeries>) {
  const order = [...instruments.keys()]
  const rank = (key: string) => instruments.has(key) ? order.indexOf(key) : order.length
  return Object.values(metrics).flatMap(series => {
    const points = series.points?.filter(p => metricComponent(p) !== 'dash-kv-explorer')
    if (!points?.length) return []
    return [{ ...series, points, global: !points.some(metricComponent) }]
  }).sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name))
}

// Keep the instrument inventory stable when changing the component scope.
// Global series have no component label, while empty scoped series stay empty.
export function scopeMetric(series: MetricSeries & { global: boolean }, component: string) {
  if (series.global || !component) return series
  return { ...series, points: series.points.filter(p => metricComponent(p) === component) }
}

export function dimensions(points: MetricPoint[]) {
  const keys = new Set(points.flatMap(p => Object.keys(p.attrs ?? {})))
  keys.delete('unit')
  const component = (k: string) => Number(k === 'component_id' || k === 'component')
  return Array.from(keys).sort((a, b) => component(b) - component(a) || a.localeCompare(b))
}

function attributeKey(point: MetricPoint) {
  return JSON.stringify(Object.entries(point.attrs ?? {}).filter(([k]) => k !== 'unit')
    .sort(([a], [b]) => a.localeCompare(b)))
}

function grouped(points: Iterable<MetricPoint>, by: string | undefined, histogram: boolean) {
  const groups = new Map<string, { sum: number; count: number }>()
  for (const pt of points) {
    const weight = histogram ? pt.count ?? 1 : 1
    if (!weight) continue
    let name = 'All'
    if (by) name = pt.attrs && Object.prototype.hasOwnProperty.call(pt.attrs, by) ? pt.attrs[by] : 'Unspecified'
    const group = groups.get(name) ?? { sum: 0, count: 0 }
    group.sum += pt.value * weight
    group.count += weight
    groups.set(name, group)
  }
  return Array.from(groups, ([name, { sum, count }]) => ({ name, value: histogram ? sum / count : sum }))
}

export function chartSeries(series: MetricSeries, by?: string) {
  const histogram = series.kind === 'histogram'
  // Scan all retained exports. Trimming a flat list of points cuts through
  // a timestamp and shortens the history of the busiest components.
  const samples = new Map<string, Map<string, MetricPoint>>()
  for (const point of series.points) {
    if (!Number.isFinite(Date.parse(point.timestamp)) || !Number.isFinite(point.value)) continue
    if (!samples.has(point.timestamp)) samples.set(point.timestamp, new Map())
    samples.get(point.timestamp)!.set(attributeKey(point), point)
  }
  const stamps = [...samples.keys()].sort((a, b) => Date.parse(a) - Date.parse(b))
  const latest = new Map<string, MetricPoint>()
  const rows = stamps.flatMap(stamp => {
    const points = samples.get(stamp)!
    for (const [key, point] of points) if (!histogram || point.count !== 0) latest.set(key, point)
    const values = grouped(points.values(), by, histogram)
    return values.length ? [{ time: Date.parse(stamp), values }] : []
  })
  const breakdown = grouped(latest.values(), by, histogram)
    .sort((a, b) => b.value - a.value || a.name.localeCompare(b.name))
  // Recharts interprets dots and brackets in a dataKey as nested paths.
  const keys = new Map(breakdown.map(({ name }, i) => [name, 'series' + i]))
  const counts = new Map<string, number>()
  const chartData = rows.map(({ time, values }) => ({
    time, ...Object.fromEntries(values.map(({ name, value }) => {
      counts.set(name, (counts.get(name) ?? 0) + 1)
      return [keys.get(name)!, value]
    })),
  }))
  return { breakdown, chartData, counts }
}
