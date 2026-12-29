import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadModule } from './load-module.mjs'

const { anchoredZoom, panMargin, pinch, wheelScale } = await loadModule('src/components/diagram/geometry.ts')

test('zoom keeps the cursor on the same point after scroll, scale and centering', () => {
  const view = { scale: 1.5, origin: { x: -350, y: 80 } }
  const pointer = { x: 100, y: 200 }
  const next = anchoredZoom(view, 2, pointer)
  assert.deepEqual(next.origin, { x: -500, y: 40 })
  assert.deepEqual(anchoredZoom(next, 1.5, pointer), view)
})

test('drag and moving pinch midpoint preserve the position under the fingers', () => {
  const start = { scale: 0.75, origin: { x: -10, y: 20 } }
  const a = pinch({ x: 30, y: 20 }, { x: 50, y: 20 })
  const b = pinch({ x: 50, y: 35 }, { x: 90, y: 35 })
  const zoom = anchoredZoom(start, start.scale * b.distance / a.distance, a.center, b.center)
  assert.deepEqual(zoom, { scale: 1.5, origin: { x: -30, y: 35 } })
  assert.deepEqual(anchoredZoom(start, 0.75, a.center, b.center).origin, { x: 20, y: 35 })
})

test('pan limits keep the drawing reachable for both fitted and oversized content', () => {
  for (const [extent, size] of [[1200, 40], [200, 200], [90, 3000], [600, 4000]]) {
    const padding = panMargin(extent, size)
    assert.ok(padding < extent)
    assert.ok(2 * padding + size > extent)
    assert.ok(extent - padding >= Math.min(92, size / 2, extent / 2))
  }
})

test('wheel scales are reversible and normalized for line and pixel input', () => {
  assert.equal(wheelScale(1, 1, false), wheelScale(16, 0, false))
  assert.ok(wheelScale(-15, 0, true) > 1)
  assert.ok(Math.abs(wheelScale(15, 0, true) * wheelScale(-15, 0, true) - 1) < 1e-10)
  assert.ok(wheelScale(-5000, 0, false) < 2)
})
