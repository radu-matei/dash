import type { ServiceOperation } from './trafficServices'
import type { Span } from '../../api/client'
import type { Invocation } from './model'

export const CALL_LIMIT = 60

export function callOrigin(call: Invocation) {
  if (call.source?.startsWith('trigger:')) return 'entry'
  if (call.source?.startsWith('component:') || call.chained) return 'internal'
  return 'unknown'
}

// Use the full matching set, even when replay only shows the last 60.
// Neither HTTP attributes nor an absent parent prove that a call was an entry.
export function callBreakdown(calls: Invocation[]) {
  const traces = new Set<string>()
  let entries = 0
  let internal = 0
  for (const call of calls) {
    traces.add(call.traceId)
    const origin = callOrigin(call)
    if (origin === 'entry') entries++
    if (origin === 'internal') internal++
  }
  return { traces: traces.size, entries, internal, unknown: calls.length - entries - internal }
}

// An inspection pins a snapshot. Later exports can include a parent whose
// start time predates the selected call, or evict earlier spans altogether.
export interface Recording {
  scope: string
  operations: ServiceOperation[]
  context: Invocation[]
  mapCalls: Invocation[]
  calls: Invocation[]
  known: Set<string>
  offset: number
  index: number
  mode: 'paused' | 'playing' | 'finished'
}

// A deep link can point further back than the last 60 handlers. Keep the
// bounded window around that exact occurrence, even for repeated self-calls.
export function record(calls: Invocation[], scope: string, key?: string, context = calls, operations: ServiceOperation[] = []): Recording {
  const match = key ? calls.findIndex(c => c.key === key) : -1
  const offset = Math.max(0, Math.min(calls.length - CALL_LIMIT,
    match < 0 ? calls.length : match - Math.floor(CALL_LIMIT / 2)))
  const recent = calls.slice(offset, offset + CALL_LIMIT)
  return {
    scope, context, operations, mapCalls: calls, calls: recent, known: new Set(calls.map(c => c.key)), offset,
    index: match < 0 ? recent.length - 1 : match - offset, mode: 'paused',
  }
}

// The caller passes the selected trace. Only a handler, its direct request,
// or one of its descendants links to it. A sibling may be unrelated work.
export function linkedCall(spans: Span[], calls: Invocation[], spanId: string) {
  const byId = new Map(spans.map(s => [s.spanId, s]))
  const handlers = new Map(calls.map(c => [c.spanId, c]))
  const children = new Map<string, Invocation[]>()
  for (const call of calls) {
    const parent = byId.get(call.spanId)?.parentId
    if (!parent) continue
    const list = children.get(parent) ?? []
    list.push(call)
    children.set(parent, list)
  }
  const seen = new Set<string>()
  let current = byId.get(spanId)
  while (current && !seen.has(current.spanId)) {
    const id = current.spanId
    if (handlers.has(id)) return handlers.get(id)
    const owned = children.get(id)
    if (id === spanId && owned?.length === 1) return owned[0]
    seen.add(id)
    current = current.parentId ? byId.get(current.parentId) : undefined
  }
}

// Only a trace-local handler parent can establish a path. Avoid stitching
// concurrent requests together, even inside one trace or one component.
export function callPath(byKey: Map<string, Invocation>, selected?: Invocation) {
  const path: Invocation[] = []
  const seen = new Set<string>()
  let call = selected
  while (call && call.traceId === selected?.traceId && !seen.has(call.key)) {
    seen.add(call.key)
    path.push(call)
    call = call.parentKey ? byKey.get(call.parentKey) : undefined
  }
  return path.reverse()
}

export function filterCalls(calls: Invocation[], query: string, failures: boolean) {
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean)
  if (!terms.length && !failures) return calls
  return calls.filter(c => {
    if (failures && !c.failed) return false
    const text = [c.operation, c.component, sourceName(c.source),
      c.status, c.traceId, c.spanId].join(' ').toLowerCase()
    // A public route named /internal is still an entry call.
    return terms.every(t => {
      if (t === 'detached') return c.chained && !c.source
      if (t === 'entry' || t === 'internal' || t === 'unknown') return callOrigin(c) === t
      return text.includes(t)
    })
  })
}

// Ignore late exports from traces that were already present when armed.
export function nextTrace(calls: Invocation[], known: Set<string>) {
  return calls.find(c => !known.has(c.traceId))?.traceId
}

export function seekCall(recording: Recording, index: number, play = false): Recording {
  const last = recording.calls.length - 1
  const position = Math.max(0, Math.min(last, index))
  return {
    ...recording, index: position,
    mode: !play ? 'paused' : position === last ? 'finished' : 'playing',
  }
}

export function activityView(calls: Invocation[], recording: Recording | null) {
  const steps = recording?.calls ?? calls.slice(-CALL_LIMIT)
  const position = recording?.index ?? steps.length - 1
  const unseen = recording ? calls.reduce((n, c) => n + Number(!recording.known.has(c.key)), 0) : 0
  return {
    steps, position, offset: recording?.offset ?? calls.length - steps.length, mapCalls: recording?.mapCalls ?? calls, current: steps[position], unseen,
    mode: recording?.mode ?? 'live', live: !recording,
  }
}

export function sourceName(source?: string) {
  if (source?.startsWith('component:')) return source.slice('component:'.length)
  if (source?.startsWith('trigger:')) return source.slice('trigger:'.length).toUpperCase()
  return undefined
}
