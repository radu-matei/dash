import { PageTitle } from '../Workspace'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useBlocker, useNavigate, useSearchParams } from 'react-router-dom'
import { AlertCircle, ArrowLeft, Braces, FlaskConical, Lock, Plus, RefreshCw, X } from 'lucide-react'
import { useAppStore } from '../../store/appContext'
import { useTestRuns } from '../../store/testRunContext'
import { getHurlTests, saveHurlFile, type HurlTestListResponse } from '../../api/client'
import NewTestBuilder from './NewTestBuilder'
import TestDashboard, { EmptySuite, Progress } from './TestDashboard'
import TestWorkspace from './TestWorkspace'
import TestFileSidebar from './TestFileSidebar'
import TestVariables from './TestVariables'
import { httpRoutes } from './types'
import { testLink, type Filter } from './suite'
import './tests.css'

export default function HttpTesting() {
  const { app } = useAppStore()
  const { runs, variables, running, batch } = useTestRuns()
  const [params, setParams] = useSearchParams()
  const navigate = useNavigate()
  const [list, setList] = useState<HurlTestListResponse>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [query, setQuery] = useState('')
  const [variablesFor, setVariablesFor] = useState<string[]>()
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const saved = useRef(false)
  const generation = useRef(0)
  const [reload, setReload] = useState(0)
  const canEdit = !!app?.allowMutations
  const creating = params.has('new') && canEdit
  const path = creating ? null : params.get('file')
  const route = params.get('route')
  const routes = useMemo(() => httpRoutes(app?.triggers ?? []), [app?.triggers])

  // Handle sidebar links, palette actions and browser history in one place.
  const blocker = useBlocker(({ currentLocation, nextLocation }) => {
    if (saved.current || (!dirty && !saving)) return false
    if (currentLocation.pathname !== nextLocation.pathname) return true
    if (creating) return currentLocation.search !== nextLocation.search
    // Changing the selected run leaves this file and its draft mounted.
    const next = new URLSearchParams(nextLocation.search)
    return path !== next.get('file') || next.has('new')
  })
  useEffect(() => {
    if (blocker.state !== 'blocked') return
    if (!saving && (!dirty || window.confirm('Discard unsaved test changes?'))) blocker.proceed()
    else blocker.reset()
  }, [blocker, dirty, saving])
  useEffect(() => {
    if (!dirty) return
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])
  useEffect(() => {
    setDirty(false)
    setVariablesFor(undefined)
    saved.current = false
  }, [path, creating])

  const refresh = useCallback(async () => {
    const current = ++generation.current
    setLoading(true)
    try {
      const result = await getHurlTests()
      if (current === generation.current) { setList(result); setError('') }
    } catch (e) {
      if (current === generation.current) setError((e as Error).message)
    } finally {
      if (current === generation.current) setLoading(false)
    }
  }, [])

  const busy = !!running
  useEffect(() => {
    if (!busy || !list) void refresh()
    // A disconnected Hurl process may still be publishing its stopped status.
    if (!busy && batch?.stopped) {
      const timer = setTimeout(refresh, 600)
      return () => clearTimeout(timer)
    }
  }, [busy, batch?.stopped, refresh])

  const files = useMemo(() => {
    const latest = new Map(runs.map(r => [r.result.file, r.result] as const).reverse())
    return (list?.files ?? []).map(f => {
      const local = latest.get(f.path)
      return local && (!f.lastRun || local.endTimeMs >= f.lastRun.endTimeMs) ? { ...f, lastRun: local } : f
    })
  }, [list, runs])
  const file = files.find(f => f.path === path)

  async function create(name: string, content: string) {
    setSaving(true)
    try {
      const result = await saveHurlFile(name, content, { createOnly: true })
      await refresh()
      saved.current = true
      setDirty(false)
      navigate(testLink(result.path), { replace: true })
    } finally { setSaving(false) }
  }
  function reloadTests() {
    if (dirty && !window.confirm('Discard unsaved changes and reload from disk?')) return
    setDirty(false)
    setReload(n => n + 1)
    void refresh()
  }
  const newTest = (route?: string) => setParams(route ? { new: '1', route } : { new: '1' })

  return <section className="workspace http-page">
    {!creating && <header className="workspace-header">
      <PageTitle icon={FlaskConical}>HTTP Tests</PageTitle>
      {app?.listenAddr && <code className="test-address" title="Default base_url">{app.listenAddr.replace(/^https?:\/\//, '')}</code>}
      <div className="workspace-actions">
        {!canEdit && <span className="test-locked" title="Use --allow-edits to edit test files. Existing tests can still run."><Lock size={12} />Files locked</span>}
        <button className="btn-secondary btn-icon" title={path ? 'Reload from disk' : 'Refresh tests'} aria-label="Refresh tests"
          disabled={loading || saving} onClick={reloadTests}><RefreshCw size={15} className={loading ? 'animate-spin' : ''} /></button>
        <button className="btn-secondary" aria-label="Test variables" onClick={() => setVariablesFor([])}>
          <Braces size={15} /><span>Variables</span>{variables.length > 0 && <span>{variables.length}</span>}
        </button>
        {canEdit && <button className="btn-primary" onClick={() => newTest()}><Plus size={14} />New test</button>}
      </div>
    </header>}
    {error && <div role="alert" className="test-warning"><AlertCircle size={15} />{error}
      <button className="btn-ghost btn-icon ml-auto" aria-label="Dismiss error" onClick={() => setError('')}><X size={14} /></button></div>}
    {list && !list.hurlInstalled && <p className="test-warning"><AlertCircle size={15} />
      <span>Install <a href="https://hurl.dev/docs/installation.html" className="underline" target="_blank" rel="noreferrer">Hurl</a> to run HTTP tests, then refresh.</span></p>}
    <div className="workspace-card">
      <Progress />
      {!list || !app ? <p role="status" className="m-auto p-5 text-sm text-slate-600">{error ? 'Tests unavailable' : 'Loading tests…'}</p> :
        creating ? <NewTestBuilder routes={routes} defaultDir={list.defaultDir || 'tests'} initialRoute={routes.find(r => r.route === route)}
          onDirtyChange={setDirty} existingPaths={files.map(f => f.path)} onSave={create} onCancel={() => setParams({})} /> :
        path ? <>
          <div className="test-breadcrumb">
            <Link to="/tests"><ArrowLeft size={14} />All tests</Link><span className="truncate" title={path}>
              <span className="test-directory">{path.slice(0, path.lastIndexOf('/') + 1)}</span>{path.slice(path.lastIndexOf('/') + 1)}
            </span>
            {dirty && <span className="text-amber-700">Unsaved</span>}
          </div>
          {file || dirty ? <div className="test-workspace">
            <TestFileSidebar files={files} selectedPath={path} />
            <TestWorkspace key={JSON.stringify([path, reload])} file={file ?? {path, name:path, dir:'.'}}
              pinned={params.get('run')} canEdit={canEdit} installed={list.hurlInstalled}
              onDirty={setDirty} onSaving={setSaving} onVariables={setVariablesFor} onSaved={refresh} />
          </div> :
            <div className="test-center"><strong>Test file unavailable</strong><Link to="/tests" className="btn-secondary">Back to tests</Link></div>}
        </> : !files.length ? <EmptySuite canEdit={canEdit} onNew={newTest} routes={routes} /> :
        <TestDashboard files={files} installed={list.hurlInstalled} filter={filter} setFilter={setFilter} query={query} setQuery={setQuery} />}
    </div>
    {variablesFor && <TestVariables keys={variablesFor} onClose={() => setVariablesFor(undefined)} />}
  </section>
}
