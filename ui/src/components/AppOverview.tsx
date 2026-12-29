import InspectorHeader from './overview/InspectorHeader'
import CopyButton from './CopyButton'
import { useEffect, useState } from 'react'
import Inspector from './overview/Inspector'
import { Link, useSearchParams } from 'react-router-dom'
import {
  AlertCircle,
  Box, Braces, KeyRound,
  CheckCircle2,
  ChevronRight,
  Clock,
  Code2,
  Database,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  FlaskConical,
  Workflow,
  FolderOpen,
  Globe,
  Hammer,
  Key,
  Loader2,
  Lock,
  Network,
  Activity,
  ClipboardList,
  ScrollText,
  Package,
  Plus,
  RefreshCw,
  RotateCcw,
  Settings,
  Sparkles,
  Terminal,
  Trash2,
  Zap,
} from 'lucide-react'
import { Icon, type IconifyIcon } from '@iconify/react'
import { ActionMenu } from './Dropdown'
import { useHistory, type History } from './overview/useHistory'
import ComponentCalls from './overview/ComponentCalls'
import { ComponentTargets, Dependencies, DependencyConsumers } from './overview/Composition'
import WasmShape from './wasm/WasmShape'
import RuntimeBoard, { useRuntime } from './overview/Runtime'
import { componentRole, outboundHost, selectionFromParams, selectionParams, triggerVariables, usesVariable, variableRefs, variableValue, type ComponentPanel, type Selection } from './overview/model'
import AgentContext from './overview/AgentContext'
import { agentSnapshot, type AgentSnapshot } from './overview/context'

import { type ComponentInfo, type TriggerInfo, type OverviewVariable, buildAndRestart, getVars, removeBinding, restartSpin } from '../api/client'
import { useAppStore } from '../store/appContext'
import AddComponentDialog from './AddComponentDialog'
import AddServiceBindingDialog from './AddServiceBindingDialog'
import AddVariableDialog from './AddVariableDialog'
import EditSpinTomlModal from './EditSpinTomlModal'

// ─── Helpers ──────────────────────────────────────────────────────────────────

function fmtBytes(n: number): string {
  if (n <= 0) return ''
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`
  return `${(n / (1024 * 1024)).toFixed(2)} MB`
}

declare const __LOCAL_ICONS__: Record<string, IconifyIcon>

interface LangTag { label: string; iconName: string }

function detectLang(comp: ComponentInfo): LangTag | null {
  const src = comp.source ?? ''
  const cmd = comp.build?.command ?? ''
  const watch = (comp.build?.watch ?? []).join(' ')

  if (/spin.static.fs|spin.fileserver|fileserver/i.test(src))
    return { label: 'Static Files', iconName: 'simple-icons:files' }

  if (/\bnpm\b|\byarn\b|\bpnpm\b|\bbun\b/.test(cmd)) {
    const isTS = /\.tsx?|typescript/i.test(watch)
    return isTS
      ? { label: 'TypeScript', iconName: 'simple-icons:typescript' }
      : { label: 'JavaScript', iconName: 'simple-icons:javascript' }
  }

  if (/\bcargo\b/.test(cmd))
    return { label: 'Rust', iconName: 'simple-icons:rust' }
  if (/\btinygo\b/.test(cmd) || /\bgo build\b|\bgo run\b/.test(cmd))
    return { label: 'Go', iconName: 'simple-icons:go' }
  if (/\bcomponentize-py\b|\bpython\b|\bpip\b/.test(cmd))
    return { label: 'Python', iconName: 'simple-icons:python' }
  if (/\bdotnet\b/.test(cmd))
    return { label: 'C# / .NET', iconName: 'simple-icons:dotnet' }
  if (/\bjava\b|\bmvn\b|\bgradle\b/.test(cmd))
    return { label: 'Java', iconName: 'simple-icons:openjdk' }

  return null
}

function LangIcon({ comp, size = 16 }: { comp: ComponentInfo; size?: number }) {
  const lang = detectLang(comp)
  if (!lang) return null
  return (
    <span title={lang.label} className="shrink-0 flex items-center">
      <Icon icon={__LOCAL_ICONS__[lang.iconName]} width={size} height={size} className="text-gray-500" />
    </span>
  )
}

// ─── Status chip ──────────────────────────────────────────────────────────────

function StatusChip({ status, error }: { status: string; error: string }) {
  const cfg: Record<string, { cls: string; Icon: typeof CheckCircle2; label: string; spin?: boolean }> = {
    running:    { cls: 'badge-green',  Icon: CheckCircle2, label: 'Running'      },
    starting:   { cls: 'badge-amber',  Icon: Clock,        label: 'Starting'     },
    building:   { cls: 'badge-blue',   Icon: Hammer,       label: 'Building…', spin: true },
    restarting: { cls: 'badge-amber',  Icon: Loader2,      label: 'Restarting…', spin: true },
    stopped:    { cls: 'badge-gray',   Icon: Clock,        label: 'Stopped'      },
    error:      { cls: 'badge-red',    Icon: AlertCircle,  label: 'Error'        },
  }
  const { cls, Icon, label, spin: spinning } = cfg[status] ?? cfg.stopped
  return (
    <span className={cls + ' badge text-xs'} title={error || undefined}>
      <Icon className={`w-3 h-3${spinning ? ' animate-spin' : ''}`} />
      {label}
    </span>
  )
}

// ─── Trigger type utils ───────────────────────────────────────────────────────

// Wrap an Iconify icon name into a component with the same (className) API as
// a Lucide component so both can be stored in the same map and rendered the
// same way: <SomeIcon className="w-4 h-4 text-red-500" />
function iconifyIcon(name: string): React.FC<{ className?: string }> {
  const C = ({ className }: { className?: string }) => (
    <Icon icon={__LOCAL_ICONS__[name]} className={className} />
  )
  C.displayName = name
  return C
}

interface TriggerMeta {
  /** Icon component — accepts className, works like a Lucide icon. */
  icon: React.FC<{ className?: string }>
  /** Short human-readable label (shown in graph nodes and badges). */
  label: string
  /** Tailwind color family used for the topology node and badge. */
  color: 'green' | 'red' | 'orange' | 'purple' | 'teal' | 'blue' | 'gray'
}

const TRIGGER_META: Record<string, TriggerMeta> = {
  http:    { icon: Globe,                                        label: 'HTTP',    color: 'green'  },
  redis:   { icon: iconifyIcon('simple-icons:redis'),            label: 'Redis',   color: 'red'    },
  valkey:  { icon: Key,           label: 'Valkey',  color: 'red'    },
  mqtt:    { icon: iconifyIcon('simple-icons:mqtt'),             label: 'MQTT',    color: 'teal'   },
  amqp:    { icon: iconifyIcon('simple-icons:rabbitmq'),         label: 'AMQP',    color: 'orange' },
  command: { icon: Terminal,                                     label: 'Command', color: 'blue'   },
  cron:    { icon: Clock,                                        label: 'Cron',    color: 'purple' },
}

function getTriggerMeta(type: string): TriggerMeta {
  return TRIGGER_META[type] ?? { icon: Zap, label: type.toUpperCase(), color: 'gray' }
}

// ─── Detail pane ──────────────────────────────────────────────────────────────

function PaneSection({
  title, Icon, count, children,
}: {
  title: string; Icon: typeof Box; count?: number; children: React.ReactNode
}) {
  return (
    <section className="inspector-section">
      <h3><Icon className="w-4 h-4 shrink-0" />{title}
        {count !== undefined && <span>{count}</span>}
      </h3>
      <div className="inspector-rows">{children}</div>
    </section>
  )
}

/** Build a clickable URL from a Spin listen address and a route pattern.
 *  Strips Spin's catch-all wildcard suffix (/...) before joining. */
function routeUrl(listenAddr: string | null | undefined, route: string | null | undefined): string | null {
  if (!listenAddr || !route) return null
  // /api/... → /api/   /... → /   ... → /
  const path = route.replace(/\/\.\.\.$/, '/').replace(/^\.\.\.$/, '/')
  return listenAddr.replace(/\/$/, '') + path
}

function InfoRow({
  Icon: RowIcon, main, sub, tag, tagColor = 'gray', onClick, href,
}: {
  Icon: React.FC<{ className?: string }>
  main: React.ReactNode
  sub?: string
  tag?: string
  tagColor?: 'gray' | 'green' | 'purple' | 'blue' | 'red' | 'orange' | 'teal'
  onClick?: () => void
  /** When provided, an external-link icon is rendered that opens this URL. */
  href?: string | null
}) {
  const tagCls = ({
    gray:   'bg-gray-100 text-gray-500',
    green:  'bg-green-50 text-green-700',
    purple: 'bg-purple-50 text-teal-700',
    blue:   'bg-blue-50 text-blue-700',
    red:    'bg-red-50 text-red-700',
    orange: 'bg-orange-50 text-orange-700',
    teal:   'bg-teal-50 text-teal-700',
  } as Record<string, string>)[tagColor] ?? 'bg-gray-100 text-gray-500'

  const inner = (
    <>
      <RowIcon className="w-4 h-4 text-slate-500 shrink-0" />
      <div className="flex-1 min-w-0">
        <div className="text-[13px] font-medium text-spin-oxfordblue font-mono [overflow-wrap:anywhere]">{main}</div>
        {sub && <div className="text-xs text-slate-600 [overflow-wrap:anywhere] mt-0.5">{sub}</div>}
      </div>
      {tag && (
        <span className={`text-[11px] font-medium px-2 py-0.5 rounded-md shrink-0 ${tagCls}`}>{tag}</span>
      )}
      {onClick && (
        <ChevronRight className="w-3.5 h-3.5 text-slate-500 shrink-0 -mr-0.5" />
      )}
    </>
  )

  if (onClick) {
    return (
      <div className="flex items-center gap-2">
        <button className="min-w-0 flex-1 flex items-center gap-3 px-3 py-2.5 text-left hover:border-gray-300 hover:bg-slate-50 transition-colors" onClick={onClick}>
          {inner}
        </button>
        {href && <a className="btn-secondary btn-icon" title={`Open ${href}`} href={href} target="_blank" rel="noopener noreferrer"><ExternalLink size={16} /></a>}
      </div>
    )
  }
  return (
    <div className="flex items-center gap-3 px-3 py-2.5">
      {inner}
    </div>
  )
}

function hostDescription(h: string): string {
  if (h === '*' || h === 'https://*' || h.includes('*:*')) return 'Wildcard allowing all hosts'
  if (h.includes('127.0.0.1') || h.includes('localhost')) return 'Local / loopback access'
  if (h.includes('*')) return 'Wildcard pattern'
  return 'Specific host'
}

// ─── Detail pane (component) ──────────────────────────────────────────────────

function DetailPane({
  component: c, onClose, onSelect, canMutate, listenAddr, history, trace, panel,
}: {
  component: ComponentInfo
  panel?: ComponentPanel
  history: History
  trace: string
  onClose: () => void
  onSelect: (s: Selection) => void
  canMutate: boolean
  listenAddr?: string | null
}) {
  const { refresh, app } = useAppStore()

  const [bindingError, setBindingError] = useState('')
  const [deletingBinding, setDeletingBinding] = useState<{ type: 'kv' | 'sqlite'; name: string } | null>(null)

  async function handleRemoveBinding(type: 'kv' | 'sqlite', name: string) {
    setBindingError('')
    setDeletingBinding({ type, name })
    try {
      await removeBinding(c.id, type, name)
      refresh()
    } catch (e) {
      setBindingError((e as Error).message)
    } finally {
      setDeletingBinding(null)
    }
  }
  const tabs: [ComponentPanel, string][] = [['overview', 'Overview'], ['wasm', 'Wasm']]
  if (c.dependencies?.length) tabs.push(['dependencies', 'Dependencies ' + c.dependencies.length])
  if (app?.targets?.length || c.targets) tabs.push(['targets', 'Targets'])
  const active = tabs.find(([key]) => key === panel)?.[0] ?? 'overview'
  const openTab = (next: ComponentPanel) => onSelect({ kind: 'component', componentId: c.id, panel: next })
  const scope = new URLSearchParams({ component: c.id })
  if (trace) {
    scope.set('trace', trace)
    if (history.current?.component === c.id) scope.set('span', history.current.spanId)
  }
  const lang     = detectLang(c)
  const size     = c.sourceSize ? fmtBytes(c.sourceSize) : null
  const isRemote = c.source?.startsWith('http')

  const buildItems = [
    ...(c.build?.workdir  ? [{ kind: 'workdir',  value: c.build.workdir  }] : []),
    ...(c.build?.command  ? [{ kind: 'command',  value: c.build.command  }] : []),
    ...(c.build?.watch?.length ? [{ kind: 'watch', value: c.build.watch.join(', ') }] : []),
  ]

  return (
    <div className="inspector-body">
      {/* ── Header ── */}
      <InspectorHeader title={c.id} icon={<Box size={20} />} tone="blue" close={onClose}>
        {lang && <LangIcon comp={c} size={15} />}
        <span>{componentRole(c, app?.components)}</span>
        <code className="truncate" title={c.source}>{c.source?.split('/').pop() || c.sourcePackage}</code>
      </InspectorHeader>

      <div className="inspector-tabs" role="group" aria-label="Component details">
        <div className="tab-group">{tabs.map(([key, title]) => <button key={key} aria-pressed={key === active} onClick={() => openTab(key)}
          className={key === active ? 'tab tab-active' : 'tab'}>{title}</button>)}</div>
      </div>
      <div key={active} className="flex-1 overflow-y-auto">
        <div className="p-5 max-sm:p-3 space-y-6">
        {active === 'wasm' ? <>
          {c.sourcePackage && <code className="block text-xs break-all">{[c.sourceRegistry, c.sourcePackage, c.sourceVersion].filter(Boolean).join(' · ')}</code>}
          <WasmShape component={c} />
        </> : active === 'dependencies' ? <Dependencies component={c} components={app?.components ?? []} onSelect={onSelect} />
          : active === 'targets' && app ? <ComponentTargets component={c} app={app} /> : <>
        <div className="flex flex-wrap gap-2">
          {app && app.components.length > 1 && <button className="btn-secondary"
            onClick={() => history.setFocus(history.focus === c.id ? '' : c.id)}>
            <Workflow size={14} />{history.focus === c.id ? 'Show all components' : 'Show call path'}
          </button>}
          <Link className="btn-secondary" to={'/traces?' + scope}><Activity size={14} />Traces</Link>
          <Link className="btn-secondary" to={'/logs?' + scope}><ScrollText size={14} />Logs</Link>
        </div>

        {app && <DependencyConsumers component={c} components={app.components} onSelect={onSelect} />}
        <ComponentCalls calls={history.graphCalls.filter(call => call.component === c.id)}
          since={history.filtered ? undefined : history.since}
          scope={history.filtered ? 'Calls on this path' : trace ? 'Calls in this trace' : 'Retained calls'} />

        {bindingError && <p role="alert" className="text-red-700 text-sm">{bindingError}</p>}
        {/* Triggers */}
        {c.triggers && c.triggers.length > 0 && (
          <PaneSection title="Triggers" Icon={Zap} count={c.triggers.length}>
            {c.triggers.map((t, i) => {
              const meta  = getTriggerMeta(t.type)
              if (t.private) {
                return (
                  <InfoRow key={i} Icon={Lock}
                    main="Private endpoint"
                    sub="Internal only · reachable via local service chaining"
                    tag="Private" tagColor="gray"
                    onClick={() => onSelect({ kind: 'trigger-group', triggerType: t.type })}
                  />
                )
              }
              const route = t.route ?? t.channel ?? t.address ?? '—'
              const url = t.type === 'http' ? routeUrl(listenAddr, t.route) : null
              return (
                <InfoRow key={i} Icon={meta.icon} main={route}
                  sub={`${meta.label} trigger`}
                  tag={meta.label.toUpperCase()}
                  tagColor={meta.color as 'green' | 'red' | 'orange' | 'teal' | 'purple' | 'blue' | 'gray'}
                  href={url}
                  onClick={() => onSelect({ kind: 'trigger-group', triggerType: t.type })}
                />
              )
            })}
          </PaneSection>
        )}

        {/* Build configuration */}
        {buildItems.length > 0 && (
          <PaneSection title="Build configuration" Icon={Hammer} count={buildItems.length}>
            {buildItems.map((item, i) => {
              const cfg = {
                workdir: { Icon: FolderOpen, sub: 'Working directory' },
                command: { Icon: Code2,      sub: 'Build command'},
                watch:   { Icon: RefreshCw,  sub: 'Watch patterns'},
              }[item.kind]!
              return <InfoRow key={i} Icon={cfg.Icon} main={item.value} sub={cfg.sub} />
            })}
          </PaneSection>
        )}

        {/* Network access */}
        {c.allowedOutboundHosts && c.allowedOutboundHosts.length > 0 && (
          <PaneSection title="Network access" Icon={Globe} count={c.allowedOutboundHosts.length}>
            {c.allowedOutboundHosts.map(pattern => {
              const host = outboundHost(pattern, app?.overviewVariables)
              return <InfoRow key={pattern} Icon={Globe} main={host.value ?? host.label}
                sub={host.refs.length ? pattern : hostDescription(pattern)}
                tag={host.value ? '✓ Allowed' : undefined} tagColor="green"
                onClick={() => onSelect({ kind: 'outbound-host', hostPattern: pattern })} />
            })}
          </PaneSection>
        )}

        {/* Files */}
        {c.files && c.files.length > 0 && (
          <PaneSection title="Mounted files" Icon={FolderOpen} count={c.files.length}>
            {c.files.map((f, i) => (
              <InfoRow key={i} Icon={FileText}
                main={f.source}
                sub={f.destination ? `→ ${f.destination}` : undefined}
                tag="Files"
              />
            ))}
          </PaneSection>
        )}

        {/* KV Stores */}
        {c.keyValueStores && c.keyValueStores.length > 0 && (
          <PaneSection title="Key-value stores" Icon={KeyRound} count={c.keyValueStores.length}>
            {c.keyValueStores.map(s => {
              const isDeleting = deletingBinding?.type === 'kv' && deletingBinding.name === s
              return (
                <div key={s} className="flex items-center gap-1 group">
                  <div className="flex-1 min-w-0">
                    <InfoRow Icon={KeyRound} main={s} sub="Key-value store" tag="KV" tagColor="teal"
                      onClick={() => onSelect({ kind: 'resource', resKind: 'kv', resName: s })}
                    />
                  </div>
                  {canMutate && (
                    <button
                      className="shrink-0 p-2 mr-2 rounded-md text-slate-500 hover:text-red-700 hover:bg-red-50 transition-colors"
                      title={`Remove "${s}" binding`}
                      disabled={!!deletingBinding}
                      onClick={() => handleRemoveBinding('kv', s)}
                    >
                      {isDeleting
                        ? <Loader2 className="w-3.5 h-3.5 animate-spin text-red-400" />
                        : <Trash2 className="w-3.5 h-3.5" />}
                    </button>
                  )}
                </div>
              )
            })}
          </PaneSection>
        )}

        {/* SQLite */}
        {c.sqliteDatabases && c.sqliteDatabases.length > 0 && (
          <PaneSection title="SQLite databases" Icon={Database} count={c.sqliteDatabases.length}>
            {c.sqliteDatabases.map(s => {
              const isDeleting = deletingBinding?.type === 'sqlite' && deletingBinding.name === s
              return (
                <div key={s} className="flex items-center gap-1 group">
                  <div className="flex-1 min-w-0">
                    <InfoRow Icon={Database} main={s} sub="SQLite database" tag="SQLite" tagColor="blue"
                      onClick={() => onSelect({ kind: 'resource', resKind: 'sqlite', resName: s })}
                    />
                  </div>
                  {canMutate && (
                    <button
                      className="shrink-0 p-2 mr-2 rounded-md text-slate-500 hover:text-red-700 hover:bg-red-50 transition-colors"
                      title={`Remove "${s}" database`}
                      disabled={!!deletingBinding}
                      onClick={() => handleRemoveBinding('sqlite', s)}
                    >
                      {isDeleting
                        ? <Loader2 className="w-3.5 h-3.5 animate-spin text-red-400" />
                        : <Trash2 className="w-3.5 h-3.5" />}
                    </button>
                  )}
                </div>
              )
            })}
          </PaneSection>
        )}

        {/* Variables — wired to this component */}
        {c.variables && Object.keys(c.variables).length > 0 && (
          <PaneSection title="Variables" Icon={Key} count={Object.keys(c.variables).length}>
            {Object.entries(c.variables).map(([k, v]) => {
              const ref = variableRefs(v)[0]
              const entry = app?.overviewVariables?.find(item => item.key === ref)
              const direct = entry && /^\s*\{\{\s*[\w-]+\s*\}\}\s*$/.test(v)
              return <InfoRow key={k} Icon={Key}
                main={k} sub={direct ? variableValue(entry) + ' · ' + v : v || '(empty)'}
                onClick={ref ? () => onSelect({ kind: 'variable', varName: ref }) : undefined}
              />
            })}
          </PaneSection>
        )}

        <PaneSection title="Source" Icon={Code2}>
          <InfoRow Icon={Code2} main={c.source || c.sourcePackage || 'Wasm'} onClick={() => openTab('wasm')}
            sub={[c.sourceRegistry, c.sourceVersion, size, 'Inspect Wasm'].filter(Boolean).join(' · ')}
            tag={c.sourcePackage ? 'Registry' : isRemote ? 'URL' : 'Local'} />
          {c.sourceDigest && <code className="block break-all px-3 py-2 text-xs text-slate-600">{c.sourceDigest}</code>}
        </PaneSection>
        </>}
        </div>
      </div>
    </div>
  )
}

// ─── Variable pane ────────────────────────────────────────────────────────────

const SOURCE_BADGE: Record<string, string> = {
  'spin.toml':    'badge-blue',
  '.env':         'badge-amber',
  'SPIN_VARIABLE':'badge-amber',
  '--variable':   'badge-green',
}
const SOURCE_LABEL: Record<string, string> = {
  'spin.toml':    'Manifest default',
  '.env':         '.env file',
  'SPIN_VARIABLE':'Environment variable',
  '--variable':   'CLI flag',
}

function VariablePane({
  varName, vars, components, onClose, onSelect, onAddVar, canMutate,
}: {
  varName: string
  vars?: OverviewVariable[]
  components: ComponentInfo[]
  onClose: () => void
  onSelect: (s: Selection) => void
  onAddVar: () => void
  canMutate: boolean
}) {
  const [revealed, setRevealed] = useState(false)
  const [detail, setDetail] = useState<OverviewVariable>()
  const [error, setError] = useState('')
  const entry = vars ? vars.find(v => v.key === varName) : detail

  // Current servers omit secret values from the overview. Only ask for a
  // resolved secret after an explicit reveal, then discard it on hide.
  useEffect(() => {
    if (vars && !revealed) return
    const ctrl = new AbortController()
    setError('')
    getVars(ctrl.signal).then(items => {
      if (!ctrl.signal.aborted) setDetail(items?.find(v => v.key === varName))
    }).catch(e => { if (!ctrl.signal.aborted) setError(e.message) })
    return () => ctrl.abort()
  }, [revealed, varName, !!vars])

  const usedBy = components.filter(c => usesVariable(c, varName))
  const triggerTypes = [...new Set(components.flatMap(c => c.triggers ?? [])
    .filter(t => triggerVariables(t).includes(varName)).map(t => t.type))]

  return (
    <div className="inspector-body">
      {/* Header */}
      <InspectorHeader title={varName} icon={<Braces size={20} />} tone="violet" close={onClose}>
        {entry?.secret && <span className="inline-flex items-center gap-1"><Lock size={13} />Secret</span>}
        {entry ? <span className={SOURCE_BADGE[entry.source]}>{SOURCE_LABEL[entry.source]}</span>
          : <span>Value not yet resolved</span>}
      </InspectorHeader>

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-5 max-sm:p-3 space-y-6">

        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        {entry && (
          <PaneSection title="Value" Icon={Key}>
            <div className="flex items-center gap-2 px-3 py-2.5">
              {entry.secret ? (
                <>
                  <code className="font-mono text-xs text-gray-700 flex-1 select-all break-all">
                    {revealed
                      ? (detail ? detail.value || 'Empty string' : error ? 'Unavailable' : 'Loading…')
                      : '••••••••'}
                  </code>
                  <button
                    className="btn-ghost btn-icon"
                    onClick={() => { if (revealed && vars) setDetail(undefined); setRevealed(r => !r) }}
                    title={revealed ? 'Hide value' : 'Reveal value'}
                  >
                    {revealed ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </>
              ) : (
                <>
                  <code className="font-mono text-[13px] text-slate-700 flex-1 select-all whitespace-pre-wrap [overflow-wrap:anywhere]">{variableValue(entry)}</code>
                  {entry.value && <CopyButton text={entry.value} label="Copy value" />}
                </>
              )}
            </div>
          </PaneSection>
        )}

        {/* Used by */}
        {(usedBy.length > 0 || triggerTypes.length > 0) && (
          <PaneSection title="Used by" Icon={Package} count={usedBy.length + triggerTypes.length}>
            {triggerTypes.map(type => <InfoRow key={'trigger:' + type} Icon={getTriggerMeta(type).icon}
              main={getTriggerMeta(type).label + ' trigger'} onClick={() => onSelect({ kind: 'trigger-group', triggerType: type })} />)}
            {usedBy.map(c => {
              const binding = Object.values(c.variables ?? {}).find(v => variableRefs(v).includes(varName))
                ?? c.allowedOutboundHosts?.find(h => variableRefs(h).includes(varName))
              const isIndirect = binding && binding !== `{{ ${varName} }}`
              return (
                <button
                  key={c.id}
                  className="w-full flex items-start gap-2 px-3 py-2.5 text-left hover:border-gray-300 hover:bg-slate-50 transition-colors"
                  onClick={() => onSelect({ kind: 'component', componentId: c.id })}
                >
                  <Package className="w-3.5 h-3.5 text-slate-500 shrink-0 mt-0.5" />
                  <div className="min-w-0 flex-1">
                    <code className="text-xs font-mono text-spin-oxfordblue">{c.id}</code>
                    {binding && (
                      <code className={`block text-xs font-mono mt-0.5 truncate ${isIndirect ? 'text-amber-700' : 'text-slate-500'}`}>
                        {binding}
                      </code>
                    )}
                  </div>
                  <ChevronRight className="w-3.5 h-3.5 text-slate-500 shrink-0 mt-0.5" />
                </button>
              )
            })}
          </PaneSection>
        )}

        {usedBy.length === 0 && triggerTypes.length === 0 && (
          <div className="flex items-center gap-2 text-xs text-slate-500 italic">
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            Not wired to any component yet.
          </div>
        )}

        {/* Add variable shortcut */}
        {canMutate && (
          <button
            className="w-full btn-secondary justify-center"
            onClick={onAddVar}
          >
            <Plus className="w-3.5 h-3.5" /> Add another variable
          </button>
        )}
      </div>
    </div>
  )
}

// ─── Resource pane (KV store / SQLite) ────────────────────────────────────────

function ResourcePane({
  resKind, resName, components, onClose, onSelect,
}: {
  resKind: 'kv' | 'sqlite'
  resName: string
  components: ComponentInfo[]
  onClose: () => void
  onSelect: (s: Selection) => void
}) {
  const isKV = resKind === 'kv'

  const usedBy = components.filter(c =>
    isKV
      ? (c.keyValueStores ?? []).includes(resName)
      : (c.sqliteDatabases ?? []).includes(resName),
  )

  return (
    <div className="inspector-body">
      {/* Header */}
      <InspectorHeader title={resName} icon={isKV ? <KeyRound size={20} /> : <Database size={20} />}
        tone={isKV ? 'teal' : 'blue'} close={onClose}>
        {isKV ? 'Key-value store' : 'SQLite database'}
      </InspectorHeader>

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-5 max-sm:p-3 space-y-6">

        {/* Used by */}
        <PaneSection title="Used by" Icon={Package} count={usedBy.length}>
          {usedBy.length === 0 ? (
            <p className="text-xs text-slate-500 italic">No components bound yet.</p>
          ) : usedBy.map(c => (
            <button
              key={c.id}
              className="w-full flex items-center gap-2 px-3 py-2.5 text-left hover:border-gray-300 hover:bg-slate-50 transition-colors"
              onClick={() => onSelect({ kind: 'component', componentId: c.id })}
            >
              <Package className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              <code className="text-xs font-mono text-spin-oxfordblue flex-1">{c.id}</code>
              {(() => { const lang = detectLang(c); return lang ? <LangIcon comp={c} size={14} /> : null })()}
              <ChevronRight className="w-3.5 h-3.5 text-slate-500 shrink-0" />
            </button>
          ))}
        </PaneSection>

        {/* Info box */}
        <div className={`border rounded-xl p-3 space-y-1.5 text-xs ${isKV ? 'bg-teal-50 border-teal-100' : 'bg-blue-50 border-blue-100'}`}>
          {isKV ? (
            <>
              <Link to={'/kv?store=' + encodeURIComponent(resName)} className="btn-secondary text-xs">Browse keys <ChevronRight size={14} /></Link>
              <p className="font-semibold text-teal-800">About key-value stores</p>
              <p className="text-teal-700">
                The label <code className="font-mono bg-teal-100 px-1 rounded">default</code> refers to Spin's
                built-in store. Custom store labels can be mapped to external providers (e.g. Redis, Azure Blob)
                via Spin runtime config.
              </p>
              <a
                href="https://spinframework.dev/v4/kv-store-api-guide"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-teal-700 hover:text-teal-800 underline"
              >
                Key Value Store docs <ExternalLink className="w-3 h-3" />
              </a>
            </>
          ) : (
            <>
              <div className="flex flex-wrap gap-2">
                <Link to={'/sqlite?' + new URLSearchParams({ label: resName })} className="btn-secondary text-xs">Browse tables and rows <ChevronRight size={14} /></Link>
                <Link to={'/sqlite?' + new URLSearchParams({ label: resName, view: 'schema' })} className="btn-secondary text-xs">View schema <ChevronRight size={14} /></Link>
              </div>
              <p className="font-semibold text-blue-800">About SQLite databases</p>
              <p className="text-blue-700">
                The label <code className="font-mono bg-blue-100 px-1 rounded">default</code> refers to Spin's
                built-in SQLite database. Use the runtime configuration to map custom labels to files or LibSQL/Turso.
              </p>
              <a
                href="https://spinframework.dev/v4/sqlite-api-guide"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-blue-600 hover:text-blue-800 underline"
              >
                SQLite Storage docs <ExternalLink className="w-3 h-3" />
              </a>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

// ─── Service pane (AI model / outbound host) ──────────────────────────────────

function ServicePane({
  kind, name, components, variables, onClose, onSelect,
}: {
  kind: 'ai-model' | 'outbound-host'
  variables?: OverviewVariable[]
  name: string
  components: ComponentInfo[]
  onClose: () => void
  onSelect: (s: Selection) => void
}) {
  const isAI       = kind === 'ai-model'
  const host = isAI ? null : outboundHost(name, variables)
  const isTemplate = !!host?.refs.length
  const heading = isTemplate ? 'Outbound host' : host?.label ?? name

  const usedBy = components.filter(c =>
    isAI
      ? (c.aiModels           ?? []).includes(name)
      : (c.allowedOutboundHosts ?? []).includes(name)
  )

  // Colour theme
  const [iconBg, , infoBox, infoTitle, infoText, infoLink] = isAI
    ? ['bg-indigo-100', 'text-indigo-600', 'bg-indigo-50 border-indigo-100', 'text-indigo-800', 'text-indigo-700', 'text-indigo-700 hover:text-indigo-900']
    : isTemplate
    ? ['bg-amber-100', 'text-amber-600', 'bg-amber-50 border-amber-100', 'text-amber-800', 'text-amber-700', 'text-amber-700 hover:text-amber-900']
    : ['bg-teal-100', 'text-teal-600', 'bg-teal-50 border-teal-100', 'text-teal-800', 'text-teal-700', 'text-teal-700 hover:text-teal-900']

  return (
    <div className="inspector-body">
      {/* Header */}
      <InspectorHeader title={heading} icon={isAI ? <Sparkles size={20} /> : <Globe size={20} />}
        tone={isAI ? 'violet' : 'teal'} close={onClose}>
        {isAI ? 'AI model' : host?.value ? hostDescription(host.value) : 'Variable URL'}
      </InspectorHeader>

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-5 max-sm:p-3 space-y-6">

        {host && (isTemplate || host.label !== name) && (
          <div className="px-3.5 py-3 space-y-2 bg-white border border-slate-200 rounded-xl">
            {isTemplate && <div>
              <p className="text-xs text-slate-500">{host.value ? 'Resolved host' : 'Host'}</p>
              <code className="text-sm text-slate-900 break-all">{host.label}</code>
            </div>}
            <div>
              <p className="text-xs text-slate-500">Manifest pattern</p>
              <code className="text-xs text-slate-700 break-all">{name}</code>
            </div>
          </div>
        )}
        {host && isTemplate && (
          <PaneSection title="Application variables" Icon={Key}>
            {host.refs.map(key => {
              const entry = variables?.find(v => v.key === key)
              return <InfoRow key={key} Icon={entry?.secret ? Lock : Key} main={key}
                sub={!entry ? 'Undeclared' : host.value === entry.value ? undefined : variableValue(entry)}
                tag={entry && SOURCE_LABEL[entry.source]}
                onClick={entry ? () => onSelect({ kind: 'variable', varName: key }) : undefined} />
            })}
          </PaneSection>
        )}

        {/* Components using this service */}
        <PaneSection
          title={isAI ? 'Components using this model' : 'Components allowed to call this host'}
          Icon={Package}
          count={usedBy.length}
        >
          {usedBy.length === 0 ? (
            <p className="text-xs text-slate-500 italic">No components bound yet.</p>
          ) : usedBy.map(c => (
            <button
              key={c.id}
              className="w-full flex items-center gap-2 px-3 py-2.5 text-left hover:border-gray-300 hover:bg-slate-50 transition-colors"
              onClick={() => onSelect({ kind: 'component', componentId: c.id })}
            >
              <Package className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              <code className="text-xs font-mono text-spin-oxfordblue flex-1">{c.id}</code>
              {(() => { const lang = detectLang(c); return lang ? <LangIcon comp={c} size={14} /> : null })()}
              <ChevronRight className="w-3.5 h-3.5 text-slate-500 shrink-0" />
            </button>
          ))}
        </PaneSection>

        {/* Info box */}
        <div className={`border rounded-xl p-3 space-y-1.5 text-xs ${infoBox}`}>
          {isAI ? (
            <>
              <p className={`font-semibold ${infoTitle}`}>About AI / LLM models</p>
              <p className={infoText}>
                The <code className={`font-mono ${iconBg} px-1 rounded`}>ai_models</code> field
                grants a component access to Spin's built-in LLM inferencing API. The label must match
                a model available on the Spin runtime (e.g. <code className={`font-mono ${iconBg} px-1 rounded`}>llama2-chat</code>).
              </p>
              <a
                href="https://spinframework.dev/v4/serverless-ai-api-guide"
                target="_blank"
                rel="noreferrer"
                className={`inline-flex items-center gap-1 underline ${infoLink}`}
              >
                LLM API docs <ExternalLink className="w-3 h-3" />
              </a>
            </>
          ) : (
            <>
              <p className={`font-semibold ${infoTitle}`}>About allowed outbound hosts</p>
              <p className={infoText}>
                Spin enforces an outbound network allowlist. Only URLs matching a declared
                pattern are reachable from the component. Use <code className={`font-mono ${iconBg} px-1 rounded`}>*</code> to
                allow all hosts, or scope to a specific domain.
              </p>
              <a
                href="https://spinframework.dev/v4/http-outbound#granting-http-permissions-to-components"
                target="_blank"
                rel="noreferrer"
                className={`inline-flex items-center gap-1 underline ${infoLink}`}
              >
                Networking docs <ExternalLink className="w-3 h-3" />
              </a>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

// ─── Trigger pane ─────────────────────────────────────────────────────────────

function TriggerPane({
  triggerType, triggers, components, onClose, onSelect, listenAddr,
}: {
  triggerType: string
  triggers: TriggerInfo[]
  components: ComponentInfo[]
  onClose: () => void
  onSelect: (s: Selection) => void
  listenAddr?: string | null
}) {
  const meta = getTriggerMeta(triggerType)
  const { app } = useAppStore()
  const TIcon = meta.icon


  return (
    <div className="inspector-body">
      {/* Header */}
      <InspectorHeader title={meta.label} icon={<TIcon className="w-5 h-5" />} tone="violet" close={onClose}>
        {triggers.length === 1 ? '1 trigger' : `${triggers.length} triggers`}
      </InspectorHeader>

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-5 max-sm:p-3 space-y-3">
        {triggers.map((t, i) => {
          const comp = components.find(c => c.id === t.component)
          const routeLabel = t.private ? null : (t.route ?? t.channel ?? t.address ?? null)
          const routeHref = (!t.private && triggerType === 'http') ? routeUrl(listenAddr, t.route) : null

          return (
            <div key={i} className="bg-white border border-gray-200 rounded-xl overflow-hidden">
              {/* Route / channel */}
              <div className="flex items-center gap-2 px-3 py-2.5 border-b border-gray-100">
                {t.private ? (
                  <span className="flex items-center gap-1.5 text-xs text-violet-600 font-medium">
                    <Lock className="w-3.5 h-3.5 shrink-0" />
                    Private endpoint
                  </span>
                ) : routeLabel ? (
                  <code className="text-xs font-mono text-spin-oxfordblue font-semibold break-all flex-1">{routeLabel}</code>
                ) : (
                  <span className="text-xs text-slate-500 italic flex-1">No route</span>
                )}
                {app?.allowMutations && triggerType === 'http' && !t.private && t.route &&
                  <Link className="btn-secondary text-xs shrink-0" to={'/tests?' + new URLSearchParams({ new: '1', route: t.route })}>
                    <FlaskConical size={13} />New test
                  </Link>}
                {routeHref && (
                  <a
                    href={routeHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-slate-500 hover:text-spin-colablue transition-colors shrink-0"
                    title={`Open ${routeHref}`}
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                )}
              </div>

              {triggerVariables(t).map(varName => <InfoRow key={varName} Icon={Braces} main={varName}
                sub="Application variable" onClick={() => onSelect({ kind: 'variable', varName })} />)}
              {/* Component — clickable to open detail pane */}
              <button
                className="w-full flex items-center gap-2 px-3 py-2 text-left hover:bg-slate-50 transition-colors"
                onClick={() => onSelect({ kind: 'component', componentId: t.component })}
              >
                <Package className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                <code className="text-xs font-mono text-gray-700 flex-1">{t.component}</code>
                {comp && (() => {
                  const lang = detectLang(comp)
                  return lang ? <LangIcon comp={comp} size={14} /> : null
                })()}
                <ChevronRight className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              </button>
            </div>
          )
        })}
      </div>
    </div>
  )
}

export default function AppOverview() {
  const { app, appUrl, refresh, notifyRestart, notifyBuilding } = useAppStore()
  const [searchParams, setSearchParams] = useSearchParams()
  const [error, setError] = useState('')
  const [summary, setSummary] = useState<AgentSnapshot | null>(null)
  const trace = searchParams.get('trace') || ''
  const runtime = useRuntime(app, trace, searchParams.get('span') || '')
  const focus = searchParams.get('focus') ?? ''
  const history = useHistory(runtime, app?.components.some(c => c.id === focus) ? focus : '')
  const selected = app && selectionFromParams(searchParams, app)
  const setSelected = (s: Selection | null) => {
    const next = new URLSearchParams(selectionParams(s))
    if (history.focus) next.set('focus', history.focus)
    if (searchParams.has('view')) next.set('view', searchParams.get('view')!)
    if (trace) next.set('trace', trace)
    if (trace && runtime.spanId) next.set('span', runtime.spanId)
    setSearchParams(next, { replace: !s || (s.kind === 'component' && s.componentId === searchParams.get('component')) })
  }

  const [showAddComp, setShowAddComp]       = useState(false)
  const [showAddBinding, setShowAddBinding] = useState(false)
  const [showAddVar, setShowAddVar]         = useState(false)

  useEffect(() => {
    const dialog = searchParams.get('dialog')
    if (!dialog || !app?.allowMutations) return
    if (dialog === 'add-component') setShowAddComp(true)
    else if (dialog === 'add-variable') setShowAddVar(true)
    else if (dialog === 'add-service') setShowAddBinding(true)
    setSearchParams({}, { replace: true })
  }, [searchParams, setSearchParams, app?.allowMutations])
  const [showEditToml, setShowEditToml]     = useState(false)
  const [restarting, setRestarting]           = useState(false)

  async function restart(build: boolean) {
    setRestarting(true)
    setError('')
    try {
      if (build) { await buildAndRestart(); notifyBuilding() }
      else { await restartSpin(); notifyRestart() }
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setRestarting(false)
    }
  }

  if (!app) return (
    <div className="flex-1 p-6 space-y-4">
      {[1, 2, 3].map(i => (
        <div key={i} className="card p-5">
          <div className="skeleton h-5 w-48 mb-2" />
          <div className="skeleton h-4 w-64" />
        </div>
      ))}
    </div>
  )

  const components  = app?.components    ?? []
  const triggers    = app?.triggers      ?? []
  const canMutate   = app?.allowMutations ?? false
  const manifestName = app?.manifest || 'spin.toml'

  // Resolve selected component object for the detail pane.
  const selectedComponent = selected?.kind === 'component'
    ? components.find(c => c.id === selected.componentId) ?? null
    : null

  const selectedVarName     = selected?.kind === 'variable'      ? selected.varName     : null
  const selectedTriggerType = selected?.kind === 'trigger-group' ? selected.triggerType : null
  const selectedResource    = selected?.kind === 'resource'      ? selected             : null
  const selectedAiModel     = selected?.kind === 'ai-model'      ? selected.modelName   : null
  const selectedHostPattern  = selected?.kind === 'outbound-host' ? selected.hostPattern : null

  const busy = restarting || app.status === 'building' || app.status === 'restarting'
  const issue = error || (!busy && (app.error || (app.status === 'stopped' ? 'Spin stopped. Check the logs before restarting.' : '')))
  const routes = triggers.filter(t => t.type === 'http' && !t.private).length
  return (
    <div className="overview-scroll flex-1 overflow-y-auto">
      <div className="overview">
        <header className="flex items-center justify-between flex-wrap gap-4">
          <div className="min-w-0">
            <div className="flex gap-3 items-center flex-wrap">
              <h1>{app.name}</h1>
              <StatusChip status={app.status} error={app.error} />
            </div>
            {app.description && <p className="text-sm text-slate-600 mt-1">{app.description}</p>}
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mt-1.5 text-sm text-slate-600">
              <span>{components.length} component{components.length !== 1 ? 's' : ''}</span>
              {routes > 0 && <><span>·</span><span>{routes} public route{routes !== 1 ? 's' : ''}</span></>}
              {!trace && runtime.failedTraces > 0 && <><span>·</span><Link className="text-red-700 font-medium hover:underline inline-flex gap-1 items-center"
                to="/traces?errors=1"><AlertCircle size={14} />{runtime.failedTraces} {runtime.failedTraces === 1 ? 'trace' : 'traces'} with errors</Link></>}
              {appUrl && <><span>·</span><a className="overview-link" href={appUrl} target="_blank" rel="noreferrer">Open app <ExternalLink size={13} /></a></>}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button className="btn-secondary" onClick={() => setShowEditToml(true)}
              aria-haspopup="dialog" title={canMutate ? 'Edit ' + manifestName : 'View ' + manifestName + ' (read-only)'}>
              {canMutate ? <FileText size={15} /> : <Lock size={14} />}<span className="truncate max-w-48">{manifestName}</span>
            </button>
            {canMutate && <ActionMenu className="btn-accent text-xs" title="Add a component, variable, or service binding"
              actions={[
                { icon: Package, label: 'Component', run: () => setShowAddComp(true) },
                { icon: Settings, label: 'Variable', run: () => setShowAddVar(true) },
                { icon: Plus, label: 'Service Binding', run: () => setShowAddBinding(true),
                  disabled: !components.length, title: !components.length ? 'Add a component first' : undefined },
              ]}>
              <Plus size={14} /> Add
            </ActionMenu>}
            <div className="flex">
              <button
                className="btn-secondary text-[13px] rounded-r-none border-r border-r-gray-300"
                disabled={busy} onClick={() => restart(false)} title="Restart the Spin process"
              >
                <RotateCcw className={`w-3.5 h-3.5 ${restarting ? 'animate-spin' : ''}`} />
                {restarting ? 'Restarting…' : 'Restart'}
              </button>
              <ActionMenu className="btn-secondary rounded-l-none px-2" disabled={busy}
                aria-label="More restart options" title="More restart options"
                actions={[{ icon: Hammer, label: 'Build & Restart', run: () => restart(true) }]} />
            </div>
            <button className="btn-primary" onClick={() => setSummary(agentSnapshot(app, history.mapCalls, history.live ? undefined : history.current, trace, runtime.spans, history.filtered || !!history.since,
                { origin: window.location.origin, focus: history.focus, path: history.path }))}
              title="Preview Spin app details and dashboard API commands for a coding agent">
              <ClipboardList size={15} />Agent context
            </button>
          </div>
        </header>
        {issue && <div role="alert" className="flex gap-2 p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700">
          <AlertCircle size={16} className="shrink-0" />
          <span className="whitespace-pre-wrap break-all">{issue}</span>
          <Link className="ml-auto shrink-0 underline" to="/logs">View logs</Link>
        </div>}
        {components.length === 0 ? (
          <div className="card flex flex-col items-center justify-center h-48 text-slate-500 gap-2">
            <Network size={28} />No components found.
          </div>
        ) : <RuntimeBoard app={app} runtime={runtime} history={history} onSelect={setSelected} />}
      </div>

      {summary && <Inspector title="Agent context" onClose={() => setSummary(null)}>
        <AgentContext data={summary} close={() => setSummary(null)} />
      </Inspector>}
      {selected && <Inspector wide={!!selectedComponent} title="Application details" onClose={() => setSelected(null)}>
        {/* Detail pane — component */}
        {selectedComponent && (
          <DetailPane
            key={selectedComponent.id}
            component={selectedComponent}
            panel={selected.kind === 'component' ? selected.panel : undefined}
            history={history}
            trace={trace}
            onClose={() => setSelected(null)}
            onSelect={setSelected}
            canMutate={canMutate}
            listenAddr={appUrl}
          />
        )}

        {/* Detail pane — variable */}
        {selectedVarName && (
          <VariablePane
            varName={selectedVarName}
            key={selectedVarName}
            vars={app.overviewVariables}
            components={components}
            onClose={() => setSelected(null)}
            onSelect={setSelected}
            onAddVar={() => { setSelected(null); setShowAddVar(true) }}
            canMutate={canMutate}
          />
        )}

        {/* Detail pane — trigger group */}
        {selectedTriggerType && (
          <TriggerPane
            triggerType={selectedTriggerType}
            triggers={triggers.filter(t => t.type === selectedTriggerType)}
            components={components}
            onClose={() => setSelected(null)}
            onSelect={setSelected}
            listenAddr={appUrl}
          />
        )}

        {/* Detail pane — resource (KV / SQLite) */}
        {selectedResource && (
          <ResourcePane
            resKind={selectedResource.resKind}
            resName={selectedResource.resName}
            components={components}
            onClose={() => setSelected(null)}
            onSelect={setSelected}
          />
        )}

        {/* Detail pane — AI model or outbound host */}
        {(selectedAiModel !== null || selectedHostPattern !== null) && (
          <ServicePane
            kind={selectedAiModel !== null ? 'ai-model' : 'outbound-host'}
            name={(selectedAiModel ?? selectedHostPattern)!}
            variables={app.overviewVariables}
            components={components}
            onClose={() => setSelected(null)}
            onSelect={setSelected}
          />
        )}
      </Inspector>}

      {/* Dialogs */}
      {showAddComp && (
        <AddComponentDialog
          onClose={() => setShowAddComp(false)}
          onSuccess={() => { refresh(); setShowAddComp(false) }}
        />
      )}
      {showAddBinding && (
        <AddServiceBindingDialog
          components={components}
          onClose={() => setShowAddBinding(false)}
          onSuccess={() => { refresh(); setShowAddBinding(false) }}
        />
      )}
      {showAddVar && (
        <AddVariableDialog
          onClose={() => setShowAddVar(false)}
          onSuccess={() => {
            refresh()
            setShowAddVar(false)
          }}
        />
      )}
      {showEditToml && (
        <EditSpinTomlModal
          canEdit={canMutate}
          onClose={() => setShowEditToml(false)}
          onSaved={() => { refresh(); }}
        />
      )}
    </div>
  )
}
