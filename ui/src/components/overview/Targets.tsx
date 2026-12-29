import { AlertTriangle, ArrowRight, ChevronRight, FileCode, Globe, Target } from 'lucide-react'
import type { AppInfo, ComponentInfo, TargetEnvironment } from '../../api/client'
import type { Selection } from './model'
import { targetDetails, targetName, targetSource } from './targetView'

function Targets({ targets, app, components }: {
  targets: TargetEnvironment[]
  app: AppInfo
  components: ComponentInfo[]
}) {
  if (!targets.length) return <span className="text-xs text-slate-500">None</span>
  return <div className="grid gap-2 min-w-0 text-xs">
    {targets.map((target, i) => {
      const { kind, value, definition, source, revision } = target
      const Icon = kind === 'url' ? Globe : kind === 'path' ? FileCode : Target
      const label = targetName(target)
      const ref = <>
        <Icon className="shrink-0 text-teal-700" size={15} />
        <span className="min-w-0 [overflow-wrap:anywhere]">
          <strong>{label}</strong>
          {value !== label && <code className="block text-slate-500">{value}</code>}
        </span>
        <span className="ml-auto text-slate-600 text-right">{targetSource[source]}</span>
      </>
      if (!definition) return <div key={i} className="flex items-center gap-2 p-2">{ref}</div>
      const { limits, differences } = targetDetails(target, app, components)
      const rules = definition.defaultWorlds
        ? [...definition.triggers, { type: 'Other triggers', worlds: definition.defaultWorlds, capabilities: definition.defaultCapabilities }]
        : definition.triggers
      const types = definition.triggers.map(t => t.type)
      if (definition.defaultWorlds) types.push('default for other triggers')
      return <details key={i} className="group rounded-lg border border-slate-200 bg-white [overflow-wrap:anywhere]">
        <summary className="cursor-pointer p-2 list-none hover:text-teal-800">
          <span className="flex items-center gap-2">
            {ref}
            <ChevronRight className="shrink-0 group-open:rotate-90" size={14} />
          </span>
          <span className="block mt-1 text-slate-600">{types.length ? types.join(' · ') : 'No supported triggers'}</span>
          {!!limits.length && <span className="block mt-1 text-slate-600">{limits.join(' · ')}</span>}
          {!!differences.length && <span className="flex items-start gap-1.5 mt-2 rounded-md p-2 text-amber-900 bg-amber-50">
            <AlertTriangle size={14} className="shrink-0" />
            <span>{differences[0]}{differences.length > 1 && ' (+' + (differences.length - 1) + ' more)'}</span>
          </span>}
        </summary>
        <div className="p-3 border-t border-slate-100 space-y-3">
          {source === 'snapshot' && <p className="text-slate-600">
            Bundled from <code>spinframework/spin-environments</code> at <code title={revision}>{revision?.slice(0, 8)}</code>.
            Run <code>spin targets update</code> and reopen Dash to use Spin’s catalogue.
          </p>}
          {differences.slice(1).map(text => <p key={text} className="text-amber-800">{text}</p>)}
          <div className="text-slate-500">Triggers and WIT worlds</div>
          {rules.map((t, j) => <div key={j} className="space-y-1">
            <code className="font-semibold text-teal-800">{t.type}</code>
            {!!t.capabilities?.length && <span className="ml-2 text-slate-600">{t.capabilities.map(x => x.replace(/_/g, ' ')).join(' · ')}</span>}
            <div className="grid gap-1">{t.worlds.length ? t.worlds.map((w, j) => <code key={j}>{w}</code>) : 'No worlds listed'}</div>
          </div>)}
          {!definition.defaultWorlds && <p className="text-slate-600">This target excludes unlisted trigger types.</p>}
        </div>
      </details>
    })}
  </div>
}

export function ApplicationTargets({ app, onSelect }: { app: AppInfo; onSelect: (s: Selection) => void }) {
  const overrides = app.components.filter(c => c.targets !== undefined)
  if (!app.targets?.length && !overrides.length) return null
  return <section className="card">
    <header className="flex flex-wrap items-center justify-between gap-2 px-5 py-4 border-b border-slate-200">
      <h2><Target size={17} />Target environments</h2>
      <span className="text-xs text-slate-500">Manifest settings · Run <code>spin build</code> to check Wasm compatibility.</span>
    </header>
    <div className="overview-row target-row">
      <span className="min-w-[30%] font-medium">Application defaults</span>
      <Targets app={app} components={app.components.filter(c => c.targets === undefined)} targets={app.targets ?? []} />
    </div>
    {overrides.map(c => <div key={c.id} className="overview-row target-row">
      <button className="text-left" onClick={() => onSelect({ kind: 'component', componentId: c.id, panel: 'targets' })}>
        <strong className="text-teal-700 hover:underline [overflow-wrap:anywhere]">{c.id} <ArrowRight size={14} className="inline" /></strong>
        <small>Component override</small>
      </button>
      <Targets app={app} components={[c]} targets={c.targets!} />
    </div>)}
  </section>
}

export function ComponentTargets({ app, component }: { app: AppInfo; component: ComponentInfo }) {
  const override = component.targets !== undefined
  return <div className="space-y-5 text-sm">
    <section>
      <h3 className="font-semibold mb-2">{override ? 'Component override' : 'Inherited from application'}</h3>
      <Targets app={app} components={[component]} targets={component.targets ?? app.targets ?? []} />
      {override && <p className="mt-2 text-xs text-slate-600">{component.targets!.length
        ? 'These targets replace the application defaults for this component.'
        : 'An empty targets list disables the application defaults for this component.'}</p>}
    </section>
    {override && !!app.targets?.length && <section>
      <h3 className="font-medium mb-2">Application defaults</h3>
      <Targets app={app} components={[]} targets={app.targets} />
    </section>}
    <p className="text-xs text-slate-600 leading-relaxed">These declarations come from <code>spin.toml</code>. Run <code>spin build</code> to check compatibility.</p>
  </div>
}
