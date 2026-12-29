import type { MetricSeries } from '../../api/client'

const clock = new Intl.DateTimeFormat('en-US', {
  hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit',
})

export function fmtTime(iso: string | number): string {
  const ms = typeof iso === 'number' ? iso : Date.parse(iso)
  return Number.isFinite(ms) ? clock.format(ms) : '—'
}

function fmtBytes(bytes: number): string {
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`
}

function fmtSecs(s: number): string {
  if (s === 0) return '0ms'
  if (s < 0.001) return `${(s * 1_000_000).toFixed(0)}μs`
  if (s < 1) return `${(s * 1000).toFixed(2)}ms`
  return `${s.toFixed(3)}s`
}

// Returns the unit string for a series: first checks the OTel instrument unit,
// then falls back to the 'unit' attribute Spin injects on each data point.
export function inferUnit(series: MetricSeries): string {
  if (series.unit) return series.unit
  for (const pt of series.points) {
    const u = pt.attrs?.['unit']
    if (u) return u
  }
  return ''
}

export function fmtMetricValue(value: number, unit: string): string {
  switch (unit) {
    case 'By': return fmtBytes(value)
    case 's':  return fmtSecs(value)
    case 'ms': return `${value.toFixed(1)}ms`
    default:   return value % 1 === 0 ? String(Math.round(value)) : value.toFixed(3)
  }
}

export const AXIS = { tick: { fontSize: 11, fill: '#526782' }, tickLine: false, axisLine: false, tickMargin: 6 }
export const GRID = { strokeDasharray: '3 3', stroke: '#dae2ee', vertical: false }
export const TOOLTIP = {
  contentStyle: { fontSize: 12, borderRadius: 9, border: '1px solid #dae2ee', boxShadow: '0 4px 12px #11234012' },
  labelStyle: { fontWeight: 600, color: '#102344' },
  isAnimationActive: false,
}
