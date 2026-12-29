import { useMemo, useState } from 'react'
import { ArrowDown, ArrowRight, ArrowUp, Cable, ChevronRight, Database, Globe, KeyRound, Sparkles, X } from 'lucide-react'
import { Link } from 'react-router-dom'
import type { Span } from '../../api/client'
import { componentHex } from '../../componentColors'
import { useAppStore } from '../../store/appContext'
import { fmtDuration } from '../traces/traceUtils'
import Chart from './Chart'
import { operations, operationRows, type Category, type OperationGroups, type ServiceSummary } from './operations'

const serviceIcons = {
  http: Globe, kv: KeyRound, sqlite: Database, postgres: Database, mysql: Database,
  redis: Database, llm: Sparkles, mqtt: Cable,
}

const categories = Object.keys(operations) as Category[]
type Sort = 'count' | 'peak' | 'p50' | 'p95' | 'slowest'

function spanLink(span: Span) {
  return '/traces?' + new URLSearchParams({ trace: span.traceId, span: span.spanId })
}

export default function OperationMetrics({ groups, services }: {
  groups: OperationGroups
  services: ServiceSummary[]
}) {
  const { colors } = useAppStore()
  const [picked, setPicked] = useState<Category>()
  const [sort, setSort] = useState<Sort>('count')
  const [ascending, setAscending] = useState(false)
  const [filter, setFilter] = useState<ServiceSummary['kind']>()
  const available = categories.filter(k => groups[k].length)
  const current = picked && available.includes(picked) ? picked : available[0]
  const selected = current === 'services' ? services.find(s => s.kind === filter) : undefined
  const samples = selected?.calls ?? groups[current]
  const rows = useMemo(() => {
    const value = (row: ReturnType<typeof operationRows>[number]) =>
      sort === 'slowest' ? row.slowest.durationMs : row[sort]
    return samples ? operationRows(samples).sort((a, b) => {
      const first = value(a), second = value(b)
      if (first === null || second === null) return Number(first === null) - Number(second === null)
      return (ascending ? first - second : second - first) || a.id.localeCompare(b.id)
    }) : []
  }, [samples, sort, ascending])
  if (!current) return null

  const max = rows.reduce((v, row) => Math.max(v, row.p95), 0)
  function header(key: Sort, label: string, title?: string) {
    const active = sort === key
    return <th scope="col" aria-sort={active ? ascending ? 'ascending' : 'descending' : undefined}>
      <button type="button" onClick={() => { setSort(key); setAscending(active && !ascending) }} title={title}>
        {active && (ascending ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}{label}
      </button>
    </th>
  }

  return <Chart title="Requests & operations" subtitle="From retained traces"
    actions={<div className="operation-tabs" role="group" aria-label="Operation type">
      <div className="tab-group">
        {available.map(key => <button key={key} type="button" className={'tab' + (key === current ? ' tab-active' : '')}
          title={operations[key].detail} aria-pressed={key === current} onClick={() => { setPicked(key); setFilter(undefined) }}>
          {operations[key].label}<span>{groups[key].length}</span>
        </button>)}
      </div>
    </div>}
    details={<>
      <p>{operations[current].detail}</p>
      {services.length > 0 && current !== 'services' && <p>{operations.services.detail}</p>}
      <p>Peak is the most overlapping calls in a row, excluding estimated timestamps. p50 and p95 show median and 95th percentile duration.</p>
      <p>Choose an outcome to inspect its slowest example. OK means no error or HTTP code was recorded.</p>
    </>}>
    {services.length > 0 && <div className="service-totals" role="group" aria-label="Service calls">
      {services.map(({ kind, label, calls, detail, errors, color }) => {
        const Icon = serviceIcons[kind]
        const active = selected?.kind === kind
        return <button type="button" key={kind} aria-pressed={active}
          title={active ? 'Show all services' : 'View ' + label + ' by component and operation'}
          onClick={() => { setPicked('services'); setFilter(active ? undefined : kind) }}>
          <Icon size={17} color={color} />
          <span>
            <span className="service-count">{label} <strong>{calls.length}</strong>
              {errors > 0 && <span>{errors} {errors === 1 ? 'error' : 'errors'}</span>}
            </span>
            {detail}
          </span>
          {active ? <X size={15} /> : <ChevronRight size={15} />}
        </button>
      })}
    </div>}
    <div className="operation-table" key={current + '/' + (selected?.kind ?? '')}>
      <table aria-label={selected?.label ?? operations[current].label}>
        <thead><tr>
          <th scope="col">{current === 'http' ? 'Route or caller' : current === 'handlers' ? 'Caller' : 'Operation'}</th>
          <th scope="col">Component</th>
          {header('count', 'Count')}
          {header('peak', 'Peak', 'Maximum simultaneous calls in this row')}
          <th scope="col">Outcomes</th>
          {header('p50', 'p50')}
          {header('p95', 'p95')}
          {header('slowest', 'Slowest', 'Open the slowest span in Traces')}
        </tr></thead>
        <tbody>
          {rows.map(row => <tr key={row.id}>
            <th scope="row" title={row.label}>{row.label}</th>
            <td><span className="metric-name" title={row.component}>{row.component ? <>
              <i style={{ background: colors.get(row.component) ?? componentHex(row.component) }} />
              <span className="truncate">{row.component}</span>
            </> : '—'}</span></td>
            <td>{row.count}</td>
            <td>{row.peak ?? '—'}</td>
            <td><div className="operation-outcomes">
              {row.outcomes.map(([name, { count, span }]) =>
                <Link key={name} to={spanLink(span)} data-outcome={name}
                  title={'View slowest ' + name + ' span · ' + fmtDuration(span.durationMs)}
                  aria-label={row.label + ' · ' + count + ' ' + name + ' · View slowest span'}>
                  {name} <b>{count}</b>
                </Link>)}
            </div></td>
            <td>{fmtDuration(row.p50)}</td>
            <td><div className="operation-latency">
              <span className="metric-track"><i style={{ width: (max ? row.p95 / max * 100 : 0) + '%' }} /></span>
              {fmtDuration(row.p95)}
            </div></td>
            <td><Link to={spanLink(row.slowest)} aria-label={'View slowest ' + row.label + ' span for ' + (row.component || 'this app')}>
              {fmtDuration(row.slowest.durationMs)} <ArrowRight size={13} />
            </Link></td>
          </tr>)}
        </tbody>
      </table>
    </div>
  </Chart>
}
