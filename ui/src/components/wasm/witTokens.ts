type Kind = 'keyword' | 'type' | 'name' | 'comment' | 'string' | 'number' | 'attribute' | 'punctuation' | 'plain'
export interface WitToken { kind: Kind; text: string }

const keywords = new Set([
  'package', 'world', 'interface', 'import', 'export', 'use', 'as', 'from', 'include', 'with',
  'type', 'record', 'flags', 'enum', 'variant', 'union', 'resource', 'constructor', 'static', 'async', 'func',
])
const types = new Set([
  'u8', 'u16', 'u32', 'u64', 's8', 's16', 's32', 's64', 'f32', 'f64', 'float32', 'float64',
  'bool', 'char', 'string', 'list', 'map', 'option', 'result', 'tuple', 'own', 'borrow', 'future',
  'stream', 'error-context', '_',
])

// Sticky rules consume exactly the next token, including whitespace. Keep an
// escaped name like %type distinct from the keyword and @versions from attributes.
const rules: [Kind, RegExp][] = [
  ['plain', /\s+/y],
  ['name', /%?[a-zA-Z_]\w*(?:-\w+)*/y],
  ['comment', /\/\/[^\r\n]*|\/\*/y],
  ['string', /"(?:[^"\\]|\\[\s\S])*"?/y],
  ['number', /@?\d+(?:\.\d+)*(?:-[\w-]+(?:\.[\w-]+)*)?(?:\+[\w-]+(?:\.[\w-]+)*)?/y],
  ['attribute', /@[a-zA-Z][\w-]*/y],
  ['punctuation', /->|[.,:;=/@{}()<>+-]/y],
  ['plain', /./uy],
]

export function witTokens(source: string): WitToken[] {
  const tokens: WitToken[] = []
  for (let offset = 0; offset < source.length;) {
    for (const [kind, pattern] of rules) {
      pattern.lastIndex = offset
      const match = pattern.exec(source)
      if (!match) continue
      let text = match[0]
      if (text === '/*') {
        // Block comments can nest. Inspection may end inside one if truncated.
        const delimiter = /\/\*|\*\//g
        delimiter.lastIndex = offset + 2
        let depth = 1
        while (depth) {
          const next = delimiter.exec(source)
          if (!next) break
          depth += next[0] === '/*' ? 1 : -1
        }
        text = source.slice(offset, depth ? source.length : delimiter.lastIndex)
      }
      tokens.push({ kind: keywords.has(text) ? 'keyword' : types.has(text) ? 'type' : kind, text })
      offset += text.length
      break
    }
  }
  return tokens
}
