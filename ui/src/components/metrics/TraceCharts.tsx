import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Activity, AlertCircle, ArrowRight, Clock, Zap } from 'lucide-react'
import { LineChart, Line, BarChart, Bar, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { useAppStore } from '../../store/appContext'
import { componentHex } from '../../componentColors'
import { fmtDuration } from '../traces/traceUtils'
import Chart from './Chart'
import { AXIS, GRID, TOOLTIP, fmtTime } from './format'
import type { traceTiming } from './timing'

type Props = { data: NonNullable<ReturnType<typeof traceTiming>>; component: string }

function StatCard({ label, value, sub, Icon, to }: {
  label: string; value: string; sub: string; Icon: typeof Activity; to?: string
}) {
  const stat = <>
    <span><Icon size={15} />{label}{to && <ArrowRight size={14} className="ml-auto" />}</span>
    <strong>{value}</strong>
    <span>{sub}</span>
  </>
  return to ? <Link className="metrics-stat" to={to}>{stat}</Link> : <div className="metrics-stat">{stat}</div>
}

export function TraceStats({ data, component }: Props) {
  const params = new URLSearchParams(component ? { component } : {})
  const traces = '/traces' + (component ? '?' + params : '')
  params.set('errors', '1')
  return <div className="workspace-card metrics-stats">
    <StatCard label="Traces" to={traces} value={String(data.total)} Icon={Activity}
      sub={component ? 'Including ' + component : 'All retained traces'} />
    <StatCard label="Error rate" value={`${((data.errors / data.total) * 100).toFixed(1)}%`}
      sub={`${data.errors} failed trace${data.errors === 1 ? '' : 's'}`} Icon={AlertCircle}
      to={data.errors ? '/traces?' + params : undefined} />
    <StatCard label="HTTP p95" value={data.responseP95 === undefined ? '—' : fmtDuration(data.responseP95)}
      sub={`${data.responses} HTTP response${data.responses === 1 ? '' : 's'}`} Icon={Clock} />
    <StatCard label="Elapsed p95" value={fmtDuration(data.p95)}
      sub={`p50 ${fmtDuration(data.p50)} · p99 ${fmtDuration(data.p99)}`} Icon={Zap} />
  </div>
}

const margin = { top: 8, right: 12, left: 0, bottom: 0 }
const minuteTime = (time: number) => fmtTime(time).slice(0, 5)
const durationTick = (ms: number) => ms === 0 ? '0' : fmtDuration(ms)

export function TraceCharts({ data, component }: Props) {
  const { colors } = useAppStore()
  const { data: timeline, minutes } = data.timeline
  const interval = minutes === 1 ? 'minute' : `${minutes} minutes`
  const largest = data.handlers[0]?.p95
  const [trend, setTrend] = useState(false)
  const overTime = trend && timeline.length > 1
  return <div className="metrics-grid">
    <Chart title={`Traces per ${interval}`} subtitle={<>
      <span className="metric-name"><i className="bg-sky-600" />No errors</span>
      <span className="metric-name"><i className="bg-red-500" />Errors</span>
    </>}>
      <div className="plot-area">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={timeline} accessibilityLayer margin={margin}>
            <CartesianGrid {...GRID} />
            <XAxis {...AXIS} dataKey="time" tickFormatter={minuteTime} minTickGap={20} />
            <YAxis {...AXIS} allowDecimals={false} width={34} />
            <Tooltip {...TOOLTIP} labelFormatter={(t, items) => `${minuteTime(t)} · ${items[0]?.payload.total ?? 0} total`} cursor={{ fill: '#f3f6fa' }} />
            <Bar dataKey="successful" stackId="counts" name="No errors" fill="#1481bd" maxBarSize={32} radius={[4,4,0,0]} isAnimationActive={false} />
            <Bar dataKey="errors" stackId="counts" name="Errors" fill="#e05252" maxBarSize={32} radius={[4,4,0,0]} isAnimationActive={false} />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </Chart>
    <Chart title={overTime ? `p95 timing per ${interval}` : 'Timing percentiles'} subtitle={<>
      {data.responses > 0 && <span className="metric-name"><i className="bg-sky-600" />HTTP response</span>}
      <span className="metric-name"><i className="bg-teal-600" />Full trace</span>
    </>} actions={timeline.length > 1 && <button className="btn-secondary btn-sm" aria-pressed={overTime}
      onClick={() => setTrend(!trend)}>{overTime ? 'Percentiles' : 'Over time'}</button>}
      details={<p>HTTP response time ends with the root request. Full trace time includes background work and traces without an HTTP request.</p>}>
      <div className="plot-area">
        <ResponsiveContainer width="100%" height="100%">
          {overTime ? <LineChart data={timeline} accessibilityLayer margin={margin}>
            <CartesianGrid {...GRID} />
            <XAxis {...AXIS} dataKey="time" tickFormatter={minuteTime} minTickGap={20} />
            <YAxis {...AXIS} tickFormatter={durationTick} width={64} />
            <Tooltip {...TOOLTIP} labelFormatter={minuteTime} formatter={durationTick} />
            <Line dataKey="elapsed" name="Full trace" stroke="#0b9983" strokeWidth={2} dot={{ r: 3 }} isAnimationActive={false} />
            {data.responses > 0 && <Line dataKey="response" name="HTTP response" stroke="#1481bd" strokeWidth={2} strokeDasharray="5 3" dot={{ r: 2 }} isAnimationActive={false} />}
          </LineChart> : <BarChart data={data.comparison} accessibilityLayer margin={margin} barGap={5} barSize={26}>
            <CartesianGrid {...GRID} />
            <XAxis {...AXIS} dataKey="label" />
            <YAxis {...AXIS} tickFormatter={durationTick} width={66} />
            <Tooltip {...TOOLTIP} formatter={durationTick} cursor={{ fill: '#f3f6fa' }} />
            {data.responses > 0 && <Bar dataKey="response" name="HTTP response" fill="#1481bd" radius={[4,4,0,0]} isAnimationActive={false} />}
            <Bar dataKey="elapsed" name="Full trace" fill="#0b9983" radius={[4,4,0,0]} isAnimationActive={false} />
          </BarChart>}
        </ResponsiveContainer>
      </div>
    </Chart>
    <Chart title="Elapsed time distribution" subtitle={`Mean elapsed ${fmtDuration(data.avg)} · ${data.total} ${data.total === 1 ? 'trace' : 'traces'}`}>
      <div className="plot-area">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data.hist} accessibilityLayer margin={margin}>
            <CartesianGrid {...GRID} />
            <XAxis {...AXIS} dataKey="label" minTickGap={8} interval="preserveStartEnd" />
            <YAxis {...AXIS} allowDecimals={false} width={34} />
            <Tooltip {...TOOLTIP} labelFormatter={label => data.hist.find(b => b.label === label)?.range ?? label} cursor={{ fill: '#f3f6fa' }} />
            <Bar dataKey="count" name="Traces" fill="#0b9983" radius={[4,4,0,0]} maxBarSize={34} isAnimationActive={false} />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </Chart>
    <Chart title="Handler duration" subtitle={component ? `p95 for ${component}` : 'p95 by component'}
      details={<p>Duration of individual Wasm handlers, including time spent waiting on nested calls. Select a row to inspect traces for that component.</p>}>
      {data.handlers.length ? <div className="metric-handlers">
        {data.handlers.map(({ name, count, p95 }) => <Link key={name}
          to={'/traces?' + new URLSearchParams({ component: name })} className="metric-handler" title={`View traces for ${name}`}>
          <span className="metric-name"><i style={{ background: colors.get(name) ?? componentHex(name) }} /><span className="truncate">{name}</span></span>
          <span className="text-right">{count} {count === 1 ? 'call' : 'calls'}</span>
          <span className="metric-track"><i style={{ width: `${largest ? p95 / largest * 100 : 0}%`, background: colors.get(name) ?? componentHex(name) }} /></span>
          <span className="metric-value">{fmtDuration(p95)}</span>
          <ArrowRight size={13} />
        </Link>)}
      </div> : <div className="metrics-no-data">No completed Wasm handlers in these traces.</div>}
    </Chart>
  </div>
}
