import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Database } from 'lucide-react'
import { getSQLiteDatabases, type SQLiteDBInfo } from '../api/client'
import StorageShell from './StorageShell'
import StorageBrowser from './sqlite/StorageBrowser'

export default function SQLiteExplorer() {
  const [params, setParams] = useSearchParams()
  const [databases, setDatabases] = useState<Record<string, SQLiteDBInfo>>({})
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [revision, refresh] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setLoading(true)
    setError('')
    getSQLiteDatabases(signal)
      .then(data => { if (!signal.aborted) setDatabases(data) })
      .catch(e => { if (!signal.aborted) setError(e.message) })
      .finally(() => { if (!signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [revision])

  const labels = Object.keys(databases).sort()
  const label = params.get('label') ?? labels[0]
  const found = labels.includes(label)
  return <StorageShell kind="Database" labels={labels} active={found ? label : undefined}
    onSelect={label => setParams({ label })} loading={loading} onRefresh={() => refresh(n => n + 1)} error={error}>
    {found ? <StorageBrowser key={JSON.stringify([label, databases[label].path])}
      label={label} db={databases[label]} revision={revision} /> :
      <div className="m-auto flex flex-col items-center p-6 text-center gap-3">
        <Database size={30} className="text-slate-400" />
        <h2 className="font-semibold">{loading ? 'Loading databases…' : label || error ? 'Database unavailable' : 'No SQLite databases'}</h2>
        {!loading && <p className="text-sm max-w-sm text-slate-600">Open a SQLite database from your app, then refresh to see its local file.</p>}
      </div>}
  </StorageShell>
}
