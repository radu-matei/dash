const BASE = ''

async function get<T>(path: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`${BASE}${path}`, signal ? { signal } : undefined)
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: res.statusText }))
    throw new Error(body.error ?? res.statusText)
  }
  return res.json()
}

async function post<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await res.json().catch(() => ({ error: res.statusText }))
  if (!res.ok) throw new Error((data as { error?: string }).error ?? res.statusText)
  return data as T
}

// ── Status ────────────────────────────────────────────────────────────────────

export type SpinStatus = 'starting' | 'running' | 'stopped' | 'error' | 'building' | 'restarting'

export interface AppStatus {
  status: SpinStatus
  error: string
}

export const getStatus = () => get<AppStatus>('/api/status')

// ── App structure ─────────────────────────────────────────────────────────────

export interface TriggerInfo {
  type: string
  route?: string
  channel?: string
  address?: string
  component: string
  /** True when route = { private = true } — internal-only, no public endpoint. */
  private?: boolean
}

export interface FileMount {
  source: string
  destination?: string
}

export interface BuildInfo {
  command?: string
  workdir?: string
  watch?: string[]
}

export interface TargetEnvironment {
  kind: 'catalogue' | 'url' | 'path'
  value: string
  source: 'local' | 'cache' | 'snapshot' | 'remote' | 'missing' | 'unreadable' | 'skipped'
  revision?: string
  definition?: {
    triggers: { type: string; worlds: string[]; capabilities?: string[] }[]
    defaultWorlds?: string[]
    defaultCapabilities?: string[]
    configuration?: {
      keyValueStores?: string[]
      sqliteDatabases?: string[]
      aiModels?: string[]
    }
    name?: string
    version?: string
  }
}

export interface ComponentDependency {
  name: string
  path?: string
  component?: string
  url?: string
  digest?: string
  registry?: string
  package?: string
  version?: string
  export?: string
  inheritAll?: boolean
  inherit?: string[]
}

export interface ComponentInfo {
  sourcePackage?: string
  sourceVersion?: string
  sourceRegistry?: string
  dependencies?: ComponentDependency[]
  targets?: TargetEnvironment[]
  id: string
  source: string
  sourceDigest?: string
  sourceSize?: number
  allowedOutboundHosts?: string[]
  keyValueStores?: string[]
  sqliteDatabases?: string[]
  aiModels?: string[]
  variables?: Record<string, string>
  files?: FileMount[]
  build?: BuildInfo
  triggers?: TriggerInfo[]
}

export interface SpinRuntime {
  version?: string
  reuse?: string
  concurrent?: string
  idleTimeout?: string
  requestTimeout?: string
}

export interface AppInfo {
  manifest?: string
  runtime?: SpinRuntime
  targets?: TargetEnvironment[]
  name: string
  description: string
  status: SpinStatus
  error: string
  components: ComponentInfo[]
  triggers: TriggerInfo[]
  varCount: number
  /** Keys of all variables declared in [variables] in spin.toml. */
  variableKeys: string[]
  /** Only declared variables. Secret values are omitted by the server. */
  overviewVariables?: OverviewVariable[]
  listenAddr?: string
  /** True only when the dashboard was started with --allow-edits. */
  allowMutations: boolean
  /** True when the app has KV stores and the explorer component was injected. */
  hasKV: boolean
}

export async function getApp(signal?: AbortSignal): Promise<AppInfo> {
  const app = await get<AppInfo>('/api/app', signal)
  // A Go nil slice encodes as null for an app without triggers or variables.
  return { ...app, components: app.components ?? [], triggers: app.triggers ?? [], variableKeys: app.variableKeys ?? [] }
}

// ── Logs ──────────────────────────────────────────────────────────────────────

export interface LogLine {
  stream: 'stdout' | 'stderr' | 'system' | 'component'
  /** set when stream === 'component' */
  component?: string
  /** 'stdout' | 'stderr' when stream === 'component' */
  subStream?: string
  line: string
  timestampMs?: number
  traceId?: string
  spanId?: string
  /** injected by the log store — ms since epoch when the line arrived */
  receivedAt?: number
}

export function subscribeToLogs(
  onMessage: (line: LogLine) => void,
  onError?: (e: Event) => void,
): EventSource {
  const es = new EventSource('/api/logs')
  es.onmessage = (e) => {
    try { onMessage(JSON.parse(e.data) as LogLine) } catch { /* ignore */ }
  }
  if (onError) es.onerror = onError
  return es
}

// ── Traces ────────────────────────────────────────────────────────────────────

export interface Span {
  /** OTLP instrumentation scope name, if supplied by the exporter. */
  scope?: string
  kind?: 'internal' | 'server' | 'client' | 'producer' | 'consumer'
  traceId: string
  spanId: string
  parentId?: string
  name: string
  component?: string
  startTime: string
  durationMs: number
  status: 'OK' | 'ERROR'
  attrs?: Record<string, string>
  events?: SpanEvent[]
  /** true when the span arrived without a plausible start timestamp and
   *  startTime was substituted with the receiver's arrival time */
  timeEstimated?: boolean
}

export interface MetricPoint {
  timestamp: string
  /** Number of observations behind a histogram mean. */
  count?: number
  value: number
  attrs?: Record<string, string>
}

export async function getTraces(signal?: AbortSignal): Promise<Span[]> {
  const spans = await get<Array<Span & { durationNs?: number }>>('/api/traces', signal)
  // Older receivers and synthetic spans report only whole milliseconds.
  for (const span of spans ?? []) {
    if (span.durationNs != null) span.durationMs = span.durationNs / 1_000_000
  }
  return spans ?? []
}

// ── Variables ─────────────────────────────────────────────────────────────────

export type OverviewVariable = Pick<VarEntry, 'key' | 'source' | 'secret'> & { value?: string }

export interface VarEntry {
  key: string
  value: string
  source: 'spin.toml' | '.env' | 'SPIN_VARIABLE' | '--variable'
  secret: boolean
  declared: boolean
}

export const getVars = (signal?: AbortSignal) => get<VarEntry[]>('/api/vars', signal)

// ── OTel metrics ──────────────────────────────────────────────────────────────

export interface SpanEvent {
  timeMs: number
  name: string
  attrs?: Record<string, string>
}

export interface HistogramBuckets {
  boundaries: number[]
  counts: number[]
  sum: number
  count: number
}

export interface MetricSeries {
  name: string
  description: string
  unit: string
  kind: 'counter' | 'gauge' | 'histogram'
  points: MetricPoint[]
  buckets?: HistogramBuckets
}

export interface SizeBreakdown {
  wasmBytes: number
  wasmCount: number
  fileBytes: number
  fileCount: number
  incomplete: boolean
  sharedBytes: number
  largestFiles?: { name: string; bytes: number; components: string[] }[]
}

export interface SizeBinary {
  name: string
  bytes: number
  uses: { component: string; dependency?: string }[]
}

export interface AppSize extends SizeBreakdown {
  components?: (SizeBreakdown & { component: string })[]
  binaries?: SizeBinary[]
  unavailable?: { component: string; source: string; reason: string }[]
}

export const getAppSize = (signal?: AbortSignal) => get<AppSize>('/api/app-size', signal)
export const getOtelMetrics = (signal?: AbortSignal) => get<Record<string, MetricSeries>>('/api/otel-metrics', signal)

// ── Mutations ─────────────────────────────────────────────────────────────────

export interface MutationResult {
  message: string
}

// ── Templates ─────────────────────────────────────────────────────────────────

export interface TemplateParam {
  id: string
  prompt: string
  default?: string
  pattern?: string
  allowed_values?: string[]
  /** True for the special "http-path" parameter — the UI shows the
   *  route input + private-endpoint toggle instead of a plain text field. */
  is_http_path?: boolean
}

export interface TemplateInfo {
  id: string
  description: string
  parameters: TemplateParam[]
}

/** Fetch all installed Spin templates with their parameter definitions.
 *  Returns an empty array if the templates directory cannot be found. */
export const fetchTemplates = () => get<TemplateInfo[]>('/api/templates')

/** Run `spin add -t template name --value key=value …` in the app directory.
 *  `values` maps template parameter IDs to their values.
 *  Pass `privateEndpoint = true` for the `http-path` parameter to generate
 *  `route = { private = true }` instead of a public route. */
export const addComponent = (
  template: string,
  name: string,
  values: Record<string, string>,
  privateEndpoint?: boolean,
) =>
  post<MutationResult>('/api/add-component', {
    template,
    name,
    values,
    ...(privateEndpoint ? { private: true } : {}),
  })

/** Add a new variable to [variables] in spin.toml and wire it to the given
 *  components via [component.<id>.variables]. Restarts Spin on success. */
export const addVariable = (
  name: string,
  defaultValue: string,
  required: boolean,
  secret: boolean,
  componentIds: string[],
) => post<MutationResult>('/api/add-variable', { name, defaultValue, required, secret, componentIds })

/** Add a service binding to a component in spin.toml and restart Spin.
 *  type: 'kv' | 'sqlite' | 'ai' | 'outbound-host' */
export const addBinding = (
  componentId: string,
  type: 'kv' | 'sqlite' | 'ai' | 'outbound-host',
  storeName: string,
) => post<MutationResult>('/api/add-binding', { componentId, type, storeName })

/** Wire an existing [variables] entry to a component's [component.<id>.variables]. */
export const addComponentVariable = (componentId: string, varName: string) =>
  post<MutationResult>('/api/add-component-variable', { componentId, varName })

/** Remove a KV or SQLite binding from a component in spin.toml. */
export const removeBinding = (componentId: string, type: 'kv' | 'sqlite', storeName: string) =>
  post<MutationResult>('/api/remove-binding', { componentId, type, storeName })

/** Restart the Spin child process without touching spin.toml. */
export const restartSpin = () => post<MutationResult>('/api/restart', {})

/** Run `spin build` (streaming to the Logs tab) then restart the Spin process. */
export const buildAndRestart = () => post<MutationResult>('/api/build-restart', {})

// ── Hurl HTTP testing ────────────────────────────────────────────────────────

export interface HurlTestFile {
  modifiedAtMs?: number
  name: string
  path: string
  dir: string
  content?: string
  lastRun?: HurlRunResult
}

export interface HurlTestListResponse {
  files: HurlTestFile[]
  hurlInstalled: boolean
  defaultDir: string
}

export interface HurlRunResult {
  cancelled?: boolean
  success: boolean
  output: string
  durationMs: number
  startTimeMs: number
  endTimeMs: number
  file: string
  exitCode: number
  runId?: string
  traceId?: string
}

export const getHurlTests = () => get<HurlTestListResponse>('/api/hurl-tests')

export const getHurlFile = (path: string) =>
  get<HurlTestFile>(`/api/hurl-file?path=${encodeURIComponent(path)}`)

export const saveHurlFile = (path: string, content: string, options?: { original?: string; createOnly?: boolean }) =>
  post<MutationResult & { path: string }>('/api/hurl-file', { path, content, ...options })

export const runHurlTest = (path: string, variables?: Record<string, string>, signal?: AbortSignal, original?: string) =>
  post<HurlRunResult>('/api/hurl-run', { path, variables, original }, signal)

export const runAllHurlTests = (paths?: string[], variables?: Record<string, string>) =>
  post<{ results: HurlRunResult[] }>('/api/hurl-run-all', { paths, variables })

export const deleteHurlFile = (path: string) =>
  post<MutationResult>('/api/hurl-delete', { path })

// ── SQLite ──────────────────────────────────────────────────────────────────

/** A local SQLite file. */
export interface SQLiteDBInfo {
  /** Relative to the application directory when the file is inside it. */
  path: string
  sizeBytes: number
  modifiedAt: string
}

export interface SQLiteColumnInfo {
  name: string
  /** Declared type ("TEXT", "INTEGER", …); absent for untyped columns. */
  type?: string
  pk?: boolean
  notNull?: boolean
}

export interface SQLiteTableInfo {
  name: string
  /** -1 when the count could not be read. */
  rowCount: number
  columns?: SQLiteColumnInfo[]
  /** One entry per declared REFERENCES constraint. Null if unavailable. */
  foreignKeys?: { table: string; columns: { from: string; to?: string }[] }[] | null
}

export interface SQLiteTablesResponse {
  db: SQLiteDBInfo
  tables: SQLiteTableInfo[]
}

/** Preview of binary data returned by SQLite. */
export interface BlobCellValue {
  $type: 'blob'
  size: number
  /** Hex of the first bytes; see hexTruncated. */
  hex: string
  hexTruncated?: boolean
}

/** SQLite INTEGER outside the range that JavaScript numbers can represent safely. */
export interface IntegerCellValue {
  $type: 'integer'
  value: string
}

export type CellValue = string | number | boolean | null | BlobCellValue | IntegerCellValue

export const isIntegerCell = (v: CellValue): v is IntegerCellValue =>
  typeof v === 'object' && v !== null && v.$type === 'integer' && /^-?(?:0|[1-9]\d*)$/.test(v.value)

export const isBlobCell = (v: unknown): v is BlobCellValue =>
  typeof v === 'object' && v !== null && (v as { $type?: string }).$type === 'blob'

export interface SQLiteQueryResult {
  columns: string[]
  /** SQLite source columns by ordinal. Computed expressions have no source. */
  columnInfo?: { table?: string; column?: string; type?: string }[]
  rows: CellValue[][] | null
  truncated?: boolean
}

/** Local files behind the SQLite labels the app's components declare. */
export const getSQLiteDatabases = (signal?: AbortSignal) =>
  get<Record<string, SQLiteDBInfo>>('/api/sqlite', signal)

export const getSQLiteTables = (label: string) =>
  get<SQLiteTablesResponse>(`/api/sqlite/db?label=${encodeURIComponent(label)}`)

export const querySQLite = (label: string, sql: string, columnInfo = false) =>
  post<SQLiteQueryResult>('/api/sqlite/query', { label, sql, columnInfo, exactIntegers: true })

// ── KV Explorer ──────────────────────────────────────────────────────────────

export interface KVKeysResponse {
  store: string
  keys: string[]
}

/** List all KV store names from the app config. */
export const getKVStores = () => get<string[]>('/api/kv/stores')

/** List all keys in a store. */
export const getKVKeys = (store: string) =>
  get<KVKeysResponse>(`/api/kv/stores/${encodeURIComponent(store)}/keys`)

// A key can be empty or a dot segment, which browsers normalize in paths.
const kvKeyURL = (store: string, key: string) =>
  `/api/kv/stores/${encodeURIComponent(store)}/keys?${new URLSearchParams({ key })}`

/** Get the raw bytes of a key value. Returns an ArrayBuffer for binary safety. */
export async function getKVKeyRaw(store: string, key: string): Promise<ArrayBuffer> {
  const res = await fetch(kvKeyURL(store, key))
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: res.statusText }))
    throw new Error((body as { error?: string }).error ?? res.statusText)
  }
  return res.arrayBuffer()
}

/** Set (upsert) a key-value pair. Value is sent as raw bytes. */
export async function setKVKey(store: string, key: string, value: string | ArrayBuffer): Promise<{ ok: boolean }> {
  const body = typeof value === 'string' ? new TextEncoder().encode(value) : value
  const res = await fetch(kvKeyURL(store, key), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/octet-stream' },
    body,
  })
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }))
    throw new Error((err as { error?: string }).error ?? res.statusText)
  }
  return res.json()
}

/** Delete a key from a store. */
export async function deleteKVKey(store: string, key: string): Promise<{ ok: boolean }> {
  const res = await fetch(kvKeyURL(store, key), {
    method: 'DELETE',
  })
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: res.statusText }))
    throw new Error((body as { error?: string }).error ?? res.statusText)
  }
  return { ok: true }
}
