import type { AppInfo, Span } from '../../api/client'
import { buildRouteMap, fmtDuration, groupTraces, spanComponent, spanFailed } from '../traces/traceUtils'
import { agentGuide } from './agentGuide'
import { internalCallTargets, outboundHost, type Invocation } from './model'

// Only construct the handoff from known fields. In particular, do not spread
// manifest objects, host patterns, paths or raw spans here.
const safeName = (s: string) => /^[a-z0-9][a-z0-9_-]*$/i.test(s) ? s : '(unnamed)'
const traceID = (id?: string) => /^[a-f0-9]{32}$/i.test(id ?? '') ? id : undefined
const spanID = (id?: string) => /^[a-f0-9]{16}$/i.test(id ?? '') ? id : undefined
const status = (s?: string) => s && /^[1-5]\d{2}$/.test(s) ? Number(s) : undefined
const HANDLERS = 24

export function agentSnapshot(app: AppInfo, calls: Invocation[],
  selected?: Invocation, trace = '', spans: Span[] = [], filtered = false,
  options: { origin?: string; focus?: string; path?: Invocation[] } = {}) {
  const components = app.components.map(c => {
    const targets = new Set(c.allowedOutboundHosts?.flatMap(h => {
      const { value } = outboundHost(h, app.overviewVariables)
      return value ? internalCallTargets(value, app.components, c.id) ?? [] : []
    }))
    return {
      id: safeName(c.id),
      allowedComponents: [...targets].map(safeName),
      dependencies: c.dependencies?.length ?? 0,
      targetEnvironments: (c.targets ?? app.targets)?.length ?? 0,
      kvStores: c.keyValueStores?.length ?? 0,
      sqliteDatabases: c.sqliteDatabases?.length ?? 0,
    }
  })
  const ids = new Set(app.components.map(c => c.id))
  const id = traceID(trace || selected?.traceId)
  const detail = id ? groupTraces(spans.filter(s => s.traceId === id), buildRouteMap(app))[0] : undefined
  const errors = detail ? detail.spans.filter(spanFailed) : []
  const related = id ? calls.filter(c => c.traceId === id) : []
  const focus = options.focus && ids.has(options.focus) ? safeName(options.focus) : undefined
  const destination = focus ?? (selected && ids.has(selected.component) ? safeName(selected.component) : undefined)
  const guide = agentGuide({
    origin: options.origin, component: destination, traceId: id, spanId: spanID(selected?.spanId),
  })
  const path = id && selected ? (options.path ?? []).filter(c => c.traceId === id && ids.has(c.component)) : []
  const index = related.findIndex(c => c.key === selected?.key)
  const offset = Math.max(0, Math.min(related.length - HANDLERS, index - HANDLERS / 2))
  const handlers = related.slice(offset, offset + HANDLERS).map((call, i) => {
    const caller = call.source?.startsWith('component:') ? call.source.slice('component:'.length) : ''
    return {
      order: i + offset + 1, caller: ids.has(caller) ? safeName(caller) : call.source === 'trigger:http' ? 'HTTP' : undefined,
      component: safeName(call.component), spanId: spanID(call.spanId), durationMs: call.duration,
      status: status(call.status), failed: call.failed,
    }
  })
  return {
    application: safeName(app.name), status: app.status,
    scope: trace ? 'trace' : 'application', focus, filtered, handlers: calls.length,
    failedHandlers: calls.filter(c => c.failed).length,
    trace: id ? {
      traceId: id, selectedSpanId: spanID(selected?.spanId), responseMs: detail?.responseMs,
      httpStatus: status(detail?.httpStatus), elapsedMs: detail?.durationMs, missingRoot: detail?.incomplete,
      failedSpanCount: detail ? errors.length : undefined,
      firstErrors: errors.slice(0, 3).map(s => {
        const name = spanComponent(s)
        return { spanId: spanID(s.spanId), component: ids.has(name) ? safeName(name) : undefined, durationMs: s.durationMs }
      }),
      path: path.length ? {
        entry: path[0].source === 'trigger:http' ? 'HTTP' : undefined,
        omitted: Math.max(0, path.length - HANDLERS),
        steps: path.slice(-HANDLERS).map(c => ({
          component: safeName(c.component), spanId: spanID(c.spanId), durationMs: c.duration, failed: c.failed,
        })),
      } : undefined,
      matchingHandlers: related.length, handlers,
    } : undefined,
    components, guide,
  }
}

export type AgentSnapshot = ReturnType<typeof agentSnapshot>

export function formatBrief(data: AgentSnapshot) {
  const { trace, components, guide } = data
  const lines = [`Spin application ${data.application} (${data.status})`,
    guide.purpose, guide.dashboard ? 'Dashboard ' + guide.dashboard : 'Use the local dashboard origin for the paths below.',
    guide.handling, '', ...(data.focus ? ['Focused component ' + data.focus] : []),
    `${data.filtered ? 'Matching' : 'Retained'} handlers: ${data.handlers} (${data.failedHandlers} failed)${data.scope === 'trace' ? ' in this trace' : ''}`]
  if (trace) {
    lines.push('', 'Trace ID ' + trace.traceId)
    if (trace.selectedSpanId) lines.push('Selected span ' + trace.selectedSpanId)
    if (trace.path) {
      const start = trace.path.omitted ? `… (${trace.path.omitted} earlier calls)` : trace.path.entry ?? 'First known handler'
      lines.push('Observed path  ' + [start, ...trace.path.steps.map(c => c.component)].join(' → '))
    }
    if (trace.elapsedMs != null) {
      const response = trace.responseMs != null ? `Response ${fmtDuration(trace.responseMs)} · ` : ''
      lines.push(`${trace.httpStatus ? 'HTTP ' + trace.httpStatus + ' · ' : ''}${response}Elapsed ${fmtDuration(trace.elapsedMs)}${trace.missingRoot ? ' · missing root' : ''}`)
      lines.push(`Failed spans ${trace.failedSpanCount}`)
      for (const e of trace.firstErrors) lines.push(`- ${e.component ?? 'Span'} · ${fmtDuration(e.durationMs)} ${e.spanId ?? ''}`)
    }
    if (trace.handlers.length) {
      lines.push('', `Handler start order (${trace.handlers.length} of ${trace.matchingHandlers})`)
      for (const h of trace.handlers) {
        const mark = h.spanId && h.spanId === trace.selectedSpanId ? ' ← selected' : ''
        lines.push(`${h.order}. ${h.caller ? h.caller + ' → ' : ''}${h.component} · ${fmtDuration(h.durationMs)}${h.status ? ' · HTTP ' + h.status : ''}${h.failed ? ' · failed' : ''}${mark}`)
      }
    }
  }
  lines.push('', 'Components')
  for (const c of components) {
    const fields = [c.id]
    if (c.allowedComponents.length) fields.push('allowed calls to ' + c.allowedComponents.join(', '))
    if (c.dependencies) fields.push(`${c.dependencies} Wasm ${c.dependencies === 1 ? 'dependency' : 'dependencies'}`)
    if (c.targetEnvironments) fields.push(`${c.targetEnvironments} deployment target${c.targetEnvironments === 1 ? '' : 's'}`)
    if (c.kvStores) fields.push(`${c.kvStores} KV binding${c.kvStores === 1 ? '' : 's'}`)
    if (c.sqliteDatabases) fields.push(`${c.sqliteDatabases} SQLite binding${c.sqliteDatabases === 1 ? '' : 's'}`)
    lines.push('- ' + fields.join(' · '))
  }
  lines.push('', 'How to investigate in Spin Dashboard')
  guide.steps.forEach((step, i) => lines.push(`${i + 1}. ${step}`))
  lines.push('', 'Open in the dashboard')
  for (const [label, path] of Object.entries(guide.links)) {
    if (path) lines.push('- ' + label[0].toUpperCase() + label.slice(1) + '  ' + path)
  }
  lines.push('', guide.shell, ...guide.commands)
  return lines.join('\n')
}
