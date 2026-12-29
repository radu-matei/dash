import type { AppSize, SizeBreakdown } from '../../api/client'
import { fmtMetricValue } from './format'

export const bytes = (n: number) => fmtMetricValue(n, 'By')
export const total = (s: SizeBreakdown) => s.wasmBytes + s.fileBytes
export const measured = (s: SizeBreakdown) => !s.incomplete || s.wasmCount + s.fileCount > 0
export const amount = (s: SizeBreakdown) => measured(s) ? bytes(total(s)) : '—'

export function share(part: number, whole: number) {
  if (!whole) return '—'
  const pct = part / whole * 100
  if (part > 0 && pct < 0.1) return '<0.1%'
  if (part < whole && pct > 99.9) return '>99.9%'
  return Number(pct.toFixed(1)) + '%'
}

// A component's footprint includes all its dependencies. Use the original
// app totals for percentages since two components can use the same source.
export function sizeView(app: AppSize, component?: string) {
  const sources = new Map<string, { name: string; dependency?: string }[]>()
  for (const binary of app.binaries ?? []) {
    for (const { component, dependency } of binary.uses) {
      const entries = sources.get(component) ?? []
      entries.push({ name: binary.name, dependency })
      sources.set(component, entries)
    }
  }
  const components = (app.components ?? [])
    .map(c => ({ ...c, sources: sources.get(c.component) ?? [] }))
    .sort((a, b) =>
      total(b) - total(a) || Number(measured(b)) - Number(measured(a)) || a.component.localeCompare(b.component))
  const selected = components.find(c => c.component === component)
  const size = selected ?? app
  const binaries = (app.binaries ?? []).filter(b => !selected || b.uses.some(u => u.component === selected.component))
    .sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name))
  const files = size.largestFiles ?? []
  const otherCount = size.fileCount - files.length
  const otherBytes = size.fileBytes - files.reduce((sum, file) => sum + file.bytes, 0)
  const missing = (app.unavailable ?? []).filter(item => !selected || item.component === selected.component)
  return { components, selected, size, binaries, files, otherCount, otherBytes, missing }
}

export type SizeComponent = ReturnType<typeof sizeView>['components'][number]

export function filterComponents(components: SizeComponent[], query: string) {
  const term = query.trim().toLowerCase()
  if (!term) return components
  return components.filter(c => c.component.toLowerCase().includes(term) ||
    c.sources.some(s => s.name.toLowerCase().includes(term) || s.dependency?.toLowerCase().includes(term)))
}
