import test from 'node:test'
import assert from 'node:assert/strict'
import { loadModule } from './load-module.mjs'

const { searchCommands } = await loadModule('src/components/commandSearch.ts')
const entries = [
  { category: 'page', label: 'Logs', description: 'Live component output' },
  { category: 'page', label: 'Traces' },
  { category: 'component', label: 'agent-worker', description: 'Private' },
  { category: 'component', label: 'agent', description: 'HTTP /...' },
  { category: 'variable', label: 'agent_worker_url' },
  { category: 'service', label: 'default', description: 'SQLite · agent-worker' },
  { category: 'action', label: 'agent-worker logs', intent: 'logs' },
  { category: 'action', label: 'Restart Spin' },
]
const labels = (query, scope = 'all') => searchCommands(entries, query, scope).map(item => item.label)

test('initial suggestions are safe navigation, commands are available by scope', () => {
  assert.deepEqual(labels(' '), ['Logs', 'Traces', 'agent-worker', 'agent'])
  assert.deepEqual(labels('', 'action'), ['agent-worker logs', 'Restart Spin'])
  assert.deepEqual(labels('restart'), ['Restart Spin'])
})

test('prioritize exact names, omit duplicate shortcuts, honor explicit scopes', () => {
  assert.deepEqual(labels(' AgEnt '), ['agent', 'agent-worker', 'agent_worker_url', 'default'])
  assert.deepEqual(labels('agent', 'service'), ['default'])
  assert.deepEqual(labels('agent', 'variable'), ['agent_worker_url'])
  assert.deepEqual(labels('agent', 'page'), [])
  assert.deepEqual(labels('worker url'), ['agent_worker_url'])
  assert.deepEqual(labels('logs worker'), ['agent-worker logs'])
  assert.deepEqual(labels('worker logs'), ['agent-worker logs'])
})

test('rank an exact variable name before partial names even in large applications', () => {
  const others = Array.from({ length: 250 }, (_, i) => ({
    category: 'variable', label: 'agent_worker_url_' + i,
  }))
  const results = searchCommands([...others, ...entries], 'agent_worker_url', 'all')
  assert.equal(results[0].label, 'agent_worker_url')
  assert.equal(results.length, 251)
})

test('exact trace aliases precede partial matches and description hits', () => {
  const trace = '0123456789abcdef0123456789abcdef'
  const open = { category: 'page', label: 'Open trace', alias: trace }
  assert.equal(searchCommands([
    { category: 'variable', label: trace + '_test' },
    { category: 'service', label: 'Example', description: trace },
    open,
  ], trace.toUpperCase(), 'all')[0], open)
})
