import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Activity, ArrowRight, ArrowUpRight, Cable, CircleAlert, Database, Globe, KeyRound, Sparkles } from 'lucide-react'
import { fmtDuration, fmtTime } from '../traces/traceUtils'
import Inspector from './Inspector'
import InspectorHeader from './InspectorHeader'
import type { ServiceOperation } from './trafficServices'

interface Props {
  operations: ServiceOperation[]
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

export default function ServiceInspector({ operations, close }: Props) {
  const [failedOnly, setFailedOnly] = useState(false)
  const [limit, setLimit] = useState(pageSize)
  const first = operations[0]
  const service = operations.every(op => op.service.id === first.service.id) ? first.service : undefined
  const storage = service && storageLink(service)
  const title = service?.name ?? 'Service operations'
  const Icon = !service ? Cable : service.kind === 'http' ? Globe : service.kind === 'kv' ? KeyRound
    : service.kind === 'llm' ? Sparkles : service.kind === 'mqtt' ? Cable : Database
  const failed = operations.filter(op => op.failed)
  const rows = failedOnly ? failed : operations
  return <Inspector title={service ? 'Service operations · ' + title : title} onClose={close}>
    <div className="inspector-body">
      <InspectorHeader title={title} icon={<Icon size={20} />} tone={Icon === Database ? 'blue' : 'teal'} close={close}>
        {service && title !== service.label && <span>{service.label}</span>}
        {!service && <span className="break-all">{first.component}</span>}
        <span>{operations.length} {operations.length === 1 ? 'operation' : 'operations'}</span>
      </InspectorHeader>
      <div className="flex-1 overflow-y-auto p-5 max-sm:p-3 space-y-4">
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
              const context = service ? op.component : op.service.label === op.service.name
                ? op.service.name : op.service.label + ' · ' + op.service.name
              return <Link key={op.traceId + '/' + op.spanId} title="Open span in Traces"
                to={'/traces?' + new URLSearchParams({ trace: op.traceId, span: op.spanId })}
                className="flex items-center gap-2 px-3 py-2.5 text-xs hover:bg-teal-50 focus-visible:outline-offset-[-2px]">
                <span className="flex-1 min-w-0">
                  <span className="flex flex-wrap gap-2 items-center">
                    <strong className="font-semibold text-[13px]">{op.operation}</strong>
                    {op.failed ? <span className="badge-red"><CircleAlert size={11} />{op.status || 'Failed'}</span>
                      : op.status && <span className={Number(op.status) >= 400 ? 'badge-amber' : 'badge-green'}>{op.status}</span>}
                  </span>
                  <span className="block text-slate-600 mt-0.5">{context}</span>
                </span>
                <span className="shrink-0 text-right font-mono tabular-nums">
                  {fmtDuration(op.duration)}
                  <time className="block text-slate-500 mt-0.5" dateTime={op.time}>{fmtTime(Date.parse(op.time))}</time>
                </span>
                <ArrowUpRight size={14} className="text-teal-700 shrink-0" />
                <span className="sr-only">Open span in Traces</span>
              </Link>
            })}
            {limit < rows.length && <button className="w-full text-teal-700 text-xs font-medium py-3 hover:bg-teal-50"
              onClick={() => setLimit(limit + pageSize)}>Show {Math.min(rows.length - limit, pageSize)} more</button>}
          </div>
        </section>
        <p className="text-xs text-slate-500">This snapshot includes only the service spans Spin reported. Some operations may be missing.</p>
      </div>
    </div>
  </Inspector>
}
