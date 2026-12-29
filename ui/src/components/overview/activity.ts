import type { ServiceOperation } from './trafficServices'
import type { Span } from '../../api/client'
import type { Invocation } from './model'

export const CALL_LIMIT = 60

export function callOrigin(call: Invocation) {
  if (call.source?.startsWith('trigger:')) return 'entry'
  if (call.source?.startsWith('component:') || call.chained) return 'internal'
  return 'unknown'
}

// Use the full matching set, even when the list only shows the last 60.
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

// Snapshot whole traces so late children of an already visible request
// cannot enter a fresh window. Check start times as well for batches that
// were still in flight when the developer started watching.
export function startWindow(spans: Span[], since = Date.now()) {
  return { since, known: new Set(spans.map(span => span.traceId)) }
}

export type TrafficWindow = ReturnType<typeof startWindow>

export function earlierTraces(spans: Span[], window: TrafficWindow) {
  const prior = new Set(window.known)
  for (const span of spans) {
    if (!prior.has(span.traceId) && Date.parse(span.startTime) < window.since) prior.add(span.traceId)
  }
  return prior
}

export function trafficSpans(spans: Span[], window: TrafficWindow | null, trace: string) {
  if (trace) return spans.filter(s => s.traceId === trace)
  if (!window) return spans
  const prior = earlierTraces(spans, window)
  return spans.filter(s => !prior.has(s.traceId))
}

// Selecting an entry reveals its entire observed request. For a nested
// call, show just the route to that occurrence, even for repeated handlers.
export function requestBranch(calls: Invocation[], path: Invocation[]) {
  const selected = path[path.length - 1]
  if (!selected || callOrigin(selected) !== 'entry') return path
  const children = new Map<string, Invocation[]>()
  for (const call of calls) {
    if (!call.parentKey || call.traceId !== selected.traceId) continue
    const list = children.get(call.parentKey) ?? []
    list.push(call)
    children.set(call.parentKey, list)
  }
  const branch = [selected]
  const seen = new Set([selected.key])
  for (const parent of branch) {
    for (const child of children.get(parent.key) ?? []) {
      if (seen.has(child.key)) continue
      seen.add(child.key)
      branch.push(child)
    }
  }
  return branch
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

// The call list renders a bounded window. For an isolated trace, move
// that window when stepping across its edges without changing the snapshot.
export function seekCall(recording: Recording, index: number, play = false, isolated = false): Recording {
  const { mapCalls } = recording
  let { offset, calls } = recording
  const last = isolated ? mapCalls.length - 1 : calls.length - 1
  const position = Math.max(0, Math.min(last, isolated ? offset + index : index))
  if (isolated && (position < offset || position >= offset + calls.length)) {
    offset = Math.max(0, Math.min(mapCalls.length - CALL_LIMIT, position - Math.floor(CALL_LIMIT / 2)))
    calls = mapCalls.slice(offset, offset + CALL_LIMIT)
  }
  return {
    ...recording, calls, offset, index: isolated ? position - offset : position,
    mode: !play ? 'paused' : position === last ? 'finished' : 'playing',
  }
}

export function activityView(calls: Invocation[], recording: Recording | null, trace = '') {
  const steps = recording?.calls ?? calls.slice(-CALL_LIMIT)
  const position = recording?.index ?? steps.length - 1
  // The feed may happen to contain just one trace. Only explicit isolation
  // enables playback, starting over when the latest call is selected.
  const canStep = steps.length > 1 && (!!trace || !!recording)
  const offset = recording?.offset ?? calls.length - steps.length
  const mapCalls = recording?.mapCalls ?? calls
  const controlPosition = trace ? offset + position : position
  const ended = controlPosition === (trace ? mapCalls : steps).length - 1
  const playFrom = trace && canStep ? (ended ? 0 : controlPosition) : undefined
  const unseen = recording ? calls.reduce((n, c) => n + Number(!recording.known.has(c.key)), 0) : 0
  return {
    steps, position, offset, mapCalls, current: steps[position], unseen, controlPosition, ended,
    mode: recording?.mode ?? 'live', live: !recording, canStep, playFrom,
  }
}

export function sourceName(source?: string) {
  if (source?.startsWith('component:')) return source.slice('component:'.length)
  if (source?.startsWith('trigger:')) return source.slice('trigger:'.length).toUpperCase()
  return undefined
}
