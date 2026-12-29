import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useNavigationType, useSearchParams } from 'react-router-dom'
import {
  Activity, AlertCircle, ArrowUpDown, GitCompareArrows,
  ExternalLink, FlaskConical, Globe, Maximize2, Minimize2, Play, Workflow, X,
} from 'lucide-react'
import { LiveButton, PageTitle, SearchField } from '../Workspace'
import { testLink } from '../http-testing/suite'
import { useAppStore } from '../../store/appContext'
import ComponentTabs from '../ComponentTabs'
import { buildColorMap, buildRouteMap, groupTraces, hasHttpRoot, isExplorerTrace, fmtTime, traceCallCounts, traceSummary, matchesSpan, isGuestSpan } from './traceUtils'
import { useTracePolling } from './useTracePolling'
import TraceList from './TraceList'
import TraceMap from './TraceMap'
import Waterfall from './Waterfall'
import RelatedLogs from './RelatedLogs'
import DurationChart from './DurationChart'
import TraceComparison from './TraceComparison'
import CopyButton from '../CopyButton'
import './traces.css'

const TEST_FILTERS = ['from', 'to', 'label', 'only', 'live']

export default function TraceViewer() {
  const { app, colors } = useAppStore()
  const [params, setParams] = useSearchParams()
  const { key: locationKey } = useLocation()
  const navigation = useNavigationType()
  const { allSpans, ready, error, paused, setPaused } = useTracePolling()
  const filter = params.get('search') ?? ''
  const [longest, setLongest] = useState(false)
  const [compareMode, setCompareMode] = useState(false)
  const [compareTraces, setCompareTraces] = useState<[string, string] | null>(null)
  const view = params.get('view')
  const activeTab = view === 'map' || view === 'logs' ? view : 'waterfall'
  const [listHeight, setListHeight] = useState(180)
  const [expanded, setExpanded] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)

  // Keep the address bar authoritative, including when the command palette
  // navigates between two views of this same page.
  const selected = params.get('trace')
  const selectedSpanId = params.get('span')
  const selection = new URLSearchParams()
  if (selected) selection.set('trace', selected)
  if (selectedSpanId) selection.set('span', selectedSpanId)
  const compFilter = params.get('component') || ''
  const errorsOnly = params.get('errors') === '1'
  const requestsOnly = params.get('requests') === '1'
  const timeFrom = Number(params.get('from'))
  const timeTo = Number(params.get('to'))
  const timeLabel = params.get('label')
  const hasTimeFilter = !!params.get('from') && !!params.get('to') && Number.isFinite(timeFrom) && Number.isFinite(timeTo)
  const exactTrace = params.get('only') === '1' ? selected : null
  const filtered = filter || errorsOnly || requestsOnly || compFilter !== '' || hasTimeFilter || exactTrace

  function paramsWith(changes: Record<string, string | null>, remove: string[] = []) {
    const next = new URLSearchParams(params)
    for (const key of remove) next.delete(key)
    for (const [k, v] of Object.entries(changes)) {
      if (v === null) next.delete(k)
      else next.set(k, v)
    }
    return next
  }

  function updateParams(changes: Record<string, string | null>, remove: string[] = []) {
    setParams(paramsWith(changes, remove), { replace: true })
  }

  function clearFilters() {
    updateParams({}, ['search', 'errors', 'requests', 'component', ...TEST_FILTERS])
  }

  const routeMap = useMemo(() => buildRouteMap(app), [app])
  const colorMap = useMemo(() => buildColorMap(allSpans, colors), [allSpans, colors])
  const allGrouped = useMemo(() => groupTraces(allSpans, routeMap, app), [allSpans, routeMap, app])
  const calls = useMemo(() => traceCallCounts(allSpans, app), [allSpans, app])
  const includeExplorer = params.get('explorer') === '1' || compFilter === 'dash-kv-explorer'
  const explorerCount = useMemo(() => allGrouped.filter(isExplorerTrace).length, [allGrouped])
  const visible = useMemo(() => includeExplorer ? allGrouped : allGrouped.filter(t =>
    !isExplorerTrace(t) || t.traceId === selected
  ), [allGrouped, includeExplorer, selected])
  const traceComponents = useMemo(() => {
    const set = new Set<string>()
    for (const t of visible) for (const c of t.components) set.add(c)
    if (compFilter !== '') set.add(compFilter)
    return Array.from(set).sort()
  }, [visible, compFilter])

  const traces = useMemo(() => {
    const q = filter.trim().toLowerCase()
    const match = (value: string) => value.toLowerCase().includes(q)
    const result = visible.filter(t =>
      (!exactTrace || t.traceId === exactTrace) &&
      (!hasTimeFilter || (t.startMs >= timeFrom && t.startMs <= timeTo)) &&
      (!errorsOnly || t.hasErrors) &&
      (!requestsOnly || hasHttpRoot(t)) &&
      (compFilter === '' || t.components.has(compFilter)) &&
      (!q || match(t.rootName) || match(t.traceId) || [...t.components].some(match) ||
        t.spans.some(span => matchesSpan(span, q)))
    )
    if (longest) result.sort((a, b) => b.durationMs - a.durationMs)
    return result
  }, [visible, filter, errorsOnly, requestsOnly, hasTimeFilter, timeFrom, timeTo, compFilter, longest, exactTrace])

  // Older test runs link to a time window instead of an exact trace ID.
  const autoSelected = useRef('')
  useEffect(() => {
    const key = timeFrom + '/' + timeTo
    if (!hasTimeFilter || autoSelected.current === key || !traces.length) return
    autoSelected.current = key
    if (!selected) updateParams({ trace: traces[0].traceId })
  }, [hasTimeFilter, timeFrom, timeTo, traces, selected])

  useEffect(() => {
    if (!selected) setExpanded(false)
  }, [selected])

  // Local filters replace the current URL. Opening a destination from the
  // command palette, a link or history must also leave comparison mode.
  useEffect(() => {
    if (navigation !== 'REPLACE' || selected) {
      setCompareMode(false)
      setCompareTraces(null)
    }
  }, [locationKey, navigation, selected])

  // Keep collecting late spans during inspection unless the user pauses the feed.
  const selectedTrace = allGrouped.find(t => t.traceId === selected)
  const test = selectedTrace?.spans.find(span => !isGuestSpan(span) && span.name.startsWith('Hurl ') && span.attrs?.['test.file'])?.attrs
  const operation = selectedTrace?.httpMethod && selectedTrace.httpPath
    ? selectedTrace.httpMethod + ' ' + selectedTrace.httpPath.split(/[?#]/)[0]
    : selectedTrace?.rootName
  const hidden = selectedTrace && !traces.includes(selectedTrace)
  const maxDuration = Math.max(...traces.map(t => t.durationMs), Number.EPSILON)
  const callCount = traces.reduce((count, trace) => count + (calls.get(trace.traceId) ?? 0), 0)
  const errorCount = traces.filter(t => t.hasErrors).length
  const compareA = compareTraces && allGrouped.find(t => t.traceId === compareTraces[0])
  const compareB = compareTraces && allGrouped.find(t => t.traceId === compareTraces[1])
  const hasDetail = !!(selectedTrace || (compareA && compareB))
  const fullHeight = expanded && !!selectedTrace
  // Keep the waterfall reachable on phones in either orientation.
  const compactDetail = hasDetail ? 'trace-list-only' : ''

  function selectTrace(traceId: string | null) {
    if (compareMode && traceId) {
      setCompareTraces(prev => {
        if (!prev) return [traceId, '']
        if (prev[0] === traceId) return null
        return [prev[0], prev[1] === traceId ? '' : traceId]
      })
      return
    }
    updateParams({ trace: traceId, span: null, view: traceId && activeTab === 'map' ? 'map' : null }, !traceId && exactTrace ? TEST_FILTERS : [])
  }

  function toggleCompare() {
    if (!compareMode) selectTrace(null)
    setCompareMode(!compareMode)
    setCompareTraces(null)
  }

  function resize(height: number) {
    const maximum = Math.max(0, (containerRef.current?.clientHeight ?? 800) - 240)
    setListHeight(Math.max(0, Math.min(height, maximum)))
  }

  return (
    <div className="workspace trace-workspace" data-inspecting={hasDetail}
      onKeyDown={e => {
        if (e.key !== 'Escape' || e.defaultPrevented || !e.currentTarget.contains(e.target as Node)) return
        if (compareMode) toggleCompare()
        else if (selected && selectedSpanId) updateParams({ span: null })
        else if (selected) selectTrace(null)
      }}>
      <header className="workspace-header">
        <PageTitle icon={Activity} tone="teal">Traces</PageTitle>
        {ready && <span className="text-[13px] tabular-nums text-[var(--muted)]" aria-label="Visible traces">
          {traces.length}{traces.length !== visible.length && ` of ${visible.length}`}
        </span>}
        {callCount > 0 && <span className="trace-call-total" title="All component calls in the matching traces, including internal calls">
          {callCount} {callCount === 1 ? 'call' : 'calls'}
        </span>}
        {errorCount > 0 && <span className="badge-red trace-errors">{errorCount} with errors</span>}
        <div className="trace-chart"><DurationChart traces={traces} /></div>
        <SearchField
          label="Search traces"
          placeholder="Search traces, spans, scopes…"
          title="Search trace and span IDs, names, scopes, attributes and events"
          value={filter}
          onChange={search => {
            setExpanded(false)
            updateParams({ search: search || null })
          }}
          className={`trace-search ml-auto ${compactDetail}`}
        />
        <div className="trace-actions">
          <button
            onClick={toggleCompare}
            aria-pressed={compareMode}
            className={`btn-secondary trace-filter ${compactDetail}`}
            title={compareMode ? 'Exit compare mode' : 'Compare two traces'}
          >
            <GitCompareArrows size={15} />
            <span className="max-[450px]:sr-only">{compareMode ? 'Comparing' : 'Compare'}</span>
          </button>
          <LiveButton paused={paused} disabled={!ready} onToggle={() => setPaused(!paused)} />
        </div>
      </header>

      <div className="workspace-card">
        {!fullHeight && <div className={`trace-filters ${compactDetail}`}>
          {traceComponents.length > 0 && (
            <ComponentTabs
              componentIds={traceComponents}
              activeTab={compFilter}
              onTabChange={component => updateParams({ component: component || null })}
              allTab={{ label: 'All components' }}
            />
          )}
          <div className="trace-actions">
            <button
              onClick={() => updateParams({ errors: errorsOnly ? null : '1' })}
              aria-pressed={errorsOnly}
              aria-label="Errors only" className="btn-secondary trace-filter trace-filter-error"
            >
              <AlertCircle size={14} /> <span>Errors<span className="trace-filter-extra"> only</span></span>
            </button>
            <button
              onClick={() => updateParams({ requests: requestsOnly ? null : '1' })}
              aria-pressed={requestsOnly}
              aria-label="HTTP roots only" className="btn-secondary trace-filter"
              title="Show incoming HTTP requests, including those with an upstream parent outside Dash. Turn off to include standalone spans from other scopes."
            >
              <Globe size={14} /> <span>HTTP roots<span className="trace-filter-extra"> only</span></span>
            </button>
            {explorerCount > 0 && <button
              onClick={() => updateParams({ explorer: includeExplorer ? null : '1',
                component: compFilter === 'dash-kv-explorer' ? null : compFilter || null })}
              aria-pressed={includeExplorer}
              className="btn-secondary trace-filter trace-filter-kv"
              title="Include the dashboard’s own KV Explorer requests"
            >Include KV Explorer ({explorerCount})</button>}
            <button onClick={() => setLongest(!longest)} className="btn-ghost"
              title={longest ? 'Sort by start time' : 'Sort by elapsed time'}>
              <ArrowUpDown size={14} />
              {longest ? 'Longest first' : 'Most recent'}
            </button>
          </div>
        </div>}

        {error && (
          <div role="alert" className="flex items-center gap-2 px-4 py-2 text-xs bg-red-50 text-red-800 shrink-0">
            <AlertCircle className="w-4 h-4 shrink-0" />{error}
          </div>
        )}
        {(hasTimeFilter || exactTrace) && (
          <div className="px-4 py-2 bg-sky-50 border-b border-sky-100 text-xs text-sky-900 flex items-center gap-2 shrink-0">
            <FlaskConical className="w-4 h-4 shrink-0" />
            <span className="flex-1 truncate">
              Showing traces from <strong>{timeLabel || 'test run'}</strong>
              {exactTrace ? ' · exact trace ID' : <> ({fmtTime(timeFrom)} – {fmtTime(timeTo)})</>}
            </span>
            {test && <Link className="text-teal-800 hover:underline font-medium shrink-0"
              to={testLink(test['test.file'], test['test.run_id'])}>Test result →</Link>}
            <button onClick={() => updateParams({}, TEST_FILTERS)} className="btn-secondary text-xs h-7 px-2 shrink-0">
              <X className="w-3 h-3" /> Show all
            </button>
          </div>
        )}
        {compareMode && (
          <div className="px-4 py-2 bg-teal-50 border-b border-teal-100 text-[13px] text-teal-900 flex items-center gap-2 shrink-0">
            <GitCompareArrows className="w-4 h-4 shrink-0" />
            <span className="flex-1">
              {compareA && compareB ? 'Comparing A and B' : compareA ? 'Select a second trace.' : 'Select two traces to compare.'}
            </span>
            <button onClick={toggleCompare} className="btn-secondary text-xs h-7 px-2 shrink-0">
              <X className="w-3 h-3" /> Exit
            </button>
          </div>
        )}

        {selected && ready && !selectedTrace && (
          <div role="status" className="flex items-center gap-2 px-4 py-2 text-xs bg-amber-50 text-amber-900">
            <span className="truncate">Trace {selected} is unavailable. It may still be arriving or outside the retained history.</span>
            <button onClick={() => selectTrace(null)} className="btn-secondary text-xs h-7 px-2 ml-auto shrink-0">Dismiss</button>
          </div>
        )}

        {traces.length === 0 && !hasDetail ? (
          <div className="trace-empty" role="status">
            <Activity size={21} />
            {!ready ? 'Loading traces…' : filtered ? <>
              <strong>No traces match these filters.</strong>
              {requestsOnly && <button className="btn-ghost" onClick={() => updateParams({ requests: null })}>
                Include traces without HTTP roots
              </button>}
              <button onClick={clearFilters} className="btn-secondary">Clear filters</button>
            </> : paused ? <>
              <strong>Live updates are paused.</strong>
              <button onClick={() => setPaused(false)} className="btn-secondary"><Play size={14} /> Resume</button>
            </> : <>
              <strong>{error ? 'Traces unavailable' : 'Waiting for traces'}</strong>
              {!error && <p>Send a request to your application to see its trace.</p>}
            </>}
          </div>
        ) : (
          <div ref={containerRef} className="flex-1 flex flex-col overflow-hidden min-h-0">
            {!fullHeight && traces.length > 0 && (
              <div
                className={`flex flex-col min-h-0 shrink-0 ${hasDetail ? 'border-b border-slate-200' : 'flex-1'} ${compactDetail}`}
                style={hasDetail ? { maxHeight: `min(${listHeight}px, 40%)` } : undefined}
              >
                <TraceList
                  key={JSON.stringify([filter, compFilter, errorsOnly, requestsOnly, includeExplorer, timeFrom, timeTo, exactTrace, longest])}
                  traces={traces}
                  calls={calls}
                  selected={compareMode ? null : selected}
                  colorMap={colorMap}
                  compFilter={compFilter}
                  maxDuration={maxDuration}
                  onSelect={selectTrace}
                  mapLink={compareMode ? undefined : id => '?' + paramsWith({
                    trace: id, span: id === selected ? selectedSpanId : null, view: 'map',
                  })}
                  compareSelection={compareTraces}
                />
              </div>
            )}

            {hidden && (
              <div className="flex items-center gap-2 px-4 py-1.5 bg-amber-50 border-y border-amber-100 text-xs text-amber-800 shrink-0">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                <span className="flex-1">Current filters exclude the open trace.</span>
                <button onClick={clearFilters} className="btn-secondary text-xs h-7 px-2 shrink-0">Clear filters</button>
              </div>
            )}

            {hasDetail && !fullHeight && traces.length > 0 && (
              <div
                role="separator" aria-label="Resize trace list" aria-orientation="horizontal"
                aria-valuenow={listHeight} aria-valuemax={Math.max(listHeight, containerRef.current?.clientHeight ?? 0)}
                tabIndex={0}
                className={`h-2.5 shrink-0 touch-none cursor-row-resize bg-[var(--surface)] border-b border-[var(--line)] hover:bg-teal-50 flex items-center justify-center ${compactDetail}`}
                onPointerDown={e => e.currentTarget.setPointerCapture(e.pointerId)}
                onPointerMove={e => {
                  if (e.currentTarget.hasPointerCapture(e.pointerId) && containerRef.current) {
                    resize(e.clientY - containerRef.current.getBoundingClientRect().top)
                  }
                }}
                onKeyDown={e => {
                  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                    e.preventDefault()
                    resize(listHeight + (e.key === 'ArrowUp' ? -40 : 40))
                  }
                }}
              >
                <div className="w-10 h-0.5 rounded-full bg-slate-300" />
              </div>
            )}

            {compareMode && compareA && compareB && (
              <TraceComparison traceA={compareA} traceB={compareB} colorMap={colorMap} />
            )}
            {!compareMode && selectedTrace && (
              <div className="flex-1 flex flex-col overflow-y-auto min-h-0">
                <div className="trace-heading">
                  <div className="trace-identity">
                    <h2 className="text-[15px] font-semibold text-[var(--ink)] line-clamp-2 [overflow-wrap:anywhere]" title={operation}>{operation}</h2>
                    {selectedTrace.hasErrors && activeTab === 'logs' && <span className="badge-red badge-sm">Error</span>}
                    {selectedTrace.incomplete && <span className="badge-amber badge-sm" title="No root span received">Incomplete</span>}
                    {selectedTrace.clientRoot && <span className="badge-gray badge-sm" title="The trace starts at a client operation. No parent handler was exported.">Client · caller unknown</span>}
                    <code className="trace-id text-xs text-[var(--muted)] shrink-0" title={selectedTrace.traceId}>{selectedTrace.traceId.slice(0, 8)}…</code>
                    <CopyButton text={selectedTrace.traceId} label="Copy trace ID" />
                  </div>
                  <div className="tab-group">
                    {([['waterfall', 'Waterfall'], ['map', 'Map'], ['logs', 'Related logs']] as const).map(([tab, label]) => (
                      <button
                        key={tab} onClick={() => updateParams({ view: tab === 'waterfall' ? null : tab })} aria-pressed={activeTab === tab} aria-label={label}
                        className={`tab px-2 ${activeTab === tab ? 'tab-active' : ''}`}
                      >{tab === 'map' ? <><Workflow size={14} />Map</> : tab === 'logs' ? <><span className="max-sm:hidden">{label}</span><span className="sm:hidden">Logs</span></> : label}</button>
                    ))}
                  </div>
                  <div className="trace-actions">
                    <CopyButton
                      text={traceSummary(selectedTrace, app, selectedSpanId)} label="Copy summary" showLabel
                      title="Copy IDs, component names, timing and errors. Excludes URLs, raw attributes and logs."
                    />
                    {test && !hasTimeFilter && !exactTrace && <Link
                      className="btn-secondary text-xs h-8 px-2 whitespace-nowrap"
                      to={testLink(test['test.file'], test['test.run_id'])}
                      aria-label="Test result" title={'View test result for ' + test['test.file']}
                    >
                      <FlaskConical size={15} /><span className="trace-action-label">Test result</span>
                    </Link>}
                    <Link
                      className="btn-secondary text-xs h-8 px-2 whitespace-nowrap"
                      to={'/logs?' + selection}
                      aria-label="View in Logs" title="View logs for this trace"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span className="trace-action-label">View in Logs</span>
                    </Link>
                  </div>
                  <button
                    className={`btn-ghost btn-icon ${compactDetail}`}
                    aria-label={expanded ? 'Show trace list' : 'Expand trace'}
                    onClick={() => setExpanded(!expanded)}
                    title={expanded ? 'Show trace list' : 'Expand trace'}
                  >{expanded ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}</button>
                  <button className="btn-ghost btn-icon" title="Close trace" aria-label="Close trace" onClick={() => selectTrace(null)}>
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <Waterfall
                  key={selectedTrace.traceId}
                  trace={selectedTrace}
                  visible={activeTab === 'waterfall'}
                  colorMap={colorMap}
                  selectedSpanId={selectedSpanId}
                  onSelectSpan={span => updateParams({ span })}
                />
                {activeTab === 'map' && (app ? <TraceMap
                  key={selectedTrace.traceId} app={app} trace={selectedTrace} span={selectedSpanId}
                  onSelect={span => updateParams({ span })}
                  spanLink={span => '?' + paramsWith({ span, view: null })}
                /> : <div className="trace-empty" role="status">Loading components…</div>)}
                {activeTab === 'logs' && <RelatedLogs trace={selectedTrace} />}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
