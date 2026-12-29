import dagre from '@dagrejs/dagre'
import type { SQLiteTableInfo } from '../../api/client'

export const HEADER = 40
export const ROW = 26
const GAP = 24
const CHANNEL = 84

// SQLite folds only ASCII letters in identifiers. Use numeric graph IDs so
// quoted names, including "__proto__", never become graph object keys.
const fold = (s: string) => s.replace(/[A-Z]/g, c => c.toLowerCase())

export function schemaModel(tables: SQLiteTableInfo[]) {
  const names = new Map(tables.map((t, i) => [fold(t.name), i]))
  const columns = tables.map(t => new Map(t.columns?.map((c, i) => [fold(c.name), i])))
  const keys = tables.flatMap((t, source) => (t.foreignKeys ?? []).map(fk => {
    const target = names.get(fold(fk.table))
    const pairs = fk.columns.map(({ from, to }) => ({
      from, to,
      start: columns[source].get(fold(from)),
      end: target === undefined || to === undefined ? undefined : columns[target].get(fold(to)),
    }))
    const label = `${t.name} (${pairs.map(p => p.from).join(', ')}) → ${fk.table} (${pairs.map(p => p.to ?? 'primary key').join(', ')})`
    return { source, target, pairs, label }
  }))
  return { tables, keys }
}

type Model = ReturnType<typeof schemaModel>
type Box = { id: number; left: number; top: number; width: number; height: number }
type Point = { x: number; y: number }
const port = (b: Box, row?: number) => b.top + (row === undefined ? HEADER / 2 : HEADER + (row + 0.5) * ROW + 2)

// Ports land on the two declared columns, including individual columns of
// composite keys. Long edges follow Dagre's route around intermediate tables.
function connector(a: Box, b: Box, start: number, end: number, lane: number, route: Point[]) {
  const direction = Math.sign(b.left - a.left)
  const x = a.left + (direction > 0 ? a.width : 0)
  const to = b.left + (direction < 0 ? b.width : 0) - direction * 2
  const head = `M${x} ${start}`
  if (!direction) {
    const rail = x - 14 - (lane % 5) * 5
    if (start === end) return `${head} C${rail - 14} ${start - 32} ${rail - 14} ${end + 32} ${to - 2} ${end}`
    const r = Math.sign(end - start) * 7
    return `${head} H${rail + 7} Q${rail} ${start} ${rail} ${start + r} V${end - r} Q${rail} ${end} ${rail + 7} ${end} H${to - 2}`
  }
  if (route.length > 3) {
    const points = route.slice(1, -1)
    return `${head} H${points[0].x} ${points.map(p => 'L' + p.x + ' ' + p.y).join(' ')} V${end} H${to}`
  }
  const bend = direction * (CHANNEL / 2 + (lane % 3 - 1) * 8)
  return `${head} C${x + bend} ${start} ${to - bend} ${end} ${to} ${end}`
}

export function layoutSchema({ tables, keys }: Model, width: number, focus = -1) {
  const adjacent = keys.filter(k => k.source === focus || k.target === focus)
  const visible = new Set([focus, ...adjacent.flatMap(k => [k.source, k.target])])
  const nodes = tables.flatMap((_, id) => focus === -1 || visible.has(id) ? [id] : [])
  const links = focus === -1 ? keys : adjacent
  const narrow = width < 610
  const boxWidth = narrow ? Math.min(256, Math.max(184, width - 72)) : width < 960 ? 232 : 252
  const boxes = new Map<number, Box>()
  const graph = new dagre.graphlib.Graph()
  const selfLinks = new Set<number>()
  for (const id of nodes) {
    const height = HEADER + Math.max(1, tables[id].columns?.length ?? 0) * ROW + 8
    boxes.set(id, { id, width: boxWidth, height, left: 0, top: 0 })
    graph.setNode(String(id), {})
  }
  for (const { source, target, pairs } of links) {
    if (target === source) selfLinks.add(source)
    else if (target !== undefined) {
      const first = graph.edge(String(source), String(target))?.row ?? Infinity
      graph.setEdge(String(source), String(target), { row: Math.min(first, pairs[0]?.start ?? Infinity) })
    }
  }

  // Pack independent groups side by side. Isolated tables get the same
  // readable grid as an entire database without declared relationships.
  const groups = dagre.graphlib.alg.components(graph).sort((a, b) => b.length - a.length)
  const routes = new Map<string, Point[]>()
  let x = 0, y = GAP, rowHeight = 0, right = 0
  for (const group of groups) {
    // Phones and very large connected schemas use a linear layout with
    // left-side rails, avoiding both miniature text and expensive ranking.
    const stacked = narrow || group.length > 50 || group.length === 1
    const self = group.some(id => selfLinks.has(Number(id)))
    const pad = (stacked && group.length > 1) || self ? 44 : GAP
    let groupWidth = boxWidth
    let groupHeight = 0
    const g = new dagre.graphlib.Graph()
    if (!stacked) {
      g.setGraph({ rankdir: 'LR', ranksep: CHANNEL, nodesep: GAP })
      g.setDefaultEdgeLabel(() => ({}))
      for (const id of group) {
        const { width, height } = boxes.get(Number(id))!
        g.setNode(id, { width, height })
        for (const next of graph.successors(id) || []) g.setEdge(id, next)
      }
      dagre.layout(g)
      // A junction table often has several independent parent tables. Dagre
      // knows the table positions but not the row ports. Order these leaves
      // by the referring columns to avoid crossing two simple relationships.
      const root = group.find(id => g.outEdges(id)?.length === group.length - 1)
      if (root && group.length > 2 && g.edgeCount() === group.length - 1) {
        const leaves = group.filter(id => id !== root)
        leaves.sort((a, b) => graph.edge(root, a).row - graph.edge(root, b).row)
        let top = 0
        for (const leaf of leaves) {
          const node = g.node(leaf)
          node.y = top + node.height / 2
          top += node.height + GAP
        }
      }
      groupWidth = g.graph().width!
      groupHeight = g.graph().height!
    }
    if (x && x + pad + groupWidth + GAP > width) {
      x = 0
      y += rowHeight + GAP
      rowHeight = 0
    }
    x += pad
    for (const id of group) {
      const box = boxes.get(Number(id))!
      if (stacked) {
        box.left = x
        box.top = y + groupHeight
        groupHeight += box.height + GAP
      } else {
        const pos = g.node(id)
        box.left = x + pos.x - box.width / 2
        box.top = y + pos.y - box.height / 2
      }
    }
    for (const edge of g.edges()) {
      routes.set(edge.v + '-' + edge.w, g.edge(edge).points.map(p => ({ x: x + p.x, y: y + p.y })))
    }
    x += groupWidth
    right = Math.max(right, x)
    rowHeight = Math.max(rowHeight, stacked ? groupHeight - GAP : groupHeight)
  }
  const edges = links.flatMap((key, i) => {
    if (key.target === undefined) return []
    const a = boxes.get(key.source)!
    const b = boxes.get(key.target)!
    const route = routes.get(a.id + '-' + b.id) ?? []
    return key.pairs.map(({ start, end }, j) => ({
      key, path: connector(a, b, port(a, start), port(b, end), i + j, route),
    }))
  })
  return { boxes: [...boxes.values()], links, edges, width: right + GAP, height: y + rowHeight + GAP }
}

export function tableDDL(name: string) {
  return `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = '${name.replace(/'/g, "''")}'`
}
