import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  Activity, ArrowRight, CheckCircle2, Circle, CircleStop, FilePenLine, FlaskConical,
  Loader2, Play, RotateCw, X, XCircle,
} from 'lucide-react'
import type { HurlTestFile } from '../../api/client'
import { useTestRuns } from '../../store/testRunContext'
import CopyButton from '../CopyButton'
import Dropdown from '../Dropdown'
import { SearchField } from '../Workspace'
import { fmtDuration, routeUrl, timeAgo } from './types'
import { labels, relatedLink, selectTests, status, testLink, type Filter } from './suite'

const icons = { passed: CheckCircle2, failed: XCircle, idle: Circle, cancelled: CircleStop, changed: FilePenLine }

export function TestStatus({ file, active, iconOnly }: { file: HurlTestFile; active?: boolean; iconOnly?: boolean }) {
  const state = status(file)
  const Icon = active ? Loader2 : icons[state]
  const label = active ? 'Running' : labels[state]
  return <span className="test-status" data-status={active ? 'running' : state} title={state === 'changed' ? 'Modified since last run' : label}>
    <Icon size={14} className={active ? 'animate-spin' : ''} /><span className={iconOnly ? 'sr-only' : undefined}>{label}</span>
  </span>
}

export function Progress() {
  const { batch, running, stop, dismiss } = useTestRuns()
  if (!batch || (!running && batch.paths.length === 1 && !batch.errors.length && !batch.stopped)) return null
  const { completed, paths, errors, passed, failed, stopped } = batch
  return <div className="test-progress" role="status">
    <div>
      {running ? <><Loader2 size={15} className="animate-spin" /><strong>Running {completed+1} of {paths.length}</strong><code className="truncate">{running}</code></>
        : <strong>{stopped ? 'Stopped' : 'Finished'} · {completed} of {paths.length}</strong>}
      {!!passed && <span className="text-teal-800">{passed} passed</span>}
      {!!failed && <span className="text-rose-700">{failed} failed</span>}
      {running ? <button className="btn-secondary ml-auto" onClick={stop} title="Stop this run and skip all remaining files">
        <CircleStop size={14} />Stop</button> :
        <button className="btn-ghost btn-icon ml-auto" onClick={dismiss} aria-label="Dismiss run summary"><X size={14} /></button>}
    </div>
    {!!errors.length && <div className="test-errors" role="alert">
      {errors.map(({file, message}) => <p key={file}><code>{file}</code> · {message}</p>)}
    </div>}
  </div>
}

interface Props {
  files: HurlTestFile[]
  installed: boolean
  filter: Filter
  query: string
  setFilter: (filter: Filter) => void
  setQuery: (q: string) => void
}

export default function TestDashboard({ files, installed, filter, setFilter, query, setQuery }: Props) {
  const { running, run } = useTestRuns()
  const [, tick] = useState(0)
  useEffect(() => {
    const id = setInterval(() => tick(n => n + 1), 30000)
    return () => clearInterval(id)
  }, [])
  const shown = selectTests(files, filter, query)
  const counts = { all: files.length, failed: 0, passed: 0, idle: 0, changed: 0, cancelled: 0 }
  files.forEach(f => counts[status(f)]++)
  const options = Object.keys(labels) as Filter[]
  const filtered = query.trim() !== '' || filter !== 'all'
  const action = !filtered ? 'Run all' : filter === 'failed' ? 'Rerun failed' : 'Run matching'
  return <>
    <header className="test-tools">
      <div className="test-filters" role="group" aria-label="Filter by last result">
        {options.filter(key => key === filter || counts[key] || (key !== 'cancelled' && key !== 'changed')).map(key =>
          <button key={key} aria-pressed={key === filter} onClick={() => setFilter(key)} data-filter={key}>
            {labels[key]}<span>{counts[key]}</span>
          </button>)}
      </div>
      <SearchField label="Find a test" value={query} onChange={setQuery} />
      <button className="btn-primary" disabled={!!running || !installed || !shown.length}
        onClick={() => run(shown)} title={`Run ${shown.length} files in order`}>
        {filter === 'failed' ? <RotateCw size={14} /> : <Play size={14} />}{action}
        {filtered && <span>{shown.length}</span>}
      </button>
    </header>
    <div className="test-list">
      <div className="test-list-row test-list-label"><span>Test file</span><span>Result</span><span>Last run</span><span>Duration</span><span /></div>
      {shown.map(file => {
        const last = file.lastRun
        const busy = running === file.path
        return <div key={file.path} className="test-list-row">
          <Link className="test-name" to={testLink(file.path)} title={file.path}>
            <span className="test-file-glyph"><FlaskConical size={16} /></span>
            <span className="min-w-0">
              <strong className="block truncate">{file.name}</strong>
              <small className="block truncate">{file.dir === '.' ? 'Project root' : file.dir + '/'}</small>
            </span>
          </Link>
          <TestStatus file={file} active={busy} />
          <span className="test-age" title={last && new Date(last.endTimeMs).toLocaleString()}>{last ? timeAgo(last.endTimeMs) : '—'}</span>
          <span className="test-duration">{last ? fmtDuration(last.durationMs) : '—'}</span>
          <div className="test-row-actions">
            {last?.traceId && <Link className="btn-ghost btn-icon" title="View trace" aria-label={'Trace for ' + file.path}
              to={relatedLink('traces', last)}><Activity size={15} /></Link>}
            <button className="btn-secondary" aria-label={'Run ' + file.path} title={'Run ' + file.name} disabled={!installed || !!running} onClick={() => run([file])}>
              <Play size={13} /><span>Run</span>
            </button>
            <Link to={testLink(file.path)} className="btn-ghost btn-icon" title="Open test" aria-label={'Open ' + file.path}><ArrowRight size={15} /></Link>
          </div>
        </div>
      })}
      {!shown.length && <div className="test-center"><strong>No matching files</strong>
        <button className="btn-secondary" onClick={() => { setQuery(''); setFilter('all') }}>Show all tests</button></div>}
    </div>
  </>
}

export function EmptySuite({ canEdit, routes, onNew }: {
  canEdit: boolean; routes: { route: string; component: string }[]; onNew: (route?: string) => void
}) {
  const [picked, setPicked] = useState('')
  const route = picked || routes[0]?.route || '/'
  const sample = `GET ${routeUrl(route)}\ntraceparent: {{traceparent}}\nHTTP 200\n`
  return <div className="test-center">
    <span className="test-file-glyph"><FlaskConical size={23} /></span>
    <h2>Start with a request</h2>
    <p>Create a <code>.hurl</code> file in your project to test a route, check the response and follow the call in Traces.</p>
    {!!routes.length && <Dropdown aria-label="Public route" value={route} onChange={setPicked}
      options={routes.map(({ route, component }) => ({ value: route, label: `${route} · ${component}` }))} />}
    <div className="test-example">
      <header><code>tests/smoke.hurl</code><CopyButton text={sample} label="Copy example" showLabel /></header>
      <pre>{sample}</pre>
    </div>
    {canEdit ? <button className="btn-primary" onClick={() => onNew(route)}>Create test <ArrowRight size={14} /></button>
      : <p>Save the example in your project and refresh, or start the dashboard with <code>--allow-edits</code> to create it here.</p>}
  </div>
}
