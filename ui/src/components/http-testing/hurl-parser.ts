import type { HurlRunResult } from '../../api/client'

export interface Assertion {
  description: string
  passed: boolean
  line?: number
  source?: string
  expected?: string
  actual?: string
  detail?: string
}

type Headers = [string, string][]
type Variables = { key: string; value: string }[]

export interface ParsedEntry {
  index: number
  failed: boolean
  request: { method: string; url: string; headers: Headers; body: string }
  response: { status: number; statusText: string; headers: Headers; body: string; bytes?: number }
  asserts: Assertion[]
  timings: { name: string; ms: number }[]
  durationMs?: number
}

export interface ParsedHurlResult {
  entries: ParsedEntry[]
  // Syntax errors and other diagnostics can precede the very first request.
  errors: Assertion[]
}

function redactor(variables: Variables) {
  // Replace longer values first so overlapping secrets don't leave a suffix.
  const values = [...new Set(variables.map(v => v.value).filter(Boolean))].sort((a, b) => b.length - a.length)
  return (text: string) => {
    for (const value of values) text = text.split(value).join('***')
    return text
  }
}

export function redactSecrets(output: string, variables: Variables): string {
  return redactor(variables)(output)
}

function duration(text: string): number | undefined {
  const match = text.match(/^([\d.]+)\s*(µs|μs|us|ms|s)\b/)
  if (!match) return undefined
  const ms = Number(match[1]) * (match[2] === 's' ? 1000 : match[2] === 'ms' ? 1 : 0.001)
  return Number.isFinite(ms) ? ms : undefined
}

const milestones: Record<string, string> = {
  namelookup: 'DNS lookup', connect: 'Connected', appconnect: 'TLS handshake',
  pretransfer: 'Ready to transfer', starttransfer: 'First byte', total: 'Total',
}

// Hurl's long diagnostics contain a source location, one assertion and
// potentially multiline expected/actual fields. Don't mistake the file footer
// or Hurl's second copy of the HTTP response for part of an assertion.
function readDiagnostic(lines: string[], offset: number, title: string) {
  const issue: Assertion = { description: title, passed: false }
  let field: 'expected' | 'actual' | 'detail' = 'detail'
  let end = offset
  for (let i = offset + 1; i < lines.length; i++) {
    const location = lines[i].match(/^\s*-->\s+.*:(\d+):\d+\s*$/)
    const row = lines[i].match(/^\s*(\d*)\s*\|\s*(.*)$/)
    if (location) {
      issue.line = Number(location[1])
    } else if (row) {
      const [, number, text] = row
      if (number) {
        issue.line ??= Number(number)
        if (issue.line === Number(number)) issue.source = text
      } else if (text) {
        const pair = text.match(/^(actual|expected):\s*(.*)$/i)
        const status = text.match(/^\^+\s+actual value is <(\d{3})>/)
        if (pair) {
          field = pair[1].toLowerCase() === 'actual' ? 'actual' : 'expected'
          issue[field] = pair[2]
        } else if (status) {
          issue.actual = status[1]
          issue.expected = issue.source?.match(/^HTTP(?:\/[\d.]+)?\s+(\d{3})\b/)?.[1]
        } else {
          const value = text.replace(/^\^+\s*/, '')
          issue[field] = issue[field] ? issue[field] + '\n' + value : value
        }
      }
    } else break
    end = i
  }
  return { issue, end }
}

type Section = 'idle' | 'request' | 'request-body' | 'response-body' | 'asserts' | 'timings' | 'replay'

export function parseHurlOutput(output: string, variables: Variables = []): ParsedHurlResult | null {
  const lines = output.split(/\r?\n/)
  const entries: ParsedEntry[] = []
  const errors: Assertion[] = []
  const mask = redactor(variables)
  let current: ParsedEntry | undefined
  let section: Section = 'idle'
  let body: string[] = []

  function flush() {
    if (current && body.length) {
      const target = section === 'request-body' ? current.request : current.response
      target.body = mask(body.join('\n').replace(/\n+$/, ''))
      body = []
    }
    section = 'idle'
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (section === 'request-body' || section === 'response-body') {
      // Some releases prefix every line, others only prefix the first.
      if (/^\*\*|^\* (?:Timings:|Asserts?\b|Captures?:|Response:|Executing entry \d+)|^Hurl run stopped:/.test(line)) {
        flush()
      } else {
        body.push(line === '*' ? '' : line.replace(/^\* /, ''))
        continue
      }
    }

    const executing = line.match(/^\*\s+Executing entry\s+(\d+)/)
    if (executing) {
      current = {
        index: Number(executing[1]), failed: false,
        request: { method: '', url: '', headers: [], body: '' },
        response: { status: 0, statusText: '', headers: [], body: '' },
        asserts: [], timings: [],
      }
      entries.push(current)
      section = 'idle'
      continue
    }

    // On failure Hurl 4 repeats the entire response without verbose markers
    // before the long diagnostics. Ignore application text such as "error:".
    if (/^HTTP\/[\d.]+\s+\d{3}\b/.test(line)) section = 'replay'
    const error = line.match(/^(?:error:|Hurl run stopped:)\s*(.*)$/i)
    if (section === 'replay') {
      if (!error) continue
      if (!/^\s*-->/.test(lines[i + 1]) && !line.startsWith('Hurl run stopped:')) continue
    }
    if (error) {
      const { issue, end } = readDiagnostic(lines, i, error[1] || 'Hurl error')
      i = end
      if (current) {
        current.failed = true
        current.asserts.push(issue)
      } else errors.push(issue)
      section = 'idle'
      continue
    }
    if (!current) continue

    if (line === '* Request:') { section = 'request'; continue }
    if (line === '* Request body:') { section = 'request-body'; continue }
    if (line === '* Response body:') { section = 'response-body'; continue }
    if (line === '* Timings:') { section = 'timings'; continue }
    if (/^\* Captures?:/.test(line)) { section = 'idle'; continue }
    if (/^\* Asserts?\b/.test(line)) { section = 'asserts'; continue }
    if (line.startsWith('* Response:')) {
      const size = line.match(/received (\d+) bytes?/)
      const time = line.match(/\bin ([\d.]+\s*\S+)/)
      if (size) current.response.bytes = Number(size[1])
      if (time) current.durationMs = duration(time[1])
      section = 'idle'
      continue
    }

    const req = line.match(/^([*>])\s+([A-Z][A-Z-]*)\s+(\S+)/)
    if (req && (req[1] === '>' || section === 'request')) {
      current.request.method = req[2]
      if (!current.request.url || req[1] === '*') current.request.url = mask(req[3])
      section = 'idle'
      continue
    }

    const status = line.match(/^<\s+HTTP\/[\d.]+\s+(\d{3})\s*(.*)/)
    if (status) {
      // The final response replaces informational statuses such as 100 Continue.
      current.response.status = Number(status[1])
      current.response.statusText = mask(status[2])
      current.response.headers = []
      continue
    }
    const header = line.match(/^([<>])\s+([^:\s]+):\s*(.*)$/)
    if (header) {
      const headers = header[1] === '>' ? current.request.headers : current.response.headers
      const sensitive = /authorization|cookie|token|secret|password|api[-_]?key/i.test(header[2])
      headers.push([mask(header[2]), sensitive ? '***' : mask(header[3])])
      continue
    }

    if (section === 'timings') {
      const sample = line.match(/^\*\s+([\w -]+):\s*(.*)$/)
      if (sample) {
        const key = sample[1].replace(/[_ -]/g, '').toLowerCase()
        const ms = duration(sample[2])
        if (Object.prototype.hasOwnProperty.call(milestones, key) && ms !== undefined) {
          current.timings.push({ name: milestones[key], ms })
          if (key === 'total') current.durationMs = ms
        }
      }
    }
    if (section === 'asserts') {
      const check = line.match(/^\*\s*>\s*(.+)$/)
      if (check) current.asserts.push({ description: check[1], passed: true })
      else if (/^\*\s+<?\s*(?:failure|error|failed)\b/i.test(line)) {
        current.failed = true
        const last = current.asserts[current.asserts.length - 1]
        if (last) last.passed = false
        else current.asserts.push({ description: line.slice(2), passed: false })
      }
    }
  }
  flush()

  // Mask values after parsing so a variable containing "1" or "GET" cannot
  // erase the entry markers, status codes, line numbers or timing samples.
  for (const issue of [...errors, ...entries.flatMap(entry => entry.asserts)]) {
    for (const key of ['description', 'source', 'actual', 'expected', 'detail'] as const) {
      if (issue[key]) issue[key] = mask(issue[key])
    }
  }
  return entries.length || errors.length ? { entries, errors } : null
}

export function requestTime(ms: number): string {
  if (ms > 0 && ms < 1) return Math.round(ms * 1000) + ' µs'
  if (ms < 1000) return Number(ms.toFixed(2)) + ' ms'
  return (ms / 1000).toFixed(2) + ' s'
}

export function failureKind(issue: Assertion): string {
  const title = issue.description
  if (/^Assert status code/i.test(title)) return 'Status mismatch'
  if (/^HTTP connection/i.test(title)) return 'Connection failed'
  if (/^Undefined variable/i.test(title)) return 'Undefined variable'
  if (/^Parsing\b/i.test(title)) return 'Syntax error'
  if (/timeout|timed out|deadline exceeded/i.test(title)) return 'Timed out'
  if (/^Assert/i.test(title)) {
    const source = issue.source ?? ''
    if (/^jsonpath\b/i.test(source)) return 'JSONPath assertion failed'
    if (/^header\b/i.test(source)) return 'Header assertion failed'
    if (/^body\b/i.test(source)) return 'Body assertion failed'
    if (/^duration\b/i.test(source)) return 'Duration assertion failed'
    return 'Assertion failed'
  }
  return 'Hurl error'
}

// Never copy free text from the test, file path, URL, headers, diagnostics,
// assertion values or bodies. Keep the report bounded even for long flows.
export function runSummary(result: HurlRunResult, parsed: ParsedHurlResult | null): string {
  const outcome = result.cancelled ? 'Cancelled' : result.success ? 'Passed' : 'Failed'
  const lines = ['Spin HTTP test · ' + outcome + ' · ' + requestTime(result.durationMs)]
  if (Number.isInteger(result.exitCode) && result.exitCode !== 0) lines[0] += ' · exit ' + result.exitCode
  if (result.traceId && /^(?!0{32}$)[a-f\d]{32}$/i.test(result.traceId)) lines.push('Trace ' + result.traceId)
  if (!parsed) return lines.join('\n')

  function diagnostic(issue: Assertion) {
    const label = issue.line && Number.isSafeInteger(issue.line) ? 'Line ' + issue.line + ' · ' : ''
    const expected = issue.source?.match(/^HTTP(?:\/[\d.]+)?\s+([1-5]\d{2})\s*$/)?.[1]
    lines.push('  ' + label + failureKind(issue) + (expected ? ' · expected HTTP ' + expected : ''))
  }
  parsed.errors.slice(0, 3).forEach(diagnostic)
  const { entries } = parsed
  const failures = entries.filter(entry => entry.failed)
  const selected = new Set([...failures, ...entries.filter(entry => !entry.failed)].slice(0, 12))
  for (const entry of entries) {
    if (!selected.has(entry)) continue
    const fields = ['Entry ' + entry.index]
    const method = entry.request.method
    if (/^(GET|HEAD|POST|PUT|DELETE|CONNECT|OPTIONS|TRACE|PATCH)$/.test(method)) fields.push(method)
    const status = entry.response.status
    if (Number.isInteger(status) && status >= 100 && status <= 599) fields.push('HTTP ' + status)
    if (entry.durationMs !== undefined) fields.push(requestTime(entry.durationMs))
    if (entry.failed) fields.push('failed')
    lines.push(fields.join(' · '))
    entry.asserts.filter(a => !a.passed).slice(0, 3).forEach(diagnostic)
  }
  if (entries.length > selected.size) lines.push('… ' + (entries.length - selected.size) + ' other entries')
  return lines.join('\n')
}
