import {
  Activity, Database, FlaskConical, KeyRound, LayoutDashboard, ScrollText, TrendingUp,
} from 'lucide-react'

// Keep destinations, names and icons identical in the sidebar and command palette.
export const navigation = [
  { label: 'Application', items: [
    { to: '/app', label: 'Overview', Icon: LayoutDashboard, description: 'Application map, traffic and configuration' },
    { to: '/tests', label: 'HTTP Tests', Icon: FlaskConical, description: 'Run requests and inspect responses' },
  ] },
  { label: 'Observability', items: [
    { to: '/traces', label: 'Traces', Icon: Activity, description: 'Find requests, spans and errors' },
    { to: '/logs', label: 'Logs', Icon: ScrollText, description: 'Live output from Spin and your components' },
    { to: '/metrics', label: 'Metrics', Icon: TrendingUp, description: 'Request rates, latency and resource usage' },
  ] },
  { label: 'Storage', items: [
    { to: '/kv', label: 'KV Explorer', Icon: KeyRound, description: 'Browse key-value stores' },
    { to: '/sqlite', label: 'SQLite', Icon: Database, description: 'Explore tables, relationships and SQL queries' },
  ] },
]
