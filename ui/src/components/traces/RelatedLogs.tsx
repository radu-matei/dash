import { useMemo } from 'react'
import { ScrollText } from 'lucide-react'
import type { TraceGroup } from './types'
import { fmtTime } from './traceUtils'
import { useAppStore } from '../../store/appContext'
import { useLogStore } from '../../store/logContext'
import { LogHeader, LogRow, parseLogLine } from '../LogViewer'

export default function RelatedLogs({ trace }: { trace: TraceGroup }) {
  const { rawLines } = useLogStore()
  const { colors } = useAppStore()

  // Use exact trace context so unrelated concurrent requests stay separate.
  const related = useMemo(() => {
    return rawLines.filter(l => l.traceId === trace.traceId).map(parseLogLine)
  }, [rawLines, trace.traceId])

  if (!related.length) {
    return (
      <div className="trace-empty">
        <ScrollText size={21} />
        <strong>No logs carrying this trace ID.</strong>
        <p>Logs without trace context are excluded.</p>
        <code className="text-xs">{fmtTime(trace.startMs)} → {fmtTime(trace.endMs)}</code>
      </div>
    )
  }

  return (
    <div className="logs-pane flex flex-col min-h-0 flex-1">
      <div className="logs-scroll overflow-y-auto font-mono text-xs">
        <LogHeader compact={false} />
        {related.map(line => (
          <LogRow key={line.id} line={line} color={colors.get(line.raw.component ?? '')}
            compact={false} search="" match={false} />
        ))}
      </div>
    </div>
  )
}
