import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadModule } from './load-module.mjs'

const { filterLogs, countNewLogs, logLevel } = await loadModule('src/components/logFilter.ts')

const filter = { component: 'worker', traceId: 'abc', fromMs: null, toMs: null, level: 'ERROR', query: '' }
const line = (id, level = 'INFO', raw = {}) => ({
  id, timestampMs: id, level, message: 'line ' + id,
  raw: { stream: 'component', component: 'worker', traceId: 'abc', ...raw },
})
const ids = lines => Array.from(lines, l => l.id)

test('level links select a minimum severity and unknown values fall back to all logs', () => {
  const lines = [line(1), line(2, 'ERROR'), line(3, 'WARN'), line(4, null)]
  const select = level => ids(filterLogs(lines, { ...filter, level: logLevel(level) }, false).visible)
  assert.deepEqual(select('ERROR'), [2])
  assert.deepEqual(select('warn'), [2, 3])
  assert.deepEqual(select('invalid'), [1, 2, 3, 4])
  assert.deepEqual(select(null), [1, 2, 3, 4])
})

test('context expands only within the selected trace, time range and component', () => {
  const lines = [line(0), line(1), line(2, 'ERROR', { traceId: 'other' }), line(3, 'ERROR'),
    line(4, 'WARN', { component: 'router' }), line(5), line(6)]
  const result = filterLogs(lines, { ...filter, fromMs: 1, toMs: 5 }, true)
  assert.deepEqual(ids(result.all), [1, 3, 4, 5])
  assert.deepEqual(ids(result.visible), [1, 3, 5])
  assert.deepEqual(ids(result.hits), [3])
})

test('search context merges overlapping windows, counts gaps and retains the original matches', () => {
  const lines = Array.from({ length: 16 }, (_, i) => line(i))
  lines[1].source = 'Worker'
  lines[3].message = 'worker failed'
  lines[14].raw.spanId = 'worker'
  const result = filterLogs(lines, { ...filter, level: 'ALL', query: 'worker' }, true)
  assert.deepEqual(ids(result.visible), [0, 1, 2, 3, 4, 5, 6, 11, 12, 13, 14, 15])
  assert.deepEqual(ids(result.hits), [1, 3, 14])
  assert.deepEqual([...result.gaps], [[lines[11], 4]])
})

test('paused count tracks retained new matches even when the log buffer rolls over', () => {
  const snapshot = [line(1), line(2, 'ERROR')]
  const next = [line(3, 'ERROR'), line(4), line(5, 'ERROR', { traceId: 'other' })]
  assert.equal(countNewLogs(snapshot, snapshot, filter), 0)
  assert.equal(countNewLogs([snapshot[1], ...next], snapshot, filter), 1)
  assert.equal(countNewLogs(next, snapshot, filter), 1)
  assert.equal(countNewLogs(next, [], filter), 1)
})
