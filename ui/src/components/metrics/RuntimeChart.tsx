import { useMemo, useState } from 'react'
import { AreaChart, Area, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { X } from 'lucide-react'
import type { MetricSeries } from '../../api/client'
import { componentHex } from '../../componentColors'
import { useAppStore } from '../../store/appContext'
import CopyButton from '../CopyButton'
import Dropdown from '../Dropdown'
import Chart from './Chart'
import { chartSeries, dimensions, instruments, scopeMetric } from './series'
import { AXIS, GRID, TOOLTIP, fmtMetricValue, fmtTime, inferUnit } from './format'

function dimensionTitle(key: string) {
  switch (key) {
    case 'component_id': case 'component': return 'Component'
    case 'app_id': return 'Application'
    case 'trigger_type': return 'Trigger'
    case 'kind': return 'Kind'
    case 'waited': return 'Waited'
    default: return key
  }
}

export default function RuntimeChart({ instrument, component }: {
  instrument: MetricSeries & { global: boolean }
  component: string
}) {
  const { colors } = useAppStore()
  const [dimension, setDimension] = useState('')
  const [focus, setFocus] = useState('')
  const series = useMemo(() => scopeMetric(instrument, component), [instrument, component])
  const keys = useMemo(() => dimensions(instrument.points), [instrument])
  const by = keys.includes(dimension) ? dimension : keys[0]
  const { chartData, breakdown, counts } = useMemo(() => chartSeries(series, by), [series, by])
  const active = breakdown.length > 1 && breakdown.some(b => b.name === focus) ? focus : ''
  const unit = inferUnit(instrument)
  const histogram = series.kind === 'histogram'
  const color = (name: string) => by ? colors.get(name) ?? componentHex(name) : '#087465'
  const known = instruments.get(series.name)
  const title = known?.title ?? series.name
  const description = known?.description || series.description
  const maximum = breakdown.reduce((max, row) => Math.max(max, Math.abs(row.value)), 0)
  const single = chartData.length === 1
  const [first, last] = [chartData[0]?.time, chartData[chartData.length - 1]?.time]
  const ticks = !single && chartData.length ? Array.from({ length: 5 }, (_, i) => first + (last - first) * i / 4) : undefined
  const formatter = (v: number) => fmtMetricValue(v, unit)

  return <Chart title={title} subtitle={<>
    {known && <code title={series.name}>{series.name}</code>}
    {instrument.global && <span className="chart-scope">App-wide</span>}
    {single && breakdown.length > 0 && <span className="chart-scope">First sample</span>}
  </>} details={<>
    <div className="flex items-center gap-2"><code>{series.name}</code>
      <CopyButton text={series.name} label="Copy metric name" />
      <span className="badge-gray">{series.kind}</span>
    </div>
    {description && <p>{description}</p>}
    {instrument.global && <p>Spin reports this metric across the app, independent of the component filter.</p>}
    {histogram && <p>Each point shows a mean, weighted by observation count when available.</p>}
    {!!chartData.length && <p>{chartData.length} retained {single ? 'sample' : 'samples'} · {fmtTime(chartData[0].time)}
      {!single && ' – ' + fmtTime(chartData[chartData.length - 1].time)}</p>}
  </>}>
    {!breakdown.length ? <div className="metrics-no-data">
      {component ? `No measurements for ${component} yet.` : 'Waiting for observations.'}
    </div> : <div className="runtime-plot" onKeyDown={event => {
      if (event.key === 'Escape' && active) { event.preventDefault(); setFocus('') }
    }}>
      <div className="plot-area">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={chartData} accessibilityLayer margin={{ top: 10, right: 12, left: 0, bottom: 0 }}>
            <CartesianGrid {...GRID} />
            <XAxis dataKey="time" {...AXIS} ticks={ticks} minTickGap={22} tickFormatter={fmtTime} interval="preserveStartEnd"
              type={single ? 'category' : 'number'} domain={['dataMin','dataMax']} />
            <YAxis {...AXIS} tickCount={4} tickFormatter={formatter}
              width={unit ? 78 : 42} allowDecimals={series.kind !== 'counter'} />
            <Tooltip {...TOOLTIP} labelFormatter={fmtTime} formatter={formatter} />
            {breakdown.map(({ name }, i) => (!active || active === name) && (
              <Area key={name} type={series.kind === 'counter' ? 'stepAfter' : 'linear'}
                dataKey={`series${i}`} name={name} stroke={color(name)} fill={color(name)}
                fillOpacity={active || breakdown.length === 1 ? .085 : 0} strokeWidth={2}
                dot={counts.get(name) === 1 ? { r: 4 } : chartData.length < 5 ? { r: 2 } : false}
                connectNulls isAnimationActive={false} />
            ))}
          </AreaChart>
        </ResponsiveContainer>
      </div>
      <div className="metric-legend">
        <div className="metric-legend-head">
          {keys.length > 1 ? <Dropdown aria-label={`Group ${title} by`} value={by} title={`Group by ${by}`}
            onChange={value => { setDimension(value); setFocus('') }}
            options={keys.map(value => ({ value, label: dimensionTitle(value), title: value }))} />
            : <span className="truncate" title={by}>{by ? dimensionTitle(by) : 'Series'}</span>}
          {active ? <button className="metric-reset" onClick={() => setFocus('')}>Show all <X size={12} /></button>
            : <span>{histogram ? 'Latest mean' : 'Latest'}</span>}
        </div>
        <div className="metric-rows" data-many={breakdown.length > 2}>
          {breakdown.map(({ name, value }) => {
            const row = <>
              <span className="metric-name"><i style={{ background: color(name) }} /><span className="truncate">{name}</span></span>
              <span className="metric-track"><i style={{ width: `${maximum ? Math.abs(value) / maximum * 100 : 0}%`, background: color(name) }} /></span>
              <span className="metric-value">{formatter(value)}</span>
            </>
            return breakdown.length === 1 ? <div className="metric-row" key={name} title={name}>{row}</div>
              : <button className="metric-row" key={name} aria-pressed={active === name}
                title={active === name ? 'Show all lines' : `Show only ${name} in this chart`}
                onClick={() => setFocus(active === name ? '' : name)}>{row}</button>
          })}
        </div>
      </div>
    </div>}
  </Chart>
}
