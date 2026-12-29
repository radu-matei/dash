import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Activity, Box, Braces, Cable, Database, Globe, KeyRound, Lock, Maximize2, Minimize2, Sparkles, Workflow, Zap,
} from 'lucide-react'
import type { AppInfo } from '../../api/client'
import type { History } from './useHistory'
import { callBreakdown, callPath, sourceName } from './activity'
import { fmtDuration } from '../traces/traceUtils'
import { usesVariable, variableValue, applicationGraph, trafficGraph, connectionsFor, componentNode, connectionKey, type Invocation, type MapNode, type Selection } from './model'
import { groupServices, serviceEdge, withServices, type ServiceOperation } from './trafficServices'
import ServiceInspector from './ServiceInspector'
import { positionGraph } from './layout'
import Dropdown from '../Dropdown'
import DiagramZoom from '../diagram/DiagramZoom'
import { useDiagramViewport } from '../diagram/useDiagramViewport'

function useLayer(key: string, initial: boolean): [boolean, () => void] {
  const [enabled, setEnabled] = useState(() => {
    try { return (localStorage.getItem(key) ?? String(initial)) === 'true' } catch { return initial }
  })
  return [enabled, () => {
    try { localStorage.setItem(key, String(!enabled)) } catch { /* Storage is optional. */ }
    setEnabled(!enabled)
  }]
}

function nodeStyle(s: MapNode['selection']) {
  switch (s.kind) {
    case 'activity':
      if (s.service === 'http') return [Globe, 'amber'] as const
      if (s.service === 'llm') return [Sparkles, 'purple'] as const
      if (s.service === 'mqtt') return [Cable, 'purple'] as const
      return [s.service === 'kv' ? KeyRound : Database, 'blue'] as const
    case 'dependency': return [Cable, 'purple'] as const
    case 'component': return [Box, 'blue'] as const
    case 'trigger-group': return [s.triggerType === 'http' ? Globe : Zap, 'purple'] as const
    case 'ai-model': return [Sparkles, 'purple'] as const
    case 'variable': return [Braces, 'amber'] as const
    case 'resource': return [s.resKind === 'kv' ? KeyRound : Database, 'blue'] as const
    case 'outbound-host': return [Globe, 'amber'] as const
  }
}

interface Props {
  trace: string
  children?: React.ReactNode
  app: AppInfo
  onSelect: (selection: Selection) => void
  history: History
  expanded: boolean
  onFullscreen: () => void
}

export default function ApplicationMap({ trace, children, app, onSelect, expanded, onFullscreen, history }: Props) {
  const { graphCalls: calls, focus: focused, setFocus, live, traffic, switchView } = history
  const current = traffic ? history.current : undefined
  const components = new Map(app.components.map(c => [c.id, c]))
  const values = new Map(app.overviewVariables?.map(v => [v.key, v]))
  const canvas = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [canvasHeight, setCanvasHeight] = useState(0)
  const [height, setHeight] = useState(window.innerHeight)
  const [hover, setHover] = useState('')
  const edgeTimer = useRef<number>()
  const [services, toggleServices] = useLayer('graph:show-services', true)
  const [showActivity, toggleActivity] = useLayer('graph:traffic-services', true)
  const [inspection, setInspection] = useState<ServiceOperation[] | null>(null)
  function inspect(ops: ServiceOperation[]) {
    if (history.mode === 'playing') history.seek(history.position)
    setInspection(ops)
  }
  useEffect(() => setInspection(null), [trace, traffic, focused])
  const [variables, toggleVariables] = useLayer('graph:show-vars', false)
  const vertical = width > 0 && width < 670
  const graph = useMemo(() => applicationGraph(app, true, variables, focused), [app, variables, focused])
  const destination = components.get(focused)
  const targetId = destination ? componentNode(focused) : ''
  const serviceIds = new Set(graph.edges.filter(e => !targetId || e.from === targetId).map(e => e.to))
  const serviceCount = graph.nodes.filter(n => serviceIds.has(n.id) && !['component', 'dependency', 'trigger-group', 'variable'].includes(n.selection.kind)).length
  const variableCount = destination ? app.variableKeys.filter(key => usesVariable(destination, key)).length : app.variableKeys.length
  // Keep the expensive layout stable across polls. Only a change to the set
  // of nodes, bindings or observed component pairs can move a card.
  const structure = useMemo(() => services ? graph : applicationGraph(app, false, variables, focused),
    [app, graph, services, variables, focused])
  const activity = useMemo(() => groupServices(traffic ? history.graphOperations : []), [history.graphOperations, traffic])
  const activeServices = useMemo(() => groupServices(traffic && showActivity ? history.currentOps : []),
    [history.currentOps, traffic, showActivity])
  const visible = useMemo(() => {
    if (!traffic) return connectionsFor(structure, focused ? componentNode(focused) : '')
    const base = trafficGraph(graph, calls)
    return showActivity ? withServices(base, graph.nodes, activity) : base
  }, [traffic, graph, structure, calls, focused, showActivity, activity])
  const topology = useMemo(() => JSON.stringify(visible), [visible])
  const natural = useMemo(() => positionGraph(JSON.parse(topology), vertical), [topology, vertical])
  // Tighten padding and rank spacing before making text smaller on laptops.
  const compact = !vertical && width > 0 && width < natural.width * .84
  const layout = useMemo(() => compact ? positionGraph(JSON.parse(topology), false, true) : natural,
    [natural, topology, compact])

  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      setWidth(entry.contentRect.width)
      setCanvasHeight(entry.contentRect.height)
    })
    observer.observe(canvas.current!)
    const measure = () => setHeight(window.innerHeight)
    window.addEventListener('resize', measure)
    return () => { observer.disconnect(); window.removeEventListener('resize', measure) }
  }, [])

  const maxHeight = Math.max(300, Math.min(height * (vertical ? .67 : .60), 660))
  const availableHeight = expanded ? canvasHeight || maxHeight : maxHeight
  const fit = Math.min(expanded ? 1.45 : 1, (width || layout.width) / layout.width, availableHeight / layout.height)
  const diagram = useDiagramViewport(canvas, {
    content: layout, expanded, fitScale: fit, disabled: !layout.nodes.length,
    initialScale: Math.max(fit, vertical ? Math.min(.9, width / layout.width) : .71),
    resetKey: JSON.stringify([services, showActivity, variables, vertical, expanded, traffic, focused, trace]),
  })
  const { scale, manual } = diagram
  const keyOf = (c: Invocation) => connectionKey({ from: c.source ?? '', to: componentNode(c.component) })
  const observed = useMemo(() => new Map(traffic ? calls.map(c => [keyOf(c), c]) : []), [calls, traffic])
  // Adding a tall column of variables can otherwise leave only the ends
  // of lines visible. Keep their source in view when changing layers.
  useLayoutEffect(() => {
    const viewport = canvas.current
    if (!viewport || traffic || manual) return
    const anchor = focused ? layout.nodes.find(n => n.id === componentNode(focused))
      : layout.nodes.find(n => n.selection.kind === 'trigger-group')
    const rows = layout.nodes.filter(n => n.selection.kind === 'component').map(n => n.y)
    if (!rows.length) return
    const first = Math.min(...rows)
    const center = focused || vertical ? anchor?.y ?? first : (first + (anchor?.y ?? first)) / 2
    viewport.scrollTop = center * scale - viewport.clientHeight / 2
    viewport.scrollLeft = focused && anchor ? anchor.x * scale - viewport.clientWidth / 2 : 0
  }, [layout, scale, manual, focused, traffic, vertical])

  // Reveal the next destination during step-through, without moving the page
  // or interfering with a developer who is panning a live diagram.
  useLayoutEffect(() => {
    const viewport = canvas.current
    if (!viewport || live || !current || manual) return
    const node = viewport.querySelector('.map-node.current')?.getBoundingClientRect()
    if (!node) return
    const bounds = viewport.getBoundingClientRect()
    if (node.left < bounds.left || node.right > bounds.left + viewport.clientWidth) {
      viewport.scrollLeft += node.left - bounds.left + (node.width - viewport.clientWidth) / 2
    }
    if (node.top < bounds.top || node.bottom > bounds.top + viewport.clientHeight) {
      viewport.scrollTop += node.top - bounds.top + (node.height - viewport.clientHeight) / 2
    }
  }, [live, current?.key, layout, expanded, manual])
  useEffect(() => {
    setHover('')
    return () => window.clearTimeout(edgeTimer.current)
  }, [topology])
  const currentSource = sourceName(current?.source) ?? (current?.chained ? 'Internal · caller unknown' : undefined)
  const breakdown = useMemo(() => callBreakdown(history.mapCalls), [history.mapCalls])
  const detached = history.mapCalls.filter(c => c.chained && !c.source).length
  const counts = new Map<string, number>()
  const failures = new Map<string, number>()
  for (const c of traffic ? calls : []) {
    counts.set(c.component, (counts.get(c.component) ?? 0) + 1)
    if (c.failed) failures.set(c.component, (failures.get(c.component) ?? 0) + 1)
  }
  // Hover previews the approach to a component. Adding all its outgoing
  // grants would light up almost the entire application at a busy router.
  const hoveredEdge = hover && layout.edges.find(e => e.key === hover)
  const highlight = useMemo(() => {
    if (!hover || hoveredEdge) return []
    if (traffic && activity.nodes.has(hover)) {
      // A shared service may have unrelated callers. Preview one actual
      // request, preferring the selected handler over the latest occurrence.
      const group = activeServices.nodes.get(hover) ?? activity.nodes.get(hover)!
      const op = group[group.length - 1]
      const caller = history.byKey.get(op.handlerKey)
      return [...trafficGraph(graph, callPath(history.byKey, caller)).edges, serviceEdge(op)]
    }
    if (traffic && hover.startsWith('component:')) {
      // Prefer the selected occurrence over a later visit to the same component.
      const call = current && componentNode(current.component) === hover ? current
        : [...calls].reverse().find(c => componentNode(c.component) === hover)
      if (call) {
        const path = trafficGraph(graph, callPath(history.byKey, call)).edges
        const services = showActivity ? [...activity.edges.values()].filter(ops =>
          ops.some(op => op.handlerKey === call.key)).map(ops => serviceEdge(ops[0])) : []
        return [...path, ...services]
      }
    }
    const incoming = connectionsFor(visible, hover).edges.filter(e => e.from !== hover)
    return incoming.length ? incoming : visible.edges.filter(e => e.from === hover)
  }, [hover, hoveredEdge, visible, traffic, calls, graph, history.byKey, current, activeServices, activity, showActivity])
  const highlighted = hoveredEdge ? [hoveredEdge] : highlight
  const connected = new Set([hover, ...highlighted.flatMap(e => [e.from, e.to])])
  const nearEdges = new Set(highlighted.map(connectionKey))
  const edgeLabel = hoveredEdge && [hoveredEdge.from, hoveredEdge.to]
    .map(id => layout.nodes.find(n => n.id === id)?.name).join(' → ')
    + (hoveredEdge.imports && hoveredEdge.to.startsWith('component:') ? ' · ' + hoveredEdge.imports.join(', ') : '')
  // Paint selected paths last so they stay continuous across intersections.
  const currentEdge = current && keyOf(current)
  const priority = (e: typeof layout.edges[number]) => hover ? Number(nearEdges.has(e.key))
    : currentEdge === e.key ? 2 : Number(activeServices.edges.has(e.key))
  const edges = hover || currentEdge ? [...layout.edges].sort((a, b) => priority(a) - priority(b)) : layout.edges

  return (
    <>
      <header className="map-toolbar">
        <div className="map-views" role="group" aria-label="Application map">
          <button aria-pressed={!traffic} onClick={() => switchView(false)} title="Inspect components and bindings in spin.toml">
            <Workflow size={16} />Structure
          </button>
          <button aria-pressed={traffic} onClick={() => switchView(true)} title={trace ? 'Return to this trace' : 'Follow and replay observed calls'}>
            <Activity size={16} />Traffic{history.mapCalls.length > 0 && <span>{history.mapCalls.length} {history.mapCalls.length === 1 ? 'call' : 'calls'}</span>}
          </button>
        </div>
        {expanded && <h2 className="truncate mr-auto">{app.name}</h2>}
        <div className="flex items-center flex-wrap gap-1">
          {(components.size > 1 || !!focused) && <Dropdown className="map-focus" data-focused={!!focused} aria-label="Focus component" value={focused}
            title={traffic ? 'Follow each matching call from its first known handler' : 'Show declared paths to a component'}
            onChange={setFocus} options={[{ value: '', label: 'All components' }, ...app.components.map(c => c.id)]} />}
          {!traffic && serviceCount > 0 && <button aria-pressed={services} onClick={toggleServices} title="Toggle services">
            <Cable size={15} />Services <span>{serviceCount}</span>
          </button>}
          {traffic && activity.nodes.size > 0 && <button aria-pressed={showActivity} onClick={toggleActivity}
            title="Only operations with a recorded Spin span appear here. Select a service to inspect its spans.">
            <Cable size={15} />Services <span>{activity.nodes.size}</span>
          </button>}
          {!traffic && variableCount > 0 && <button aria-pressed={variables} onClick={toggleVariables} title="Toggle variables">
            <Braces size={15} />Variables <span>{variableCount}</span>
          </button>}
          <DiagramZoom controls={diagram} label="map" />
          <button type="button" className="map-fullscreen" onClick={onFullscreen}
            title={expanded ? 'Exit fullscreen (Esc)' : 'Fullscreen map'}
            aria-label={expanded ? 'Exit fullscreen' : 'Fullscreen map'}>
            {expanded ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
            <span>{expanded ? 'Exit fullscreen' : 'Fullscreen'}</span>
          </button>
        </div>
      </header>
      {children}
      <div ref={canvas} className="map-canvas" data-compact={compact} data-review={traffic && !live}
        onClick={() => setHover('')}
        style={expanded ? undefined : { maxHeight, height: manual && canvasHeight ? canvasHeight : undefined }}
        {...diagram.surface} role="group" aria-label={traffic ? 'Observed calls' : 'Application topology'}>
        {traffic && !layout.nodes.length ? <div className="no-traffic">
          <Activity size={26} />
          <strong>{history.filtered ? 'No matching calls' : 'No calls to draw yet'}</strong>
          <span>{focused ? 'Choose All components or change the filters to see more calls.' : history.filtered ? 'Adjust the filters below to see more calls.' : 'The map fills in as component handlers finish.'}</span>
        </div> :
        <div className="diagram-stage" style={diagram.stageStyle}>
          <div ref={diagram.plane} className="diagram-plane" style={diagram.planeStyle}>
            <svg width={layout.width} height={layout.height} aria-hidden="true">
              <defs>
                {['declared', 'composed', 'seen', 'focus', 'failure', 'selected'].map(color => (
                  <marker id={color} key={color} markerUnits="userSpaceOnUse" markerWidth="10" markerHeight="10" refX="9" refY="5" orient="auto" className={color}>
                    <path d="M0 0.5 L9 5 L0 9.5 L1.5 5 Z" fill="currentColor" />
                  </marker>
                ))}
              </defs>
              {edges.map(e => {
                const near = nearEdges.has(e.key)
                const handler = currentEdge === e.key
                const related = activeServices.edges.get(e.key)
                const active = handler || !!related
                const call = !traffic ? undefined : handler ? current : observed.get(e.key)
                const failed = call?.failed || (related ?? activity.edges.get(e.key))?.some(op => op.failed)
                const color = hover && near ? 'focus' : failed ? 'failure' : active && !live ? 'selected' : traffic ? 'seen' : e.imports ? 'composed' : 'declared'
                const label = call?.operation ?? (e.imports ? 'Wasm import' : e.from === e.to ? 'Self access' : '')
                return (
                  <g key={e.key} className={color} opacity={hover ? near ? 1 : .10 : traffic && !live && !active && !history.filtered ? .45 : 1}>
                    <path d={e.path} fill="none" stroke="#f8fbfe" strokeWidth={near || active ? 8 : 5} />
                    <path d={e.path} fill="none" stroke="currentColor" strokeWidth={handler ? 2.8 : near ? 2.5 : related ? 2.1 : traffic ? 1.8 : 1.5}
                      strokeDasharray={e.imports ? '6 4' : undefined} strokeLinecap="round" strokeLinejoin="round" markerEnd={`url(#${color})`} />
                    {call && handler && history.mode === 'playing' && !hover && <path key={call.key} d={e.path} className="map-pulse" pathLength={100} />}
                    {e.label && label && (
                      <text x={e.label.x} y={e.label.y} className="map-label" textAnchor="middle" dominantBaseline="middle">
                        {label.length > 15 ? label.slice(0, 14) + '…' : label}
                      </text>
                    )}
                  </g>
                )
              })}
              {/* Keep hit targets stable when highlighting lifts a line over
                  a crossing. Ignore quick passes on the way to a card.
                  A tap persists until the next tap on the map. */}
              {layout.edges.map(e => <path key={e.key} d={e.path} fill="none" stroke="transparent"
                strokeWidth={10} pointerEvents="stroke"
                onPointerEnter={event => {
                  if (event.buttons || event.pointerType === 'touch') return
                  edgeTimer.current = window.setTimeout(() => setHover(e.key), 90)
                }}
                onPointerLeave={event => {
                  window.clearTimeout(edgeTimer.current)
                  if (event.pointerType !== 'touch') setHover('')
                }}
                onClick={event => { event.stopPropagation(); setHover(e.key) }} />)}
            </svg>
            {layout.nodes.map(n => {
              const [Icon, tint] = nodeStyle(n.selection)
              const active = traffic ? current && componentNode(current.component) === n.id : n.id === componentNode(focused)
              const isComponent = n.selection.kind === 'component'
              const operations = activity.nodes.get(n.id)
              const touched = activeServices.nodes.get(n.id)
              const errors = operations?.filter(op => op.failed).length
              const count = counts.get(n.name) ?? 0
              const failed = traffic && isComponent && failures.get(n.name)
              const prominent = isComponent && n.detail !== 'Private' && n.detail !== 'Wasm dependency'
              const hostKeys = n.hostRefs?.join(', ')
              const variable = n.selection.kind === 'variable' ? values.get(n.name) : undefined
              const component = isComponent && components.get(n.name)
              const dependencies = !traffic && component && component.dependencies?.length
              const routes = component && component.triggers?.filter(t => !t.private).map(t => t.route || t.channel || t.address).filter(Boolean)
              const detail = operations ? `${operations.length} operation${operations.length === 1 ? '' : 's'}`
                : traffic && !history.filtered && n.id === 'trigger:http' ? `${breakdown.entries} entry call${breakdown.entries === 1 ? '' : 's'}`
                : variable ? variableValue(variable) : !component ? n.detail
                : traffic ? `${count} call${count === 1 ? '' : 's'}`
                : routes && routes.length ? routes.join(' · ')
                : component.sourcePackage || component.source?.split('/').pop() || 'Wasm'
              const title = [
                operations && n.detail, n.name, detail,
                hostKeys, errors && `${errors} failed`,
              ].filter(Boolean).join(' · ')
              const classes = [
                'map-node', operations && 'map-service', touched && 'touched', touched?.some(op => op.failed) && 'failed',
                hostKeys && 'map-host', variable && 'map-variable', prominent && 'prominent', active && 'current',
                hover && !connected.has(n.id) && 'dim',
              ].filter(Boolean).join(' ')
              return (
                <button key={n.id} style={{ width: n.width, height: n.height, left: n.x, top: n.y }}
                  title={title}
                  aria-label={operations ? title : undefined}
                  className={classes}
                  onClick={() => {
                    if (n.selection.kind === 'dependency') onSelect({ kind: 'component', componentId: n.selection.componentId, panel: 'dependencies' })
                    else if (n.selection.kind !== 'activity') onSelect(n.selection)
                    else if (operations) inspect(operations)
                  }}
                  onPointerEnter={event => { if (!event.buttons && event.pointerType !== 'touch') setHover(n.id) }}
                  onPointerLeave={() => setHover('')}
                  onFocus={event => { if (event.currentTarget.matches(':focus-visible')) setHover(n.id) }} onBlur={() => setHover('')}>
                  <span className={`glyph ${tint}`}><Icon size={22} /></span>
                  <span className="min-w-0">
                    {isComponent && <span className="node-kind">{n.detail}
                      {!!dependencies && <span title="Wasm dependencies" className="inline-flex items-center gap-1">
                        <Cable size={11} />{dependencies}
                      </span>}
                      {failed && <span className="node-failed">{failed} failed</span>}</span>}
                    {operations && <span className="node-kind">{n.detail}</span>}
                    {variable && <span className="node-kind">{n.detail}{variable.secret && <Lock size={11} />}</span>}
                    {hostKeys && <span className="node-kind">{detail}</span>}
                    <strong className="truncate">{n.name}</strong>
                    <span className="node-desc truncate">
                      {hostKeys ? <><Braces size={13} className="inline mr-1" />{hostKeys}</> : errors && operations ? <span className="node-failed">{errors} of {operations.length} failed</span> : detail}
                    </span>
                  </span>
                </button>
              )
            })}
          </div>
        </div>}
      </div>
      {!!layout.nodes.length && <div className="map-key">
        {edgeLabel ? <span className="map-direction"><i /><strong className="truncate">{edgeLabel}</strong></span>
          : traffic && history.mapCalls.length ? <span className="map-call-counts"
            title="Entry calls come from a trigger. Internal calls include service chains. A missing caller leaves the destination unconnected.">
            <i className="observed" />
            {[
              `${breakdown.traces} ${history.filtered ? 'matching ' : ''}${breakdown.traces === 1 ? 'trace' : 'traces'}`,
              breakdown.entries && `${breakdown.entries} entry call${breakdown.entries === 1 ? '' : 's'}`,
              breakdown.internal && `${breakdown.internal} internal call${breakdown.internal === 1 ? '' : 's'}` +
                (detached ? ` (${detached} without caller)` : ''),
              breakdown.unknown && `${breakdown.unknown} with unknown caller`,
            ].filter(Boolean).join(' · ')}
          </span>
          : traffic ? <span><i className="observed" />Observed services</span>
          : <span><i />{focused ? 'Declared paths to ' + focused : 'Declared in spin.toml'}</span>}
        {!traffic && !edgeLabel && layout.edges.some(e => e.imports) && <span><i className="composed" />Wasm dependency</span>}
        {current ? <div className="map-now" data-live={live} data-error={current.failed}>
          <b title={live ? 'Latest completed handler by start time. Spans can arrive in batches.' : undefined}>
            {live ? 'Latest' : history.mode === 'playing' ? 'Replay' : 'Selected'}
          </b>
          {history.filtered ? <span className="map-path" aria-label="Call path">
            {history.path[0]?.source?.startsWith('trigger:') ? sourceName(history.path[0].source) :
              history.path[0]?.chained ? <span title="The service request has no parent handler in this trace">Internal · caller unknown</span> :
              <span title="No earlier handler or public entry was recorded">First known call</span>}
            {history.path.map(c => <span key={c.key}> → <button onClick={() => onSelect({kind: 'component', componentId: c.component})}
              title={c.component + ' · ' + fmtDuration(c.duration)}>{c.component}</button></span>)}
          </span> : <span className="truncate">{currentSource && currentSource + ' → '}{current.component}</span>}
          <code className="truncate" title={current.operation}>{current.operation}</code>
          <span className="shrink-0">{fmtDuration(current.duration)}</span>
          {!!history.currentOps.length && <button className="map-operations" data-error={history.currentOps.some(op => op.failed)} onClick={() => inspect(history.currentOps)}
            title="Inspect the service operations recorded inside this handler">
            <Cable size={13} />{history.currentOps.length} service {history.currentOps.length === 1 ? 'op' : 'ops'}
          </button>}
        </div> : !traffic && <button className="overview-link ml-auto" onClick={() => switchView(true)}>
          {trace ? 'Back to trace' : history.live ? 'Follow traffic' : 'Back to paused call'} →
        </button>}
      </div>}
      {inspection && <ServiceInspector operations={inspection} close={() => setInspection(null)} />}
    </>
  )
}
