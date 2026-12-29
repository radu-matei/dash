import { useEffect, useRef } from 'react'
import { EditorView } from '@codemirror/view'
import { Compartment, EditorState } from '@codemirror/state'
import { basicSetup } from 'codemirror'
import { json } from '@codemirror/lang-json'

interface Props {
  value: string
  onChange: (value: string) => void
  language: 'json' | 'text'
  readOnly: boolean
}

export default function KVCodeEditor({ value, onChange, language, readOnly }: Props) {
  const containerRef = useRef<HTMLDivElement>(null)
  const editor = useRef<EditorView | null>(null)
  const settings = useRef(new Compartment())
  const initial = useRef(value)
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange

  useEffect(() => {
    // Preserve CRLF files. With mixed endings, split on LF and keep the CR
    // characters in the document so saving an unrelated edit is lossless.
    const separator = initial.current.includes('\r\n') && !/(^|[^\r])\n/.test(initial.current) ? '\r\n' : '\n'
    const view = new EditorView({
      parent: containerRef.current!,
      doc: initial.current,
      extensions: [
        basicSetup,
        settings.current.of([]),
        EditorState.lineSeparator.of(separator),
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({ 'aria-label': 'Value editor', spellcheck: 'false' }),
        EditorView.theme({
          '&': { height: '100%', fontSize: '12px', color: '#0d203f' },
          '.cm-scroller': { fontFamily: "'JetBrains Mono Variable', monospace", lineHeight: '1.8', overflow: 'auto' },
          '.cm-content': { padding: '10px 0' },
          '.cm-line': { padding: '0 10px' },
          '.cm-gutters': { backgroundColor: '#f8fafc', color: '#64748b', borderRight: '1px solid #dce3ee' },
          '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: '#f0f8f6' },
          '&.cm-focused': { outline: 'none' },
        }),
        EditorView.updateListener.of(update => {
          if (update.docChanged) onChangeRef.current(update.state.sliceDoc())
        }),
      ],
    })
    editor.current = view
    return () => { view.destroy(); editor.current = null }
  }, [])

  // Keep the selection and undo history when toggling syntax or saving.
  useEffect(() => {
    editor.current?.dispatch({
      effects: settings.current.reconfigure([
        language === 'json' ? json() : [],
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly),
      ]),
    })
  }, [language, readOnly])

  useEffect(() => {
    const view = editor.current
    if (view && view.state.sliceDoc() !== value) {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value } })
    }
  }, [value])

  return <div ref={containerRef}
    className="flex-1 min-h-0 overflow-hidden rounded-lg border border-[#dce3ee] focus-within:border-[#087465]" />
}
