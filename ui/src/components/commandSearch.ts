export const scopes = {
  all: 'All', component: 'Components', service: 'Services',
  variable: 'Variables', page: 'Pages', action: 'Actions',
}
export type Scope = keyof typeof scopes

interface Entry {
  category: Exclude<Scope, 'all'>
  label: string
  description?: string
  keywords?: string
  /** An alternate lookup key such as a trace ID. */
  alias?: string
  /** Only surface contextual actions when the user asks for one. */
  intent?: string
}

export function searchCommands<T extends Entry>(entries: T[], query: string, scope: Scope) {
  const q = query.trim().toLowerCase()
  const terms = q.split(/\s+/)
  const matches: { item: T; rank: number }[] = []
  for (const item of entries) {
    if (scope !== 'all' && item.category !== scope) continue
    if (!q) {
      if (scope !== 'all' || item.category === 'page' || item.category === 'component') matches.push({ item, rank: 0 })
      continue
    }
    const label = item.label.toLowerCase()
    const alias = item.alias?.toLowerCase()
    const fields = [label, alias, item.description, item.keywords].join(' ').toLowerCase()
    if (!terms.every(term => fields.includes(term))) continue
    const intent = item.intent
    if (intent && scope === 'all' && !terms.some(t => intent.startsWith(t))) continue
    // Names outrank metadata. Sort the complete set before limiting rendered rows.
    const rank = label === q ? 0 : alias === q ? 1 : label.startsWith(q) ? 2 :
      terms.every(term => label.includes(term)) ? 3 : alias?.startsWith(q) ? 4 : 5
    matches.push({ item, rank })
  }
  return matches.sort((a, b) => a.rank - b.rank).map(match => match.item)
}
