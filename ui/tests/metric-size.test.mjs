import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadModule } from './load-module.mjs'

const { sizeView, filterComponents, share, amount, total } = await loadModule('src/components/metrics/size.ts')
const empty = { wasmBytes: 0, wasmCount: 0, fileCount: 0, fileBytes: 0, sharedBytes: 0, incomplete: false }

test('ranking counts shared sources once globally and shows dependencies in the consuming component', () => {
  const app = {
    ...empty, wasmBytes: 500, wasmCount: 2, sharedBytes: 200,
    fileCount: 22, fileBytes: 500, largestFiles: [{ name: '/a', bytes: 420, components: ['api'] }],
    components: [
      { ...empty, component: 'lib', wasmBytes: 200, wasmCount: 1, sharedBytes: 200 },
      { ...empty, component: 'api', wasmBytes: 500, wasmCount: 2, sharedBytes: 200, fileBytes: 500, fileCount: 22 },
    ],
    binaries: [
      { name: 'lib.wasm', bytes: 200, uses: [{ component: 'lib' }, { component: 'api', dependency: 'example:lib' }] },
      { name: 'api.wasm', bytes: 300, uses: [{ component: 'api' }] },
    ],
  }
  const whole = sizeView(app)
  assert.equal(total(whole.size), 1000)
  assert.deepEqual(whole.components.map(c => c.component), ['api', 'lib'])
  assert.deepEqual(whole.binaries.map(b => b.name), ['api.wasm', 'lib.wasm'])
  const matches = term => filterComponents(whole.components, term).map(c => c.component)
  assert.deepEqual(matches('LIB.WASM'), ['api', 'lib'])
  assert.deepEqual(matches('example:lib'), ['api'])
  assert.deepEqual(matches('api.wasm'), ['api'])
  assert.deepEqual(matches('unknown'), [])
  assert.equal(whole.otherBytes, 80)
  assert.equal(whole.otherCount, 21)
  assert.equal(sizeView(app, 'api').binaries.length, 2)
  const lib = sizeView(app, 'lib')
  assert.equal(lib.binaries.length, 1)
  assert.equal(lib.binaries[0].name, 'lib.wasm')
  assert.equal(lib.otherBytes, 0)
  assert.equal(share(total(lib.size), total(app)), '20%')
})

test('incomplete scopes distinguish missing sources from measured empty files', () => {
  const app = { ...empty, incomplete: true, fileCount: 1,
    components: [{ ...empty, component: 'missing', incomplete: true }, { ...empty, component: 'empty', fileCount: 1 }],
    unavailable: [{ component: 'missing', source: 'lib.wasm', reason: 'Binary missing or unreadable' }],
  }
  assert.equal(amount(sizeView(app, 'empty').size), '0 B')
  assert.equal(amount(sizeView(app, 'missing').size), '—')
  assert.equal(sizeView(app, 'empty').missing.length, 0)
  assert.equal(sizeView(app, 'missing').missing.length, 1)
  assert.equal(share(0, 0), '—')
  assert.equal(share(1, 100000), '<0.1%')
  assert.equal(share(99999, 100000), '>99.9%')
})
