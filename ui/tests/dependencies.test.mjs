import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadModule } from './load-module.mjs'

const { applicationGraph, connectionsFor, trafficGraph } = await loadModule('src/components/overview/model.ts')
const { positionGraph } = await loadModule('src/components/overview/layout.ts')
const { dependencyInfo, consumers } = await loadModule('src/components/overview/dependencies.ts')

const http = { type: 'http', component: 'checkout', route: '/...' }
const pricing = { name: 'shop:cart/pricing', component: 'pricing' }
const checkout = { id: 'checkout', triggers: [http], dependencies: [pricing] }
const app = { triggers: [http], components: [checkout, { id: 'pricing' }] }

test('a triggerless provider is connected even with Services off, without inventing calls', () => {
  const graph = applicationGraph(app, false, false)
  const edge = { from: 'component:checkout', to: 'component:pricing', imports: [pricing.name] }
  assert.equal(graph.nodes.find(n => n.name === 'pricing').detail, 'Wasm dependency')
  assert.deepEqual(consumers(app.components, 'pricing'), [{ component: 'checkout', name: pricing.name }])
  assert.deepEqual(graph.edges[1], edge)
  for (const id of [edge.from, edge.to]) assert.deepEqual(connectionsFor(graph, id), graph)
  for (const vertical of [false, true]) {
    assert.deepEqual(positionGraph(graph, vertical).edges.find(e => e.to === edge.to).imports, edge.imports)
  }
  const traffic = trafficGraph(graph, [{ component: 'checkout', source: 'trigger:http' }])
  assert.deepEqual(traffic.edges, [graph.edges[0]])
  assert.equal(traffic.nodes.some(n => n.name === 'pricing'), false)
})

test('multiple imports from one provider share a single edge', () => {
  const components = [{ ...checkout, dependencies: [pricing, { ...pricing, name: 'shop:cart/tax' }] }, { id: 'pricing' }]
  const graph = applicationGraph({ ...app, components }, true, true)
  assert.equal(graph.edges.length, 2)
  assert.deepEqual(graph.edges[1].imports, [pricing.name, 'shop:cart/tax'])
})

test('non-component imports and unresolved references stay inspectable from the parent', () => {
  const dependencies = [
    { name: 'tax', path: './tax.wasm', inherit: ['allowed_outbound_hosts'] },
    { name: 'ns:util@1.2.0', package: 'ns:util', version: '1', inheritAll: true },
    { name: 'ns:cart/exchange', url: 'https://example.test/a.wasm', export: 'ns:util/fx' },
    { name: 'missing', component: 'other' },
  ]
  const graph = applicationGraph({ ...app, components: [{ ...checkout, dependencies }] }, false, false)
  const deps = graph.nodes.filter(n => n.selection.kind === 'dependency')
  assert.deepEqual(deps.map(n => n.detail), ['Local file', 'Package', 'URL', 'Missing component'])
  assert.ok(deps.every(n => n.selection.componentId === 'checkout'))
  const details = dependencies.map(dependencyInfo)
  assert.deepEqual(details.map(d => d.exported), ['tax', 'Matching interfaces', 'ns:util/fx', 'missing'])
  assert.deepEqual(details.map(d => d.inherits), ['allowed_outbound_hosts', 'All parent configuration', 'None', 'None'])
})
