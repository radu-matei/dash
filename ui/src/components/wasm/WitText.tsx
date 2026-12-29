import { memo, type ReactNode } from 'react'
import { witTokens } from './witTokens'
import './wit.css'

// Render text nodes, never HTML. Gutter numbers live in CSS so selections
// and copied declarations preserve wasm-tools' output, including whitespace.
export default memo(function WitText({ source, numbered = false }: { source: string; numbered?: boolean }) {
  const parts: ReactNode[] = []
  const line = () => parts.push(<span className="wit-line" key={parts.length} aria-hidden="true" />)
  if (numbered) line()
  for (const { kind, text } of witTokens(source)) {
    const pieces = numbered && text.includes('\n') ? text.split('\n') : [text]
    for (let i = 0; i < pieces.length; i++) {
      if (i) {
        parts.push('\n')
        line()
      }
      const value = pieces[i]
      if (!value) continue
      if (kind === 'plain' || kind === 'name' || kind === 'punctuation') parts.push(value)
      else parts.push(<span className={'wit-' + kind} key={parts.length}>{value}</span>)
    }
  }
  return <>{parts}</>
})
