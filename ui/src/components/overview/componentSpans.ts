import type { AppInfo, Span } from '../../api/client'
import { isGuestSpan, isHandlerSpan, spanFailed, startDeltaMs } from '../traces/traceUtils'
import { handlerOwner, serviceKind, spanKey } from './trafficServices'

export interface ActivitySpan {
  component: string
  handlerKey: string
  traceId: string
  spanId: string
  category: string
  operation: string
  guestScope?: string
  time: string
  duration: number
  failed: boolean
}

type Label = Pick<ActivitySpan, 'category' | 'operation' | 'guestScope'>

// Familiar interfaces get friendly groups. Recognition of imports does not
// depend on this list. Keep unfamiliar interfaces in one bounded row.
const categories = new Map([
  ['preopens', 'Filesystem'], ['descriptor', 'Filesystem'], ['directory-entry-stream', 'Filesystem'],
  ['wall-clock', 'Clocks'], ['system-clock', 'Clocks'], ['monotonic-clock', 'Clocks'],
  ['random', 'Random'], ['insecure', 'Random'], ['insecure-seed', 'Random'],
  ['poll', 'I/O'], ['streams', 'I/O'], ['environment', 'CLI'], ['exit', 'CLI'],
  ...['stdin', 'stdout', 'stderr'].flatMap(s => [[s, 'CLI'], ['terminal-' + s, 'CLI']] as const),
])
const other = 'Other host calls'
const title = (id: string) => id[0].toUpperCase() + id.slice(1).replace(/[-_]/g, ' ')
const symbol = /^[a-zA-Z][a-zA-Z0-9_-]{0,62}$/

// Wasmtime emits "wit-bindgen import" with a module and function at TRACE.
// Use only bounded interface identifiers, never arguments or event data.
function importLabel(s: Span): Label | undefined {
  const { module: id = '', function: fn = '' } = s.attrs ?? {}
  // Accept both short interface names and versioned package interfaces.
  const module = /^(?:[a-z][a-z0-9-]*:[a-z][a-z0-9-]*\/)?([a-z][a-z0-9-]{0,62})(?:@[0-9][0-9a-z.-]*)?$/.exec(id)?.[1]
  const method = /^(?:\[(?:method|static)\]([a-z][a-z0-9-]{0,62})\.|\[constructor\])?([a-z][a-z0-9-]{0,62})$/.exec(fn)
  if (!method || !module) {
    // Unknown future identifier formats can still carry a recorded boundary.
    // Keep the drill-down even when no part of the name is safe to show.
    if (s.scope === 'spin') return { category: other, operation: 'WIT import' }
    return
  }
  const [, resource, action] = method
  const key = module === 'types' ? resource ?? (action === 'filesystem-error-code' ? 'descriptor' : module) : module
  // Some builds emit both the WIT boundary and the service operation.
  if (/^(?:http|outgoing-handler|incoming-handler|sockets|tcp|udp|ip-name-lookup)$/.test(module) ||
    /^(?:tcp-socket|udp-socket|incoming-request|outgoing-request|incoming-response|outgoing-response|fields)$/.test(key)) return
  const category = categories.get(key) ?? other
  return { category, operation: category === other ? key + ' · ' + action : title(action) }
}

function hostLabel(s: Span, index: Map<string, Span>): Label | undefined {
  if (s.attrs?.['spin.sqlite.scope'] === 'instance') {
    if (s.name === 'spin_sqlite.open') return { category: 'Instance SQLite', operation: 'Open' }
    if (s.name === 'spin_sqlite.execute') return { category: 'Instance SQLite', operation: 'Execute' }
    if (s.name === 'sqlite.query' && s.attrs['code.namespace'] === 'spin_factor_sqlite::host') {
      return { category: 'Instance SQLite', operation: 'Query' }
    }
  }
  // Apply this before resolving the binding. Unattributed SQL, internal
  // requests and missing services must not turn into local host calls.
  if (serviceKind(s) || isHandlerSpan(s)) return
  if (s.name === 'wit-bindgen import') return importLabel(s)
  if (s.name === 'wit-bindgen export') return
  if (s.name === 'spin_variables.get') {
    const parent = index.get(s.traceId + '/' + s.parentId)
    if (parent && !isGuestSpan(parent) && (parent.name === 'spin_config.get' || parent.name === 'wasi_config.get')) return
    return { category: 'Variables', operation: 'Get' }
  }
  if (s.name === 'spin_config.get' || s.name === 'wasi_config.get') return { category: 'Variables', operation: 'Get' }
  if (s.name === 'wasi_config.get_all') return { category: 'Variables', operation: 'Get all' }

  const attrs = s.attrs ?? {}
  const namespace = attrs['code.module.name'] || attrs['code.namespace'] || ''
  if (s.kind === 'server' || s.kind === 'consumer' || /^spin_trigger_/.test(namespace) ||
    /^(?:spin_variables\.get_from_|spin_trigger_)/.test(s.name) ||
    Object.keys(attrs).some(k => /^(?:db|http|url|network|rpc|messaging)\./.test(k))) return
  // Spin factors commonly instrument spin_<factor>.<method>. Extensions
  // may instead supply only a host namespace or use Spin's tracer with a
  // client/producer span. Never promote arbitrary application span names.
  const op = /^((?:spin|wasi)_[a-z][a-z0-9_]{0,47})\.([a-z][a-z0-9_]{0,47})$/.exec(s.name)
  if (op) return { category: other, operation: op[1] + ' · ' + op[2] }
  const host = /^([a-z][a-z0-9_]{0,62})::host(?:::|$)/.exec(namespace)
  const client = s.kind === 'client' || s.kind === 'producer'
  if (host || (s.scope === 'spin' && client)) return { category: other, operation: host ? host[1] : 'Host operation' }
}

export function componentSpans(spans: Span[], app: AppInfo) {
  const components = new Set(app.components.map(c => c.id))
  const index = new Map(spans.map(s => [spanKey(s), s]))
  const hosts: ActivitySpan[] = [], guests: ActivitySpan[] = []
  const wrappers = new Set<string>()
  for (const s of index.values()) {
    const guest = isGuestSpan(s)
    const label: Label | undefined = guest
      ? { category: 'Guest spans', guestScope: s.scope, operation: symbol.test(s.name) ? s.name : 'Guest span' }
      : hostLabel(s, index)
    // An instrumented implementation may be nested inside a generic WIT
    // import. Count only the implementation, even if it is a service.
    if (!guest && s.name !== 'wit-bindgen import' && (label || serviceKind(s))) {
      const seen = new Set([s.spanId])
      for (let id = s.parentId; id && !seen.has(id);) {
        seen.add(id)
        const parent = index.get(s.traceId + '/' + id)
        if (!parent || isHandlerSpan(parent) || isGuestSpan(parent)) break
        if (parent.name === 'wit-bindgen import') {
          wrappers.add(spanKey(parent))
          break
        }
        id = parent.parentId
      }
    }
    if (!label) continue
    const source = handlerOwner(s, index, app)
    if (!source || source.component === 'dash-kv-explorer' || !components.has(source.component)) continue
    const bucket = guest ? guests : hosts
    bucket.push({
      ...source, ...label, traceId: s.traceId, spanId: s.spanId,
      failed: spanFailed(s), time: s.startTime, duration: s.durationMs,
    })
  }
  const compare = (a: ActivitySpan, b: ActivitySpan) => startDeltaMs(a.time, b.time) || a.spanId.localeCompare(b.spanId)
  return { hosts: hosts.filter(s => !wrappers.has(s.traceId + '/' + s.spanId)).sort(compare), guests: guests.sort(compare) }
}

export interface ActivityRow {
  category: string | null
  calls: ActivitySpan[]
}

// Keep row slots stable when a single handler is highlighted. In a
// collapsed layer one actionable error summary replaces the categories.
export function activityRows(hosts: ActivitySpan[], guests: ActivitySpan[], showHosts: boolean, showGuests: boolean) {
  const groups = new Map<string, ActivityRow[]>()
  function append(call: ActivitySpan, expanded: boolean) {
    if (!expanded && !call.failed) return
    const category = expanded ? call.category : null
    const rows = groups.get(call.component) ?? []
    const row = rows.find(row => row.category === category && !!row.calls[0].guestScope === !!call.guestScope)
    if (row) row.calls.push(call)
    else rows.push({ category, calls: [call] })
    groups.set(call.component, rows)
  }
  for (const call of guests) append(call, showGuests)
  for (const call of hosts) append(call, showHosts)
  return groups
}
