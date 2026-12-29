import { PageTitle } from './Workspace'
import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Box, Database, KeyRound, RefreshCw } from 'lucide-react'
import { useAppStore } from '../store/appContext'
import Dropdown from './Dropdown'
import './storage-shell.css'

interface Props {
  kind: 'Store' | 'Database'
  labels: string[]
  active?: string
  onSelect: (name: string) => void
  onRefresh: () => void
  loading: boolean
  disabled?: boolean
  actions?: ReactNode
  error?: string
  children: ReactNode
}

export default function StorageShell({ kind, labels, active, onSelect, onRefresh, loading, disabled, actions, error, children }: Props) {
  const { app } = useAppStore()
  const kv = kind === 'Store'
  const Icon = kv ? KeyRound : Database
  const owners = app?.components.filter(c => active && (kv ? c.keyValueStores : c.sqliteDatabases)?.includes(active)) ?? []
  return <section className="workspace">
    <header className="workspace-header">
      <PageTitle icon={Icon} tone={kv ? 'teal' : 'blue'}>{kv ? 'KV Explorer' : 'SQLite'}</PageTitle>
      {labels.length > 0 && <label className="storage-picker">
        <span>{kind}</span>
        <Dropdown aria-label={kind} value={active ?? ''} disabled={disabled} onChange={onSelect}
          options={active ? labels : [{ value: '', label: kv ? 'Choose a store' : 'Choose a database', disabled: true }, ...labels]} />
      </label>}
      {owners.length > 0 && <div className="storage-owners">
        Used by {owners.slice(0, 2).map(c => <Link key={c.id} title={c.id} to={'/app?component=' + encodeURIComponent(c.id)}>
          <Box size={13} /><span className="truncate">{c.id}</span></Link>)}
        {owners.length > 2 && <span title={owners.slice(2).map(c => c.id).join(', ')}>+{owners.length - 2}</span>}
      </div>}
      <div className="workspace-actions">
        <button className="btn-secondary btn-icon" title="Refresh" aria-label={kv ? 'Refresh keys' : 'Refresh databases'}
          disabled={loading || disabled} onClick={onRefresh}><RefreshCw size={15} className={loading ? 'animate-spin' : ''} /></button>
        {actions}
      </div>
    </header>
    {error && <p className="px-4 py-2 text-sm text-red-800 bg-red-50 rounded-lg break-words" role="alert">{error}</p>}
    <div className="workspace-card">{children}</div>
  </section>
}
