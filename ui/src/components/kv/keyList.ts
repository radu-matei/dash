// Spin stores flat, case-sensitive keys. Prefixes are just a view over the names.
export function keyPrefixes(keys: string[]) {
  const counts = new Map<string, number>()
  for (const key of keys) {
    const prefix = key.match(/^[^:/]+[:/]/)?.[0]
    if (prefix) counts.set(prefix, (counts.get(prefix) ?? 0) + 1)
  }
  return [...counts].filter(([, n]) => n > 1)
    .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
}

export function visibleKeys(keys: string[], prefix: string, search: string, descending: boolean) {
  const needle = search.toLowerCase()
  const matching = keys.filter(k => k.startsWith(prefix) && k.toLowerCase().includes(needle))
  matching.sort((a, b) => a.localeCompare(b))
  return descending ? matching.reverse() : matching
}

export function displayKey(key: string) {
  if (!key) return '(empty key)'
  // Distinguish whitespace and non-printing characters in the list and deletion dialog.
  return /^\s|\s$|[\x00-\x1f\x7f]/.test(key) ? JSON.stringify(key) : key
}
