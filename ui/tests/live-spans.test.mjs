import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadModule } from './load-module.mjs'

const { subscribeSpans } = await loadModule('src/components/overview/useLiveSpans.ts')

function setup(t) {
  const sources = []
  const frames = new Map()
  class Source {
    static CLOSED = 2
    readyState = 1
    constructor(url) {
      assert.equal(url, '/api/traces/stream')
      sources.push(this)
    }
    send(spans, reset = false) {
      this.onmessage({ data: JSON.stringify({ spans, reset, limit: 3 }) })
    }
    close() { this.readyState = Source.CLOSED }
  }
  const fakes = {
    EventSource: Source,
    window: { clearTimeout, setTimeout },
    requestAnimationFrame: f => { frames.set(f, f); return f },
    cancelAnimationFrame: f => frames.delete(f),
  }
  for (const [k, v] of Object.entries(fakes)) {
    const saved = globalThis[k]
    globalThis[k] = v
    t.after(() => { if (saved == null) delete globalThis[k]; else globalThis[k] = saved })
  }
  return { sources, frames, render: () => { for (const f of [...frames.values()]) f() } }
}

test('live spans batch renders, trim to retention and replace on reconnect', t => {
  const { sources, frames, render } = setup(t)
  const updates = []
  const stop = subscribeSpans(state => updates.push(state))
  const source = sources[0]
  source.send([{ durationMs: 1 }, { durationMs: 2 }], true)
  source.send([{ durationMs: 0, durationNs: 12345 }])
  source.send([{ durationMs: 3 }])
  assert.equal(frames.size, 1)
  render()
  assert.equal(updates.length, 1)
  assert.deepEqual(updates[0].allSpans.map(s => s.durationMs), [2, 0.012345, 3])
  source.readyState = 0
  source.onerror()
  assert.match(updates.at(-1).error, /Reconnecting/)
  source.send([], true)
  render()
  assert.deepEqual(updates.at(-1), { allSpans: [], error: null, ready: true })
  stop()
})

test('StrictMode cleanup cancels scheduled renders and ignores stale callbacks', t => {
  const { sources, render } = setup(t)
  const stop = subscribeSpans(() => assert.fail('obsolete mount updated'))
  sources[0].send([], true)
  stop()
  const updates = []
  const unmount = subscribeSpans(state => updates.push(state))
  sources[0].send([{}])
  sources[0].onerror()
  sources[1].send([], true)
  render()
  assert.equal(updates.length, 1)
  assert.equal(sources[0].readyState, EventSource.CLOSED)
  unmount()
})

test('unsupported stream falls back to /api/traces, cancelling on unmount', async t => {
  const { sources } = setup(t)
  let signal
  t.mock.method(globalThis, 'fetch', async (path, opts) => {
    assert.equal(path, '/api/traces')
    signal = opts.signal
    return Response.json([{ durationNs: 10000, durationMs: 0 }])
  })
  let stop
  const result = await new Promise(resolve => {
    stop = subscribeSpans(resolve)
    sources[0].close()
    sources[0].onerror()
  })
  stop()
  assert.equal(result.allSpans[0].durationMs, 0.01)
  assert.equal(signal.aborted, true)
})
