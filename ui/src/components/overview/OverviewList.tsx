import { SearchField } from '../Workspace'
import { useId, useRef, useState, type ReactNode } from 'react'
import { Search, X, type LucideIcon } from 'lucide-react'

interface Props<T> {
  title: string
  icon: LucideIcon
  items: T[]
  name: (item: T) => string
  children: (item: T) => ReactNode
}

// Keep the heading and filter outside the scrolling rows. Only names are
// searchable, so filtering variables never reads a value.
export default function OverviewList<T>({ title, icon: Icon, items, name, children }: Props<T>) {
  const id = useId()
  const toggle = useRef<HTMLButtonElement>(null)
  const [filter, setFilter] = useState<string | null>(null)
  const filtering = filter !== null
  const needle = filter?.trim().toLowerCase()
  const matches = needle ? items.filter(item => name(item).toLowerCase().includes(needle)) : items
  const label = 'Filter ' + title.toLowerCase()

  function close() {
    setFilter(null)
    toggle.current?.focus()
  }

  return <section className="card">
    <header>
      <h2><Icon size={16} />{title} <span>{items.length}</span></h2>
      {(items.length > 6 || filtering) && <button type="button" className="overview-filter-toggle" ref={toggle}
        title={filtering ? 'Close filter (Esc)' : label} aria-label={filtering ? 'Close ' + title.toLowerCase() + ' filter' : label}
        aria-controls={id} aria-expanded={filtering} onClick={() => filtering ? close() : setFilter('')}>
        {filtering ? <X size={16} /> : <Search size={16} />}
      </button>}
    </header>
    {filtering && <div className="overview-filter">
      <SearchField className="flex-1" autoFocus label={label} placeholder="Filter by name" value={filter}
        onChange={setFilter} onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); close() } }} />
      <span role="status">{matches.length} of {items.length}</span>
    </div>}
    <div id={id} className="overview-list" role="region" aria-label={title} tabIndex={matches.length > 6 ? 0 : undefined}>
      {matches.map(children)}
      {!matches.length && <p className="p-5 text-sm text-slate-500">
        {needle ? 'No matching names' : 'No ' + title.toLowerCase()}
      </p>}
    </div>
  </section>
}
