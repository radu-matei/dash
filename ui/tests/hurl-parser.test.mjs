import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadModule } from './load-module.mjs'

const { parseHurlOutput, redactSecrets, runSummary, requestTime, failureKind } =
  await loadModule('src/components/http-testing/hurl-parser.ts')

const entry = (number, status) => `* Executing entry ${number}
* Request:
* GET http://localhost/validation
> GET /validation HTTP/1.1
> traceparent: 00-0123456789abcdef0123456789abcdef-1234567890abcdef-01
>
* Response: (received 16 bytes in 1 ms)
< HTTP/1.1 ${status}
< content-type: application/json
<
* Response body:
* {"error":"test"}
*
* Timings:
* total: 1000 µs
*
`

test('expected 400 is a passing entry; later status mismatch is attached only to the failing request', () => {
 const parsed = parseHurlOutput(entry(1, '400 Bad Request') + entry(2, '409 Conflict') + `error: Assert status code
  --> flow.hurl:7:6
   |
 7 | HTTP 200
   |      ^^^ actual value is <409>
   |
flow.hurl: Failure (2 request(s) in 3 ms)
`)
 assert.equal(parsed.entries.length, 2)
 assert.equal(parsed.entries[0].response.status, 400)
 assert.equal(parsed.entries[0].failed, false)
 assert.equal(parsed.entries[1].failed, true)
 assert.equal(parsed.entries[1].asserts[0].passed, false)
 assert.match(parsed.entries[1].asserts[0].description, /Assert status code/)
 assert.equal(parsed.entries[1].asserts[0].line, 7)
 assert.equal(parsed.entries[1].asserts[0].actual, '409')
 assert.equal(parsed.entries[1].asserts[0].expected, '200')
 assert.equal(failureKind(parsed.entries[1].asserts[0]), 'Status mismatch')
 assert.equal(parsed.entries[0].request.headers[0][0], 'traceparent')
})

test('JSON assertion failure is visible even without a verbose Asserts section (Hurl 4.x)', () => {
 const parsed = parseHurlOutput(entry(1, '200 OK') + 'error: Assert failure\n')
 assert.equal(parsed.entries[0].failed, true)
 assert.equal(parsed.entries[0].asserts.length, 1)
})

test('verbose assertions retain the outcome of each check', () => {
  const parsed = parseHurlOutput(entry(1, '200 OK') +
    '* Asserts:\n* > jsonpath "$.error" exists\n* > duration < 1\n* < failure\n')
  assert.deepEqual(parsed.entries[0].asserts.map(item => item.passed), [true, false])
  assert.equal(parsed.entries[0].failed, true)
})

test('response error text is not an assertion failure', () => {
 const output=entry(1, '400 Bad Request').replace('* {"error":"test"}', '* first line\nerror: application validation\nlast line')
 const parsed=parseHurlOutput(output)
 assert.equal(parsed.entries[0].failed,false)
 assert.match(parsed.entries[0].response.body,/application validation/)
})

test('raw and structured output can use the same redacted text', () => {
 const secret='token.a+b$'
 assert.equal(redactSecrets(`Authorization: ${secret}\nbody ${secret}`, [{key:'token',value:secret}]), 'Authorization: ***\nbody ***')
})

test('request and response bodies stay separate from transport chatter, headers and timing', () => {
  const output = `* Executing entry 3
* Request:
* POST http://localhost/cart?key=private
> POST /cart?key=private HTTP/1.1
> Authorization: Bearer key
> Cookie: id=abc
> x-sample: private
>
* Request body:
* {"id":"private"}
** upload completely sent off: 16 bytes
* Response: (received 17 bytes in 1 ms)
< HTTP/1.1 100 Continue
< temp: value
< HTTP/2 200
< Set-Cookie: id=abc
< x-test: first
< x-test: next
<
* Response body:
* {
*   "ready": true
* }
*
* Timings:
* begin: 2026-03-01 19:04:56 UTC
* namelookup: 16 µs
* start_transfer: 1 ms
* total: 1456 µs
* Captures:
* total: 4 s
*
flow.hurl: Success (1 request(s) in 1 ms)
`
  const { entries: [step] } = parseHurlOutput(output.replaceAll('\n', '\r\n'), [
    {key:'short', value:'pri'}, {key:'long', value:'private'},
  ])
  assert.equal(step.index, 3)
  assert.equal(step.failed, false)
  assert.equal(step.request.method, 'POST')
  assert.equal(step.request.url, 'http://localhost/cart?key=***')
  assert.equal(step.request.body, '{"id":"***"}')
  assert.deepEqual(step.request.headers, [['Authorization', '***'], ['Cookie', '***'], ['x-sample', '***']])
  assert.equal(step.response.bytes, 17)
  assert.equal(step.response.status, 200)
  assert.deepEqual(step.response.headers, [['Set-Cookie', '***'], ['x-test', 'first'], ['x-test', 'next']])
  assert.equal(step.response.body, '{\n  "ready": true\n}')
  assert.equal(step.durationMs, 1.456)
  assert.deepEqual(step.timings.map(t => [t.name, requestTime(t.ms)]), [
    ['DNS lookup', '16 µs'], ['First byte', '1 ms'], ['Total', '1.46 ms'],
  ])
})

test('long diagnostics retain multiple assertions, multiline actual values and editor lines', () => {
  const output = entry(1, '200 OK') + `HTTP/1.1 200
Content-Type: text/plain

error: application error, not a Hurl diagnostic

error: Assert failure
  --> /tmp/test.hurl:10:0
   |
10 | body contains "value=pending"
   |   actual:   string <id=cart-abc value=ready
   |   >
   |   expected: contains string <value=pending>
   |

error: Assert failure
  --> /tmp/test.hurl:11:0
   |
11 | header "x-req" == "secret"
   |   actual:   string <abc>
   |   expected: string <secret>
   |
test.hurl: Failure (1 request(s) in 0 ms)
`
  const { entries: [step] } = parseHurlOutput(output, [{key:'token',value:'secret'}])
  assert.equal(step.failed, true)
  assert.equal(step.asserts.length, 2)
  const [body,header] = step.asserts
  assert.equal(body.line, 10)
  assert.equal(body.actual, 'string <id=cart-abc value=ready\n>')
  assert.equal(body.expected, 'contains string <value=pending>')
  assert.equal(failureKind(body), 'Body assertion failed')
  assert.equal(header.line, 11)
  assert.equal(header.source, 'header "x-req" == "***"')
  assert.equal(header.expected, 'string <***>')
  assert.equal(failureKind(header), 'Header assertion failed')
})

test('syntax errors, missing responses, unstructured failures and cancelled runs', () => {
  const syntax = parseHurlOutput(`error: Parsing URL
  --> /tmp/test.hurl:2:5
   |
 2 | HTP 200
   |     ^ expecting http://, https:// or {{
   |
`)
  assert.equal(syntax.entries.length, 0)
  assert.equal(failureKind(syntax.errors[0]), 'Syntax error')
  assert.equal(syntax.errors[0].line, 2)
  assert.equal(syntax.errors[0].detail, 'expecting http://, https:// or {{')
  const noResponse = parseHurlOutput('* Executing entry 1\n<No HTTP response>\n\nerror: HTTP connection\n')
  assert.equal(noResponse.entries[0].response.status, 0)
  assert.equal(failureKind(noResponse.entries[0].asserts[0]), 'Connection failed')
  const stopped = parseHurlOutput('* Executing entry 1\n* Request body:\n* hi\nHurl run stopped: context deadline exceeded\n')
  assert.equal(failureKind(stopped.entries[0].asserts[0]), 'Timed out')
  assert.equal(parseHurlOutput(''), null)
  assert.equal(parseHurlOutput('unexpected output'), null)
  assert.equal(runSummary({cancelled:true,durationMs:3700,exitCode:0}, null), 'Spin HTTP test · Cancelled · 3.70 s')
})

test('summary includes useful failure evidence, with no free text or unvalidated identifiers', () => {
  const output = entry(1, '200 PRIVATE').replaceAll('GET','PRIVATE').replace('/validation','/PRIVATE?auth=PRIVATE') +
    entry(2, '403 PRIVATE') + `error: Assert status code
  --> PRIVATE.hurl:7:6
   |
 7 | HTTP 201
   |      ^^^ actual value is <403>
   |
error: PRIVATE
  --> PRIVATE.hurl:10:0
   |
10 | PRIVATE
   |   actual:   string <PRIVATE>
   |   expected: string <PRIVATE>
   |
`
  const result = { file: 'PRIVATE', output, runId:'PRIVATE', traceId:'PRIVATE', durationMs:10, exitCode:4, success:false }
  const parsed = parseHurlOutput(output)
  assert.equal(runSummary(result, parsed), [
    'Spin HTTP test · Failed · 10 ms · exit 4',
    'Entry 1 · HTTP 200 · 1 ms',
    'Entry 2 · GET · HTTP 403 · 1 ms · failed',
    '  Line 7 · Status mismatch · expected HTTP 201',
    '  Line 10 · Hurl error',
  ].join('\n'))
  const traceId='0123456789abcdef0123456789abcdef'
  assert.match(runSummary({...result,traceId}, parsed), new RegExp('Trace ' + traceId))
})

test('summary stays bounded but includes the late failing request in a long flow', () => {
  const output = Array.from({length: 30}, (_, i) => entry(i + 1, '200 OK')).join('') + 'error: Assert failure\n'
  const summary = runSummary({durationMs:42,exitCode:4}, parseHurlOutput(output))
  assert.match(summary, /Entry 30 .* failed/)
  assert.match(summary, /18 other entries/)
  assert.equal(summary.split('\n').filter(line => line.startsWith('Entry')).length, 12)
})
