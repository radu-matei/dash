import {
  createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import {
  Activity, ArrowDown, ArrowUp, CornerDownLeft, Box, Braces, Database, ExternalLink, Globe,
  FileText, Hammer, Key, KeyRound, type LucideIcon, Plus, RefreshCw, ScrollText,
  Search, Sparkles, Trash2, X, Zap,
} from 'lucide-react'
import { navigation } from './navigation'
import EditSpinTomlModal from './EditSpinTomlModal'
import { outboundHost } from './overview/model'
import { useAppStore } from '../store/appContext'
import { useLogStore } from '../store/logContext'
import { restartSpin, buildAndRestart } from '../api/client'

import { searchCommands, scopes, type Scope } from './commandSearch'
import './command-palette.css'

type PaletteItem = {
  id: string
  category: Exclude<Scope, 'all'>
  label: string
  description?: string
  Icon: LucideIcon
  shortcut?: string
  keywords?: string
  alias?: string
  intent?: string
  onSelect: () => void
}

interface CommandPaletteContextValue {
  open: () => void
}

const CommandPaletteCtx = createContext<CommandPaletteContextValue>({ open: () => {} })
export const useCommandPalette = () => useContext(CommandPaletteCtx)

export function CommandPaletteProvider({ children }: { children: ReactNode }) {
  const [isOpen, setIsOpen] = useState(false)
  const open = useCallback(() => setIsOpen(true), [])
  const close = useCallback(() => setIsOpen(false), [])
  return (
    <CommandPaletteCtx.Provider value={{ open }}>
      {children}
      <CommandPaletteInner isOpen={isOpen} onClose={close} onOpen={open} />
    </CommandPaletteCtx.Provider>
  )
}

const modKey = /Mac|iPod|iPhone|iPad/.test(navigator.userAgent) ? '⌘' : 'Ctrl+'
const kinds = { page: 'Page', action: 'Action', component: 'Component', service: 'Service', variable: 'Variable' }

function highlight(text: string, query: string) {
  if (!query) return text
  const term = query.toLowerCase().split(/\s+/).find(t => text.toLowerCase().includes(t))
  if (!term) return text
  const start = text.toLowerCase().indexOf(term)
  const end = start + term.length
  return <>{text.slice(0, start)}<mark>{text.slice(start, end)}</mark>{text.slice(end)}</>
}

function CommandPaletteInner({ isOpen, onClose, onOpen }: {
  isOpen: boolean
  onClose: () => void
  onOpen: () => void
}) {
  const navigate = useNavigate()
  const { app, appUrl, refresh, notifyRestart, notifyBuilding } = useAppStore()
  const [manifest, setManifest] = useState(false)
  const { clear: clearLogs } = useLogStore()
  const busy = app?.status === 'restarting' || app?.status === 'building'
  const [query, setQuery] = useState('')
  const [scope, setScope] = useState<Scope>('all')
  const [limit, setLimit] = useState(60)
  const [selected, setSelected] = useState<string>()
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const opener = useRef<HTMLElement | null>(null)
  const q = query.trim()
  const traceId = /^[a-f0-9]{32}$/i.test(q) ? q.toLowerCase() : ''

  useLayoutEffect(() => {
    if (!isOpen) {
      opener.current?.focus({ preventScroll: true })
      opener.current = null
      return
    }
    const el = dialog.current!
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setLimit(60)
    setQuery('')
    setScope('all')
    setSelected(undefined)
    el.showModal()
    inputRef.current?.focus()
    return () => el.close()
  }, [isOpen])

  const restart = useCallback(() => restartSpin().then(notifyRestart).catch(() => navigate('/logs')), [notifyRestart, navigate])
  const build = useCallback(() => buildAndRestart().then(notifyBuilding).catch(() => navigate('/logs')), [notifyBuilding, navigate])
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.defaultPrevented || (!e.metaKey && !e.ctrlKey) || e.isComposing) return
      if (!isOpen && document.querySelector('dialog[open], [aria-modal="true"]')) return
      const key = e.key.toLowerCase()
      if (key === 'k') {
        e.preventDefault()
        isOpen ? onClose() : onOpen()
      } else if (!isOpen && !busy && e.shiftKey && (key === 'b' || key === 'r')) {
        e.preventDefault()
        if (!e.repeat) void (key === 'b' ? build() : restart())
      }
    }
    document.addEventListener('keydown', handler)
    return () => document.removeEventListener('keydown', handler)
  }, [isOpen, busy, onClose, onOpen, restart, build])

  const entries = useMemo((): PaletteItem[] => {
    if (!isOpen) return []
    const out: PaletteItem[] = []
    const go = (path: string) => () => navigate(path)
    if (traceId) out.push({
      id: 'trace-id', category: 'page', label: 'Open trace', description: traceId, alias: traceId,
      Icon: Activity, onSelect: go('/traces?trace=' + traceId),
    })
    for (const section of navigation) for (const page of section.items) {
      out.push({ ...page, category: 'page', id: 'page-' + page.to, onSelect: go(page.to) })
    }

    const shortcuts: PaletteItem[] = []
    const services = new Map<string, PaletteItem>()
    for (const c of app?.components ?? []) {
      const component = encodeURIComponent(c.id)
      const triggers = (app?.triggers ?? []).filter(t => t.component === c.id).map(t =>
        [t.type.toUpperCase(), t.route || t.channel || (t.private && 'Private')].filter(Boolean).join(' '))
      out.push({
        id: 'c-' + c.id, category: 'component', label: c.id, Icon: Box,
        description: triggers.join(' · ') || c.source, keywords: 'component ' + c.source,
        onSelect: go('/app?component=' + component),
      })
      for (const [intent, Icon, page] of [['logs', ScrollText, '/logs'], ['traces', Activity, '/traces']] as const) {
        shortcuts.push({
          id: intent + '-' + c.id, category: 'action', label: c.id + ' ' + intent, intent,
          description: 'Filter by component', Icon, onSelect: go(page + '?component=' + component),
        })
      }
      function service(type: string, name: string, description: string, Icon: LucideIcon, label = name) {
        const id = type + ':' + name
        const existing = services.get(id)
        if (existing) {
          existing.description += ', ' + c.id
          return
        }
        services.set(id, {
          id, category: 'service', label, Icon, description: description + ' · ' + c.id, keywords: type + ' ' + name,
          onSelect: go('/app?select=' + type + ':' + encodeURIComponent(name)),
        })
      }
      for (const store of c.keyValueStores ?? []) service('kv', store, 'Key-value store', KeyRound)
      for (const db of c.sqliteDatabases ?? []) service('sqlite', db, 'SQLite database', Database)
      for (const model of c.aiModels ?? []) service('ai', model, 'AI model · LLM', Sparkles)
      for (const host of c.allowedOutboundHosts ?? []) {
        const resolved = outboundHost(host, app?.overviewVariables)
        service('host', host, 'Outbound host' + (resolved.refs.length ? ' · ' + host : ''), Globe, resolved.value ?? host)
      }
    }

    out.push(...services.values())
    const variables = new Map(app?.overviewVariables?.map(v => [v.key, v]))
    for (const key of app?.variableKeys ?? []) {
      const v = variables.get(key)
      out.push({
        id: 'v-' + key, category: 'variable', label: key, Icon: v?.secret ? Key : Braces,
        description: v?.secret ? 'Secret' : v?.source || 'Application variable',
        onSelect: go('/app?select=variable:' + encodeURIComponent(key)),
      })
    }

    out.push({ id: 'errors', category: 'action', label: 'Show Error Traces', Icon: Zap, onSelect: go('/traces?errors=1') })
    if (appUrl) out.push({
      id: 'open', category: 'action', label: 'Open App', description: appUrl.replace(/^https?:\/\//, ''),
      Icon: ExternalLink, onSelect: () => window.open(appUrl, '_blank', 'noopener'),
    })
    if (app) out.push({
      id: 'manifest', category: 'action', label: (app.allowMutations ? 'Edit ' : 'View ') + (app.manifest || 'spin.toml'),
      description: 'Application manifest', Icon: FileText, onSelect: () => setManifest(true),
    })
    if (app?.allowMutations) out.push(
      { id: 'add-component', category: 'action', label: 'Add Component', description: 'Start from a template', Icon: Plus, onSelect: go('/app?dialog=add-component') },
      { id: 'add-variable', category: 'action', label: 'Add Variable', description: 'Declare an application variable', Icon: Key, onSelect: go('/app?dialog=add-variable') },
      { id: 'add-service', category: 'action', label: 'Add Service Binding', description: 'Bind KV, SQLite, AI or an outbound host', Icon: Database, onSelect: go('/app?dialog=add-service') },
    )
    if (!busy) out.push(
      { id: 'restart', category: 'action', label: 'Restart Spin', Icon: RefreshCw, shortcut: modKey + '⇧R', onSelect: restart },
      { id: 'build', category: 'action', label: 'Build & Restart', description: 'Run spin build, then restart', Icon: Hammer, shortcut: modKey + '⇧B', onSelect: build },
    )
    out.push({ id: 'clear', category: 'action', label: 'Clear Logs', Icon: Trash2, onSelect: clearLogs }, ...shortcuts)
    return out
  }, [isOpen, app, appUrl, traceId, navigate, busy, build, restart, clearLogs])

  const matches = useMemo(() => searchCommands(entries, q, scope), [entries, q, scope])
  const current = Math.max(0, selected ? matches.findIndex(item => item.id === selected) : 0)
  const active = matches[current]
  const reset = () => {
    setSelected(undefined)
    setLimit(60)
    if (listRef.current) listRef.current.scrollTop = 0
  }
  const chooseScope = (next: Scope) => {
    setScope(next)
    reset()
    inputRef.current?.focus()
  }
  const choose = (item: PaletteItem) => { onClose(); item.onSelect() }
  const findIn = (path: string) => { onClose(); navigate(path + '?' + new URLSearchParams({ search: q })) }
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing || !active) return
    if (e.key === 'Enter') {
      e.preventDefault()
      choose(active)
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const index = (current + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length
      setSelected(matches[index].id)
      requestAnimationFrame(() => listRef.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' }))
    }
  }

  if (manifest) return <EditSpinTomlModal canEdit={!!app?.allowMutations} onClose={() => setManifest(false)} onSaved={refresh} />
  if (!isOpen) return null
  const count = matches.length
  return createPortal(
    <dialog ref={dialog} className="command-palette" aria-label="Command palette"
      onCancel={e => { e.preventDefault(); onClose() }} onClick={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="command-box">
        <div className="command-input">
          <Search size={20} aria-hidden />
          <input ref={inputRef} role="combobox" aria-expanded="true" aria-controls="command-results" aria-autocomplete="list"
            aria-label="Search commands" aria-activedescendant={active ? 'command-' + current : undefined}
            autoComplete="off" spellCheck={false} value={query} onChange={e => { setQuery(e.target.value); reset() }}
            onKeyDown={onKeyDown} placeholder="Find a component, page or trace ID…" />
          {query && <button aria-label="Clear search" onClick={() => { setQuery(''); chooseScope(scope) }}><X size={15} /></button>}
          <button aria-label="Close search" onClick={onClose}><kbd>Esc</kbd></button>
        </div>
        <div className="command-scopes" role="group" aria-label="Search in">
          {(Object.keys(scopes) as Scope[]).map(s =>
            <button key={s} onClick={() => chooseScope(s)} aria-pressed={scope === s}>{scopes[s]}</button>)}
        </div>
        <div className="command-caption" role="status">
          {q ? count + (count === 1 ? ' match' : ' matches') : scope === 'all' ? 'Jump to' : scopes[scope] + ' · ' + count}
        </div>
        <div ref={listRef} role="listbox" id="command-results" aria-label="Commands" onScroll={e => {
          const el = e.currentTarget
          if (el.scrollTop + el.clientHeight > el.scrollHeight - 100 && limit < count) setLimit(limit + 60)
        }}>
          {matches.slice(0, Math.max(limit, current + 1)).map((item, index) =>
            <div key={item.id} id={'command-' + index} role="option" aria-selected={current === index} data-selected={current === index}
              aria-setsize={count} aria-posinset={index+1} data-kind={item.category}
              onPointerMove={e => { if (e.pointerType === 'mouse' && (e.movementX || e.movementY)) setSelected(item.id) }}
              onClick={() => choose(item)}>
              <span className="command-icon"><item.Icon size={17} aria-hidden /></span>
              <span className="command-label" title={[item.label, item.description].filter(Boolean).join(' · ')}>
                <strong>{highlight(item.label, q)}</strong>
                {item.description && <small>{highlight(item.description, q)}</small>}
              </span>
              <span className="command-kind">{item.shortcut ? <kbd>{item.shortcut}</kbd> : kinds[item.category]}</span>
              {index === current && <CornerDownLeft size={15} aria-hidden />}
            </div>)}
        </div>
        {!count && <div className="command-empty">
          <strong>No matches here</strong>
          {scope !== 'all' ? <button onClick={() => chooseScope('all')}>Search all</button> : 'Try a component name, route or trace ID.'}
        </div>}
        <footer>
          <span><kbd><ArrowUp size={12}/></kbd><kbd><ArrowDown size={12}/></kbd> Move <kbd>Enter</kbd> Open</span>
          {q ? <div>Search in
            <button onClick={() => findIn('/traces')}><Activity size={14} />Traces</button>
            <button onClick={() => findIn('/logs')}><ScrollText size={14} />Logs</button>
          </div> : <small>Tip · Try “logs” and a component name</small>}
        </footer>
      </div>
    </dialog>, document.body,
  )
}
