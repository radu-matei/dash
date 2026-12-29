import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowUpRight, ChevronDown, FileCode2, Link2, Maximize2, Table2, X } from 'lucide-react'
import type { SQLiteQueryResult, SQLiteTableInfo } from '../../api/client'
import CopyButton from '../CopyButton'
import Dropdown from '../Dropdown'
import DiagramZoom from '../diagram/DiagramZoom'
import { useDiagramViewport } from '../diagram/useDiagramViewport'
import { HEADER, ROW, layoutSchema, schemaModel, tableDDL } from './schemaLayout'
import './schema.css'

interface Props {
  tables: SQLiteTableInfo[]
  onTable: (name: string) => void
  query: (sql: string) => Promise<SQLiteQueryResult>
}

type DDL = { name: string; sql?: string; error?: string }

export default function SchemaDiagram({ tables, onTable, query }: Props) {
  const viewport = useRef<HTMLDivElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const popup = useRef<HTMLDialogElement>(null)
  const [expanded, setExpanded] = useState(false)
  const [dimensions, setDimensions] = useState({ width: 0, height: 0 })
  const [focus, setFocus] = useState(-1)
  const [hover, setHover] = useState(-1)
  const [relations, setRelations] = useState(false)
  const [ddl, setDDL] = useState<DDL | null>(null)
  const marker = useId()
  const model = useMemo(() => schemaModel(tables), [tables])
  const { width, height } = dimensions
  const chart = useMemo(() => layoutSchema(model, width, focus), [model, width, focus])
  const diagram = useDiagramViewport(viewport, {
    content: chart, expanded, resetKey: `${focus}:${expanded}`,
    fitScale: Math.min(1, (width || chart.width) / chart.width, (height || chart.height) / chart.height),
    initialScale: width < 560 ? 1 : Math.max(0.78, Math.min(1, width / chart.width)),
  })
  const { scale, manual } = diagram
  const missing = tables.some(t => t.foreignKeys === null)
  const references = useMemo(() => {
    const refs = tables.map(() => new Map<number, string[]>())
    for (const key of model.keys) {
      for (const pair of key.pairs) {
        if (pair.start === undefined) continue
        const columns = refs[key.source]
        columns.set(pair.start, [...columns.get(pair.start) ?? [], key.label])
      }
    }
    return refs
  }, [tables, model])

  useLayoutEffect(() => {
    if (expanded) popup.current?.showModal()
    const el = viewport.current!
    const observer = new ResizeObserver(() => setDimensions({ width: el.clientWidth, height: el.clientHeight }))
    observer.observe(el)
    return () => observer.disconnect()
  }, [expanded])

  useLayoutEffect(() => {
    if (manual) return
    const el = viewport.current!
    const box = chart.boxes.find(b => b.id === focus)
    el.scrollLeft = box ? (box.left + box.width / 2) * scale - width / 2 : 0
    el.scrollTop = box ? box.top * scale - 18 : 0
  }, [focus, chart, scale, width, expanded, manual])

  function select(id: number) {
    setFocus(id)
    setHover(-1)
    diagram.reset()
    setRelations(false)
  }

  async function showDDL(name: string) {
    // CREATE statements can include literal defaults. Load just this table
    // on demand, separate from the metadata and the user's query results.
    const request = { name }
    setDDL(request)
    dialog.current?.showModal()
    try {
      const result = await query(tableDDL(name))
      const sql = result.rows?.[0]?.[0]
      if (typeof sql !== 'string') throw new Error('No CREATE statement is available for this table.')
      setDDL(current => current === request ? { name, sql } : current)
    } catch (e) {
      setDDL(current => current === request ? { name, error: (e as Error).message } : current)
    }
  }

  const count = chart.links.length
  const content = (
    <section className="schema-view" aria-label="Database schema">
      <div className="schema-tools">
        <Dropdown aria-label="Focus table and its relationships" value={focus} onChange={value => select(Number(value))}
          options={[
            { value: -1, label: `All tables (${tables.length})` },
            ...tables.map((table, i) => ({ value: i, label: table.name })),
          ]} />
        {focus >= 0 && <button className="btn-ghost btn-icon" title="Show all tables" aria-label="Show all tables"
          onClick={() => select(-1)}><X size={14} /></button>}
        {count > 0 ? (
          <button className="btn-ghost px-2 h-7 text-xs" aria-expanded={relations} onClick={() => setRelations(!relations)}>
            <Link2 size={14} /> {count} foreign {count === 1 ? 'key' : 'keys'} <ChevronDown size={12} />
          </button>
        ) : <span className="text-slate-500">{missing ? 'Relationships unavailable' : 'No declared foreign keys'}</span>}
        {missing && count > 0 && <span className="text-amber-800">Some relationships unavailable</span>}
        <DiagramZoom controls={diagram} label="schema" />
        <button className="schema-expand btn-ghost btn-icon" title={expanded ? 'Close expanded schema' : 'Expand schema'}
          aria-label={expanded ? 'Close expanded schema' : 'Expand schema'}
          onClick={() => expanded ? popup.current?.close() : setExpanded(true)}>
          {expanded ? <X size={15} /> : <Maximize2 size={15} />}
        </button>
      </div>
      {relations && <div className="schema-relations">
        {chart.links.map((key, i) => <button key={i} onClick={() => select(key.source)} title="Focus referencing table">
          {key.label}{key.target === undefined && <span className="text-amber-800"> · Target table unavailable</span>}
        </button>)}
      </div>}
      <div ref={viewport} role="region" aria-label="Schema diagram" className="schema-scroll" {...diagram.surface}>
        <div className="diagram-stage" style={diagram.stageStyle}>
          <div ref={diagram.plane} className="diagram-plane" style={diagram.planeStyle}>
            <svg width={chart.width} height={chart.height} className="absolute inset-0" aria-hidden="true">
              <defs>
                <marker id={marker} markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto" markerUnits="userSpaceOnUse">
                  <path d="M0 0 L7 3.5 L0 7Z" fill="#087e94" />
                </marker>
              </defs>
              {chart.edges.map(({ key, path }, i) => (
                <path key={i} d={path} fill="none" stroke="#087e94" strokeWidth="1.7" strokeLinejoin="round"
                  opacity={hover < 0 || hover === key.source || hover === key.target ? 1 : 0.14}
                  markerEnd={`url(#${marker})`}>
                  <title>{key.label}</title>
                </path>
              ))}
            </svg>
            {chart.boxes.map(({ id, ...box }) => {
              const t = tables[id]
              return (
                <article key={id} style={box} className="schema-card" aria-label={t.name} data-focused={focus === id}
                  onMouseEnter={() => setHover(id)} onMouseLeave={() => setHover(-1)}
                  onFocus={() => setHover(id)} onBlur={() => setHover(-1)}>
                  <header style={{ height: HEADER }}>
                    <button className="flex-1 min-w-0 font-mono font-semibold" aria-pressed={focus === id}
                      onClick={() => select(focus === id ? -1 : id)}
                      title={focus === id ? 'Show all tables' : `Focus ${t.name} and related tables`}>
                      <Table2 size={14} className="shrink-0" /><span className="truncate">{t.name}</span>
                    </button>
                    <button className="text-[11px] font-semibold" title={`View CREATE statement for ${t.name}`}
                      aria-label={`DDL for ${t.name}`} onClick={() => showDDL(t.name)}>DDL</button>
                    <button aria-label={`Browse rows of ${t.name}`} title={`Browse rows of ${t.name}`}
                      onClick={() => onTable(t.name)}><ArrowUpRight size={16} /></button>
                  </header>
                  {t.columns?.length ? t.columns.map((c, i) => {
                    const fk = references[id].get(i)
                    const description = [c.name, c.type || 'No declared type', c.notNull && 'NOT NULL', c.pk && 'PRIMARY KEY'].filter(Boolean).join(' ')
                    return <div key={i} className="schema-field" style={{ height: ROW }} title={[description, ...fk ?? []].join('\n')}>
                      <span className="truncate">{c.name}</span>
                      {c.pk && <span className="schema-pk" aria-label="Primary key">PK</span>}
                      {fk && <span className="schema-fk" aria-label="Foreign key">FK</span>}
                      <span className="sr-only">{c.notNull && 'NOT NULL'} {fk?.join(', ')}</span>
                      <span className="schema-type">{c.type || '—'}</span>
                    </div>
                  }) : <p className="px-3 text-xs text-slate-500">Columns unavailable</p>}
                </article>
              )
            })}
          </div>
        </div>
      </div>
      <dialog ref={dialog} onClose={() => setDDL(null)} className="schema-ddl" aria-label="Table definition">
        <header className="flex items-center px-4 py-3 gap-2 border-b border-slate-200">
          <FileCode2 size={16} className="shrink-0" />
          <code className="truncate font-semibold text-sm">{ddl?.name}</code>
          <div className="ml-auto flex items-center gap-1">
            {ddl?.sql && <CopyButton text={ddl.sql} label="Copy DDL" showLabel />}
            <button className="btn-ghost btn-icon" aria-label="Close definition" onClick={() => dialog.current?.close()}><X size={16} /></button>
          </div>
        </header>
        {ddl?.error ? <p role="alert" className="p-4 text-red-700">{ddl.error}</p> :
          <pre className="p-4 whitespace-pre-wrap break-words leading-6 select-text">{ddl?.sql ?? 'Loading definition…'}</pre>}
      </dialog>
    </section>
  )
  return expanded ? (
    <dialog ref={popup} className="schema-expanded" aria-label="Expanded schema"
      onClose={e => { if (e.target === e.currentTarget) setExpanded(false) }}>
      {content}
    </dialog>
  ) : content
}
