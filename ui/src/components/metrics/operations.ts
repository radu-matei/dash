import type { AppInfo, Span } from '../../api/client'
import { sourceName } from '../overview/activity'
import { componentSpans } from '../overview/componentSpans'
import { invocations } from '../overview/model'
import { serviceOperations, spanKey, type ServiceKind } from '../overview/trafficServices'
import { fmtDuration, isGuestSpan, messageTarget, spanComponent, spanFailed, startDeltaMs } from '../traces/traceUtils'
import type { HttpRequest } from './requests'
import { percentile } from './timing'

export const operations = {
  http: { label: 'Requests', detail: 'Incoming requests and internal calls by destination. Service chains count once per hop, using handler time when no request span was exported.' },
  handlers: { label: 'Handlers', detail: 'Wasm executions by destination and recorded caller. Internal calls can include requests whose parent was not exported.' },
  services: { label: 'Services', detail: 'Service totals use the same recorded calls as the traffic map. Outbound HTTP excludes internal calls. Storage totals include opens and count each batch once.' },
  host: { label: 'Host calls', detail: 'Recorded host operations grouped on their calling component. Instrumentation varies by host and log level.' },
  guest: { label: 'Guest spans', detail: 'Spans from a distinct instrumentation scope inside a handler. Nested guest spans can overlap.' },
  messages: { label: 'Messages', detail: 'Consumer spans by messaging system. A single delivery may trigger several components.' },
}
export type Category = keyof typeof operations

interface Sample {
  span: Span
  label: string
  component: string
  failed?: boolean
}

interface ServiceSample extends Sample {
  kind: ServiceKind
  operation: string
}

export type OperationGroups = Record<Exclude<Category, 'services'>, Sample[]> & { services: ServiceSample[] }

// Count recorded service operations, including opens. Each batch is one
// operation regardless of the number of keys or rows it affects.
const services = {
  http: { label: 'Outbound HTTP', color: '#b76409' },
  kv: { label: 'KV calls', color: '#087f70' },
  sqlite: { label: 'SQLite calls', color: '#2069bb' },
  postgres: { label: 'PostgreSQL calls', color: '#7042bb' },
  mysql: { label: 'MySQL calls', color: '#b63079' },
  redis: { label: 'Redis calls', color: '#c84334' },
  llm: { label: 'AI model calls', color: '#0988a1' },
  mqtt: { label: 'MQTT calls', color: '#5d8115' },
} satisfies Record<ServiceKind, { label: string; color: string }>

const reads = new Set(['Get', 'Get many', 'Get keys', 'List keys', 'Exists', 'Current'])
const writes = new Set(['Set', 'Set many', 'Delete', 'Delete many', 'Increment', 'Swap', 'Compare and swap'])

function serviceDetail(kind: ServiceKind, calls: ServiceSample[]) {
  const count = (n: number, name: string) => n ? n + ' ' + name + (n === 1 ? '' : 's') : ''
  const opens = calls.filter(c => c.operation === 'Open' || c.operation === 'Open connection').length
  const parts: string[] = []
  if (kind === 'kv') {
    const read = calls.filter(c => reads.has(c.operation)).length
    const write = calls.filter(c => writes.has(c.operation)).length
    parts.push(count(read, 'read'), count(write, 'write'), count(calls.length - read - write - opens, 'other call'))
  } else if (kind === 'sqlite' || kind === 'postgres' || kind === 'mysql') {
    const statements = calls.filter(c => c.operation === 'Execute' || c.operation === 'Query').length
    parts.push(count(statements, 'statement'), count(calls.length - statements - opens, 'other call'))
  } else {
    const durations = calls.map(c => c.span.durationMs).sort((a, b) => a - b)
    parts.push('p95 ' + fmtDuration(percentile(durations, 95)))
  }
  return [...parts, count(opens, 'open')].filter(Boolean).join(' · ')
}

export function serviceSummaries(samples: ServiceSample[]) {
  const groups = new Map<ServiceKind, ServiceSample[]>()
  for (const sample of samples) {
    if (!groups.has(sample.kind)) groups.set(sample.kind, [])
    groups.get(sample.kind)!.push(sample)
  }
  return (Object.keys(services) as ServiceKind[]).flatMap(kind => {
    const calls = groups.get(kind)
    if (!calls) return []
    return [{
      kind, ...services[kind], calls, detail: serviceDetail(kind, calls),
      errors: calls.filter(c => c.failed).length,
    }]
  })
}

export type ServiceSummary = ReturnType<typeof serviceSummaries>[number]

export function serviceTimeline(services: ServiceSummary[], timeline: { minutes: number; data: { time: number }[] }) {
  const empty = Object.fromEntries(services.map(s => [s.kind, 0]))
  const rows: Record<string, number>[] = timeline.data.map(({ time }) => ({ time, ...empty }))
  if (!rows.length) return rows
  for (const { kind, calls } of services) {
    for (const { span } of calls) {
      const bucket = Math.floor((Date.parse(span.startTime) - rows[0].time) / (timeline.minutes * 60_000))
      if (rows[bucket]) rows[bucket][kind]++
    }
  }
  return rows
}

// Reuse the map's attribution and redaction rules. Labels only describe the
// operation, never a concrete request path, instance ID, SQL or guest payload.
export function operationSamples(spans: Span[], app: AppInfo, component: string, requests: HttpRequest[]) {
  const groups: OperationGroups = {
    http: requests.map(r => ({ ...r, label: r.internal ? 'Internal · ' + r.label : r.label })),
    handlers: [], services: [], host: [], guest: [], messages: [],
  }
  const index = new Map(spans.map(s => [spanKey(s), s]))
  const ids = new Set(app.components.map(c => c.id))
  const include = (id: string) => id !== 'dash-kv-explorer' && (!component || component === id)

  for (const call of invocations(spans, app)) {
    if (!include(call.component) || index.get(call.key)?.kind === 'consumer') continue
    const label = call.parentKey ? 'From ' + sourceName(call.source)
      : call.chained ? 'Internal call' : call.source ? sourceName(call.source) + ' trigger' : 'Unknown caller'
    groups.handlers.push({ label, component: call.component, span: index.get(call.key)!, failed: call.failed })
  }
  for (const op of serviceOperations(spans, app)) {
    if (!include(op.component)) continue
    groups.services.push({
      component: op.component, span: index.get(op.traceId + '/' + op.spanId)!,
      kind: op.service.kind, operation: op.operation, failed: op.failed,
      label: [op.service.label, op.service.name, op.operation].join(' · '),
    })
  }
  const { hosts, guests } = componentSpans(spans, app)
  for (const op of [...hosts, ...guests]) {
    if (!include(op.component)) continue
    const group = op.guestScope ? groups.guest : groups.host
    group.push({
      component: op.component, span: index.get(op.traceId + '/' + op.spanId)!,
      label: (op.guestScope ?? op.category) + ' · ' + op.operation,
    })
  }
  for (const span of spans) {
    if (isGuestSpan(span) || span.kind !== 'consumer') continue
    const id = messageTarget(span, app)?.component ?? spanComponent(span)
    if (!include(id)) continue
    const owner = ids.has(id) ? id : ''
    const system = span.attrs?.['messaging.system'] ?? ''
    const label = /^[a-z][a-z0-9_-]{0,40}$/.test(system) ? system + ' · Receive' : 'Receive'
    groups.messages.push({ component: owner, span, label })
  }
  return groups
}

// Sweep half-open intervals. Use relative times to retain sub-millisecond
// precision. Estimated arrival timestamps cannot establish concurrency.
function peakOverlap(samples: Sample[]) {
  const intervals = samples.filter(({ span: s }) =>
    !s.timeEstimated && s.durationMs > 0 && Number.isFinite(Date.parse(s.startTime)))
  if (!intervals.length) return null
  const origin = intervals[0].span.startTime
  const ends = intervals.flatMap(({ span }) => {
    const start = Math.round(startDeltaMs(span.startTime, origin) * 1e6)
    return [{ time: start, delta: 1 }, { time: start + Math.round(span.durationMs * 1e6), delta: -1 }]
  })
  let current = 0, peak = 0
  for (const edge of ends.sort((a, b) => a.time - b.time || a.delta - b.delta)) {
    current += edge.delta
    peak = Math.max(peak, current)
  }
  return peak
}

export function operationRows(samples: Sample[]) {
  const rows = new Map<string, Sample[]>()
  for (const sample of samples) {
    const id = JSON.stringify([sample.component, sample.label])
    if (!rows.has(id)) rows.set(id, [])
    rows.get(id)!.push(sample)
  }
  return Array.from(rows, ([id, group]) => {
    group.sort((a, b) => a.span.durationMs - b.span.durationMs)
    const { label, component } = group[0]
    const durations = group.map(s => s.span.durationMs)
    const outcomes = new Map<string, { count: number; span: Span }>()
    for (const { span, failed = spanFailed(span) } of group) {
      const status = span.attrs?.['http.response.status_code'] || span.attrs?.['http.status_code'] || ''
      const outcome = /^[1-5]\d\d$/.test(status) && (!failed || /^[45]/.test(status))
        ? status[0] + 'xx' : failed ? 'Error' : 'OK'
      // The final sample of each outcome is its slowest recorded example.
      outcomes.set(outcome, { count: (outcomes.get(outcome)?.count ?? 0) + 1, span })
    }
    return {
      id, label, component, count: group.length, peak: peakOverlap(group),
      outcomes: [...outcomes].sort(([a], [b]) => a.localeCompare(b)),
      p50: percentile(durations, 50), p95: percentile(durations, 95),
      slowest: group[group.length - 1].span,
    }
  })
}
