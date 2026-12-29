import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadModule } from './load-module.mjs'

const { agentSnapshot, formatBrief } = await loadModule('src/components/overview/context.ts')
const appContext = (...args) => formatBrief(agentSnapshot(...args))
const { activityView, record, seekCall, sourceName, CALL_LIMIT, filterCalls, linkedCall, nextTrace } = await loadModule('src/components/overview/activity.ts')
const { variableValue } = await loadModule('src/components/overview/model.ts')
const calls = (...keys) => keys.map(key => ({ key, component: 'checkout' }))

test('live view starts empty, follows the most recent start and exposes the caller', () => {
  const empty = activityView([], null)
  assert.equal(empty.live, true)
  assert.equal(empty.current, undefined)
  const live = activityView(calls('api', 'order', 'payment'), null)
  assert.equal(live.current.key, 'payment')
  assert.equal(sourceName('component:api'), 'api')
  assert.equal(sourceName('trigger:http'), 'HTTP')
  assert.equal(sourceName(), undefined)
})

test('paused calls and the map stay pinned when a parent arrives late', () => {
  const initial = calls('api', 'payment')
  const pause = record(initial, '')
  const update = calls('api', 'order', 'payment', 'payment2')
  const paused = activityView(update, pause)
  assert.equal(paused.mode, 'paused')
  assert.equal(paused.current.key, 'payment')
  assert.equal(paused.unseen, 2)
  assert.deepEqual(paused.mapCalls, initial)
  const live = activityView(update, null)
  assert.equal(live.current.key, 'payment2')
  assert.equal(live.unseen, 0)
})

test('replay ends on its last call and stays there until explicitly released', () => {
  const initial = calls('first', 'second', 'last')
  const first = seekCall(record(initial, 'trace'), 0, true)
  assert.equal(first.mode, 'playing')
  const paused = seekCall(first, 1)
  assert.equal(paused.mode, 'paused')
  const end = seekCall(paused, 2, true)
  assert.equal(end.mode, 'finished')
  const view = activityView(calls('later'), end)
  assert.equal(view.live, false)
  assert.equal(view.current.key, 'last')
  assert.equal(view.unseen, 1)
  assert.equal(seekCall(end, -1).index, 0)
  assert.equal(seekCall(end, 50).index, 2)
})

test('the replay window stays bounded and does not count existing older calls as new', () => {
  const traffic = calls(...Array.from({ length: 200 }, (_, i) => String(i)))
  const paused = record(traffic, '')
  assert.equal(paused.calls.length, CALL_LIMIT)
  assert.equal(paused.index, CALL_LIMIT - 1)
  assert.equal(activityView(traffic, paused).unseen, 0)
  const updated = [...traffic.slice(30), ...calls('new')]
  assert.equal(activityView(updated, paused).unseen, 1)
})

test('overview distinguishes public, empty, missing and secret variable values', () => {
  const vars = [
    { key: 'wait_ms', value: '600', secret: false },
    { key: 'zero', value: '0', secret: false },
    { key: 'empty', value: '', secret: false },
    { key: 'unset', secret: false },
    { key: 'token', value: 'private-test-value', secret: true },
  ]
  assert.deepEqual(vars.map(variableValue), ['600', '0', 'Empty string', 'Unset', 'Secret'])
  const summary = appContext({ name: 'demo', status: 'running', components: [], overviewVariables: vars }, [])
  assert.doesNotMatch(summary, /600|private-test-value/)
})

test('follow next trace ignores new spans from an older trace, including a late parent', () => {
  const prior = new Set(['old'])
  const calls = [
    { traceId: 'old', component: 'worker', operation: 'POST /work', failed: true },
    { traceId: 'other', component: 'health', operation: 'GET /health' },
    { traceId: 'new', component: 'worker', operation: 'POST /work', source: 'component:router', status: '503', failed: true },
  ]
  const matched = filterCalls(calls, 'POST  woRK', true)
  assert.equal(nextTrace(matched.slice(0, 1), prior), undefined)
  assert.equal(nextTrace(matched, prior), 'new')
  assert.deepEqual(filterCalls(calls, '503 router new', false), [calls[2]])
})

test('map links select the exact handler or direct request without guessing from a sibling', () => {
  const spans = [
    { spanId: 'root' }, { spanId: 'a', parentId: 'root' }, { spanId: 'b', parentId: 'a' },
    { spanId: 'request', parentId: 'a' }, { spanId: 'c', parentId: 'request' },
    { spanId: 'sibling', parentId: 'request' }, { spanId: 'variable', parentId: 'c' },
    { spanId: 'cycle', parentId: 'cycle' },
  ]
  const handlers = ['a', 'b', 'c'].map(spanId => ({ spanId }))
  for (const id of ['c', 'request', 'variable']) assert.equal(linkedCall(spans, handlers, id)?.spanId, 'c')
  assert.equal(linkedCall(spans, handlers, 'sibling')?.spanId, 'a')
  assert.equal(linkedCall(spans, handlers, 'root')?.spanId, 'a')
  assert.equal(linkedCall(spans, handlers, 'a')?.spanId, 'a')
  for (const id of ['cycle', 'evicted']) assert.equal(linkedCall(spans, handlers, id), undefined)
})

test('older links pin a window containing the requested call, without counting known calls as new', () => {
  const history = calls(...Array.from({ length: 240 }, (_, n) => 'call-' + n))
  for (const n of [0, 70, 239]) {
    const saved = record(history, 'trace', 'call-' + n)
    const view = activityView([...history, { key: 'later' }], saved)
    assert.equal(view.steps.length, 60)
    assert.equal(view.offset + view.position, n)
    assert.equal(view.current.key, 'call-' + n)
    assert.equal(view.unseen, 1)
  }
})
