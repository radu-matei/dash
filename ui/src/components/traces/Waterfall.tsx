import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle, ArrowLeft, ChevronDown, ChevronRight, ChevronUp, ChevronsDownUp,
  ChevronsUpDown, Cpu,
} from 'lucide-react'
import type { TraceGroup, SpanNode } from './types'
import {
  buildTree, flattenTree, focusCall, handlerOrdinals, matchesSpan, spanComponent, spanFailed, descendantCount,
  fmtDuration, fmtTime, startDeltaMs, httpUrlFromAttrs, httpPathFromAttrs, EXEC_WASM_PREFIX,
} from './traceUtils'
import { SearchField } from '../Workspace'
import SpanDetail from './SpanDetail'

const INDENT = 14
const MAX_INDENTS = 8
const NAME_COLUMN = 'w-1/2 md:w-[clamp(16rem,44%,34rem)] shrink-0'
const DURATION_COLUMN = 'w-16 md:w-20 shrink-0 pl-1 pr-2 md:pr-3 text-right'
const TICKS = [0, 25, 50, 75, 100]

interface Row {
  node: SpanNode
  /** One vertical tree guide for each visible ancestor with more siblings. */
  guides: boolean[]
}

function annotate(nodes: SpanNode[], collapsed: Set<string>): Row[] {
  const out: Row[] = []
  function visit(node: SpanNode, guides: boolean[]) {
    out.push({ node, guides })
    if (!collapsed.has(node.span.spanId)) {
      node.children.forEach((child, i) => {
        visit(child, [...guides, i < node.children.length - 1].slice(-MAX_INDENTS))
      })
    }
  }
  nodes.forEach(root => visit(root, []))
  return out
}

function Guides({ guides }: { guides: boolean[] }) {
  return guides.map((continues, i) => {
    const branch = i === guides.length - 1
    if (!continues && !branch) return null
    return (
      <span
        key={i} className="absolute top-0 border-l border-slate-200"
        style={{ left: 21 + i * INDENT, height: continues ? '100%' : '50%' }}
      >
        {branch && <span className="absolute right-0 w-2 h-px bg-slate-200 translate-x-full" style={{ top: continues ? '50%' : '100%' }} />}
      </span>
    )
  })
}

function SpanName({ node, component, color, ordinal, open }: {
  node: SpanNode; component?: string; color: string; ordinal?: string; open: boolean
}) {
  const { span, request } = node
  const attrs = span.attrs ?? {}
  const handler = !!request
  const method = request?.method ?? attrs['http.request.method'] ?? attrs['http.method']
  const status = attrs['http.response.status_code'] ?? attrs['http.status_code']
  const path = handler ? request.path : httpPathFromAttrs(attrs)
  const url = httpUrlFromAttrs(attrs)
  const call = handler && path ? [method, path].filter(Boolean).join(' ') : ''
  const name = handler ? call || component
    : method && path && !span.parentId ? method + ' ' + path : span.name
  const extra = !handler && url && !name?.includes(url) ? url : ''
  const failed = spanFailed(span)
  return (
    <button
      className="flex items-center gap-1.5 min-w-0 flex-1 text-left py-2 font-mono"
      title={[span.name, call || extra, component].filter(Boolean).join(' · ')}
      aria-expanded={open}
    >
      {failed ? <AlertCircle aria-label="Error" className="w-3.5 h-3.5 text-red-600 shrink-0" />
       : handler ? <Cpu className="w-3.5 h-3.5 shrink-0" style={{ color }} />
       : <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: color }} />}
      <span className={`truncate ${failed ? 'text-red-700' : 'text-spin-oxfordblue'} ${handler ? 'font-semibold' : ''} ${method && method === name ? 'shrink-0' : ''}`}>
        {name}
      </span>
      {ordinal && <span className="text-[11px] text-[var(--muted)] tabular-nums" title="Occurrence of this component, method and path">{ordinal}</span>}
      {extra && <span className="truncate text-[var(--muted)]">{extra}</span>}
      {status && <span className={failed ? 'text-red-700' : 'text-emerald-700'}>{status}</span>}
      {component && component !== name && (
        <span className="ml-auto max-w-[43%] shrink-0 truncate text-[var(--muted)] hidden sm:block">{component}</span>
      )}
    </button>
  )
}

export default function Waterfall({
  trace, colorMap, selectedSpanId, onSelectSpan,
}: {
  trace: TraceGroup
  colorMap: Map<string, string>
  selectedSpanId: string | null
  onSelectSpan: (id: string | null) => void
}) {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [handlersOnly, setHandlersOnly] = useState(false)
  const [focusId, setFocusId] = useState<string | null>(null)
  const [compactId, setCompactId] = useState<string | null>(null)
  const [spanSearch, setSpanSearch] = useState('')
  const [activeMatchIdx, setActiveMatchIdx] = useState(0)
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map())
  const viewport = useRef<HTMLDivElement>(null)
  const columnHeader = useRef<HTMLDivElement>(null)
  // Scroll within the waterfall only. scrollIntoView would also move the
  // containing dashboard, hiding the page controls and navigation.
  function reveal(id: string) {
    const row = rowRefs.current.get(id)
    const body = viewport.current
    if (row && body) {
      const header = columnHeader.current?.offsetHeight ?? 0
      // Leave up to two preceding rows for context if the full detail fits.
      const context = Math.max(0, Math.min(66, body.clientHeight - header - row.offsetHeight))
      body.scrollTop += row.getBoundingClientRect().top - body.getBoundingClientRect().top - header - context
    }
  }
  const tree = useMemo(() => buildTree(trace.spans), [trace.spans])
  const allFlat = useMemo(() => flattenTree(tree), [tree])
  const focusRoot = focusId && allFlat.find(n => n.span.spanId === focusId)
  const focus = useMemo(() => focusRoot ? focusCall(focusRoot) : null, [focusRoot])
  const nodes = focus?.nodes ?? allFlat
  const handlers = useMemo(() => nodes
    .filter(n => n.span.name.startsWith(EXEC_WASM_PREFIX))
    .sort((a, b) => startDeltaMs(a.span.startTime, b.span.startTime)), [nodes])
  const ordinals = useMemo(() => handlersOnly ? handlerOrdinals(handlers) : null, [handlersOnly, handlers])
  const failures = useMemo(() => trace.spans.filter(spanFailed), [trace.spans])
  const failureIndex = failures.findIndex(s => s.spanId === selectedSpanId)

  // Search all branches, including collapsed children. Restore the user's
  // collapse state when search is cleared.
  const rows = useMemo(() => handlersOnly
    ? handlers.map(node => ({ node, guides: [] }))
    : annotate(focusRoot ? [focusRoot] : tree, spanSearch ? new Set() : collapsed),
  [handlersOnly, handlers, tree, focusRoot, spanSearch, collapsed])

  // Follow a deep link even if the span arrives late. Reveal only its ancestor
  // chain, keeping unrelated collapsed branches and subsequent scroll intact.
  function showSpan(id: string) {
    const node = allFlat.find(n => n.span.spanId === id)
    if (!node) return
    if (!nodes.includes(node)) setFocusId(null)
    if (!node.span.name.startsWith(EXEC_WASM_PREFIX)) setHandlersOnly(false)
    if (collapsed.size) {
      const byId = new Map(allFlat.map(n => [n.span.spanId, n.span.parentId]))
      const next = new Set(collapsed)
      for (let parent = node.span.parentId; parent; parent = byId.get(parent)) next.delete(parent)
      setCollapsed(next)
    }
  }
  const selectedPresent = !!selectedSpanId && allFlat.some(n => n.span.spanId === selectedSpanId)
  const selectedVisible = selectedPresent && rows.some(r => r.node.span.spanId === selectedSpanId)
  useEffect(() => {
    setCompactId(null)
    if (selectedSpanId && selectedPresent && !selectedVisible) showSpan(selectedSpanId)
  }, [selectedSpanId, selectedPresent])
  useEffect(() => {
    if (selectedSpanId && selectedVisible) reveal(selectedSpanId)
  }, [selectedSpanId, selectedVisible, focusId])

  function jumpToFailure(direction: -1 | 0 | 1) {
    const base = failureIndex < 0 && direction < 0 ? 0 : failureIndex
    const { spanId } = failures[direction === 0 ? 0 : (base + direction + failures.length) % failures.length]
    setSpanSearch('')
    setHandlersOnly(false)
    setCompactId(null)
    showSpan(spanId)
    if (selectedSpanId === spanId) reveal(spanId)
    else onSelectSpan(spanId)
  }

  function focusOn(id: string) {
    setFocusId(id)
    // Keep the selected span in the URL and summary, while leaving room
    // for the children of the call that the developer just isolated.
    setCompactId(id)
    setCollapsed(new Set())
    setHandlersOnly(false)
    setSpanSearch('')
  }
  const matches = useMemo(() => {
    const ids = new Set<string>()
    if (!spanSearch) return ids
    const q = spanSearch.toLowerCase()
    for (const { node: { span, request } } of rows) {
      if (matchesSpan(span, q) || request?.path?.toLowerCase().includes(q) ||
        request?.method?.toLowerCase().includes(q)) ids.add(span.spanId)
    }
    return ids
  }, [rows, spanSearch])
  const activeIdx = matches.size ? activeMatchIdx % matches.size : 0
  const activeId = Array.from(matches)[activeIdx]
  function stepMatch(direction: -1 | 1) {
    if (!matches.size) return
    const next = (activeIdx + direction + matches.size) % matches.size
    if (next === activeIdx) reveal(activeId)
    else setActiveMatchIdx(next)
  }
  useEffect(() => {
    if (activeId) reveal(activeId)
  }, [activeId])

  // The flat tree is parent-first, so unnamed children can inherit their
  // component directly from their parent, even through multiple levels.
  const components = useMemo(() => {
    const mapping = new Map<string, string>()
    for (const { span } of allFlat) {
      const explicit = spanComponent(span)
      const inherited = span.parentId ? mapping.get(span.parentId) : trace.clientRoot ? undefined : trace.component
      const component = explicit && (explicit !== 'spin' || span.name.startsWith(EXEC_WASM_PREFIX) || span.attrs?.component_id) ? explicit : inherited
      if (component) mapping.set(span.spanId, component)
    }
    return mapping
  }, [allFlat, trace.component, trace.clientRoot])

  const parents = useMemo(() => new Set(nodes.filter(n => n.children.length).map(n => n.span.spanId)), [nodes])
  function toggleCollapse(spanId: string) {
    const next = new Set(collapsed)
    if (next.has(spanId)) next.delete(spanId)
    else next.add(spanId)
    setCollapsed(next)
  }

  const origin = focus?.origin ?? trace.spans[0].startTime
  const durMs = focus?.durationMs ?? trace.durationMs
  const depth = Math.max(...allFlat.map(n => n.depth), 0) + 1
  const ticks = durMs < 4 ? [0, 100] : TICKS

  return (
    <div className="text-xs flex-1 min-h-0 flex flex-col overflow-y-auto">
      {selectedSpanId && !selectedPresent && (
        <div role="status" className="flex items-center justify-between gap-2 px-4 py-1 bg-amber-50 text-amber-900">
          <span className="truncate">Span {selectedSpanId} was not found in this trace.</span>
          <button className="btn-ghost text-xs py-0.5" onClick={() => onSelectSpan(null)}>Dismiss</button>
        </div>
      )}
      <div className="trace-summary">
        {failures.length > 0 && (
          <div className="flex items-center rounded-md bg-red-50 text-red-800 shrink-0" role="group" aria-label="Failed spans">
            <button
              className="inline-flex items-center gap-1.5 px-2 h-7 rounded-md hover:bg-red-100 font-medium tabular-nums"
              onClick={() => jumpToFailure(0)}
              title="Jump to the first failed span"
            >
              <AlertCircle className="w-3.5 h-3.5" />
              <span aria-live="polite">{failureIndex >= 0 && failures.length > 1 && `${failureIndex + 1}/`}{failures.length} failed</span>
            </button>
            {failures.length > 1 && <>
              <button onClick={() => jumpToFailure(-1)} title="Previous failed span" aria-label="Previous failed span" className="rounded-md hover:bg-red-100 p-1.5">
                <ChevronUp className="w-4 h-4" />
              </button>
              <button onClick={() => jumpToFailure(1)} title="Next failed span" aria-label="Next failed span" className="rounded-md hover:bg-red-100 p-1.5">
                <ChevronDown className="w-4 h-4" />
              </button>
            </>}
          </div>
        )}
        <div className="flex gap-4">
          {trace.responseMs !== undefined && (
            <span title="Duration of the HTTP root span">Response <strong className="text-spin-oxfordblue font-mono">{fmtDuration(trace.responseMs)}</strong></span>
          )}
          <span title="Time between the earliest start and the last recorded span ending, including background work">
            Elapsed <strong className="text-spin-oxfordblue font-mono">{fmtDuration(trace.durationMs)}</strong>
          </span>
        </div>
        <span>Started <strong className="font-mono font-medium text-spin-oxfordblue">{trace.timeEstimated && '≈'}{fmtTime(trace.startMs)}</strong></span>
        <span>Depth <strong className="font-mono font-medium text-spin-oxfordblue">{depth}</strong></span>
        {trace.components.size > 3 ? (
          <span title={[...trace.components].join(', ')}>{trace.components.size} components</span>
        ) : [...trace.components].map(c => (
          <span key={c} className="flex items-center gap-1.5 font-mono max-w-full">
            <span className="w-2 h-2 rounded-full shrink-0 bg-slate-400" style={{ backgroundColor: colorMap.get(c) }} /><span className="truncate" title={c}>{c}</span>
          </span>
        ))}
      </div>
      <div className="trace-span-tools">
        {focus && (
          <button
            className="btn-secondary text-xs px-2 text-teal-800"
            onClick={() => { setFocusId(null); setCompactId(null); setHandlersOnly(false); setCollapsed(new Set()) }}
            title="Restore all spans and the full timeline"
          >
            <ArrowLeft className="w-3.5 h-3.5" /> Full trace
          </button>
        )}
        <span className="font-semibold text-spin-oxfordblue">{focus && `${nodes.length} of `}{trace.spanCount} {trace.spanCount === 1 ? 'span' : 'spans'}</span>
        {handlers.length > 0 && (
          <button
            onClick={() => { setHandlersOnly(!handlersOnly); setActiveMatchIdx(0) }}
            aria-pressed={handlersOnly}
            title="Show component handlers in start order on the current time scale"
            className="btn-secondary trace-filter text-xs px-2"
          >
            <Cpu className="w-3.5 h-3.5 max-sm:hidden" /> Handlers only · {handlers.length}
          </button>
        )}
        {parents.size > 0 && !handlersOnly && (
          <div className="flex items-center">
            <button disabled={!!spanSearch} onClick={() => setCollapsed(parents)} className="btn-ghost btn-icon" title="Collapse all" aria-label="Collapse all">
              <ChevronsDownUp className="w-3.5 h-3.5" />
            </button>
            <button disabled={!!spanSearch} onClick={() => setCollapsed(new Set())} className="btn-ghost btn-icon" title="Expand all" aria-label="Expand all">
              <ChevronsUpDown className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
        <div className="trace-find">
          <SearchField
            label="Find span" placeholder="Find span…" value={spanSearch}
            title="Press Enter for the next match or Shift + Enter for the previous one"
            onChange={value => { setSpanSearch(value); setActiveMatchIdx(0) }}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing && matches.size) {
                e.preventDefault()
                stepMatch(e.shiftKey ? -1 : 1)
              }
            }}
          />
          {spanSearch && <>
            <span className="tabular-nums mx-1.5" role="status">{matches.size ? `${activeIdx + 1} of ${matches.size}` : 'No matches'}</span>
            <button type="button" className="btn-ghost btn-icon" title="Previous match (Shift + Enter)" aria-label="Previous match"
              disabled={!matches.size} onClick={() => stepMatch(-1)}><ChevronUp size={15} /></button>
            <button type="button" className="btn-ghost btn-icon" title="Next match (Enter)" aria-label="Next match"
              disabled={!matches.size} onClick={() => stepMatch(1)}><ChevronDown size={15} /></button>
          </>}
        </div>
      </div>
      <div ref={viewport} className="flex-1 min-h-32 overflow-auto">
        <div className="min-w-[16rem] md:min-w-[30rem]">
          <div ref={columnHeader} className="trace-table-head flex items-center">
            <div className={`${NAME_COLUMN} px-4`}>{handlersOnly ? 'Handler' : 'Span'}</div>
            <div className={DURATION_COLUMN}>Duration</div>
            <div className="flex-1 relative mr-5 h-4 font-mono font-normal text-[11px]">
              {ticks.map(p => (
                <span key={p} className={`absolute ${p > 0 && p < 100 ? 'max-md:hidden' : ''}`} style={{ left: `${p}%`, transform: `translateX(-${p === 0 || p === 100 ? p : 50}%)` }}>
                  {p === 0 ? '0' : fmtDuration(durMs * p / 100)}
                </span>
              ))}
            </div>
          </div>
          {rows.map(({ node, guides }) => {
            const { span } = node
            const left = durMs ? Math.max(0, Math.min(100, startDeltaMs(span.startTime, origin) * 100 / durMs)) : 0
            const width = durMs ? Math.min(100 - left, span.durationMs * 100 / durMs) : 0
            const component = components.get(span.spanId)
            const color = (component && colorMap.get(component)) || '#64748b'
            const failed = spanFailed(span)
            const selected = span.spanId === selectedSpanId
            const open = selected && compactId !== span.spanId
            const hasChildren = !handlersOnly && node.children.length > 0
            const isCollapsed = !spanSearch && hasChildren && collapsed.has(span.spanId)
            return (
              <div key={span.spanId} className="scroll-mt-8" ref={el => {
                if (el) rowRefs.current.set(span.spanId, el)
                else rowRefs.current.delete(span.spanId)
              }}>
                <div
                  onClick={() => selected && !open ? setCompactId(null) : onSelectSpan(open ? null : span.spanId)}
                  className="trace-row flex items-center"
                  data-error={failed}
                  data-selected={selected}
                  data-match={activeId === span.spanId ? 'current' : matches.has(span.spanId) ? 'other' : undefined}
                >
                  <div className={`${NAME_COLUMN} flex items-center gap-1 pr-2 overflow-hidden relative max-md:!pl-1`} style={{ paddingLeft: 11 + guides.length * INDENT }}>
                    <span className="hidden md:contents"><Guides guides={guides} /></span>
                    {hasChildren ? (
                      <button
                        className="shrink-0 w-5 h-7 text-[var(--muted)] hover:text-spin-oxfordblue flex items-center justify-center"
                        onClick={e => { e.stopPropagation(); toggleCollapse(span.spanId) }}
                        title={isCollapsed ? 'Expand children' : 'Collapse children'} disabled={!!spanSearch}
                        aria-expanded={!isCollapsed}
                      >
                        {isCollapsed ? <ChevronRight className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                      </button>
                    ) : !handlersOnly && <span className="w-5 shrink-0" />}
                    <SpanName node={node} component={component} color={color} ordinal={ordinals?.get(span.spanId)} open={open} />
                    {isCollapsed && <span className="shrink-0 font-mono text-slate-600 px-1 rounded bg-slate-100">+{descendantCount(node)}</span>}
                  </div>
                  <span className={`${DURATION_COLUMN} font-mono text-slate-600`}>{fmtDuration(span.durationMs)}</span>
                  <div className="flex-1 relative self-stretch mr-5 min-h-9 border-x border-[#e7edf5]">
                    {ticks.slice(1, -1).map(p => (
                      <div key={p} className="absolute inset-y-0 w-px bg-[#e7edf5]" style={{ left: `${p}%` }} />
                    ))}
                    <div
                      className="absolute top-1/2 -translate-y-1/2 h-3.5 rounded-[4px] opacity-90 min-w-[3px]"
                      style={{ left: `min(${left}%, 100% - 3px)`, width: `${width}%`, backgroundColor: failed ? '#dc2626' : color }}
                      title={`${span.name} · ${fmtDuration(span.durationMs)}`}
                    />
                  </div>
                </div>
                {open && <SpanDetail
                  node={node} colorMap={colorMap} effectiveColor={color} effectiveComponent={component}
                  onFocus={node.children.length && node !== focusRoot && (tree.length > 1 || node.depth > 0)
                    ? () => focusOn(span.spanId) : undefined}
                  onClose={() => onSelectSpan(null)}
                />}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
