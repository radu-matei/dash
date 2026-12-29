import { useState } from 'react'
import { Database, Globe, KeyRound, Sparkles } from 'lucide-react'
import ManifestDialog from './ManifestDialog'
import Dropdown from './Dropdown'
import { addBinding } from '../api/client'
import type { ComponentInfo } from '../api/client'

interface Props {
  components: ComponentInfo[]
  onClose: () => void
  onSuccess: () => void
  /** Pre-select a component when opened from the component detail pane. */
  initialComponentId?: string
}

type ServiceBindingType = 'kv' | 'sqlite' | 'ai' | 'outbound-host'

const TYPE_META: Record<ServiceBindingType, {
  label: string
  icon: typeof KeyRound
  activeClass: string
  fieldLabel: string
  placeholder: string
  hint?: string
  tomlField: string
  forceLower: boolean
}> = {
  kv: {
    label: 'Key-Value',
    icon: KeyRound,
    activeClass: 'bg-teal-50 border-teal-400 text-teal-700',
    fieldLabel: 'Store name',
    placeholder: 'default',
    hint: 'The "default" store is provided automatically by Spin.',
    tomlField: 'key_value_stores',
    forceLower: true,
  },
  sqlite: {
    label: 'SQLite',
    icon: Database,
    activeClass: 'bg-blue-50 border-blue-400 text-blue-700',
    fieldLabel: 'Database name',
    placeholder: 'default',
    hint: 'The "default" database is provided automatically by Spin.',
    tomlField: 'sqlite_databases',
    forceLower: true,
  },
  ai: {
    label: 'AI Model',
    icon: Sparkles,
    activeClass: 'bg-indigo-50 border-indigo-400 text-indigo-700',
    fieldLabel: 'Model name',
    placeholder: 'llama2-chat',
    hint: 'e.g. llama2-chat, codellama-instruct, llama3-8b-instruct',
    tomlField: 'ai_models',
    forceLower: true,
  },
  'outbound-host': {
    label: 'Outbound HTTP',
    icon: Globe,
    activeClass: 'bg-teal-50 border-teal-400 text-teal-700',
    fieldLabel: 'URL pattern',
    placeholder: 'https://api.example.com',
    hint: 'Wildcards allowed — e.g. https://*.example.com or * for any host.',
    tomlField: 'allowed_outbound_hosts',
    forceLower: false,
  },
}

export default function AddServiceBindingDialog({ components, onClose, onSuccess, initialComponentId }: Props) {
  const [componentId, setComponentId] = useState(initialComponentId ?? (components[0]?.id ?? ''))
  const [type, setType]               = useState<ServiceBindingType>('kv')
  const [value, setValue]             = useState('')
  const [busy, setBusy]               = useState(false)
  const [error, setError]             = useState<string | null>(null)
  const [done, setDone]               = useState<string | null>(null)

  const meta         = TYPE_META[type]
  const selectedComp = components.find(c => c.id === componentId)

  // Existing values for the selected type on the selected component.
  const existingValues: string[] = {
    kv:              selectedComp?.keyValueStores        ?? [],
    sqlite:          selectedComp?.sqliteDatabases       ?? [],
    ai:              selectedComp?.aiModels              ?? [],
    'outbound-host': selectedComp?.allowedOutboundHosts  ?? [],
  }[type]

  // Validate store / database names (kv and sqlite only).
  const nameValid = (type === 'kv' || type === 'sqlite')
    ? /^[a-z0-9][a-z0-9_-]*$/.test(value)
    : true

  function reset() {
    setValue('')
    setError(null)
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (busy || done) return
    if (!componentId || !value || !nameValid) return
    setBusy(true)
    setError(null)
    try {
      const res = await addBinding(componentId, type, value)
      setDone(res.message)
      onSuccess()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const canSubmit = !busy && !!componentId && !!value && nameValid

  return (
    <ManifestDialog title="Add Service Binding" icon={meta.icon}
      submit="Add Service Binding" canSubmit={canSubmit}
      onSubmit={handleSubmit} onClose={onClose} busy={busy} error={error} done={done}>
      {/* Service type selector — 2×2 grid */}
      <div className="space-y-1.5">
        <label className="text-[13px] font-semibold text-spin-oxfordblue">Service type</label>
        <div className="grid grid-cols-2 gap-2">
          {(Object.entries(TYPE_META) as [ServiceBindingType, typeof TYPE_META[ServiceBindingType]][]).map(([t, m]) => {
            const Icon = m.icon
            return (
              <button
                key={t}
                type="button"
                className={`flex items-center justify-center gap-1.5 py-2.5 rounded-lg border text-xs font-medium transition-colors ${
                  type === t ? m.activeClass + ' shadow-sm' : 'bg-white border-slate-200 text-slate-500 hover:border-slate-300'
                }`}
                aria-pressed={type === t}
                data-initial-focus={type === t ? '' : undefined}
                onClick={() => { if (t !== type) { setType(t); reset() } }}
                disabled={busy || !!done}
              >
                <Icon className="w-3.5 h-3.5" />
                {m.label}
              </button>
            )
          })}
        </div>
      </div>

      {/* Component selector */}
      <div className="space-y-1.5">
        <label htmlFor="binding-component" className="text-[13px] font-semibold text-spin-oxfordblue">Component</label>
        <Dropdown id="binding-component" className="w-full" value={componentId}
          options={components.map(c => c.id)} disabled={busy || !!done}
          onChange={value => { setComponentId(value); reset() }} />
        {/* Existing bindings context */}
        {existingValues.length > 0 && (
          <div className="flex flex-wrap gap-1 mt-1">
            {existingValues.map((s: string) => {
              const Icon = meta.icon
              return (
                <span key={s} className="badge badge-gray text-[11px]">
                  <Icon className="w-2.5 h-2.5" />{s}
                </span>
              )
            })}
          </div>
        )}
      </div>

      {/* Service value input */}
      <div className="space-y-1.5">
        <label htmlFor="binding-value" className="text-[13px] font-semibold text-spin-oxfordblue">{meta.fieldLabel}</label>
        <input id="binding-value"
          className={`input-mono w-full ${value && !nameValid ? 'border-red-300 ring-red-200' : ''}`}
          placeholder={meta.placeholder}
          value={value}
          onChange={e => setValue(meta.forceLower ? e.target.value.toLowerCase() : e.target.value)}
          disabled={busy || !!done}
        />
        {value && !nameValid && (
          <p className="text-xs text-red-700">Lowercase letters, digits, hyphens, underscores. Must start with a letter or digit.</p>
        )}
        {meta.hint && !(value && !nameValid) && (
          <p className="text-xs text-slate-500">{meta.hint}</p>
        )}
      </div>

      {/* spin.toml preview */}
      {componentId && value && nameValid && (
        <div className="bg-slate-50 border border-slate-200 rounded-xl px-4 py-3">
          <p className="text-xs text-slate-600 mb-1 font-semibold">spin.toml preview</p>
          <code className="text-xs font-mono text-slate-700 block">[component.{componentId}]</code>
          <code className="text-xs font-mono text-slate-800 block">
            {meta.tomlField} = [{[...existingValues, value].map((s: string) => `"${s}"`).join(', ')}]
          </code>
        </div>
      )}
    </ManifestDialog>
  )
}
