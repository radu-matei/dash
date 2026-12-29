import test from 'node:test'
import assert from 'node:assert/strict'
import { loadModule } from './load-module.mjs'

const { browserAppUrl } = await loadModule('src/store/appUrl.ts')

test('open wildcard listeners on the dashboard host at the guest port', () => {
  assert.equal(browserAppUrl('http://0.0.0.0:3000', 'studio'), 'http://studio:3000')
  assert.equal(browserAppUrl('https://[::]:8443', '[fd00::1]'), 'https://[fd00::1]:8443')
  assert.equal(browserAppUrl('http://0.0.0.0:3000', '127.0.0.1'), 'http://127.0.0.1:3000')
})

test('preserve explicit listeners and missing addresses', () => {
  for (const address of [undefined, 'http://127.0.0.1:3000', 'http://localhost:3000', 'http://0.0.0.0.example:80', 'https://example.org']) {
    assert.equal(browserAppUrl(address, 'studio'), address)
  }
})
