import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { loadModule } from './load-module.mjs'

const { ApplicationTargets, ComponentTargets } = await loadModule('src/components/overview/Targets.tsx')
const { targetName, targetDetails } = await loadModule('src/components/overview/targetView.ts')
const catalogue = value => ({ kind: 'catalogue', value, source: 'missing' })
const target = {
  ...catalogue('akamai-functions'), source: 'snapshot', revision: 'abcdef012345',
  definition: {
    triggers: [{ type: 'http', worlds: ['akamai:functions/http-trigger@1.2.0'], capabilities: ['local_service_chaining'] }],
    configuration: { keyValueStores: ['default'], sqliteDatabases: [], aiModels: [] },
  },
}
const app = {
  targets: [target], triggers: [{ type: 'http' }],
  components: [
    { id: 'api', keyValueStores: ['default'], sqliteDatabases: ['orders'] },
    { id: 'custom', targets: [catalogue('spin-up:3.6')], aiModels: ['embedding'] },
    { id: 'skipped', targets: [], sqliteDatabases: ['internal'] },
  ],
}

test('show catalogue products by actual reference and retain generic IDs', () => {
  assert.equal(targetName(catalogue('spin-up:3.6')), 'Spin up 3.6')
  assert.equal(targetName(catalogue('containerd-shim-spin@0.28.0')), 'SpinKube 0.28.0')
  assert.equal(targetName(target), 'Akamai Functions')
  assert.equal(targetName(catalogue('spinkube:0.4')), 'spinkube:0.4')
  assert.equal(targetName(catalogue('team@1.0')), 'team@1.0')
  assert.equal(targetName({ kind: 'path', value: 'akamai-functions' }), 'akamai-functions')
})

test('apply explicit empty restrictions and respect fallback trigger rules', () => {
  const local = { ...app, triggers: [{ type: 'redis' }, { type: 'redis' }] }
  const component = { id: 'worker', sqliteDatabases: ['orders'], keyValueStores: ['default', 'sessions'] }
  const details = targetDetails(target, local, [component])
  assert.deepEqual(details.limits, ['Key-value stores limited to default', 'SQLite databases disallowed', 'AI models disallowed'])
  assert.deepEqual(details.differences, [
    'This target excludes the redis trigger.',
    'worker requests the excluded key-value store “sessions”.',
    'worker requests the excluded SQLite database “orders”.',
  ])
  const other = { definition: { triggers: [], defaultWorlds: [] } }
  assert.deepEqual(targetDetails(other, local, [component]), { limits: [], differences: [] })
  assert.deepEqual(targetDetails(catalogue('unresolved'), local, [component]), { limits: [], differences: [] })
})

test('overview compares inherited components only and shows snapshot provenance', () => {
  const html = renderToStaticMarkup(createElement(ApplicationTargets, { app }))
  assert.match(html, /Akamai Functions/)
  assert.match(html, /Catalogue snapshot/)
  assert.match(html, /abcdef01/)
  assert.match(html, /api requests the excluded SQLite database/)
  assert.match(html, /local service chaining/)
  assert.match(html, /Spin up 3.6/)
  assert.doesNotMatch(html, /custom requests|skipped requests|internal|embedding/)
  assert.equal(renderToStaticMarkup(createElement(ApplicationTargets, { app: { components: [] } })), '')
})

test('component view preserves empty overrides and inapplicable defaults', () => {
  const html = renderToStaticMarkup(createElement(ComponentTargets, { app, component: app.components[2] }))
  assert.match(html, /empty targets list disables/)
  assert.doesNotMatch(html, /requests the excluded/)
  const inherited = renderToStaticMarkup(createElement(ComponentTargets, { app, component: app.components[0] }))
  assert.match(inherited, /Inherited from application/)
  assert.match(inherited, /api requests the excluded/)
})


test('show override warnings and trigger fallbacks before expanding a definition', () => {
  const component = {
    id: 'pricing', keyValueStores: ['default'],
    targets: [{
      kind: 'path', value: 'pricing-host.toml', source: 'local',
      definition: {
        triggers: [{ type: 'http', worlds: [] }], defaultWorlds: [],
        configuration: { keyValueStores: ['prices'] },
      },
    }],
  }
  const html = renderToStaticMarkup(createElement(ApplicationTargets, { app: { ...app, targets: [], components: [component] } }))
  const summary = html.split('<summary')[1].split('</summary>')[0]
  assert.match(summary, /Local file/)
  assert.match(summary, /http · default for other triggers/)
  assert.match(summary, /pricing requests the excluded key-value store “default”/)
})
