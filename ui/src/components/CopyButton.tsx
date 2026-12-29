import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, Copy } from 'lucide-react'

interface Props {
  text: string
  label: string
  title?: string
  showLabel?: boolean
}

type Feedback = {
  text: string
  status: 'copied' | 'manual'
}

export default function CopyButton({ text, label, title, showLabel }: Props) {
  const button = useRef<HTMLButtonElement>(null)
  const [feedback, setFeedback] = useState<Feedback>()
  const copied = feedback?.status === 'copied' && feedback.text === text
  useEffect(() => {
    if (feedback?.status !== 'copied') return
    const timeout = window.setTimeout(() => setFeedback(undefined), 2000)
    return () => window.clearTimeout(timeout)
  }, [feedback])

  async function copy() {
    try {
      // Keep the write in the original click gesture. Some browsers require
      // transient user activation even on localhost.
      await navigator.clipboard.writeText(text)
      setFeedback({ text, status: 'copied' })
    } catch {
      // Embedded browsers may block writes or omit the clipboard API.
      setFeedback({ text, status: 'manual' })
    }
  }

  return <>
    <button
      ref={button}
      type="button"
      onClick={copy}
      aria-label={label}
      disabled={!text}
      className={showLabel ? 'btn-secondary text-xs px-2 h-8 whitespace-nowrap' : 'p-1 text-slate-500 hover:text-spin-oxfordblue'}
      title={!text ? 'Empty value' : copied ? 'Copied' : title ?? label}
    >
      {copied ? <Check className="w-3.5 h-3.5 text-emerald-700" /> : <Copy className="w-3.5 h-3.5" />}
      <span role="status" className={showLabel ? '' : 'sr-only'}>{copied ? 'Copied' : label}</span>
    </button>
    {copied && !showLabel && button.current && <CopyNotice button={button.current} />}
    {feedback?.status === 'manual' && <ManualCopy text={feedback.text} close={() => setFeedback(undefined)} />}
  </>
}

// Icon controls often sit inside a clipped, scrollable grid or an open dialog.
function CopyNotice({ button }: { button: HTMLButtonElement }) {
  const { top, bottom, left, width } = button.getBoundingClientRect()
  return createPortal(
    <span aria-hidden="true" className="fixed z-[100] pointer-events-none -translate-x-1/2 rounded-md bg-spin-oxfordblue text-white text-xs font-medium px-2 py-1 shadow"
      style={{ top: top >= 34 ? top - 31 : bottom + 5, left: Math.max(40, Math.min(window.innerWidth - 40, left + width / 2)) }}>
      Copied
    </span>,
    button.closest('dialog[open]') ?? document.fullscreenElement ?? document.body,
  )
}

function ManualCopy({ text, close }: { text: string; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  function select() {
    field.current?.focus()
    field.current?.select()
  }
  useLayoutEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal()
    select()
  }, [])

  // Use the top layer so the text remains selectable even when another
  // dialog is open. Keep Esc, close and click events local to this dialog.
  return createPortal(
    <dialog ref={dialog} aria-label="Copy manually" className="m-auto w-[min(94vw,480px)] max-h-[90dvh] rounded-xl text-spin-oxfordblue shadow-lg backdrop:bg-slate-950/30"
      onKeyDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()} onCancel={e => e.stopPropagation()}
      onClose={e => { e.stopPropagation(); close() }}>
      <div className="p-5">
        <h2 className="font-semibold">Copy manually</h2>
        <p className="text-[13px] text-slate-600 my-2">
          Automatic copy is unavailable. Press ⌘C or Ctrl+C, or choose Copy from the selection menu.
        </p>
        <textarea ref={field} readOnly aria-label="Text to copy" value={text} spellCheck={false}
          className="block rounded-lg w-full resize-y p-3 border border-slate-200 bg-slate-50 font-mono text-xs leading-relaxed select-text"
          rows={text.includes('\n') || text.length > 100 ? 6 : 2} />
        <div className="flex items-center justify-between mt-4">
          <button type="button" className="btn-secondary" onClick={select}>Select all</button>
          <button type="button" className="btn-primary" onClick={() => dialog.current?.close()}>Done</button>
        </div>
      </div>
    </dialog>,
    document.fullscreenElement ?? document.body,
  )
}
