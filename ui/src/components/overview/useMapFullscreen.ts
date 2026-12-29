import { useEffect, useRef, useState } from 'react'

export function useMapFullscreen() {
  const panel = useRef<HTMLDivElement>(null)
  const [expanded, setExpanded] = useState(false)

  useEffect(() => {
    const changed = () => setExpanded(document.fullscreenElement === panel.current)
    document.addEventListener('fullscreenchange', changed)
    return () => document.removeEventListener('fullscreenchange', changed)
  }, [])

  useEffect(() => {
    const root = panel.current
    if (!expanded || !root) return
    const handleKey = (event: KeyboardEvent) => {
      if (document.querySelector('dialog[open]')) return
      if (event.key === 'Escape' || ((event.ctrlKey || event.metaKey) && event.key === 'k')) {
        leave()
      } else if (event.key === 'Tab') {
        // Keep keyboard focus inside the map in browsers without native fullscreen.
        const items = [...root.querySelectorAll<HTMLElement>('button:enabled, a[href], [tabindex="0"]')]
          .filter(el => el.getClientRects().length)
        const first = items[0], last = items[items.length - 1]
        if (event.shiftKey ? document.activeElement === first : document.activeElement === last) {
          event.preventDefault()
          const target = event.shiftKey ? last : first
          target?.focus()
        }
      }
    }
    document.addEventListener('keydown', handleKey)
    return () => document.removeEventListener('keydown', handleKey)
  }, [expanded])

  function leave() {
    if (document.fullscreenElement === panel.current) void document.exitFullscreen().catch(() => {})
    setExpanded(false)
  }

  function toggle() {
    if (expanded) return leave()
    const root = panel.current
    if (!root) return
    setExpanded(true)
    // The same layout fills the browser viewport in embedded previews, on
    // phones and in hosts where the Fullscreen API is unavailable.
    if (document.fullscreenEnabled && root.requestFullscreen) {
      void root.requestFullscreen().catch(() => {})
    }
  }

  return { panel, expanded, toggle }
}
