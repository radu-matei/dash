import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { activityView, callPath, filterCalls, nextTrace, record, seekCall, type Recording } from './activity'
import type { useRuntime } from './Runtime'

export function useHistory(runtime: ReturnType<typeof useRuntime>, focus: string) {
  const { calls, operations, spans, trace, spanId, target } = runtime
  const [params, setParams] = useSearchParams()
  // A trace link is always a traffic view unless the developer explicitly
  // switched to Structure to check the manifest alongside that selection.
  const traffic = params.has('view') ? params.get('view') === 'traffic' : !!trace
  const [query, setQuery] = useState('')
  const [failures, setFailures] = useState(false)
  const [watch, setWatch] = useState<Set<string> | null>(null)
  const [recording, setRecording] = useState<Recording | null>(null)
  const scope = JSON.stringify([trace, focus])
  const destinations = useMemo(() => focus ? calls.filter(c => c.component === focus) : calls, [calls, focus])
  const matches = useMemo(() => filterCalls(destinations, query, failures), [destinations, query, failures])
  const filtered = !!focus || !!query.trim() || failures

  // Trace navigation resets local filters. A URL may arrive before the first
  // span batch. Pin its handler once it arrives, even if it is an older one.
  useEffect(() => {
    setQuery('')
    setFailures(false)
    setWatch(null)
    setRecording(null)
  }, [trace, focus])
  useEffect(() => {
    if (!trace || !spanId) return
    if (target && (!focus || target.component === focus)) {
      setRecording(current => {
        if (current?.scope === scope && current.calls[current.index]?.key === target.key) return current
        return record(destinations, scope, target.key, calls, operations)
      })
    }
  }, [trace, focus, spanId, target?.key])

  const snapshot = recording?.scope === scope ? recording : null
  const view = useMemo(() => activityView(matches, snapshot), [matches, snapshot])
  // Filters choose destination rows. Keep their ancestor evidence out of
  // result counts, failure filters and playback, even while paused.
  const context = snapshot?.context ?? calls
  const byKey = useMemo(() => new Map(context.map(c => [c.key, c])), [context])
  const path = useMemo(() => callPath(byKey, view.current), [byKey, view.current])
  const graphCalls = filtered ? path : view.mapCalls
  const serviceOps = snapshot?.operations ?? operations
  const currentOps = useMemo(() => view.current ? serviceOps.filter(op => op.handlerKey === view.current.key) : [],
    [serviceOps, view.current])
  const graphOperations = filtered ? currentOps : serviceOps
  function setFocus(id: string) {
    const next = new URLSearchParams(params)
    if (id) next.set('focus', id)
    else next.delete('focus')
    for (const key of ['component', 'panel', 'select']) next.delete(key)
    if (id && target?.component !== id) next.delete('span')
    setParams(next)
  }
  const replaceSpan = (span?: string) => {
    if (!trace || span === spanId || (!span && !spanId)) return
    const next = new URLSearchParams(params)
    if (span) next.set('span', span)
    else next.delete('span')
    setParams(next, { replace: true })
  }
  const seek = (index: number, play = false) => {
    if (!matches.length && !snapshot) return
    setWatch(null)
    const next = seekCall(snapshot ?? record(matches, scope, undefined, calls, operations), index, play)
    setRecording(next)
    replaceSpan(next.calls[next.index].spanId)
  }
  useEffect(() => {
    if (snapshot?.mode !== 'playing') return
    const timer = window.setTimeout(() => seek(snapshot.index + 1, true), 1200)
    return () => clearTimeout(timer)
  }, [snapshot, params])
  const follow = () => {
    setRecording(null)
    replaceSpan()
  }
  const filter = (text: string, failed: boolean) => {
    follow()
    setQuery(text)
    setFailures(failed)
  }
  useEffect(() => {
    if (!watch || trace) return
    const found = nextTrace(matches, watch)
    if (found) {
      setWatch(null)
      setParams({ trace: found, ...(focus && { focus }) })
    }
  }, [watch, matches, trace, focus, setParams])
  function switchView(showTraffic: boolean) {
    const next = new URLSearchParams(params)
    if (showTraffic === !!trace) next.delete('view')
    else next.set('view', showTraffic ? 'traffic' : 'structure')
    if (!showTraffic) {
      setWatch(null)
      if (snapshot?.mode === 'playing') setRecording(seekCall(snapshot, snapshot.index, false))
    }
    setParams(next, { replace: true })
  }
  function toggleWatch() {
    setWatch(watch ? null : new Set(spans.map(s => s.traceId)))
  }
  return {
    ...view, traffic, switchView, seek, follow, filter, query, failures, watching: !!watch, toggleWatch,
    filtered, focus, setFocus, graphCalls, graphOperations, currentOps, path, byKey,
  }
}

export type History = ReturnType<typeof useHistory>
