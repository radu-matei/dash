import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

interface Props {
  children: ReactNode
  onClose: () => void
  title: string
  wide?: boolean
}

export default function Inspector({ children, onClose, title, wide }: Props) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    dialog.querySelector('h2')?.focus({ preventScroll: true })
    return () => dialog.close()
  }, [])

  // Keep the top layer independent of the scrolling overview and diagram.
  // The dialog covers the viewport. Only the panel inside it has a fixed width.
  return createPortal(
    <dialog ref={ref} aria-label={title} className="inspector"
      onCancel={event => { event.preventDefault(); onClose() }}
      onClick={event => { if (event.target === event.currentTarget) onClose() }}>
      <div className="inspector-panel shadow-xl" data-wide={!!wide}>{children}</div>
    </dialog>,
    document.body,
  )
}
