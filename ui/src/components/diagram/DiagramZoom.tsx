import { Minus, Plus, Scan } from 'lucide-react'
import type { useDiagramViewport } from './useDiagramViewport'
import './diagram.css'

export default function DiagramZoom({ controls, label }: {
  controls: ReturnType<typeof useDiagramViewport>
  label: 'map' | 'schema'
}) {
  const { scale, minScale, maxScale, move, reset, disabled, helpId } = controls
  return (
    <div className="diagram-zoom" role="group" aria-label="Zoom controls">
      <span className="sr-only" id={helpId}>Drag to pan. Pinch or use Ctrl or Command with the wheel to zoom.
        Click the background for wheel zoom. Use arrows to pan, plus and minus to zoom, F to fit and 0 for actual size.</span>
      <button type="button" aria-label="Zoom out" title="Zoom out (−)" disabled={disabled || scale <= minScale}
        onClick={() => move(1 / 1.2)}><Minus size={14} /></button>
      <button type="button" aria-label="Actual size" title="Reset to actual size (0)" className="diagram-percent"
        disabled={disabled} onClick={() => reset('actual')}>{Math.round(scale * 100)}%</button>
      <button type="button" aria-label="Zoom in" title="Zoom in (+)" disabled={disabled || scale >= maxScale}
        onClick={() => move(1.2)}><Plus size={14} /></button>
      <button type="button" aria-label={'Fit ' + label} title={`Fit ${label} (F)`}
        disabled={disabled} onClick={() => reset('fit')}><Scan size={15} /></button>
    </div>
  )
}
