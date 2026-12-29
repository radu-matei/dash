import { useLayoutEffect, type RefObject } from 'react'
import { bindGestures } from '../diagram/useDiagramViewport'
import { anchoredZoom, type Point } from '../diagram/geometry'

export const MIN_TABLE_SCALE = 0.65
export const MAX_TABLE_SCALE = 2.5

// Leave the scroll container, toolbars and inspector at their normal size.
// Both the toolbar and gestures move the same point on the data table.
function position(host: HTMLDivElement, table: HTMLTableElement, target: number, from?: Point, to?: Point) {
  const scale = Number.parseFloat(table.style.zoom) || 1
  const anchor = from ?? { x: host.clientWidth / 2, y: host.clientHeight / 2 }
  const { origin } = anchoredZoom({ scale, origin: { x: -host.scrollLeft, y: -host.scrollTop } }, target, anchor, to)
  if (target !== scale) table.style.zoom = String(target)
  host.scrollLeft = -origin.x
  host.scrollTop = -origin.y
}

export function useTableZoom(pane: RefObject<HTMLDivElement>, scale: number, setScale: (n: number) => void) {
  useLayoutEffect(() => {
    const host = pane.current
    const table = host?.querySelector('table')
    if (!host || !table) return
    if (scale !== (Number.parseFloat(table.style.zoom) || 1)) position(host, table, scale)
  }, [pane, scale])

  useLayoutEffect(() => {
    const host = pane.current
    const table = host?.querySelector('table')
    if (!host || !table) return
    return bindGestures(host, false, { current: {
      move(factor, from, to) {
        const previous = Number.parseFloat(table.style.zoom) || 1
        const target = Math.min(MAX_TABLE_SCALE, Math.max(MIN_TABLE_SCALE, previous * factor))
        position(host, table, target, from, to)
        if (target !== previous) setScale(target)
      },
      reset: () => setScale(1), manual: true, scale: 1, minScale: MIN_TABLE_SCALE,
    } }, true)
  }, [pane, setScale])
}
