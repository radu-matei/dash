import { useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Activity, ArrowDown, ArrowUp, BarChart2, Info, RefreshCw, TrendingUp } from 'lucide-react'
import { getTraces, getOtelMetrics, type Span, type MetricSeries } from '../api/client'
import { useAppStore } from '../store/appContext'
import { buildRouteMap, groupTraces, isExplorerTrace } from './traces/traceUtils'
import ComponentTabs from './ComponentTabs'
import { LiveButton, PageTitle } from './Workspace'
import { fmtTime } from './metrics/format'
import { metricComponent, runtimeSeries } from './metrics/series'
import { traceTiming } from './metrics/timing'
import RuntimeChart from './metrics/RuntimeChart'
import { TraceStats, TraceCharts } from './metrics/TraceCharts'
import './observability.css'
import './metrics/metrics.css'

export default function MetricsPage() {
  const { app } = useAppStore()
  const [params, setParams] = useSearchParams()
  const component = params.get('component') ?? ''
  const [spans, setSpans] = useState<Span[]>([])
  const [metrics, setMetrics] = useState<Record<string, MetricSeries>>({})
  const [loading, setLoading] = useState(true)
  const [paused, setPaused] = useState(false)
  const [updated, setUpdated] = useState<string>()
  const [error, setError] = useState('')
  const [info, setInfo] = useState(false)
  const scroll = useRef<HTMLDivElement>(null)
  const timing = useRef<HTMLElement>(null)
  const manual = useRef<() => void>()

  useEffect(() => {
    const ctrl = new AbortController()
    let timer: number
    let busy = false
    const poll = async () => {
      if (busy) return
      clearTimeout(timer)
      busy = true
      const [s, o] = await Promise.allSettled([getTraces(ctrl.signal), getOtelMetrics(ctrl.signal)])
      if (ctrl.signal.aborted) return
      busy = false
      if (s.status === 'fulfilled') setSpans(s.value ?? [])
      if (o.status === 'fulfilled') setMetrics(o.value ?? {})
      const failed = [s.status === 'rejected' && 'traces', o.status === 'rejected' && 'runtime metrics'].filter(Boolean).join(' and ')
      if (!failed) setUpdated(fmtTime(Date.now()))
      setError(failed)
      setLoading(false)
      if (!paused) timer = window.setTimeout(poll, 3000)
    }
    manual.current = poll
    if (!paused) poll()
    return () => { ctrl.abort(); clearTimeout(timer) }
  }, [paused])

  const series = useMemo(() => runtimeSeries(metrics), [metrics])
  const components = useMemo(() => {
    const names = new Set(app?.components?.map(c => c.id))
    for (const s of series) {
      for (const point of s.points) {
        const name = metricComponent(point)
        if (name) names.add(name)
      }
    }
    if (component) names.add(component)
    return [...names].sort()
  }, [app, series, component])
  const traces = useMemo(() => groupTraces(spans, buildRouteMap(app)).filter(t => !isExplorerTrace(t)), [app, spans])
  const data = useMemo(() => traceTiming(traces, component), [traces, component])
  const cpu = series.some(s => s.name === 'spin.component_cpu_time')
  const permits = series.some(s => s.name === 'outbound_connection_permits_acquired')
  const select = (name: string) => {
    setParams(name ? { component: name } : {}, { replace: true })
    scroll.current?.scrollTo(0, 0)
  }

  return (
    <div className="workspace">
      <div className="workspace-header">
        <PageTitle icon={TrendingUp} tone="violet">Metrics</PageTitle>
        <div className="workspace-actions">
          {updated && <span className="metrics-updated" title="Last successful refresh">Updated {updated}</span>}
          <button type="button" onClick={() => manual.current?.()} disabled={loading}
            className="btn-secondary btn-icon" title="Refresh now" aria-label="Refresh now">
            <RefreshCw size={15} />
          </button>
          <LiveButton paused={paused} disabled={loading} onToggle={() => setPaused(!paused)} />
        </div>
      </div>
      {error && <p role="alert" className="rounded-lg px-4 py-3 bg-amber-50 text-sm text-amber-800">Could not refresh {error}. Some values may be stale.</p>}
      {components.length > 0 && <div className="workspace-card metrics-filter">
        <ComponentTabs componentIds={components} activeTab={component} onTabChange={select}
          allTab={{ label: 'All components' }} />
      </div>}
      <div ref={scroll} className="metrics-scroll" aria-busy={loading}>
        {loading ? <div className="skeleton h-64 rounded-xl" /> : <>
          {data && <TraceStats data={data} component={component} />}
          <section aria-label="Runtime metrics">
            <div className="metrics-heading">
              <BarChart2 size={17} />
              <h2>Runtime metrics</h2>
              <span>{series.length}</span>
              <button type="button" className="chart-icon" aria-expanded={info} title="Which metrics are available?"
                aria-label="Metric availability" onClick={() => setInfo(!info)}><Info size={15} /></button>
              <button className="metrics-jump" onClick={() => timing.current?.scrollIntoView({ block: 'start' })}>
                Trace timing <ArrowDown size={14} />
              </button>
            </div>
            {info && <div className="chart-details metrics-coverage">
              <p>Each chart represents an OpenTelemetry metric reported by Spin. Select a legend row to isolate a line.</p>
              {!cpu && <p>CPU time hasn’t been reported. It requires a Spin build with <code>cpu-time-metrics</code>.</p>}
              {!permits && <p>Connection permits appear when Spin reports outbound connections.</p>}
            </div>}
            {series.length ? <div className="metrics-grid">
              {series.map(item => <RuntimeChart key={item.name} instrument={item} component={component} />)}
            </div> : <div className="workspace-card observability-empty">
              <BarChart2 /><p>Waiting for runtime metrics</p>
              <span>Send a request to the app. Spin exports measurements periodically.</span>
            </div>}
          </section>
          <section ref={timing} aria-label="Trace timing">
            <div className="metrics-heading">
              <Activity size={18} />
              <h2>Trace timing</h2>
              <span>{component ? `Traces containing ${component}` : 'All retained traces'}</span>
              <button className="metrics-jump" onClick={() => scroll.current?.scrollTo(0, 0)}>
                Back to top <ArrowUp size={14} />
              </button>
            </div>
            {data ? <TraceCharts data={data} component={component} /> :
              <div className="workspace-card observability-empty">
                <Activity /><p>{component ? `No traces for ${component}` : 'Waiting for application traces'}</p>
                <span>Trace timing appears after Spin records a request.</span>
              </div>}
          </section>
        </>}
      </div>
    </div>
  )
}
