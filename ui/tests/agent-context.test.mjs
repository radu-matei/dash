import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadModule } from './load-module.mjs'

const { agentSnapshot, formatBrief } = await loadModule('src/components/overview/context.ts')
const app = {
  name: 'store', status: 'running', components: [{ id: 'web' }, { id: 'worker' }],
  listenAddr: 'http://localhost:8089',
}
const origin = 'http://127.0.0.1:19409'

test('app context starts with API discovery and explains how to choose components and traces', () => {
  const snapshot = agentSnapshot(app, [], undefined, '', [], false, { origin })
  const brief = formatBrief(snapshot)
  const commands = snapshot.guide.commands.join('\n')
  assert.ok(brief.includes(commands))
  assert.ok(commands.startsWith("D='" + origin + "'"))
  assert.match(commands, /api\/app[\s\S]*component ID.*assign it to C[\s\S]*component=\$C/)
  assert.match(commands, /api\/traces[\s\S]*api\/hurl-tests[\s\S]*traceId.*assign it to T[\s\S]*--arg t "\$T"/)
  assert.match(commands, /status=="ERROR"/)
  assert.doesNotMatch(commands, /8089|\bPOST\b|--data\s|api\/vars/)
  assert.ok(brief.indexOf('/api/app') < brief.indexOf('Retained handlers'))
  assert.ok(Object.keys(snapshot).indexOf('guide') < Object.keys(snapshot).indexOf('components'))
  assert.doesNotMatch(brief, /Open in the dashboard|\/app\?|\/traces\?/)
})

test('scoped queries bind exact IDs while keeping raw trace content out of the brief', () => {
  const traceId = 'c'.repeat(32)
  const calls = Array.from({ length: 10 }, (_, n) => ({
    key: String(n), traceId, spanId: String(n + 1).padStart(16, '0'),
    component: 'worker', operation: 'GET /personal', duration: 1, failed: false,
  }))
  const snapshot = agentSnapshot(app, calls, calls[4], traceId, [], false, { origin })
  assert.equal(snapshot.trace.handlers.length, calls.length)
  assert.ok(snapshot.guide.commands.includes("C='worker'"))
  assert.ok(snapshot.guide.commands.includes("T='" + traceId + "'"))
  const brief = formatBrief(snapshot)
  assert.ok(brief.includes(calls[4].spanId))
  assert.doesNotMatch(brief, /Handler start order|personal/)
  assert.match(brief, /only when authorized/i)
})
