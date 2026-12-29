import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadModule } from './load-module.mjs'

const { applicationGraph } = await loadModule('src/components/overview/model.ts')
const { positionGraph } = await loadModule('src/components/overview/layout.ts')
const orders = 'https://orders.spin.internal'
const billing = 'https://billing.spin.internal'
const telemetry = 'http://telemetry.spin.internal'

// Four callers reach telemetry at different depths. The orders component
// also calls itself and exchanges requests with billing.
const graph = applicationGraph({
  triggers: [
    { type: 'http', component: 'api-router', route: '/api/...' },
    { type: 'http', component: 'telemetry', route: '/telemetry/...' },
  ],
  components: [
    { id: 'api-router', allowedOutboundHosts: [orders, telemetry] },
    { id: 'orders', allowedOutboundHosts: [orders, telemetry, billing, 'http://inventory.spin.internal'] },
    { id: 'billing', allowedOutboundHosts: [telemetry, orders] },
    { id: 'inventory' },
    { id: 'telemetry' },
  ],
}, true, false)

// Read the endpoints and controls emitted by the router. For a relative curve,
// all its controls are relative to the same point at the start of the command.
function pathPoints(path) {
  assert.match(path, /^M/)
  assert.doesNotMatch(path, /NaN|undefined|Infinity/)
  const points = []
  for (const [, op, args] of path.matchAll(/([MLHVQCTS])([^MLHVQCTS]*)/gi)) {
    const { x, y } = points.at(-1) ?? { x: 0, y: 0 }
    const relative = op === op.toLowerCase()
    const values = args.trim().split(/[\s,]+/).map(Number)
    if (op.toUpperCase() === 'H') values.push(relative ? 0 : y)
    if (op.toUpperCase() === 'V') values.unshift(relative ? 0 : x)
    for (let i = 0; i < values.length; i += 2) {
      points.push({ x: values[i] + (relative ? x : 0), y: values[i + 1] + (relative ? y : 0) })
    }
  }
  return points
}

function checkArrival(points, card, label) {
  const end = points.at(-1)
  const before = points.at(-2)
  const gapX = Math.abs(end.x - card.x) - card.width / 2
  const gapY = Math.abs(end.y - card.y) - card.height / 2
  const gap = Math.max(gapX, gapY)
  assert.ok(gap >= 0 && gap <= 8 && Math.min(gapX, gapY) < 0, label + ' must end just outside the destination')
  // SVG orients the arrowhead along the last segment. It must point into
  // the card, including for return calls and side entrances on mobile.
  const dx = end.x - before.x
  const dy = end.y - before.y
  const inward = gapX > gapY ? dx * Math.sign(card.x - end.x) : dy * Math.sign(card.y - end.y)
  assert.ok(inward > 0.9 * Math.hypot(dx, dy), label + ' must point into the card')
}

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y)

for (const [mode, vertical, compact] of [
  ['desktop', false, false], ['compact', false, true], ['stacked mobile', true, false],
]) {
  test(mode + ' keeps service calls distinct and directed into the right cards', () => {
    const { nodes, edges, width, height } = positionGraph(graph, vertical, compact)
    assert.equal(edges.length, graph.edges.length)
    assert.equal(edges.filter(e => e.to === 'component:telemetry').length, 4)
    assert.ok(Number.isFinite(width) && Number.isFinite(height))
    if (vertical) assert.equal(new Set(nodes.map(n => n.x)).size, 1, 'fixture should exercise the mobile stack')

    const routes = edges.map(edge => ({ ...edge, points: pathPoints(edge.path) }))
    for (const { from, to, points } of routes) {
      const label = from + ' → ' + to
      for (const p of points) {
        assert.ok(p.x >= 0 && p.x <= width && p.y >= 0 && p.y <= height,
          `${label} has point (${p.x}, ${p.y}) outside the ${width} × ${height} viewport`)
      }
      const end = points.at(-1)
      for (const other of routes) {
        if (other.from === from && other.to !== to) {
          assert.ok(distance(points[0], other.points[0]) >= 6, label + ' shares a departure with ' + other.to)
        }
        if (other.to === to && other.from !== from) {
          assert.ok(distance(end, other.points.at(-1)) >= 6, label + ' shares an arrowhead with ' + other.from)
        }
        if (from !== to && other.from === to && other.to === from) {
          assert.ok(distance(end, other.points[0]) >= 6, label + ' overlaps the return call')
        }
      }
      checkArrival(points, nodes.find(n => n.id === to), label)
    }
  })
}

// Sample a horizontal route at each integer x, including its cubic bends.
// Control points alone can misreport intersections when two turns are offset.
function sample(path) {
  const values = new Map()
  let x, y
  for (const [, op, args] of path.matchAll(/([MLC])([^MLC]+)/g)) {
    const p = args.trim().split(/\s+/).map(Number)
    const endX = p.at(-2), endY = p.at(-1)
    if (op === 'C') {
      const curve = (a, b, c, d, t) =>
        a * (1 - t) ** 3 + 3 * b * (1 - t) ** 2 * t + 3 * c * (1 - t) * t ** 2 + d * t ** 3
      for (let i = 0; i <= 256; i++) {
        const t = i / 256
        values.set(Math.round(curve(x, p[0], p[2], endX, t)), curve(y, p[1], p[3], endY, t))
      }
    } else if (op === 'L') {
      assert.equal(y, endY)
      for (let i = Math.min(x, endX); i <= Math.max(x, endX); i++) values.set(Math.round(i), y)
    }
    x = endX
    y = endY
  }
  assert.ok(values.size > 0)
  return values
}

test('long telemetry routes pass the order service without crossing its calls', () => {
  const model = 'http://127.0.0.1:8089'
  const app = {
    triggers: [
      { type: 'http', component: 'api-router', route: '/api/...' },
      { type: 'http', component: 'frontend', route: '/...' },
    ],
    components: [
      { id: 'orders', sqliteDatabases: ['default'],
        allowedOutboundHosts: [model, telemetry, 'http://inventory.spin.internal', billing, 'https://shipping.spin.internal'] },
      { id: 'api-router', allowedOutboundHosts: [orders, telemetry, model], sqliteDatabases: ['default'] },
      { id: 'billing', allowedOutboundHosts: [telemetry, 'http://tax.spin.internal', orders] },
      { id: 'frontend' }, { id: 'tax' }, { id: 'shipping' }, { id: 'inventory' }, { id: 'telemetry' },
    ],
  }
  const servicesOn = applicationGraph(app, true, false)
  const reordered = { nodes: [...servicesOn.nodes].reverse(), edges: [...servicesOn.edges].reverse() }
  for (const graph of [applicationGraph(app, false, false), servicesOn, reordered]) {
    for (const compact of [false, true]) {
      const { edges } = positionGraph(graph, false, compact)
      assert.equal(edges.length, graph.edges.length)
      assert.ok(edges.length >= 11)
      const routes = edges.map(e => ({ ...e, points: sample(e.path) }))
      for (const [i, a] of routes.entries()) {
        for (const b of routes.slice(i + 1)) {
          let order = 0
          for (const [x, y] of a.points) {
            if (!b.points.has(x)) continue
            const gap = y - b.points.get(x)
            order ||= Math.sign(gap)
            assert.ok(gap * order > 2, a.key + ' crosses or overlaps ' + b.key + ' at x=' + x)
          }
        }
      }
    }
  }
})

test('a shared service has room for a dozen distinct arrowheads', () => {
  const components = Array.from({ length: 12 }, (_, i) => ({ id: 'client-' + i, sqliteDatabases: ['shared'] }))
  const graph = applicationGraph({ components, triggers: [] }, true, false)
  const { edges } = positionGraph(graph, false)
  const arrivals = edges.map(e => pathPoints(e.path).at(-1).y).sort((a, b) => a - b)
  assert.equal(arrivals.length, 12)
  for (let i = 1; i < arrivals.length; i++) assert.ok(arrivals[i] - arrivals[i - 1] >= 10)
})

test('expanded trace activity reserves space for the rows and preserves arrow destinations', () => {
  const expanded = { ...graph, nodes: graph.nodes.map(n => n.name === 'orders' ? { ...n, hostRows: 6 } : n) }
  for (const [vertical, compact] of [[false, false], [false, true], [true, false]]) {
    const { nodes, edges } = positionGraph(expanded, vertical, compact)
    const owner = nodes.find(n => n.name === 'orders')
    assert.ok(owner.height >= 80 + 6 * 32)
    for (const card of nodes.filter(n => n !== owner)) {
      assert.ok(Math.abs(card.x - owner.x) >= (card.width + owner.width) / 2 ||
        Math.abs(card.y - owner.y) >= (card.height + owner.height) / 2, 'row overlaps ' + card.name)
    }
    for (const edge of edges) checkArrival(pathPoints(edge.path), nodes.find(n => n.id === edge.to), edge.to)
  }
})
