// Hex values for inline styles (trace bars, chart lines, badges)
export const HEX_PALETTE = [
  '#0284c7', // blue
  '#7c3aed', // violet
  '#059669', // emerald
  '#d97706', // amber
  '#db2777', // pink
  '#0891b2', // teal
  '#65a30d', // lime
  '#ea580c', // orange
]

function stableHash(s: string): number {
  let h = 0
  for (let i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0
  return Math.abs(h)
}

/** Stable hex color for a component name (for inline styles). */
export function componentHex(name: string): string {
  return HEX_PALETTE[stableHash(name) % HEX_PALETTE.length]
}

// Allocate across the entire manifest so colors stay consistent when a page
// only shows a subset of components or receives spans in a different order.
export function manifestColors(components: { id: string }[]) {
  const colors = new Map<string, string>()
  const used = new Set<string>()
  for (const id of components.map(c => c.id).sort()) {
    if (used.size === HEX_PALETTE.length) used.clear()
    let slot = stableHash(id) % HEX_PALETTE.length
    while (used.has(HEX_PALETTE[slot])) slot = (slot + 1) % HEX_PALETTE.length
    colors.set(id, HEX_PALETTE[slot])
    used.add(HEX_PALETTE[slot])
  }
  return colors
}
