import { useAppStore } from '../../store/appContext'
import type { WasmInspection } from './client'
import { httpPolicy } from './httpPolicy'

export default function HttpRuntime({ component, shape }: { component: string; shape: WasmInspection }) {
  const { app } = useAppStore()
  if (!app?.triggers.some(t => t.component === component && t.type === 'http')) return null
  const policy = httpPolicy(shape, app.runtime)
  if (!policy) return null
  const single = app.runtime?.reuse === '1' || policy.version === 2
  return <section className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs">
    <h3 className="font-semibold text-spin-oxfordblue">WASI P{policy.version} HTTP · {single ? 'Single use' : 'Instance reuse'}</h3>
    {!single && policy.fields.length > 0 && <dl className="grid grid-cols-2 gap-3 mt-3">
      {policy.fields.map(([label, value]) => <div key={label}>
        <dt className="text-slate-600">{label}</dt>
        <dd className="font-mono font-semibold mt-0.5">{value}</dd>
      </div>)}
    </dl>}
    <p className="mt-2 text-slate-600 leading-relaxed">{single
      ? 'Spin uses a fresh instance for each request.'
      : 'These limits apply to each instance. Spin can start more instances. A handler span represents one call, even when requests share a guest.'}</p>
  </section>
}
