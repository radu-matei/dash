import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadModule } from './load-module.mjs'

const { keyPrefixes, visibleKeys, displayKey } = await loadModule('src/components/kv/keyList.ts')
const { sameBytes } = await loadModule('src/components/kv/kvUtils.ts')

test('a prefix narrows a flat store without combining different case or separators', () => {
  const keys = ['cart:123', 'cart', 'cart:ABC:09', 'Cart:abc', 'cart:def', 'cart/123', 'cart/abc', 'other:cart:122']
  assert.deepEqual(keyPrefixes(keys), [['cart:', 3], ['cart/', 2]])
  assert.deepEqual(visibleKeys(keys, 'cart:', 'aBc', false), ['cart:ABC:09'])
  assert.deepEqual(visibleKeys(keys, 'cart/', '', true), ['cart/abc', 'cart/123'])
  assert.equal(visibleKeys(keys, '', 'cart:', false).length, 5)
  assert.equal(keys[0], 'cart:123')
})

test('literal filters and visible labels preserve unusual key names', () => {
  assert.deepEqual(visibleKeys(['', 'abc', 'a+?%', '01'], '', '+?%', false), ['a+?%'])
  assert.equal(displayKey(''), '(empty key)')
  assert.equal(displayKey(' x\t'), '" x\\t"')
  assert.equal(displayKey('π:+#'), 'π:+#')
})

test('concurrent changes are detected without decoding or modifying bytes', () => {
  const bytes = (...xs) => Uint8Array.from(xs).buffer
  assert.ok(sameBytes(bytes(255, 0), bytes(255, 0)))
  assert.ok(sameBytes(bytes(), bytes()))
  assert.ok(!sameBytes(bytes(255), bytes(254)))
  assert.ok(!sameBytes(bytes(255), bytes(255, 0)))
})
