// ─── Types ───────────────────────────────────────────────────────────────────

export type ValueType = 'json' | 'string' | 'binary'

export interface KVKeyEntry {
  key: string
  value: string | null      // null = not yet fetched. Text representation.
  rawBytes: ArrayBuffer | null // original raw bytes from the API
  type: ValueType | null
  size: number | null
}

// ─── Type Detection ──────────────────────────────────────────────────────────

/** Preserve an initial UTF-8 BOM so editing or copying text won't drop it. */
function decodeValue(bytes: ArrayBuffer): string | null {
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    return text.includes('\0') ? null : text
  } catch {
    return null
  }
}

function valueType(text: string | null): ValueType {
  if (text == null) return 'binary'
  try {
    JSON.parse(text)
    return 'json'
  } catch { /* not JSON */ }
  return 'string'
}

export function detectValueType(bytes: ArrayBuffer): ValueType {
  return valueType(decodeValue(bytes))
}

// ─── Size Formatting ─────────────────────────────────────────────────────────

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

// ─── Entry Enrichment ────────────────────────────────────────────────────────

/** Create a KVKeyEntry from raw bytes returned by the API. */
export function enrichKeyEntry(key: string, rawBytes: ArrayBuffer): KVKeyEntry {
  const text = decodeValue(rawBytes)
  const type = valueType(text)
  const size = rawBytes.byteLength
  const value = text ?? `[binary data, ${formatSize(size)}]`
  return { key, value, rawBytes, type, size }
}

export function sameBytes(original: ArrayBuffer, current: ArrayBuffer): boolean {
  if (original.byteLength !== current.byteLength) return false
  const other = new Uint8Array(current)
  return new Uint8Array(original).every((byte, i) => byte === other[i])
}
