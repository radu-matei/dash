import { useLayoutEffect, useRef, useState } from 'react'
import Dropdown from './Dropdown'
import { X } from 'lucide-react'
import { componentHex } from '../componentColors'
import { useAppStore } from '../store/appContext'

interface Props {
  componentIds: string[]
  activeTab: string
  onTabChange: (tab: string) => void
  allTab?: { label: string; value?: string }
  trailing?: React.ReactNode
  badges?: Record<string, React.ReactNode>
}

export default function ComponentTabs({ componentIds, activeTab, onTabChange, allTab, trailing, badges }: Props) {
  const { colors } = useAppStore()
  const track = useRef<HTMLDivElement>(null)
  const tabs = useRef<HTMLDivElement>(null)
  const [compact, setCompact] = useState(false)

  // Keep the entire strip measurable so font loads, badge changes and the
  // sidebar resizing can switch it back without guessing a breakpoint.
  useLayoutEffect(() => {
    const el = track.current!
    const strip = tabs.current!
    const update = () => setCompact(strip.offsetWidth > el.clientWidth)
    const observer = new ResizeObserver(update)
    observer.observe(el)
    observer.observe(strip)
    update()
    return () => observer.disconnect()
  }, [])

  const moveFocus = (event: React.KeyboardEvent) => {
    const buttons = Array.from(tabs.current!.querySelectorAll('button'))
    const index = buttons.indexOf(event.target as HTMLButtonElement)
    if (index < 0 || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
      : (index + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length
    buttons[next]?.focus()
  }

  const all = allTab?.value ?? ''
  const options = [
    ...(allTab ? [{ value: all, label: allTab.label, prefix: null, suffix: badges?.[all] }] : []),
    ...componentIds.map(id => ({
      value: id, label: id, suffix: badges?.[id],
      prefix: <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: colors.get(id) ?? componentHex(id) }} />,
    })),
  ]
  return (
    <div className="component-tabs grow min-w-0 flex items-center gap-2 px-4 py-2 max-sm:px-2" role="group" aria-label="Filter by component">
      <div ref={track} className="component-track">
        <div ref={tabs} aria-hidden={compact} className="tab-group w-max" onKeyDown={moveFocus}>
          {options.map(({ value, label, prefix, suffix }) => (
            <button key={value} title={label} onClick={() => onTabChange(value)} aria-pressed={activeTab === value}
              className={`tab ${activeTab === value ? 'tab-active' : ''}`}>
              {prefix}
              <span className={prefix ? 'font-mono' : ''}>{label}</span>
              {suffix}
            </button>
          ))}
        </div>
        {compact && <>
          <Dropdown aria-label="Component" value={activeTab} options={options} onChange={onTabChange}
            title={options.find(o => o.value === activeTab)?.label} />
          {activeTab !== all && allTab && <button className="btn-ghost btn-icon" title="Clear component filter"
            aria-label="Clear component filter" onClick={() => onTabChange(all)}><X size={15} /></button>}
        </>}
      </div>
      {trailing && <div className="ml-auto max-w-[35%] truncate text-xs text-slate-600 tabular-nums">{trailing}</div>}
    </div>
  )
}
