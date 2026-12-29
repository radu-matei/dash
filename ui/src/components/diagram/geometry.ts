export type Point = { x: number; y: number }
export type Size = { width: number; height: number }
export type Camera = { scale: number; origin: Point }

// Coordinates are in viewport pixels. "from" and "to" differ when the
// midpoint moves during a pinch, or the pointer is simply dragging.
export function anchoredZoom(view: Camera, scale: number, from: Point, to = from): Camera {
  const ratio = scale / view.scale
  return {
    scale,
    origin: {
      x: to.x - (from.x - view.origin.x) * ratio,
      y: to.y - (from.y - view.origin.y) * ratio,
    },
  }
}

export function pinch(a: Point, b: Point) {
  return {
    center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
    distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
  }
}

// Free panning needs a gutter even for a diagram smaller than its viewport.
// Leave part of the drawing reachable at the limits of the scroll range.
export function panMargin(extent: number, content: number) {
  return Math.max(extent / 2, extent - Math.min(92, content / 2))
}

export function wheelScale(delta: number, mode: number, pinch: boolean) {
  const pixels = delta * (mode === 1 ? 16 : mode === 2 ? 600 : 1)
  return Math.exp(Math.max(-0.6, Math.min(0.6, -pixels * (pinch ? 0.009 : 0.002))))
}
