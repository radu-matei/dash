import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useAppStore } from '../../store/appContext'
import { activityView, callPath, filterCalls, nextTrace, record, seekCall, earlierTraces, startWindow, type TrafficWindow, type Recording } from './activity'
import type { Invocation } from './model'
import type { ServiceOperation } from './trafficServices'
import type { useRuntime } from './Runtime'

export function useHistory(runtime: ReturnType<typeof useRuntime>, focus: string) {
  const { allSpans, trace, spanId, target, calls, operations } = runtime
  const { trafficWindow, setTrafficWindow } = useAppStore()
  const [params, setParams] = useSearchParams()
  // A trace link is always a traffic view unless the developer explicitly
  // switched to Structure to check the manifest alongside that selection.
  const traffic = params.has('view') ? params.get('view') === 'traffic' : !!trace
  const [query, setQuery] = useState('')
  const [failures, setFailures] = useState(false)
  const [watch, setWatch] = useState<TrafficWindow | null>(null)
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
  const view = useMemo(() => activityView(matches, snapshot, trace), [matches, snapshot, trace])
  // Filters choose destination rows. Keep their ancestor evidence out of
  // result counts, failure filters and playback, even while paused.
  const context = snapshot?.context ?? calls
  const graph = useMapData(context, view.mapCalls, snapshot?.operations ?? operations, filtered, view.current)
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
    const next = seekCall(snapshot ?? record(matches, scope, undefined, calls, operations), index, play && view.playFrom !== undefined, !!trace)
    setRecording(next)
    replaceSpan(next.calls[next.index].spanId)
  }
  function selectHandler(call: Invocation) {
    const rows = snapshot?.mapCalls ?? matches
    if (!rows.some(row => row.key === call.key)) {
      // A filter can show an ancestor without listing it as a result.
      setParams({ trace: call.traceId, span: call.spanId })
      return
    }
    setWatch(null)
    setRecording(record(rows, scope, call.key, context, snapshot?.operations ?? operations))
    replaceSpan(call.spanId)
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
    const found = nextTrace(matches, earlierTraces(allSpans, watch))
    if (found) {
      setWatch(null)
      setParams({ trace: found, ...(focus && { focus }) })
    }
  }, [watch, matches, allSpans, trace, focus, setParams])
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
    if (!watch) follow()
    setWatch(watch ? null : startWindow(allSpans))
  }
  function showFullMap() {
    setWatch(null)
    setRecording(null)
    setQuery('')
    setFailures(false)
    if (trace || focus) setParams({ view: 'traffic' })
  }
  function changeWindow(fromNow: boolean) {
    setWatch(null)
    follow()
    setTrafficWindow(fromNow ? startWindow(allSpans) : null)
  }
  return {
    ...view, traffic, switchView, seek, follow, filter, query, failures, watching: !!watch, toggleWatch,
    filtered, focus, setFocus, ...graph, selectHandler,
    showFullMap, changeWindow, since: trace ? undefined : trafficWindow?.since,
    ready: runtime.ready,
  }
}

// The trace tab and the Overview both resolve parents and service operations
// by occurrence. Components can handle multiple calls within the same trace.
export function useMapData(context: Invocation[], calls: Invocation[], operations: ServiceOperation[], filtered: boolean, current?: Invocation) {
  const byKey = useMemo(() => new Map(context.map(c => [c.key, c])), [context])
  const path = useMemo(() => callPath(byKey, current), [byKey, current])
  const currentOps = useMemo(() => current ? operations.filter(op => op.handlerKey === current.key) : [], [operations, current])
  return { byKey, path, currentOps, graphCalls: filtered ? path : calls, graphOperations: filtered ? currentOps : operations }
}

export type History = ReturnType<typeof useHistory>
