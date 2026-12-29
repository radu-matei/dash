import { useState } from 'react'
import { ArrowLeft, ArrowRight, Boxes, FileCode, Globe, Package } from 'lucide-react'
import type { ComponentInfo } from '../../api/client'
import { consumers, dependencyInfo } from './dependencies'
import type { Selection } from './model'
import WasmShape from '../wasm/WasmShape'
export { ApplicationTargets, ComponentTargets } from './Targets'

interface Props {
  component: ComponentInfo
  components: ComponentInfo[]
  onSelect: (selection: Selection) => void
}

export function DependencyConsumers({ component, components, onSelect }: Props) {
  const parents = consumers(components, component.id)
  if (!parents.length) return null
  return <section className="space-y-2 text-xs">
    <h3 className="font-semibold text-sm">Used as a Wasm dependency</h3>
    {parents.map(parent => <button key={parent.component + ':' + parent.name} className="overview-link flex items-center gap-2"
      onClick={() => onSelect({ kind: 'component', componentId: parent.component, panel: 'dependencies' })}>
      {parent.component} <ArrowRight size={13} /><code className="[overflow-wrap:anywhere]">{parent.name}</code>
    </button>)}
  </section>
}

export function Dependencies({ component, components, onSelect }: Props) {
  const [name, setName] = useState('')
  const selected = component.dependencies?.find(d => d.name === name)
  if (selected) return <div className="space-y-4">
    <button className="btn-secondary btn-sm" onClick={() => setName('')}><ArrowLeft size={14} />All dependencies</button>
    <h3 className="font-mono font-medium text-sm [overflow-wrap:anywhere]">{selected.name}</h3>
    <WasmShape component={component} dependency={selected.name} />
  </div>
  return <div className="space-y-3">
    <p className="text-xs leading-relaxed text-slate-600">Spin composes these imports into <strong>{component.id}</strong>. Calls run inside the component without a separate HTTP request.</p>
    {component.dependencies?.map(d => {
      const Icon = d.component ? Boxes : d.path ? FileCode : d.url ? Globe : Package
      const { source, kind, exported, inherits } = dependencyInfo(d)
      const provider = d.component && components.find(c => c.id === d.component)
      const missing = d.component && !provider
      return <section key={d.name} className="rounded-xl border border-slate-200 bg-white text-xs [overflow-wrap:anywhere]">
        <h3 className="p-3 flex items-center gap-2 border-b border-slate-100">
          <Icon className="shrink-0 text-teal-700" size={16} /><code className="font-semibold">{d.name}</code>
        </h3>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 p-3 [&>dt]:text-slate-500">
          <dt>{kind}</dt><dd className="font-mono">{provider
            ? <button className="overview-link" onClick={() => onSelect({ kind: 'component', componentId: provider.id })}>{source}</button>
            : source}{d.version && ' ' + d.version}</dd>
          {d.registry && <><dt>Registry</dt><dd className="font-mono">{d.registry}</dd></>}
          {d.digest && <><dt>Digest</dt><dd className="font-mono">{d.digest}</dd></>}
          <dt>Export</dt><dd className="font-mono">{exported}</dd>
          <dt>Inherits</dt><dd>{inherits}</dd>
        </dl>
        <div className="px-3 pb-3">{missing
          ? <span className="text-amber-800">Component missing from spin.toml</span>
          : (provider ? !provider.sourcePackage : d.path || d.digest)
          ? <button className="btn-secondary btn-sm" onClick={() => setName(d.name)}>Inspect Wasm <ArrowRight size={13} /></button>
          : <span className="text-slate-500">Registry reference only</span>}</div>
      </section>
    })}
  </div>
}
