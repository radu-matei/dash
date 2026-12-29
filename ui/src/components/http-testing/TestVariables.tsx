import { useEffect, useRef, useState } from 'react'
import { Braces, Eye, EyeOff, Lock, Plus, Trash2, X } from 'lucide-react'
import { useAppStore } from '../../store/appContext'
import { useTestRuns } from '../../store/testRunContext'
import { automatic, sensitive, variableProblem } from './suite'

export default function TestVariables({ onClose, keys }: { onClose: () => void; keys: string[] }) {
  const { app } = useAppStore()
  const { variables, setVariables } = useTestRuns()
  const [items, setItems] = useState(variables)
  const [show, setShow] = useState<number>()
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { ref.current?.showModal() }, [])
  const declared = app?.overviewVariables ?? []
  const choices = [...new Set([...keys, ...declared.map(v => v.key)])]
    .filter(k => !automatic.includes(k) && !items.some(v => v.key === k))
  const error = variableProblem(items)
  const edit = (index: number, patch: Partial<typeof items[number]>) =>
    setItems(old => old.map((v, i) => i === index ? { ...v, ...patch } : v))

  return <dialog ref={ref} className="test-vars" aria-labelledby="test-vars-title" onCancel={onClose}>
    <form onSubmit={e => { e.preventDefault(); if (!error) { setVariables(items); onClose() } }}>
      <header>
        <span className="workspace-mark" data-tone="violet"><Braces size={18} /></span>
        <h2 className="text-lg tracking-tight" id="test-vars-title">Test variables</h2>
        <button type="button" className="btn-ghost btn-icon ml-auto" aria-label="Close variables" onClick={onClose}><X size={16} /></button>
      </header>
      <div className="test-vars-content">
        <p>These values apply to the next runs of any test in this app. Use <code>{'{{name}}'}</code> in a Hurl file.</p>
        <div className="test-auto">
          <code>base_url</code><span className="truncate">{app?.listenAddr ?? 'Spin app address'}</span>
          <code>run_id</code><span>Fresh ID for each file run</span>
          <code>traceparent</code><span>Connects requests to the run trace</span>
        </div>
        {!!choices.length && <>
          <h3>Add from this file or Spin</h3>
          <div className="flex flex-wrap gap-2">
            {choices.map(key => {
              const variable = declared.find(v => v.key === key)
              return <button key={key} type="button" className="test-suggestion" title={variable?.secret ? 'Enter the value yourself' : variable?.source ?? 'Referenced in this file'}
                onClick={() => setItems([...items, { key, value: variable?.secret ? '' : variable?.value ?? '' }])}>
                {variable?.secret ? <Lock size={12} /> : <Plus size={12} />}<code>{key}</code>
              </button>
            })}
          </div>
        </>}
        <div className="flex items-center justify-between my-3"><strong>Custom variables</strong>
          <button className="btn-ghost text-xs" type="button" onClick={() => setItems([...items, {key:'', value:''}])}><Plus size={13} />Add variable</button>
        </div>
        {items.map((item, index) => {
          const masked = sensitive(item, declared)
          const reveal = show === index
          const required = sensitive({ ...item, private: false }, declared)
          return <div key={index} className="test-var-row">
            <input className="input-mono" aria-label={'Variable name ' + (index + 1)} placeholder="Name" value={item.key}
              autoComplete="off" onChange={e => { setShow(undefined); edit(index, {key: e.target.value}) }} />
            <input className="input-mono" aria-label={'Variable value ' + (index + 1)} placeholder="Value" value={item.value}
              autoComplete="off" type={masked && !reveal ? 'password' : 'text'} onChange={e => edit(index, {value: e.target.value})} />
            <button type="button" className="btn-ghost btn-icon" title={required ? 'Private variable' : 'Keep private'}
              aria-pressed={!!masked} disabled={required} aria-label="Keep private" onClick={() => { setShow(undefined); edit(index, { private: !masked }) }}>
              <Lock size={14} /></button>
            {masked ? <button className="btn-ghost btn-icon" type="button" aria-label={reveal ? 'Hide value' : 'Reveal value'}
              onClick={() => setShow(reveal ? undefined : index)}>{reveal ? <EyeOff size={14} /> : <Eye size={14} />}</button> : <span />}
            <button className="btn-ghost btn-icon" type="button" aria-label={'Remove variable ' + (index + 1)}
              onClick={() => { setShow(undefined); setItems(items.filter((_, i) => index !== i)) }}><Trash2 size={14} /></button>
          </div>
        })}
        {error && <p role="alert" className="text-red-700">{error}</p>}
        <p className="mt-4 text-xs">Private values stay in memory until reload. Other values last for this browser tab. Hurl receives them as command-line arguments.</p>
      </div>
      <footer>
        <button className="btn-ghost" type="button" onClick={onClose}>Cancel</button>
        <button className="btn-primary" type="submit" disabled={!!error}>Apply variables</button>
      </footer>
    </form>
  </dialog>
}
