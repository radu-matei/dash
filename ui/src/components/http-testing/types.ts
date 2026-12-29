import type { TriggerInfo } from '../../api/client'

// ─── Constants ───────────────────────────────────────────────────────────────

export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS'] as const
export type HttpMethod = typeof HTTP_METHODS[number]

export const STATUS_CODES = [
  { value: '200', label: '200 OK' },
  { value: '201', label: '201 Created' },
  { value: '202', label: '202 Accepted' },
  { value: '204', label: '204 No Content' },
  { value: '301', label: '301 Moved' },
  { value: '302', label: '302 Found' },
  { value: '400', label: '400 Bad Request' },
  { value: '401', label: '401 Unauthorized' },
  { value: '403', label: '403 Forbidden' },
  { value: '404', label: '404 Not Found' },
  { value: '409', label: '409 Conflict' },
  { value: '422', label: '422 Unprocessable Content' },
  { value: '429', label: '429 Too Many Requests' },
  { value: '500', label: '500 Server Error' },
] as const

export const ASSERTION_TYPES = [
  { value: 'jsonpath', label: 'JSONPath', placeholder: '$.status' },
  { value: 'header', label: 'Header', placeholder: 'Content-Type' },
  { value: 'body', label: 'Body contains', placeholder: '' },
  { value: 'duration', label: 'Duration <', placeholder: '1000' },
] as const

// ─── Types ───────────────────────────────────────────────────────────────────

export interface Assertion {
  type: string
  selector: string
  predicate: string
  value: string
}

export interface TestEntry {
  method: HttpMethod
  url: string
  headers: { key: string; value: string }[]
  body: string
  bodyFormat?: 'json' | 'text'
  expectedStatus: string
  assertions: Assertion[]
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

export function fmtDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`
  return `${(ms / 1000).toFixed(2)}s`
}

export function timeAgo(ms: number): string {
  const seconds = Math.floor((Date.now() - ms) / 1000)
  if (seconds < 5) return 'just now'
  if (seconds < 60) return `${seconds}s ago`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  return `${Math.floor(hours / 24)}d ago`
}

export function groupByDir<T extends { dir: string }>(files: T[]): Map<string, T[]> {
  const map = new Map<string, T[]>()
  for (const f of files) {
    const dir = f.dir === '.' ? '/' : f.dir
    const arr = map.get(dir) ?? []
    arr.push(f)
    map.set(dir, arr)
  }
  return map
}

export function httpRoutes(triggers: TriggerInfo[]): { route: string; component: string }[] {
  return triggers
    .filter(t => t.type === 'http' && t.route && !t.private)
    .map(t => ({ route: t.route!, component: t.component }))
}

export type TestRoute = ReturnType<typeof httpRoutes>[number]

export function routeUrl(route: string): string {
  const path = ('/' + route.replace(/^\/+/, '')).replace(/\/\.\.\.$/, '/')
  return '{{base_url}}' + path.replace(/\/:([^/]+)/g, '/{{run_id}}')
}

export function emptyEntry(route = '/'): TestEntry {
  return {
    method: 'GET',
    url: routeUrl(route),
    headers: [{ key: 'traceparent', value: '{{traceparent}}' }],
    body: '',
    expectedStatus: '200',
    assertions: [],
  }
}

export function testPath(directory: string, name: string) {
  const dir = directory.trim()
  const file = name.trim().replace(/\.hurl$/i, '').replace(/\s+/g, '-').toLowerCase()
  if (!file || /[/\\:\x00-\x1f]/.test(file) || /^\.+$/.test(file)) return ''
  if (dir === '' || dir === '.') return file + '.hurl'
  if (/^[/\\]|[\\:\x00-\x1f]/.test(dir)) return ''
  const parts = dir.split('/').filter(p => p !== '' && p !== '.')
  if (parts.includes('..')) return ''
  return [...parts, file + '.hurl'].join('/')
}

export const PREDICATES = ['==', '!=', 'contains', 'startsWith', 'endsWith', 'exists', 'not exists', 'matches', '>', '<', '>=', '<=']

export function requiresValue(assertion: Assertion) {
  return assertion.type === 'duration' || assertion.type === 'body' || !['exists', 'not exists'].includes(assertion.predicate)
}

const variable = /\{\{ *[\w-]+ *\}\}/g

// The form covers simple template variables. The source editor also allows
// arbitrary Hurl expressions, filters, captures and multiline bodies.
export function requestProblem(entry: TestEntry): string {
  const { url, headers, body, expectedStatus, assertions } = entry
  if (!HTTP_METHODS.includes(entry.method)) return 'Choose a request method.'
  const resolved = url.replace(variable, 'x')
  if (!/^(?:https?:\/\/[^/]|\{\{ *[\w-]+ *\}\})/i.test(url) ||
      /[\s\x00-\x1f]/.test(resolved)) return 'Start the URL with {{base_url}} or an HTTP address. Encode spaces as %20.'
  if (resolved.includes('#')) return 'Encode a literal # as %23. URL fragments are not sent to the server.'
  if (/[^\p{L}\p{N}\-._~:/?\[\]@!$&'()*+,;=%]/u.test(resolved)) return 'Percent-encode special characters in the URL.'
  if (!url.startsWith('{{')) {
    try { new URL(resolved) }
    catch { return 'Enter a valid HTTP address.' }
  }
  const checks = assertions.flatMap(a => [
    a.type === 'header' || a.type === 'jsonpath' ? a.selector : '', requiresValue(a) ? a.value : '',
  ])
  if (![url, body, ...headers.map(h => h.value), ...checks]
    .every(value => !value.replace(variable, '').includes('{{'))) return 'Use {{name}} for a variable, or edit advanced expressions in Hurl.'
  if (expectedStatus && !/^[1-5]\d\d$/.test(expectedStatus)) return 'Use a status from 100 to 599 or clear it for any status.'
  if (headers.filter(h => h.key.toLowerCase() === 'traceparent').length > 1) return 'Keep only one traceparent header.'
  for (const h of headers) {
    if (!/^[\w.-]+$/.test(h.key) || !h.value.trim() || /[\r\n\0]/.test(h.value)) return 'Enter a valid name and value for each header.'
  }
  if (body && entry.bodyFormat !== 'text') {
    try { JSON.parse(body.replace(variable, 'null')) }
    catch { return 'Provide a JSON value, or choose Text for a plain request body.' }
  }
  for (const [i, assertion] of assertions.entries()) {
    const { type, selector, predicate, value } = assertion
    if (type === 'duration' && !/^[1-9]\d*$/.test(value)) return 'Use a positive whole number of milliseconds.'
    if (type !== 'body' && type !== 'duration') {
      if (!['header', 'jsonpath'].includes(type) || !PREDICATES.includes(predicate)) return 'Choose an assertion and comparison.'
      if (type === 'header' ? !/^[\w.-]+$/.test(selector) : !selector.startsWith('$')) {
        return type === 'header' ? 'Enter a response header name.' : 'Start a JSONPath with $.'
      }
    }
    if (requiresValue(assertion) && !value) return `Enter the expected value for assertion ${i + 1}.`
  }
  return ''
}

function escapeValue(text: string, delimiter: string) {
  return text.replace(/[\x00-\x1f\\#"`]/g, c => {
    if (c === '\\' || c === delimiter || (c === '#' && delimiter !== '"')) return '\\' + c
    if (c === '\n') return '\\n'
    if (c === '\r') return '\\r'
    if (c === '\t') return '\\t'
    if (c < ' ') return '\\u{' + c.charCodeAt(0).toString(16) + '}'
    return c
  })
}

const quote = (s: string) => '"' + escapeValue(s, '"') + '"'

function assertionLine(a: Assertion) {
  if (a.type === 'body') return 'body contains ' + quote(a.value)
  if (a.type === 'duration') return 'duration < ' + a.value
  const prefix = `${a.type} ${quote(a.selector)} ${a.predicate}`
  if (!requiresValue(a)) return prefix

  const scalar = a.type === 'jsonpath' && ['==', '!=', '<', '>', '<=', '>='].includes(a.predicate)
  const numeric = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(a.value)
  const literal = ['==', '!='].includes(a.predicate) && /^(?:true|false|null)$/.test(a.value)
  let value = quote(a.value)
  if (scalar && (numeric || literal)) value = a.value
  else if (scalar && a.value.startsWith('"') && a.value.endsWith('"')) {
    try { value = quote(JSON.parse(a.value)) } catch { /* Treat unmatched quotes as text. */ }
  }
  return prefix + ' ' + value
}

/** Render incomplete rows for live feedback. Only the validated form can
 * save generated output. Advanced edits remain under the user's control. */
export function previewHurl(entries: TestEntry[]): string {
  const lines: string[] = []
  for (const entry of entries) {
    lines.push(entry.method + ' ' + entry.url)
    for (const header of entry.headers) lines.push(header.key + ': ' + escapeValue(header.value, ''))
    if (entry.body) {
      if (entry.bodyFormat === 'text') {
        lines.push('`' + escapeValue(entry.body, '`') + '`')
      } else {
        if (!entry.headers.some(h => h.key.toLowerCase() === 'content-type')) lines.push('Content-Type: application/json')
        // Hurl 4 interprets three consecutive closing braces ambiguously.
        // Separate bare template values from the closing object delimiter.
        lines.push(entry.body.replace(/"(?:[^"\\]|\\.)*"|(\{\{[^{}]+\}\})(?=\})/g, (s, bare) => bare ? s + ' ' : s))
      }
    }
    lines.push('HTTP ' + (entry.expectedStatus || '*'))
    if (entry.assertions.length) lines.push('[Asserts]', ...entry.assertions.map(assertionLine))
    lines.push('')
  }
  return lines.join('\n')
}

export function generateHurl(entries: TestEntry[]): string {
  for (const entry of entries) {
    const problem = requestProblem(entry)
    if (problem) throw new Error(problem)
  }
  return previewHurl(entries)
}
