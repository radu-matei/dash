import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { AlertCircle, CheckCircle2, FileText, Loader2, Lock, X } from 'lucide-react'
import { createPortal } from 'react-dom'
import CopyButton from './CopyButton'

const CodeEditor = lazy(() => import('./CodeEditor'))

interface Props {
  canEdit: boolean
  onClose: () => void
  onSaved: () => void
}

interface Manifest {
  name: string
  content: string
  readOnly: boolean
  redacted: boolean
}

async function fetchToml(): Promise<Manifest> {
  const res = await fetch('/api/spin-toml')
  const data = await res.json()
  if (!res.ok) throw new Error(data.error ?? res.statusText)
  return data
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

export default function EditSpinTomlModal({ canEdit, onClose, onSaved }: Props) {
  const [content, setContent]   = useState('')
  const [manifest, setManifest] = useState<Manifest>()
  const [loading, setLoading]   = useState(true)
  const [saving, setSaving]     = useState(false)
  const [error, setError]       = useState<string | null>(null)
  const [saved, setSaved]       = useState<string | null>(null)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const backdrop = useRef(false)

  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])

  useEffect(() => {
    let active = true
    fetchToml()
      .then(data => { if (active) { setManifest(data); setContent(data.content) } })
      .catch(e => { if (active) setError((e as Error).message) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [])

  // Never allow a masked preview to overwrite the source after a dashboard restart.
  const editable = canEdit && !manifest?.readOnly && !manifest?.redacted
  const dirty = !!manifest && content !== manifest.content
  const canSave = editable && dirty && !saving && !confirmDiscard

  function close() {
    if (saving) return
    if (!dirty) onClose()
    else if (!confirmDiscard) setConfirmDiscard(true)
    else resume()
  }

  function resume() {
    setConfirmDiscard(false)
  }

  async function handleSave() {
    if (!canSave || !manifest) return
    setSaving(true)
    setError(null)
    setSaved(null)
    try {
      const msg = await saveToml(content)
      setSaved(msg)
      setManifest({ ...manifest, content })
      onSaved()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  const lines = content.split('\n').length
  const shortcut = /Mac|iPhone|iPad/.test(navigator.userAgent) ? '⌘S' : 'Ctrl+S'
  const opening = <div role="status" className="flex-1 flex items-center justify-center text-sm text-slate-600 gap-2">
    <Loader2 size={16} className="animate-spin" />Opening manifest…
  </div>
  return createPortal(<dialog ref={dialog} aria-labelledby="manifest-title"
    className="m-auto p-0 w-[min(96vw,920px)] overflow-hidden overscroll-none rounded-2xl shadow-2xl text-spin-oxfordblue backdrop:bg-spin-oxfordblue/40"
    onPointerDown={e => { backdrop.current = e.target === e.currentTarget }}
    onClick={e => { if (backdrop.current && e.target === e.currentTarget) close() }}
    onCancel={e => { e.preventDefault(); close() }}
    onKeyDown={e => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        if (!e.repeat) void handleSave()
      }
    }}>
    <div className={manifest || loading ? 'flex flex-col h-[90dvh] max-h-[calc(100dvh-2rem)]' : ''}>
      <header className="flex items-center gap-3 p-4 sm:px-5 border-b border-slate-200">
        <span className="workspace-mark" data-tone="teal"><FileText size={19} /></span>
        <div className="flex-1 min-w-0">
          <div className="flex items-center flex-wrap gap-x-2">
            <h2 className="text-lg tracking-tight font-semibold truncate" id="manifest-title">{editable && 'Edit '}{manifest?.name || 'Manifest'}</h2>
            {!editable && <span className="badge-brand"><Lock size={12} />Read-only</span>}
          </div>
          {editable && <p className="text-xs text-slate-600">Spin restarts after the manifest passes validation.</p>}
        </div>
        {manifest && <CopyButton text={content} label={manifest.redacted ? 'Copy preview' : 'Copy'} showLabel />}
        <button className="btn-ghost btn-icon" onClick={close} disabled={saving} aria-label="Close dialog"><X size={17} /></button>
      </header>
      {manifest ? <>
        <div className="flex items-center flex-wrap gap-2 justify-between bg-slate-50 border-b border-slate-200 px-4 sm:px-5 py-2 text-xs text-slate-600">
          <span>{lines} {lines === 1 ? 'line' : 'lines'}</span>
          {manifest.redacted && <span>Formatted preview · Sensitive values masked</span>}
          {!editable && !manifest.redacted && <span>Start the dashboard with <code>--allow-edits</code> to edit.</span>}
          {dirty && <span className="badge-amber">Unsaved changes</span>}
        </div>
        <Suspense fallback={opening}>
          <CodeEditor label={manifest.name || 'spin.toml'} language="toml" value={content}
            autoFocus={!confirmDiscard && !saving} readOnly={!editable || saving || confirmDiscard}
            onChange={value => { setContent(value); setError(null); setSaved(null) }} />
        </Suspense>
      </> : loading ? opening : null}
      {error && <div role="alert" className="flex items-start gap-2 text-xs text-red-700 bg-red-50 px-5 py-3 max-h-[20dvh] overflow-auto">
        <AlertCircle size={16} className="shrink-0" /><span className="font-mono [overflow-wrap:anywhere]">{error}</span>
      </div>}
      {(editable || confirmDiscard) && manifest && <footer className="flex flex-wrap justify-end items-center gap-2 p-3 sm:px-5 border-t border-slate-200">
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
      </footer>}
    </div>
  </dialog>, document.body)
}
