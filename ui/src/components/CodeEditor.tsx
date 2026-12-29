import { useEffect, useLayoutEffect, useRef } from 'react'
import { EditorView } from '@codemirror/view'
import { Compartment, EditorState } from '@codemirror/state'
import { basicSetup } from 'codemirror'
import { json } from '@codemirror/lang-json'
import { HighlightStyle, StreamLanguage, syntaxHighlighting } from '@codemirror/language'
import { tags } from '@lezer/highlight'
import { toml } from '@codemirror/legacy-modes/mode/toml'

const tomlLanguage = StreamLanguage.define(toml)
const syntax = syntaxHighlighting(HighlightStyle.define([
  { tag: [tags.atom, tags.bool, tags.null], color: '#7541a9', fontWeight: '600' },
  { tag: tags.propertyName, color: '#006d61', fontWeight: '550' },
  { tag: tags.comment, color: '#5c7089', fontStyle: 'italic' },
  { tag: tags.number, color: '#93510a' },
  { tag: tags.string, color: '#a03c64' },
]))

interface Props {
  value: string
  onChange: (value: string) => void
  language: 'json' | 'text' | 'toml'
  label: string
  className?: string
  autoFocus?: boolean
  readOnly: boolean
}

export default function CodeEditor({ value, onChange, language, readOnly, label, className, autoFocus }: Props) {
  const containerRef = useRef<HTMLDivElement>(null)
  const editor = useRef<EditorView | null>(null)
  const settings = useRef(new Compartment())
  const initial = useRef(value)
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange

  useLayoutEffect(() => {
    // Preserve CRLF files. With mixed endings, split on LF and keep the CR
    // characters in the document so saving an unrelated edit is lossless.
    const separator = initial.current.includes('\r\n') && !/(^|[^\r])\n/.test(initial.current) ? '\r\n' : '\n'
    const view = new EditorView({
      parent: containerRef.current!,
      doc: initial.current,
      extensions: [
        basicSetup,
        syntax,
        settings.current.of([]),
        EditorState.lineSeparator.of(separator),
        EditorView.lineWrapping,
        EditorView.theme({
          '&': { height: '100%', fontSize: '12px', color: '#0d203f' },
          '.cm-scroller': { fontFamily: "'JetBrains Mono Variable', monospace", lineHeight: '1.8', overflow: 'auto', overscrollBehavior: 'contain' },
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
  useLayoutEffect(() => {
    editor.current?.dispatch({
      effects: settings.current.reconfigure([
        language === 'json' ? json() : language === 'toml' ? tomlLanguage : [],
        EditorView.contentAttributes.of({
          'aria-label': label, 'aria-readonly': String(readOnly), tabindex: '0',
          spellcheck: 'false', autocapitalize: 'off', autocorrect: 'off',
        }),
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly),
      ]),
    })
  }, [language, readOnly, label])

  useEffect(() => {
    if (autoFocus) editor.current?.focus()
  }, [autoFocus])

  useEffect(() => {
    const view = editor.current
    if (view && view.state.sliceDoc() !== value) {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value } })
    }
  }, [value])

  return <div ref={containerRef} className={className ?? 'flex-1 min-h-0 overflow-hidden'} />
}
