import { ChevronRight, CircleAlert } from 'lucide-react'
import { fmtDuration } from '../traces/traceUtils'
import type { ActivitySpan, ActivityRow } from './componentSpans'

interface Props {
  rows: ActivityRow[]
  selected: Set<string>
  inspect: (calls: ActivitySpan[], scoped: boolean) => void
}

export default function ActivityRows({ rows, selected, inspect }: Props) {
  return <>{rows.map(({ category, calls }) => {
    const matches = selected.size ? calls.filter(call => selected.has(call.handlerKey)) : []
    const scoped = matches.length > 0
    const visible = scoped ? matches : calls
    const failed = visible.filter(call => call.failed).length
    const duration = fmtDuration(visible.reduce((sum, call) => sum + call.duration, 0))
    const count = visible.length
    const guest = !!calls[0].guestScope
    const unit = guest ? 'guest span' : 'host call'
    const label = category ?? (count + ' ' + unit + (count === 1 ? '' : 's') + ' failed')
    const summary = [label, category && count + ' ' + (guest ? 'span' : 'call') + (count === 1 ? '' : 's'),
      category && failed > 0 && failed + ' failed', duration + ' summed duration',
      scoped ? 'Selected path' : 'Entire trace'].filter(Boolean).join(' · ')
    return <button key={category ?? unit} data-guest={guest} type="button" className="map-host-row"
      data-failed={!!failed} data-muted={!!selected.size && !scoped}
      aria-label={summary} title={summary} onClick={() => inspect(visible, scoped)}>
      {failed > 0 && <CircleAlert size={13} />}
      <span className="truncate">{label}</span>
      {category && <b>{count}</b>}
      <time>Σ {duration}</time>
      <ChevronRight size={13} />
    </button>
  })}</>
}
