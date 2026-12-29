import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import CallControls from '../overview/CallControls'
import { componentSpans } from '../overview/componentSpans'
import type { AppInfo } from '../../api/client'
import Dropdown from '../Dropdown'
import { fmtDuration, fmtTime } from './traceUtils'
import ApplicationMap from '../overview/ApplicationMap'
import { linkedCall } from '../overview/activity'
import { invocations } from '../overview/model'
import { serviceOperations } from '../overview/trafficServices'
import { useMapData } from '../overview/useHistory'
import '../overview/overview.css'
import type { TraceGroup } from './types'

interface Props {
  app: AppInfo
  trace: TraceGroup
  span: string | null
  onSelect: (id: string | null) => void
  spanLink: (id: string) => string
}

// Use the same spans as the waterfall, including when polling is paused.
// Playing a trace pins its span order so late arrivals can't skip a step.
export default function TraceMap({ app, trace, span, onSelect, spanLink }: Props) {
  const [playback, setPlayback] = useState<{ spans: TraceGroup['spans'], id: string } | null>(null)
  const playing = !!playback && playback.id === span
  const spans = playing ? playback.spans : trace.spans
  const select = useRef(onSelect)
  useLayoutEffect(() => { select.current = onSelect }, [onSelect])
  const calls = useMemo(() => invocations(spans, app), [spans, app])
  const operations = useMemo(() => serviceOperations(spans, app), [spans, app])
  const { hosts, guests } = useMemo(() => componentSpans(spans, app), [spans, app])
  const current = useMemo(() => span ? linkedCall(spans, calls, span) : undefined, [spans, calls, span])
  const graph = useMapData(calls, calls, operations, false, current)

  const position = current ? calls.indexOf(current) : -1
  const last = calls.length - 1
  function choose(id: string | null) {
    setPlayback(null)
    onSelect(id)
  }
  function show(index: number, play = false) {
    const id = calls[index].spanId
    setPlayback(play && index < last ? { spans, id } : null)
    select.current(id)
  }
  useEffect(() => {
    if (!playing || position < 0 || position >= last) {
      setPlayback(null)
      return
    }
    const timer = window.setTimeout(() => show(position + 1, true), 1200)
    return () => window.clearTimeout(timer)
  }, [playing, position, last, spans])

  // A node can represent many executions. Let the developer choose an
  // exact occurrence even when the same edge was traversed repeatedly.
  const options = useMemo(() => [
    { value: '', label: 'All ' + calls.length + ' calls' },
    ...calls.map((call, index) => ({
      value: call.spanId,
      label: (index + 1) + ' · ' + call.component + ' · ' + call.operation,
      description: fmtTime(call.start) + ' · ' + fmtDuration(call.duration) + (call.failed ? ' · Failed' : ''),
    })),
  ], [calls])

  return <section className="map-panel trace-map" aria-label="Trace map">
    <ApplicationMap inline app={app} trace={trace.traceId} spanLink={spanLink} hosts={hosts} guests={guests}
      playing={playing} onPause={() => setPlayback(null)} history={{
        ...graph, current,
        selectHandler: call => choose(call.spanId),
        follow: () => choose(null),
      }}>
      {calls.length > 1 ? <>
        <Dropdown aria-label="Trace call" className="map-call-picker"
          title={current ? current.component + ' · ' + current.operation : 'Highlight a specific call'}
          options={options} value={current?.spanId ?? ''} onChange={id => choose(id || null)} />
        <div className="map-playback" role="group" aria-label="Trace playback">
          <CallControls position={position} ended={position === last} playing={playing}
            playFrom={position < 0 || position === last ? 0 : position} show={show} />
        </div>
      </>
        : <strong className="trace-map-count">{calls.length === 1 ? '1 component call' : 'Trace map'}</strong>}
    </ApplicationMap>
  </section>
}
