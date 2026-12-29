import { isBlobCell, isIntegerCell, type CellValue, type SQLiteColumnInfo, type SQLiteQueryResult, type SQLiteTableInfo } from '../../api/client'

import type { Sort } from './tableQuery'

const numericCell = (value: CellValue) => typeof value === 'number' || isIntegerCell(value)

export interface GridField extends SQLiteColumnInfo {
  numeric?: boolean
  source?: string
  references?: string[]
}

export function tableFields(table: SQLiteTableInfo): GridField[] {
  return (table.columns ?? []).map(col => ({
    ...col,
    source: table.name + '.' + col.name,
    references: table.foreignKeys?.flatMap(key => key.columns
      .filter(pair => pair.from === col.name)
      .map(pair => key.table + (pair.to ? '.' + pair.to : ''))),
  }))
}

// Only a known table projection may fall back to matching display names.
// SQL aliases and duplicate JOIN labels need the origin at that exact index.
export function gridColumns(result: SQLiteQueryResult, schema?: GridField[], tables?: SQLiteTableInfo[]) {
  const byName = new Map(schema?.map(col => [col.name, col]))
  const origins = new Map(tables?.map(t => [t.name, new Map(tableFields(t).map(c => [c.name, c]))]))
  return result.columns.map((name, index) => {
    const origin = result.columnInfo?.[index]
    const source = origin?.table != null && origin.column != null ? origins.get(origin.table)?.get(origin.column) : undefined
    const field: GridField = source ?? byName.get(name) ?? { name, type: origin?.type }
    // Query results may lack declared types. Do not treat strings that look
    // like numbers (IDs, postcodes, etc.) as numeric values.
    const values = result.rows ?? []
    const numeric = field?.type
      ? /INT|REAL|FLOA|DOUB|NUM|DEC/i.test(field.type)
      : values.some(row => numericCell(row[index])) &&
        values.every(row => row[index] === null || numericCell(row[index]))
    return { ...field, name, numeric }
  })
}

// A custom query is executed once. Sorting and searching are scoped to
// the returned rows, including for queries with LIMIT or duplicate names.
export function resultRows(rows: CellValue[][], search: string, sort: Sort | null) {
  const needle = search.toLowerCase()
  const matching = !needle ? rows : rows.filter(row => row.some(value =>
    value != null && !isBlobCell(value) && cellText(value).toLowerCase().includes(needle)))
  if (!sort || sort.index == null) return matching
  const index = sort.index
  const sign = sort.direction === 'asc' ? 1 : -1
  const rank = (v: CellValue) => v == null ? 0 : numericCell(v) ? 1 : isBlobCell(v) ? 3 : 2
  const comparable = (v: CellValue) => isIntegerCell(v) ? BigInt(v.value) : isBlobCell(v) ? v.hex : v
  return [...matching].sort((a, b) => {
    const order = rank(a[index]) - rank(b[index])
    if (order) return order * sign
    const left = comparable(a[index]), right = comparable(b[index])
    if (left == null || right == null) return 0
    return left < right ? -sign : left > right ? sign : 0
  })
}

export function cellText(value: CellValue) {
  if (isBlobCell(value)) return value.hex
  if (isIntegerCell(value)) return value.value
  return value === null ? 'NULL' : String(value)
}

export function rowJSON(columns: string[], row: CellValue[]) {
  // JOINs can return several columns named "id". Never silently lose one.
  const unique = new Set(columns).size === columns.length
  const fields = columns.map((column, i) => {
    const name = JSON.stringify(column)
    const cell = row[i]
    // Emit only validated decimal literals directly. Converting to Number
    // would lose digits before the JSON reached the clipboard.
    const value = isIntegerCell(cell) ? cell.value : JSON.stringify(cell)
    return unique ? `${name}: ${value}` : `{ "column": ${name}, "value": ${value} }`
  })
  const contents = fields.join(',\n  ')
  return unique ? `{\n  ${contents}\n}` : `[\n  ${contents}\n]`
}

export function hexDump(hex: string) {
  const lines = []
  for (let i = 0; i < hex.length; i += 16) {
    const bytes = hex.slice(i, i + 16).match(/../g) ?? []
    const ascii = bytes.map(byte => {
      const n = parseInt(byte, 16)
      return n >= 32 && n <= 126 ? String.fromCharCode(n) : '·'
    }).join('')
    lines.push({ offset: (i / 2).toString(16).padStart(4, '0'), bytes: bytes.join(' '), ascii })
  }
  return lines
}

// Change whitespace only. JSON.parse followed by stringify would round
// large integer IDs and drop duplicate keys from an otherwise valid preview.
export function formattedJSON(value: CellValue): string | null {
  if (typeof value !== 'string' || value.length > 128 * 1024) return null
  const text = value.trim()
  if (!text.startsWith('{') && !text.startsWith('[')) return null
  try { JSON.parse(text) } catch { return null }
  const tokens = text.match(/"(?:[^"\\]|\\.)*"|[{}\[\],:]|[^\s{}\[\],:]+/g) ?? []
  let depth = 0, out = ''
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (token === '[' || token === '{') {
      if (tokens[i + 1] === ']' || tokens[i + 1] === '}') {
        out += token + tokens[++i]
      } else {
        if (++depth > 48) return null
        out += token + '\n' + '  '.repeat(depth)
      }
    } else if (token === ']' || token === '}') {
      out += '\n' + '  '.repeat(--depth) + token
    } else if (token === ',') out += ',\n' + '  '.repeat(depth)
    else out += token === ':' ? ': ' : token
  }
  return out
}

export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}
