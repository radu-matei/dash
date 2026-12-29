import { useMemo } from 'react'
import { Link } from 'react-router-dom'
import { Activity, Box, Boxes, ScrollText } from 'lucide-react'
import type { AppInfo } from '../../api/client'
import { useLiveSpans } from './useLiveSpans'
import CallActivity from './CallActivity'
import type { History } from './useHistory'
import { useMapFullscreen } from './useMapFullscreen'
import OverviewList from './OverviewList'
import Variables from './Variables'
import { ApplicationTargets } from './Composition'
import ApplicationMap from './ApplicationMap'
import { componentRole, invocations, type Selection } from './model'
import { serviceOperations } from './trafficServices'
import { linkedCall, trafficSpans } from './activity'
import { useAppStore } from '../../store/appContext'
import { buildRouteMap, fmtDuration, groupTraces, isHandlerSpan, spanFailed } from '../traces/traceUtils'
import './overview.css'

export function useRuntime(app: AppInfo | null, trace: string, spanId: string) {
  const { allSpans, error, ready } = useLiveSpans()
  const { trafficWindow } = useAppStore()
  const spans = useMemo(() => trafficSpans(allSpans, trafficWindow, trace), [allSpans, trafficWindow, trace])
  const calls = useMemo(() => app ? invocations(spans, app) : [], [app, spans])
  const operations = useMemo(() => app ? serviceOperations(spans, app) : [], [app, spans])
  const target = useMemo(() => trace && spanId ? linkedCall(spans, calls, spanId) : undefined, [trace, spanId, calls, spans])
  const detail = useMemo(() => trace ? groupTraces(spans, buildRouteMap(app), app)[0] : undefined, [trace, app, spans])
  const failedTraces = useMemo(() => {
    const failed = new Set<string>()
    const explorer = new Set<string>()
    const handlers = new Set<string>()
    for (const s of allSpans) {
      if (spanFailed(s)) failed.add(s.traceId)
      if (!isHandlerSpan(s)) continue
      if (s.name === 'execute_wasm_component dash-kv-explorer') explorer.add(s.traceId)
      else handlers.add(s.traceId)
    }
    for (const id of explorer) if (!handlers.has(id)) failed.delete(id)
    return failed.size
  }, [allSpans])
  return { trace, calls, operations, spans, allSpans, spanId, target, detail, failedTraces, ready, error }
}

interface Props {
  app: AppInfo
  runtime: ReturnType<typeof useRuntime>
  history: History
  onSelect: (selection: Selection) => void
}

function TraceScope({ runtime, history }: Pick<Props, 'runtime' | 'history'>) {
  const { trace, detail, ready, target, spanId } = runtime
  const operation = detail?.httpMethod && detail.httpPath
    ? [detail.httpMethod, detail.httpPath.split(/[?#]/)[0]].join(' ') : null
  const error = detail?.spans.find(spanFailed)
  const span = history.current?.spanId
  const traceUrl = (id?: string) => '/traces?' + new URLSearchParams({ trace, ...(id && { span: id }) })
  return <div className="trace-scope">
    <Link className="overview-link" to={traceUrl(spanId || span)} title={trace}>
      <Activity size={15} />Trace <code>{trace.slice(0, 8)}…</code>
    </Link>
    {operation && <strong title={operation} className="font-mono truncate">{operation}</strong>}
    {detail?.clientRoot && <span title="No parent handler was exported for this client operation.">Client · caller unknown</span>}
    {detail?.incomplete && <span title="This trace has no recorded root span.">Missing upstream span</span>}
    {detail?.httpStatus && <span className={+detail.httpStatus >= 500 ? 'badge-red' : +detail.httpStatus >= 400 ? 'badge-amber' : 'badge-green'}>
      {detail.httpStatus}
    </span>}
    {detail?.responseMs != null && <span>Response <b>{fmtDuration(detail.responseMs)}</b></span>}
    {detail && <span>Elapsed <b>{fmtDuration(detail.durationMs)}</b></span>}
    {error && <Link className="text-red-700 hover:underline font-medium" to={traceUrl(error.spanId)}>First error →</Link>}
    {ready && !detail && <span>Trace unavailable in the current session.</span>}
    {detail && spanId && !target && <span>No handler linked to this span.</span>}
  </div>
}

export default function RuntimeBoard({ app, runtime, history, onSelect }: Props) {
  const { ready, error, trace } = runtime
  const { panel, expanded, toggle } = useMapFullscreen()
  const hasVariables = !!app.variableKeys.length

  return (
    <>
      <div className="card map-panel" data-fullscreen={expanded} ref={panel}
        onKeyDown={event => {
          if (event.key !== 'Escape' || event.defaultPrevented || expanded || !history.traffic || history.live) return
          if ((event.target as Element).closest('.call-rows, .map-canvas')) history.follow()
        }}>
        {error && <p className="px-5 py-2 text-sm text-amber-800" role="alert">Telemetry may be stale. {error}</p>}
        <ApplicationMap app={app} history={history} onSelect={onSelect}
          trace={trace} expanded={expanded} onFullscreen={toggle}>
          {trace && history.traffic && <TraceScope runtime={runtime} history={history} />}
        </ApplicationMap>
        {history.traffic && <CallActivity history={history} ready={ready} error={error} trace={trace} />}
      </div>
      <div className="overview-split" data-variables={hasVariables}>
        <OverviewList title="Components" icon={Boxes} items={app.components} name={c => c.id}>
          {c => {
            const query = '?component=' + encodeURIComponent(c.id)
            const source = c.sourcePackage || c.source?.split('/').pop() || 'Wasm'
            return (
              <div className="overview-row" key={c.id}>
                <button className="component-button" onClick={() => onSelect({ kind: 'component', componentId: c.id })}>
                  <span className="glyph blue"><Box size={17} /></span>
                  <span className="min-w-0">
                    <strong className="truncate" title={c.id}>{c.id}</strong>
                    <small>{componentRole(c)}</small>
                  </span>
                </button>
                {c.dependencies?.length ? <button className="overview-link text-xs" onClick={() => onSelect({ kind: 'component', componentId: c.id, panel: 'dependencies' })}>
                  {c.dependencies.length} {c.dependencies.length === 1 ? 'dependency' : 'dependencies'}
                </button> : null}
                <button className="text-xs truncate max-w-[30%] text-teal-700 font-mono hover:underline max-sm:hidden"
                  title={'Inspect Wasm · ' + (c.source || source)} aria-label={'Inspect ' + c.id + ' Wasm'}
                  onClick={() => onSelect({ kind: 'component', componentId: c.id, panel: 'wasm' })}>{source}</button>
                <div className="component-actions">
                  <Link className="btn-ghost btn-icon" to={'/logs' + query} title={c.id + ' logs'}><ScrollText size={16} /></Link>
                  <Link className="btn-ghost btn-icon" to={'/traces' + query} title={c.id + ' traces'}><Activity size={16} /></Link>
                </div>
              </div>
            )
          }}
        </OverviewList>
        {hasVariables && <Variables app={app} onSelect={onSelect} />}
      </div>
      <ApplicationTargets app={app} onSelect={onSelect} />
    </>
  )
}
