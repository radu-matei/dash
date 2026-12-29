import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { CodeXml, Columns2, History, ListChecks, Play, Save } from 'lucide-react'
import { getHurlFile, saveHurlFile, type HurlTestFile } from '../../api/client'
import { useTestRuns } from '../../store/testRunContext'
import CopyButton from '../CopyButton'
import Dropdown from '../Dropdown'
import HurlEditor from './HurlEditor'
import RunOutput from './RunOutput'
import { references, relatedLink, requestInfo, runKey, testLink, type TestRun } from './suite'

interface Props {
  file: HurlTestFile
  installed: boolean
  canEdit: boolean
  pinned: string | null
  onDirty: (dirty: boolean) => void
  onSaving: (saving: boolean) => void
  onVariables: (keys: string[]) => void
  onSaved: () => void
}

const views = [['source', 'Source', CodeXml], ['result', 'Result', ListChecks], ['both', 'Split', Columns2]] as const
type View = typeof views[number][0]

export default function TestWorkspace({ file, installed, canEdit, pinned, onDirty, onSaving, onVariables, onSaved }: Props) {
  const navigate = useNavigate()
  const { runs, variables, run, running } = useTestRuns()
  const [original, setOriginal] = useState<string>()
  const [source, setSource] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [view, setView] = useState<View>(file.lastRun ? 'result' : 'source')
  const [goToLine, setGoToLine] = useState<{line: number}>()
  const [width, setWidth] = useState(43)
  const split = useRef<HTMLDivElement>(null)
  const path = file.path
  const dirty = original !== undefined && original !== source
  const active = running === path
  const history = useMemo(() => {
    const history: TestRun[] = runs.filter(r => r.result.file === path)
    const last = file.lastRun
    if (last && !history.some(h => runKey(h.result) === runKey(last))) {
      history.push({ result: last, variables: [] })
      history.sort((a, b) => b.result.endTimeMs - a.result.endTimeMs)
    }
    return history
  }, [path, file.lastRun, runs])
  const displayed = history.find(h => runKey(h.result) === pinned) ?? history[0]
  const result = displayed?.result
  const info = useMemo(() => requestInfo(source), [source])
  const keys = useMemo(() => references(source), [source])
  const missing = keys.filter(k => !variables.some(v => v.key === k))
  const canRun = installed && !running && !saving && original !== undefined && (!dirty || canEdit)
  const canSave = canEdit && !saving && !running && dirty

  useEffect(() => {
    let current = true
    getHurlFile(path).then(data => {
      if (!current) return
      setSource(data.content ?? '')
      setOriginal(data.content ?? '')
    }).catch(e => { if (current) setError(e.message) })
    return () => { current = false }
  }, [path])
  useEffect(() => { onDirty(dirty) }, [dirty, onDirty])

  async function save() {
    if (!canSave) return false
    setSaving(true)
    onSaving(true)
    setError('')
    try {
      await saveHurlFile(path, source, { original })
      setOriginal(source)
      onSaved()
      return true
    } catch (e) {
      setError((e as Error).message)
      return false
    } finally { setSaving(false); onSaving(false) }
  }
  async function execute() {
    if (!canRun || (dirty && !await save())) return
    setError('')
    if (pinned) navigate(testLink(path), { replace: true })
    if (view !== 'both') setView('result')
    await run([file], source)
  }

  useEffect(() => {
    function shortcuts(e: KeyboardEvent) {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || document.querySelector('dialog[open], [role=dialog]')) return
      if (e.key !== 'Enter' && e.key.toLowerCase() !== 's') return
      e.preventDefault()
      e.stopPropagation()
      if (e.repeat) return
      if (e.key === 'Enter') void execute()
      else void save()
    }
    window.addEventListener('keydown', shortcuts, true)
    return () => window.removeEventListener('keydown', shortcuts, true)
  })

  return (
    <div className="test-main">
      <header className="test-file-tools">
        <div className="tab-group" role="group" aria-label="Test view">
          {views.map(([key, title, Icon]) => <button key={key} aria-pressed={view === key} className={view === key ? 'tab tab-active' : 'tab'}
            disabled={key !== 'source' && !result && !active} onClick={() => setView(key)}><Icon size={14} />{title}</button>)}
        </div>
        <div className="flex items-center gap-2 ml-auto">
          {canEdit && <button className="btn-secondary" aria-label="Save test" title="Save test (Ctrl or ⌘ + S)" disabled={!canSave} onClick={save}>
            <Save size={14} /><span>{saving ? 'Saving…' : 'Save'}</span></button>}
          <button className="btn-primary" title="Run test (Ctrl or ⌘ + Enter)" onClick={execute} disabled={!canRun}>
            <Play size={14} />{active ? 'Running…' : dirty ? 'Save & run' : 'Run'}
          </button>
        </div>
      </header>
      {error && <p role="alert" className="test-warning">{error}</p>}
      <div className="test-panes" data-view={view} ref={split} style={{'--split': width + '%'} as React.CSSProperties}>
        <div className="test-source">
          {original === undefined ? !error && <p role="status" className="m-auto">Opening test…</p> : <>
            <header className="test-source-info">
              <span>{info.count} request{info.count === 1 ? '' : 's'}</span>
              {info.traced < info.count && <span className="text-amber-800">{info.count - info.traced} without trace context</span>}
              {keys.length > 0 && <button className="ml-auto" onClick={() => onVariables(keys)}>
                {missing.length ? missing.length + ' unset' : keys.length + ' variables'} →
              </button>}
            </header>
            {info.traced < info.count && <div className="test-trace-hint">
              <span>Add to each request for trace links</span>
              <code>{'traceparent: {{traceparent}}'}</code>
              <CopyButton text="traceparent: {{traceparent}}" label="Copy trace header" />
            </div>}
            <HurlEditor key={path} value={source} onChange={setSource} readOnly={!canEdit || saving || !!running} goToLine={goToLine} />
          </>}
        </div>
        {view === 'both' && <div className="test-divider" role="separator" aria-label="Resize source" tabIndex={0}
          aria-orientation="vertical" aria-valuenow={Math.round(width)} aria-valuemin={28} aria-valuemax={65}
          onPointerDown={e => { e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId) }}
          onPointerMove={e => {
            if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
            const box = split.current!.getBoundingClientRect()
            const vertical = getComputedStyle(split.current!).flexDirection === 'column'
            const fraction = vertical ? (e.clientY - box.top) / box.height : (e.clientX - box.left) / box.width
            setWidth(Math.min(65, Math.max(28, fraction * 100)))
          }} onKeyDown={e => {
            if (!e.key.startsWith('Arrow')) return
            e.preventDefault()
            setWidth(Math.min(65, Math.max(28, width + (['ArrowLeft', 'ArrowUp'].includes(e.key) ? -3 : 3))))
          }} />}
        <div className="test-result">
          {active ? <p className="m-auto p-5 text-sm" role="status">Waiting for Hurl…</p> : result ? <>
            <div className="test-history">
              <History size={14} />
              <Dropdown aria-label="Run history" value={runKey(result)}
                onChange={value => navigate(testLink(path, value), { replace: true })}
                options={history.map(({ result: r }, index) => {
                  const when = new Date(r.endTimeMs).toLocaleString()
                  const status = r.cancelled ? 'Stopped' : r.success ? 'Passed' : 'Failed'
                  return { value: runKey(r), label: `${index === 0 ? 'Latest · ' : ''}${when} · ${status}` }
                })} />
              {pinned && pinned !== runKey(result) ? <span>Requested run unavailable</span> :
                (dirty || (file.modifiedAtMs ?? 0) > result.startTimeMs) && <span>Source changed since run</span>}
            </div>
            <RunOutput key={runKey(result)} result={result} variables={displayed.variables}
              onGoToLine={line => { if (view !== 'both') setView('source'); setGoToLine({ line }) }}
              onViewTraces={() => navigate(relatedLink('traces', result))}
              onViewLogs={() => navigate(relatedLink('logs', result))} />
          </> : <p className="m-auto p-5 text-sm">No result for this file yet.</p>}
        </div>
      </div>
    </div>
  )
}
