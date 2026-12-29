import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Activity, AlertCircle, ArrowUpRight, CheckCircle2, ChevronDown, ChevronRight,
  CircleMinus, FileText, LockKeyhole, ScrollText, Terminal,
} from 'lucide-react'
import type { HurlRunResult } from '../../api/client'
import CopyButton from '../CopyButton'
import {
  failureKind, parseHurlOutput, redactSecrets, requestTime, runSummary,
  type Assertion, type ParsedEntry,
} from './hurl-parser'
import './run-output.css'

interface Props {
  result: HurlRunResult
  onViewTraces: () => void
  onViewLogs: () => void
  onGoToLine?: (line: number) => void
  variables?: { key: string; value: string }[]
}

function pathOnly(url: string) {
  // Keep the wire path, including repeated slashes and escapes. Credentials
  // and query values belong behind the explicit Raw toggle.
  const path = url.split(/[?#]/, 1)[0].replace(/^(?:[\w+.-]+:)?\/\/[^/]*/, '')
  return path || (url && '/')
}

function prettyBody(body: string) {
  if (body.length > 200_000 || !/^\s*[\[{]/.test(body) || /\d{16}/.test(body)) return body
  try { return JSON.stringify(JSON.parse(body), null, 2) }
  catch { return body }
}

function RequestData({ entry, response }: { entry: ParsedEntry; response: boolean }) {
  const { headers, body } = response ? entry.response : entry.request
  const { status, statusText, bytes } = entry.response
  return (
    <div className="run-data">
      <div className="run-data-heading">
        {response ? <>
          <span>{status ? `HTTP ${status} ${statusText}` : 'No response recorded'}</span>
          {bytes !== undefined && <span>{bytes.toLocaleString()} {bytes === 1 ? 'byte' : 'bytes'}</span>}
        </> : <code>{entry.request.method} {pathOnly(entry.request.url)}</code>}
      </div>
      {body ? <pre className="run-body">{prettyBody(body)}</pre> : (
        <p className="text-slate-500">No {response ? 'response' : 'request'} body recorded.</p>
      )}
      {headers.length > 0 && (
        <details open={!body}>
          <summary>{response ? 'Response headers' : 'Request headers'} · {headers.length}</summary>
          <dl className="run-fields">
            {headers.map(([key, value], i) => <div key={i}><dt>{key}</dt><dd>{value}</dd></div>)}
          </dl>
        </details>
      )}
    </div>
  )
}

function Timing({ entry }: { entry: ParsedEntry }) {
  const max = entry.timings.reduce((max, t) => Math.max(max, t.ms), 0.001)
  return (
    <div className="run-data">
      <p className="text-slate-500">Elapsed time from request start</p>
      <dl className="run-timing">
        {entry.timings.map(({ name, ms }, i) => (
          <div key={i}>
            <dt>{name}</dt>
            <dd>
              <span className="run-meter"><span style={{ width: ms / max * 100 + '%' }} /></span>
              <span>{requestTime(ms)}</span>
            </dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

function evidence(value: string) {
  // Hurl prints typed strings between angle brackets, including literal
  // newlines. Show the difference between "ready" and "ready\n".
  return value.replace(/^(.*?)string <([\s\S]*)>$/, (_, op, text) => op + JSON.stringify(text))
}

function Diagnostic({ issue, onGoToLine }: { issue: Assertion; onGoToLine?: Props['onGoToLine'] }) {
  const { line } = issue
  if (issue.passed) return (
    <div className="run-check"><CheckCircle2 size={14} className="text-emerald-700" /><code>{issue.description}</code></div>
  )
  const label = failureKind(issue)
  return (
    <div className="run-diagnostic">
      <div className="run-diagnostic-heading">
        <strong>{label === 'Hurl error' ? issue.description : label}</strong>
        {!!line && (onGoToLine
          ? <button onClick={() => onGoToLine(line)} title="Go to this line in the editor">Line {line} <ArrowUpRight size={13} /></button>
          : <span>Line {line}</span>)}
      </div>
      {issue.source && <code>{issue.source}</code>}
      {(issue.expected || issue.actual) && (
        <dl className="run-fields">
          {issue.expected && <div><dt>Expected</dt><dd>{evidence(issue.expected)}</dd></div>}
          {issue.actual && <div><dt>Actual</dt><dd>{evidence(issue.actual)}</dd></div>}
        </dl>
      )}
      {issue.detail && <pre>{issue.detail}</pre>}
    </div>
  )
}

function EntryDetail({ entry, onGoToLine }: { entry: ParsedEntry; onGoToLine?: Props['onGoToLine'] }) {
  const tabs: string[] = []
  if (entry.asserts.length) tabs.push(entry.asserts.every(issue => !issue.passed) ? 'Failures' : 'Assertions')
  if (entry.response.status || entry.response.body) tabs.push('Response')
  if (entry.request.url || entry.request.headers.length || entry.request.body) tabs.push('Request')
  if (entry.timings.length) tabs.push('Timing')
  const [selected, setSelected] = useState(tabs[0])
  if (!tabs.length) return <p className="run-data text-slate-500">No request details recorded.</p>
  return (
    <div className="run-detail">
      {tabs.length > 1 && (
        <div className="run-switch" role="group" aria-label="Entry details">
          {tabs.map(name => <button key={name} onClick={() => setSelected(name)} aria-pressed={name === selected}>{name}</button>)}
        </div>
      )}
      {selected === 'Request' || selected === 'Response'
        ? <RequestData key={selected} entry={entry} response={selected === 'Response'} />
        : selected === 'Timing'
          ? <Timing entry={entry} />
          : entry.asserts.map((issue, i) => <Diagnostic key={i} issue={issue} onGoToLine={onGoToLine} />)}
    </div>
  )
}

function EntryList({ entries, runId, onGoToLine }: { entries: ParsedEntry[]; runId?: string; onGoToLine?: Props['onGoToLine'] }) {
  const [opened, setOpened] = useState(() => Math.max(0, entries.findIndex(entry => entry.failed)))
  const selected = useRef<HTMLDivElement>(null)
  const maxMs = entries.reduce((max, entry) => Math.max(max, entry.durationMs ?? 0), 0)
  useLayoutEffect(() => {
    // Limit automatic scrolling to the results pane and keep preceding
    // requests visible when there is room above the first failure.
    const row = selected.current
    const viewport = row?.parentElement
    if (!row || !viewport) return
    const top = row.getBoundingClientRect().top - viewport.getBoundingClientRect().top
    if (top < 0 || top + Math.min(row.offsetHeight, 180) > viewport.clientHeight) viewport.scrollTop += top
  }, [opened])
  return entries.map((entry, i) => {
    const { request, response, durationMs, failed } = entry
    const open = opened === i
    const path = pathOnly(request.url)
    // Keep /put and /get distinguishable when a long run ID fills the row.
    const label = runId ? path.split(runId).join('{{run_id}}') : path
    const Icon = failed ? AlertCircle : response.status ? CheckCircle2 : CircleMinus
    const state = failed ? 'Failed' : response.status ? 'Passed' : 'Incomplete'
    return (
      <div className="run-entry" key={i} ref={open ? selected : undefined}>
        <button className="run-entry-button" aria-expanded={open} onClick={() => setOpened(open ? -1 : i)} title={path}>
          <Icon size={15} aria-label={state} className={failed ? 'text-red-600' : response.status ? 'text-emerald-700' : 'text-slate-500'} />
          <span className="run-index"><span className="sr-only">Entry </span>{entry.index}</span>
          {request.method && <strong>{request.method}</strong>}
          <span className="run-path">{label || entry.asserts[0]?.description || 'Request incomplete'}</span>
          {response.status > 0 && <span className="run-status">{response.status}</span>}
          {durationMs !== undefined && (
            <>
              <span className="run-meter"><span style={{ width: maxMs ? durationMs / maxMs * 100 + '%' : '0%' }} /></span>
              <span className="run-duration">{requestTime(durationMs)}</span>
            </>
          )}
          {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </button>
        {open && <EntryDetail entry={entry} onGoToLine={onGoToLine} />}
      </div>
    )
  })
}

export default function RunOutput({ result, onViewTraces, onViewLogs, variables, onGoToLine }: Props) {
  const [showRaw, setShowRaw] = useState(false)
  const parsed = useMemo(() => parseHurlOutput(result.output, variables), [result.output, variables])
  const raw = useMemo(() => showRaw ? redactSecrets(result.output, variables ?? []) : '', [showRaw, result.output, variables])
  const count = parsed?.entries.length ?? 0
  const hasOutput = !!result.output.trim()
  const status = result.cancelled ? 'Stopped' : result.success ? 'Passed' : 'Failed'
  const Icon = result.cancelled ? CircleMinus : result.success ? CheckCircle2 : AlertCircle
  return (
    <section className="run-output" aria-label="Test result">
      <div className="run-toolbar">
        <div className="run-overview">
          <strong data-status={status}><Icon size={15} />{status}</strong>
          <span>{requestTime(result.durationMs)}</span>
          {count > 0 && <span>{count} {count === 1 ? 'entry' : 'entries'}</span>}
          {result.exitCode !== 0 && !result.cancelled && <span>Exit {result.exitCode}</span>}
        </div>
        <div className="run-actions">
          <CopyButton text={runSummary(result, parsed)} label="Copy summary" showLabel
            title="Copy test outcome, trace ID, request methods, status codes, timing and failure categories. Excludes paths, headers, bodies and assertion values." />
          <button className="btn-secondary" onClick={onViewLogs} aria-label="View Logs" title="View related application logs">
            <ScrollText size={14} /><span>Logs</span>
          </button>
          <button className="btn-secondary" onClick={onViewTraces} aria-label="View Traces" title="View this test in Traces">
            <Activity size={14} /><span>Traces</span>
          </button>
          {hasOutput && <button className="btn-ghost" onClick={() => setShowRaw(v => !v)} aria-pressed={showRaw}
            title={showRaw ? 'Show structured results' : 'Raw output can contain credentials and request data'}>
            {showRaw ? <FileText size={14} /> : <Terminal size={14} />}{showRaw ? 'Results' : 'Raw'}
          </button>}
        </div>
      </div>
      {showRaw ? <>
        <div className="run-warning"><LockKeyhole size={14} />Sensitive output. Check for credentials, cookies and private data before sharing.</div>
        <pre className="run-raw" tabIndex={0}>{raw}</pre>
      </> : (
        <div className="run-results">
          {parsed?.errors.map((issue, i) => <Diagnostic key={i} issue={issue} onGoToLine={onGoToLine} />)}
          {parsed && count > 0 && <EntryList entries={parsed.entries} runId={result.runId} onGoToLine={onGoToLine} />}
          {!parsed && <div className="run-empty">
            {hasOutput ? <>
              <strong>No structured request details</strong>
              <p>Open Raw to inspect Hurl’s output. It may contain sensitive data.</p>
            </> : <>
              <strong>Only the run summary was saved</strong>
              <p>Verbose output can contain credentials. Traces and logs may be unavailable after a restart. Run the test again to capture details.</p>
            </>}
          </div>}
        </div>
      )}
    </section>
  )
}
