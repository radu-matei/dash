import { ArrowDownAZ, ArrowUpZA, X } from 'lucide-react'
import Dropdown from '../Dropdown'
import { SearchField } from '../Workspace'

interface Props {
  searchRef: React.RefObject<HTMLInputElement>
  filter: string
  onFilter: (value: string) => void
  prefix: string
  prefixes: [string, number][]
  setPrefix: (value: string) => void
  total: number
  count: number
  descending: boolean
  onSort: () => void
  selecting: boolean
  onSelect: () => void
  disabled: boolean
}

export default function KVToolbar({ filter, onFilter, prefix, prefixes, setPrefix, searchRef, count, total, descending, onSort, selecting, onSelect, disabled }: Props) {
  const Sort = descending ? ArrowUpZA : ArrowDownAZ
  const label = descending ? 'Sort keys A to Z' : 'Sort keys Z to A'
  return <header className="kv-tools">
    <div className="flex items-center gap-1">
      <h2 className="font-semibold text-sm">Keys</h2>
      <span className="text-xs text-slate-500 tabular-nums">{count !== total && count + ' of '}{total}</span>
      <button className="btn-ghost btn-icon ml-auto" title={label} aria-label={label} onClick={onSort}><Sort size={15} /></button>
      <button className="btn-ghost text-xs" aria-pressed={selecting} onClick={onSelect} disabled={disabled || !total}>
        {selecting ? 'Cancel' : 'Select'}
      </button>
    </div>
    <SearchField inputRef={searchRef} value={filter} onChange={onFilter} label="Find a key" hint="/" />
    {!prefix && prefixes.length > 0 && <Dropdown aria-label="Key prefix" className="kv-prefix-picker"
      value="" onChange={setPrefix} options={[
        { value: '', label: 'All prefixes' },
        ...prefixes.map(([p, count]) => ({ value: p, label: `${p} (${count})` })),
      ]} />}
    {prefix && <button className="kv-prefix" onClick={() => setPrefix('')} title="Clear prefix" aria-label="Clear prefix">
      <code className="truncate">{prefix}</code><X size={13} />
    </button>}
  </header>
}
