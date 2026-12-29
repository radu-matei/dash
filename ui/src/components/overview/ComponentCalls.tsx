import { Link } from 'react-router-dom'
import { ArrowUpRight } from 'lucide-react'
import { fmtDuration, fmtTime } from '../traces/traceUtils'
import type { Invocation } from './model'

// Surface evidence from the same calls as the map, including a paused view.
export default function ComponentCalls({ calls, scope, since }: { calls: Invocation[]; scope: string; since?: number }) {
  if (calls.length === 0) return null
  const failures = calls.filter(c => c.failed)
  const detached = calls.filter(c => c.chained && !c.source).length
  const longest = calls.reduce((a, b) => a.duration >= b.duration ? a : b)
  const rows = new Map<Invocation, string>()
  if (failures.length) rows.set(failures[failures.length - 1], 'Last failure')
  if (calls.length > 1 && !rows.has(longest)) rows.set(longest, 'Longest')
  const last = calls[calls.length - 1]
  if (!rows.has(last)) rows.set(last, 'Latest')
  return (
    <section className="bg-white rounded-xl border border-slate-200 text-xs overflow-hidden">
      <div className="flex items-center px-3 py-2.5 gap-2">
        <h3 className="font-semibold text-sm">{since ? 'Calls since ' + fmtTime(since).slice(0, 8) : scope}</h3>
        <span className="text-slate-500 tabular-nums">{calls.length}</span>
        {failures.length > 0 && <span className="badge-red ml-auto">{failures.length} failed</span>}
      </div>
      {detached > 0 && <p className="px-3 pb-2.5 text-slate-600">
        Spin recorded {detached} internal {detached === 1 ? 'call' : 'calls'} without a caller span.
        The traffic map leaves these connections out.
      </p>}
      {[...rows].map(([call, label]) => (
        <Link key={call.key} to={'/traces?' + new URLSearchParams({ trace: call.traceId, span: call.spanId })}
          className="flex gap-2 items-center px-3 py-2.5 border-t border-slate-100 hover:bg-teal-50 focus-visible:outline-offset-[-2px]"
          title={call.operation + ' · ' + fmtTime(call.start) + ' · Open in Traces'}>
          <span className={call.failed ? 'text-red-700 shrink-0' : 'text-slate-600 min-w-14 shrink-0'}>{label}</span>
          <code className="truncate">{call.operation}</code>
          <span className="ml-auto font-mono tabular-nums whitespace-nowrap">{fmtDuration(call.duration)}</span>
          <ArrowUpRight size={14} className="text-teal-700 shrink-0" />
        </Link>
      ))}
    </section>
  )
}
