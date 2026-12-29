import { SearchField } from '../Workspace'
import { useLayoutEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  Activity, ArrowRight, Check, ChevronDown, ChevronRight, ChevronUp,
  CircleAlert, ExternalLink, Focus, Pause, Play, Radio, Timer, X,
} from 'lucide-react'
import { fmtDuration, fmtTime } from '../traces/traceUtils'
import { callOrigin, sourceName } from './activity'
import CallControls from './CallControls'
import type { History } from './useHistory'
import type { Invocation } from './model'
import './callActivity.css'

interface Props {
  history: History
  ready: boolean
  error: string | null
  trace: string
}

export default function CallActivity({ history, ready, error, trace }: Props) {
  const { current, steps, position, seek, mode, follow, live, unseen, canStep, playFrom } = history
  const { offset, mapCalls, query, failures, filter, filtered, focus, watching, toggleWatch } = history
  const playing = mode === 'playing'
  const { controlPosition, ended } = history
  const [minimized, setMinimized] = useState(false)
  const list = useRef<HTMLDivElement>(null)
  const hasCalls = !!current
  const browsing = useRef(false)

  // Keep the highlighted row in view without scrolling the surrounding page.
  useLayoutEffect(() => {
    const el = list.current
    const row = el?.querySelector<HTMLElement>('[aria-current=true]')
    if (!el || !row) return
    if (browsing.current) {
      browsing.current = false
      return
    }
    if (live) el.scrollTop = el.scrollHeight
    else if (row.offsetTop < el.scrollTop) el.scrollTop = row.offsetTop
    else if (row.offsetTop + row.offsetHeight > el.scrollTop + el.clientHeight) {
      el.scrollTop = row.offsetTop + row.offsetHeight - el.clientHeight
    }
  }, [position, current?.key, steps.length, live, minimized])

  const state = live ? error ? 'Reconnecting' : ready ? trace ? 'Following trace' : 'Live' : 'Connecting'
    : playing ? 'Playing' : mode === 'finished' ? 'Finished' : 'Paused'
  const longest = steps.reduce((best, c, i) => c.duration > steps[best].duration ? i : best, 0)
  const maxDuration = steps[longest]?.duration ?? 0
  const failed = mapCalls.filter(c => c.failed).length
  const clipped = mapCalls.length > steps.length
  const searching = query.length > 0 || failures
  const jump = steps.length > 1 && <button type="button" className="call-longest"
    onClick={() => show(longest)} title="Jump to the longest handler in this list">
    <Timer size={12} />Longest
  </button>
  const show = (i: number, play = false) => {
    setMinimized(false)
    seek(i, play)
  }
  const holdPosition = () => {
    const el = list.current
    if (live && el && el.scrollTop + el.clientHeight < el.scrollHeight - 4) {
      browsing.current = true
      seek(position)
    }
  }
  const linkToTrace = (call: Invocation) => '/traces?' + new URLSearchParams({ trace: call.traceId, span: call.spanId })

  return (
    <section className="call-activity" aria-label="Component calls">
      <div className="call-header">
        <button type="button" className="call-heading" aria-expanded={!minimized} aria-controls="call-log"
          onClick={() => setMinimized(v => !v)} title={minimized ? 'Show recent calls' : 'Hide recent calls'}>
          {minimized ? <ChevronRight size={15} /> : <ChevronDown size={15} />}
          {focus ? 'Calls to ' + focus : 'Component calls'}
          {hasCalls && <span className="text-xs text-slate-500 tabular-nums">{clipped ? `${offset + 1}–${offset + steps.length} of ${mapCalls.length}` : steps.length}</span>}
        </button>
        <span role="status" title={live ? 'Completed handlers in start order. Spin may report several together.' : undefined} className={`call-mode ${live && !error && ready ? 'following' : playing ? 'playing' : ''}`}>
          {playing ? <Play size={11} /> : live ? <i /> : mode === 'finished' ? <Check size={12} /> : <Pause size={11} />}{state}
        </span>
        {!live && <span className="text-xs tabular-nums">Call {offset + position + 1} of {mapCalls.length}</span>}
        {!minimized && !watching && jump}
        {live && !minimized && !watching && (hasCalls || searching) &&
          <SearchField className="call-filter" label="Filter calls" placeholder="Filter calls…" value={query}
            title="Filter by entry, internal, detached, unknown, operation, caller, component, status or ID"
            onChange={value => filter(value, failures)} />}
        {live && !minimized && !watching && (failed > 0 || failures) &&
          <button type="button" className="call-failed" aria-pressed={failures} title="Only show failed calls"
            onClick={() => filter(query, !failures)}><CircleAlert size={13} />{failed} failed{failures && <X size={12} />}</button>}
        {!live && <span className="call-hint">{playing ? 'One handler per step. No requests are sent.' :
          filtered ? 'Filtered calls' : trace ? 'Select the call again to clear it.' : 'Select the call again to resume.'}</span>}
        {hasCalls && !watching && <div className="call-actions">
          {canStep && <CallControls position={controlPosition} ended={ended} playing={playing} playFrom={playFrom}
            show={(index, play) => show(index - (trace ? offset : 0), play)} />}
          {!trace && (live ?
            <button type="button" className="btn-secondary btn-sm" onClick={() => show(position)}
              title="Hold the map on the latest call. New calls continue to arrive."><Pause size={13} />Pause live</button> :
            <button type="button" className="btn-primary btn-sm" onClick={follow}>
              <Radio size={14} />Resume live{unseen > 0 && <span> · {unseen} new</span>}
            </button>)}
          {trace && unseen > 0 && <button type="button" className="btn-secondary btn-sm" onClick={follow}
            title="Show the latest calls in this trace"><Radio size={14} />{unseen} new</button>}
        </div>}
      </div>
      {watching && <div className="watch-call" role="status">
        <Radio size={15} /><span>Waiting for a new trace{query.trim() && <> matching “{query}”</>}{failures && ' with a failed call'}. Send a request to your app.</span>
        <Link className="overview-link ml-auto" to="/tests" target="_blank" rel="noopener">HTTP Tests <ExternalLink size={12} /></Link>
        <button type="button" className="btn-secondary btn-sm" onClick={toggleWatch}><X size={14} />Cancel</button>
      </div>}
      <div id="call-log" hidden={minimized}>
        {!hasCalls && watching ? null : !hasCalls && filtered ? <div className="call-empty">
          <button type="button" className="overview-link" onClick={() => searching ? filter('', false) : history.setFocus('')}>{searching ? 'Reset filters' : 'Show all components'}</button>
        </div> : !hasCalls ? <div className="call-empty">
          <Activity size={17} />
          {!ready ? 'Connecting to Spin…' : trace ? 'Waiting for a completed handler in this trace.' : 'Send a request to start following traffic.'}
          {!trace && !watching && <Link to="/tests" className="overview-link ml-auto" target="_blank" rel="noopener">HTTP Tests <ExternalLink size={12} /></Link>}
        </div> : <>
          <div className="call-columns">
            <span className="inline-flex items-center gap-1">Started <ChevronUp size={12} /></span>
            <span>Operation</span>
            <span>Caller → Component</span>
            <span>Status</span>
            <span className="call-duration-heading">Duration {jump}</span>
            <span />
          </div>
          <div className="call-rows" ref={list} role="list" aria-label="Completed calls in start order"
            onScroll={holdPosition}>
            {steps.map((call, i) => {
              const selected = position === i
              const entry = callOrigin(call) === 'entry'
              const caller = entry ? sourceName(call.source) + ' entry' :
                sourceName(call.source) ?? (call.chained ? 'Internal · caller unknown' : 'Unknown caller')
              const description = [caller, call.component].filter(Boolean).join(' → ')
              const label = [fmtTime(call.start), call.operation, description, call.failed ? 'Failed' : call.status, fmtDuration(call.duration)].filter(Boolean).join(' · ')
              return <div key={call.key} className="call-row" role="listitem" aria-current={selected}>
                <button type="button" className="call-select" aria-label={label} title={selected && !live ? (trace ? 'Clear selection' : 'Resume live') : 'Highlight ' + label} onClick={() => selected && !live ? follow() : seek(i)}
                  onKeyDown={e => {
                    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
                    e.preventDefault()
                    const next = i + (e.key === 'ArrowUp' ? -1 : 1)
                    const target = next + (trace ? offset : 0)
                    if (target < 0 || target >= (trace ? mapCalls : steps).length) return
                    seek(next)
                    requestAnimationFrame(() => list.current?.querySelector<HTMLButtonElement>('[aria-current=true] .call-select')?.focus({ preventScroll: true }))
                  }} />
                <time dateTime={call.time}>{fmtTime(call.start)}</time>
                <strong className="truncate">{call.operation}</strong>
                <span className="call-route">
                  <span className={entry ? 'shrink-0 text-teal-700' : 'truncate text-slate-500'}>{caller}</span><ArrowRight size={13} />
                  <span className="truncate font-medium">{call.component}</span>
                </span>
                <span className="call-status">
                  {call.failed ? <span className="badge-red"><CircleAlert size={11} />{call.status || 'Failed'}</span>
                    : call.status ? <span className={Number(call.status) >= 400 ? 'badge-amber' : 'badge-green'}>{call.status}</span> : <span className="text-slate-500" title="No HTTP status exported">—</span>}
                </span>
                <span className="call-duration">
                  <span>{fmtDuration(call.duration)}</span>
                  <span className="duration-track" aria-hidden="true"><i data-failed={call.failed}
                    style={{ width: `${maxDuration ? 100 * call.duration / maxDuration : 0}%` }} /></span>
                </span>
                <span className="call-links">
                  {!trace && <Link title="Isolate trace on the map" aria-label="Isolate trace"
                    to={'/app?' + new URLSearchParams({ trace: call.traceId, span: call.spanId, ...(focus && { focus }) })}><Focus size={14} /><span>Isolate</span></Link>}
                  <Link to={linkToTrace(call)} title="View this call in Traces">View trace <ArrowRight size={12} /></Link>
                </span>
              </div>
            })}
          </div>
        </>}
      </div>
    </section>
  )
}
