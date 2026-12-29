import type { AppInfo } from '../../api/client'
import { isHandlerSpan, spanComponent } from '../traces/traceUtils'
import type { TraceGroup as Trace } from '../traces/types'
import { httpRequests } from './requests'

export function percentile(sorted: number[], p: number) {
  return sorted[Math.ceil(p / 100 * sorted.length) - 1]
}

const ascending = (a: number, b: number) => a - b

// Use equally sized intervals, including idle periods. Longer sessions
// widen the interval instead of rendering thousands of empty minutes.
function timeline(traces: Trace[], responses: { startMs: number; durationMs: number; internal: boolean }[]) {
  const minute = 60_000
  const earliest = traces.reduce((t, trace) => Math.min(t, trace.startMs), Infinity)
  // A service call may start minutes after its request. Trace spans are in start order.
  const latest = traces.reduce((last, trace) => {
    const time = Date.parse(trace.spans[trace.spans.length - 1]?.startTime)
    return Math.max(last, Number.isFinite(time) ? time : trace.startMs)
  }, -Infinity)
  const minutes = Math.max(1, Math.ceil((latest - earliest) / (minute * 90)))
  const width = minutes * minute
  const start = Math.floor(earliest / width) * width
  const buckets = Array.from({ length: Math.floor((latest - start) / width) + 1 },
    (_, i) => ({
      time: start + i * width, total: 0, errors: 0, internal: 0,
      elapsed: [] as number[], requests: [] as number[],
    }))
  for (const trace of traces) {
    const bucket = buckets[Math.floor((trace.startMs - start) / width)]
    bucket.total++
    if (trace.hasErrors) bucket.errors++
    bucket.elapsed.push(trace.durationMs)
  }
  for (const response of responses) {
    const bucket = buckets[Math.floor((response.startMs - start) / width)]
    bucket.requests.push(response.durationMs)
    if (response.internal) bucket.internal++
  }
  return {
    minutes,
    data: buckets.map(({ time, total, errors, elapsed, internal, requests }) => ({
      time, total, successful: total - errors, errors,
      elapsed: percentile(elapsed.sort(ascending), 95) ?? null,
      incoming: requests.length - internal, internal,
      response: percentile(requests.sort(ascending), 95) ?? null,
    })),
  }
}

function handlers(traces: Trace[], component: string) {
  const times = new Map<string, number[]>()
  for (const trace of traces) {
    for (const span of trace.spans) {
      if (!isHandlerSpan(span)) continue
      const name = spanComponent(span)
      if (!name || name === 'dash-kv-explorer' || (component && component !== name)) continue
      if (!times.has(name)) times.set(name, [])
      times.get(name)!.push(span.durationMs)
    }
  }
  return [...times].map(([name, durations]) => ({
    name, count: durations.length, p95: percentile(durations.sort(ascending), 95),
  })).sort((a, b) => b.p95 - a.p95 || a.name.localeCompare(b.name))
}

export function traceTiming(traces: Trace[], component: string, app: AppInfo | null = null) {
  const scoped = traces.filter(t => Number.isFinite(t.startMs) && (!component || t.components.has(component)))
  if (!scoped.length) return null
  const durations = scoped.map(t => t.durationMs).sort(ascending)
  const requests = httpRequests(scoped, app, component)
  const samples = requests.map(({ span, internal }) => ({
    startMs: Date.parse(span.startTime), durationMs: span.durationMs, internal,
  }))
  const responses = samples.map(s => s.durationMs).sort(ascending)
  const bounds = [5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, Infinity]
  const labels = ['<5ms', '5ms', '10ms', '25ms', '50ms', '100ms', '250ms', '500ms', '1s', '2.5s', '5s+']
  const hist = labels.map((label, i) => ({
    label, count: 0, range: i && i < labels.length - 1 ? `${label} – <${bounds[i]}ms` : label,
  }))
  for (const d of durations) hist[bounds.findIndex(upper => d < upper)].count++

  return {
    total: scoped.length,
    errors: scoped.filter(t => t.hasErrors).length,
    avg: durations.reduce((sum, d) => sum + d, 0) / durations.length,
    p50: percentile(durations, 50), p95: percentile(durations, 95), p99: percentile(durations, 99),
    responseP95: responses.length ? percentile(responses, 95) : undefined,
    comparison: [50, 95, 99].map(p => ({
      label: 'p' + p, elapsed: percentile(durations, p), response: percentile(responses, p) ?? null,
    })),
    requests, responses: responses.length, hist, timeline: timeline(scoped, samples), handlers: handlers(scoped, component),
  }
}
