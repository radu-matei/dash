import type { HurlRunResult, HurlTestFile, OverviewVariable } from '../../api/client'

export type TestVariable = { key: string; value: string; private?: boolean }
export type Filter = 'all' | 'failed' | 'passed' | 'idle' | 'changed' | 'cancelled'
export const labels = { all: 'All', failed: 'Failed', passed: 'Passed', idle: 'Not run', changed: 'Changed', cancelled: 'Stopped' }
export const automatic = ['base_url', 'run_id', 'traceparent']

export function status(file: HurlTestFile): Exclude<Filter, 'all'> {
  if (!file.lastRun) return 'idle'
  if (file.modifiedAtMs && file.modifiedAtMs > file.lastRun.startTimeMs) return 'changed'
  if (file.lastRun.cancelled) return 'cancelled'
  return file.lastRun.success ? 'passed' : 'failed'
}

export function selectTests(files: HurlTestFile[], filter: Filter, query: string) {
  const match = query.trim().toLowerCase()
  return files.filter(file => (filter === 'all' || filter === status(file)) && file.path.toLowerCase().includes(match))
}

export function testLink(file: string, run?: string) {
  const params = new URLSearchParams({ file })
  if (run) params.set('run', run)
  return '/tests?' + params
}

export function relatedLink(page: 'logs' | 'traces', result: HurlRunResult) {
  const params = new URLSearchParams({ label: result.file })
  if (result.traceId) {
    params.set('trace', result.traceId)
    if (page === 'traces') { params.set('only', '1'); params.set('live', '1') }
  } else {
    params.set('from', String(result.startTimeMs - 1000))
    params.set('to', String(result.endTimeMs + 1000))
  }
  return '/' + page + '?' + params
}

export function runKey(r: HurlRunResult) {
  return r.runId || r.traceId || String(r.startTimeMs)
}

export interface TestRun {
  result: HurlRunResult
  variables: TestVariable[]
}

// The server remembers just the latest result per file. Preserve the one
// visible before a rerun, preferring the tab's full details to a summary.
export function rememberRun(history: TestRun[], next: TestRun, previous?: HurlRunResult) {
  const runs = [next, ...history]
  if (previous && !runs.some(({ result }) => result.file === previous.file && runKey(result) === runKey(previous))) {
    runs.push({ result: previous, variables: [] })
    runs.sort((a, b) => b.result.endTimeMs - a.result.endTimeMs)
  }
  return runs.slice(0, 100)
}

export function sensitive(variable: TestVariable, declared: OverviewVariable[]) {
  return variable.private || !!declared.find(v => v.key === variable.key)?.secret ||
    /token|secret|password|passwd|auth|credential|cookie|api[_-]?key|private[_-]?key/i.test(variable.key)
}

export function variableProblem(items: TestVariable[]) {
  const seen = new Set<string>()
  for (const { key } of items) {
    if (!/^[\w-]+$/.test(key)) return 'Use a name with letters, numbers, underscores or hyphens.'
    if (automatic.includes(key)) return key + ' is supplied automatically.'
    if (seen.has(key)) return 'Duplicate variable “' + key + '”.'
    seen.add(key)
  }
  return ''
}

// Offer plain references as suggestions. Hurl itself resolves captures,
// filters, expressions and per-request variables when the test runs.
export function references(content: string) {
  const captures = new Set<string>()
  const keys = new Set<string>()
  let local = false
  for (const line of content.split(/\r?\n/)) {
    if (/^\s*#/.test(line)) continue
    if (/^\s*\[/.test(line)) local = /^\s*\[(Captures|Options)\]/i.test(line)
    if (/^\w+\s+\S+/.test(line) && !line.startsWith('variable ')) local = false
    const name = local && line.match(/^\s*(?:variable:\s*)?([\w-]+)\s*[:=]/)?.[1]
    if (name) captures.add(name)
    for (const [, key] of line.matchAll(/\{\{\s*([\w-]+)\s*\}\}/g)) {
      if (!automatic.includes(key) && !captures.has(key)) keys.add(key)
    }
  }
  return [...keys]
}

export function requestInfo(content: string) {
  const entries = content.split(/^(?=(?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS|CONNECT|TRACE)\s+\S)/m)
    .filter(part => /^(?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS|CONNECT|TRACE)\s+\S/.test(part))
  const traced = entries.filter(entry => /^traceparent:\s*\{\{\s*traceparent\s*\}\}\s*$/im.test(entry)).length
  return { count: entries.length, traced }
}
