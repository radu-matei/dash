import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Info, Maximize2, X } from 'lucide-react'

interface Props {
  title: string
  subtitle?: ReactNode
  actions?: ReactNode
  details?: ReactNode
  children: ReactNode
}

export default function Chart({ title, subtitle, actions, details, children }: Props) {
  const [expanded, setExpanded] = useState(false)
  const [info, setInfo] = useState(false)
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    if (!expanded) return
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [expanded])

  const content = <>
    <header className="chart-header">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1">
          <h3>{title}</h3>
          {details && <button className="chart-icon" type="button" onClick={() => setInfo(!info)}
            aria-expanded={info} title="Metric details" aria-label={`About ${title}`}><Info size={15} /></button>}
        </div>
        {subtitle && <div className="chart-subtitle">{subtitle}</div>}
      </div>
      {actions}
      {expanded ? <button className="chart-icon" type="button" title="Close chart" aria-label="Close chart"
        onClick={() => setExpanded(false)}><X size={17} /></button> :
        <button className="chart-icon" type="button" title="Expand chart" aria-label={`Expand ${title}`}
          aria-haspopup="dialog" onClick={() => setExpanded(true)}><Maximize2 size={15} /></button>}
    </header>
    {info && <div className="chart-details">{details}</div>}
    {children}
  </>

  return <>
    <article aria-label={title} className="workspace-card metrics-chart">{content}</article>
    {expanded && createPortal(
      <dialog ref={ref} aria-label={title} className="chart-dialog" onCancel={() => setExpanded(false)}
        onClick={event => { if (event.target === event.currentTarget) setExpanded(false) }}>
        <div className="workspace-card metrics-chart">{content}</div>
      </dialog>, document.body)}
  </>
}
