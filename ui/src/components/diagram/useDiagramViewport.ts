import { useId, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { anchoredZoom, panMargin, pinch, wheelScale, type Camera, type Point, type Size } from './geometry'

interface Options {
  content: Size
  initialScale: number
  fitScale: number
  resetKey: string
  expanded: boolean
  disabled?: boolean
}

type View = 'fit' | 'actual' | Camera | null
const MAX_SCALE = 3

export function useDiagramViewport(viewport: RefObject<HTMLDivElement>, options: Options) {
  const { content, initialScale, fitScale, resetKey, expanded, disabled } = options
  const helpId = useId()
  const plane = useRef<HTMLDivElement>(null)
  const [view, setView] = useState<View>(null)
  const pending = useRef<Camera | null>(null)
  const manual = !!view && typeof view === 'object'
  const scale = manual ? view.scale : view === 'fit' ? fitScale : view === 'actual' ? 1 : initialScale
  const minScale = Math.min(0.2, fitScale)
  const el = viewport.current
  const width = content.width * scale
  const height = content.height * scale
  const padX = manual && el ? panMargin(el.clientWidth, width) : 0
  const padY = manual && el ? panMargin(el.clientHeight, height) : 0

  function reset(next: View = null) {
    pending.current = null
    if (next === view && next) viewport.current?.scrollTo(0, 0)
    setView(next)
  }

  function move(factor: number, from?: Point, to?: Point) {
    const host = viewport.current, drawing = plane.current
    if (!host || !drawing || disabled) return
    const bounds = host.getBoundingClientRect()
    const content = drawing.getBoundingClientRect()
    // The rendered origin already includes scroll, centering margins and
    // any previous transform. Accumulate input that arrives between frames.
    // Native scroll positions can be rounded to whole CSS pixels. Retain
    // subpixel movement across frames until a native scroll moves the view.
    const position = (actual: number, axis: 'x' | 'y') =>
      manual && Math.abs(view.origin[axis] - actual) < 0.6 ? view.origin[axis] : actual
    const current = pending.current ?? { scale, origin: {
      x: position(content.left - bounds.left, 'x'), y: position(content.top - bounds.top, 'y'),
    } }
    const anchor = from ?? { x: host.clientWidth / 2, y: host.clientHeight / 2 }
    const target = Math.min(MAX_SCALE, Math.max(minScale, current.scale * factor))
    pending.current = anchoredZoom(current, target, anchor, to)
    setView(pending.current)
  }

  useLayoutEffect(() => { reset() }, [resetKey])
  useLayoutEffect(() => {
    const host = viewport.current
    if (!host) return
    if (manual) {
      host.scrollLeft = padX - view.origin.x
      host.scrollTop = padY - view.origin.y
    } else {
      host.scrollLeft = 0
      host.scrollTop = 0
    }
    pending.current = null
  }, [viewport, view, manual, padX, padY])

  // Keep the gesture session alive across live telemetry and zoom renders.
  const actions = useRef({ move, reset, manual, scale, minScale })
  useLayoutEffect(() => { actions.current = { move, reset, manual, scale, minScale } })
  useLayoutEffect(() => {
    const host = viewport.current
    if (!host || disabled) return
    return bindGestures(host, expanded, actions)
  }, [viewport, disabled, expanded])

  return {
    plane, scale, manual, move, reset, minScale, maxScale: MAX_SCALE, disabled, helpId,
    surface: {
      tabIndex: disabled ? -1 : 0, 'aria-describedby': helpId,
      'data-diagram': !disabled, 'data-manual': manual,
    },
    stageStyle: { width: width + 2 * padX, height: height + 2 * padY },
    planeStyle: { width: content.width, height: content.height, left: padX, top: padY, transform: `scale(${scale})` },
  }
}

interface Actions {
  move: (factor: number, from?: Point, to?: Point) => void
  reset: (view: View) => void
  manual: boolean
  scale: number
  minScale: number
}

export function bindGestures(host: HTMLDivElement, expanded: boolean, actions: { current: Actions }, table = false) {
  const point = (e: { clientX: number; clientY: number }) => {
    const rect = host.getBoundingClientRect()
    return { x: e.clientX - rect.left, y: e.clientY - rect.top }
  }
  let drag: { id: number; start: Point; last: Point } | null = null
  let moved = false
  function down(e: PointerEvent) {
    moved = false
    if (e.pointerType === 'touch' || e.button !== 0 || !e.isPrimary) return
    if (table && (e.shiftKey || (e.target as Element).closest('button'))) return
    if (table) e.preventDefault()
    const start = point(e)
    drag = { id: e.pointerId, start, last: start }
    // Capturing on the original target preserves genuine clicks on cards.
    if (e.target instanceof Element) e.target.setPointerCapture(e.pointerId)
  }
  function dragMove(e: PointerEvent) {
    if (!drag || e.pointerId !== drag.id) return
    const next = point(e)
    if (!moved && Math.hypot(next.x - drag.start.x, next.y - drag.start.y) < 4) return
    moved = true
    host.dataset.dragging = 'true'
    actions.current.move(1, drag.last, next)
    drag.last = next
  }
  function end(e: PointerEvent) {
    if (e.pointerId !== drag?.id) return
    drag = null
    delete host.dataset.dragging
  }
  function click(e: MouseEvent) {
    if (moved && e.detail !== 0) {
      e.preventDefault()
      e.stopPropagation()
    }
    moved = false
  }
  function wheel(e: WheelEvent) {
    const zoom = e.ctrlKey || e.metaKey
    if (!zoom && table) return // retain native scrolling in data tables
    if (!zoom && !expanded) {
      const { scale, minScale } = actions.current
      if (document.activeElement !== host || (e.deltaY < 0 ? scale >= MAX_SCALE : scale <= minScale)) return
    }
    if (!e.deltaY || e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return
    e.preventDefault()
    actions.current.move(wheelScale(e.deltaY, e.deltaMode, zoom), point(e))
  }

  let touches: Point[] = []
  function touch(e: TouchEvent) {
    const next = Array.from(e.touches).filter(t => host.contains(t.target as Node)).map(point)
    const previous = touches
    touches = next
    if (e.type !== 'touchmove' || next.length !== previous.length || !e.cancelable) return
    if (next.length === 2) {
      const a = pinch(previous[0], previous[1]), b = pinch(next[0], next[1])
      e.preventDefault()
      moved = true
      actions.current.move(b.distance / a.distance, a.center, b.center)
    } else if (!table && next.length === 1) {
      const dx = next[0].x - previous[0].x, dy = next[0].y - previous[0].y
      if (!moved && Math.hypot(dx, dy) < 4) {
        touches = previous
        return
      }
      // Leave vertical swipes to the page before zooming and at the edge
      // of a zoomed drawing. A two-finger gesture always moves the diagram.
      if (!expanded && !moved && Math.abs(dy) >= Math.abs(dx)) {
        const edge = dy > 0 ? host.scrollTop <= 0 : host.scrollTop + host.clientHeight >= host.scrollHeight - 1
        if (!actions.current.manual || edge) return
      }
      e.preventDefault()
      moved = true
      actions.current.move(1, previous[0], next[0])
    }
  }
  // Safari on macOS reports a trackpad pinch as a gesture with a
  // cumulative scale. On iOS the touch handler owns the same gesture.
  let gestureScale = 1
  function gesture(e: Event) {
    if (touches.length) return
    const event = e as MouseEvent & { scale: number }
    if (!event.scale) return
    e.preventDefault()
    if (event.type === 'gesturechange') {
      actions.current.move(event.scale / gestureScale, Number.isFinite(event.clientX) ? point(event) : undefined)
    }
    gestureScale = event.scale
  }
  function key(e: KeyboardEvent) {
    if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return
    if (table && !['+', '=', '-', '_', '0'].includes(e.key)) return
    const amount = e.shiftKey ? 120 : 40
    const pan = (x: number, y: number) => actions.current.move(1, { x: 0, y: 0 }, { x, y })
    switch (e.key) {
      case '+': case '=': actions.current.move(1.2); break
      case '-': case '_': actions.current.move(1 / 1.2); break
      case '0': actions.current.reset('actual'); break
      case 'f': case 'F': actions.current.reset('fit'); break
      case 'ArrowLeft': pan(amount, 0); break
      case 'ArrowRight': pan(-amount, 0); break
      case 'ArrowUp': pan(0, amount); break
      case 'ArrowDown': pan(0, -amount); break
      case 'Escape': host.blur(); return
      default: return
    }
    e.preventDefault()
  }
  const controller = new AbortController()
  const { signal } = controller
  host.addEventListener('pointerdown', down, { signal })
  host.addEventListener('pointermove', dragMove, { signal })
  host.addEventListener('pointerup', end, { signal })
  host.addEventListener('pointercancel', end, { signal })
  host.addEventListener('lostpointercapture', end, { signal })
  host.addEventListener('click', click, { signal, capture: true })
  host.addEventListener('wheel', wheel, { signal, passive: false })
  host.addEventListener('keydown', key, { signal })
  host.addEventListener('touchstart', touch, { signal, passive: true })
  host.addEventListener('touchmove', touch, { signal, passive: false })
  host.addEventListener('touchend', touch, { signal })
  host.addEventListener('touchcancel', touch, { signal })
  host.addEventListener('gesturestart', gesture, { signal, passive: false })
  host.addEventListener('gesturechange', gesture, { signal, passive: false })
  return () => {
    controller.abort()
    delete host.dataset.dragging
  }
}
