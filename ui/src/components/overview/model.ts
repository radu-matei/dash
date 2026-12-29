import { dependencyInfo } from './dependencies'
import type { ServiceKind } from './trafficServices'
import type { OverviewVariable, AppInfo, ComponentInfo, Span, TriggerInfo } from '../../api/client'
import { isGuestSpan, isHandlerSpan, appHandler, messageCalls, messageTarget, handlerRequest, isHttpClientSpan, isHttpServerSpan, spanFailed, startDeltaMs } from '../traces/traceUtils'

// Never interpolate a secret into a label, tooltip or accessible name.
export function variableValue(variable: OverviewVariable) {
  if (variable.secret) return 'Secret'
  if (variable.value == null) return 'Unset'
  return variable.value === '' ? 'Empty string' : variable.value
}

export function componentRole(c: ComponentInfo, components?: ComponentInfo[]) {
  const triggers = c.triggers ?? []
  const publicTypes = [...new Set(triggers.filter(t => !t.private).map(t => t.type))]
  if (publicTypes.length > 1) return 'Multiple triggers'
  if (publicTypes[0] === 'http') return 'Public HTTP'
  if (publicTypes[0] === 'redis') return 'Redis subscriber'
  if (publicTypes[0]) return publicTypes[0].toUpperCase() + ' trigger'
  if (triggers.length && triggers.every(t => t.private)) return 'Private'
  if (!triggers.length && components?.some(parent => parent.dependencies?.some(d => d.component === c.id))) return 'Wasm dependency'
  return 'Component'
}

export type ComponentPanel = 'overview' | 'wasm' | 'dependencies' | 'targets'

export type Selection =
  | { kind: 'component'; componentId: string; panel?: ComponentPanel }
  | { kind: 'trigger-group'; triggerType: string }
  | { kind: 'variable'; varName: string }
  | { kind: 'resource'; resKind: 'kv' | 'sqlite'; resName: string }
  | { kind: 'outbound-host'; hostPattern: string }
  | { kind: 'ai-model'; modelName: string }

export function selectionParams(s: Selection | null): Record<string, string> {
  if (!s) return {}
  switch (s.kind) {
    case 'component': return { component: s.componentId, ...(s.panel && s.panel !== 'overview' && { panel: s.panel }) }
    case 'trigger-group': return { select: 'trigger:' + s.triggerType }
    case 'resource': return { select: s.resKind + ':' + s.resName }
    case 'variable': return { select: 'variable:' + s.varName }
    case 'outbound-host': return { select: 'host:' + s.hostPattern }
    case 'ai-model': return { select: 'ai:' + s.modelName }
  }
}

export function selectionFromParams(params: URLSearchParams, app: AppInfo): Selection | null {
  const componentId = params.get('component')
  if (componentId && app.components.some(c => c.id === componentId)) {
    const panel = params.get('panel')
    const valid = panel === 'wasm' || panel === 'dependencies' || panel === 'targets'
    return { kind: 'component', componentId, ...(valid && { panel }) }
  }
  const [kind, ...parts] = (params.get('select') ?? '').split(':')
  const value = parts.join(':')
  if (!value) return null
  switch (kind) {
    case 'trigger': return { kind: 'trigger-group', triggerType: value }
    case 'variable': return { kind: 'variable', varName: value }
    case 'kv': case 'sqlite': return { kind: 'resource', resKind: kind, resName: value }
    case 'host': return { kind: 'outbound-host', hostPattern: value }
    case 'ai': return { kind: 'ai-model', modelName: value }
    default: return null
  }
}

// Spin accepts both service chaining domains. Preserve explicit self-calls.
export function internalComponent(host: string) {
  const domain = host.replace(/^[a-z*]+:\/\//i, '').split(/[/:]/)[0].toLowerCase()
  const match = domain.match(/^(?:(.+)\.)?spin\.(?:internal|alt)\.?$/)
  return match ? match[1] ?? '*' : null
}

export function internalCallTargets(host: string, components: ComponentInfo[], self: string) {
  const target = internalComponent(host)
  if (target === null) return null
  return components.filter(c => target === '*' ? c.id !== self : c.id === target).map(c => c.id)
}

const variablePattern = /\{\{\s*([\w-]+)\s*\}\}/g

export function variableRefs(value: string) {
  return Array.from(value.matchAll(variablePattern), m => m[1])
}

export function triggerVariables(trigger: TriggerInfo) {
  return [...new Set([trigger.address, trigger.channel, trigger.route].flatMap(value => variableRefs(value ?? '')))]
}

export function usesVariable(c: ComponentInfo, name: string) {
  return Object.values(c.variables ?? {}).some(v => variableRefs(v).includes(name)) ||
    !!c.allowedOutboundHosts?.some(h => variableRefs(h).includes(name))
}

function hostNodeLabel(host: string) {
  if (host === '*' || host === 'https://*') return 'Any host'
  if (host.includes('{{')) return host
  try { return new URL(host.includes('://') ? host : 'https://' + host).host || host }
  catch { return host }
}

// Host expressions read app variables directly, independent of component
// aliases. Keep the manifest pattern as the selection and URL identity.
export function outboundHost(pattern: string, variables?: OverviewVariable[]) {
  const refs = [...new Set(variableRefs(pattern))]
  if (!refs.length) return { refs, value: pattern, label: hostNodeLabel(pattern) }

  const values = new Map<string, string>()
  for (const key of refs) {
    const entry = variables?.find(v => v.key === key)
    if (entry?.secret) return { refs, value: null, label: 'Secret' }
    if (entry?.value != null) values.set(key, entry.value)
  }
  if (values.size !== refs.length) return { refs, value: null, label: 'Unresolved' }
  const value = pattern.replace(variablePattern, (_, key) => values.get(key)!)
  // Spin skips an optional host when substitution leaves only its scheme.
  if (!value || value === 'http://' || value === 'https://') return { refs, value: null, label: 'No host' }
  return { refs, value, label: value }
}

export interface MapNode {
  id: string
  name: string
  detail: string
  selection: Selection | { kind: 'dependency'; componentId: string } | { kind: 'activity'; service: ServiceKind }
  hostRefs?: string[]
  hostRows?: number
}

export interface Connection { from: string; to: string; imports?: string[] }
export const componentNode = (id: string) => 'component:' + id
export const connectionKey = (edge: Connection) => JSON.stringify([edge.from, edge.to])

export function applicationGraph(app: AppInfo, services: boolean, variables: boolean, focus = '') {
  const nodes = new Map<string, MapNode>()
  const edges = new Map<string, Connection>()
  const componentIds = new Set(app.components.map(c => c.id))
  const connect = (from: string, to: string, name?: string) => {
    const key = connectionKey({ from, to })
    const edge: Connection = edges.get(key) ?? { from, to }
    if (name) (edge.imports ??= []).push(name)
    edges.set(key, edge)
  }
  const entries = app.triggers.filter(t => !t.private)
  for (const t of entries) {
    const id = 'trigger:' + t.type
    const routes = entries.filter(r => r.type === t.type)
    const detail = routes.length === 1 ? t.route || t.channel || t.address || 'Trigger' : `${routes.length} triggers`
    nodes.set(id, { id, name: t.type.toUpperCase(), detail, selection: { kind: 'trigger-group', triggerType: t.type } })
    connect(id, componentNode(t.component))
    if (variables) for (const varName of triggerVariables(t)) {
      const key = 'variable:' + varName
      nodes.set(key, { id: key, name: varName, detail: 'Variable', selection: { kind: 'variable', varName } })
      connect(id, key)
    }
  }
  for (const c of app.components) {
    const id = componentNode(c.id)
    nodes.set(id, {
      id, name: c.id, selection: { kind: 'component', componentId: c.id }, detail: componentRole(c, app.components),
    })
    const bind = (name: string, detail: string, selection: Selection, hostRefs?: string[]) => {
      const key = selectionParams(selection).select
      nodes.set(key, { id: key, name, detail, selection, hostRefs })
      connect(id, key)
    }
    for (const host of c.allowedOutboundHosts ?? []) {
      const { value, label, refs } = outboundHost(host, app.overviewVariables)
      const targets = value ? internalCallTargets(value, app.components, c.id) : null
      if (targets) {
        // A broad grant is a policy, not hundreds of actual calls. Keep the
        // grant inspectable, and still draw individual observed edges.
        if (targets.length > 8 && targets.includes(focus)) connect(id, componentNode(focus))
        else if (targets.length > 8) bind(label, 'Internal grant', { kind: 'outbound-host', hostPattern: host }, refs)
        else for (const target of targets) connect(id, componentNode(target))
      } else if (services) bind(label, 'Outbound host', { kind: 'outbound-host', hostPattern: host }, refs)
    }
    for (const d of c.dependencies ?? []) {
      if (d.component && componentIds.has(d.component)) {
        connect(id, componentNode(d.component), d.name)
      } else {
        const to = 'dependency:' + c.id + ':' + d.name
        const detail = d.component ? 'Missing component' : dependencyInfo(d).kind
        nodes.set(to, { id: to, name: d.name, detail, selection: { kind: 'dependency', componentId: c.id } })
        connect(id, to, d.name)
      }
    }
    if (services) {
      for (const resName of c.keyValueStores ?? []) bind(resName, 'KV store', { kind: 'resource', resKind: 'kv', resName })
      for (const resName of c.sqliteDatabases ?? []) {
        bind(resName, 'SQLite', { kind: 'resource', resKind: 'sqlite', resName })
      }
      for (const modelName of c.aiModels ?? []) bind(modelName, 'AI model', { kind: 'ai-model', modelName })
    }
    if (variables) {
      for (const varName of app.variableKeys ?? []) {
        if (usesVariable(c, varName)) bind(varName, 'Variable', { kind: 'variable', varName })
      }
    }
  }
  if (variables) {
    for (const varName of app.variableKeys ?? []) {
      const id = 'variable:' + varName
      if (!nodes.has(id)) nodes.set(id, { id, name: varName, detail: 'Unbound variable', selection: { kind: 'variable', varName } })
    }
  }
  return { nodes: [...nodes.values()], edges: [...edges.values()].filter(e => nodes.has(e.to)) }
}

type Graph = ReturnType<typeof applicationGraph>

// Manifest permissions say nothing about which connections a request used.
// Missing parents are normal for a partial trace. Keep the known handler
// visible without guessing an entry point or including unrelated triggers.
export function trafficGraph(graph: Graph, calls: Invocation[]): Graph {
  const ids = new Set(graph.nodes.map(n => n.id))
  const visible = new Set<string>()
  const edges = new Map<string, Connection>()
  for (const call of calls) {
    const to = componentNode(call.component)
    if (!ids.has(to)) continue
    visible.add(to)
    if (!call.source || !ids.has(call.source)) continue
    visible.add(call.source)
    const edge = { from: call.source, to }
    edges.set(connectionKey(edge), edge)
  }
  return {
    nodes: graph.nodes.filter(n => visible.has(n.id)).map(n =>
      n.selection.kind === 'trigger-group' ? { ...n, detail: 'Entry point' } : n),
    edges: [...edges.values()].sort((a, b) => connectionKey(a).localeCompare(connectionKey(b))),
  }
}

export function connectionsFor(graph: Graph, id: string): Graph {
  if (!id || !graph.nodes.some(n => n.id === id)) return graph
  // Walk backwards from the destination. A component can call itself or call
  // its caller back. Do not turn either grant into an extra route in.
  const incoming = new Map<string, Connection[]>()
  for (const edge of graph.edges) {
    if (!incoming.has(edge.to)) incoming.set(edge.to, [])
    incoming.get(edge.to)!.push(edge)
  }
  const visiting = new Set<string>()
  const paths = new Map<string, boolean>()
  const upstream = new Set<Connection>()
  function visit(to: string): boolean {
    if (paths.has(to)) return paths.get(to)!
    visiting.add(to)
    let entry = to.startsWith('trigger:')
    for (const edge of incoming.get(to) ?? []) {
      if (visiting.has(edge.from)) continue
      upstream.add(edge)
      if (visit(edge.from)) entry = true
    }
    visiting.delete(to)
    paths.set(to, entry)
    return entry
  }
  // Standalone and triggerless components still have useful known callers.
  const hasEntry = visit(id)
  const edges = graph.edges.filter(e =>
    (upstream.has(e) && (!hasEntry || paths.get(e.from))) ||
    (e.from === id && (e.imports || !e.to.startsWith('component:'))))
  const visible = new Set([id, ...edges.flatMap(e => [e.from, e.to])])
  const nodes = graph.nodes.filter(n => visible.has(n.id)).map(n =>
    n.selection.kind === 'trigger-group' && n.detail.endsWith(' triggers') ? { ...n, detail: 'Entry point' } : n)
  return { nodes, edges }
}

export interface Invocation {
  key: string
  component: string
  source?: string
  parentKey?: string
  requestKey?: string
  /** The client targeted this component's internal hostname. Its caller may be missing. */
  chained?: boolean
  operation: string
  status?: string
  failed: boolean
  start: number
  time: string
  duration: number
  traceId: string
  spanId: string
}

export function targetComponent(span: Span) {
  const attrs = span.attrs ?? {}
  const full = attrs['url.full'] ?? attrs['http.url']
  let host = attrs['server.address']
  if (full) {
    try { host = new URL(full).hostname } catch { return null }
  }
  return host ? internalComponent(host) : null
}

// Follow parents within one trace. Spans can arrive out of order.
export function invocations(spans: Span[], app: AppInfo): Invocation[] {
  const ids = new Set(app.components.map(c => c.id))
  const index = new Map(spans.map(s => [s.traceId + '/' + s.spanId, s]))
  const calls: Invocation[] = []
  const messages = messageCalls(spans, app)
  for (const s of spans) {
    const delivery = messages.get(s.traceId + '/' + s.spanId)
    const component = delivery ?? appHandler(s, ids)
    if (!component) continue
    let source = delivery ? 'trigger:' + s.attrs?.['messaging.system'] : undefined
    let parentKey: string | undefined
    const parent = (p: Span) => p.parentId ? index.get(p.traceId + '/' + p.parentId) : undefined
    let request: Span | undefined
    const visited = new Set([s.spanId])
    let publicRoute = false
    let chained = false
    for (let p = delivery ? undefined : parent(s); p && !visited.has(p.spanId); p = parent(p)) {
      visited.add(p.spanId)
      if (isGuestSpan(p)) continue
      if (p.kind === 'consumer') {
        const key = p.traceId + '/' + p.spanId
        const subscriber = messages.get(key)
        if (subscriber) {
          source = componentNode(subscriber)
          parentKey = key
        } else {
          const target = messageTarget(p, app)
          if (target?.component === component) source = 'trigger:' + target.type
        }
        break
      }
      if (isHandlerSpan(p)) {
        const caller = appHandler(p, ids)
        if (caller) {
          source = componentNode(caller)
          parentKey = p.traceId + '/' + p.spanId
        }
        break
      }
      const route = p.attrs?.['http.route']
      const client = isHttpClientSpan(p)
      const server = isHttpServerSpan(p)
      if (!request && (client || server || route || p.attrs?.['http.request.method'] || p.attrs?.['http.method'])) {
        request = p
        // A P3 worker can export a separate client trace. Its URL identifies
        // the destination, never the source component or the parent request.
        chained = client && targetComponent(p) === component
        publicRoute = !client && !!route &&
          app.triggers.some(t => t.type === 'http' && !t.private && t.component === component && t.route === route)
      }
      if (publicRoute && (!p.parentId || server)) source = 'trigger:http'
    }
    const attrs = s.attrs ?? {}
    const http = request?.attrs ?? {}
    const { method, path } = handlerRequest(s, request)
    const status = attrs['http.response.status_code'] ?? attrs['http.status_code'] ?? http['http.response.status_code'] ?? http['http.status_code']
    calls.push({
      key: s.traceId + '/' + s.spanId, component,
      requestKey: request && request.traceId + '/' + request.spanId,
      source, parentKey, chained, operation: [method, path].filter(Boolean).join(' ') ||
        (source?.startsWith('trigger:') && source !== 'trigger:http' ? 'Receive message' : 'Handler'), status,
      failed: spanFailed(s) || !!(request && spanFailed(request)),
      start: Date.parse(s.startTime), time: s.startTime, duration: s.durationMs, traceId: s.traceId, spanId: s.spanId,
    })
  }
  return calls.sort((a, b) => a.start - b.start || startDeltaMs(a.time, b.time))
}
