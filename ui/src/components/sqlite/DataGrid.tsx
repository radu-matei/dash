import { memo, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import {
  ArrowDown, ArrowUp, ArrowUpDown, Binary, Braces, ChevronDown, ChevronUp,
  KeyRound, Link2, Table2, X,
} from 'lucide-react'
import {
  isBlobCell, type CellValue, type SQLiteQueryResult,
} from '../../api/client'
import CopyButton from '../CopyButton'
import { cellText, fmtBytes, formattedJSON, hexDump, rowJSON, type GridField } from './gridValues'
import type { Sort } from './tableQuery'
import { useTableZoom } from './useTableZoom'
import './dataGrid.css'

interface Props {
  result: SQLiteQueryResult
  fields: GridField[]
  openRow: number | null
  onToggleRow: (index: number) => void
  offset: number
  sort?: Sort | null
  onSort?: (column: string, index: number) => void
  emptyMessage?: string
  scale: number
  setScale: (n: number) => void
}

export function ColumnKeys({ field }: { field: GridField }) {
  return <>
    {field.pk && <KeyRound size={13} className="shrink-0 text-amber-700" aria-label="Primary key" />}
    {!!field.references?.length && <Link2 size={14} className="shrink-0 text-blue-700"
      aria-label={'Foreign key to ' + field.references.join(', ')} />}
  </>
}

export default function DataGrid({
  result, fields, openRow, onToggleRow, offset, sort, onSort, emptyMessage, scale, setScale,
}: Props) {
  const rows = result.rows ?? []
  const selected = openRow !== null && rows[openRow] ? openRow : null
  const [cursor, setCursor] = useState(0)
  const current = selected ?? Math.min(cursor, rows.length - 1)
  const pane = useRef<HTMLDivElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef(false)
  const panelId = useId()
  const helpId = useId()
  useTableZoom(pane, scale, setScale)
  const inspecting = selected !== null

  // Bring the inspector into view once, without jumping as rows change.
  useLayoutEffect(() => {
    if (inspecting) closeButton.current?.closest('section')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [inspecting])

  function close() {
    if (selected === null) return
    restoreFocus.current = true
    setCursor(selected)
    onToggleRow(selected)
  }

  // Keep the active row in view when the SQL editor
  // resizes the grid. Never scroll the surrounding page.
  useLayoutEffect(() => {
    const el = pane.current
    const table = el?.querySelector('table')
    const row = table?.tBodies[0]?.rows[current]
    if (!el || !row || !table) return
    const reveal = () => {
      if (!el.clientHeight) {
        // A compact inspector hides the table, including its focused button.
        if (el.contains(document.activeElement) || document.activeElement === document.body)
          closeButton.current?.focus({ preventScroll: true })
        return
      }
      if (restoreFocus.current) {
        row.querySelector('button')?.focus({ preventScroll: true })
        restoreFocus.current = false
      }
      const bounds = row.getBoundingClientRect()
      const top = table.tHead!.getBoundingClientRect().bottom
      const bottom = el.getBoundingClientRect().top + el.clientHeight
      if (bounds.top < top) el.scrollTop -= top - bounds.top
      else if (bounds.bottom > bottom) el.scrollTop += bounds.bottom - bottom
    }
    reveal()
    if (selected === null) return
    const observer = new ResizeObserver(reveal)
    observer.observe(el)
    return () => observer.disconnect()
  }, [selected, current])

  function step(index: number) {
    // At a boundary the button just pressed becomes disabled. Keep keyboard
    // navigation and Escape inside the inspector.
    if (index === 0 || index === rows.length - 1) closeButton.current?.focus({ preventScroll: true })
    onToggleRow(index)
  }

  function navigate(e: KeyboardEvent, index: number) {
    const next = e.key === 'ArrowDown' ? index + 1 : e.key === 'ArrowUp' ? index - 1
      : e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : null
    if (next === null || e.altKey || e.ctrlKey || e.metaKey) return
    e.preventDefault()
    if (next === index || !rows[next]) return
    restoreFocus.current = true
    setCursor(next)
    if (selected !== null) onToggleRow(next)
  }

  return (
    <div className="sqlite-grid" data-inspecting={inspecting}
      onKeyDown={e => { if (e.key === 'Escape' && selected !== null) { e.stopPropagation(); close() } }}>
      <p className="sr-only" id={helpId}>Use up and down arrows to move between rows. Enter or Space inspects a row. Escape closes it. Drag to pan, Shift-drag to select text. Pinch or use Ctrl or Command with the wheel to zoom.</p>
      <div className="sqlite-grid-scroll" ref={pane}>
        <table aria-label="SQLite results" aria-describedby={helpId}>
          <thead>
            <tr>
              <th scope="col" className="sqlite-index">Row</th>
              {fields.map((field, j) => {
                const direction = sort?.index === j ? sort.direction : null
                const Icon = direction === 'asc' ? ArrowUp : direction === 'desc' ? ArrowDown : ArrowUpDown
                const label = <>
                  <ColumnKeys field={field} />
                  <span className="truncate">{field.name || '""'}</span>
                  {onSort && <Icon size={13} className="sqlite-sort" aria-hidden="true" />}
                </>
                return <th scope="col" key={j} className={field.numeric ? 'is-number' : ''}
                  aria-sort={direction === 'asc' ? 'ascending' : direction === 'desc' ? 'descending' : undefined}>
                  {onSort ? (
                    <button className="sqlite-field" type="button" onClick={() => onSort(field.name, j)}
                      title={[`Sort by ${field.name}`, field.source, ...(field.references ?? []).map(r => 'References ' + r)].filter(Boolean).join(' · ')} aria-label={`Sort by ${field.name}`}>
                      <span>{label}</span>
                      {field.type && <small>{field.type}</small>}
                    </button>
                  ) : <div className="sqlite-field" title={field.name}>
                    <span>{label}</span>
                    {field.type && <small>{field.type}</small>}
                  </div>}
                </th>
              })}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => {
              const active = selected === i
              const number = offset + i + 1
              return <tr key={i} data-active={active}
                onClick={e => {
                  const selection = window.getSelection()
                  if (selection && !selection.isCollapsed && e.currentTarget.contains(selection.anchorNode)) return
                  e.currentTarget.querySelector('button')?.focus({ preventScroll: true })
                  setCursor(i)
                  onToggleRow(i)
                }}>
                <th scope="row" className="sqlite-index">
                  <button type="button" aria-expanded={active} aria-controls={active ? panelId : undefined}
                    aria-label={`${active ? 'Close' : 'Inspect'} row ${number}`} tabIndex={i === current ? 0 : -1}
                    onKeyDown={e => navigate(e, i)} title={active ? 'Close row' : 'Inspect row'}>
                    #{number}
                  </button>
                </th>
                {row.map((v, j) => <td key={j} className={fields[j]?.numeric ? 'is-number' : ''}>
                  <Cell value={v} />
                </td>)}
              </tr>
            })}
          </tbody>
        </table>
        {!rows.length && <div className="sqlite-grid-empty" role="status">
          <Table2 size={22} /> {emptyMessage || 'No rows'}
        </div>}
      </div>
      {selected !== null && (
        <section id={panelId} aria-label="Row details" className="sqlite-inspector">
          <header onKeyDown={e => navigate(e, selected)}>
            <h3 aria-live="polite">Row {offset + selected + 1}</h3>
            <button type="button" title="Previous row" aria-label="Previous row" disabled={selected === 0}
              onClick={() => step(selected - 1)}><ChevronUp size={16} /></button>
            <button type="button" title="Next row" aria-label="Next row" disabled={selected === rows.length - 1}
              onClick={() => step(selected + 1)}><ChevronDown size={16} /></button>
            <RowCopy key={selected} names={result.columns} row={rows[selected]} />
            <button type="button" ref={closeButton} aria-label="Close row" title="Close row (Esc)"
              onClick={close}><X size={16} /></button>
          </header>
          <dl key={selected}>
            {fields.map((field, i) => <Field key={i} field={field} value={rows[selected][i]} />)}
          </dl>
        </section>
      )}
    </div>
  )
}

const Cell = memo(function Cell({ value }: { value: CellValue }) {
  if (value === null) return <span className="sqlite-null">NULL</span>
  if (isBlobCell(value)) return (
    <span className="sqlite-blob" title={`${value.size} bytes`}><Binary size={14} /> BLOB {fmtBytes(value.size)}</span>
  )
  if (value === '') return <span className="sqlite-null" title="Empty string">""</span>
  if (typeof value !== 'string') return <span className="sqlite-literal">{cellText(value)}</span>
  const preview = value.length > 200 ? value.slice(0, 200) + '…' : value
  return <span className="sqlite-text">{preview.trim() ? preview : JSON.stringify(preview)}</span>
})

const RowCopy = memo(function RowCopy({ names, row }: { names: string[]; row: CellValue[] }) {
  const title = row.some(v => isBlobCell(v) && v.hexTruncated)
    ? 'Copy row JSON including truncated BLOB previews' : 'Copy this row as JSON'
  return <CopyButton text={rowJSON(names, row)} label="Copy row JSON" title={title} showLabel />
})

const Field = memo(function Field({ field, value }: { field: GridField; value: CellValue }) {
  const [raw, setRaw] = useState(false)
  const json = useMemo(() => formattedJSON(value), [value])
  const blob = isBlobCell(value) ? value : null
  const label = blob ? `Copy ${field.name} as hex${blob.hexTruncated ? ' preview' : ''}` : `Copy ${field.name} value`
  return <div className="sqlite-property">
    <dt>
      <ColumnKeys field={field} />
      <code>{field.name || '""'}</code>
      {field.type && <span>{field.type}</span>}
      {field.source && <span>{field.source}</span>}
      {!!field.references?.length && <span>→ {field.references.join(', ')}</span>}
      <div className="ml-auto flex items-center gap-1">
        {json && <button className="sqlite-json-mode" onClick={() => setRaw(!raw)}
          title={raw ? 'Format JSON' : 'Show original text'}><Braces size={13} /> {raw ? 'Format' : 'Raw'}</button>}
        <CopyButton text={cellText(value)} label={label} title={json ? 'Copy original JSON text' : label} />
      </div>
    </dt>
    <dd>
      {blob ? <>
        <span className="text-slate-500">{blob.hexTruncated && `First ${blob.hex.length / 2} of `}{blob.size} bytes</span>
        <div className="sqlite-hex">
          {hexDump(blob.hex).map(line => <div key={line.offset}>
            <span>{line.offset}</span><code>{line.bytes}</code><span>{line.ascii}</span>
          </div>)}
        </div>
      </> : json && !raw ? <pre className="sqlite-json">{json}</pre>
        : value === '' ? <span className="sqlite-null">Empty string</span>
        : typeof value === 'string' ? <pre>{value.trim() ? value : JSON.stringify(value)}</pre>
        : <Cell value={value} />}
    </dd>
  </div>
})
