import { useEffect, useState } from 'react'
import { getTraces, type Span } from '../../api/client'

interface LiveSpans {
  allSpans: Span[]
  ready: boolean
  error: string | null
}

interface SpanBatch {
  reset: boolean
  limit: number
  spans: Array<Span & { durationNs?: number }>
}

export function useLiveSpans() {
  const [state, setState] = useState<LiveSpans>({ allSpans: [], ready: false, error: null })
  useEffect(() => subscribeSpans(setState), [])
  return state
}

// One connection per mounted overview. Coalesce bursts into a single render
// per frame and discard all work from an old mount (including StrictMode).
export function subscribeSpans(publish: (state: LiveSpans) => void) {
  const ctrl = new AbortController()
  let source: EventSource | null = null
  let allSpans: Span[] = []
  let pollTimer: number
  let frame: number | null = null

  function update(error: string | null = null) {
    if (frame !== null) cancelAnimationFrame(frame)
    frame = null
    if (!ctrl.signal.aborted) publish({ allSpans, ready: true, error })
  }

  // Older dashboards serve the SPA on unknown routes. EventSource reports
  // that MIME mismatch as CLOSED, unlike a transient reconnect (CONNECTING).
  async function poll() {
    try {
      allSpans = await getTraces(ctrl.signal)
      update()
    } catch (e) {
      update((e as Error).message)
    }
    if (!ctrl.signal.aborted) pollTimer = window.setTimeout(poll, 3000)
  }

  function fallback() {
    source?.close()
    source = null
    if (!ctrl.signal.aborted) poll()
  }

  try {
    source = new EventSource('/api/traces/stream')
    source.onmessage = event => {
      if (!source) return
      try {
        const { reset, spans, limit }: SpanBatch = JSON.parse(event.data)
        if (!Array.isArray(spans) || !Number.isInteger(limit) || limit < 1) return fallback()
        for (const span of spans) {
          if (span.durationNs != null) span.durationMs = span.durationNs / 1_000_000
        }
        // Every reconnect starts with a snapshot, even after a server restart.
        allSpans = reset ? spans : allSpans.concat(spans)
        if (allSpans.length > limit) allSpans = allSpans.slice(-limit)
        if (frame === null) frame = requestAnimationFrame(() => update())
      } catch {
        fallback()
      }
    }
    source.onerror = () => {
      if (!source) return
      if (source.readyState === EventSource.CLOSED) fallback()
      else update('Trace stream disconnected. Reconnecting…')
    }
  } catch {
    fallback()
  }

  return () => {
    ctrl.abort()
    source?.close()
    source = null
    if (frame !== null) cancelAnimationFrame(frame)
    window.clearTimeout(pollTimer)
  }
}
