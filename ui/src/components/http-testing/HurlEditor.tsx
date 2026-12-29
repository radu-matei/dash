import { useEffect, useRef } from 'react'
import { basicSetup } from 'codemirror'
import { Annotation, Compartment, EditorState, Prec, Transaction, type Range } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, keymap, placeholder as hint, type ViewUpdate } from '@codemirror/view'
import './authoring.css'

export function HurlIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-label="Hurl file">
      <path d="M3,4 H15 V2 L21,7 L15,12 V10 H3 Z" fill="#e91978" />
      <path d="M21,14 H9 V12 L3,17 L9,22 V20 H21 Z" fill="#e91978" />
    </svg>
  )
}

// Use marks on the actual editor text. Long URLs, selection, proportional
// font fallback and wrapping cannot drift from a separate highlighted layer.
function highlight(view: EditorView) {
  const ranges: Range<Decoration>[] = []
  function mark(from: number, text: string, style: string) {
    if (text) ranges.push(Decoration.mark({ class: 'hurl-' + style }).range(from, from + text.length))
  }
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to;) {
      const line = view.state.doc.lineAt(pos)
      pos = line.to + 1
      const text = line.text
      if (/^\s*#/.test(text)) {
        mark(line.from, text, 'comment')
        continue
      }
      const method = text.match(/^(?:GET|HEAD|POST|PUT|DELETE|PATCH|OPTIONS|CONNECT|TRACE)\b/)
      const response = text.match(/^HTTP(?:\/[\d.]+)?\s+(?:\*|\d{3})/)
      const section = text.match(/^\[[a-zA-Z]+\]/)
      const header = text.match(/^[\w.-]+(?=\s*:)/)
      const query = text.match(/^(?:jsonpath|xpath|header|cookie|body|bytes|sha256|md5|status|url|duration|certificate|ip|variable|regex)\b/)
      if (method) {
        mark(line.from, method[0], 'method')
        mark(line.from + method[0].length, text.slice(method[0].length), 'url')
      } else if (response || section) mark(line.from, (response || section)![0], 'section')
      else if (header || query) mark(line.from, (header || query)![0], 'field')
      for (const token of text.matchAll(/\{\{[^{}]*\}\}|"(?:[^"\\]|\\.)*"|\b(?:contains|startsWith|endsWith|matches|exists|not|true|false|null|\d+)\b/g)) {
        const word = token[0]
        if (response && token.index! < response[0].length) continue
        mark(line.from + token.index!, word, word.startsWith('"') ? 'string' : word.startsWith('{{') ? 'variable' : 'literal')
      }
    }
  }
  return Decoration.set(ranges, true)
}

const fromParent = Annotation.define<boolean>()
const syntax = ViewPlugin.fromClass(class {
  decorations
  constructor(view: EditorView) { this.decorations = highlight(view) }
  update(update: ViewUpdate) {
    if (update.docChanged || update.viewportChanged) this.decorations = highlight(update.view)
  }
}, { decorations: plugin => plugin.decorations })

interface Props {
  value: string
  onChange?: (text: string) => void
  readOnly?: boolean
  placeholder?: string
  goToLine?: { line: number }
}

export default function HurlEditor({ value, onChange, readOnly = false, placeholder, goToLine }: Props) {
  const container = useRef<HTMLDivElement>(null)
  const editor = useRef<EditorView | null>(null)
  const settings = useRef(new Compartment())
  const initial = useRef(value)
  const change = useRef(onChange)
  change.current = onChange

  useEffect(() => {
    const doc = initial.current
    const crlf = doc.includes('\r\n') && !/(^|[^\r])\n/.test(doc)
    const view = new EditorView({
      parent: container.current!,
      doc,
      extensions: [
        basicSetup,
        syntax,
        settings.current.of([]),
        EditorState.lineSeparator.of(crlf ? '\r\n' : '\n'),
        EditorView.lineWrapping,
        // The surrounding workspace owns these shortcuts. Mod+Enter would
        // otherwise insert a blank line immediately before a run.
        Prec.highest(keymap.of([{ key: 'Mod-Enter', run: () => true }, { key: 'Mod-s', run: () => true }])),
        EditorView.updateListener.of(update => {
          if (update.docChanged && !update.transactions.some(t => t.annotation(fromParent))) {
            change.current?.(update.state.sliceDoc())
          }
        }),
      ],
    })
    editor.current = view
    return () => { view.destroy(); editor.current = null }
  }, [])

  useEffect(() => {
    editor.current?.dispatch({ effects: settings.current.reconfigure([
      EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly),
      EditorView.contentAttributes.of({ 'aria-label': 'Hurl source', 'aria-readonly': String(readOnly), tabindex: '0' }),
      placeholder ? hint(placeholder) : [],
    ]) })
  }, [readOnly, placeholder])

  useEffect(() => {
    const view = editor.current
    if (view && view.state.sliceDoc() !== value) {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: value },
        annotations: [fromParent.of(true), Transaction.addToHistory.of(false)],
      })
    }
  }, [value])

  useEffect(() => {
    const view = editor.current
    if (!view || !goToLine || !Number.isInteger(goToLine.line)) return
    const { from } = view.state.doc.line(Math.min(view.state.doc.lines, Math.max(1, goToLine.line)))
    view.dispatch({ selection: { anchor: from }, effects: EditorView.scrollIntoView(from, { y: 'center' }) })
    view.focus()
  }, [goToLine])

  return <div ref={container} className="hurl-editor" data-readonly={readOnly} />
}
