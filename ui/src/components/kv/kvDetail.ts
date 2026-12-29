import { jsonLanguage } from '@codemirror/lang-json'

export function jsonProblem(text: string) {
  if (!text.trim()) return 'Enter a JSON value.'
  try {
    JSON.parse(text)
    return ''
  } catch (error) {
    return error instanceof SyntaxError ? error.message : 'Invalid JSON'
  }
}

// Work with original tokens. Converting through a JS object rounds large IDs,
// loses duplicate keys, and changes the order of integer-like property names.
export function jsonRoot(text: string) {
  return jsonLanguage.parser.parse(text).topNode.firstChild!
}
export type JsonNode = ReturnType<typeof jsonRoot>

export function jsonChildren(node: JsonNode, limit: number) {
  const children: { name?: JsonNode; value: JsonNode }[] = []
  let count = 0
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if ('{}[],'.includes(child.name)) continue
    count++
    if (count > limit) continue
    if (child.name === 'Property') {
      children.push({ name: child.firstChild!, value: child.lastChild! })
    } else {
      children.push({ value: child })
    }
  }
  return { children, count }
}

export function formatJson(text: string) {
  const problem = jsonProblem(text)
  if (problem) throw new Error(problem)
  const newline = text.includes('\r\n') ? '\r\n' : '\n'
  const output: string[] = []
  let depth = 0
  let previous = ''
  jsonLanguage.parser.parse(text).iterate({
    enter(token) {
      if (token.node.firstChild) return
      const part = text.slice(token.from, token.to)
      const closing = part === '}' || part === ']'
      const afterOpen = previous === '{' || previous === '['
      if (closing) depth--
      if (depth < 0 || depth > 100 || token.type.isError) throw new Error('Cannot safely format this JSON.')
      if (previous === ',' || afterOpen !== closing) output.push(newline, '  '.repeat(depth))
      if (previous === ':') output.push(' ')
      output.push(part)
      if (part === '{' || part === '[') depth++
      previous = part
    },
  })
  return output.join('')
}

export const bytePageSize = 512

/** Eight bytes per line keeps the hex and ASCII columns aligned in narrow panes. */
export function byteRows(buffer: ArrayBuffer, page: number) {
  const start = page * bytePageSize
  const bytes = new Uint8Array(buffer).subarray(start, start + bytePageSize)
  const rows = []
  for (let i = 0; i < bytes.length; i += 8) {
    const row = Array.from(bytes.subarray(i, i + 8))
    rows.push({
      offset: (start + i).toString(16).padStart(8, '0'),
      hex: row.map(b => b.toString(16).padStart(2, '0')).join(' '),
      ascii: row.map(b => b >= 32 && b <= 126 ? String.fromCharCode(b) : '.').join(''),
    })
  }
  return rows
}
