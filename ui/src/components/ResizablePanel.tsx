import { useId, useRef, useState, type ReactNode } from 'react'

interface Props {
  /** Unique key for persisting size in localStorage. */
  storageKey: string
  /** Layout direction. Horizontal = left/right split. Vertical = top/bottom split. */
  direction?: 'horizontal' | 'vertical'
  /** Default width in pixels (horizontal mode). */
  defaultWidth?: number
  /** Minimum width in pixels (horizontal mode). */
  minWidth?: number
  /** Maximum width in pixels (horizontal mode). */
  maxWidth?: number
  /** Default height in pixels (vertical mode). */
  defaultHeight?: number
  /** Minimum height in pixels (vertical mode). */
  minHeight?: number
  /** Maximum height in pixels (vertical mode). */
  maxHeight?: number
  /** Which side the panel sits on — determines handle placement. */
  side?: 'left' | 'right' | 'bottom'
  /** The panel content. */
  panel: ReactNode
  /** The main (flex-1) content. */
  children: ReactNode
}

const STORAGE_PREFIX = 'spin-panel-'

export default function ResizablePanel({
  storageKey,
  direction = 'horizontal',
  defaultWidth = 288,
  minWidth = 180,
  maxWidth = 600,
  defaultHeight = 300,
  minHeight = 120,
  maxHeight = 600,
  side = direction === 'vertical' ? 'bottom' : 'left',
  panel,
  children,
}: Props) {
  const isVertical = direction === 'vertical'
  const defaultSize = isVertical ? defaultHeight : defaultWidth
  const minSize = isVertical ? minHeight : minWidth
  const maxSize = isVertical ? maxHeight : maxWidth

  const [size, setSize] = useState(() => {
    try {
      const stored = localStorage.getItem(STORAGE_PREFIX + storageKey)
      if (stored && Number.isFinite(Number(stored))) return Math.max(minSize, Math.min(maxSize, Number(stored)))
    } catch { /* */ }
    return defaultSize
  })

  const panelId = useId()
  const pane = useRef<HTMLDivElement>(null)
  const drag = useRef<{ pointer: number; start: number; size: number; moved?: boolean }>()
  const directionSign = side === 'left' ? 1 : -1

  // A media query can constrain a stored width. Start at the visible edge
  // so dragging back or pressing an arrow always moves it immediately.
  function visibleSize() {
    return (isVertical ? pane.current?.offsetHeight : pane.current?.offsetWidth) || size
  }

  function resize(value: number, save: boolean) {
    const next = Math.max(minSize, Math.min(maxSize, Math.round(value)))
    setSize(next)
    if (save) {
      try { localStorage.setItem(STORAGE_PREFIX + storageKey, String(next)) } catch { /* Storage is optional. */ }
    }
  }

  const handle = (
    <div role="separator" aria-controls={panelId} aria-label="Resize panel" tabIndex={0}
      aria-orientation={isVertical ? 'horizontal' : 'vertical'}
      aria-valuemin={minSize} aria-valuemax={maxSize} aria-valuenow={size}
      aria-valuetext={size + ' pixels'}
      title="Drag or use arrow keys to resize. Double-click or press Enter to reset."
      className={`shrink-0 flex items-center justify-center group select-none touch-none transition-colors
        focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-600 focus-visible:-outline-offset-2
        hover:bg-teal-100 active:bg-teal-200
        ${isVertical ? 'h-[7px] cursor-row-resize bg-white border-t border-slate-200' : 'w-1.5 cursor-col-resize bg-slate-100'}`}
      onPointerDown={e => {
        if (!e.isPrimary || e.button !== 0) return
        e.currentTarget.setPointerCapture(e.pointerId)
        drag.current = { pointer: e.pointerId, start: isVertical ? e.clientY : e.clientX, size: visibleSize() }
      }}
      onPointerMove={e => {
        const d = drag.current
        if (!d || d.pointer !== e.pointerId) return
        const delta = (isVertical ? e.clientY : e.clientX) - d.start
        if (!d.moved && !delta) return
        d.moved = true
        resize(d.size + directionSign * delta, false)
      }}
      onLostPointerCapture={e => {
        const d = drag.current
        if (!d || d.pointer !== e.pointerId) return
        drag.current = undefined
        if (d.moved) resize(visibleSize(), true)
      }}
      onDoubleClick={() => resize(defaultSize, true)}
      onKeyDown={e => {
        if (e.altKey || e.ctrlKey || e.metaKey) return
        const step = directionSign * (e.shiftKey ? 40 : 10)
        const next = e.key === 'Home' ? minSize : e.key === 'End' ? maxSize
          : e.key === 'Enter' ? defaultSize
          : e.key === (isVertical ? 'ArrowUp' : 'ArrowLeft') ? visibleSize() - step
          : e.key === (isVertical ? 'ArrowDown' : 'ArrowRight') ? visibleSize() + step : null
        if (next === null) return
        e.preventDefault()
        resize(next, true)
      }}>
      <div className={`rounded-full bg-slate-300 group-hover:bg-teal-700 ${isVertical ? 'w-10 h-[3px]' : 'h-10 w-0.5'}`} />
    </div>
  )

  const panelDiv = (
    <div id={panelId} ref={pane} className="shrink-0 flex flex-col overflow-hidden bg-white"
      style={isVertical ? { height: size } : { width: size }}>
      {panel}
    </div>
  )

  if (isVertical) {
    return (
      <div className="flex-1 flex flex-col overflow-hidden">
        <div className="flex-1 flex flex-col overflow-hidden min-h-0">{children}</div>
        {handle}
        {panelDiv}
      </div>
    )
  }

  return (
    <div className="flex-1 flex overflow-hidden">
      {side === 'left' ? (
        <>
          {panelDiv}
          {handle}
          <div className="flex-1 flex flex-col overflow-hidden min-w-0">{children}</div>
        </>
      ) : (
        <>
          <div className="flex-1 flex flex-col overflow-hidden min-w-0">{children}</div>
          {handle}
          {panelDiv}
        </>
      )}
    </div>
  )
}
