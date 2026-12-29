import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { X } from 'lucide-react'

interface Props {
  icon: ReactNode
  title: string
  tone?: 'teal' | 'blue' | 'violet'
  close: () => void
  closeLabel?: string
  children?: ReactNode
}

export default function InspectorHeader({ icon, title, tone = 'teal', close, closeLabel = 'Close details', children }: Props) {
  const heading = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(() => {
    heading.current?.focus({ preventScroll: true })
  }, [title])
  return <header className="inspector-header">
    <span className="workspace-mark" data-tone={tone}>{icon}</span>
    <div className="min-w-0 flex-1">
      <h2 tabIndex={-1} ref={heading} title={title}>{title}</h2>
      {children && <div className="inspector-meta">{children}</div>}
    </div>
    <button onClick={close} className="btn-ghost btn-icon" aria-label={closeLabel}><X size={18} /></button>
  </header>
}
