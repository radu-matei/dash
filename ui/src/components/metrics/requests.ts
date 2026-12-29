import type { AppInfo, Span } from '../../api/client'
import { callOrigin } from '../overview/activity'
import { invocations, targetComponent } from '../overview/model'
import { spanKey } from '../overview/trafficServices'
import { buildRouteMap, isGuestSpan, isHandlerSpan, isHttpClientSpan, isHttpServerSpan, spanComponent } from '../traces/traceUtils'
import type { TraceGroup } from '../traces/types'

export interface HttpRequest {
  span: Span
  component: string
  label: string
  internal: boolean
  failed?: boolean
}

function method(span: Span) {
  const verb = span.attrs?.['http.request.method'] ?? span.attrs?.['http.method'] ?? ''
  return /^(GET|HEAD|PUT|POST|DELETE|PATCH|OPTIONS|CONNECT|TRACE)$/.test(verb) ? verb : 'HTTP'
}

// A test can contain several requests. A service chain may have only a
// client span and a callee, even on a separate trace. Prefer the request
// envelope and use a nested handler only when no envelope was recorded.
export function httpRequests(traces: TraceGroup[], app: AppInfo | null, component: string) {
  const routes = buildRouteMap(app)
  const ids = new Set(app?.components.map(c => c.id))
  const requests = new Map<string, HttpRequest>()
  for (const trace of traces) {
    const index = new Map(trace.spans.map(s => [spanKey(s), s]))
    for (const [key, span] of index) {
      if (isGuestSpan(span) || isHandlerSpan(span) || !Number.isFinite(Date.parse(span.startTime))) continue
      const a = span.attrs ?? {}
      if (isHttpClientSpan(span)) {
        const target = targetComponent(span)
        if (target && ids.has(target)) {
          requests.set(key, { span, component: target, label: method(span), internal: true })
        }
        continue
      }
      const route = a['http.route']
      // Older exports lack kind. Only accept an HTTP root or a recognized route.
      const legacy = !span.kind && (trace.responseMs !== undefined && !span.parentId ||
        routes.has(route) && !!(a['http.request.method'] || a['http.method']))
      if (!isHttpServerSpan(span) && !legacy) continue
      const id = spanComponent(span)
      const owner = routes.get(route) ?? (ids.has(id) ? id : '')
      if (id === 'dash-kv-explorer' || [route, a['url.path'], a['http.target']].some(v =>
        v?.startsWith('/internal/kv-explorer/'))) continue
      // Never group on raw paths, resource IDs, query strings or untrusted span names.
      const label = method(span) + ' ' + (routes.has(route) ? route : 'Unmapped route')
      requests.set(key, { span, component: owner, label, internal: false })
    }
    // Some exporters retain both ends of a local HTTP hop. The client
    // and its immediate server child represent the same request.
    for (const [key, span] of index) {
      if (!span.parentId || !isHttpServerSpan(span)) continue
      const parent = span.traceId + '/' + span.parentId
      const client = requests.get(parent)
      const server = requests.get(key)
      if (!client?.internal || !server) continue
      requests.delete(parent)
      server.internal = true
      server.component = client.component
      server.label = method(span)
    }
    if (!app) continue
    for (const call of invocations(trace.spans, app)) {
      const key = call.requestKey ?? call.key
      const request = requests.get(key)
      if (callOrigin(call) !== 'internal') {
        if (request && !request.component) request.component = call.component
        continue
      }
      const span = index.get(key)!
      if (!Number.isFinite(Date.parse(span.startTime))) continue
      const caller = call.parentKey && index.get(call.parentKey)
      const from = caller ? ' from ' + spanComponent(caller) : ''
      requests.set(key, {
        span, component: call.component, internal: true, failed: call.failed,
        label: (key === call.key ? 'Call' : method(span)) + from,
      })
    }
  }
  return [...requests.values()].filter(r => r.component !== 'dash-kv-explorer' && (!component || r.component === component))
}
