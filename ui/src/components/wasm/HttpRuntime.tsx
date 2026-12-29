import { useAppStore } from '../../store/appContext'
import type { WasmInspection } from './client'
import { httpPolicy } from './httpPolicy'

export default function HttpRuntime({ component, shape }: { component: string; shape: WasmInspection }) {
  const { app } = useAppStore()
  if (!app?.triggers.some(t => t.component === component && t.type === 'http')) return null
  const policy = httpPolicy(shape, app.runtime)
  if (!policy?.fields.length) return null
  return <section className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs">
    <h3 className="font-semibold text-spin-oxfordblue">HTTP request limits</h3>
    <dl className="grid grid-cols-2 gap-3 mt-3">
      {policy.fields.map(([label, value]) => <div key={label}>
        <dt className="text-slate-600">{label}</dt>
        <dd className="font-mono font-semibold mt-0.5">{value}</dd>
      </div>)}
    </dl>
  </section>
}
