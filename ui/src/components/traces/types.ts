import type { Span } from '../../api/client'

export interface TraceGroup {
  traceId: string
  rootName: string
  component: string
  /** All unique components that contributed spans to this trace. */
  components: Set<string>
  startMs: number
  endMs: number
  durationMs: number
  /** Time spent in the HTTP root, which can finish before the last child span. */
  responseMs?: number
  /** The exported trace starts at a client operation without its caller. */
  clientRoot: boolean
  spanCount: number
  hasErrors: boolean
  /** No root span (without parentId) ever arrived — the trace is grouped by
   *  trace id and titled from its earliest span, but its parent context was
   *  likely dropped upstream. */
  incomplete: boolean
  /** The span providing this trace's start timestamp had no plausible
   *  timestamp of its own; startMs reflects when the receiver got it. */
  timeEstimated: boolean
  spans: Span[]
  httpMethod?: string
  httpStatus?: string
  /** Request path extracted from root-span attrs (url.path / http.target / http.route). */
  httpPath?: string
}

export interface SpanNode {
  span: Span
  children: SpanNode[]
  depth: number
  /** A chained handler's HTTP operation may be recorded only on its caller. */
  request?: { method?: string; path?: string }
}
