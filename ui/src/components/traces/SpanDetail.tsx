import { Fragment } from 'react'
import { ScanSearch, X } from 'lucide-react'
import type { SpanNode } from './types'
import { fmtTime, fmtDuration, fmtNs, stripAnsi, KEY_ATTRS, SKIP_ATTRS, isGuestSpan, spanFailed } from './traceUtils'
import CopyButton from '../CopyButton'

export default function SpanDetail({ node, colorMap, effectiveColor, effectiveComponent, onFocus, onClose }: {
  node: SpanNode
  colorMap: Map<string, string>
  effectiveColor?: string
  effectiveComponent?: string
  onFocus?: () => void
  onClose: () => void
}) {
  const { span } = node
  const isError = spanFailed(span)
  const color = effectiveColor ?? colorMap.get(span.component ?? '') ?? '#6b7280'
  const displayComponent = effectiveComponent ?? (isGuestSpan(span) ? undefined : span.component)
  const attrs = span.attrs ?? {}
  const keys = [
    ...KEY_ATTRS.filter(k => k in attrs),
    ...Object.keys(attrs).filter(k => !KEY_ATTRS.includes(k) && !SKIP_ATTRS.has(k)),
  ]
  const httpStatus = attrs['http.response.status_code'] ?? attrs['http.status_code']
  const isStatusError = httpStatus && Number(httpStatus) >= 400
  const busyNs = attrs['busy_ns'] ? Number(attrs['busy_ns']) : null
  const idleNs = attrs['idle_ns'] ? Number(attrs['idle_ns']) : null
  const events = span.events ?? []

  return (
    <section className="trace-span-detail" aria-label="Span details">
      <header className="flex items-center gap-2">
        <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: isError ? '#dc2626' : color }} />
        <h3 className="font-semibold font-mono flex-1 min-w-0 [overflow-wrap:anywhere]">{span.name}</h3>
        {isError && <span className="badge-red badge-sm shrink-0">ERROR</span>}
        {httpStatus && (
          <span className={`badge-sm shrink-0 font-mono ${isStatusError ? 'badge-red' : 'badge-gray'}`}>
            HTTP {httpStatus}
          </span>
        )}
        {onFocus && (
          <button onClick={onFocus} className="btn-secondary px-2 text-xs shrink-0" title="Fit this span and its descendants to the timeline" aria-label="Focus this call">
            <ScanSearch size={14} /> <span className="max-sm:sr-only">Focus this call</span>
          </button>
        )}
        <button onClick={onClose} title="Close span" aria-label="Close span" className="btn-ghost btn-icon shrink-0"><X size={16} /></button>
      </header>

      <div className="trace-span-summary">
        {span.scope && <span title="OpenTelemetry instrumentation scope">Scope <code>{span.scope}</code></span>}
        {span.kind && <span>Kind <code>{span.kind}</code></span>}
        <span>Start <code>{fmtTime(new Date(span.startTime).getTime())}</code></span>
        <span>Duration <code>{fmtDuration(span.durationMs)}</code></span>
        {busyNs !== null && idleNs !== null && <>
          <span>CPU busy <code>{fmtNs(busyNs)}</code></span>
          <span>Waiting <code>{fmtNs(idleNs)}</code></span>
        </>}
        {displayComponent && <span>Component <code>{displayComponent}</code></span>}
        <span>Span <code>{span.spanId}</code> <CopyButton text={span.spanId} label="Copy span ID" /></span>
        {span.parentId && <span>Parent <code>{span.parentId}</code> <CopyButton text={span.parentId} label="Copy parent ID" /></span>}
      </div>

      {isGuestSpan(span) && effectiveComponent && (
        <p className="text-[var(--muted)]">Guest is inferred from a non-Spin instrumentation scope inside this component’s handler.</p>
      )}

      {Object.keys(attrs).length > 0 && <>
        <div className="flex gap-3 items-center justify-between flex-wrap">
          <h4 className="font-semibold">{keys.length ? 'Attributes' : 'Runtime attributes'}</h4>
          <CopyButton text={JSON.stringify(attrs, null, 2)} label="Copy attributes as JSON" showLabel />
        </div>
        <dl className="trace-attributes">
          {(keys.length ? keys : Object.keys(attrs)).map(k => (
            <Fragment key={k}>
              <dt>{k}</dt>
              <dd className={(k === 'http.status_code' || k === 'http.response.status_code') && Number(attrs[k]) >= 400
                ? 'text-red-700 font-semibold' : ''}>
                {attrs[k] === '' ? <span className="text-[var(--muted)] italic">Empty string</span> : attrs[k]}
              </dd>
            </Fragment>
          ))}
        </dl>
      </>}

      {!Object.keys(attrs).length && !events.length && (
        <p className="text-[var(--muted)]">No attributes recorded for this span.</p>
      )}

      {events.length > 0 && <>
        <h4 className="font-semibold">Events ({events.length})</h4>
        <ol className="bg-white rounded-lg border border-[var(--line)] divide-y divide-slate-100">
          {events.map((ev, i) => {
            const appLog = ev.attrs?.['app_log']
            const msg = appLog ? stripAnsi(appLog).trim() : (ev.attrs?.['event'] ?? ev.name)
            const level = ev.attrs?.['level']
            const levelColor = level === 'ERROR' ? 'text-red-700' : level === 'WARN' ? 'text-amber-700' : 'text-[var(--muted)]'
            return (
              <li key={i} className="flex flex-wrap gap-2 font-mono py-2 px-3">
                <span className="text-[var(--muted)] tabular-nums">{fmtTime(ev.timeMs)}</span>
                {level && <span className={`shrink-0 font-semibold ${levelColor}`}>{level}</span>}
                <span className="flex-auto basis-36 whitespace-pre-wrap [overflow-wrap:anywhere]">{msg}</span>
              </li>
            )
          })}
        </ol>
      </>}
    </section>
  )
}
