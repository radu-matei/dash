import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { loadModule } from './load-module.mjs'

const {
  emptyEntry, generateHurl, httpRoutes, previewHurl, requestProblem, routeUrl, testPath,
} = await loadModule('src/components/http-testing/types.ts')

test('Spin route suggestions include only public HTTP triggers and resolve wildcards', () => {
  const exposed = { route: '/jobs/:id/...', component: 'worker' }
  assert.deepEqual(httpRoutes([
    { type: 'http', ...exposed },
    { type: 'http', ...exposed, private: true },
    { type: 'redis', component: 'worker' },
    { type: 'http', component: 'default' },
  ]), [exposed])
  assert.equal(routeUrl('/...'), '{{base_url}}/')
  assert.equal(routeUrl('...'), '{{base_url}}/')
  assert.equal(routeUrl('jobs'), '{{base_url}}/jobs')
  assert.equal(routeUrl(exposed.route), '{{base_url}}/jobs/{{run_id}}/')
})

test('filenames are project-relative and have one .hurl extension', () => {
  assert.equal(testPath('tests//smoke/', '  New item.HURL '), 'tests/smoke/new-item.hurl')
  assert.equal(testPath('.', 'health'), 'health.hurl')
  assert.equal(testPath('', 'health'), 'health.hurl')
  for (const dir of ['../test', '/etc', 'test/../other', 'C:\\abc']) assert.equal(testPath(dir, 'test'), '')
  for (const file of [' ', '.hurl', '..', 'a/b', '\\test']) assert.equal(testPath('tests', file), '')
})

test('chained requests share run context by default, with per-request opt out', () => {
  const start = emptyEntry('/jobs/:id')
  const poll = emptyEntry('/jobs/:id/status')
  const trace = 'traceparent: {{traceparent}}'
  assert.equal(generateHurl([start, poll]), [
    'GET {{base_url}}/jobs/{{run_id}}', trace, 'HTTP 200', '',
    'GET {{base_url}}/jobs/{{run_id}}/status', trace, 'HTTP 200', '',
  ].join('\n'))
  poll.headers = []
  assert.equal(generateHurl([start, poll]).split(trace).length, 2)
  assert.equal(start.headers.length, 1)
})

test('changing method preserves the payload and a custom Content-Type', () => {
  const entry = { ...emptyEntry(), method: 'PUT', body: '[{"job":"{{run_id}}"}]' }
  assert.match(generateHurl([entry]), /Content-Type: application\/json\n\[/)
  entry.method = 'DELETE'
  entry.headers.push({ key: 'content-type', value: 'application/vnd.job+json' })
  const source = generateHurl([entry])
  assert.ok(source.includes(entry.body))
  assert.ok(source.includes('content-type: application/vnd.job+json'))
  assert.doesNotMatch(source, /application\/json/)
})

const check = (type, selector, predicate, value) => ({ type, selector, predicate, value })
const complex = () => ({
  ...emptyEntry('/jobs/:id'),
  method: 'PUT',
  headers: [...emptyEntry().headers, { key: 'X-Note', value: 'cost #2 \\ five' }],
  bodyFormat: 'text',
  body: 'line 1\nline #2\t`\\end',
  expectedStatus: '',
  assertions: [
    check('header', 'X-Version', '==', '0042'),
    check('jsonpath', '$.cost', '<', '-3.75'),
    check('jsonpath', '$.ok', '==', 'true'),
    check('jsonpath', '$.empty', '==', 'null'),
    check('jsonpath', '$.id', '==', '"42"'),
    check('jsonpath', '$["detail"]', '==', 'done\n"job" \\'),
    check('jsonpath', '$.extra', 'not exists', 'ignored'),
    check('duration', '', '', '1500'),
    check('body', '', '', 'job #2'),
  ],
})

test('wildcard status, escaped text and assertion value types are explicit in Hurl', () => {
  const source = generateHurl([complex()])
  assert.ok(source.includes('X-Note: cost \\#2 \\\\ five'))
  assert.ok(source.includes('line 1\\nline \\#2\\t\\`\\\\end'))
  assert.ok(source.includes([
    'HTTP *', '[Asserts]',
    'header "X-Version" == "0042"',
    'jsonpath "$.cost" < -3.75',
    'jsonpath "$.ok" == true',
    'jsonpath "$.empty" == null',
    'jsonpath "$.id" == "42"',
    'jsonpath "$[\\"detail\\"]" == "done\\n\\"job\\" \\\\"',
    'jsonpath "$.extra" not exists',
    'duration < 1500',
    'body contains "job #2"',
  ].join('\n')))
})

test('an unfinished form can still be previewed, but cannot silently drop fields at save', () => {
  const entry = emptyEntry()
  const invalid = [
    { url: '/relative' }, { url: 'https://?' }, { url: '{{base_url}}/two words' },
    { url: 'http://example.test/one#two' }, { url: '{{base_url}}/{{incomplete' },
    { expectedStatus: '099' }, { expectedStatus: '600' }, { expectedStatus: 'OK' },
    { body: '{ "hello": ' }, { body: '{"id":"{{broken"}' },
    { headers: [{ key: 'Content Type', value: 'text/plain' }] },
    { headers: [{ key: 'X-Test', value: 'a\nX-Other: b' }] },
    { headers: [...entry.headers, { key: 'Traceparent', value: 'duplicate' }] },
    { assertions: [check('jsonpath', 'foo', 'exists', '')] },
    { assertions: [check('header', 'X-Id', '==', '')] },
    { assertions: [check('duration', '', '', '150ms')] },
    { assertions: [check('body', '', '', '')] },
  ]
  for (const patch of invalid) {
    const bad = { ...entry, ...patch }
    assert.ok(requestProblem(bad), JSON.stringify(patch))
    assert.doesNotThrow(() => previewHurl([entry, bad]))
    assert.throws(() => generateHurl([entry, bad]))
  }
  assert.equal(requestProblem({ ...entry, url: 'https://[::1]:8080/{{_test}}?q=%23' }), '')
  assert.equal(requestProblem({ ...entry, assertions: [check('jsonpath', '$.name', 'exists', '{{unused')] }), '')
})

test('hurlfmt accepts generated chains including escaped text and templated JSON', t => {
  const source = generateHurl([
    complex(),
    { ...emptyEntry(), method: 'POST', body: '{"id":"{{run_id}}","count":{{count}}}' },
  ])
  const result = spawnSync('hurlfmt', ['--no-color'], { input: source, encoding: 'utf8' })
  if (result.error?.code === 'ENOENT') return t.skip('hurlfmt is not installed')
  assert.equal(result.status, 0, result.stderr)
})
