import { Fragment, memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Activity, Braces, ChevronDown, ChevronRight, Clock, ScrollText, Search, Trash2, Workflow, X } from 'lucide-react'
import { useLogStore } from '../store/logContext'
import { useAppStore } from '../store/appContext'
import type { LogLine } from '../api/client'
import { componentHex } from '../componentColors'
import ComponentTabs from './ComponentTabs'
import CopyButton from './CopyButton'
import { LiveButton, PageTitle, SearchField } from './Workspace'
import './observability.css'
import { fmtTime, stripAnsi } from './traces/traceUtils'
import { CONTEXT_LINES, LEVEL_OPTS, countNewLogs, filterLogs, logLevel, type Level } from './logFilter'

// ─── Log level types and detection ───────────────────────────────────────────

export interface ParsedLine {
  id: number
  raw: LogLine
  timestamp: string | null
  timestampMs: number | null
  timeEstimated?: boolean
  level: Level | null
  source: string | null
  message: string
}

const RUST_LOG_RE  = /^(\d{4}-\d{2}-\d{2}T[\d:.]+Z)\s+(ERROR|WARN|INFO|DEBUG|TRACE)\s+(\S+):\s+([\s\S]*)$/
const TIMESTAMP_RE = /^(\d{4}-\d{2}-\d{2}T[\d:.]+Z)/

// Appending a log leaves earlier records unchanged. Keep their React keys
// stable so live traffic never resets an expanded JSON object or a copy result.
const parsed = new WeakMap<LogLine, ParsedLine>()
let seq = 0

export function parseLogLine(raw: LogLine): ParsedLine {
  const previous = parsed.get(raw)
  if (previous) return previous
  const result = parseLine(raw, ++seq)
  parsed.set(raw, result)
  return result
}

function parseLine(raw: LogLine, id: number): ParsedLine {
  const clean = stripAnsi(raw.line)

  const rust = clean.match(RUST_LOG_RE)
  if (rust) {
    const ts = parseIso(rust[1])
    return { id, raw, timestamp: fmtTime(ts), timestampMs: ts, level: rust[2] as Level, source: rust[3], message: rust[4] }
  }

  const tsMatch = clean.match(TIMESTAMP_RE)
  const ts = tsMatch ? parseIso(tsMatch[1]) : (raw.timestampMs ?? raw.receivedAt ?? null)
  const rest = tsMatch ? clean.slice(tsMatch[1].length).trimStart() : clean
  return {
    id, raw, timestamp: ts === null ? null : fmtTime(ts), timestampMs: ts,
    timeEstimated: !tsMatch && raw.timestampMs == null && ts !== null,
    level: detectLevel(clean), source: null, message: rest,
  }
}

// Word-boundary regexes prevent false positives (e.g. "thiserror" ≠ ERROR).
const RE_ERROR = /\b(?:ERROR|FATAL|PANIC)\b/
const RE_WARN  = /\bWARN(?:ING)?\b/
const RE_INFO  = /\bINFO\b/
const RE_DEBUG = /\bDEBUG\b/
const RE_TRACE = /\bTRACE\b/

function detectLevel(line: string): Level | null {
  const u = line.toUpperCase()
  if (RE_ERROR.test(u)) return 'ERROR'
  if (RE_WARN.test(u))  return 'WARN'
  if (RE_INFO.test(u))  return 'INFO'
  if (RE_DEBUG.test(u)) return 'DEBUG'
  if (RE_TRACE.test(u)) return 'TRACE'
  return null
}

function parseIso(iso: string): number { return new Date(iso).getTime() }

// ─── Visual helpers ───────────────────────────────────────────────────────────

const LEVEL_BADGE: Record<Level, string> = {
  ERROR: 'badge-red',
  WARN:  'badge-amber',
  INFO:  'badge-blue',
  DEBUG: 'badge-gray',
  TRACE: 'badge-gray',
}
const LEVEL_ROW: Record<Level, string> = {
  ERROR: 'logs-error', WARN: 'logs-warn', INFO: '', DEBUG: '', TRACE: '',
}

export function LevelBadge({ level }: { level: Level | null }) {
  if (!level) return <span className="text-slate-400 text-center" aria-label="No level">—</span>
  return (
    <span className={`inline-flex items-center justify-center badge-sm font-mono font-semibold w-14 h-5 ${LEVEL_BADGE[level]}`}>
      {level}
    </span>
  )
}

function msgColor(level: Level | null): string {
  if (level === 'ERROR') return 'text-red-700'
  if (level === 'WARN') return 'text-amber-800'
  if (level === 'TRACE') return 'text-slate-500'
  return 'text-spin-oxfordblue'
}

// ─── Search highlight ─────────────────────────────────────────────────────────

function HighlightText({ text, search }: { text: string; search: string }) {
  if (!search) return <>{text}</>
  const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`(${escaped})`, 'gi')
  const parts = text.split(re)
  if (parts.length === 1) return <>{text}</>
  return (
    <>
      {parts.map((part, i) =>
        re.test(part)
          ? <mark key={i} className="bg-amber-200 text-inherit rounded-sm px-px">{part}</mark>
          : part
      )}
    </>
  )
}

// ─── JSON detection & grouping ────────────────────────────────────────────────

interface NormalGroup { type: 'normal'; line: ParsedLine }
interface JsonGroup   { type: 'json';   lines: ParsedLine[]; parsed: unknown; prefix: string }
type RenderGroup = NormalGroup | JsonGroup

function extractInlineJSON(msg: string): { parsed: unknown; prefix: string } | null {
  const trimmed = msg.trim()
  for (let i = 0; i < trimmed.length; i++) {
    const c = trimmed[i]
    if (c !== '{' && c !== '[') continue
    try {
      const parsed = JSON.parse(trimmed.slice(i))
      return { parsed, prefix: trimmed.slice(0, i).trimEnd() }
    } catch { /* keep scanning */ }
  }
  return null
}

function buildRenderGroups(lines: ParsedLine[], gaps: Map<ParsedLine, number>): RenderGroup[] {
  const groups: RenderGroup[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    const msg  = line.message.trim()

    const inline = extractInlineJSON(msg)
    if (inline) { groups.push({ type: 'json', lines: [line], ...inline }); i++; continue }

    const lastChar = msg[msg.length - 1]
    if (lastChar === '{' || lastChar === '[') {
      const jsonAt = Math.max(msg.lastIndexOf('{'), msg.lastIndexOf('['))
      let accumulated = msg.slice(jsonAt)
      let depth = 1; let j = i + 1
      while (j < lines.length && depth > 0 && j - i < 500) {
        // A row has one source and one trace link. Never merge output
        // from concurrently running components, pipes or requests.
        const raw = lines[j].raw
        if (gaps.has(lines[j]) || raw.component !== line.raw.component || raw.stream !== line.raw.stream ||
            raw.subStream !== line.raw.subStream || raw.traceId !== line.raw.traceId ||
            raw.spanId !== line.raw.spanId) break
        const next = lines[j].message
        let quoted = false
        for (let k = 0; k < next.length; k++) {
          const c = next[k]
          if (quoted && c === '\\') { k++; continue }
          if (c === '"') quoted = !quoted
          if (quoted) continue
          if (c === '{' || c === '[') depth++
          else if (c === '}' || c === ']') depth--
        }
        accumulated += '\n' + next; j++
        if (depth === 0) break
      }
      if (depth === 0) {
        try {
          const parsed = JSON.parse(accumulated)
          groups.push({ type: 'json', lines: lines.slice(i, j), parsed, prefix: msg.slice(0, jsonAt).trimEnd() })
          i = j; continue
        } catch { /* fall through */ }
      }
    }
    groups.push({ type: 'normal', line }); i++
  }
  return groups
}

// ─── JSON syntax highlighting ─────────────────────────────────────────────────

function colorizeJSON(json: string): React.ReactNode {
  const TOKEN_RE = /("(?:[^"\\]|\\.)*")(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|(\btrue\b|\bfalse\b|\bnull\b)/g
  const parts: React.ReactNode[] = []
  let last = 0; let match: RegExpExecArray | null
  while ((match = TOKEN_RE.exec(json)) !== null) {
    if (match.index > last) parts.push(json.slice(last, match.index))
    const [full, strToken, colon, numToken, kwToken] = match
    if (strToken !== undefined) {
      if (colon) {
        parts.push(<span key={match.index} className="text-blue-600">{strToken}</span>)
        parts.push(colon)
      } else {
        parts.push(<span key={match.index} className="text-green-700">{strToken}</span>)
      }
    } else if (numToken !== undefined) {
      parts.push(<span key={match.index} className="text-orange-600">{numToken}</span>)
    } else if (kwToken !== undefined) {
      parts.push(<span key={match.index} className="text-purple-600">{kwToken}</span>)
    } else { parts.push(full) }
    last = match.index + full.length
  }
  if (last < json.length) parts.push(json.slice(last))
  return <>{parts}</>
}

// ─── Shared rows ─────────────────────────────────────────────────────────────

// Keep the header and every type of log record in the same grid. On narrow
// screens metadata sits above the message, leaving it the full reading width.
function columns(compact: boolean) {
  return compact ? 'logs-grid logs-compact' : 'logs-grid'
}

export function LogHeader({ compact }: { compact: boolean }) {
  return (
    <div className={`${columns(compact)} logs-columns font-sans`}>
      <span>Level</span>
      <span>Time</span>
      {!compact && <span>Component</span>}
      <span>Stream</span>
      <span>Message</span>
      <span className="sr-only">Actions</span>
    </div>
  )
}

function traceHref(target: '/traces' | '/app', traceId: string, spanId?: string) {
  const params = new URLSearchParams({ trace: traceId })
  if (spanId) params.set('span', spanId)
  return target + '?' + params
}

// A disclosure on the last line can open entirely below the visible pane.
// Scroll only the log viewport, keeping the trigger below its sticky header.
function revealRow(button: HTMLButtonElement) {
  requestAnimationFrame(() => {
    const row = button.closest('.logs-row')
    const pane = row?.closest('.logs-scroll')
    if (!row || !pane) return
    const bounds = pane.getBoundingClientRect()
    const overflow = row.getBoundingClientRect().bottom - bounds.bottom
    const available = button.getBoundingClientRect().top - bounds.top - 40
    if (overflow > 0 && available > 0) pane.scrollTop += Math.min(available, overflow)
  })
}

function JsonMessage({ group, pretty, search }: { group: JsonGroup; pretty: string; search: string }) {
  const [open, setOpen] = useState(() => pretty.split('\n').length <= 6)
  const keys = Object.keys(group.parsed as object)
  const summary = Array.isArray(group.parsed) ? `[${group.parsed.length} items]`
    : `{${keys.slice(0, 3).join(', ')}${keys.length > 3 ? ', …' : ''}}`
  return (
    <>
      <button
        type="button" aria-expanded={open} onClick={e => { if (!open) revealRow(e.currentTarget); setOpen(!open) }}
        className="flex items-center gap-1.5 w-full text-left text-slate-600 hover:text-spin-oxfordblue"
      >
        {open ? <ChevronDown size={14} className="shrink-0" /> : <ChevronRight size={14} className="shrink-0" />}
        <Braces size={14} className="shrink-0 text-sky-700" />
        {group.prefix && <span className="truncate"><HighlightText text={group.prefix} search={search} /></span>}
        <span className="truncate">{open ? 'JSON' : summary}</span>
        {group.lines.length > 1 && <span className="text-slate-500 shrink-0">{group.lines.length} lines</span>}
      </button>
      {open && (
        <pre className="mt-1 mb-1.5 p-3 rounded-lg bg-slate-50 border border-slate-200 overflow-x-auto text-xs leading-relaxed font-mono">
          {search ? <HighlightText text={pretty} search={search} /> : colorizeJSON(pretty)}
        </pre>
      )}
    </>
  )
}

export const LogRow = memo(function LogRow({ line, json, compact, search, color, match }: {
  color?: string
  line: ParsedLine
  json?: JsonGroup
  compact: boolean
  search: string
  match: boolean
}) {
  const { raw, level, source, timestamp, message } = line
  const component = raw.stream === 'component' ? raw.component : undefined
  const stream = raw.stream === 'component' ? raw.subStream ?? 'stdout' : raw.stream
  const [expanded, setExpanded] = useState(false)
  const pretty = json ? JSON.stringify(json.parsed, null, 2) : ''
  return (
    <div className={`${columns(compact)} logs-row group/row ${level ? LEVEL_ROW[level] : ''}`} data-expanded={expanded}>
      {match && <span className="absolute inset-y-0 left-0 w-1 bg-sky-600"><span className="sr-only">Match</span></span>}
      <LevelBadge level={level} />
      <span className="tabular-nums whitespace-nowrap"
        title={line.timeEstimated ? 'Time received in this browser. The log had no timestamp.' : undefined}>
        {line.timeEstimated && '≈'}{timestamp ?? '—'}
      </span>
      {!compact && (
        <span className="logs-component flex items-center gap-1.5 min-w-0" title={component}>
          {component ? <>
            <span className="w-1.5 h-1.5 shrink-0 rounded-full" style={{ backgroundColor: color ?? componentHex(component) }} />
            <span className="truncate text-slate-700">{component}</span>
          </> : <span className="text-slate-400">—</span>}
        </span>
      )}
      <span className="logs-stream truncate" title={stream}>{stream}</span>
      <div className={`logs-message min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere] ${msgColor(level)}`}>
        {source && (
          <span className="text-slate-500 mr-2" title={source}>
            <HighlightText text={source.split('::').pop()!} search={search} />
          </span>
        )}
        {json
          ? <JsonMessage group={json} pretty={pretty} search={search} />
          : <HighlightText text={message} search={search} />}
      </div>
      <div className="logs-actions font-sans">
        {raw.traceId && (
          <Link className="logs-map" to={traceHref('/app', raw.traceId, raw.spanId)}
            title="Show this trace on the map" aria-label="Show this trace on the map">
            <Workflow size={14} />
          </Link>
        )}
        <CopyButton text={json ? pretty : raw.line} label={json ? 'Copy JSON' : 'Copy log line'} />
        {raw.traceId && (
          <Link to={traceHref('/traces', raw.traceId, raw.spanId)}
            className="inline-flex items-center gap-1 font-semibold text-teal-700 hover:underline" aria-label="Trace"
            title={`Trace ${raw.traceId}${raw.spanId ? ' · Span ' + raw.spanId : ''}`}>
            <Activity size={13} /> <span className="logs-trace-text">Trace</span>
          </Link>
        )}
        <button type="button" aria-expanded={expanded}
          onClick={e => { if (!expanded) revealRow(e.currentTarget); setExpanded(!expanded) }}
          aria-label="Log details" title={expanded ? 'Hide log details' : 'Show log details'}>
          <ChevronDown size={15} className={expanded ? 'rotate-180' : ''} />
        </button>
      </div>
      {expanded && <LogDetails line={line} json={json} search={search} />}
    </div>
  )
})

function LogDetails({ line, json, search }: { line: ParsedLine; json?: JsonGroup; search: string }) {
  const { raw, timestampMs, source, timeEstimated } = line
  const output = json ? json.lines.map(l => l.raw.line).join('\n') : raw.line
  const fields = [
    [timeEstimated ? 'Received' : 'Timestamp', timestampMs !== null && Number.isFinite(timestampMs) && new Date(timestampMs).toISOString()],
    ['Component', raw.component],
    ['Source', source],
    ['Trace ID', raw.traceId],
    ['Span ID', raw.spanId],
  ] as const
  return (
    <div className="logs-details font-sans">
      <dl>
        {fields.map(([name, value]) => value && (
          <div key={name}>
            <dt>{name}</dt>
            <dd className="flex items-center gap-1">
              <code><HighlightText text={value} search={search} /></code>
              <CopyButton label={`Copy ${name.toLowerCase()}`} text={value} />
            </dd>
          </div>
        ))}
      </dl>
      <div className="flex items-center gap-1 font-medium">
        Raw output <CopyButton label="Copy raw output" text={output} />
      </div>
      <pre className="whitespace-pre-wrap"><HighlightText text={stripAnsi(output)} search={search} /></pre>
    </div>
  )
}

export default function LogViewer() {
  const { rawLines, clear } = useLogStore()
  const { app, colors } = useAppStore()
  const [params, setParams] = useSearchParams()
  const activeTab = params.get('component') || ''
  const fromMs = params.has('from') ? Number(params.get('from')) : null
  const toMs = params.has('to') ? Number(params.get('to')) : null
  const traceLabel = params.get('label')
  const traceId = params.get('trace')
  const spanId = params.get('span') || undefined
  const scopedTime = fromMs !== null || toMs !== null
  const compact = activeTab !== ''
  const levelFilter = logLevel(params.get('level'))
  const searchParam = params.get('search') ?? ''
  const [search, setSearch] = useState(searchParam)
  useEffect(() => setSearch(searchParam), [searchParam])
  const [context, setContext] = useState(false)
  const filtered = !!search || levelFilter !== 'ALL'
  const showContext = filtered && context
  const [pause, setPause] = useState<{ lines: ParsedLine[]; manual: boolean } | null>(null)
  useEffect(() => setPause(null), [traceId, fromMs, toMs])
  const containerRef = useRef<HTMLDivElement>(null)

  function setFilter(key: 'level' | 'component', value: string) {
    const next = new URLSearchParams(params)
    if (value) next.set(key, value)
    else next.delete(key)
    setParams(next, { replace: true })
  }

  function updateSearch(value: string) {
    setSearch(value)
    if (!value && searchParam) {
      const next = new URLSearchParams(params)
      next.delete('search')
      setParams(next, { replace: true })
    }
  }

  function clearScope() {
    const next = new URLSearchParams(params)
    for (const p of ['from', 'to', 'trace', 'span', 'label']) next.delete(p)
    setParams(next, { replace: true })
  }

  function resetFilters() {
    setSearch('')
    setContext(false)
    const next = new URLSearchParams(params)
    next.delete('level')
    next.delete('search')
    setParams(next, { replace: true })
  }

  const live = useMemo(() => rawLines.filter(l => l.line.trim()).map(parseLogLine), [rawLines])
  const snapshot = pause?.lines ?? live
  const filter = useMemo(() => ({
    component: activeTab, traceId, fromMs, toMs, level: levelFilter, query: search.toLowerCase(),
  }), [activeTab, traceId, fromMs, toMs, levelFilter, search])
  const { all: lines, visible, hits, gaps } = useMemo(() => filterLogs(snapshot, filter, showContext), [snapshot, filter, showContext])
  const pending = pause ? countNewLogs(live, snapshot, filter) : 0
  const { componentIds, badges, errors } = useMemo(() => {
    const ids = new Set(app?.components?.map(c => c.id))
    const counts = new Map<string, number>()
    for (const { raw, level } of lines) {
      const component = raw.stream === 'component' ? raw.component : undefined
      if (component) ids.add(component)
      if (level !== 'ERROR') continue
      counts.set('', (counts.get('') ?? 0) + 1)
      if (component) counts.set(component, (counts.get(component) ?? 0) + 1)
    }
    // A component link can arrive before the first matching log or manifest.
    if (activeTab !== '') ids.add(activeTab)
    const badges = Object.fromEntries([...counts].map(([id, count]) => [
      id, <span key={id} className="badge-sm badge-red font-semibold" title={`${count} ${count === 1 ? 'error' : 'errors'}`}>{count}</span>,
    ]))
    return { componentIds: [...ids], badges, errors: counts.get(activeTab) ?? 0 }
  }, [app, lines, activeTab])

  // While paused, new arrivals only change the pending count.
  const rows = useMemo(() => buildRenderGroups(visible, gaps).map(group => {
    const line = group.type === 'json' ? group.lines[0] : group.line
    const skipped = gaps.get(line)
    return (
      <Fragment key={line.id}>
        {skipped && <div className="px-5 py-1 bg-slate-50 text-slate-500 font-sans">{skipped} {skipped === 1 ? 'line' : 'lines'} omitted</div>}
        <LogRow line={line} color={colors.get(line.raw.component ?? '')} compact={compact} search={search}
          match={group.type === 'json' ? group.lines.some(l => hits.has(l)) : hits.has(line)}
          json={group.type === 'json' ? group : undefined} />
      </Fragment>
    )
  }), [visible, gaps, hits, colors, compact, search])

  // Follow the tail of the local scroll pane. The app shell must stay put.
  useLayoutEffect(() => {
    const el = containerRef.current
    if (el && !pause && !scopedTime) el.scrollTop = el.scrollHeight
  }, [rows, pause, scopedTime])

  function handleScroll() {
    const el = containerRef.current
    if (!el || scopedTime || pause?.manual) return
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 12
    if (!atBottom && !pause) setPause({ lines: snapshot, manual: false })
    if (atBottom && pause) setPause(null)
  }

  function lineSummary() {
    if (showContext) return `${hits.size} ${hits.size === 1 ? 'match' : 'matches'} · ${visible.length - hits.size} nearby`
    if (levelFilter !== 'ALL') return `${levelFilter}${levelFilter !== 'ERROR' ? ' and higher' : ' only'}`
    if (filtered) return `${visible.length} ${visible.length === 1 ? 'match' : 'matches'}`
    const last = visible[visible.length - 1]
    if (last?.timestamp) return `Last line · ${last.timeEstimated ? '≈' : ''}${last.timestamp}`
    return `${visible.length} ${visible.length === 1 ? 'line' : 'lines'}`
  }

  return (
    <div className="workspace">
      <header className="workspace-header logs-header">
        <PageTitle icon={ScrollText} tone="blue">Logs</PageTitle>
        <span className="logs-count tabular-nums" aria-label="Visible log lines">
          {visible.length}{visible.length !== lines.length && ` of ${lines.length}`}
        </span>
        {errors > 0 && <span className="badge-red logs-errors">{errors} {errors === 1 ? 'error' : 'errors'}</span>}
        <SearchField label="Filter logs" className="logs-search" placeholder="Filter logs, sources, IDs…"
          value={search} onChange={updateSearch} />
        <div className="workspace-actions">
          <button type="button" className="btn-secondary btn-icon hover:text-red-700"
            onClick={() => { setPause(null); clear() }} title="Clear all logs" aria-label="Clear all logs" disabled={!live.length}>
            <Trash2 size={15} />
          </button>
          {!scopedTime && (
            <LiveButton paused={!!pause} pending={pending} resumeLabel="Follow latest logs"
              onToggle={() => setPause(pause ? null : { lines: snapshot, manual: true })} />
          )}
        </div>
      </header>

      <div className="workspace-card logs-pane">
        {(traceId || scopedTime) && (
          <div className="flex items-center flex-wrap gap-2 logs-scope text-xs shrink-0">
            {traceId ? (
              <>
                <Link to={traceHref('/traces', traceId, spanId)} title={traceId} className="inline-flex gap-1.5 items-center font-medium text-teal-800 hover:underline">
                  <Activity size={14} /> Trace <code>{traceId.slice(0, 8)}…</code>
                </Link>
                <Link to={traceHref('/app', traceId, spanId)} title="Show this trace on the map"
                  className="inline-flex gap-1 items-center font-medium text-teal-800 hover:underline">
                  <Workflow size={14} /> Map
                </Link>
              </>
            ) : <Clock size={14} />}
            {traceLabel && <strong className="truncate max-w-full">{traceLabel}</strong>}
            {fromMs !== null && <span>From {fmtTime(fromMs)}</span>}
            {toMs !== null && <span>To {fmtTime(toMs)}</span>}
            {traceId && <span className="hidden lg:inline">Only logs with this trace ID are shown.</span>}
            <button className="btn-secondary ml-auto text-xs h-7 px-2 shrink-0" onClick={clearScope}>
              <X size={13} /> Clear filter
            </button>
          </div>
        )}

        <div className="logs-filters">
          <ComponentTabs componentIds={componentIds} activeTab={activeTab} onTabChange={tab => setFilter('component', tab)}
            allTab={{ label: 'All logs', value: '' }} badges={badges} />

          <div className="logs-controls">
            <span className="logs-level-label">Min. level</span>
            <div className="tab-group logs-levels" role="group" aria-label="Minimum log level">
              {LEVEL_OPTS.map(level => (
                <button key={level} onClick={() => setFilter('level', level === 'ALL' ? '' : level)}
                  aria-pressed={levelFilter === level}
                  title={level === 'ALL' ? 'All levels and unclassified output' : level + ' and more severe levels'}
                  className={`tab ${levelFilter === level ? 'tab-active' : ''}`}>
                  {level === 'ALL' ? 'All' : level}
                </button>
              ))}
            </div>
            {filtered && (
              <button type="button" aria-pressed={showContext} onClick={() => setContext(!context)}
                title={`Include up to ${CONTEXT_LINES} lines before and after each match within the current scope`}
                className="btn-secondary logs-context">
                Context ±{CONTEXT_LINES}
              </button>
            )}
          </div>
        </div>

        <div ref={containerRef} onScroll={handleScroll} className="logs-scroll flex-1 overflow-y-auto font-mono text-xs">
          <LogHeader compact={compact} />
          {!rows.length && (
            <div className="observability-empty font-sans">
              {filtered ? <Search size={20} /> : <ScrollText size={20} />}
              <p>{pause && pending ? 'Live updates are paused.'
                : !snapshot.length ? 'Waiting for log output…'
                : filtered ? 'No lines match these filters.'
                : traceId ? 'No logs with this trace ID.'
                : scopedTime ? 'No logs in this time range.'
                : `No invocation logs yet for “${activeTab}”.`}</p>
              {pause && pending > 0
                ? <button className="btn-secondary" onClick={() => setPause(null)}>Show latest logs</button>
                : filtered
                  ? <button onClick={resetFilters} className="btn-secondary">Reset filters</button>
                  : !snapshot.length && !pause && <span>Run the app or send a request to see output here.</span>}
            </div>
          )}
          {rows}
        </div>
        <div className="logs-footer">
          <span className="tabular-nums">{lineSummary()}</span>
          {filtered && !!rows.length && <button className="font-semibold text-teal-700 hover:underline" onClick={resetFilters}>Reset filters</button>}
          {pause && <button className="ml-auto font-semibold text-teal-700 hover:underline" onClick={() => setPause(null)}>Jump to live</button>}
          {!pause && !scopedTime && !!rows.length && <span className="ml-auto logs-hint">Scroll up to pause</span>}
        </div>
      </div>
    </div>
  )
}
