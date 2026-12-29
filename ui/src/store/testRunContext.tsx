import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { runHurlTest, type HurlTestFile } from '../api/client'
import { useAppStore } from './appContext'
import { rememberRun, sensitive, type TestRun, type TestVariable } from '../components/http-testing/suite'

export interface Batch {
  paths: string[]
  completed: number
  passed: number
  failed: number
  errors: { file: string; message: string }[]
  stopped: boolean
}

function useRunner() {
  const { app } = useAppStore()
  const [runs, setRuns] = useState<TestRun[]>([])
  const [variables, updateVariables] = useState<TestVariable[]>([])
  const [batch, setBatch] = useState<Batch>()
  const active = useRef<AbortController>()
  const key = app?.name ? 'dash:hurl:' + app.name : undefined
  useEffect(() => {
    if (!key) return
    try {
      const items = JSON.parse(sessionStorage.getItem(key) ?? '[]')
      if (Array.isArray(items)) updateVariables(items.filter(v => typeof v?.key === 'string' && typeof v.value === 'string'))
    } catch { /* session storage is optional */ }
  }, [key])

  function setVariables(items: TestVariable[]) {
    updateVariables(items)
    if (key) {
      try {
        sessionStorage.setItem(key, JSON.stringify(items.filter(v => !sensitive(v, app?.overviewVariables ?? []))))
      } catch { /* memory-only fallback */ }
    }
  }

  // This queue lives above the router. Looking at a trace or a file while
  // a suite runs should neither reset its progress nor start a second suite.
  const run = useCallback(async (files: HurlTestFile[], original?: string) => {
    if (!files.length || active.current) return
    const paths = files.map(file => file.path)
    const controller = new AbortController()
    active.current = controller
    const vars = Object.fromEntries(variables.map(v => [v.key, v.value]))
    const state: Batch = { paths, completed: 0, passed: 0, failed: 0, errors: [], stopped: false }
    setBatch({ ...state })
    try {
      for (const { path: file, lastRun } of files) {
        if (controller.signal.aborted) break
        try {
          const result = await runHurlTest(file, vars, controller.signal, original)
          if (controller.signal.aborted) break
          const privateValues = variables.filter(v => sensitive(v, app?.overviewVariables ?? []))
          setRuns(previous => rememberRun(previous, { result, variables: privateValues }, lastRun))
          if (result.success) state.passed++
          else state.failed++
        } catch (e) {
          if (controller.signal.aborted) break
          state.errors = [...state.errors, { file, message: (e as Error).message }]
        }
        state.completed++
        setBatch({ ...state })
      }
    } finally {
      active.current = undefined
      setBatch({ ...state, stopped: controller.signal.aborted })
    }
  }, [variables, app?.overviewVariables])

  const running = batch && !batch.stopped && batch.completed < batch.paths.length ? batch.paths[batch.completed] : undefined
  return { runs, variables, setVariables, run, running, batch,
    stop: () => active.current?.abort(),
    dismiss: () => { if (!active.current) setBatch(undefined) },
  }
}

const Ctx = createContext<ReturnType<typeof useRunner> | null>(null)

export function TestRunProvider({ children }: { children: ReactNode }) {
  const store = useRunner()
  return <Ctx.Provider value={store}>{children}</Ctx.Provider>
}

export const useTestRuns = () => useContext(Ctx)!
