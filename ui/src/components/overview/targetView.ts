import type { AppInfo, ComponentInfo, TargetEnvironment } from '../../api/client'

export const targetSource = {
  local: 'Local file',
  cache: 'Spin cache',
  snapshot: 'Catalogue snapshot',
  remote: 'Remote URL · Dash does not fetch it',
  missing: 'Unavailable locally',
  unreadable: 'Cannot read this definition',
  skipped: 'Definition not inspected',
}

export function targetName({ value, kind, definition }: TargetEnvironment) {
  if (kind === 'catalogue') {
    const [id, version] = value.split(/[:@]/)
    const product = id === 'spin-up' ? 'Spin up'
      : id === 'containerd-shim-spin' ? 'SpinKube'
      : id === 'akamai-functions' ? 'Akamai Functions' : ''
    if (product) return version ? product + ' ' + version : product
  }
  return definition?.name ? [definition.name, definition.version].filter(Boolean).join(' ') : value
}

const settings = [
  ['keyValueStores', 'Key-value stores', 'key-value store'],
  ['sqliteDatabases', 'SQLite databases', 'SQLite database'],
  ['aiModels', 'AI models', 'AI model'],
] as const

// Describe only literal manifest differences. Spin checks the compiled Wasm
// and host requirements at build time.
export function targetDetails(target: TargetEnvironment, app: AppInfo, components: ComponentInfo[]) {
  const limits: string[] = []
  const differences: string[] = []
  const def = target.definition
  if (def) {
    // Spin checks the application's trigger types against every declared
    // environment, then evaluates configuration per component.
    if (!def.defaultWorlds) {
      const types = new Set(app.triggers.map(t => t.type))
      const unsupported = [...types].filter(type => !def.triggers.some(t => t.type === type))
      if (unsupported.length) differences.push('This target excludes the ' + unsupported.join(', ') + (unsupported.length === 1 ? ' trigger.' : ' triggers.'))
    }
    for (const [field, label, singular] of settings) {
      const allowed = def.configuration?.[field]
      if (!allowed) continue
      limits.push(label + (allowed.length ? ' limited to ' + allowed.join(', ') : ' disallowed'))
      for (const c of components) {
        const denied = c[field]?.filter(value => !allowed.includes(value))
        for (const value of denied ?? []) differences.push(c.id + ' requests the excluded ' + singular + ' “' + value + '”.')
      }
    }
  }
  return { limits, differences }
}
