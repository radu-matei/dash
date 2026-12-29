import { useCallback, useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  ChevronLeft, ChevronRight, Columns3, Database, LockKeyhole,
  Minus, Play, Plus, Table2, Terminal, Workflow, Undo2,
} from 'lucide-react'
import {
  getSQLiteTables, querySQLite,
  type SQLiteDBInfo, type SQLiteQueryResult, type SQLiteTableInfo,
  type SQLiteTablesResponse,
} from '../../api/client'
import CopyButton from '../CopyButton'
import Dropdown from '../Dropdown'
import { SearchField } from '../Workspace'
import SchemaDiagram from './SchemaDiagram'
import DataGrid, { ColumnKeys } from './DataGrid'
import { fmtBytes, gridColumns, resultRows, tableFields } from './gridValues'
import { MIN_TABLE_SCALE, MAX_TABLE_SCALE } from './useTableZoom'
import { tableQuery, type Sort } from './tableQuery'
import './storage.css'

type StorageProps = { label: string; db: SQLiteDBInfo; revision: number }

const tabs = [
  ['rows', 'Rows', Table2], ['schema', 'Schema', Workflow],
] as const
type View = typeof tabs[number][0] | 'sql'

export default function StorageBrowser({ label, db, revision }: StorageProps) {
  const [metadata, setMetadata] = useState<SQLiteTablesResponse>()
  const [error, setError] = useState('')
  const [filter, setFilter] = useState('')
  const [params, setParams] = useSearchParams()
  const view = params.get('view') === 'schema' ? 'schema' : 'rows'
  // Existing SQL links open the inline editor. SQL text stays out of URLs.
  const editor = params.get('view') === 'sql'
  const [submitted, setSubmitted] = useState<{ sql: string }>()
  const [draft, setDraft] = useState<string>()
  useEffect(() => {
    let current = true
    setError('')
    getSQLiteTables(label).then(data => { if (current) setMetadata(data) })
      .catch(e => { if (current) setError(e.message) })
    return () => { current = false }
  }, [label, revision])

  const query = useCallback((statement: string, describe = false) =>
    querySQLite(label, statement, describe), [label])

  const tables = metadata?.tables ?? []
  const current = tables.find(t => t.name === params.get('table')) ?? tables[0]
  const matches = tables.filter(t => t.name.toLowerCase().includes(filter.toLowerCase()))
  function navigate(nextView: View, table?: string) {
    const next = new URLSearchParams(params)
    if (nextView === 'rows') next.delete('view')
    else next.set('view', nextView)
    if (table !== undefined) { next.set('table', table); setFilter('') }
    if (table !== undefined || nextView === 'schema') setSubmitted(undefined)
    setParams(next, { replace: true })
  }
  return <div className="storage-view">
    <header className="db-bar">
      <div className="tab-group" role="group" aria-label="Database view">
        {tabs.map(([key, title, Icon]) => <button key={key} aria-pressed={key === view}
          className={key === view ? 'tab tab-active' : 'tab'} onClick={() => navigate(key)}>
          <Icon size={14} />{title}
        </button>)}
      </div>
      <span className="db-path"><Database size={14} /><code className="truncate" title={db.path}>{db.path}</code>
        <CopyButton text={db.path} label="Copy database path" /></span>
      <span className="db-size">{fmtBytes(db.sizeBytes)}</span>
      <span className="db-lock" title="Queries run on a read-only connection"><LockKeyhole size={12} />Read-only</span>
    </header>
    {error ? <p role="alert" className="db-error">{error}</p> :
      !metadata ? <p role="status" className="m-auto">Loading tables…</p> :
      view === 'schema' ? <SchemaDiagram tables={tables} query={query} onTable={name => navigate('rows', name)} /> :
      <div className="flex flex-1 min-h-0">
        <aside className="storage-rail">
          <h3>Tables <span>{tables.length}</span></h3>
          <SearchField label="Find a table" value={filter} onChange={setFilter} />
          <div className="flex-1 overflow-y-auto mt-2">
            {matches.map(t => <button key={t.name} title={'Browse ' + t.name}
              aria-pressed={!submitted && t === current} onClick={() => navigate('rows', t.name)}>
              <Table2 size={15} /><span className="truncate">{t.name}</span>
              {t.rowCount >= 0 && <small>{t.rowCount.toLocaleString()}</small>}
            </button>)}
            {!matches.length && <p className="text-slate-500 p-2">{filter ? 'No matching tables' : 'No tables'}</p>}
          </div>
        </aside>
        <div className="db-workspace">
          {current && !submitted && <label className="storage-select">
            Table <Dropdown aria-label="Table" className="flex-1" value={current.name}
              options={tables.map(t => t.name)} onChange={name => navigate('rows', name)} />
          </label>}
          <Results key={current?.name} submitted={submitted} setSubmitted={setSubmitted}
            query={query} table={current} tables={tables} revision={revision}
            editor={editor || !current} toggle={() => navigate(editor ? 'rows' : 'sql')}
            draft={draft} setDraft={setDraft} />
        </div>
      </div>}
  </div>
}

type Query = (sql: string, describe?: boolean) => Promise<SQLiteQueryResult>
interface ResultsProps {
  query: Query
  table?: SQLiteTableInfo
  tables: SQLiteTableInfo[]
  revision: number
  submitted?: { sql: string }
  setSubmitted: (query?: { sql: string }) => void
  editor: boolean
  toggle: () => void
  draft?: string
  setDraft: (sql?: string) => void
}

interface Controls { page: number; sort: Sort | null; search: string }
const initial: Controls = { page: 0, sort: null, search: '' }

function Results({ query, table, tables, revision, submitted, setSubmitted, editor, toggle, draft, setDraft }: ResultsProps) {
  const [size, setSize] = useState(50)
  const [scale, setScale] = useState(1)
  const [browse, setBrowse] = useState(initial)
  const [custom, setCustom] = useState(initial)
  const [columns, setColumns] = useState(false)
  const [openRow, setOpenRow] = useState<number | null>(null)
  const [completed, setOutcome] = useState<{
    data?: SQLiteQueryResult; error?: string; elapsed: number; statement: string
  }>()
  const controls = submitted ? custom : browse
  const { search, sort, page } = controls
  const offset = page * size
  const update = (patch: Partial<Controls>) => {
    setOpenRow(null)
    const apply = submitted ? setCustom : setBrowse
    apply({ ...controls, page: 0, ...patch })
  }

  // The browser fetches one extra row to test for a next page. Editing
  // the SQL starts with the visible page, without that lookahead row.
  const tableSQL = useMemo(() => table ? tableQuery(table, browse.search, browse.sort, browse.page, size, false)
    : 'SELECT 1', [table, browse, size])
  const sql = draft ?? tableSQL
  const statement = useMemo(() => submitted?.sql ??
    (table && tableQuery(table, browse.search, browse.sort, browse.page, size)), [submitted, table, browse, size])
  const outcome = statement === completed?.statement ? completed : undefined
  const running = !!statement && !outcome

  // Only an explicit Run submits free-form SQL. Paging, searching and sorting
  // a result operate on the returned rows and never rewrite or re-run SQL.
  useEffect(() => {
    if (!statement) return
    let current = true
    setOutcome(undefined)
    setOpenRow(null)
    const timer = window.setTimeout(async () => {
      const start = performance.now()
      try {
        const data = await query(statement, !!submitted)
        if (current) setOutcome({ data, statement, elapsed: performance.now() - start })
      } catch (e) {
        if (current) setOutcome({ error: (e as Error).message, statement, elapsed: performance.now() - start })
      }
    }, !submitted && browse.search ? 220 : 0)
    return () => { current = false; clearTimeout(timer) }
  }, [query, statement, submitted, revision, browse.search])

  function run() {
    if (!sql.trim() || (running && submitted)) return
    setDraft(sql)
    setSubmitted({ sql })
    setOutcome(undefined)
    setColumns(false)
    setCustom(initial)
  }
  function showTable() {
    setSubmitted(undefined)
    setColumns(false)
    setOutcome(undefined)
    setOpenRow(null)
    if (editor) toggle()
  }
  function sortBy(column: string, index: number) {
    update({ sort: sort?.index !== index ? { index, column, direction: 'asc' }
      : sort.direction === 'asc' ? { index, column, direction: 'desc' } : null })
  }

  const result = outcome?.data
  const schema = useMemo(() => table ? tableFields(table) : [], [table])
  const fields = useMemo(() => result ? gridColumns(result, submitted ? undefined : schema,
    submitted ? tables : undefined) : submitted ? [] : schema, [result, submitted, schema, tables])
  const rows = useMemo(() => submitted ? resultRows(result?.rows ?? [], search, sort)
    : result?.rows ?? [], [result, submitted, search, sort])
  const shown = submitted ? rows.slice(offset, offset + size) : rows.slice(0, size)
  const next = rows.length > (submitted ? offset : 0) + size
  const total = submitted ? rows.length : search ? undefined : table?.rowCount
  const changed = submitted && submitted.sql !== sql
  const searchable = submitted ? !!result : schema.some(c => !/blob/i.test(c.type ?? ''))
  const status = changed ? 'Edited · Run to update results' : submitted ? 'Read-only · Up to 500 rows' :
    draft != null && draft !== tableSQL ? 'Draft · Run to see results' : table ? 'SQL for the current page' : 'SELECT, WITH or EXPLAIN'

  return <>
    <div className="db-table-tools">
      <h2 className="truncate" data-results={!!submitted} title={submitted ? 'Query results' : table?.name}>{submitted ? 'Query results' : table?.name ?? 'SQL'}</h2>
      {submitted && table && <button className="btn-secondary btn-sm" onClick={showTable} title={'Return to ' + table.name}>
        <Undo2 size={14} />Table rows
      </button>}
      {!!fields.length && <button className="btn-ghost btn-sm" aria-expanded={columns} onClick={() => setColumns(!columns)}>
        <Columns3 size={14} />{fields.length} column{fields.length === 1 ? '' : 's'}</button>}
      {searchable && <SearchField label={submitted ? 'Search results' : 'Search all rows'} value={search}
        onChange={v => update({ search: v })} />}
      {table && <button className="btn-secondary btn-sm db-sql-toggle" aria-label="SQL" aria-expanded={editor}
        onClick={toggle} title={editor ? 'Hide SQL editor' : 'Show SQL editor'}>
        <Terminal size={14} />SQL{!editor && draft != null && <span aria-label="Saved draft" />}
      </button>}
    </div>
    {editor && <div className="sql-editor">
      <textarea aria-label="SQL query" spellCheck={false} value={sql} onChange={e => setDraft(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); run() }
        }} />
      <div>
        <span className="truncate" data-edited={!!changed} title={status}>{status}</span>
        {table && draft != null && draft !== tableSQL && <button className="db-use-table"
          title={'Replace the draft with SQL for ' + table.name} onClick={() => setDraft(undefined)}>Use table SQL</button>}
        <CopyButton text={sql} label="Copy SQL" />
        <button className="btn-primary btn-sm ml-auto" onClick={run} disabled={!sql.trim() || !!(running && submitted)}
          title="Run query (Ctrl or ⌘ + Enter)"><Play size={13} />Run query
          <kbd aria-hidden="true" className="max-sm:hidden opacity-80 text-[11px]">{/Mac|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl'} ↵</kbd>
        </button>
      </div>
    </div>}
    {columns && !!fields.length && <dl className="db-columns">
      {fields.map((c, i) => <div key={i}>
        <dt><ColumnKeys field={c} />{c.name}</dt>
        <dd>{submitted && c.source && c.source + ' · '}{c.type || 'Untyped'}{c.notNull && ' · NOT NULL'}
          {!!c.references?.length && ' → ' + c.references.join(', ')}</dd>
      </div>)}
    </dl>}
    {running ? <p role="status" className="m-auto text-slate-500">Running query…</p> :
      outcome?.error ? <div className="db-error" role="alert">{outcome.error}</div> :
      result ? <DataGrid key={JSON.stringify([page, size, sort, search])} scale={scale} setScale={setScale}
        result={{ ...result, rows: shown }} fields={fields} openRow={openRow}
        onToggleRow={i => setOpenRow(i === openRow ? null : i)} offset={offset} sort={sort}
        onSort={submitted || schema.length ? sortBy : undefined}
        emptyMessage={search ? 'No matching rows' : undefined} /> :
      <p className="m-auto text-slate-500">This database has no tables yet.</p>}
    <footer className="db-footer">
      <span role="status">
        {result && (shown.length ? `${offset + 1}–${offset + shown.length}${total != null && total >= 0 ? ' of ' + total.toLocaleString() : ''}${search ? ' matching' : ''}` : '0 rows')}
        {result?.truncated && ' · Results truncated'}
      </span>
      {outcome && <span className="db-elapsed">{Math.round(outcome.elapsed)} ms</span>}
      <div className="db-zoom" role="group" aria-label="Table zoom" title="Drag to pan · Shift-drag to select text · Pinch or Ctrl/⌘ + wheel to zoom">
        <button aria-label="Zoom out" disabled={scale <= MIN_TABLE_SCALE} onClick={() => setScale(Math.max(MIN_TABLE_SCALE, scale / 1.2))}><Minus size={13} /></button>
        <button aria-label="Reset table zoom" title="Reset table zoom" onClick={() => setScale(1)}>{Math.round(scale * 100)}%</button>
        <button aria-label="Zoom in" disabled={scale >= MAX_TABLE_SCALE} onClick={() => setScale(Math.min(MAX_TABLE_SCALE, scale * 1.2))}><Plus size={13} /></button>
      </div>
      {(table || result) && <>
        <label className="db-page-size" title="Rows per page">
          <Dropdown aria-label="Rows per page" value={size} options={[25, 50, 100, 250]}
            onChange={value => { setSize(Number(value)); setBrowse({ ...browse, page: 0 }); update({}) }} />
          <span>/ page</span>
        </label>
        <div className="db-paging">
          <button className="btn-secondary btn-icon" aria-label="Previous page" disabled={running || !page} onClick={() => update({ page: page - 1 })}><ChevronLeft size={15} /></button>
          <button className="btn-secondary btn-icon" aria-label="Next page" disabled={running || !next} onClick={() => update({ page: page + 1 })}><ChevronRight size={15} /></button>
        </div>
      </>}
    </footer>
  </>
}
