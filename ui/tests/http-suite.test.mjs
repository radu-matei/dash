import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadModule } from './load-module.mjs'

const { status, rememberRun, selectTests, relatedLink, testLink, variableProblem, sensitive, references, requestInfo } =
  await loadModule('src/components/http-testing/suite.ts')

test('a filtered rerun targets only the matching failures on the current source', () => {
  const failed = { startTimeMs: 1500, success: false }
  const files = [
    { path: 'cart/checkout.hurl', lastRun: failed, modifiedAtMs: 1500 },
    { path: 'cart/saved.hurl', lastRun: failed, modifiedAtMs: 1501 },
    { path: 'cart/aborted.hurl', lastRun: { ...failed, cancelled: true } },
    { path: 'cart/new.hurl' },
    { path: 'cart/smoke.hurl', lastRun: { ...failed, success: true } },
    { path: 'articles/checkout.hurl', lastRun: failed },
  ]
  assert.deepEqual(files.map(status), ['failed', 'changed', 'cancelled', 'idle', 'passed', 'failed'])
  assert.deepEqual(selectTests(files, 'failed', ' CART/ '), [files[0]])
  assert.deepEqual(selectTests(files, 'all', 'checkout'), [files[0], files[5]])
})

test('links identify the run even for nested files and traces without a time window', () => {
  const run = { file: 'tests/cart & guest/a+b.hurl', startTimeMs: 2000, endTimeMs: 4000, traceId: 'abc' }
  const params = url => new URL(url, 'http://localhost').searchParams
  assert.deepEqual(Object.fromEntries(params(testLink(run.file, 'r1'))), { file: run.file, run: 'r1' })
  assert.deepEqual(Object.fromEntries(params(relatedLink('traces', run))), { label: run.file, trace: 'abc', only: '1', live: '1' })
  assert.deepEqual(Object.fromEntries(params(relatedLink('logs', run))), { label: run.file, trace: 'abc' })
  assert.deepEqual(Object.fromEntries(params(relatedLink('logs', { ...run, traceId: '' }))), { label: run.file, from: '1000', to: '5000' })
})

test('trace coverage and suggested inputs span multiple requests and ignore local values', () => {
  const source = [
    '# GET {{ignored}}', 'GET {{base_url}}/{{run_id}}', 'Traceparent: {{ traceparent }}',
    '[Options]', 'variable: page=1', 'HTTP 200', '[Captures]', 'id: jsonpath "$.id"', '',
    'POST {{base_url}}/{{id}}?page={{page}}', 'region: {{ region }}', 'x-name: {{user-name}}', 'HTTP 201',
  ].join('\r\n')
  assert.deepEqual(references(source), ['region', 'user-name'])
  assert.deepEqual(requestInfo(source), { count: 2, traced: 1 })
  assert.deepEqual(requestInfo('# title'), { count: 0, traced: 0 })
})

test('test variables protect reserved names and private inputs', () => {
  for (const key of ['run_id', 'base_url', 'traceparent']) assert.match(variableProblem([{ key }]), /automatically/)
  assert.match(variableProblem([{ key: 'name' }, { key: 'name' }]), /Duplicate/)
  assert.equal(variableProblem([{ key: 'my-name_2' }]), '')
  assert.ok(sensitive({ key: 'client' }, [{ key: 'client', secret: true }]))
  assert.ok(sensitive({ key: 'api-key' }, []))
  assert.ok(sensitive({ key: 'custom', private: true }, []))
  assert.equal(sensitive({ key: 'region' }, []), false)
})

test('the first rerun keeps the previously displayed result and subsequent runs retain local details', () => {
  const run = n => ({ result: { file: 'flow.hurl', runId: String(n), endTimeMs: n, output: 'full' }, variables: [] })
  const before = run(1).result
  const first = rememberRun([], run(2), before)
  const second = rememberRun(first, run(3), { ...run(2).result, output: '' })
  assert.deepEqual(second, [run(3), run(2), run(1)])
  assert.equal(rememberRun(Array.from({ length: 100 }, (_, i) => run(100 - i)), run(101)).length, 100)
})
