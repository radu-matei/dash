import { useId, type ComponentPropsWithoutRef, type ReactNode, type Ref } from 'react'
import { Pause, Play, Search, X, type LucideIcon } from 'lucide-react'

type TitleProps = {
  icon: LucideIcon
  tone?: 'teal' | 'blue' | 'violet'
  children: ReactNode
}

export function PageTitle({ icon: Icon, tone = 'teal', children }: TitleProps) {
  return <h1 className="workspace-title">
    <span className="workspace-mark" data-tone={tone}><Icon size={20} aria-hidden /></span>
    {children}
  </h1>
}

type SearchProps = Omit<ComponentPropsWithoutRef<'input'>, 'onChange' | 'value'> & {
  label: string
  value: string
  onChange: (value: string) => void
  inputRef?: Ref<HTMLInputElement>
  hint?: string
}

export function SearchField({ label, value, onChange, inputRef, hint, className = '', onKeyDown, ...props }: SearchProps) {
  return <div className={`search-field ${className}`}>
    <Search size={15} aria-hidden />
    <input type="search" ref={inputRef} aria-label={label} placeholder={label} autoComplete="off" spellCheck={false}
      {...props} value={value} onChange={e => onChange(e.target.value)}
      onKeyDown={e => {
        if (e.key === 'Escape' && value && !e.nativeEvent.isComposing) {
          e.stopPropagation()
          e.preventDefault()
          onChange('')
        } else onKeyDown?.(e)
      }} />
    {value && !props.readOnly ? <button type="button" disabled={props.disabled}
      aria-label={'Clear ' + label.toLowerCase()} onClick={e => {
        e.currentTarget.parentElement?.querySelector('input')?.focus()
        onChange('')
      }}><X size={14} /></button> : hint && <kbd>{hint}</kbd>}
  </div>
}

type LiveButtonProps = {
  paused: boolean
  onToggle: () => void
  disabled?: boolean
  pending?: number
  resumeLabel?: string
}

export function LiveButton({ paused, onToggle, disabled, pending = 0, resumeLabel = 'Resume live updates' }: LiveButtonProps) {
  const hint = useId()
  const label = paused ? resumeLabel : 'Pause live updates'
  return <button type="button" className="btn-secondary tabular-nums" onClick={onToggle} disabled={disabled}
    title={label} aria-label={label} aria-describedby={paused && pending > 0 ? hint : undefined}>
    {paused ? <>
      <Play size={14} /> Paused
      {pending > 0 && <span id={hint} className="text-teal-700">{pending} new</span>}
    </> : <><span className="status-dot bg-emerald-500" /> Live <Pause size={13} /></>}
  </button>
}
