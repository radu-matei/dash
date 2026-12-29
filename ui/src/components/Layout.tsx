import { Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { NavLink, Outlet, useLocation } from 'react-router-dom'
import { ChevronsLeft, ChevronsRight, ExternalLink, Search } from 'lucide-react'
import { navigation } from './navigation'
import { useAppStore } from '../store/appContext'
import { useCommandPalette } from './CommandPalette'

// ─── Status helpers ───────────────────────────────────────────────────────────

const STATUS_COLORS: Record<string, string> = {
  starting:   'bg-amber-400 animate-pulse',
  building:   'bg-blue-400 animate-pulse',
  restarting: 'bg-amber-400 animate-pulse',
  running:    'bg-spin-seagreen',
  stopped:    'bg-gray-500',
  error:      'bg-red-400',
}

const STATUS_LABELS: Record<string, string> = {
  starting:   'Starting',
  building:   'Building…',
  restarting: 'Restarting…',
  running:    'Running',
  stopped:    'Stopped',
  error:      'Error',
}

// ─── Persist sidebar state ───────────────────────────────────────────────────

const COLLAPSED_KEY = 'spin-sidebar-collapsed'

function useCollapsed(): [boolean, () => void] {
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem(COLLAPSED_KEY) === '1' } catch { return false }
  })
  const toggle = useCallback(() => {
    setCollapsed(prev => {
      const next = !prev
      try { localStorage.setItem(COLLAPSED_KEY, next ? '1' : '0') } catch { /* */ }
      return next
    })
  }, [])
  return [collapsed, toggle]
}

// ─── Component ────────────────────────────────────────────────────────────────

const REPO = 'https://github.com/radu-matei/dash'

export default function Layout() {
  const { app, appUrl } = useAppStore()
  const { open: openPalette } = useCommandPalette()
  const status = app?.status ?? 'starting'
  const [preference, toggle] = useCollapsed()
  const [compact, setCompact] = useState(() => window.innerWidth < 900)
  useEffect(() => {
    const media = window.matchMedia('(max-width: 899px)')
    const update = () => setCompact(media.matches)
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  const collapsed = compact || preference
  const isMac = typeof navigator !== 'undefined' && /Mac|iPod|iPhone|iPad/.test(navigator.userAgent)
  const location = useLocation()
  const nav = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const list = nav.current
    if (!list) return
    const reveal = () => list.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' })
    reveal()
    const observer = new ResizeObserver(reveal)
    observer.observe(list)
    return () => observer.disconnect()
  }, [location.pathname])
  const navSections = navigation
  const pageTitle = navSections
    .flatMap(s => s.items)
    .find(i => location.pathname.startsWith(i.to))?.label

  useEffect(() => {
    const appName = app?.name ?? 'dashboard'
    document.title = pageTitle ? `${pageTitle} · Spin – ${appName}` : `Spin – ${appName}`
  }, [pageTitle, app?.name])

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.defaultPrevented || document.querySelector('dialog[open], [aria-modal="true"]')) return
      if (!compact && (e.metaKey || e.ctrlKey) && e.key === 'b' && !e.shiftKey) {
        e.preventDefault()
        toggle()
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [toggle, compact])

  const [sha, setSha] = useState<string | null>(null)
  useEffect(() => {
    fetch('/api/version')
      .then(r => r.json())
      .then((d: { sha?: string }) => setSha(d.sha ?? null))
      .catch(() => { })
  }, [])

  return (
    <div className="flex h-dvh overflow-hidden bg-[#f6f8fb]">
      {/* ── Sidebar ──────────────────────────────────────────── */}
      <aside
        className={`dash-sidebar flex flex-col shrink-0 bg-spin-oxfordblue transition-[width] duration-200 ease-in-out ${
          collapsed ? 'w-12 sm:w-14' : 'w-[216px]'
        }`}
      >
        <a href="https://spinframework.dev" target="_blank" rel="noopener noreferrer"
          title="Spin Framework" className="dash-brand flex items-center justify-center gap-2 h-[68px] shrink-0">
          <img src="/spin-favicon.png" className="w-8 h-8 invert" alt="Spin" />
          {!collapsed && <span className="text-[17px] font-semibold tracking-tight text-white">Spin Dashboard</span>}
        </a>
        <div className={collapsed ? 'mx-auto mb-2' : 'mx-3 mb-4 rounded-xl border border-white/10 bg-white/[0.045] p-3'}>
          <div className={collapsed ? 'flex justify-center' : 'flex items-center gap-2'}>
            <span className={`status-dot shrink-0 ${STATUS_COLORS[status]}`} title={STATUS_LABELS[status]} />
            {!collapsed && <span className="truncate text-sm font-medium text-white" title={app?.name}>{app?.name ?? STATUS_LABELS[status]}</span>}
          </div>
          {!collapsed && <div className="mt-1 pl-4 text-xs text-gray-300 truncate" title={app?.error || undefined}>
            {STATUS_LABELS[status]}{app?.runtime?.version && ' · Spin ' + app.runtime.version}{app?.error && ' · ' + app.error}
          </div>}
          {appUrl && <a href={appUrl} target="_blank" rel="noopener noreferrer"
            className="flex items-center justify-center gap-2 mt-2 text-spin-seagreen hover:text-white"
            title={`Open app at ${appUrl}`}>
            {!collapsed && <span className="text-xs font-mono flex-1 truncate">{appUrl.replace(/^https?:\/\//, '')}</span>}
            <ExternalLink size={14} className="shrink-0" />
          </a>}
        </div>

        {/* Search / command palette trigger */}
        <button
          onClick={openPalette} aria-label="Search dashboard" aria-keyshortcuts="Control+k Meta+k" aria-haspopup="dialog"
          className={`flex items-center rounded-lg text-slate-300 hover:text-white hover:bg-white/[0.08] transition-colors shrink-0 ${
            collapsed ? 'justify-center mx-1.5 mt-2 px-0 py-2 border border-white/15 bg-white/[0.05]' : 'gap-2.5 mx-3 px-3 py-2 border border-white/15 bg-white/[0.06]'
          }`}
          title={`Search (${isMac ? '⌘' : 'Ctrl+'}K)`}
        >
          <Search className="w-4 h-4 shrink-0" />
          {!collapsed && (
            <>
              <span className="text-[13px] font-medium flex-1 text-left">Search</span>
              <kbd className="text-[11px] font-mono text-slate-200 bg-white/[0.08] px-1.5 py-0.5 rounded">
                {isMac ? '⌘K' : 'Ctrl K'}
              </kbd>
            </>
          )}
        </button>

        {/* Navigation */}
        <nav ref={nav} aria-label="Dashboard" className={`dash-nav flex-1 overflow-y-auto py-5 space-y-6 ${collapsed ? 'px-1.5' : 'px-3'}`}>
          {navSections.map(section => (
            <div key={section.label}>
              {!collapsed && <p className="section-label">{section.label}</p>}
              <ul className="space-y-0.5">
                {section.items.map(({ to, label, Icon }) => (
                  <li key={to}>
                    <NavLink
                      to={to}
                      aria-label={label} title={collapsed ? label : undefined}
                      className={({ isActive }) =>
                        collapsed
                          ? `flex items-center justify-center w-full py-2 rounded-lg transition-all duration-150 ${
                              isActive
                                ? 'bg-spin-seagreen/[0.18] text-spin-seagreen'
                                : 'text-gray-300 hover:bg-white/[0.08] hover:text-white'
                            }`
                          : isActive ? 'nav-item-active' : 'nav-item-inactive'
                      }
                    >
                      <Icon className="w-[17px] h-[17px] shrink-0" />
                      {!collapsed && label}
                    </NavLink>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>

        {/* Footer: branding + version + collapse toggle */}
        <div className={`dash-footer border-t border-white/[0.08] shrink-0 ${collapsed ? '' : 'px-4 py-2'}`}>
          {!collapsed && (
            <div className="flex items-center gap-2 mb-2 px-1">
              <a
                href="https://spinframework.dev"
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-1.5 opacity-80 hover:opacity-100 transition-opacity"
                title="Spin Framework"
              >
                <img src="/spin-favicon.png" className="w-3.5 h-3.5 shrink-0 invert" alt="Spin" />
                <span className="text-[10px] font-medium text-gray-400">Spin</span>
              </a>
              <span className="text-slate-400 text-[10px]">·</span>
              <a
                href="https://www.cncf.io"
                target="_blank"
                rel="noopener noreferrer"
                className="opacity-70 hover:opacity-100 transition-opacity"
                title="A CNCF project"
              >
                <img src="/cncf-white.svg" className="h-4" alt="CNCF" />
              </a>
            </div>
          )}
          {!collapsed && sha && (
            <div className="flex items-center gap-1.5 min-w-0 mb-1.5 px-1">
              <span className="text-[10px] text-slate-400 shrink-0">dashboard</span>
              <span className="text-slate-400 text-[10px]">·</span>
              <a
                href={`${REPO}/commit/${sha.replace(/-dev$/, '')}`}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[10px] text-slate-400 hover:text-gray-300 font-mono truncate transition-colors"
                title={`Commit ${sha}`}
              >
                {sha}
              </a>
            </div>
          )}
          {!compact && <button
            onClick={toggle}
            className={`flex items-center w-full text-gray-400 hover:text-white hover:bg-white/[0.06] rounded-lg transition-colors ${
              collapsed ? 'justify-center py-3' : 'gap-2 px-2 py-1.5'
            }`}
            title={`${collapsed ? 'Expand' : 'Collapse'} sidebar (${isMac ? '⌘' : 'Ctrl+'}B)`}
          >
            {collapsed
              ? <ChevronsRight className="w-4 h-4" />
              : (
                <>
                  <ChevronsLeft className="w-4 h-4 shrink-0" />
                  <span className="text-[11px] flex-1 text-left">Collapse</span>
                  <kbd className="text-[11px] font-mono text-slate-200 bg-white/[0.08] px-1.5 py-0.5 rounded">
                    {isMac ? '⌘B' : 'Ctrl B'}
                  </kbd>
                </>
              )
            }
          </button>}
        </div>
      </aside>

      {/* ── Main content ─────────────────────────────────────── */}
      <main className="flex-1 flex flex-col overflow-hidden min-w-0">
        <Suspense fallback={<div role="status" className="p-6 text-sm text-slate-500">Loading…</div>}>
          <Outlet />
        </Suspense>
      </main>
    </div>
  )
}
