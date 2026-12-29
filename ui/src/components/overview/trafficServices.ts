import type { AppInfo, ComponentInfo, Span } from '../../api/client'
import { isGuestSpan, isHandlerSpan, isHttpClientSpan, messageTarget, spanComponent, spanFailed, startDeltaMs } from '../traces/traceUtils'
import { componentNode, connectionKey, internalComponent, outboundHost, type Connection, type MapNode } from './model'

const labels = {
  sqlite: 'SQLite', kv: 'KV store', http: 'Outbound HTTP', llm: 'AI model',
  postgres: 'PostgreSQL', mysql: 'MySQL', redis: 'Redis', mqtt: 'MQTT',
}
export type ServiceKind = keyof typeof labels

interface Service {
  id: string
  name: string
  kind: ServiceKind
  label: string
  binding?: string
}

export interface ServiceOperation {
  service: Service
  component: string
  handlerKey: string
  operation: string
  time: string
  duration: number
  traceId: string
  spanId: string
  status?: string
  failed: boolean
}

export const spanKey = (s: Span) => s.traceId + '/' + s.spanId

// Use the nearest enclosing Spin handler, even through intermediate spans.
export function handlerOwner(span: Span, index: Map<string, Span>, app: AppInfo) {
  const seen = new Set([span.spanId])
  let parent = span.parentId
  while (parent && !seen.has(parent)) {
    seen.add(parent)
    const p = index.get(span.traceId + '/' + parent)
    if (!p) break
    if (p.kind === 'consumer' && !isGuestSpan(p)) {
      const target = messageTarget(p, app)
      return target && { component: target.component, handlerKey: spanKey(p) }
    }
    if (isHandlerSpan(p)) {
      return { component: spanComponent(p), handlerKey: spanKey(p) }
    }
    parent = p.parentId
  }
}

export function serviceKind(s: Span): ServiceKind | undefined {
  const a = s.attrs ?? {}
  if (isGuestSpan(s) || isHandlerSpan(s)) return
  if (/^(spin_key_value|wasi_key_value(_cas)?)\./.test(s.name)) return 'kv'
  if (s.name.startsWith('spin_llm.')) return 'llm'
  if (s.name.startsWith('spin_outbound_mqtt.')) return 'mqtt'
  // Client spans are often renamed to a verb or even the SQL statement.
  // Never use the raw name or database attributes for a display label.
  const system = a['db.system.name'] ?? a['db.system']
  if (s.name.startsWith('spin_sqlite.') || system === 'sqlite') return 'sqlite'
  if (s.name.startsWith('spin_outbound_pg.') || system === 'postgresql') return 'postgres'
  if (s.name.startsWith('spin_outbound_mysql.') || system === 'mysql') return 'mysql'
  if (s.name.startsWith('spin_outbound_redis.') || system === 'redis') return 'redis'
  if (isHttpClientSpan(s)) return 'http'
}

const verbs = new Set([
  'open', 'execute', 'get', 'set', 'delete', 'exists', 'get_keys', 'get_many', 'set_many', 'delete_many',
  'list_keys', 'current', 'new', 'increment', 'swap', 'compare_and_swap', 'infer', 'generate_embeddings', 'query', 'publish', 'open_connection',
])

function operationLabel(s: Span, kind: ServiceKind) {
  if (kind === 'sqlite' && !s.name.startsWith('spin_sqlite.')) return 'Query'
  if (kind === 'http') {
    const method = s.attrs?.['http.request.method'] ?? s.attrs?.['http.method'] ?? s.name
    return /^(GET|HEAD|PUT|POST|DELETE|PATCH|OPTIONS|CONNECT|TRACE)$/.test(method) ? method : 'Request'
  }
  const action = s.name.split('.')[1]?.replace(/_async$/, '')
  return verbs.has(action) ? action[0].toUpperCase() + action.slice(1).replace(/_/g, ' ') : 'Operation'
}

function parseURL(value?: string) {
  if (!value) return
  try {
    const url = new URL(value)
    if (url.protocol === 'http:' || url.protocol === 'https:') return url
  } catch { /* Relative URLs stay inside Spin. */ }
}

function httpService(s: Span, c: ComponentInfo, app: AppInfo): Service | undefined {
  const a = s.attrs ?? {}
  const full = a['url.full'] || a['http.url']
  const address = a['server.address']
  const port = a['server.port']
  const url = parseURL(full || (address ? `${a['url.scheme'] || 'http'}://${address}${port ? ':' + port : ''}` : undefined))
  if (!url) return
  const host = url.hostname.toLowerCase().replace(/\.$/, '')
  if (internalComponent(host) !== null || host === 'self.alt' || host === 'self') return
  const listen = parseURL(app.listenAddr)
  const local = /^(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)$/
  if (listen && listen.port === url.port && (listen.hostname === host ||
    (local.test(listen.hostname) && local.test(host)))) return

  // Keep the origin only. A resolved secret expression must not leak via
  // a node ID, title or text. Public exact matches can still be identified.
  const patterns = c.allowedOutboundHosts?.map(h => outboundHost(h, app.overviewVariables)) ?? []
  const hidden = patterns.some(p => p.refs.length && p.value == null) &&
    !patterns.some(p => p.value && parseURL(p.value)?.origin === url.origin)
  const id = hidden ? ['http', null, c.id] : ['http', url.origin]
  return {
    id: 'service:' + JSON.stringify(id), kind: 'http',
    name: hidden ? 'Hidden host' : url.host, label: hidden ? labels.http : 'Outbound ' + url.protocol.slice(0, -1).toUpperCase(),
  }
}

// A client may rename its span to the SQL statement. Only attribute SQLite
// work to a single manifest binding, never to a path or name in telemetry.
function sqliteBinding(s: Span, c: ComponentInfo) {
  if (!s.name.startsWith('spin_sqlite.') && s.attrs?.['code.namespace'] !== 'spin_factor_sqlite::host') return
  if (s.name === 'spin_sqlite.open' && spanFailed(s)) return
  // Stateful Spin reserves instance-db. A mixed component can identify
  // a single shared binding only when the connection reported its scope.
  const scope = s.attrs?.['spin.sqlite.scope']
  const databases = c.sqliteDatabases ?? []
  if (scope === 'shared') {
    const shared = databases.filter(name => name !== 'instance-db')
    if (shared.length === 1) return shared[0]
  } else if (scope == null && databases.length === 1 && databases[0] !== 'instance-db') {
    return databases[0]
  }
}

function bindingOf(s: Span, kind: ServiceKind, c: ComponentInfo) {
  if (kind === 'sqlite') return sqliteBinding(s, c)
  const bindings = kind === 'kv' ? c.keyValueStores : kind === 'llm' ? c.aiModels : undefined
  const label = kind === 'kv' ? s.attrs?.name : s.attrs?.model
  if (label) return bindings?.includes(label) ? label : undefined
  if (bindings?.length === 1) return bindings[0]
}

function serviceFor(s: Span, kind: ServiceKind, c: ComponentInfo, app: AppInfo): Service | undefined {
  if (kind === 'http') return httpService(s, c, app)
  const binding = bindingOf(s, kind, c)
  if (kind === 'sqlite' && !binding) return
  const id = 'service:' + JSON.stringify([kind, binding, binding ? null : c.id])
  const hasBinding = kind === 'kv' || kind === 'sqlite' || kind === 'llm'
  return {
    id, kind, binding, label: labels[kind],
    name: binding ?? (hasBinding ? 'Unknown binding' : 'External service'),
  }
}

export function serviceOperations(spans: Span[], app: AppInfo): ServiceOperation[] {
  const components = new Map(app.components.map(c => [c.id, c]))
  const index = new Map(spans.map(s => [spanKey(s), s]))
  const operations: ServiceOperation[] = []
  for (const s of index.values()) {
    const kind = serviceKind(s)
    if (!kind) continue
    const source = handlerOwner(s, index, app)
    if (!source || source.component === 'dash-kv-explorer') continue
    const component = components.get(source.component)
    if (!component) continue
    const service = serviceFor(s, kind, component, app)
    if (!service) continue
    const status = s.attrs?.['http.response.status_code'] ?? s.attrs?.['http.status_code']
    operations.push({
      ...source, service, traceId: s.traceId, spanId: s.spanId,
      operation: operationLabel(s, kind), failed: spanFailed(s), time: s.startTime, duration: s.durationMs,
      status: kind === 'http' && /^\d{3}$/.test(status ?? '') ? status : undefined,
    })
  }
  return operations.sort((a, b) => startDeltaMs(a.time, b.time) || a.spanId.localeCompare(b.spanId))
}

export const serviceEdge = (op: ServiceOperation) => ({ from: componentNode(op.component), to: op.service.id })

// Keep occurrence data out of Dagre. Repeated operations only change totals.
export function groupServices(operations: ServiceOperation[]) {
  const nodes = new Map<string, ServiceOperation[]>()
  const edges = new Map<string, ServiceOperation[]>()
  for (const op of operations) {
    const key = connectionKey(serviceEdge(op))
    if (!nodes.has(op.service.id)) nodes.set(op.service.id, [])
    if (!edges.has(key)) edges.set(key, [])
    nodes.get(op.service.id)!.push(op)
    edges.get(key)!.push(op)
  }
  return { nodes, edges }
}

export function withServices(base: { nodes: MapNode[]; edges: Connection[] }, manifest: MapNode[], activity: ReturnType<typeof groupServices>) {
  const present = new Set(base.nodes.map(n => n.id))
  const edges = [...activity.edges.keys()].sort().map(key => serviceEdge(activity.edges.get(key)![0]))
  const sources = new Set(edges.map(e => e.from))
  // Keep the caller visible when the current view includes only service operations.
  const nodes = [...base.nodes, ...manifest.filter(n => sources.has(n.id) && !present.has(n.id))]
  for (const id of [...activity.nodes.keys()].sort()) {
    const { name, label, kind } = activity.nodes.get(id)![0].service
    nodes.push({ id, name, detail: label, selection: { kind: 'activity', service: kind } })
  }
  return { nodes, edges: [...base.edges, ...edges] }
}
