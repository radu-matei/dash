import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Link } from 'react-router-dom'
import { AlertCircle, ChevronLeft, ChevronRight, Workflow } from 'lucide-react'
import type { TraceGroup } from './types'
import { fmtTime, fmtDuration } from './traceUtils'

function DurationBar({ trace, maxDuration }: { trace: TraceGroup; maxDuration: number }) {
  return (
    <div className="flex items-center justify-end gap-3">
      <span className="font-mono text-[var(--ink)] tabular-nums text-right w-[8ch]">{fmtDuration(trace.durationMs)}</span>
      <div className="trace-track">
        <div
          className={`h-full rounded-full ${trace.hasErrors ? 'bg-red-500' : 'bg-[#4581c9]'}`}
          style={{ width: `${Math.max(trace.durationMs / maxDuration * 100, 2)}%` }}
        />
      </div>
    </div>
  )
}

function Components({ trace, colorMap, compFilter }: {
  trace: TraceGroup
  colorMap: Map<string, string>
  compFilter: string
}) {
  const others = trace.components.size - 1
  return (
    <div className="flex items-center gap-1.5 overflow-hidden text-[var(--muted)]" title={[...trace.components].join(', ')}>
      {trace.component && <>
        <span className="h-2 w-2 shrink-0 rounded-full bg-slate-400" style={{ backgroundColor: colorMap.get(trace.component) }} />
        <span className="font-mono truncate">
          {compFilter !== '' && trace.component !== compFilter && 'via '}{trace.component}
        </span>
        {others > 0 && <span className="text-[var(--muted)]">+{others}</span>}
      </>}
    </div>
  )
}

// Keep the DOM bounded under load. Filters and sorting still operate on all traces.
const PAGE_SIZE = 300

export default function TraceList({
  traces, calls, selected, colorMap, compFilter, maxDuration,
  onSelect, mapLink, compareSelection,
}: {
  traces: TraceGroup[]
  calls: Map<string, number>
  selected: string | null
  colorMap: Map<string, string>
  compFilter: string
  maxDuration: number
  onSelect: (traceId: string | null) => void
  mapLink?: (traceId: string) => string
  compareSelection?: [string, string] | null
}) {
  const help = useId()
  const [cursor, setCursor] = useState('')
  const viewport = useRef<HTMLDivElement>(null)
  const header = useRef<HTMLTableSectionElement>(null)
  const activeRow = useRef<HTMLTableRowElement>(null)
  const target = compareSelection?.[1] || compareSelection?.[0] || selected
  const index = target ? traces.findIndex(t => t.traceId === target) : -1
  const focus = index >= 0 ? target : null
  const [page, setPage] = useState(0)
  const last = Math.max(0, Math.ceil(traces.length / PAGE_SIZE) - 1)
  const start = page * PAGE_SIZE
  const end = Math.min(start + PAGE_SIZE, traces.length)

  const pageRows = traces.slice(start, end)
  const current = pageRows.some(t => t.traceId === cursor) ? cursor
    : index >= start && index < end ? focus : pageRows[0]?.traceId

  function navigate(e: KeyboardEvent<HTMLButtonElement>, i: number) {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
    const next = e.key === 'ArrowDown' ? i + 1 : e.key === 'ArrowUp' ? i - 1
      : e.key === 'Home' ? 0 : e.key === 'End' ? pageRows.length - 1 : null
    if (next === null) return
    e.preventDefault()
    if (!pageRows[next] || next === i) return
    const row = e.currentTarget.closest('tbody')?.rows[next]
    row?.querySelector('button')?.focus()
    if (selected) onSelect(pageRows[next].traceId)
  }

  // Follow a new selection or a late deep link once. A live poll can
  // change its index without taking the user away from their current page.
  useLayoutEffect(() => {
    if (focus) setPage(Math.floor(index / PAGE_SIZE))
  }, [focus])
  useLayoutEffect(() => {
    if (page > last) setPage(last)
  }, [page, last])
  useLayoutEffect(() => {
    if (viewport.current) viewport.current.scrollTop = 0
  }, [page])
  useLayoutEffect(() => {
    const pane = viewport.current
    const row = activeRow.current
    if (!pane || !row || !pane.clientHeight) return
    const height = header.current?.offsetHeight ?? 0
    const top = pane.getBoundingClientRect().top + height
    const available = pane.clientHeight - height
    const rect = row.getBoundingClientRect()
    if (rect.top < top || rect.bottom > top + available) {
      pane.scrollTop += rect.top - top - Math.max(0, (available - rect.height) / 2)
    }
  }, [page, focus])

  const table = (
    <table aria-label="Traces" aria-describedby={help} className="trace-table w-full text-xs text-left table-fixed border-collapse">
      <thead ref={header} className="trace-table-head">
        <tr>
          <th scope="col" className="trace-started">Started</th>
          <th scope="col" className="trace-operation">Root operation</th>
          <th scope="col" className="trace-components">Components</th>
          <th scope="col" className="trace-calls" title="Component calls in this trace, including internal calls">Calls</th>
          <th scope="col" className="trace-spans">Spans</th>
          <th scope="col" className="trace-elapsed">Elapsed</th>
        </tr>
      </thead>
      <tbody>
        {pageRows.map((t, i) => {
          const comparison = compareSelection?.[0] === t.traceId ? 'A' : compareSelection?.[1] === t.traceId ? 'B' : null
          const active = selected === t.traceId
          const time = (
            <span className="text-[var(--muted)] font-mono tabular-nums" title={t.timeEstimated ? 'Approximate arrival time. The span had no start time.' : t.spans[0].startTime}>
              {t.timeEstimated && '≈'}{fmtTime(t.startMs)}
            </span>
          )
          const components = <Components trace={t} colorMap={colorMap} compFilter={compFilter} />
          const count = calls.get(t.traceId) ?? 0
          const label = count === 1 ? 'call' : 'calls'
          const callLink = count > 0 && (mapLink ? <Link className="trace-call-link"
            to={mapLink(t.traceId)}
            onClick={e => e.stopPropagation()} tabIndex={t.traceId === current ? 0 : -1}
            title={`Show ${count} component ${label} on the trace map`}
            aria-label={`Show ${count} component ${label} on the map for trace ${t.traceId.slice(0, 8)}`}>
            <Workflow size={13} />{count}<span> {label}</span>
          </Link> : <span>{count} {label}</span>)
          return (
            <tr
              key={t.traceId}
              ref={t.traceId === focus ? activeRow : undefined}
              onClick={e => {
                const range = window.getSelection()
                if (range && !range.isCollapsed && e.currentTarget.contains(range.anchorNode)) return
                e.currentTarget.querySelector('button')?.focus({ preventScroll: true })
                onSelect(active ? null : t.traceId)
              }}
              className="trace-row"
              data-error={t.hasErrors}
              data-selected={active || !!comparison}
            >
              <td className="trace-started">{time}</td>
              <td className="trace-operation">
                <button
                  className="flex items-center gap-2 w-full min-w-0 text-left"
                  title={t.httpPath ?? t.rootName}
                  tabIndex={t.traceId === current ? 0 : -1}
                  onFocus={() => setCursor(t.traceId)}
                  onKeyDown={e => navigate(e, i)}
                  aria-pressed={active || !!comparison}
                >
                  {comparison && <span className="trace-letter">{comparison}</span>}
                  {t.hasErrors && <AlertCircle aria-label="Trace has errors" className="w-4 h-4 text-red-600 shrink-0" />}
                  {t.httpMethod && <span className="font-mono font-semibold text-[var(--muted)]">{t.httpMethod}</span>}
                  <span className="truncate font-mono font-medium text-[var(--ink)]">
                    {t.httpPath || t.rootName}
                  </span>
                  {t.httpStatus && (
                    <span className={`px-1.5 py-0.5 rounded-md font-mono font-medium text-[11px] ${
                      Number(t.httpStatus) >= 500 ? 'bg-red-100 text-red-800' :
                      Number(t.httpStatus) >= 400 ? 'bg-amber-100 text-amber-800' :
                      'bg-emerald-50 text-emerald-800'
                    }`}>{t.httpStatus}</span>
                  )}
                  {t.incomplete && <span className="badge-amber badge-sm" title="No root span received">Incomplete</span>}
                  {t.clientRoot && <span className="badge-gray badge-sm" title="Client operation without a recorded caller">Client</span>}
                </button>
                <div className="trace-secondary">
                  <span className="trace-time-inline">{time}</span>
                  <div className="trace-component-line max-w-full">{components}</div>
                  {callLink}
                  <span className="text-[var(--muted)]">{t.spanCount} {t.spanCount === 1 ? 'span' : 'spans'}</span>
                </div>
              </td>
              <td className="trace-components">{components}</td>
              <td className="trace-calls">{callLink || '—'}</td>
              <td className="trace-spans font-mono text-[var(--muted)]">{t.spanCount}</td>
              <td className="trace-elapsed"><DurationBar trace={t} maxDuration={maxDuration} /></td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
  return <>
    <p id={help} className="sr-only">Use the up and down arrows to move between traces on this page. Press Enter to inspect a trace and Escape to close it.</p>
    {last > 0 && (
      <nav aria-label="Trace pages" className="flex items-center px-4 py-1 gap-1 border-b border-slate-200 text-xs text-[var(--muted)]">
        <span className="tabular-nums mr-auto">{start + 1}–{end} of {traces.length} traces</span>
        <button className="btn-secondary btn-icon h-7" disabled={!page}
          aria-label="Previous page" title="Previous page" onClick={() => setPage(page - 1)}>
          <ChevronLeft size={14} />
        </button>
        <button className="btn-secondary btn-icon h-7" disabled={page === last}
          aria-label="Next page" title="Next page" onClick={() => setPage(page + 1)}>
          <ChevronRight size={14} />
        </button>
      </nav>
    )}
    <div ref={viewport} className="overflow-y-auto min-h-0">{table}</div>
  </>
}
