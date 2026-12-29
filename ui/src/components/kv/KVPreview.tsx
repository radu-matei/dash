import { useMemo, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import CopyButton from '../CopyButton'
import { bytePageSize, byteRows, jsonChildren, jsonRoot, type JsonNode } from './kvDetail'

export function JsonPreview({ text }: { text: string }) {
  const root = useMemo(() => jsonRoot(text), [text])
  return (
    <div className="flex-1 overflow-auto p-3 font-mono text-xs leading-6 text-slate-500 [overflow-wrap:anywhere] [font-variant-ligatures:none]"
      tabIndex={0} role="region" aria-label="JSON tree">
      <JsonValue node={root} text={text} depth={0} />
    </div>
  )
}

interface ValueProps {
  node: JsonNode
  text: string
  name?: JsonNode
  depth: number
  comma?: boolean
}

function JsonValue({ node, text, name, depth, comma }: ValueProps) {
  const array = node.name === 'Array'
  const container = array || node.name === 'Object'
  const [limit, setLimit] = useState(60)
  const { count, children } = useMemo(() => jsonChildren(node, limit), [node, limit])
  const [open, setOpen] = useState(depth === 0 || (depth === 1 && count <= 4))
  const key = name && text.slice(name.from, name.to)
  const label = key && <><span className="text-spin-oxfordblue font-medium">{key}</span>: </>
  const suffix = comma ? ',' : ''
  if (!container) {
    const color = node.name === 'String' ? 'text-[#087465]' : node.name === 'Number' ? 'text-blue-700'
      : node.name === 'Null' ? 'text-slate-500' : 'text-violet-700'
    return (
      <div className="pl-5">
        {label}<span className={color}>{text.slice(node.from, node.to)}</span>{suffix}
      </div>
    )
  }
  const [start, end] = array ? ['[', ']'] : ['{', '}']
  if (!count) return <div className="pl-5">{label}{start}{end}{suffix}</div>
  const summary = count + (array ? (count === 1 ? ' item' : ' items') : (count === 1 ? ' field' : ' fields'))
  return (
    <div>
      <button type="button" className="flex w-full items-start gap-1.5 rounded hover:bg-slate-50 text-left"
        aria-expanded={open} aria-label={(open ? 'Collapse ' : 'Expand ') + (key ?? (array ? 'array' : 'object')) + ', ' + summary}
        onClick={() => setOpen(!open)}>
        <ChevronRight size={14} className={'mt-[5px] shrink-0 ' + (open ? 'rotate-90' : '')} />
        <span>
          {label}{start}
          {!open && <><span className="font-sans text-slate-500 mx-1.5">{summary}</span>{end}{suffix}</>}
        </span>
      </button>
      {open && (
        <>
          <div className="ml-1.5 pl-3 border-l border-[#dce3ee]">
            {children.map((child, i) => <JsonValue key={child.value.from} node={child.value} name={child.name}
              text={text} depth={depth + 1} comma={i + 1 < count} />)}
            {count > limit && (
              <button type="button" className="ml-5 font-sans font-medium text-[#087465] hover:underline"
                onClick={() => setLimit(n => n + 60)}>Show more · {count - limit} remaining</button>
            )}
          </div>
          <div className="pl-5">{end}{suffix}</div>
        </>
      )}
    </div>
  )
}

export function BytePreview({ buffer }: { buffer: ArrayBuffer }) {
  const [page, setPage] = useState(0)
  const rows = byteRows(buffer, page)
  const pages = Math.ceil(buffer.byteLength / bytePageSize)
  if (!rows.length) return <p className="text-slate-500 p-4">Empty value</p>
  return (
    <>
      <div className="flex-1 min-h-0 overflow-auto" key={page}>
        <table className="w-full font-mono text-xs leading-6 whitespace-pre text-left [font-variant-ligatures:none]" aria-label="Value bytes">
          <thead className="sticky top-0 bg-slate-50 text-slate-500 font-sans">
            <tr>
              <th className="font-medium px-2 py-1">Offset</th>
              <th className="font-medium py-1">Hex</th>
              <th className="font-medium px-2 py-1">ASCII</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(row => (
              <tr key={row.offset} className="hover:bg-slate-50">
                <td className="px-2 text-slate-500">{row.offset}</td>
                <td>{row.hex}</td>
                <td className="px-2 text-[#087465]">{row.ascii}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex items-center justify-between border-t border-[#dce3ee] py-2 px-3 text-slate-600">
        <CopyButton text={rows.map(row => row.hex).join(' ')} showLabel label={pages > 1 ? 'Copy page as hex' : 'Copy hex'} />
        {pages > 1 && (
          <div className="flex items-center gap-1 tabular-nums">
            <button type="button" aria-label="Previous bytes" disabled={!page} className="btn-ghost btn-icon" onClick={() => setPage(page - 1)}>
              <ChevronLeft size={14} />
            </button>
            <span aria-live="polite">{page + 1} / {pages}</span>
            <button type="button" aria-label="Next bytes" disabled={page === pages - 1} className="btn-ghost btn-icon" onClick={() => setPage(page + 1)}>
              <ChevronRight size={14} />
            </button>
          </div>
        )}
      </div>
    </>
  )
}
