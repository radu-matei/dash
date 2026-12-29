import dagre from '@dagrejs/dagre'
import { orderMap } from './mapOrder'
import { connectionKey, type applicationGraph } from './model'

// Reserve the same row height in the stacked mobile layout and Dagre.
const extraHeight = (rows = 0) => rows * 32

// Only topology and visible layers affect geometry. Selecting a call never moves a card.
export function positionGraph(graph: ReturnType<typeof applicationGraph>, vertical: boolean, compact = false) {
  if (!graph.nodes.length) return { nodes: [], edges: [], width: 1, height: 1 }
  const g = new dagre.graphlib.Graph()
  const self = new Set<string>()
  const incoming = new Map<string, number>(), outgoing = new Map<string, number>()
  for (const { from, to } of graph.edges) {
    if (from === to) self.add(from)
    else {
      outgoing.set(from, (outgoing.get(from) ?? 0) + 1)
      incoming.set(to, (incoming.get(to) ?? 0) + 1)
    }
  }
  // Service fan-outs add several leaves to a single rank. Reclaim vertical
  // whitespace before reducing the type size of every component on the map.
  const dense = !vertical && graph.nodes.length > 10 && graph.nodes.some(n => n.selection.kind === 'activity')
  const portMargin = 15
  g.setGraph({
    rankdir: vertical ? 'TB' : 'LR',
    ranksep: vertical ? 65 : compact ? 48 : graph.nodes.length > 4 ? 82 : 144,
    nodesep: dense ? 18 : 26, edgesep: dense ? 20 : 30, marginx: compact ? 17 : 26, marginy: dense ? 18 : 25,
  })
  // Dagre breaks cycles in traversal order. Visit entry points first so a
  // callback cannot put the callee before its caller in the main chain.
  const entriesFirst = [...graph.nodes].sort((a, b) => Number(incoming.has(a.id)) - Number(incoming.has(b.id)))
  for (const n of entriesFirst) {
    // Reserve room above a component for its loop. In a vertical layout the
    // loop travels along its right edge so it stays clear of incoming calls.
    const inset = self.has(n.id) ? 52 : 0
    const component = n.selection.kind === 'component'
    const width = n.hostRows ? (compact ? 228 : 244) : n.hostRefs?.length ? (compact ? 212 : 242) : compact
      ? (component ? 182 : 168)
      : (component ? 210 : 196)
    // Give busy callers and shared destinations room for 10px arrowheads.
    // Bound the extra height for large manifests with dozens of bindings.
    const count = Math.max(incoming.get(n.id) ?? 0, outgoing.get(n.id) ?? 0)
    const portHeight = vertical ? 0 : 2 * portMargin + 10 * (Math.min(count, 14) - 1)
    g.setNode(n.id, {
      width: width + (vertical ? inset : 0),
      height: Math.max(dense ? (component ? 80 : 70) : component ? 84 : 76, portHeight) + extraHeight(n.hostRows) + (vertical ? 0 : inset),
    })
  }
  for (const { from, to } of graph.edges) {
    if (from !== to) g.setEdge(from, to, { weight: from.startsWith('trigger:') ? 3 : 1 })
  }
  dagre.layout(g, { customOrder: orderMap })
  const nodes = graph.nodes.map(n => {
    const { x, y, width, height } = g.node(n.id)
    const inset = self.has(n.id) ? 52 : 0
    return { ...n, x: x - (vertical ? inset / 2 : 0), y: y + (vertical ? 0 : inset / 2),
      width: width - (vertical ? inset : 0), height: height - (vertical ? 0 : inset) }
  })
  // Center the visible cards of a linear chain even with a loop above one node.
  if (!vertical && nodes.every(n => nodes.every(m => m === n || n.x !== m.x))) {
    const center = Math.max(...nodes.map(n => n.y))
    for (const node of nodes) node.y = center
  }
  // Wide branches on a phone would put the trigger and most of its
  // destinations outside the viewport. Keep rank order and route longer
  // connections along the margins, leaving room for self-calls.
  const stacked = vertical && g.graph().width! > 400
  let height = g.graph().height!
  if (stacked) {
    nodes.sort((a, b) => a.y - b.y || a.x - b.x)
    let top = 18
    for (const n of nodes) {
      n.width = 242
      n.height = n.selection.kind === 'component' ? 84 + extraHeight(n.hostRows) : 66
      n.x = 172
      n.y = top + n.height / 2
      top += n.height + 30
    }
    height = top - 12
  }
  // Dagre sizes the graph from the node boxes. A long cross-rank edge
  // can travel outside that rectangle, especially with several public routes.
  let width = g.graph().width!
  if (!stacked) {
    let left = 0, top = 0
    for (const edge of g.edges()) {
      for (const point of g.edge(edge).points) {
        left = Math.min(left, point.x - 12)
        top = Math.min(top, point.y - 12)
        width = Math.max(width, point.x + 12)
        height = Math.max(height, point.y + 12)
      }
    }
    if (left || top) {
      width -= left
      height -= top
      for (const node of nodes) { node.x -= left; node.y -= top }
      for (const edge of g.edges()) {
        for (const point of g.edge(edge).points) { point.x -= left; point.y -= top }
      }
    }
  }
  // Work in the direction of flow, rotating the coordinates back for a
  // top-to-bottom map. A port belongs to a side, even when both directions
  // of a service call share that side.
  const positions = new Map(nodes.map((n, i) => [n.id, { ...n, i }]))
  const point = (x: number, y: number) => vertical ? `${y} ${x}` : `${x} ${y}`
  const along = (p: { x: number; y: number }) => vertical ? p.y : p.x
  const across = (p: { x: number; y: number }) => vertical ? p.x : p.y
  const span = (n: typeof nodes[number]) => (vertical ? n.height : n.width) / 2
  const rankSize = new Map<number, number>()
  for (const n of nodes) rankSize.set(along(n), Math.max(span(n), rankSize.get(along(n)) ?? 0))

  type Port = { order: number; offset: number }
  const ports = new Map<string, { size: number; list: Port[] }>()
  function addPort(n: typeof nodes[number], direction: number, lane: number | undefined, order: number) {
    const side = lane ? (lane > 0 ? 'right' : 'left') : direction
    const key = side + '/' + n.id
    const group = ports.get(key) ?? { size: vertical && !lane ? n.width : n.height, list: [] }
    const port = { order: lane ? direction / Math.abs(lane) : order, offset: 0 }
    group.list.push(port)
    ports.set(key, group)
    return port
  }

  const links = graph.edges.map(e => ({
    ...e, key: connectionKey(e), a: positions.get(e.from)!, b: positions.get(e.to)!,
  }))
  const lanes = stacked ? stackLanes(links, self) : new Map<string, number>()
  const routes = links.map(e => {
    const { a, b, key } = e
    const direction = Math.sign(along(b) - along(a))
    const lane = lanes.get(key)
    const points = direction ? g.edge(e.from, e.to).points : []
    // Sort both ends by the adjacent card or pass-through slot. Stable
    // ties keep the two directions of a reciprocal pair in the same order.
    const via = stacked ? [] : points.filter((_, i) => i > 0 && i < points.length - 1 && i % 2 === 0)
    const fromPort = addPort(a, direction, lane, across(via[0] ?? b))
    const toPort = addPort(b, -direction, lane, across(via[via.length - 1] ?? a))
    return { ...e, direction, lane, fromPort, toPort, via }
  })
  for (const { size, list } of ports.values()) {
    const step = Math.min(20, (size - 2 * portMargin) / Math.max(1, list.length - 1))
    list.sort((a, b) => a.order - b.order)
    list.forEach((port, i) => { port.offset = (i - (list.length - 1) / 2) * step })
  }

  // Every curve across a gap starts and ends at the same two x positions.
  // Unequal card widths must not let one line cut across its neighbor.
  type Bend = { x1: number; y1: number; x2: number; y2: number; mid: number }
  const groups = new Map<string, Bend[]>()
  const paths = routes.map(route => {
    const { a, b, direction, lane, fromPort, toPort, via } = route
    const bends: Bend[] = []
    if (!lane && direction) {
      const stops = [{ x: along(a), y: across(a) + fromPort.offset },
        ...via.map(p => ({ x: along(p), y: across(p) })),
        { x: along(b), y: across(b) + toPort.offset }]
      for (let i = 1; i < stops.length; i++) {
        const { x: left, y: y1 } = stops[i - 1]
        const { x: right, y: y2 } = stops[i]
        const x1 = left + direction * ((rankSize.get(left) ?? 0) + 13)
        const x2 = right - direction * ((rankSize.get(right) ?? 0) + 13)
        const bend = { x1, y1, x2, y2, mid: (x1 + x2) / 2 }
        bends.push(bend)
        if (y1 === y2) continue
        // Compare both directions in the same frame of reference.
        const group = Math.min(left, right) + '/' + direction * Math.sign(y2 - y1)
        if (!groups.has(group)) groups.set(group, [])
        groups.get(group)!.push(bend)
      }
    }
    return { ...route, bends }
  })
  // Stagger the turns in a fan so steep runs stay distinct even where
  // several arrows arrive from the same side or a component calls back.
  for (const bends of groups.values()) {
    if (bends.length < 2) continue
    const first = bends[0]
    const slope = Math.sign((first.x2 - first.x1) * (first.y2 - first.y1))
    bends.sort((a, b) => slope * (b.y1 + b.y2 - a.y1 - a.y2))
    const step = Math.min(14, Math.abs(first.x2 - first.x1) * .8 / (bends.length - 1))
    bends.forEach((bend, i) => { bend.mid += (i - (bends.length - 1) / 2) * step })
  }

  const edges = paths.map(({ from, to, imports, a, b, key, direction, lane, fromPort, toPort, bends }) => {
    const e = { from, to, key, imports }
    if (from === to) {
      const x = a.x + a.width / 2
      const y = a.y - a.height / 2
      return { ...e, path: vertical
        ? `M${x} ${a.y - 22} h14 q22 0 22 22 t-22 22 h-12`
        : `M${a.x - 55} ${y} v-14 q0 -24 24 -24 h62 q24 0 24 24 v12`,
        label: vertical ? undefined : { x: a.x, y: y - 38 },
      }
    }
    if (lane) {
      const sign = Math.sign(lane)
      const x = a.x + sign * a.width / 2
      const rail = x + lane
      const start = a.y + fromPort.offset, end = b.y + toPort.offset
      const r = 6 * direction, bend = rail - 6 * sign
      const path = `M${x} ${start} H${bend} Q${rail} ${start} ${rail} ${start + r} V${end - r} Q${rail} ${end} ${bend} ${end} L${x + 3 * sign} ${end}`
      return { ...e, path, label: undefined }
    }
    const start = along(a) + direction * span(a)
    const end = along(b) - direction * (span(b) + 3)
    const y1 = across(a) + fromPort.offset, y2 = across(b) + toPort.offset
    let path = `M${point(start, y1)}`
    for (const bend of bends) {
      path += ` L${point(bend.x1, bend.y1)}`
      if (bend.y1 !== bend.y2) {
        path += ` C${point(bend.mid, bend.y1)} ${point(bend.mid, bend.y2)} ${point(bend.x2, bend.y2)}`
      }
    }
    path += ` L${point(end, y2)}`
    const label = !vertical && bends.length === 1 && Math.abs(y1 - y2) < 40 && Math.abs(end - start) > 125 && !g.hasEdge(to, from)
      ? { x: (start + end) / 2, y: (y1 + y2) / 2 - 19 } : undefined
    return { ...e, path, label }
  })
  return { nodes, edges, width: stacked ? 344 : width, height }
}

// Number lanes outwards from each side of the mobile stack. A lane can
// be reused after a route ends. Self loops reserve the right margin.
function stackLanes(links: { key: string; a: { i: number }; b: { i: number } }[], self: Set<string>) {
  const lanes = new Map<string, number>()
  const distance = (e: typeof links[number]) => Math.abs(e.a.i - e.b.i)
  const occupied = new Map<number, number>()
  const sorted = links.filter(e => distance(e) > 1).sort((a, b) => Math.min(a.a.i, a.b.i) - Math.min(b.a.i, b.b.i)
    || distance(b) - distance(a))
  for (const e of sorted) {
    const start = Math.min(e.a.i, e.b.i), end = Math.max(e.a.i, e.b.i)
    let lane = -1
    while ((occupied.get(lane) ?? -1) >= start) {
      lane = self.size ? lane - 1 : lane < 0 ? -lane : -lane - 1
    }
    lanes.set(e.key, lane)
    occupied.set(lane, end)
  }
  // Put the earliest links outside nested ones. Keep each bend within
  // the 51px margin, with space for the arrowhead at its inner end.
  const extent = Math.max(0, ...Array.from(lanes.values(), Math.abs))
  const gap = Math.min(7, 27 / Math.max(1, extent - 1))
  for (const [key, lane] of lanes) {
    lanes.set(key, Math.sign(lane) * (18 + (extent - Math.abs(lane)) * gap))
  }
  return lanes
}
