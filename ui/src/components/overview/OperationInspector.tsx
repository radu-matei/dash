import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Activity, ArrowRight, ArrowUpRight, Cable, CircleAlert, Cpu, Database, Globe, KeyRound, Sparkles } from 'lucide-react'
import { fmtDuration, fmtTime } from '../traces/traceUtils'
import Inspector from './Inspector'
import InspectorHeader from './InspectorHeader'
import type { ServiceOperation } from './trafficServices'
import type { ActivitySpan } from './componentSpans'

export type Inspection = { operations: ServiceOperation[] } | { operations: ActivitySpan[], scoped: boolean }

interface Props {
  inspection: Inspection
  spanLink?: (id: string) => string
  close: () => void
}

function storageLink(service: ServiceOperation['service']) {
  if (!service.binding) return
  if (service.kind === 'kv') {
    return { label: 'Browse keys', to: '/kv?' + new URLSearchParams({ store: service.binding }) }
  }
  if (service.kind === 'sqlite') {
    return { label: 'Browse tables', to: '/sqlite?' + new URLSearchParams({ label: service.binding }) }
  }
}

const pageSize = 50

export default function OperationInspector({ inspection, spanLink, close }: Props) {
  const [failedOnly, setFailedOnly] = useState(false)
  const [limit, setLimit] = useState(pageSize)
  const { operations } = inspection
  const first = operations[0]
  const local = 'scoped' in inspection
  const guest = 'guestScope' in first && !!first.guestScope
  const category = 'category' in first && operations.every(op => 'category' in op && op.category === first.category)
    ? first.category : undefined
  const service = 'service' in first && operations.every(op => 'service' in op && op.service.id === first.service.id)
    ? first.service : undefined
  const storage = service && storageLink(service)
  const title = local ? category ?? 'Failed host calls' : service?.name ?? 'Service operations'
  const Icon = guest ? Activity : local ? Cpu : !service ? Cable : service.kind === 'http' ? Globe : service.kind === 'kv' ? KeyRound
    : service.kind === 'llm' ? Sparkles : service.kind === 'mqtt' ? Cable : Database
  const failed = operations.filter(op => op.failed)
  const rows = failedOnly ? failed : operations
  return <Inspector title={guest ? title : local ? 'Host calls · ' + title : service ? 'Service operations · ' + title : title} onClose={close}>
    <div className="inspector-body">
      <InspectorHeader title={title} icon={<Icon size={20} />} tone={guest ? 'violet' : Icon === Database ? 'blue' : 'teal'} close={close}>
        {service && title !== service.label && <span>{service.label}</span>}
        {!service && <span className="break-all">{first.component}</span>}
        {local && <span>{inspection.scoped ? 'Selected path' : 'Entire trace'}</span>}
        <span>{operations.length} {guest ? 'span' : 'operation'}{operations.length !== 1 && 's'}</span>
      </InspectorHeader>
      <div className="flex-1 overflow-y-auto p-5 max-sm:p-3 space-y-4">
        {local && <p className="text-xs text-slate-600">
          <strong>{fmtDuration(operations.reduce((sum, op) => sum + op.duration, 0))}</strong> summed across recorded spans.
          {' '}Times can overlap. Select a span to open it in the waterfall.
        </p>}
        {storage && <Link to={storage.to} className="btn-secondary text-xs">{storage.label}<ArrowRight size={14} /></Link>}
        <section className="inspector-section">
          <div className="flex flex-wrap items-baseline justify-between gap-x-2">
            <h3><Activity size={15} />Trace spans <span>Newest first</span></h3>
            {failed.length === operations.length ? <span className="badge-red mb-2">{failed.length} failed</span>
              : failed.length > 0 && <button className="badge-red mb-2 aria-pressed:ring-1 ring-red-600"
                aria-pressed={failedOnly} title={failedOnly ? 'Show all operations' : 'Only show failed operations'}
                onClick={() => { setFailedOnly(!failedOnly); setLimit(pageSize) }}>
                <CircleAlert size={12} />{failed.length} failed
              </button>}
          </div>
          <div className="inspector-rows">
            {rows.slice(-limit).reverse().map(op => {
              const context = 'category' in op ? op.guestScope ?? op.category : service ? op.component : op.service.label === op.service.name
                ? op.service.name : op.service.label + ' · ' + op.service.name
              const status = 'status' in op && op.status
              const action = spanLink ? 'Open span in waterfall' : 'Open span in Traces'
              return <Link key={op.traceId + '/' + op.spanId} title={action}
                to={spanLink?.(op.spanId) ?? '/traces?' + new URLSearchParams({ trace: op.traceId, span: op.spanId })}
                className="flex items-center gap-2 px-3 py-2.5 text-xs hover:bg-teal-50 focus-visible:outline-offset-[-2px]">
                <span className="flex-1 min-w-0">
                  <span className="flex flex-wrap gap-2 items-center">
                    <strong className="font-semibold text-[13px] break-all">{op.operation}</strong>
                    {op.failed ? <span className="badge-red"><CircleAlert size={11} />{status || 'Failed'}</span>
                      : status && <span className={Number(status) >= 400 ? 'badge-amber' : 'badge-green'}>{status}</span>}
                  </span>
                  <span className="block text-slate-600 mt-0.5 break-all">{context}</span>
                </span>
                <span className="shrink-0 text-right font-mono tabular-nums">
                  {fmtDuration(op.duration)}
                  <time className="block text-slate-500 mt-0.5" dateTime={op.time}>{fmtTime(Date.parse(op.time))}</time>
                </span>
                <ArrowUpRight size={14} className="text-teal-700 shrink-0" />
                <span className="sr-only">{action}</span>
              </Link>
            })}
            {limit < rows.length && <button className="w-full text-teal-700 text-xs font-medium py-3 hover:bg-teal-50"
              onClick={() => setLimit(limit + pageSize)}>Show {Math.min(rows.length - limit, pageSize)} more</button>}
          </div>
        </section>
        {!local && <p className="text-xs text-slate-500">This snapshot includes only the service spans Spin reported. Some operations may be missing.</p>}
      </div>
    </div>
  </Inspector>
}
