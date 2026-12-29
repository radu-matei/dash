import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { AlertCircle, CheckCircle2, FileText, Loader2, X } from 'lucide-react'

interface Props {
  onClose: () => void
  onSaved: () => void
}

async function fetchToml(): Promise<string> {
  const res = await fetch('/api/spin-toml')
  if (!res.ok) throw new Error(await res.text())
  const data = await res.json() as { content: string }
  return data.content
}

async function saveToml(content: string): Promise<string> {
  const res = await fetch('/api/spin-toml', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content }),
  })
  const data = await res.json() as { message?: string; error?: string }
  if (!res.ok) throw new Error(data.error ?? res.statusText)
  return data.message ?? 'Saved.'
}

export default function EditSpinTomlModal({ onClose, onSaved }: Props) {
  const [content, setContent]   = useState('')
  const [original, setOriginal] = useState('')
  const [loading, setLoading]   = useState(true)
  const [saving, setSaving]     = useState(false)
  const [error, setError]       = useState<string | null>(null)
  const [saved, setSaved]       = useState<string | null>(null)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const textareaRef             = useRef<HTMLTextAreaElement>(null)

  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])

  useEffect(() => {
    let active = true
    fetchToml()
      .then(c => { if (active) { setContent(c); setOriginal(c); setLoaded(true) } })
      .catch(e => { if (active) setError((e as Error).message) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [])

  // Focus textarea once loaded
  useEffect(() => {
    if (!loading) textareaRef.current?.focus()
  }, [loading])

  const dirty = content !== original
  const canSave = loaded && dirty && !saving && !confirmDiscard

  function close() {
    if (saving) return
    if (!dirty) onClose()
    else if (!confirmDiscard) setConfirmDiscard(true)
    else resume()
  }

  function resume() {
    setConfirmDiscard(false)
    textareaRef.current?.focus()
  }

  async function handleSave() {
    if (!canSave) return
    setSaving(true)
    setError(null)
    setSaved(null)
    try {
      const msg = await saveToml(content)
      setSaved(msg)
      setOriginal(content)
      onSaved()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  const shortcut = /Mac|iPhone|iPad/.test(navigator.userAgent) ? '⌘S' : 'Ctrl+S'
  return <dialog ref={dialog} aria-labelledby="manifest-title"
    className="m-auto w-[min(96vw,920px)] rounded-2xl shadow-2xl text-spin-oxfordblue backdrop:bg-spin-oxfordblue/40"
    onCancel={e => { e.preventDefault(); close() }}
    onKeyDown={e => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        if (!e.repeat) void handleSave()
      }
    }}>
    <div className="flex flex-col h-[90dvh]">
      <header className="flex items-center gap-3 p-4 sm:px-5 border-b border-slate-200">
        <span className="workspace-mark" data-tone="teal"><FileText size={19} /></span>
        <div className="flex-1">
          <h2 className="text-lg tracking-tight font-semibold" id="manifest-title">Edit spin.toml</h2>
          <p className="text-xs text-slate-600">Spin restarts after the manifest passes validation.</p>
        </div>
        <button className="btn-ghost btn-icon" onClick={close} disabled={saving} aria-label="Close dialog"><X size={17} /></button>
      </header>
      <div className="flex items-center justify-between bg-slate-50 border-b border-slate-200 px-4 sm:px-5 py-2 text-xs text-slate-600">
        <span>{loaded && content.split('\n').length + ' lines'}</span>
        {dirty && <span className="badge-amber">Unsaved changes</span>}
      </div>
      {loaded ? <textarea aria-label="spin.toml" ref={textareaRef}
        className="flex-1 min-h-0 p-4 sm:px-5 resize-none text-[13px] leading-relaxed font-mono focus-visible:-outline-offset-2"
        spellCheck={false} value={content} autoCapitalize="off" autoCorrect="off"
        onChange={e => { setContent(e.target.value); setError(null); setSaved(null) }}
        readOnly={saving || confirmDiscard} style={{ tabSize: 2 }} />
        : <div className="flex-1 flex items-center justify-center text-slate-600 gap-2">
          {loading && <><Loader2 size={16} className="animate-spin" />Loading spin.toml…</>}
        </div>}
      {error && <div role="alert" className="flex items-start gap-2 text-xs text-red-700 bg-red-50 px-5 py-3 max-h-[20dvh] overflow-auto">
        <AlertCircle size={16} className="shrink-0" /><span className="font-mono [overflow-wrap:anywhere]">{error}</span>
      </div>}
      <footer className="flex flex-wrap justify-end items-center gap-2 p-3 sm:px-5 border-t border-slate-200">
        {confirmDiscard ? <>
          <span role="alert" className="mr-auto text-sm font-medium">Discard unsaved changes?</span>
          <button autoFocus className="btn-secondary" onClick={resume}>Keep editing</button>
          <button className="btn-danger" onClick={onClose}>Discard</button>
        </> : <>
          {saved ? <span role="status" className="mr-auto inline-flex items-center gap-2 text-xs text-teal-700">
            <CheckCircle2 size={15} />{saved}
          </span> : <span className="mr-auto text-xs text-slate-600 hidden sm:inline"><kbd>{shortcut}</kbd> to save</span>}
          <button className="btn-secondary" onClick={close} disabled={saving}>Close</button>
          <button className="btn-primary" disabled={!canSave} onClick={handleSave}>
            {saving ? <><Loader2 size={14} className="animate-spin" />Saving…</> : 'Save & Restart'}
          </button>
        </>}
      </footer>
    </div>
  </dialog>
}
