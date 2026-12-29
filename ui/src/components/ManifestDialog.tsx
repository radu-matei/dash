import { useId, useLayoutEffect, useRef, type FormEvent, type ReactNode } from 'react'
import { AlertCircle, CheckCircle2, Loader2, X, type LucideIcon } from 'lucide-react'

interface Props {
  title: string
  icon: LucideIcon
  description?: ReactNode
  submit: string
  canSubmit: boolean
  busy: boolean
  error: string | null
  done: string | null
  onSubmit: (event: FormEvent) => void
  onClose: () => void
  children: ReactNode
}

// Template parameters and component lists can be much taller than the viewport.
// Keep the action and its result visible as the developer edits the form.
export default function ManifestDialog({
  title, icon: Icon, description, submit, canSubmit, busy, error, done, onSubmit, onClose, children,
}: Props) {
  const ref = useRef<HTMLDialogElement>(null)
  const heading = useId()
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    dialog.querySelector<HTMLElement>('[data-initial-focus]')?.focus()
    return () => dialog.close()
  }, [])

  return (
    <dialog ref={ref} aria-labelledby={heading}
      onCancel={e => { e.preventDefault(); if (!busy) onClose() }}
      className="m-auto w-[min(94vw,500px)] p-0 rounded-2xl shadow-2xl text-spin-oxfordblue backdrop:bg-spin-oxfordblue/40">
      <form className="flex flex-col max-h-[90dvh]" onSubmit={onSubmit}>
        <header className="shrink-0 flex items-center gap-3 px-5 py-4 max-sm:px-4 border-b border-slate-200">
          <span className="workspace-mark" data-tone="teal">
            <Icon size={18} />
          </span>
          <div>
            <h2 id={heading} className="text-lg tracking-tight font-semibold">{title}</h2>
            <p className="text-xs text-slate-600">{description ?? 'Writes to spin.toml · restarts Spin'}</p>
          </div>
          <button type="button" className="btn-ghost btn-icon ml-auto" onClick={onClose} disabled={busy} aria-label="Close dialog">
            <X size={16} />
          </button>
        </header>
        <div className="overflow-y-auto overscroll-contain p-5 max-sm:p-4 space-y-4 [overflow-wrap:anywhere]">
          {children}
        </div>
        {error && <div role="alert" className="shrink-0 max-h-[20dvh] overflow-auto flex gap-2 px-5 py-3 bg-red-50 text-xs text-red-700">
          <AlertCircle size={15} className="shrink-0" />
          <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">{error}</span>
        </div>}
        {done && <div role="status" className="shrink-0 max-h-[20dvh] overflow-auto flex gap-2 px-5 py-3 bg-teal-50 text-xs text-teal-800">
          <CheckCircle2 size={15} className="shrink-0" />
          <span className="[overflow-wrap:anywhere]">{done}</span>
        </div>}
        <footer className="shrink-0 flex flex-wrap items-center justify-end gap-2 px-5 py-3 max-sm:px-4 border-t border-slate-200">
          <button type="button" className="btn-secondary" disabled={busy} onClick={onClose}>{done ? 'Close' : 'Cancel'}</button>
          {!done && <button type="submit" className="btn-primary" disabled={busy || !canSubmit}>
            {busy ? <><Loader2 size={14} className="animate-spin" /> Saving…</> : submit}
          </button>}
        </footer>
      </form>
    </dialog>
  )
}
