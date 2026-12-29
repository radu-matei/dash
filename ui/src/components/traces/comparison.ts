import type { SpanNode } from './types'
import { flattenTree, fmtDuration, handlerRequest } from './traceUtils'

/** Match repeated calls to the same operation at the same depth in order.
 * Keep every unmatched step visible. */
export function matchSpanTrees(treeA: SpanNode[], treeB: SpanNode[]) {
  const operation = ({ span, depth, request }: SpanNode) => {
    const { method, path } = request ?? handlerRequest(span)
    return JSON.stringify([depth, span.scope ?? 'spin', span.name, span.attrs?.component_id, method, path])
  }
  const flatB = flattenTree(treeB)
  const pending = new Map<string, SpanNode[]>()
  for (let i = flatB.length - 1; i >= 0; i--) {
    const key = operation(flatB[i])
    const list = pending.get(key) ?? []
    list.push(flatB[i])
    pending.set(key, list)
  }
  const unmatched = new Set(flatB)
  const rows: { a?: SpanNode; b?: SpanNode }[] = []
  for (const a of flattenTree(treeA)) {
    const b = pending.get(operation(a))?.pop()
    if (b) unmatched.delete(b)
    rows.push({ a, b })
  }
  for (const b of unmatched) rows.push({ b })
  return rows
}

export function deltaText(delta: number) {
  if (Math.abs(delta) < 0.000001) return '—'
  return (delta > 0 ? '+' : '−') + fmtDuration(Math.abs(delta))
}
