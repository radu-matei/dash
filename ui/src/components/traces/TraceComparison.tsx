import { useMemo } from 'react'
import { AlertCircle, Cpu } from 'lucide-react'
import type { TraceGroup } from './types'
import { buildTree, fmtDuration, fmtTime, isGuestSpan, isHandlerSpan, spanComponent, spanFailed } from './traceUtils'
import { deltaText, matchSpanTrees } from './comparison'

function deltaColor(delta: number): string {
  if (delta < 0) return 'text-emerald-700'
  if (delta > 0) return 'text-red-700'
  return 'text-slate-500'
}

export default function TraceComparison({
  traceA, traceB, colorMap,
}: {
  traceA: TraceGroup
  traceB: TraceGroup
  colorMap: Map<string, string>
}) {
  const rows = useMemo(() => matchSpanTrees(buildTree(traceA.spans), buildTree(traceB.spans)), [traceA, traceB])
  const totalDelta = traceB.durationMs - traceA.durationMs

  return (
    <div className="flex-1 flex flex-col min-h-0 text-xs">
      <div className="trace-comparison">
        {[traceA, traceB].map((trace, i) => {
          const label = trace.httpMethod && trace.httpPath ? trace.httpMethod + ' ' + trace.httpPath : trace.rootName
          const source = [...trace.components].join(', ')
          return (
            <div className="trace-comparison-item" key={trace.traceId} title={trace.traceId}>
              <span className="trace-letter" aria-label={i ? 'Trace B' : 'Trace A'}>{i ? 'B' : 'A'}</span>
              <strong className="truncate font-mono" title={label}>{label}</strong>
              <strong className="font-mono ml-auto">{fmtDuration(trace.durationMs)}</strong>
              <span className="text-[var(--muted)] truncate tabular-nums col-start-2 col-end-4" title={source}>
                {source && <span className="font-medium text-teal-800">{source} · </span>}
                {trace.timeEstimated && '≈'}{fmtTime(trace.startMs)} · {trace.spanCount} {trace.spanCount === 1 ? 'span' : 'spans'}
              </span>
            </div>
          )
        })}
        <span title="Elapsed time of B minus A" className="text-[var(--muted)]">
          Delta <strong className={`font-mono ${deltaColor(totalDelta)}`}>{deltaText(totalDelta)}</strong>
        </span>
      </div>
      <div className="overflow-auto">
        <table className="w-full min-w-[35rem] table-fixed text-right">
          <thead className="trace-table-head">
            <tr className="border-b border-slate-200">
              <th scope="col" className="text-left px-4 py-2">Span</th>
              {['Trace A', 'Trace B', 'Delta'].map(label => <th scope="col" key={label} className="w-24 px-3">{label}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ a, b }) => {
              const { span, depth, request } = (a ?? b)!
              const component = spanComponent(span)
              const color = colorMap.get(component) ?? '#64748b'
              const isExec = isHandlerSpan(span)
              const operation = [request?.method, request?.path].filter(Boolean).join(' ')
              const label = isExec ? [component, operation].filter(Boolean).join(' · ') : span.name
              const isError = (a && spanFailed(a.span)) || (b && spanFailed(b.span))
              const delta = (b?.span.durationMs ?? 0) - (a?.span.durationMs ?? 0)
              return (
                <tr
                  key={a ? 'a-' + a.span.spanId : 'b-' + span.spanId}
                  className={`border-b border-slate-100 font-mono hover:bg-teal-50/50 ${isError ? 'bg-red-50/50' : !a || !b ? 'bg-slate-50/50' : ''}`}
                >
                  <td className="py-2.5 pr-2" style={{ paddingLeft: 16 + Math.min(depth, 7) * 14 }}>
                    <div className="flex items-center gap-1.5">
                      {isError ? <AlertCircle aria-label="Error" className="w-3 h-3 text-red-600 shrink-0" />
                       : isExec ? <Cpu className="w-3.5 h-3.5 shrink-0" style={{ color }} />
                       : <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: color }} />}
                      {isGuestSpan(span) && <span className="badge-purple badge-sm truncate" title="Instrumentation scope">{span.scope}</span>}
                      <span className="truncate" title={label}>{label}</span>
                      {(!a || !b) && <span className="badge-gray shrink-0">Only in {a ? 'A' : 'B'}</span>}
                    </div>
                  </td>
                  <td className="px-3 text-[var(--muted)]">{a ? fmtDuration(a.span.durationMs) : '—'}</td>
                  <td className="px-3 text-[var(--muted)]">{b ? fmtDuration(b.span.durationMs) : '—'}</td>
                  <td className={`px-3 font-semibold ${deltaColor(delta)}`}>{deltaText(delta)}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}
