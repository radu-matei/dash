import { useEffect, useRef, useState } from 'react'
import { Braces, Download, Pencil, Trash2, Upload, X } from 'lucide-react'
import CopyButton from '../CopyButton'
import CodeEditor from '../CodeEditor'
import { BytePreview, JsonPreview } from './KVPreview'
import { formatJson, jsonProblem } from './kvDetail'
import { formatSize, type KVKeyEntry } from './kvUtils'

type View = 'preview' | 'raw' | 'bytes' | 'edit'
type Mode = 'json' | 'text' | 'file'

interface Props {
  entry: KVKeyEntry
  isNew?: boolean
  onClose: () => void
  onSave: (key: string, value: string | ArrayBuffer) => Promise<void>
  onDelete: (key: string) => void
  onDirtyChange?: (dirty: boolean) => void
  onSavingChange?: (saving: boolean) => void
}

function download(entry: KVKeyEntry) {
  const blob = new Blob([entry.rawBytes ?? new TextEncoder().encode(entry.value ?? '')], { type: 'application/octet-stream' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = entry.key.replace(/[\\/]/g, '_') || 'kv-value.bin'
  a.click()
  URL.revokeObjectURL(a.href)
}

function initialMode(entry: KVKeyEntry): Mode {
  return entry.type === 'binary' ? 'file' : entry.type === 'json' ? 'json' : 'text'
}

export default function KVDetailPanel({ entry, isNew, onClose, onSave, onDelete, onDirtyChange, onSavingChange }: Props) {
  const [view, setView] = useState<View>(isNew ? 'edit' : 'preview')
  const [mode, setMode] = useState<Mode>(() => initialMode(entry))
  const [text, setText] = useState<string | null>(null)
  const [file, setFile] = useState<File | null>(null)
  const [name, setName] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const fileInput = useRef<HTMLInputElement>(null)
  const editing = view === 'edit'
  const binary = entry.type === 'binary'
  const json = entry.type === 'json'
  const value = binary ? '' : entry.value ?? ''
  const draft = text ?? value
  const key = isNew ? name : entry.key
  const dirty = file !== null || draft !== value || name.length > 0
  const problem = editing && mode === 'json' ? jsonProblem(draft) : ''
  const canSave = editing && !saving && (!isNew || !!name) && !problem && (mode === 'file' ? !!file : isNew || draft !== value)
  const tabs: [View, string][] = []
  if (!binary) tabs.push(['preview', json ? 'Tree' : 'Text'])
  if (json) tabs.push(['raw', 'Raw'])
  tabs.push(['bytes', 'Bytes'])

  useEffect(() => {
    onDirtyChange?.(dirty)
    if (!dirty) return
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('beforeunload', warn)
    return () => {
      window.removeEventListener('beforeunload', warn)
      onDirtyChange?.(false)
    }
  }, [dirty, onDirtyChange])

  function finishEdit() {
    setText(null)
    setFile(null)
    setError('')
    setName('')
    setView('preview')
  }

  async function save() {
    if (!canSave) return
    const otherDraft = mode === 'file' ? draft !== value : file !== null
    if (otherDraft && !confirm('Save this value and discard the draft in the other input mode?')) return
    setSaving(true)
    onSavingChange?.(true)
    setError('')
    try {
      // Read only the chosen file, once. Selecting another file cannot race
      // an earlier asynchronous read and replace the intended bytes.
      const data = mode === 'file' ? await file!.arrayBuffer() : draft
      await onSave(key, data)
      finishEdit()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save this key.')
    } finally {
      setSaving(false)
      onSavingChange?.(false)
    }
  }

  function cancel() {
    if (isNew) return onClose()
    if (!dirty || confirm('Discard unsaved changes to this value?')) finishEdit()
  }

  function selectFile(selected: File | undefined) {
    if (!selected || saving) return
    setFile(selected)
    setError('')
  }

  return (
    <section aria-label={isNew ? 'Create key' : 'Key details'} className="flex-1 min-w-0 min-h-0 flex flex-col bg-white text-xs text-spin-oxfordblue"
      onKeyDownCapture={event => {
        if (editing && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
          event.preventDefault()
          event.stopPropagation()
          if (!event.repeat) void save()
        }
      }}>
      <header className="flex items-start gap-1 px-3 py-3 border-b border-[#dce3ee] shrink-0 [&>.btn-icon]:p-1.5">
        {isNew ? (
          <label className="flex-1 min-w-0 font-medium">
            Key name
            <input autoFocus className="input-mono mt-1.5 w-full text-xs" placeholder="Enter key name…"
              value={name} onChange={event => { setName(event.target.value); setError('') }} disabled={saving} />
          </label>
        ) : (
          <>
            <div className="flex-1 min-w-0">
              <div className="flex items-start gap-1">
                <h2 className="font-mono font-semibold text-[13px] leading-5 break-all whitespace-pre-wrap max-h-[60px] overflow-y-auto select-all" title={entry.key}>
                  {entry.key || <span className="font-sans text-slate-500">(empty key)</span>}
                </h2>
                <CopyButton text={entry.key} label="Copy key" />
              </div>
              <p className="text-slate-500 tabular-nums mt-0.5">
                {binary ? 'Binary' : json ? 'JSON' : 'UTF-8 text'}
                {entry.size != null && <span title={entry.size.toLocaleString() + ' bytes'}> · {formatSize(entry.size)}</span>}
                {dirty && <span className="text-amber-700"> · Unsaved changes</span>}
              </p>
            </div>
            <button type="button" className="btn-ghost btn-icon" title="Download value" aria-label="Download value" onClick={() => download(entry)}>
              <Download size={14} />
            </button>
            <button type="button" className="btn-ghost btn-icon hover:text-red-700" title="Delete key" aria-label="Delete key"
              disabled={dirty || saving} onClick={() => onDelete(entry.key)}><Trash2 size={14} /></button>
          </>
        )}
        <button type="button" className="btn-ghost btn-icon" disabled={saving} onClick={onClose} title="Close" aria-label="Close key details">
          <X size={14} />
        </button>
      </header>

      {!isNew && (
        <div className="flex items-center gap-2 px-3 py-2 shrink-0 border-b border-[#dce3ee]">
          <div className="tab-group" role="group" aria-label="Stored value">
            {tabs.map(([id, label]) => {
              const selected = id === view || (binary && !editing)
              return <button type="button" className={'tab px-2.5 ' + (selected ? 'tab-active' : 'text-slate-600')}
                key={id} disabled={saving} aria-pressed={selected} onClick={() => setView(id)}>{label}</button>
            })}
          </div>
          <div className="ml-auto flex items-center gap-2">
            {!binary && !editing && <CopyButton text={value} label="Copy raw value" />}
            <button type="button" className={'btn-secondary h-8 px-2 text-xs ' + (editing ? 'bg-slate-50 text-[#087465]' : '')}
              onClick={() => { if (!editing && !dirty) setMode(initialMode(entry)); setView('edit') }} disabled={saving} aria-pressed={editing}>
              <Pencil size={14} /> Edit
            </button>
          </div>
        </div>
      )}

      {editing ? (
        <div className="flex-1 min-h-0 flex flex-col p-3 gap-3 overflow-y-auto">
          <div className="flex items-center justify-between gap-2">
            <div className="tab-group" role="group" aria-label="Value input">
              {(['json', 'text', 'file'] as const).map(id => (
                <button type="button" key={id} aria-pressed={mode === id} disabled={saving} onClick={() => { setMode(id); setError('') }}
                  className={'tab px-3 ' + (mode === id ? 'tab-active' : 'text-slate-600')}>
                  {{ json: 'JSON', text: 'Text', file: 'File' }[id]}
                </button>
              ))}
            </div>
            {mode === 'json' && (
              <button type="button" disabled={!!problem || saving} className="btn-ghost text-xs px-2" title="Format JSON" onClick={() => {
                try { setText(formatJson(draft)); setError('') }
                catch (e) { setError((e as Error).message) }
              }}>
                <Braces size={14} /> Format
              </button>
            )}
          </div>
          {mode === 'file' ? (
            <>
              <button type="button" disabled={saving} className="flex-1 min-h-32 flex flex-col items-center justify-center gap-2 p-4 border border-dashed border-slate-300 rounded-lg hover:bg-slate-50"
                onClick={() => fileInput.current?.click()} onDragOver={event => event.preventDefault()}
                onDrop={event => { event.preventDefault(); selectFile(event.dataTransfer.files[0]) }}>
                <Upload size={18} className="text-[#087465]" />
                <span className="font-medium break-all">{file ? file.name : 'Drop a file or click to browse'}</span>
                <span className="text-slate-500">{file ? formatSize(file.size) + ' · Choose another file' : 'The file contents will be stored as bytes.'}</span>
              </button>
              <input ref={fileInput} type="file" className="hidden" onChange={event => selectFile(event.target.files?.[0])} />
            </>
          ) : (
            <div className="flex-1 min-h-32 flex flex-col">
              <CodeEditor label="Value editor"
                className="flex-1 min-h-0 overflow-hidden rounded-lg border border-[#dce3ee] focus-within:border-[#087465]"
                value={draft} language={mode} readOnly={saving} onChange={value => { setText(value); setError('') }} />
            </div>
          )}
          {(error || problem) && <p role="alert" className="text-red-700 break-words max-h-24 overflow-auto shrink-0">{error || problem}</p>}
          <div className="flex items-center gap-2">
            {mode !== 'file' && <span className="text-slate-500 tabular-nums">
              {formatSize(new TextEncoder().encode(draft).byteLength)}
              {mode === 'json' && !problem && <span className="text-[#087465]"> · Valid JSON</span>}
            </span>}
            <button type="button" disabled={saving} className="btn-ghost text-xs ml-auto" onClick={cancel}>Cancel</button>
            <button type="button" disabled={!canSave} className="btn-primary text-xs" onClick={save} aria-keyshortcuts="Control+S Meta+S">
              {saving ? 'Saving…' : isNew ? 'Create' : 'Save'}
            </button>
          </div>
        </div>
      ) : view === 'bytes' || binary ? (
        entry.rawBytes && <BytePreview buffer={entry.rawBytes} />
      ) : view === 'preview' && json ? (
        <JsonPreview text={value} />
      ) : (
        <pre tabIndex={0} aria-label="Stored text" className="flex-1 p-4 leading-6 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere] [font-variant-ligatures:none]">
          {value || <span className="text-slate-500 font-sans">Empty value</span>}
        </pre>
      )}
    </section>
  )
}
