import type { ComponentDependency, ComponentInfo } from '../../api/client'

export function dependencyInfo(d: ComponentDependency) {
  const kind = d.component ? 'Component' : d.path ? 'Local file' : d.url ? 'URL' : 'Package'
  const source = d.component || d.path || d.url || d.package
  // A package-level key can satisfy multiple interface imports.
  const packageWide = d.name.includes(':') && !d.name.includes('/')
  const exported = d.export || (packageWide ? 'Matching interfaces' : d.name)
  const inherits = d.inheritAll ? 'All parent configuration' : d.inherit?.join(', ') || 'None'
  return { kind, source, exported, inherits }
}

export function consumers(components: ComponentInfo[], id: string) {
  return components.flatMap(c => (c.dependencies ?? [])
    .filter(d => d.component === id)
    .map(d => ({ component: c.id, name: d.name })))
}
