import type { Span, AppInfo } from '../../api/client'
import { componentHex } from '../../componentColors'
import type { TraceGroup, SpanNode } from './types'

export const EXEC_WASM_PREFIX = 'execute_wasm_component '

// Spin emits its own spans under the 'spin' instrumentation scope.
// A different scope suggests guest instrumentation when nested inside a
// handler. Old exports without scopes still use the existing Spin rules.
export function isGuestSpan(span: Span) {
  return !!span.scope && span.scope !== 'spin'
}

export function isHandlerSpan(span: Span) {
  return !isGuestSpan(span) && span.name?.startsWith(EXEC_WASM_PREFIX)
}

// Traffic and Traces count the same component executions. Supporting spans
// (HTTP clients, storage) don't add calls to either view.
export function appHandler(span: Span, components: { has(id: string): boolean }) {
  if (!isHandlerSpan(span)) return
  const component = spanComponent(span)
  if (components.has(component)) return component
}

// Spin's Redis trigger records one consumer per message. A channel can fan
// out to multiple components, or be reused on separate brokers. Never use
// service.name (the whole app) or guess between possible subscribers.
export function messageTarget(span: Span, app?: AppInfo | null) {
  if (span.kind !== 'consumer' || isGuestSpan(span)) return
  const attrs = span.attrs ?? {}
  const type = attrs['messaging.system']
  if (!type || type === 'http') return
  const explicit = attrs.component_id ?? attrs.component
  const channel = attrs['messaging.destination.name'] ?? attrs['messaging.destination'] ??
    (type === 'redis' && span.name.endsWith(' receive') ? span.name.slice(0, -8) : undefined)
  if (!explicit && !channel) return
  const matches = app?.triggers?.filter(t => t.type === type &&
    (!explicit || explicit === t.component) && (!channel || channel === t.channel || t.channel?.includes('{{')))
  if (matches?.length !== 1 || (channel && channel !== matches[0].channel)) return
  if (!app?.components.some(c => c.id === matches[0].component)) return
  return matches[0]
}

// If a trigger exports a separate execution span, use its timing and count
// the call once. Otherwise use the receive span as the recorded delivery.
export function messageCalls(spans: Span[], app: AppInfo | null) {
  const calls = new Map<string, string>()
  if (!app?.triggers?.some(t => t.type !== 'http')) return calls
  for (const s of spans) {
    const target = messageTarget(s, app)
    if (target) calls.set(s.traceId + '/' + s.spanId, target.component)
  }
  if (calls.size) for (const s of spans) {
    if (!s.parentId || !isHandlerSpan(s)) continue
    const parent = s.traceId + '/' + s.parentId
    if (calls.get(parent) === spanComponent(s)) calls.delete(parent)
  }
  return calls
}

export function traceCallCounts(spans: Span[], app: AppInfo | null) {
  const ids = new Set(app?.components.map(c => c.id))
  const totals = new Map<string, number>()
  const messages = messageCalls(spans, app)
  for (const span of spans) {
    if (appHandler(span, ids) || messages.has(span.traceId + '/' + span.spanId)) {
      totals.set(span.traceId, (totals.get(span.traceId) ?? 0) + 1)
    }
  }
  return totals
}

// Older Dash receivers discarded OTLP kind. Spin's instrumentation namespace
// still distinguishes incoming requests from detached HTTP client spans.
export function isHttpServerSpan(span: Span) {
  if (isGuestSpan(span) || span.kind === 'client') return false
  const attrs = span.attrs ?? {}
  return attrs['code.namespace'] === 'spin_trigger_http::server' ||
    (span.kind === 'server' && !!(attrs['http.request.method'] || attrs['http.method'] || attrs['http.route']))
}

export function isHttpClientSpan(span: Span) {
  if (isGuestSpan(span) || isHttpServerSpan(span)) return false
  const attrs = span.attrs ?? {}
  if (span.name === 'spin_outbound_http.send_request' || attrs['code.namespace']?.startsWith('spin_factor_outbound_http')) return true
  if (span.kind === 'client' && (attrs['url.full'] || attrs['http.url'])) return true
  if (!attrs['http.request.method'] && !attrs['http.method']) return false
  return span.kind === 'client' || (!attrs['http.route'] && !!(attrs['url.full'] || attrs['http.url']))
}

// Only an incoming HTTP request can supply the response time. A test run
// wrapping several requests has its own root.
export function hasHttpRoot(trace: TraceGroup) {
  return trace.responseMs !== undefined
}

// ─── Color palette ────────────────────────────────────────────────────────────

export function buildColorMap(spans: Span[], colors: Map<string, string>): Map<string, string> {
  const m = new Map(colors)
  for (const s of spans) {
    const component = spanComponent(s)
    if (component && !m.has(component)) m.set(component, componentHex(component))
  }
  return m
}

// ─── Trace grouping ───────────────────────────────────────────────────────────

// Build route→component map from app triggers (e.g. "/agent/..." → "ai-router")
export function buildRouteMap(app: AppInfo | null): Map<string, string> {
  const m = new Map<string, string>()
  if (!app) return m
  for (const t of app.triggers ?? []) {
    if ((!t.type || t.type === 'http') && !t.private && t.route && t.component) m.set(t.route, t.component)
  }
  return m
}

// Inspecting KV data sends real requests to a dashboard-injected component.
// Exclude just that traffic from default app timings. Preserve correlated
// requests (e.g. Hurl) with a different root and explicit trace links.
export function isExplorerTrace(trace: TraceGroup): boolean {
  return trace.component === 'dash-kv-explorer' && !!trace.httpPath?.startsWith('/internal/kv-explorer/')
}

// Subtract timestamps before converting the nanosecond remainder to
// milliseconds. Absolute epoch milliseconds lose precision on fast handlers.
function subMillisecond(iso: string) {
  return Number((iso.match(/\.\d{3}(\d+)/)?.[1] ?? '').padEnd(6, '0'))
}

export function startDeltaMs(time: string, origin: string) {
  return Date.parse(time) - Date.parse(origin) + (subMillisecond(time) - subMillisecond(origin)) / 1e6
}

function elapsedMs(spans: Span[], origin: string) {
  return spans.reduce((latest, s) =>
    Math.max(latest, startDeltaMs(s.startTime, origin) + s.durationMs), 0)
}

export function groupTraces(spans: Span[], routeMap: Map<string, string>, app?: AppInfo | null): TraceGroup[] {
  const map = new Map<string, Span[]>()
  for (const s of spans) {
    const arr = map.get(s.traceId) ?? []; arr.push(s); map.set(s.traceId, arr)
  }
  return Array.from(map.entries()).map(([traceId, ss]) => {
    const sorted = [...ss].sort((a, b) => startDeltaMs(a.startTime, b.startTime))
    // A trace with no parentless span never received its root (the parent
    // context was dropped upstream). Still render it as a single row, titled
    // from its earliest span, and mark it as incomplete.
    const roots = sorted.filter(s => !s.parentId)
    const rootSpan = roots[0]
    // A traceparent supplied by an outside caller leaves a missing parent
    // but still gives us Spin's server duration. Never pick one request out
    // of a batch of independent server spans sharing a trace ID.
    const servers = rootSpan ? [] : sorted.filter(isHttpServerSpan)
    const entry = servers.length === 1 && !sorted.some(s => s.spanId === servers[0].parentId) ? servers[0] : undefined
    const root = rootSpan ?? entry ?? sorted[0]
    const clientRoot = !!rootSpan && !isGuestSpan(rootSpan) && (rootSpan.kind === 'client' || isHttpClientSpan(rootSpan))
    const startMs = new Date(sorted[0].startTime).getTime()
    const durationMs = elapsedMs(sorted, sorted[0].startTime)
    const rootAttrs = isGuestSpan(root) ? {} : root.attrs ?? {}
    // Match the root to its manifest route before looking at nested handlers.
    // The resource-level service name ("spin") alone doesn't identify a component.
    const httpRoute = rootAttrs['http.route']
    const execSpan = sorted.find(isHandlerSpan)
    const component =
      (!clientRoot && routeMap.get(httpRoute)) || messageTarget(root, app)?.component || rootAttrs.component_id ||
      (execSpan && spanComponent(execSpan)) ||
      sorted.find(s => !isGuestSpan(s) && s.component && s.component !== 'spin')?.component || ''
    const components = new Set<string>()
    if (component) components.add(component)
    for (const s of sorted) {
      const id = messageTarget(s, app)?.component || spanComponent(s)
      if (id && (id !== 'spin' || isHandlerSpan(s) || s.attrs?.component_id)) components.add(id)
    }
    const httpMethod = rootAttrs['http.method'] ?? rootAttrs['http.request.method']

    return {
      traceId, rootName: isGuestSpan(root) ? 'Scope · ' + root.scope : root.name || traceId.slice(0, 8),
      component,
      components,
      startMs, endMs: startMs + durationMs, durationMs,
      responseMs: httpMethod && !clientRoot && roots.length <= 1 && !isHandlerSpan(root)
        ? (rootSpan ?? entry)?.durationMs : undefined,
      clientRoot,
      spanCount: ss.length,
      hasErrors: ss.some(spanFailed),
      incomplete: !rootSpan,
      timeEstimated: !!sorted[0].timeEstimated,
      spans: sorted,
      httpMethod,
      httpStatus: rootAttrs['http.response.status_code'] ?? rootAttrs['http.status_code'],
      httpPath: clientRoot ? handlerRequest(root).path : httpPathFromAttrs(rootAttrs),
    }
  }).sort((a, b) => b.startMs - a.startMs || startDeltaMs(b.spans[0].startTime, a.spans[0].startTime))
}

// ─── Span tree ────────────────────────────────────────────────────────────────

// Spin often records only the component name on an execution span. For a
// private service chain the parent HTTP client span holds the request URL.
// A direct parent handler represents a different call and must be ignored.
export function handlerRequest(span: Span, parent?: Span) {
  const own = isGuestSpan(span) ? {} : span.attrs ?? {}
  const http = parent && !isGuestSpan(parent) && !isHandlerSpan(parent) ? parent.attrs ?? {} : {}
  const method = own['http.request.method'] ?? own['http.method'] ?? http['http.request.method'] ?? http['http.method']
  function path(attrs: Record<string, string>) {
    const direct = attrs['url.path'] ?? attrs['http.target']
    if (direct?.startsWith('/')) return direct.split(/[?#]/)[0]
    const full = direct || attrs['url.full'] || attrs['http.url']
    if (full) {
      try { return new URL(full).pathname } catch { /* No trustworthy path. */ }
    }
    return attrs['http.route']?.split(/[?#]/)[0]
  }
  return { method, path: path(own) ?? path(http) }
}

export function buildTree(spans: Span[]): SpanNode[] {
  const map = new Map<string, SpanNode>()
  for (const s of spans) map.set(s.spanId, { span: s, children: [], depth: 0 })
  const roots: SpanNode[] = []
  for (const node of map.values()) {
    const parent = node.span.parentId ? map.get(node.span.parentId) : undefined
    if (isHandlerSpan(node.span)) node.request = handlerRequest(node.span, parent?.span)
    if (parent) parent.children.push(node)
    else roots.push(node)
  }
  const setDepth = (n: SpanNode, d: number) => {
    n.depth = d
    n.children.sort((a, b) => startDeltaMs(a.span.startTime, b.span.startTime))
    n.children.forEach(c => setDepth(c, d + 1))
  }
  roots.sort((a, b) => startDeltaMs(a.span.startTime, b.span.startTime))
  roots.forEach(r => setDepth(r, 0))
  return roots
}

export function flattenTree(nodes: SpanNode[], collapsed?: Set<string>): SpanNode[] {
  const out: SpanNode[] = []
  const visit = (n: SpanNode) => {
    out.push(n)
    if (!collapsed?.has(n.span.spanId)) n.children.forEach(visit)
  }
  nodes.forEach(visit)
  return out
}

// Promote handlers through hidden client and runtime spans, keeping each
// call under its nearest visible caller. Keep the original nodes so that
// details, search and focus still have the full span and request context.
function handlerSiblings(nodes: SpanNode[]) {
  const handlers: SpanNode[] = []
  function collect(node: SpanNode) {
    if (isHandlerSpan(node.span)) handlers.push(node)
    else node.children.forEach(collect)
  }
  nodes.forEach(collect)
  return handlers.sort((a, b) => startDeltaMs(a.span.startTime, b.span.startTime))
}

const MAX_INDENTS = 8

export function waterfallRows(roots: SpanNode[], handlersOnly: boolean, collapsed?: ReadonlySet<string>) {
  // A true guide continues past this branch to the next visible sibling.
  const rows: { node: SpanNode; guides: boolean[] }[] = []
  function visit(node: SpanNode, guides: boolean[]) {
    rows.push({ node, guides })
    if (!handlersOnly && collapsed?.has(node.span.spanId)) return
    const children = handlersOnly ? handlerSiblings(node.children) : node.children
    children.forEach((child, i) => {
      visit(child, [...guides, i < children.length - 1].slice(-MAX_INDENTS))
    })
  }
  const visible = handlersOnly ? handlerSiblings(roots) : roots
  visible.forEach(root => visit(root, []))
  return rows
}

// A child's execution can outlast its caller. Use the actual parent chain,
// never a time range that might include a concurrent but unrelated request.
export function focusCall(root: SpanNode) {
  const nodes = flattenTree([root])
  const spans = nodes.map(n => n.span)
  const origin = spans.reduce((first, s) =>
    startDeltaMs(s.startTime, first) < 0 ? s.startTime : first, root.span.startTime)
  return { nodes, origin, durationMs: elapsedMs(spans, origin) }
}

// Each occurrence remains selectable, even when many calls look identical.
export function handlerOrdinals(handlers: SpanNode[]) {
  const groups = new Map<string, string[]>()
  for (const { span, request } of handlers) {
    const { method, path } = request ?? handlerRequest(span)
    if (!path) continue
    const key = JSON.stringify([spanComponent(span), method, path])
    const ids = groups.get(key) ?? []
    ids.push(span.spanId)
    groups.set(key, ids)
  }
  const ordinals = new Map<string, string>()
  for (const ids of groups.values()) {
    if (ids.length > 1) ids.forEach((id, i) => ordinals.set(id, `${i + 1}/${ids.length}`))
  }
  return ordinals
}

export function spanComponent(span: Span): string {
  if (isGuestSpan(span)) return ''
  if (isHandlerSpan(span)) return span.name.slice(EXEC_WASM_PREFIX.length).trim()
  return span.attrs?.component_id ?? span.component ?? ''
}

// The flattened tree is parent-first, including when a subtree is focused.
// Only a recorded handler can attribute guest work to a component. An
// unrelated root, a route match or a guest's component_id is insufficient.
export function waterfallComponents(nodes: SpanNode[], rootComponent?: string) {
  const components = new Map<string, string>()
  const owners = new Map<string, string>()
  for (const { span } of nodes) {
    const explicit = spanComponent(span)
    const owner = isHandlerSpan(span) ? explicit : span.parentId && owners.get(span.parentId)
    if (owner) owners.set(span.spanId, owner)
    const inherited = span.parentId ? components.get(span.parentId) : rootComponent
    const component = isGuestSpan(span) ? owner
      : explicit && (explicit !== 'spin' || isHandlerSpan(span) || span.attrs?.component_id) ? explicit : inherited
    if (component) components.set(span.spanId, component)
  }
  return components
}

/** Trace list and waterfall search cover the same evidence, including embedded events. */
export function matchesSpan(span: Span, query: string): boolean {
  const match = (value: string) => value.toLowerCase().includes(query)
  const attributesMatch = (attrs?: Record<string, string>) =>
    Object.entries(attrs ?? {}).some(([k, v]) => match(k) || match(String(v)))
  return match(span.name) || match(span.spanId) || match(span.component ?? '') || match(span.scope ?? '') ||
    attributesMatch(span.attrs) || !!span.events?.some(ev => match(ev.name) || attributesMatch(ev.attrs))
}

export function spanFailed(span: Span): boolean {
  const status = span.attrs?.['http.response.status_code'] || span.attrs?.['http.status_code']
  return span.status === 'ERROR' || /^5\d{2}$/.test(status ?? '')
}

/** Only include identifiers, status and timing, never arbitrary telemetry.
 * Span names may be SQL. URLs, attributes and events may include
 * user data. Limit component names to those actually in the manifest. */
export function traceSummary(trace: TraceGroup, app: AppInfo | null, selectedSpanId?: string | null): string {
  const manifestIds = new Set(app?.components?.map(c => c.id).filter(id => /^[a-z0-9][a-z0-9_-]*$/i.test(id)))
  const components = [...trace.components].filter(id => manifestIds.has(id))
  const lines = [
    `Spin trace ${/^(?!0{32}$)[0-9a-f]{32}$/i.test(trace.traceId) ? trace.traceId : '(nonstandard ID)'}`,
    `Start ${trace.timeEstimated ? '≈ ' : ''}${new Date(trace.startMs).toISOString()}`,
    `Elapsed ${fmtDuration(trace.durationMs)} · ${trace.spanCount} ${trace.spanCount === 1 ? 'span' : 'spans'}${trace.incomplete ? ' · missing root' : ''}`,
  ]
  if (trace.responseMs !== undefined) {
    const method = /^(GET|HEAD|POST|PUT|DELETE|CONNECT|OPTIONS|TRACE|PATCH)$/.test(trace.httpMethod ?? '') ? trace.httpMethod : 'HTTP'
    const status = /^[1-5]\d{2}$/.test(trace.httpStatus ?? '') ? ' ' + trace.httpStatus : ''
    lines.push(`${method}${status} · response ${fmtDuration(trace.responseMs)}`)
  }
  if (trace.clientRoot) lines.push('Client operation · caller not recorded')
  if (components.length) lines.push('Components ' + components.slice(0, 12).join(', ') + (components.length > 12 ? ', …' : ''))
  const handlers = trace.spans.filter(isHandlerSpan)
  const errors = trace.spans.filter(spanFailed)
  const describe = (s: Span) => {
    const component = spanComponent(s)
    const fields = [manifestIds.has(component) ? component : 'span', fmtDuration(s.durationMs)]
    if (/^(?!0{16}$)[0-9a-f]{16}$/i.test(s.spanId)) fields.push(s.spanId)
    const delta = startDeltaMs(s.startTime, trace.spans[0].startTime)
    fields.push('+' + (delta ? fmtDuration(delta) : '0ms'))
    if (isHandlerSpan(s)) fields.push('handler')
    const status = s.attrs?.['http.response.status_code'] || s.attrs?.['http.status_code']
    if (/^[1-5]\d{2}$/.test(status ?? '')) fields.push('HTTP ' + status)
    if (s.status === 'ERROR') fields.push('OTel ERROR')
    return fields.join(' · ')
  }
  if (handlers.length) {
    const longest = handlers.reduce((a, b) => a.durationMs >= b.durationMs ? a : b)
    lines.push(`Handlers ${handlers.length} · longest ${describe(longest)}`)
  }
  const selected = selectedSpanId && trace.spans.find(s => s.spanId === selectedSpanId)
  const examples = errors.slice(0, 3)
  const evidence = (s: Span) => describe(s) + (s === selected ? ' · selected' : '')
  lines.push(`Errors ${errors.length}` + (examples.length ? ` · first ${evidence(examples[0])}` : ''))
  for (const [i, span] of examples.slice(1).entries()) lines.push(`Error ${i + 2} · ${evidence(span)}`)
  if (errors.length > examples.length) lines.push(`… and ${errors.length - examples.length} more`)
  if (selected && !examples.includes(selected)) {
    lines.push('Selected ' + describe(selected) + (spanFailed(selected) ? ' · error' : ''))
  }
  return lines.join('\n')
}

/** Count all descendants (children, grandchildren, etc.) of a node. */
export function descendantCount(node: SpanNode): number {
  let count = 0
  const visit = (n: SpanNode) => { count += n.children.length; n.children.forEach(visit) }
  visit(node)
  return count
}

// ─── Formatting ───────────────────────────────────────────────────────────────

export function fmtDuration(ms: number): string {
  if (ms > 0 && ms < 1) return fmtNs(Math.max(1, Math.round(ms * 1e6)))
  if (ms === 0) return '<1ms'
  if (ms < 1000) return `${Math.round(ms)}ms`
  return `${(ms / 1000).toFixed(2)}s`
}

const clock = new Intl.DateTimeFormat('en-US', {
  hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit',
  // @ts-expect-error Supported by browsers, missing from the ES2020 lib.
  fractionalSecondDigits: 3,
})

export function fmtTime(ms: number): string {
  return Number.isFinite(ms) ? clock.format(ms) : '—'
}

export function fmtNs(ns: number): string {
  if (ns < 1_000) return `${ns}ns`
  if (ns < 1_000_000) return `${(ns / 1_000).toFixed(1)}μs`
  return `${(ns / 1_000_000).toFixed(2)}ms`
}

// ─── Constants ────────────────────────────────────────────────────────────────

// Well-known OTel attrs to highlight prominently in span detail
export const KEY_ATTRS = [
  'component_id', 'server.address', 'url.full',
  'http.request.method', 'url.path', 'http.response.status_code',
  'http.method', 'http.url', 'http.route', 'http.status_code',
  'rpc.method', 'db.statement', 'db.system',
  'error.message', 'exception.message', 'exception.type',
  'span.kind', 'key', 'command',
]
// Attrs that are low-signal noise for end users
export const SKIP_ATTRS = new Set(['busy_ns', 'idle_ns', 'code.filepath', 'code.lineno', 'code.namespace', 'otel.scope.name'])

const ANSI_RE = /\x1B\[[0-9;]*[A-Za-z]/g
export const stripAnsi = (s: string) => s.replace(ANSI_RE, '')

// ─── HTTP attribute extraction ────────────────────────────────────────────────

/**
 * Extract the request path from a span's attrs. Tries common OTel conventions
 * in priority order. Returns undefined when no path attribute is present.
 * For full URLs, parses out just the path+query to keep the list row compact.
 */
export function httpPathFromAttrs(attrs: Record<string, string>): string | undefined {
  const direct = attrs['url.path'] ?? attrs['http.target'] ?? attrs['http.route']
  if (direct) return direct
  const full = attrs['url.full'] ?? attrs['http.url']
  if (full) {
    try {
      const u = new URL(full)
      return u.pathname + u.search
    } catch {
      return full
    }
  }
  return undefined
}

/**
 * Extract a displayable URL or host+path from a span's attrs. Used by the
 * waterfall to label outbound HTTP client spans. Prefers the full URL so
 * users can see the destination host; falls back to path-only.
 */
export function httpUrlFromAttrs(attrs: Record<string, string>): string | undefined {
  const full = attrs['url.full'] ?? attrs['http.url']
  if (full) return full
  const host = attrs['server.address'] ?? attrs['net.peer.name']
  const path = attrs['url.path'] ?? attrs['http.target'] ?? attrs['http.route']
  if (host && path) return `${host}${path}`
  if (host) return host
  return path
}
