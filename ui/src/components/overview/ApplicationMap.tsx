import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Activity, Box, Braces, Cable, Clock3, Database, Globe, History as HistoryIcon, ScanLine, Cpu, KeyRound, Lock, Maximize2, Minimize2, Sparkles, TimerReset, Undo2, Workflow, Zap,
} from 'lucide-react'
import type { AppInfo } from '../../api/client'
import type { History } from './useHistory'
import { callBreakdown, callPath, requestBranch, sourceName } from './activity'
import { fmtDuration, fmtTime } from '../traces/traceUtils'
import { usesVariable, variableValue, applicationGraph, trafficGraph, connectionsFor, componentNode, connectionKey, type Invocation, type MapNode, type Selection } from './model'
import { groupServices, serviceEdge, withServices } from './trafficServices'
import OperationInspector, { type Inspection } from './OperationInspector'
import ActivityRows from './ActivityRows'
import { activityRows, type ActivitySpan } from './componentSpans'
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

// A trace tab has a fixed input and span selection. Only the Overview
// owns the live feed, time window and manifest controls.
type TraceHistory = Pick<History, 'graphCalls' |
  'graphOperations' | 'currentOps' | 'byKey' | 'path' | 'selectHandler' | 'follow'> & { current?: Invocation }

type Props = {
  trace: string
  app: AppInfo
} & ({
  inline?: false
  children?: React.ReactNode
  onSelect: (selection: Selection) => void
  history: History
  expanded: boolean
  onFullscreen: () => void
} | {
  inline: true
  children: React.ReactNode
  history: TraceHistory
  hosts: ActivitySpan[]
  guests: ActivitySpan[]
  playing: boolean
  onPause: () => void
  spanLink: (id: string) => string
})

function TrafficWindowPicker({ history }: { history: History }) {
  const { since, ready, changeWindow, watching, toggleWatch } = history
  return <Dropdown className="map-window" data-focused={!!since} aria-label="Traffic window"
    value={since ? 'since' : 'all'}
    title={since ? 'Showing new traces since ' + new Date(since).toLocaleString() : 'Showing retained and incoming traffic'}
    onChange={value => value === 'next' ? toggleWatch() : changeWindow(value === 'now')}
    options={[
      { value: 'all', label: 'All traffic', prefix: <HistoryIcon size={14} />, description: 'Retained and incoming calls' },
      ...(since ? [{ value: 'since', label: 'Since ' + fmtTime(since).slice(0, 8), prefix: <Clock3 size={14} /> }] : []),
      { value: 'now', label: 'From now', icon: TimerReset, disabled: !ready, description: 'Start an empty map for new requests' },
      { value: 'next', icon: ScanLine, divider: true, disabled: !ready,
        label: watching ? 'Cancel waiting' : 'Isolate next trace',
        description: watching ? 'Keep watching all matching calls' : 'Open the next matching trace on its own' },
    ]} />
}

export default function ApplicationMap(props: Props) {
  const { trace, app, history, inline } = props
  const overview = inline ? undefined : props.history
  const playing = inline ? props.playing : overview?.mode === 'playing'
  const expanded = !inline && props.expanded
  const { graphCalls: calls } = history
  const { focus: focused = '', traffic = true, live = !history.current, filtered = false, mapCalls = calls } = overview ?? {}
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
  const [showHosts, toggleHosts] = useLayer('graph:trace-host-calls', false)
  const [showGuests, toggleGuests] = useLayer('graph:trace-guest-spans', true)
  const hosts = inline ? props.hosts : undefined
  const guests = inline ? props.guests : undefined
  const rows = useMemo(() => activityRows(hosts ?? [], guests ?? [], showHosts, showGuests),
    [hosts, guests, showHosts, showGuests])
  const [inspection, setInspection] = useState<Inspection | null>(null)
  function inspect(snapshot: Inspection) {
    if (inline) props.onPause()
    else if (overview?.mode === 'playing') overview.seek(overview.position)
    setHover('')
    setInspection(snapshot)
  }
  useEffect(() => setInspection(null), [trace, traffic, focused, overview?.since])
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
  // A selected request is a highlight over the existing layout. Match
  // service operations to the actual handler, even for shared bindings.
  const reviewed = useMemo(() => !live && current ? requestBranch(calls, history.path) : [],
    [live, current, calls, history.path])
  const selectedKeys = useMemo(() => new Set(reviewed.map(c => c.key)), [reviewed])
  const activeServices = useMemo(() => {
    if (!traffic || !showActivity) return groupServices([])
    if (!reviewed.length) return groupServices(history.currentOps)
    return groupServices(history.graphOperations.filter(op => selectedKeys.has(op.handlerKey)))
  }, [traffic, showActivity, reviewed, selectedKeys, history.currentOps, history.graphOperations])
  const visible = useMemo(() => {
    if (!traffic) return connectionsFor(structure, focused ? componentNode(focused) : '')
    const base = trafficGraph(graph, calls)
    return showActivity ? withServices(base, graph.nodes, activity) : base
  }, [traffic, graph, structure, calls, focused, showActivity, activity])
  const topology = useMemo(() => {
    if (!rows.size) return JSON.stringify(visible)
    const nodes = visible.nodes.map(n => n.selection.kind === 'component'
      ? { ...n, hostRows: rows.get(n.name)?.length } : n)
    return JSON.stringify({ ...visible, nodes })
  }, [visible, rows])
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
  const availableHeight = expanded || inline ? canvasHeight || maxHeight : maxHeight
  const fit = Math.min(expanded ? 1.45 : 1, (width || layout.width) / layout.width, availableHeight / layout.height)
  // A tall trace with per-component rows can shrink below readable size.
  // Keep the full width in view when possible. Fit is always available.
  const readable = Math.min(vertical ? .9 : .8, (width || layout.width) / layout.width)
  const diagram = useDiagramViewport(canvas, {
    content: layout, expanded, fitScale: fit, disabled: !layout.nodes.length,
    initialScale: Math.max(fit, inline || vertical ? readable : .71),
    resetKey: JSON.stringify([services, showActivity, showHosts, showGuests, variables, vertical, expanded, traffic, focused, trace, traffic && overview?.since]),
  })
  const { scale, manual } = diagram
  const keyOf = (c: Invocation) => connectionKey({ from: c.source ?? '', to: componentNode(c.component) })
  // Prefer occurrences on the selected path when the same pair also
  // handled a later, unrelated request with a different operation or status.
  const observed = useMemo(() => new Map(traffic ? [...calls, ...reviewed].map(c => [keyOf(c), c]) : []),
    [calls, reviewed, traffic])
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
    if (node.top < bounds.top + 6 || node.bottom > bounds.top + viewport.clientHeight - 6) {
      viewport.scrollTop += node.top - bounds.top + (node.height - viewport.clientHeight) / 2
    }
  }, [live, current?.key, layout, expanded, manual, scale, canvasHeight])
  useEffect(() => {
    setHover('')
    return () => window.clearTimeout(edgeTimer.current)
  }, [topology])
  const currentSource = sourceName(current?.source) ?? (current?.chained ? 'Internal · caller unknown' : undefined)
  const breakdown = useMemo(() => callBreakdown(mapCalls), [mapCalls])
  const detached = mapCalls.filter(c => c.chained && !c.source).length
  const counts = new Map<string, number>()
  const failures = new Map<string, number>()
  for (const c of traffic ? calls : []) {
    counts.set(c.component, (counts.get(c.component) ?? 0) + 1)
    if (c.source?.startsWith('trigger:')) counts.set(c.source, (counts.get(c.source) ?? 0) + 1)
    if (c.failed) failures.set(c.component, (failures.get(c.component) ?? 0) + 1)
  }
  // Hover previews the approach to a component. Adding all its outgoing
  // grants would light up almost the entire application at a busy router.
  const hoveredEdge = hover && layout.edges.find(e => e.key === hover)
  const highlight = useMemo(() => {
    if (!hover) {
      if (!reviewed.length) return []
      const services = Array.from(activeServices.edges.values(), ops => serviceEdge(ops[0]))
      return [...trafficGraph(graph, reviewed).edges, ...services]
    }
    if (hoveredEdge) return [hoveredEdge]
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
  }, [hover, hoveredEdge, visible, traffic, calls, graph, history.byKey, current, reviewed, activeServices, activity, showActivity])
  const pinned = !live && current ? componentNode(current.component) : ''
  const highlighting = hover || pinned
  // A call with a missing parent has no edge, but still has a destination.
  const connected = new Set([highlighting, ...highlight.flatMap(e => [e.from, e.to])])
  const nearEdges = new Set(highlight.map(connectionKey))
  const edgeLabel = hoveredEdge && [hoveredEdge.from, hoveredEdge.to]
    .map(id => layout.nodes.find(n => n.id === id)?.name).join(' → ')
    + (hoveredEdge.imports && hoveredEdge.to.startsWith('component:') ? ' · ' + hoveredEdge.imports.join(', ') : '')
  // Paint selected paths last so they stay continuous across intersections.
  const currentEdge = current && keyOf(current)
  const priority = (e: typeof layout.edges[number]) => hover ? Number(nearEdges.has(e.key))
    : currentEdge === e.key ? 3 : activeServices.edges.has(e.key) ? 2 : Number(nearEdges.has(e.key))
  const edges = highlighting || currentEdge ? [...layout.edges].sort((a, b) => priority(a) - priority(b)) : layout.edges
  function selectEdge(key: string) {
    window.clearTimeout(edgeTimer.current)
    const call = currentEdge === key ? current : observed.get(key)
    const operations = pinned ? activeServices.edges.get(key) ?? activity.edges.get(key) : activity.edges.get(key)
    setHover('')
    if (call) history.selectHandler(call)
    else if (operations) inspect({ operations })
    else setHover(key)
  }
  function selectNode(node: MapNode) {
    const selection = node.selection
    if (selection.kind === 'activity') return
    if (inline) {
      // Prefer the selected occurrence when a component ran more than once.
      const matches = (c: Invocation) => selection.kind === 'trigger-group'
        ? c.source === node.id : componentNode(c.component) === node.id
      const call = current && matches(current) ? current : [...calls].reverse().find(matches)
      if (call) history.selectHandler(call)
    } else if (selection.kind === 'dependency') {
      props.onSelect({ kind: 'component', componentId: selection.componentId, panel: 'dependencies' })
    } else props.onSelect(selection)
  }
  const scoped = !live || (!inline && (!!trace || filtered))

  return (
    <>
      <header className="map-toolbar" data-traffic={traffic && !inline}>
        {overview ? <div className="map-views" role="group" aria-label="Application map">
          <button aria-pressed={!traffic} onClick={() => overview.switchView(false)} title="Inspect components and bindings in the manifest">
            <Workflow size={16} />Structure
          </button>
          <button aria-pressed={traffic} onClick={() => overview.switchView(true)} title={trace ? 'Return to this trace' : 'Follow observed calls'}>
            <Activity size={16} />Traffic{mapCalls.length > 0 && <span>{mapCalls.length} {mapCalls.length === 1 ? 'call' : 'calls'}</span>}
          </button>
        </div> : props.children}
        {traffic && scoped && <button type="button" className="map-return"
          aria-label={inline ? 'Show entire trace' : 'Show full map'}
          onClick={() => {
            if (overview) overview.showFullMap()
            else history.follow()
            diagram.reset('fit')
          }}
          title={inline ? 'Clear the span selection' : 'Resume live traffic across all components and clear filters'}>
          <Undo2 size={15} />{inline ? 'Show entire trace' : <span><span>Show </span>full map</span>}
        </button>}
        {expanded && <h2 className="truncate">{app.name}</h2>}
        <div className="map-controls flex items-center flex-wrap gap-1">
          {overview && traffic && !trace && <TrafficWindowPicker history={overview} />}
          {overview && (components.size > 1 || !!focused) && <Dropdown className="map-focus" data-focused={!!focused} aria-label="Focus component" value={focused}
            title={traffic ? 'Follow each matching call from its first known handler' : 'Show declared paths to a component'}
            onChange={overview.setFocus} options={[{ value: '', label: 'All components' }, ...app.components.map(c => c.id)]} />}
          {!traffic && serviceCount > 0 && <button aria-pressed={services} onClick={toggleServices} title="Toggle services">
            <Cable size={15} />Services <span>{serviceCount}</span>
          </button>}
          {traffic && activity.nodes.size > 0 && <button aria-pressed={showActivity} onClick={toggleActivity}
            title="Only operations with a recorded Spin span appear here. Select a service to inspect its spans.">
            <Cable size={15} />Services <span>{activity.nodes.size}</span>
          </button>}
          {!!guests?.length && <button aria-pressed={showGuests} onClick={toggleGuests}
            title="Spans from other instrumentation scopes under Spin handlers, including WASI OpenTelemetry">
            <Activity size={15} />Guest spans <span>{guests.length}</span>
          </button>}
          {!!hosts?.length && <button aria-pressed={showHosts} onClick={toggleHosts}
            title="Show recorded host calls on each component. Failed calls stay visible.">
            <Cpu size={15} />Host calls <span>{hosts.length}</span>
          </button>}
          {!traffic && variableCount > 0 && <button aria-pressed={variables} onClick={toggleVariables} title="Toggle variables">
            <Braces size={15} />Variables <span>{variableCount}</span>
          </button>}
          <DiagramZoom controls={diagram} label="map" />
          {!inline && <button type="button" className="map-fullscreen" onClick={props.onFullscreen}
            title={expanded ? 'Exit fullscreen (Esc)' : 'Fullscreen map'}
            aria-label={expanded ? 'Exit fullscreen' : 'Fullscreen map'}>
            {expanded ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
            <span>{expanded ? 'Exit fullscreen' : 'Fullscreen'}</span>
          </button>}
        </div>
      </header>
      {!inline && props.children}
      <div ref={canvas} className="map-canvas" data-compact={compact} data-review={traffic && !live}
        onClick={event => {
          setHover('')
          if (pinned && !(event.target as Element).closest('button')) history.follow()
        }}
        style={expanded || inline ? undefined : { maxHeight, height: manual && canvasHeight ? canvasHeight : undefined }}
        {...diagram.surface} role="group" aria-label={traffic ? 'Observed calls' : 'Application topology'}>
        {traffic && !layout.nodes.length ? <div className="no-traffic" role="status">
          <Activity size={26} />
          {inline ? <>
            <strong>No component calls in this trace</strong>
            <span>Use Waterfall to inspect the recorded spans.</span>
          </> : filtered ? <>
            <strong>No matching calls</strong>
            <span>Adjust the filters or show the full map.</span>
          </> : overview?.since ? <>
            <strong>Waiting for a new request</strong>
            <span>Earlier calls are still available. <button className="overview-link" onClick={() => overview.changeWindow(false)}>Show all traffic</button></span>
          </> : <>
            <strong>No calls to draw yet</strong>
            <span>The map fills in as component handlers finish.</span>
          </>}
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
                const color = hover && near ? 'focus' : failed ? 'failure' : near && pinned ? 'selected' : traffic ? 'seen' : e.imports ? 'composed' : 'declared'
                const label = call?.operation ?? (e.imports ? 'Wasm import' : e.from === e.to ? 'Self access' : '')
                return (
                  <g key={e.key} className={color} opacity={highlighting && !near ? .10 : 1}>
                    <path d={e.path} fill="none" stroke="#f8fbfe" strokeWidth={near || active ? 8 : 5} />
                    <path d={e.path} fill="none" stroke="currentColor" strokeWidth={handler ? 2.8 : near ? 2.5 : related ? 2.1 : traffic ? 1.8 : 1.5}
                      strokeDasharray={e.imports ? '6 4' : undefined} strokeLinecap="round" strokeLinejoin="round" markerEnd={`url(#${color})`} />
                    {call && handler && playing && !hover && <path key={call.key} d={e.path} className="map-pulse" pathLength={100} />}
                    {e.label && label && (
                      <text x={e.label.x} y={e.label.y} className="map-label" textAnchor="middle" dominantBaseline="middle">
                        {label.length > 15 ? label.slice(0, 14) + '…' : label}
                      </text>
                    )}
                  </g>
                )
              })}
              {/* Keep hit targets stable when highlighting lifts a line over
                  a crossing. Ignore quick passes on the way to a card. */}
              {layout.edges.map(e => <path key={e.key} d={e.path} fill="none" stroke="transparent"
                strokeWidth={10} pointerEvents="stroke" className={traffic ? 'cursor-pointer' : undefined}
                onPointerEnter={event => {
                  if (event.buttons || event.pointerType === 'touch') return
                  edgeTimer.current = window.setTimeout(() => setHover(e.key), 90)
                }}
                onPointerLeave={event => {
                  window.clearTimeout(edgeTimer.current)
                  if (event.pointerType !== 'touch') setHover('')
                }}
                onClick={event => { event.stopPropagation(); selectEdge(e.key) }} />)}
            </svg>
            {layout.nodes.map(n => {
              const [Icon, tint] = nodeStyle(n.selection)
              const active = traffic ? current && componentNode(current.component) === n.id : n.id === componentNode(focused)
              const isComponent = n.selection.kind === 'component'
              const touched = activeServices.nodes.get(n.id)
              const operations = pinned ? touched ?? activity.nodes.get(n.id) : activity.nodes.get(n.id)
              const errors = operations?.filter(op => op.failed).length
              const count = counts.get(n.selection.kind === 'trigger-group' ? n.id : n.name) ?? 0
              const failed = traffic && isComponent && failures.get(n.name)
              const prominent = isComponent && n.detail !== 'Private' && n.detail !== 'Wasm dependency'
              const hostKeys = n.hostRefs?.join(', ')
              const variable = n.selection.kind === 'variable' ? values.get(n.name) : undefined
              const component = isComponent && components.get(n.name)
              const dependencies = !traffic && component && component.dependencies?.length
              const routes = component && component.triggers?.filter(t => !t.private).map(t => t.route || t.channel || t.address).filter(Boolean)
              const detail = operations ? `${operations.length} operation${operations.length === 1 ? '' : 's'}`
                : traffic && !filtered && n.selection.kind === 'trigger-group' ? `${count} entry call${count === 1 ? '' : 's'}`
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
                highlighting && !connected.has(n.id) && 'dim',
              ].filter(Boolean).join(' ')
              const categories = isComponent ? rows.get(n.name) : undefined
              const frame = {
                style: { width: n.width, height: n.height, left: n.x, top: n.y },
                onPointerEnter: (event: React.PointerEvent) => { if (!event.buttons && event.pointerType !== 'touch') setHover(n.id) },
                onPointerLeave: () => setHover(''),
                onFocus: (event: React.FocusEvent) => { if (event.target.matches(':focus-visible')) setHover(n.id) },
                onBlur: () => setHover(''),
              }
              const main = (
                <button key={n.id} {...(!categories && frame)} title={title}
                  aria-label={operations ? title : undefined}
                  className={categories ? 'map-host-main' : classes}
                  onClick={() => {
                    setHover('')
                    if (operations) inspect({ operations })
                    else selectNode(n)
                  }}>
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
              if (!categories) return main
              return <div key={n.id} {...frame} className={classes + ' map-host-card'} role="group" aria-label={n.name}>
                {main}
                <ActivityRows rows={categories} selected={selectedKeys}
                  inspect={(operations, scoped) => inspect({ operations, scoped })} />
              </div>
            })}
          </div>
        </div>}
      </div>
      {!!layout.nodes.length && <div className="map-key">
        {edgeLabel ? <span className="map-direction"><i /><strong className="truncate">{edgeLabel}</strong></span>
          : traffic && mapCalls.length ? <span className="map-call-counts"
            title="Entry calls come from a trigger. Internal calls include service chains. A missing caller leaves the destination unconnected.">
            <i className="observed" />
            {[
              `${breakdown.traces} ${filtered ? 'matching ' : ''}${breakdown.traces === 1 ? 'trace' : 'traces'}`,
              breakdown.entries && `${breakdown.entries} entry call${breakdown.entries === 1 ? '' : 's'}`,
              breakdown.internal && `${breakdown.internal} internal call${breakdown.internal === 1 ? '' : 's'}` +
                (detached ? ` (${detached} without caller)` : ''),
              breakdown.unknown && `${breakdown.unknown} with unknown caller`,
            ].filter(Boolean).join(' · ')}
          </span>
          : traffic ? <span><i className="observed" />Observed services</span>
          : <span><i />{focused ? 'Declared paths to ' + focused : 'Declared in ' + (app.manifest || 'spin.toml')}</span>}
        {!traffic && !edgeLabel && layout.edges.some(e => e.imports) && <span><i className="composed" />Wasm dependency</span>}
        {current ? <div className="map-now" data-live={live} data-error={current.failed}>
          <b title={live ? 'Latest completed handler by start time. Spans can arrive in batches.' : undefined}>
            {live ? 'Latest' : playing ? 'Playing' : 'Selected'}
          </b>
          {filtered || pinned ? <span className="map-path" aria-label="Call path">
            {history.path[0]?.source?.startsWith('trigger:') ? sourceName(history.path[0].source) :
              history.path[0]?.chained ? <span title="The service request has no parent handler in this trace">Internal · caller unknown</span> :
              <span title="No earlier handler or public entry was recorded">First known call</span>}
            {history.path.map(c => <span key={c.key}> → <button onClick={() => inline ? history.selectHandler(c) : props.onSelect({kind: 'component', componentId: c.component})}
              title={c.component + ' · ' + fmtDuration(c.duration)}>{c.component}</button></span>)}
          </span> : <span className="truncate">{currentSource && currentSource + ' → '}{current.component}</span>}
          <code className="truncate" title={current.operation}>{current.operation}</code>
          <span className="shrink-0">{fmtDuration(current.duration)}</span>
          {!!history.currentOps.length && <button className="map-operations" data-error={history.currentOps.some(op => op.failed)} onClick={() => inspect({ operations: history.currentOps })}
            title="Inspect the service operations recorded inside this handler">
            <Cable size={13} />{history.currentOps.length} service {history.currentOps.length === 1 ? 'op' : 'ops'}
          </button>}
        </div> : overview && !traffic && <button className="overview-link ml-auto" onClick={() => overview.switchView(true)}>
          {trace ? 'Back to trace' : live ? 'Follow traffic' : 'Back to paused call'} →
        </button>}
      </div>}
      {inspection && <OperationInspector inspection={inspection} spanLink={inline ? props.spanLink : undefined} close={() => setInspection(null)} />}
    </>
  )
}
