/**
 * Shared app store — polls /api/app at an adaptive rate.
 *
 * While the app is still starting or has no detected listen address (i.e. Spin
 * hasn't printed its "Serving http://..." line yet), we poll every 2 s so the
 * sidebar link appears as soon as possible. Once the app is running and the
 * address is known we slow down to every 10 s — enough to catch restarts
 * without hammering the server.
 *
 * refresh() forces an immediate re-fetch (used by mutation flows).
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { TrafficWindow } from '../components/overview/activity'
import { browserAppUrl } from './appUrl'
import { manifestColors } from '../componentColors'
import { getApp, type AppInfo } from '../api/client'

const POLL_ACTIVE = 750   // ms — during restart/build cycles
const POLL_FAST   = 2_000 // ms — while starting / no listenAddr
const POLL_SLOW   = 10_000 // ms — once running and address is known

interface AppContextValue {
  app: AppInfo | null
  appUrl?: string
  colors: Map<string, string>
  // Keep the traffic window across navigation to HTTP Tests. No span data
  // is persisted to storage or shared with other tabs.
  trafficWindow: TrafficWindow | null
  setTrafficWindow: (window: TrafficWindow | null) => void
  refresh: () => void
  /** Signal that Spin is restarting — clears listenAddr and fast-polls until it's back. */
  notifyRestart: () => void
  /** Signal that a build is running before restart. */
  notifyBuilding: () => void
}

const AppCtx = createContext<AppContextValue>({ app: null, colors: new Map(), trafficWindow: null, setTrafficWindow: () => {}, refresh: () => {}, notifyRestart: () => {}, notifyBuilding: () => {} })

export function AppProvider({ children }: { children: ReactNode }) {
  const [app, setApp] = useState<AppInfo | null>(null)
  const [trafficWindow, setTrafficWindow] = useState<TrafficWindow | null>(null)
  const [tick, setTick] = useState(0)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const overrideRef = useRef<{ status: 'restarting' | 'building'; notBefore: number } | null>(null)

  useEffect(() => {
    let active = true
    const ctrl = new AbortController()

    const fetchNow = () => {
      getApp(ctrl.signal)
        .then(info => {
          if (!active) return

          const ov = overrideRef.current

          if (ov) {
            const holdExpired = Date.now() >= ov.notBefore
            if (holdExpired || info.status === 'building') {
              overrideRef.current = null
              setApp(info)
            } else {
              const displayStatus = ov.status === 'building' && info.status === 'starting'
                ? 'restarting' as const
                : ov.status
              setApp({ ...info, status: displayStatus })
            }
          } else {
            setApp(info)
          }

          const isActive = !!overrideRef.current || info.status !== 'running'
          const settled = !isActive && !!info.listenAddr
          timerRef.current = setTimeout(fetchNow, isActive ? POLL_ACTIVE : settled ? POLL_SLOW : POLL_FAST)
        })
        .catch(() => {
          if (!active) return
          timerRef.current = setTimeout(fetchNow, POLL_FAST)
        })
    }

    fetchNow()

    return () => {
      active = false
      ctrl.abort()
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [tick])

  const refresh = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current)
    setTick(t => t + 1)
  }, [])

  const notifyRestart = useCallback(() => {
    overrideRef.current = { status: 'restarting', notBefore: Date.now() + 4_000 }
    setApp(prev => prev ? { ...prev, status: 'restarting' } : prev)
    if (timerRef.current) clearTimeout(timerRef.current)
    setTick(t => t + 1)
  }, [])

  const notifyBuilding = useCallback(() => {
    overrideRef.current = { status: 'building', notBefore: Date.now() + 4_000 }
    setApp(prev => prev ? { ...prev, status: 'building' } : prev)
    if (timerRef.current) clearTimeout(timerRef.current)
    setTick(t => t + 1)
  }, [])

  const colors = useMemo(() => manifestColors(app?.components ?? []), [app?.components])
  const display = app?.listenAddr && app.status !== 'running' ? { ...app, listenAddr: undefined } : app
  const appUrl = browserAppUrl(display?.listenAddr, window.location.hostname)
  return <AppCtx.Provider value={{ app: display, appUrl, colors, trafficWindow, setTrafficWindow, refresh, notifyRestart, notifyBuilding }}>{children}</AppCtx.Provider>
}

export const useAppStore = () => useContext(AppCtx)
