import type dagre from '@dagrejs/dagre'

type OrderedNode = dagre.Node<{ rank: number; order: number }>

interface Slot {
  node: OrderedNode
  before: Slot[]
  after: Slot[]
  position: number
  affinity: number
}

type Hop = { from: Slot; to: Slot; node: OrderedNode }

// Each pair that swaps order between two columns crosses once. Connections
// sharing either end can be separated at the card and don't count.
function crossings(gaps: Hop[][]) {
  let total = 0
  for (const gap of gaps) {
    for (let i = 0; i < gap.length; i++) {
      const { from, to } = gap[i]
      for (let j = 0; j < i; j++) {
        const other = gap[j]
        if ((from.position - other.from.position) * (to.position - other.to.position) < 0) total++
      }
    }
  }
  return total
}

function mean(items: Slot[], fallback: number) {
  return items.length ? items.reduce((sum, item) => sum + item.position, 0) / items.length : fallback
}

// Dagre places an intermediate point halfway between each pair of columns.
// Our curves skip these points. Optimize the order at the actual columns,
// including the slots through which longer edges pass, before Dagre spaces
// the cards. Retain its initial layout if we can't remove a crossing.
export const orderMap: NonNullable<dagre.LayoutConfig['customOrder']> = (graph, order) => {
  order(graph, {})
  const ranks: Slot[][] = []
  const gaps: Hop[][] = []
  const slots = new Map<string, Slot>()
  const midpoints: string[] = []
  for (const id of graph.nodes()) {
    const node = graph.node(id) as OrderedNode
    if (node.rank % 2) {
      midpoints.push(id)
      continue
    }
    const slot = { node, before: [], after: [], position: node.order, affinity: 0 }
    slots.set(id, slot)
    const rank = ranks[node.rank / 2] ??= []
    rank.push(slot)
  }
  for (const id of midpoints) {
    const node = graph.node(id) as OrderedNode
    const incoming = graph.predecessors(id), outgoing = graph.successors(id)
    if (incoming?.length !== 1 || outgoing?.length !== 1) return
    const from = slots.get(incoming[0]), to = slots.get(outgoing[0])
    if (!from || !to) return
    from.after.push(to)
    to.before.push(from)
    const gap = gaps[(node.rank - 1) / 2] ??= []
    gap.push({ from, to, node })
    // Bound the extra work on very large manifests.
    if (gap.length > 256) return
  }
  let best = crossings(gaps)
  if (!best) return
  for (const rank of ranks) rank.sort((a, b) => a.position - b.position)

  // A fan-out leaves many cards tied at their caller's position. Look one
  // column ahead: keep siblings that converge on a shared target together.
  for (let pass = 0; pass < 4 && best; pass++) {
    const forward = pass % 2 === 0
    const near = forward ? 'before' : 'after'
    const far = forward ? 'after' : 'before'
    for (const rank of forward ? ranks : [...ranks].reverse()) {
      for (const item of rank) item.position = mean(item[near], item.position)
      for (const item of rank) {
        const next = item[far]
        item.affinity = next.length
          ? next.reduce((sum, n) => sum + mean(n[near], item.position), 0) / next.length
          : item.position
      }
      // Start tied siblings with the leaves together and the busiest branch
      // on the outside. Later sweeps preserve ties resolved from the far side.
      rank.sort((a, b) => a.position - b.position || a.affinity - b.affinity
        || (pass === 0 ? a.after.length - b.after.length : 0))
      rank.forEach((item, index) => { item.position = index })
    }
    const score = crossings(gaps)
    if (score < best) {
      best = score
      for (const slot of slots.values()) slot.node.order = slot.position
      for (const gap of gaps) {
        gap.sort((a, b) => a.from.position - b.from.position || a.to.position - b.to.position)
        gap.forEach((hop, index) => { hop.node.order = index })
      }
    }
  }
}
