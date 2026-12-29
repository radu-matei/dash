import { useEffect, useRef } from 'react'
import { ChevronRight, KeyRound, Trash2 } from 'lucide-react'
import { displayKey } from './keyList'
import { formatSize, type KVKeyEntry } from './kvUtils'

interface Props {
  keys: string[]
  active: string | null
  onOpen: (key: string) => void
  visited: Map<string, Pick<KVKeyEntry, 'type' | 'size'>>
  selection: Set<string> | null
  onSelect: (keys: Set<string>) => void
  onDelete: (keys: string[]) => void
  disabled: boolean
}

export default function KVTable({ keys, active, onOpen, visited, selection, onSelect, onDelete, disabled }: Props) {
  const list = useRef<HTMLDivElement>(null)
  const check = useRef<HTMLInputElement>(null)
  const all = !!selection?.size && selection.size === keys.length
  useEffect(() => {
    list.current?.querySelector('[aria-current=true]')?.scrollIntoView({ block: 'nearest' })
  }, [active, selection, keys])
  useEffect(() => {
    if (check.current) check.current.indeterminate = !!selection?.size && !all
  }, [selection, all])

  function toggle(key: string) {
    const next = new Set(selection)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    onSelect(next)
  }
  return <>
    {selection && <div className="kv-bulk">
      <label className="flex items-center gap-2">
        <input ref={check} type="checkbox" aria-label="Select all visible keys" checked={all}
          disabled={disabled || !keys.length} onChange={() => onSelect(new Set(all ? [] : keys))} />
        {selection.size ? selection.size + ' selected' : 'Select all'}
      </label>
      <button disabled={disabled || !selection.size} className="btn-danger btn-sm ml-auto" onClick={() => onDelete([...selection])}>
        <Trash2 size={13} />Delete
      </button>
    </div>}
    <div ref={list} className="kv-list" aria-label="Keys">
      {keys.map(key => {
        const meta = visited.get(key)
        const label = displayKey(key)
        const content = <>
          <code className="truncate flex-1 whitespace-pre" title={label}>{label}</code>
          {meta?.size != null && <small>{meta.type === 'json' ? 'JSON' : meta.type === 'binary' ? 'Bytes' : 'Text'} · {formatSize(meta.size)}</small>}
        </>
        return selection ? <label key={key} className="kv-item">
          <input type="checkbox" checked={selection.has(key)} disabled={disabled} onChange={() => toggle(key)} />
          {content}
        </label> :
          <button key={key} className="kv-item" aria-current={key === active} disabled={disabled} onClick={() => onOpen(key)}>
            <KeyRound size={14} />{content}<ChevronRight size={14} />
          </button>
      })}
    </div>
  </>
}
