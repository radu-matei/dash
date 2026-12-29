import { useState } from 'react'
import { GitMerge, Layers, Plus } from 'lucide-react'
import ManifestDialog from './ManifestDialog'
import Dropdown from './Dropdown'
import { addComponentVariable, addVariable } from '../api/client'
import { useAppStore } from '../store/appContext'

interface Props {
  onClose: () => void
  onSuccess: () => void
  /** Open directly into 'wire' mode when launched from a component context. */
  initialMode?: 'new' | 'wire'
}

export default function AddVariableDialog({ onClose, onSuccess, initialMode = 'new' }: Props) {
  const { app }    = useAppStore()
  const components = app?.components ?? []

  const [mode, setMode] = useState<'new' | 'wire'>(initialMode)

  // ── "New variable" state ──────────────────────────────────────────────────
  const [name, setName]                   = useState('')
  const [defaultValue, setDefault]        = useState('')
  const [required, setRequired]           = useState(false)
  const [secret, setSecret]               = useState(false)
  const [selectedComps, setSelectedComps] = useState<Set<string>>(new Set())

  // ── "Wire to component" state ─────────────────────────────────────────────
  const [wireCompId, setWireCompId]   = useState(components[0]?.id ?? '')
  const [wireVarName, setWireVarName] = useState('')

  // ── Shared async state ────────────────────────────────────────────────────
  const [busy, setBusy]   = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone]   = useState<string | null>(null)

  // ── "New variable" derived ────────────────────────────────────────────────
  const nameValid     = /^[a-z_][a-z0-9_]*$/.test(name)
  const alreadyExists = (app?.variableKeys ?? []).includes(name)

  // ── "Wire to component" derived ───────────────────────────────────────────
  const wireComp       = components.find(c => c.id === wireCompId)
  const wiredVarKeys   = new Set(Object.keys(wireComp?.variables ?? {}))
  const unwiredVarKeys = (app?.variableKeys ?? []).filter(k => !wiredVarKeys.has(k))

  function switchMode(m: 'new' | 'wire') {
    setMode(m)
    setError(null)
    setDone(null)
    setWireVarName('')
  }

  function toggleComp(id: string) {
    setSelectedComps(prev => {
      const next = new Set(prev)
      next.has(id) ? next.delete(id) : next.add(id)
      return next
    })
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (busy || done) return
    if (mode === 'new' && (!nameValid || alreadyExists)) return
    if (mode === 'wire' && (!wireCompId || !wireVarName)) return
    setBusy(true)
    setError(null)
    try {
      const res = mode === 'new'
        ? await addVariable(name, defaultValue, required, secret, [...selectedComps])
        : await addComponentVariable(wireCompId, wireVarName)
      setDone(res.message)
      onSuccess()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  // spin.toml preview helpers (new-variable mode)
  const varDecl = required
    ? `${name} = { required = true${secret ? ', secret = true' : ''} }`
    : defaultValue
      ? `${name} = { default = "${defaultValue}"${secret ? ', secret = true' : ''} }`
      : `${name} = {${secret ? ' secret = true ' : ''}}`
  const mustache = `{{ ${name} }}`

  const canSubmitNew  = !busy && !!name && nameValid && !alreadyExists
  const canSubmitWire = !busy && !!wireCompId && !!wireVarName

  return (
    <ManifestDialog title="Variable" icon={Layers}
      submit={mode === 'new' ? 'Add Variable' : 'Wire Variable'}
      canSubmit={mode === 'new' ? canSubmitNew : canSubmitWire}
      onSubmit={handleSubmit} onClose={onClose} busy={busy} error={error} done={done}>
      {/* Mode selector */}
      <div className="tab-group w-full" role="group" aria-label="Variable action">
        <button
          type="button"
          className={`flex-1 tab whitespace-normal justify-center max-sm:px-1 ${mode === 'new' ? 'tab-active' : ''}`}
          aria-pressed={mode === 'new'}
          onClick={() => { if (mode !== 'new') switchMode('new') }}
          disabled={busy || !!done}
        >
          <Plus className="w-3.5 h-3.5" />
          New variable
        </button>
        <button
          type="button"
          className={`flex-1 tab whitespace-normal justify-center max-sm:px-1 ${mode === 'wire' ? 'tab-active' : ''}`}
          aria-pressed={mode === 'wire'}
          onClick={() => { if (mode !== 'wire') switchMode('wire') }}
          disabled={busy || !!done}
        >
          <GitMerge className="w-3.5 h-3.5" />
          Wire to component
        </button>
      </div>

      {/* ── New variable form ──────────────────────────────────────────────── */}
      {mode === 'new' && (
        <>
          {/* Name */}
          <div className="space-y-1.5">
            <label htmlFor="variable-name" className="text-[13px] font-semibold text-spin-oxfordblue">Variable name</label>
            <input id="variable-name"
              className={`input-mono w-full ${name && (!nameValid || alreadyExists) ? 'border-red-300 focus:ring-red-200' : ''}`}
              placeholder="api_token"
              value={name}
              onChange={e => setName(e.target.value.toLowerCase())}
              disabled={busy || !!done}
              data-initial-focus autoFocus
            />
            {name && !nameValid && (
              <p className="text-xs text-red-700">Lowercase letters, digits, underscores. Must start with a letter or underscore.</p>
            )}
            {name && nameValid && alreadyExists && (
              <p className="text-xs text-red-700">A variable named <code className="font-mono">{name}</code> already exists.</p>
            )}
          </div>

          {/* Default value */}
          <div className="space-y-1.5">
            <label htmlFor="variable-default" className="text-[13px] font-semibold text-spin-oxfordblue">Default value</label>
            <input id="variable-default"
              className="input-mono w-full"
              placeholder={required ? '(required — no default)' : 'e.g. http://api.example.com'}
              value={defaultValue}
              onChange={e => setDefault(e.target.value)}
              disabled={busy || !!done || required}
            />
          </div>

          {/* Flags */}
          <div className="flex gap-6">
            <label className="flex items-center gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                className="w-4 h-4 rounded accent-spin-seagreen"
                checked={required}
                onChange={e => { setRequired(e.target.checked); if (e.target.checked) setDefault('') }}
                disabled={busy || !!done}
              />
              <span className="text-sm text-slate-700">Required</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                className="w-4 h-4 rounded accent-spin-seagreen"
                checked={secret}
                onChange={e => setSecret(e.target.checked)}
                disabled={busy || !!done}
              />
              <span className="text-sm text-slate-700">Secret</span>
            </label>
          </div>

          {/* Component wiring */}
          {components.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-[13px] font-semibold text-spin-oxfordblue">
                  Expose to components
                </label>
                <button
                  type="button"
                  className="text-xs text-teal-700 hover:underline"
                  onClick={() => setSelectedComps(
                    selectedComps.size === components.length
                      ? new Set()
                      : new Set(components.map(c => c.id))
                  )}
                  disabled={busy || !!done}
                >
                  {selectedComps.size === components.length ? 'Deselect all' : 'Select all'}
                </button>
              </div>
              <div className="space-y-1.5">
                {components.map(c => (
                  <label
                    key={c.id}
                    className={`flex items-center gap-3 px-3 py-2.5 rounded-xl border cursor-pointer transition-all ${
                      selectedComps.has(c.id)
                        ? 'bg-spin-oxfordblue/5 border-spin-seagreen/40'
                        : 'bg-white border-slate-200 hover:border-slate-300'
                    }`}
                  >
                    <input
                      type="checkbox"
                      className="w-4 h-4 rounded accent-spin-seagreen shrink-0"
                      checked={selectedComps.has(c.id)}
                      onChange={() => toggleComp(c.id)}
                      disabled={busy || !!done}
                    />
                    <div className="min-w-0">
                      <span className="text-sm font-medium text-slate-800 font-mono">{c.id}</span>
                      {selectedComps.has(c.id) && name && nameValid && (
                        <div className="text-[11px] text-slate-500 font-mono mt-0.5 truncate">
                          {name} = &quot;{mustache}&quot;
                        </div>
                      )}
                    </div>
                  </label>
                ))}
              </div>
              {selectedComps.size === 0 && (
                <p className="text-xs text-amber-800">
                  No components selected — the variable will be declared in <code className="font-mono">[variables]</code> but no component can read it until wired.
                </p>
              )}
            </div>
          )}

          {/* spin.toml preview */}
          {name && nameValid && (
            <div className="bg-slate-50 border border-slate-200 rounded-xl px-4 py-3 space-y-1">
              <p className="text-xs text-slate-500 font-semibold uppercase tracking-wider mb-2">spin.toml preview</p>
              <code className="text-xs font-mono text-slate-700 block">[variables]</code>
              <code className="text-xs font-mono text-slate-800 block">{varDecl}</code>
              {selectedComps.size > 0 && (
                <>
                  <div className="pt-1" />
                  {[...selectedComps].map(id => (
                    <div key={id}>
                      <code className="text-xs font-mono text-slate-700 block">[component.{id}.variables]</code>
                      <code className="text-xs font-mono text-slate-800 block">{name} = &quot;{mustache}&quot;</code>
                    </div>
                  ))}
                </>
              )}
            </div>
          )}
        </>
      )}

      {/* ── Wire to component form ────────────────────────────────────────── */}
      {mode === 'wire' && (
        <>
          {/* Component selector */}
          <div className="space-y-1.5">
            <label htmlFor="wire-component" className="text-[13px] font-semibold text-spin-oxfordblue">Component</label>
            <Dropdown id="wire-component" className="w-full" value={wireCompId}
              options={components.map(c => c.id)} disabled={busy || !!done}
              onChange={value => { setWireCompId(value); setWireVarName('') }}
              data-initial-focus autoFocus />
            {wiredVarKeys.size > 0 && (
              <div className="flex flex-wrap gap-1 mt-1">
                {[...wiredVarKeys].map(k => (
                  <span key={k} className="badge badge-gray text-[11px]">
                    <Layers className="w-2.5 h-2.5" />{k}
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Variable selector */}
          <div className="space-y-1.5">
            <label htmlFor="wire-variable" className="text-[13px] font-semibold text-spin-oxfordblue">Variable</label>
            {unwiredVarKeys.length === 0 ? (
              <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                All declared variables are already wired to this component, or none have been declared in{' '}
                <code className="font-mono">[variables]</code> yet. Use <strong>New variable</strong> to create one.
              </p>
            ) : (
              <Dropdown id="wire-variable" className="w-full" value={wireVarName}
                onChange={setWireVarName}
                disabled={busy || !!done}
                options={[{ value: '', label: 'Select variable…' }, ...unwiredVarKeys]} />
            )}
          </div>

          {/* spin.toml preview */}
          {wireCompId && wireVarName && (
            <div className="bg-slate-50 border border-slate-200 rounded-xl px-4 py-3">
              <p className="text-xs text-slate-600 mb-1 font-semibold">spin.toml preview</p>
              <code className="text-xs font-mono text-slate-700 block">[component.{wireCompId}.variables]</code>
              <code className="text-xs font-mono text-slate-800 block">{wireVarName} = &#34;&#123;&#123; {wireVarName} &#125;&#125;&#34;</code>
            </div>
          )}
        </>
      )}
    </ManifestDialog>
  )
}
