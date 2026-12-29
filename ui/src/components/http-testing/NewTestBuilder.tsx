import { useEffect, useRef, useState } from 'react'
import { ChevronRight, CodeXml, FlaskConical, Plus, Save, Trash2, X } from 'lucide-react'
import CopyButton from '../CopyButton'
import Dropdown from '../Dropdown'
import HurlEditor from './HurlEditor'
import {
  type Assertion, type HttpMethod, type TestEntry, type TestRoute,
  ASSERTION_TYPES, HTTP_METHODS, PREDICATES, STATUS_CODES,
  emptyEntry, generateHurl, previewHurl, requestProblem, requiresValue, routeUrl, testPath,
} from './types'

function AssertionRow({ assertion, onChange, onRemove }: {
  assertion: Assertion
  onChange: (a: Assertion) => void
  onRemove: () => void
}) {
  const { type, selector, predicate, value } = assertion
  const select = type === 'header' || type === 'jsonpath'
  const placeholder = type === 'duration' ? 'Milliseconds' : type === 'body' ? 'Text to find' : 'Expected value'
  return (
    <div className="hb-assertion" data-select={select}>
      <Dropdown aria-label="Assertion type" value={type} options={ASSERTION_TYPES}
        onChange={type => onChange({ ...assertion, type })} />
      {select && <>
        <input aria-label={type === 'header' ? 'Header to check' : 'JSONPath selector'} value={selector}
          placeholder={type === 'header' ? 'Content-Type' : '$.status'}
          onChange={e => onChange({ ...assertion, selector: e.target.value })} />
        <Dropdown aria-label="Comparison" value={predicate} options={PREDICATES}
          onChange={predicate => onChange({ ...assertion, predicate })} />
      </>}
      {requiresValue(assertion) && (
        <input aria-label={placeholder} placeholder={placeholder} inputMode={type === 'duration' ? 'numeric' : 'text'}
          value={value} onChange={e => onChange({ ...assertion, value: e.target.value })} />
      )}
      <button className="hb-remove" aria-label="Remove assertion" title="Remove assertion" onClick={onRemove}><X size={14} /></button>
    </div>
  )
}

const automatic = (h: TestEntry['headers'][number]) =>
  h.key.toLowerCase() === 'traceparent' && h.value.trim() === '{{traceparent}}'

function RequestCard({ entry, index, routes, onChange, onRemove }: {
  entry: TestEntry
  index: number
  routes: TestRoute[]
  onChange: (patch: Partial<TestEntry>) => void
  onRemove?: () => void
}) {
  const { headers, assertions } = entry
  const tracked = headers.some(automatic)
  const customTrace = headers.some(h => h.key.toLowerCase() === 'traceparent' && !automatic(h))
  const hasBody = !!entry.body || ['POST', 'PATCH', 'PUT'].includes(entry.method)
  const issue = requestProblem(entry)
  const url = useRef<HTMLInputElement>(null)
  const body = useRef<HTMLDetailsElement>(null)
  const routeIndex = routes.findIndex(r => routeUrl(r.route) === entry.url)
  useEffect(() => {
    // Reveal a payload when needed. Clearing a draft should keep the
    // textarea open and focused so the user can type its replacement.
    if (hasBody && body.current) body.current.open = true
  }, [hasBody])

  return (
    <section className="hb-request" aria-label={'Request ' + (index + 1)}>
      <header>
        <h3>Request {index + 1}</h3>
        {routes.length > 0 && (
          <Dropdown aria-label="Use Spin route" value={routeIndex}
            options={[
              { value: -1, label: 'Use Spin route', disabled: true },
              ...routes.map(({ route, component }, value) => ({ value, label: `${route} · ${component}` })),
            ]}
            onChange={value => {
              const route = routes[Number(value)]
              if (route) { onChange({ url: routeUrl(route.route) }); url.current?.focus() }
            }} />
        )}
        {onRemove && <button className="hb-remove" aria-label={'Remove request ' + (index + 1)} title="Remove request" onClick={onRemove}>
          <Trash2 size={14} />
        </button>}
      </header>
      <div className="hb-fields">
        <div className="hb-endpoint">
          <Dropdown aria-label="Method" value={entry.method} options={HTTP_METHODS}
            onChange={method => onChange({ method: method as HttpMethod })} />
          <input ref={url} placeholder="{{base_url}}/api/..." aria-label="Request URL"
            value={entry.url} onChange={e => onChange({ url: e.target.value })} />
        </div>
        <label className="hb-trace" title="Send the run’s traceparent header to correlate traces and logs.">
          <input type="checkbox" checked={tracked} disabled={customTrace && !tracked}
            onChange={event => onChange({ headers: event.target.checked
              ? [{ key: 'traceparent', value: '{{traceparent}}' }, ...headers]
              : headers.filter(h => !automatic(h)) })} />
          {customTrace ? 'Custom traceparent header' : 'Link to run trace'}
        </label>
        <div className="hb-line">
          <h4>Headers</h4>
          <button onClick={() => onChange({ headers: [...headers, { key: '', value: '' }] })}><Plus size={14} />Add header</button>
        </div>
        {headers.map((header, i) => {
          if (automatic(header) && headers.findIndex(automatic) === i) return null
          const change = (patch: Partial<typeof header>) =>
            onChange({ headers: headers.map((h, j) => i === j ? { ...h, ...patch } : h) })
          return (
            <div className="hb-header" key={i}>
              <input aria-label="Header name" placeholder="Header name" value={header.key} onChange={e => change({ key: e.target.value })} />
              <input aria-label="Header value" placeholder="Value" value={header.value} onChange={e => change({ value: e.target.value })} />
              <button className="hb-remove" title="Remove header" aria-label="Remove header"
                onClick={() => onChange({ headers: headers.filter((_, j) => i !== j) })}><X size={14} /></button>
            </div>
          )
        })}
        <details ref={body}>
          <summary><ChevronRight size={14} />Request body</summary>
          <div className="hb-payload">
            <Dropdown aria-label="Body format" value={entry.bodyFormat ?? 'json'}
              options={[{ value: 'json', label: 'JSON' }, { value: 'text', label: 'Text' }]}
              onChange={bodyFormat => onChange({ bodyFormat: bodyFormat as TestEntry['bodyFormat'] })} />
            <textarea value={entry.body} aria-label="Request body" onChange={e => onChange({ body: e.target.value })}
              placeholder={entry.bodyFormat === 'text' ? 'Plain text' : '{"id": "{{run_id}}"}'} />
          </div>
        </details>
        <div className="hb-line hb-status">
          <div className="hb-code">
            <label>Expected status
              <input inputMode="numeric" placeholder="Any" value={entry.expectedStatus}
                onChange={e => onChange({ expectedStatus: e.target.value })} />
            </label>
            <Dropdown aria-label="Choose status code" value={entry.expectedStatus}
              options={[{ value: '', label: 'Any status' }, ...STATUS_CODES]}
              onChange={expectedStatus => onChange({ expectedStatus })} />
          </div>
          <button onClick={() => onChange({ assertions: [...assertions, { type: 'jsonpath', selector: '', predicate: '==', value: '' }] })}>
            <Plus size={14} />Add assertion
          </button>
        </div>
        {assertions.map((a, i) => <AssertionRow key={i} assertion={a}
          onChange={next => onChange({ assertions: assertions.map((old, j) => j === i ? next : old) })}
          onRemove={() => onChange({ assertions: assertions.filter((_, j) => j !== i) })} />)}
        {assertions.some(a => a.type === 'jsonpath' && requiresValue(a)) &&
          <p>For JSONPath, quote numeric strings like <code>"42"</code> to distinguish them from numbers.</p>}
        {issue && <p role="status" className="hb-issue">{issue}</p>}
      </div>
    </section>
  )
}

interface Props {
  routes: TestRoute[]
  defaultDir: string
  existingPaths?: string[]
  initialRoute?: TestRoute
  onSave: (path: string, content: string) => Promise<void>
  onCancel: () => void
  onDirtyChange?: (dirty: boolean) => void
}

export default function NewTestBuilder({ routes, defaultDir, existingPaths, initialRoute, onSave, onCancel, onDirtyChange }: Props) {
  const [name, setName] = useState('')
  const [folder, setFolder] = useState(defaultDir)
  const [first] = useState(() => emptyEntry(initialRoute?.route ?? routes[0]?.route))
  const [entries, setEntries] = useState([first])
  const [source, setSource] = useState<string | null>(null)
  const [preview, setPreview] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const form = useRef<HTMLFieldSetElement>(null)
  const raw = source !== null
  const generated = previewHurl(entries)
  const content = source ?? generated
  const path = testPath(folder, name)
  const duplicate = existingPaths?.some(p => p.replace(/\\/g, '/').toLowerCase() === path.toLowerCase())
  const pathIssue = duplicate ? 'That test already exists.' : name.trim() && !path ? 'Choose a file name and a project-relative folder.' : ''
  const formIssue = content === generated && entries.map(requestProblem).find(Boolean)
  const invalid = !content.trim() || !!formIssue
  const dirty = !!name || folder !== defaultDir || content !== generated || JSON.stringify(entries) !== JSON.stringify([first])
  useEffect(() => { onDirtyChange?.(dirty) }, [dirty, onDirtyChange])

  async function save() {
    if (saving || !path || pathIssue || invalid) return
    setSaving(true)
    setError('')
    try {
      await onSave(path, source ?? generateHurl(entries))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save this test.')
    } finally { setSaving(false) }
  }

  function switchMode() {
    if (raw && source !== generated && !confirm('Discard manual Hurl edits and return to the form?')) return
    setSource(raw ? null : generated)
    setPreview(false)
    setError('')
  }

  function addRequest() {
    setEntries([...entries, emptyEntry(routes[0]?.route)])
    requestAnimationFrame(() => form.current?.querySelectorAll<HTMLInputElement>('.hb-endpoint input').item(entries.length)?.focus())
  }

  return (
    <div className="hurl-builder" spellCheck={false} data-mode={raw ? 'source' : preview ? 'preview' : 'guided'} onKeyDownCapture={e => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        e.stopPropagation()
        if (!e.repeat) void save()
      }
    }}>
      <header className="hb-title">
        <h2><FlaskConical size={17} /> New test</h2>
        <button className="btn-secondary" disabled={saving} onClick={onCancel}>Cancel</button>
        <button className="btn-primary" onClick={save} disabled={!path || !!pathIssue || invalid || saving} aria-keyshortcuts="Control+S Meta+S">
          <Save size={14} />{saving ? 'Saving…' : 'Save test'}
        </button>
      </header>
      <div className="hb-file">
        <label>Folder<input placeholder="tests" disabled={saving} value={folder} onChange={e => setFolder(e.target.value)} /></label>
        <label>File name<input autoFocus placeholder="checkout-flow" disabled={saving} value={name} onChange={e => setName(e.target.value)} /></label>
        <div className="hb-actions">
          {!raw && <button className="btn-secondary hb-toggle" onClick={() => setPreview(!preview)}>{preview ? 'Form' : 'Preview'}</button>}
          <button disabled={saving} className="btn-secondary" onClick={switchMode}><CodeXml size={14} />{raw ? 'Back to form' : 'Edit Hurl'}</button>
        </div>
      </div>
      {(error || pathIssue) && <p role="alert" className="hb-error">{error || pathIssue}</p>}
      {raw && formIssue && <p role="status" className="hb-error">{formIssue}</p>}
      <div className="hb-workspace">
        {!raw && (
          <fieldset ref={form} disabled={saving} className="hb-form">
            {entries.map((entry, i) => <RequestCard key={i} entry={entry} index={i} routes={routes}
              onChange={patch => setEntries(entries.map((old, j) => i === j ? { ...old, ...patch } : old))}
              onRemove={entries.length > 1 ? () => {
                if (confirm('Remove request ' + (i + 1) + ' from this test?')) setEntries(entries.filter((_, j) => i !== j))
              } : undefined} />)}
            <button className="hb-chain" onClick={addRequest}><Plus size={15} /> Chain another request</button>
          </fieldset>
        )}
        <section className="hb-source">
          <header><h3>{raw ? 'Hurl source' : 'Live preview'}</h3>
            <CopyButton text={content} label="Copy Hurl" />
          </header>
          <HurlEditor key={raw ? 'source' : 'preview'} value={content} readOnly={!raw || saving} onChange={raw ? setSource : undefined} />
          <footer>
            <p><code>{'{{base_url}}'}</code> uses the app address. <code>{'{{run_id}}'}</code> gives each run a fresh ID.</p>
            <p><code>{'traceparent: {{traceparent}}'}</code> links each request to the run trace.</p>
          </footer>
        </section>
      </div>
      <footer className="hb-footer">
        <span>{path || 'Name your test to save a .hurl file'}</span>
        {!raw && <span>{entries.length} {entries.length === 1 ? 'request' : 'requests'}</span>}
      </footer>
    </div>
  )
}
