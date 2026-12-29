import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadModule } from './load-module.mjs'

const { agentSnapshot, formatBrief } = await loadModule('src/components/overview/context.ts')
const appContext = (...args) => formatBrief(agentSnapshot(...args))
const {
  applicationGraph, trafficGraph, connectionsFor, internalCallTargets, selectionParams, selectionFromParams,
  invocations, outboundHost, usesVariable,
} = await loadModule('src/components/overview/model.ts')
const { positionGraph } = await loadModule('src/components/overview/layout.ts')
const http = { type: 'http', component: 'web', route: '/...' }
const internal = { type: 'http', component: 'catalog', private: true }
const web = { id: 'web', triggers: [http], allowedOutboundHosts: ['http://catalog.spin.internal'] }
const catalog = {
  id: 'catalog', triggers: [internal], keyValueStores: ['default'], sqliteDatabases: ['default'],
  variables: { my_password: '{{ password }}' },
}
const service = {
  name: 'store', status: 'running', components: [web, catalog], triggers: [http, internal],
  variableKeys: ['password', 'unbound'],
}
const worker = {
  id: 'worker', sqliteDatabases: ['shared'],
  allowedOutboundHosts: ['http://worker.spin.internal'],
}
const mixed = {
  ...service,
  components: [
    { ...web, allowedOutboundHosts: ['http://*.spin.internal'] },
    catalog, worker, { id: 'queue' },
  ],
}

test('ordinary HTTP app and private service are usable with no telemetry', () => {
  const simple = applicationGraph({ ...service, components: [web], triggers: [http] }, true, false)
  assert.deepEqual(simple.edges, [{ from: 'trigger:http', to: 'component:web' }])
  const graph = applicationGraph(service, true, true)
  assert.deepEqual(graph.edges, [
    ...simple.edges, { from: 'component:web', to: 'component:catalog' },
    { from: 'component:catalog', to: 'kv:default' },
    { from: 'component:catalog', to: 'sqlite:default' },
    { from: 'component:catalog', to: 'variable:password' },
  ])
  assert.equal(graph.nodes.find(n => n.id === 'variable:unbound').detail, 'Unbound variable')
  assert.equal(graph.nodes.find(n => n.id === 'component:web').detail, 'Public HTTP')
  assert.equal(graph.nodes.find(n => n.id === 'component:catalog').detail, 'Private')
  assert.equal(applicationGraph(service, false, false).nodes.length, 3)
})

test('service chaining supports both Spin domains, broad grants and explicit self-calls', () => {
  const targets = host => internalCallTargets(host, mixed.components, 'web')
  for (const suffix of ['spin.internal', 'spin.alt']) {
    assert.deepEqual(targets('http://*.' + suffix + ':80'), ['catalog', 'worker', 'queue'])
    assert.deepEqual(targets('https://worker.' + suffix), ['worker'])
    assert.deepEqual(targets('https://web.' + suffix), ['web'])
    assert.deepEqual(targets('https://unknown.' + suffix), [])
  }
  assert.equal(targets('https://example.test'), null)
  const graph = applicationGraph(mixed, true, true)
  assert.ok(graph.edges.some(e => e.from === 'component:worker' && e.to === e.from))
  assert.ok(graph.nodes.some(n => n.id === 'sqlite:shared'))
  for (const { selection } of graph.nodes) {
    assert.deepEqual(selectionFromParams(new URLSearchParams(selectionParams(selection)), mixed), selection)
  }
  assert.equal(selectionFromParams(new URLSearchParams('component=missing'), mixed), null)
})

test('a shared service shows its resolved origin while links keep the manifest template', () => {
  const pattern = '{{ model_origin }}'
  const value = 'http://127.0.0.1:8089'
  const app = {
    ...service, variableKeys: ['model_origin'],
    overviewVariables: [{ key: 'model_origin', value, secret: false }],
    components: [web, worker].map(c => ({ ...c, allowedOutboundHosts: [pattern] })),
  }
  const graph = applicationGraph(app, true, false)
  const hosts = graph.nodes.filter(n => n.selection.kind === 'outbound-host')
  assert.equal(hosts.length, 1)
  assert.equal(hosts[0].name, value)
  assert.deepEqual(hosts[0].hostRefs, ['model_origin'])
  assert.equal(graph.edges.filter(e => e.to === hosts[0].id).length, 2)
  assert.deepEqual(selectionParams(hosts[0].selection), { select: 'host:' + pattern })
  assert.doesNotMatch(appContext(app, []), /127\.0\.0\.1|8089/)
  assert.equal(applicationGraph(app, false, false).nodes.some(n => n.name === value), false)
})

test('host templates resolve app variables once, including multiple references and internal services', () => {
  const vars = [{ key: 'host', value: 'catalog' }, { key: 'port', value: '8080' }]
  const pattern = 'https://{{host}}.spin.internal:{{ port }}'
  const c = { ...web, variables: { host: '{{ other }}' } }
  assert.equal(usesVariable(c, 'host'), false)
  assert.equal(outboundHost(pattern, vars).value, 'https://catalog.spin.internal:8080')
  assert.equal(outboundHost('{{host}}', [{ key: 'host', value: '{{other}}' }]).value, '{{other}}')
  const graph = applicationGraph({ ...service, overviewVariables: vars,
    components: [{ ...c, allowedOutboundHosts: [pattern] }, catalog] }, false, false)
  assert.ok(graph.edges.some(e => e.from === 'component:web' && e.to === 'component:catalog'))
})

test('secret, missing and optional hosts never produce a misleading partial URL', () => {
  const secret = { key: 'host', secret: true, value: 'sensitive.example' }
  const masked = outboundHost('https://{{host}}:{{port}}', [secret, { key: 'port', value: '9000' }])
  assert.equal(masked.label, 'Secret')
  assert.equal(masked.value, null)
  assert.doesNotMatch(JSON.stringify(masked), /sensitive|9000/)
  assert.equal(outboundHost('{{host}}').label, 'Unresolved')
  assert.equal(outboundHost('{{host}}', [{ key: 'host' }]).value, null)
  for (const prefix of ['', 'http://', 'https://']) {
    assert.equal(outboundHost(prefix + '{{host}}', [{ key: 'host', value: '' }]).label, 'No host')
  }
  assert.equal(outboundHost('https://api.example:8443').label, 'api.example:8443')
})

test('large grants stay inspectable and observed pairs are unique', () => {
  const components = [mixed.components[0], ...Array.from({ length: 20 }, (_, i) => ({ id: 'service-' + i }))]
  const graph = applicationGraph({ ...service, components }, true, false)
  assert.ok(graph.nodes.some(n => n.detail === 'Internal grant'))
  const call = { source: 'component:web', component: 'service-5' }
  assert.equal(trafficGraph(graph, [call, call]).edges.length, 1)
})

test('layouts keep disconnected workers, cycles and same-name resources in bounds', () => {
  for (const app of [service, mixed, { triggers: [], components: [worker, { id: 'other' }] },
    { ...service, components: [web, { ...catalog, allowedOutboundHosts: ['http://web.spin.internal'] }] }]) {
    const graph = applicationGraph(app, true, true)
    for (const [vertical, compact] of [[false, false], [true, false], [false, true]]) {
      const { nodes, edges, width, height } = positionGraph(graph, vertical, compact)
      assert.equal(nodes.length, graph.nodes.length)
      assert.equal(edges.length, graph.edges.length)
      for (const n of nodes) {
        assert.ok(n.x >= n.width / 2 && n.x + n.width / 2 <= width)
        assert.ok(n.y >= n.height / 2 && n.y + n.height / 2 <= height)
        for (const m of nodes) {
          if (m === n) continue
          assert.ok(Math.abs(n.y - m.y) >= (n.height + m.height) / 2 || Math.abs(n.x - m.x) >= (n.width + m.width) / 2)
        }
      }
      for (const e of edges) assert.doesNotMatch(e.path, /NaN|undefined/)
    }
  }
})

const traceId = 'a'.repeat(32)
const span = (n, name, attrs = {}) => ({
  traceId, name, attrs, status: 'OK', spanId: String(n).padStart(16, '0'),
  parentId: n > 1 ? String(n - 1).padStart(16, '0') : undefined, durationMs: n,
  startTime: '2026-01-01T00:00:00.00000000' + n + 'Z',
})
const events = [
  span(4, 'execute_wasm_component catalog'),
  span(3, 'outbound', {
    'http.request.method': 'GET', 'http.response.status_code': '503',
    'url.full': 'http://user:pass@catalog.spin.internal/items?private=yes#fragment',
  }),
  span(2, 'execute_wasm_component web'),
  span(1, 'http', { 'http.route': '/...', 'url.path': '/checkout?card=private', 'http.request.method': 'POST' }),
]
test('late spans restore a private connection without crossing trace boundaries', () => {
  const [orphan] = invocations([events[0], { ...events[1], traceId: 'other' }], service)
  assert.equal(orphan.source, undefined)
  assert.equal(orphan.failed, false)
  const [outer, inner] = invocations(events, service)
  assert.equal(outer.source, 'trigger:http')
  assert.equal(outer.operation, 'POST /checkout')
  assert.equal(outer.failed, false)
  assert.equal(inner.source, 'component:web')
  assert.equal(inner.operation, 'GET /items')
  assert.equal(inner.failed, true)
})

test('agent context contains correlation IDs without raw telemetry or configuration', () => {
  const calls = invocations([span(5, 'execute_wasm_component worker', { 'url.path': '/private' }), ...events], mixed)
  const summary = appContext(mixed, calls, calls.at(-1))
  assert.match(summary, /1 KV binding/)
  assert.match(summary, /1 SQLite binding/)
  assert.match(summary, /3 \(1 failed\)/)
  assert.ok(summary.includes(traceId) && summary.includes(calls.at(-1).spanId))
  assert.doesNotMatch(summary, /password|spin\.internal|checkout|items|private|fragment/)
})

test('brief and JSON share bounded evidence with no raw telemetry or unknown caller names', () => {
  const calls = Array.from({ length: 40 }, (_, i) => ({
    ...invocations(events, service)[1], key: String(i), spanId: String(i + 1).padStart(16, '0'),
    source: 'component:private-user', operation: 'GET /secret?sensitive=true',
  }))
  const report = agentSnapshot(service, calls, calls[13], traceId, events)
  assert.equal(report.trace.handlers.length, 24)
  assert.equal(report.trace.selectedSpanId, calls[13].spanId)
  assert.equal(report.trace.handlers[12].order, 14)
  assert.equal(report.trace.failedSpanCount, 1)
  assert.equal(report.trace.firstErrors[0].spanId, events[1].spanId)
  assert.equal(report.trace.responseMs, 1)
  assert.ok(report.trace.elapsedMs > 1)
  assert.doesNotMatch(JSON.stringify(report) + formatBrief(report), /private|sensitive|secret|fragment|items|checkout|internal/)
})

test('structure and traffic are independent, including missing spans and partial routes', () => {
  const all = applicationGraph(mixed, true, true)
  const calls = [
    {source: 'trigger:http', component: 'web'},
    {source: 'component:web', component: 'worker'},
    {source: 'component:worker', component: 'worker'},
  ]
  const path = trafficGraph(all, calls)
  assert.deepEqual(path.nodes.map(n => n.name), ['HTTP', 'web', 'worker'])
  assert.equal(path.edges.length, 3)
  assert.deepEqual(path, trafficGraph(all, [...calls].reverse()))
  assert.equal(trafficGraph(all, []).nodes.length, 0)
  const partial = trafficGraph(all, [{component: 'catalog', source:'component:gone'}])
  assert.deepEqual(partial.nodes.map(n => n.name), ['catalog'])
  assert.equal(partial.edges.length, 0)
  assert.deepEqual(connectionsFor(all, 'component:worker').nodes.map(n => n.name), ['HTTP', 'web', 'worker', 'shared'])
  assert.equal(connectionsFor(all, 'component:gone'), all)
  assert.ok(all.nodes.length > path.nodes.length)
})
