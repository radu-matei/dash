import { lazy } from 'react'
import { createBrowserRouter, createRoutesFromElements, Navigate, Route, RouterProvider } from 'react-router-dom'
import { AppProvider } from './store/appContext'
import { LogProvider } from './store/logContext'
import { TestRunProvider } from './store/testRunContext'
import { CommandPaletteProvider } from './components/CommandPalette'
import Layout from './components/Layout'
import AppOverview from './components/AppOverview'
const LogViewer = lazy(() => import('./components/LogViewer'))
const TraceViewer = lazy(() => import('./components/traces/TraceViewer'))
const MetricsPage = lazy(() => import('./components/MetricsPage'))
const HttpTesting = lazy(() => import('./components/http-testing'))
const KVExplorer = lazy(() => import('./components/kv/KVExplorer'))
const SQLiteExplorer = lazy(() => import('./components/SQLiteExplorer'))

// A data router lets editors guard history, palette and sidebar navigation alike.
const router = createBrowserRouter(createRoutesFromElements(
  <Route path="/" element={
    <CommandPaletteProvider>
      <Layout />
    </CommandPaletteProvider>
  }>
    <Route index element={<Navigate to="/app" replace />} />
    <Route path="app" element={<AppOverview />} />
    <Route path="logs" element={<LogViewer />} />
    <Route path="traces" element={<TraceViewer />} />
    <Route path="metrics" element={<MetricsPage />} />
    <Route path="kv" element={<KVExplorer />} />
    <Route path="sqlite" element={<SQLiteExplorer />} />
    <Route path="tests" element={<HttpTesting />} />
  </Route>
))

export default function App() {
  return (
    <AppProvider>
      <LogProvider>
        <TestRunProvider>
          <RouterProvider router={router} />
        </TestRunProvider>
      </LogProvider>
    </AppProvider>
  )
}
