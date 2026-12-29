import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadModule } from './load-module.mjs'

const { agentSnapshot, formatBrief } = await loadModule('src/components/overview/context.ts')
const appContext = (...args) => formatBrief(agentSnapshot(...args))
const { activityView, record, seekCall, sourceName, CALL_LIMIT, filterCalls, linkedCall, nextTrace, startWindow, earlierTraces, trafficSpans, requestBranch } = await loadModule('src/components/overview/activity.ts')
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

test('the feed steps only while paused and cannot play even if all calls share a trace', () => {
  const rows = calls('entry', 'child').map(call => ({ ...call, traceId: 'one' }))
  const live = activityView(rows, null)
  assert.equal(live.canStep, false)
  assert.equal(live.playFrom, undefined)
  const paused = activityView(rows, record(rows, ''))
  assert.equal(paused.canStep, true)
  assert.equal(paused.playFrom, undefined)
  const previous = activityView(rows, seekCall(record(rows, ''), 0))
  assert.equal(previous.current.key, 'entry')
  assert.equal(previous.mode, 'paused')
  assert.equal(previous.playFrom, undefined)
})

test('an isolated trace starts at the beginning, resumes a selection and restarts at the end', () => {
  const rows = calls('first', 'second', 'last')
  const trace = activityView(rows, null, 'trace')
  assert.equal(trace.canStep, true)
  assert.equal(trace.playFrom, 0)
  const paused = record(rows, 'trace', 'second')
  assert.equal(activityView(rows, paused, 'trace').playFrom, 1)
  const finished = seekCall(paused, 2, true)
  assert.equal(activityView(rows, finished, 'trace').playFrom, 0)
  for (const short of [[], calls('only')]) {
    const view = activityView(short, null, 'trace')
    assert.equal(view.canStep, false)
    assert.equal(view.playFrom, undefined)
  }
})

test('playback ends on its last call and stays there until explicitly released', () => {
  const initial = calls('first', 'second', 'last')
  const first = seekCall(record(initial, 'trace'), 0, true)
  assert.equal(first.mode, 'playing')
  const paused = seekCall(first, 1)
  assert.equal(paused.mode, 'paused')
  const end = seekCall(paused, 2, true)
  assert.equal(end.mode, 'finished')
  const view = activityView(calls('later'), end, 'trace')
  assert.equal(view.live, false)
  assert.equal(view.current.key, 'last')
  assert.equal(view.unseen, 1)
  assert.equal(seekCall(end, -1).index, 0)
  assert.equal(seekCall(end, 50).index, 2)
})

test('the call window stays bounded and does not count existing older calls as new', () => {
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

test('isolating the next trace ignores new spans from an older trace, including a late parent', () => {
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

test('a fresh traffic window excludes late exports and delayed batches without affecting trace links', () => {
  const span = (traceId, ms) => ({ traceId, startTime: new Date(ms).toISOString() })
  const known = span('known', 140)
  const window = startWindow([known], 100)
  const fresh = span('fresh', 100)
  const service = span('fresh', 110)
  const spans = [known, span('known', 160), span('old', 130), fresh, service, span('old', 95)]
  assert.deepEqual(trafficSpans(spans, window, ''), [fresh, service])
  assert.equal(nextTrace(spans, earlierTraces(spans, window)), 'fresh')
  assert.deepEqual(trafficSpans(spans, window, 'old'), [spans[2], spans[5]])
  assert.equal(trafficSpans(spans, null, ''), spans)
  assert.deepEqual(trafficSpans(spans, startWindow(spans, 200), ''), [])
  assert.deepEqual([...window.known], ['known'])
})

test('entry selection includes just its descendants, even with multiple requests in one trace', () => {
  const entry = { traceId: 'a', key: 'a/1', source: 'trigger:http' }
  const child = { traceId: 'a', key: 'a/2', parentKey: entry.key, source: 'component:web' }
  const worker = { traceId: 'a', key: 'a/3', parentKey: child.key, source: 'component:db' }
  const second = { ...entry, key: 'a/4' }
  const detached = { traceId: 'a', key: 'a/6', chained: true }
  const calls = [worker, child, entry, second, { ...child, key: 'a/5', parentKey: second.key },
    detached, { ...child, key: 'b/2', traceId: 'b' }]
  assert.deepEqual(requestBranch(calls, [entry]), [entry, child, worker])
  assert.deepEqual(requestBranch(calls, [entry, child]), [entry, child])
  assert.deepEqual(requestBranch(calls, [detached]), [detached])
  assert.deepEqual(requestBranch(calls, []), [])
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

test('isolated playback traverses the whole trace while the visible rows stay bounded', () => {
  const rows = calls(...Array.from({ length: 155 }, (_, i) => String(i)))
  let snapshot = record(rows, 'trace')
  for (let i = 0; i < rows.length; i++) {
    const view = activityView(rows, snapshot, 'trace')
    snapshot = seekCall(snapshot, i === 0 ? view.playFrom - view.offset : view.position + 1, true, true)
    const next = activityView(rows, snapshot, 'trace')
    assert.equal(next.current.key, String(i))
    assert.equal(next.controlPosition, i)
    assert.equal(next.steps.length, CALL_LIMIT)
    assert.equal(next.ended, i === rows.length - 1)
    assert.equal(next.mode, next.ended ? 'finished' : 'playing')
  }
  for (let i = rows.length - 2; i >= 0; i--) {
    snapshot = seekCall(snapshot, snapshot.index - 1, false, true)
    assert.equal(snapshot.calls[snapshot.index].key, String(i))
  }
})
