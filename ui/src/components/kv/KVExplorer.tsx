import { useBlocker, useSearchParams } from 'react-router-dom'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, ArrowRight, Check, ExternalLink, Folder, KeyRound, Plus, Trash2 } from 'lucide-react'
import { getKVStores, getKVKeys, getKVKeyRaw, setKVKey, deleteKVKey } from '../../api/client'
import { useAppStore } from '../../store/appContext'
import { enrichKeyEntry, sameBytes, type KVKeyEntry } from './kvUtils'
import { displayKey, keyPrefixes, visibleKeys } from './keyList'
import AddServiceBindingDialog from '../AddServiceBindingDialog'
import ResizablePanel from '../ResizablePanel'
import StorageShell from '../StorageShell'
import KVToolbar from './KVToolbar'
import KVTable from './KVTable'
import KVDetailPanel from './KVDetailPanel'
import './kv.css'

export default function KVExplorer() {
  const { app, refresh } = useAppStore()
  const [params, setParams] = useSearchParams()
  const [stores, setStores] = useState<string[]>()
  const [error, setError] = useState('')
  const [binding, setBinding] = useState(false)
  const [version, reload] = useState(0)
  useEffect(() => {
    let current = true
    setError('')
    getKVStores().then(names => { if (current) setStores(names ?? []) })
      .catch(e => { if (current) setError(e.message) })
    return () => { current = false }
  }, [app?.hasKV, version])

  const store = params.get('store') ?? stores?.[0]
  const onSelect = (store: string) => setParams({ store })
  if (store && stores?.includes(store)) return <Store key={store} store={store} stores={stores} onSelect={onSelect} />
  return <StorageShell kind="Store" labels={stores ?? []} loading={!stores && !error}
    error={error} onRefresh={() => reload(n => n + 1)} onSelect={onSelect}>
    <div className="flex flex-col items-center text-center gap-3 p-5 m-auto max-w-md text-sm text-slate-600">
      <KeyRound size={30} className="text-slate-400" />
      <h2 className="text-base font-semibold text-spin-oxfordblue">
        {error ? 'Stores unavailable' : !stores ? 'Loading stores…' : store ? 'Store unavailable' : 'No KV stores configured'}
      </h2>
      {!error && stores && (store ? <p>Check the store name in <code>spin.toml</code> or choose another store.</p> : <>
        <p>Give a component access to a key-value store in <code>spin.toml</code>.</p>
        <code className="text-xs bg-slate-50 border rounded-lg p-4">key_value_stores = ["default"]</code>
        {app?.allowMutations ? <button className="btn-primary" onClick={() => setBinding(true)}><Plus size={14} />Add KV store binding</button>
          : <p className="text-xs">Start the dashboard with <code>--allow-edits</code> to add bindings here.</p>}
        <a href="https://spinframework.dev/v4/kv-store-api-guide" target="_blank" rel="noopener noreferrer" className="btn-secondary">KV store guide <ExternalLink size={14} /></a>
      </>)}
    </div>
    {binding && <AddServiceBindingDialog components={app?.components ?? []} onClose={() => setBinding(false)}
      onSuccess={() => { setBinding(false); refresh(); reload(n => n + 1) }} />}
  </StorageShell>
}

const newEntry: KVKeyEntry = { key: '', value: '', rawBytes: null, type: 'string', size: 0 }
const discard = () => window.confirm('Discard unsaved changes to this key?')

function Store({ store, stores, onSelect }: { store: string; stores: string[]; onSelect: (name: string) => void }) {
  const [keys, setKeys] = useState<string[]>([])
  const [filter, setFilter] = useState('')
  const [prefix, setPrefix] = useState('')
  const [descending, setDescending] = useState(false)
  const [selection, setSelection] = useState<Set<string> | null>(null)
  const [deleting, setDeleting] = useState<string[]>()
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [active, setActive] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [entry, setEntry] = useState<KVKeyEntry>()
  const [valueError, setValueError] = useState('')
  const [visited, setVisited] = useState<Map<string, Pick<KVKeyEntry, 'type' | 'size'>>>(new Map())
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')
  const search = useRef<HTMLInputElement>(null)
  const addButton = useRef<HTMLButtonElement>(null)
  const restore = useRef<HTMLButtonElement | null>(null)
  const generation = useRef(0)
  const prefixes = useMemo(() => keyPrefixes(keys), [keys])
  const visible = useMemo(() => visibleKeys(keys, prefix, filter, descending), [keys, prefix, filter, descending])
  const open = active !== null || creating
  useLayoutEffect(() => {
    if (open || !restore.current) return
    // On compact screens the key list is hidden until the detail closes.
    if (!selection) {
      restore.current.focus({ preventScroll: true })
      restore.current.scrollIntoView({ block: 'nearest' })
    }
    restore.current = null
  }, [open, selection])
  const blocked = useBlocker(dirty || saving)
  useEffect(() => {
    if (blocked.state !== 'blocked') return
    if (!saving && (!dirty || discard())) blocked.proceed()
    else blocked.reset()
  }, [blocked, dirty, saving])
  useEffect(() => {
    if (!notice) return
    const id = setTimeout(() => setNotice(''), 2600)
    return () => clearTimeout(id)
  }, [notice])

  // Only retain metadata for previously visited keys. Never preload a store's values.
  const remember = useCallback((key: string, raw: ArrayBuffer) => {
    const data = enrichKeyEntry(key, raw)
    setEntry(data)
    setVisited(previous => new Map(previous).set(key, { type: data.type, size: data.size }))
  }, [])
  const read = useCallback(async (key: string) => {
    const request = ++generation.current
    setNotice('')
    setActive(key)
    setCreating(false)
    setEntry(undefined)
    setValueError('')
    try {
      const raw = await getKVKeyRaw(store, key)
      if (request === generation.current) remember(key, raw)
    } catch (e) {
      if (request === generation.current) setValueError((e as Error).message)
    }
  }, [store, remember])

  const load = useCallback(async (preferred: string | null = null) => {
    const request = ++generation.current
    setLoading(true)
    setError('')
    setVisited(new Map())
    setSelection(null)
    setCreating(false)
    setEntry(undefined)
    setActive(null)
    try {
      const names = (await getKVKeys(store)).keys ?? []
      if (request !== generation.current) return
      setKeys(names)
      setPrefix(p => names.some(name => name.startsWith(p)) ? p : '')
      setLoading(false)
      if (preferred !== null && names.includes(preferred)) void read(preferred)
    } catch (e) {
      if (request !== generation.current) return
      setLoading(false)
      setKeys([])
      setError((e as Error).message)
    }
  }, [read, store])
  useEffect(() => {
    void load()
    return () => { generation.current++ }
  }, [load])

  const canLeave = () => !saving && (!dirty || discard())
  function close() {
    if (!canLeave()) return false
    if (open) restore.current = creating ? addButton.current : document.querySelector('.kv-item[aria-current=true]')
    generation.current++
    setActive(null)
    setCreating(false)
    setEntry(undefined)
    return true
  }
  function choose(key: string) {
    if (key !== active && canLeave()) void read(key)
  }
  function add() {
    if (!canLeave()) return
    generation.current++
    setNotice('')
    setCreating(true)
    setActive(null)
    setSelection(null)
    setEntry(newEntry)
  }
  function changeFilter(text: string, group = prefix) {
    setPrefix(group)
    setFilter(text)
    if (selection) setSelection(new Set())
  }

  useEffect(() => {
    function keyboard(e: KeyboardEvent) {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || saving || deleting || loading ||
        document.querySelector('[role=dialog], dialog[open]')) return
      if (e.target === search.current && e.key === 'Enter' && !selection && visible.length) {
        e.preventDefault()
        choose(visible[0])
        return
      }
      if ((e.target as HTMLElement)?.closest?.('input,textarea,select,.dropdown-trigger,[role=listbox],.cm-editor,[contenteditable=true]')) return
      if (e.key === 'Escape') {
        if (selection) setSelection(null)
        else if (open) close()
      } else if (e.key === '/' && search.current?.offsetWidth) {
        e.preventDefault()
        search.current.focus()
      } else if (!creating && !selection && !dirty && visible.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp') &&
        (e.target === document.body || (e.target as HTMLElement)?.closest?.('.kv-list'))) {
        const buttons = document.querySelectorAll<HTMLButtonElement>('.kv-list button')
        const index = active === null ? Array.from(buttons).findIndex(b => b === e.target) : visible.indexOf(active)
        const next = Math.max(0, Math.min(visible.length - 1, index + (e.key === 'ArrowUp' ? -1 : 1)))
        e.preventDefault()
        choose(visible[next])
        buttons[next]?.focus({ preventScroll: true })
      }
    }
    window.addEventListener('keydown', keyboard)
    return () => window.removeEventListener('keydown', keyboard)
  })

  async function save(key: string, value: string | ArrayBuffer) {
    if (creating) {
      // The runtime API is an upsert. Check again in case the list changed while editing.
      const current = (await getKVKeys(store)).keys ?? []
      if (current.includes(key)) {
        setKeys(current)
        throw new Error('This key already exists. Open it from the list to edit its value.')
      }
    } else {
      // The app may be writing while the editor is open. The KV API has
      // no atomic conditional write, so check the snapshot just before PUT.
      const current = await getKVKeyRaw(store, key)
      if (!entry?.rawBytes || !sameBytes(entry.rawBytes, current)) {
        throw new Error('This value changed while you were editing. Copy your draft, then refresh to load the latest value.')
      }
    }
    await setKVKey(store, key, value)
    const raw = typeof value === 'string' ? new TextEncoder().encode(value).buffer : value
    remember(key, raw)
    if (creating) {
      setKeys(previous => [...new Set([...previous, key])])
      changeFilter('', '')
      setActive(key)
      setCreating(false)
    }
    setError('')
    setNotice('Key saved')
  }

  async function remove(names: string[]) {
    setDeleting(undefined)
    setSaving(true)
    setError('')
    const deleted = new Set<string>()
    try {
      for (const key of names) { await deleteKVKey(store, key); deleted.add(key) }
      setNotice(names.length === 1 ? 'Key deleted' : `${names.length} keys deleted`)
    } catch (e) {
      setError(`Deleted ${deleted.size} of ${names.length} keys. ${(e as Error).message}`)
    } finally {
      const remaining = names.filter(key => !deleted.has(key))
      setKeys(previous => previous.filter(key => !deleted.has(key)))
      setVisited(previous => new Map([...previous].filter(([key]) => !deleted.has(key))))
      setSelection(remaining.length ? new Set(remaining) : null)
      if (active !== null && deleted.has(active)) { setEntry(undefined); setActive(null); generation.current++ }
      setSaving(false)
    }
  }

  return <StorageShell kind="Store" active={store} labels={stores} loading={loading} error={error}
    disabled={saving} onSelect={onSelect} onRefresh={() => { if (canLeave()) void load(active) }}
    actions={<button ref={addButton} className="btn-primary" disabled={saving || loading || creating} onClick={add}><Plus size={15} />Add key</button>}>
    <div className="kv-split flex flex-1 min-h-0" data-open={open}>
      <ResizablePanel storageKey="kv-list" defaultWidth={336} minWidth={235} maxWidth={640} panel={<>
        <KVToolbar searchRef={search} filter={filter} onFilter={v => changeFilter(v)} prefix={prefix} prefixes={prefixes} setPrefix={p => changeFilter(filter, p)}
          count={visible.length} total={keys.length} descending={descending} onSort={() => setDescending(!descending)}
          selecting={!!selection} disabled={loading || saving} onSelect={() => {
            if (selection) setSelection(null)
            else if (close()) setSelection(new Set())
          }} />
        {loading ? <p role="status" className="kv-message">Loading keys…</p> :
          !visible.length ? <div className="kv-message">{keys.length ? <>No matching keys
            <button className="btn-ghost" onClick={() => changeFilter('', '')}>Clear filters</button></> :
            error ? 'Could not load keys' : 'This store is empty'}</div> :
          <KVTable keys={visible} active={active} visited={visited} onOpen={choose} selection={selection} disabled={saving}
            onSelect={setSelection} onDelete={setDeleting} />}
      </>}>
        {!open ? <StoreOverview groups={prefixes} keys={keys} store={store} loading={loading} selection={selection} onPrefix={p => changeFilter('', p)} /> :
          entry ? <KVDetailPanel key={JSON.stringify([store, creating, entry.key])} entry={entry} isNew={creating}
            onDirtyChange={setDirty} onSavingChange={setSaving} onClose={close} onSave={save} onDelete={key => setDeleting([key])} /> :
          <div className="kv-message" role="status">{valueError ? <>
            <AlertCircle size={20} /><span className="break-all">{valueError}</span>
            <button className="btn-secondary" onClick={() => void read(active!)}>Try again</button>
          </> : 'Loading value…'}<button className="btn-ghost" onClick={close}>Back to keys</button></div>}
      </ResizablePanel>
    </div>
    {notice && <span role="status" className="kv-notice"><Check size={14} />{notice}</span>}
    {deleting && <DeleteKeys store={store} names={deleting} onConfirm={() => void remove(deleting)} onClose={() => setDeleting(undefined)} />}
  </StorageShell>
}

function StoreOverview({ groups, keys, store, loading, selection, onPrefix }: {
  groups: [string, number][]; keys: string[]; store: string; loading: boolean; selection: Set<string> | null; onPrefix: (p: string) => void
}) {
  if (loading) return null
  return <section className="kv-summary">
    <div className="flex gap-3 items-center">
      <span className="kv-mark p-2.5 rounded-xl"><KeyRound size={20} /></span>
      <div className="min-w-0">
        <h2 className="font-semibold text-lg tracking-tight truncate" title={store}>{store}</h2>
        <p className="text-slate-600">{keys.length.toLocaleString()} {keys.length === 1 ? 'key' : 'keys'}</p>
      </div>
    </div>
    {selection ? <>
      <h3>{selection.size} selected</h3>
      <p>Check the keys you want to delete. Changing the filter clears the selection.</p>
      {[...selection].map(key => <code key={key} className="block break-all mt-2">{displayKey(key)}</code>)}
    </> : <>
      <p className="mt-5">{keys.length ? 'Select a key to inspect its value. Values load only when opened.' : 'Add a key to store text, JSON or a file.'}</p>
      {!!groups.length && <><h3>Common prefixes</h3>
        <div className="kv-groups">
          {groups.map(([prefix, count]) => <button key={prefix} onClick={() => onPrefix(prefix)}>
            <Folder size={15} /><code className="truncate">{prefix}</code><span>{count} keys</span><ArrowRight size={14} />
          </button>)}
        </div></>}
      {!!keys.length && <div className="kv-shortcuts"><span><kbd>/</kbd> Find a key</span><span><kbd>↑</kbd> <kbd>↓</kbd> Browse</span><span><kbd>Esc</kbd> Close</span></div>}
    </>}
  </section>
}

function DeleteKeys({ store, names, onClose, onConfirm }: { store: string; names: string[]; onClose: () => void; onConfirm: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => { dialog.current?.showModal() }, [])
  return <dialog ref={dialog} onCancel={onClose} aria-labelledby="delete-title" className="kv-confirm">
    <h2 id="delete-title" className="font-semibold text-lg">Delete {names.length === 1 ? 'this key' : names.length + ' keys'}?</h2>
    <p className="text-sm text-slate-600 mt-1">This permanently removes the following from <code>{store}</code>.</p>
    <ul className="my-4 p-3 bg-slate-50 rounded-lg text-xs max-h-48 overflow-auto">
      {names.map(key => <li key={key} className="py-1 break-all"><code>{displayKey(key)}</code></li>)}
    </ul>
    <div className="flex gap-2 justify-end">
      <button className="btn-secondary" autoFocus onClick={onClose}>Cancel</button>
      <button className="btn-danger" onClick={onConfirm}><Trash2 size={14} />Delete {names.length === 1 ? 'key' : names.length + ' keys'}</button>
    </div>
  </dialog>
}
