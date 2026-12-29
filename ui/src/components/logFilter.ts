import type { ParsedLine } from './LogViewer'

export const LEVEL_OPTS = ['ALL', 'ERROR', 'WARN', 'INFO', 'DEBUG', 'TRACE'] as const
export type LevelFilter = typeof LEVEL_OPTS[number]
export type Level = Exclude<LevelFilter, 'ALL'>
export const CONTEXT_LINES = 3

export function logLevel(value: string | null): LevelFilter {
  return LEVEL_OPTS.find(level => level === value?.toUpperCase()) ?? 'ALL'
}

interface Filter {
  component: string
  traceId: string | null
  fromMs: number | null
  toMs: number | null
  level: LevelFilter
  query: string
}

function inWindow({ raw, timestampMs }: ParsedLine, { traceId, fromMs, toMs }: Filter) {
  if (traceId && raw.traceId !== traceId) return false
  if (fromMs !== null && (timestampMs === null || timestampMs < fromMs)) return false
  if (toMs !== null && (timestampMs === null || timestampMs > toMs)) return false
  return true
}

function inComponent({ raw }: ParsedLine, { component }: Filter) {
  return !component || (raw.stream === 'component' && raw.component === component)
}

function matches({ raw, message, source, level }: ParsedLine, filter: Filter) {
  if (filter.level !== 'ALL' && (!level || LEVEL_OPTS.indexOf(level) > LEVEL_OPTS.indexOf(filter.level))) return false
  const q = filter.query
  return !q || message.toLowerCase().includes(q) || source?.toLowerCase().includes(q) ||
    raw.traceId?.toLowerCase().includes(q) || raw.spanId?.toLowerCase().includes(q)
}

export function filterLogs(lines: ParsedLine[], filter: Filter, context: boolean) {
  // Only expand within this component, trace and time range. Overlapping
  // windows share rows and a gap marks each omitted run between windows.
  const hits = new Set<ParsedLine>()
  const gaps = new Map<ParsedLine, number>()
  const all = filter.traceId || filter.fromMs !== null || filter.toMs !== null
    ? lines.filter(line => inWindow(line, filter)) : lines
  const scoped = filter.component ? all.filter(line => inComponent(line, filter)) : all
  if (!context) return { all, visible: scoped.filter(line => matches(line, filter)), hits, gaps }

  const visible: ParsedLine[] = []
  let end = 0
  scoped.forEach((line, i) => {
    if (!matches(line, filter)) return
    hits.add(line)
    const start = Math.max(0, i - CONTEXT_LINES)
    if (end > 0 && start > end) gaps.set(scoped[start], start - end)
    for (let j = Math.max(start, end); j <= i + CONTEXT_LINES && j < scoped.length; j++) visible.push(scoped[j])
    end = i + CONTEXT_LINES + 1
  })
  return { all, visible, hits, gaps }
}

// The store is a bounded ring. Count retained matches since the last visible
// snapshot, even after the store has started evicting older records.
export function countNewLogs(lines: ParsedLine[], snapshot: ParsedLine[], filter: Filter) {
  const start = lines.lastIndexOf(snapshot[snapshot.length - 1]) + 1
  let count = 0
  for (let i = start; i < lines.length; i++) {
    if (inWindow(lines[i], filter) && inComponent(lines[i], filter) && matches(lines[i], filter)) count++
  }
  return count
}
