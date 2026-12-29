import type { SQLiteTableInfo } from '../../api/client'

export type Sort = { index?: number; column: string; direction: 'asc' | 'desc' }

const identifier = (name: string) => `"${name.replace(/"/g, '""')}"`

export function selectTableSQL(tableName: string): string {
  return `SELECT * FROM ${identifier(tableName)} LIMIT 100`
}

// The dashboard accepts a single SQL string. Keep identifiers and text
// literals separate, including pasted NULs which would end a SQL statement.
function literal(value: string): string {
  if (value.includes('\0')) {
    const hex = Array.from(new TextEncoder().encode(value), b => b.toString(16).padStart(2, '0')).join('')
    return `CAST(X'${hex}' AS TEXT)`
  }
  return `'${value.replace(/'/g, "''")}'`
}

// A flat chain of ORs can exceed SQLite's expression-depth limit before
// reaching the last column. A balanced tree keeps the depth logarithmic.
function anyMatch(terms: string[]): string {
  if (terms.length < 2) return terms[0] ?? '0'
  const mid = Math.floor(terms.length / 2)
  return `(${anyMatch(terms.slice(0, mid))} OR ${anyMatch(terms.slice(mid))})`
}

export function tableQuery(table: SQLiteTableInfo, search: string, sort: Sort | null, page: number, pageSize: number, lookahead = true): string {
  const columns = table.columns ?? []
  let sql = `SELECT t.* FROM ${identifier(table.name)} AS t`
  if (search) {
    // One copy of the needle even for a wide table. instr treats %, _ and
    // backslashes literally. SQLite's built-in lower folds ASCII letters.
    const terms = columns.filter(c => !/blob/i.test(c.type ?? '')).map(c => {
      const field = `t.${identifier(c.name)}`
      return `(typeof(${field}) <> 'blob' AND instr(lower(CAST(${field} AS TEXT)), q.needle))`
    })
    sql += ` CROSS JOIN (SELECT lower(${literal(search)}) AS needle) AS q WHERE ${anyMatch(terms)}`
  }
  if (sort && (sort.direction === 'asc' || sort.direction === 'desc') && columns.some(c => c.name === sort.column)) {
    sql += ` ORDER BY t.${identifier(sort.column)} ${sort.direction.toUpperCase()}`
    // Keep ties stable across pages when the schema exposes a primary key.
    for (const c of columns) {
      if (c.pk && c.name !== sort.column) sql += `, t.${identifier(c.name)}`
    }
  }
  const offset = page * pageSize
  if (!Number.isSafeInteger(page) || page < 0 || !Number.isSafeInteger(pageSize + 1) || pageSize < 1 || !Number.isSafeInteger(offset)) {
    throw new RangeError('Invalid table page or page size')
  }
  if (!lookahead && !search && !sort) sql = `SELECT * FROM ${identifier(table.name)}`
  return `${sql} LIMIT ${pageSize + Number(lookahead)} OFFSET ${offset}`
}
