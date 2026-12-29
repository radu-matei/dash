import { useCallback, useEffect, useState } from 'react'
import { getTraces, type Span } from '../../api/client'

export function useTracePolling() {
  const [allSpans, setAllSpans] = useState<Span[]>([])
  const [error, setError] = useState<string | null>(null)
  const [ready, setReady] = useState(false)
  const [paused, setPaused] = useState(false)
  const [revision, setRevision] = useState(0)
  const refresh = useCallback(() => setRevision(n => n + 1), [])

  // Schedule the next poll only after the current one settles. A long-lived
  // dashboard needs just one timer, even when paused and resumed repeatedly.
  useEffect(() => {
    if (paused) return
    const ctrl = new AbortController()
    let timer: number
    const poll = async () => {
      try {
        const spans = await getTraces(ctrl.signal)
        if (ctrl.signal.aborted) return
        setAllSpans(spans ?? [])
        setError(null)
      } catch (e) {
        if (ctrl.signal.aborted) return
        setError((e as Error).message)
      }
      setReady(true)
      timer = window.setTimeout(poll, 3000)
    }
    poll()
    return () => {
      ctrl.abort()
      window.clearTimeout(timer)
    }
  }, [paused, revision])

  return { allSpans, ready, error, paused, setPaused, refresh }
}
