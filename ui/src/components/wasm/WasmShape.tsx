import HttpRuntime from './HttpRuntime'
import WitText from './WitText'
import { SearchField } from '../Workspace'
import { useEffect, useRef, useState } from 'react'
import { ArrowDownToLine, ArrowLeft, ArrowUpFromLine, Box, ChevronRight, CodeXml, RefreshCw } from 'lucide-react'
import type { ComponentInfo } from '../../api/client'
import CopyButton from '../CopyButton'
import { inspectWasm, type WasmBinding, type WasmFunction, type WasmInspection } from './client'
import { bindingCounts, declaration, filterBindings } from './wasmView'

interface Props {
  component: ComponentInfo
  dependency?: string
}

export default function WasmShape({ component, dependency }: Props) {
  // Avoid displaying an earlier binary's interface when switching dependencies.
  const source = component.dependencies?.find(d => d.name === dependency)
  const key = [component.id, component.source, component.sourceDigest, component.sourceSize, dependency, source]
  return <Inspection key={JSON.stringify(key)} component={component.id} dependency={dependency} />
}

function Inspection({ component, dependency }: { component: string; dependency?: string }) {
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<WasmInspection>()
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    const ctrl = new AbortController()
    setLoading(true)
    setError('')
    inspectWasm(component, dependency, ctrl.signal).then(data => {
      if (!ctrl.signal.aborted) setResult(data)
    }).catch(err => {
      if (!ctrl.signal.aborted) {
        setResult(undefined)
        setError(err.message)
      }
    }).finally(() => {
      if (!ctrl.signal.aborted) setLoading(false)
    })
    return () => ctrl.abort()
  }, [component, dependency, attempt])

  const format = result?.format === 'component' ? 'Wasm component'
    : result?.format === 'module' ? 'Core module' : 'WebAssembly'
  const available = result && (result.status === 'ok' || result.exports.length > 0 || result.imports.length > 0 || !!result.wit)
  return (
    <section aria-label="Wasm binary" aria-busy={loading} className="text-sm space-y-3">
      <header className="flex gap-2 items-start">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <h3 className="inline-flex items-center gap-2 font-semibold text-spin-oxfordblue h-7">
            <Box size={17} />{format}
          </h3>
          {!!result?.wasi.length && (
            <div className="inline-flex flex-wrap items-center gap-1">
              {result.wasi.map(version => <span className="badge-brand" key={version}>WASI {version}</span>)}
            </div>
          )}
          {result?.sizeBytes != null && (
            <span className="text-xs text-slate-500 tabular-nums" title={result.sizeBytes.toLocaleString() + ' bytes'}>
              {formatSize(result.sizeBytes)}
            </span>
          )}
          {result?.cached && <span className="badge-gray" title="Binary found in Spin’s local cache by digest">Spin cache</span>}
        </div>
        <button type="button" className="btn-ghost btn-icon ml-auto" title="Reload binary" aria-label="Reload binary"
          disabled={loading} onClick={() => setAttempt(n => n + 1)}>
          <RefreshCw size={14} className={loading ? 'motion-safe:animate-spin' : ''} />
        </button>
      </header>
      {loading && !result && <p role="status" className="text-slate-500">Reading the binary…</p>}
      {error && <p role="alert" className="text-red-700 break-words">{error}</p>}
      {result && (result.message || !available) && (
        <p role="status" className="text-slate-600 break-words">{result.message || 'This binary could not be inspected.'}</p>
      )}
      {result?.truncated && (
        <p className="text-xs text-amber-800">Partial results. The binary exceeds the inspection output limit.</p>
      )}
      {result && !dependency && <HttpRuntime component={component} shape={result} />}
      {result && available && <ShapeBrowser shape={result} />}
    </section>
  )
}

function formatSize(bytes: number) {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KiB'
  return (bytes / (1024 * 1024)).toFixed(1) + ' MiB'
}

function ShapeBrowser({ shape }: { shape: WasmInspection }) {
  const start = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const [showWit, setShowWit] = useState(false)
  const search = query.trim()
  const exports = filterBindings(shape.exports, search)
  const imports = filterBindings(shape.imports, search)
  const raw = showWit && shape.wit
  const toggleWit = () => {
    setShowWit(value => !value)
    const anchor = start.current
    const scroller = anchor?.closest('.overflow-y-auto')
    if (anchor && scroller) {
      // Only move the inspector. scrollIntoView can move the app behind it.
      scroller.scrollTop += Math.min(0, anchor.getBoundingClientRect().top - scroller.getBoundingClientRect().top)
    }
  }

  return (
    <div>
      <div ref={start} aria-hidden="true" />
      <div className="sticky top-0 z-10 flex items-center justify-between gap-2 bg-[var(--surface)] py-2">
        {raw ? (
          <>
            <button type="button" className="btn-secondary text-xs px-2" onClick={toggleWit}>
              <ArrowLeft size={14} /> Bindings
            </button>
            <CopyButton text={raw} label="Copy WIT" showLabel />
          </>
        ) : (
          <>
            <SearchField className="flex-1" label="Search Wasm bindings"
              placeholder="Search names and signatures" value={query} onChange={setQuery} />
            {shape.wit && (
              <button type="button" className="btn-secondary px-2 text-xs" onClick={toggleWit}>
                <CodeXml size={15} /> Raw WIT
              </button>
            )}
          </>
        )}
      </div>
      {raw ? (
        <pre tabIndex={0} aria-label="WebAssembly Interface Types"
          className="wit-source"><code><WitText source={raw} numbered /></code></pre>
      ) : search && !exports.length && !imports.length ? (
        <div role="status" className="text-center text-slate-600 py-6">
          No matching bindings.
          <button type="button" className="btn-ghost text-blue-700" onClick={() => setQuery('')}>Clear search</button>
        </div>
      ) : (
        <div key={search} className="mt-2 space-y-4">
          {(!search || exports.length > 0) && <Bindings direction="Exports" bindings={exports} searching={!!search} />}
          {(!search || imports.length > 0) && <Bindings direction="Imports" bindings={imports} searching={!!search} />}
        </div>
      )}
    </div>
  )
}

function Bindings({ direction, bindings, searching }: {
  direction: 'Exports' | 'Imports'
  bindings: WasmBinding[]
  searching: boolean
}) {
  const exported = direction === 'Exports'
  const Icon = exported ? ArrowUpFromLine : ArrowDownToLine
  const { interfaces, functions, other } = bindingCounts(bindings)
  const expand = searching || (exported && functions <= 8)
  const counts = [
    interfaces && (interfaces + (interfaces === 1 ? ' interface' : ' interfaces')),
    functions && (functions + (functions === 1 ? ' function' : ' functions')),
    other && (other + (other === 1 ? ' other binding' : ' other bindings')),
  ].filter(Boolean).join(' · ')
  return (
    <details open className="group/section">
      <summary className="flex items-center gap-2 cursor-pointer text-spin-oxfordblue list-none [&::-webkit-details-marker]:hidden">
        <Icon size={16} className={exported ? 'text-emerald-700' : 'text-blue-700'} />
        <span className="font-semibold">{direction}</span>
        <span className="text-slate-500 text-xs">{counts || bindings.length}</span>
        <ChevronRight size={14} className="ml-auto group-open/section:rotate-90 text-slate-500" />
      </summary>
      {!bindings.length ? (
        <p className="text-xs text-slate-500 mt-2">No {direction.toLowerCase()} found.</p>
      ) : (
        <ul className="mt-2 bg-white border border-gray-200 rounded-xl divide-y divide-gray-100 text-xs [overflow-wrap:anywhere]">
          {bindings.map((binding, i) => (
            <li key={i} className="px-3 py-2.5">
              <Binding binding={binding} expand={expand} />
            </li>
          ))}
        </ul>
      )}
    </details>
  )
}

function Binding({ binding, expand }: { binding: WasmBinding; expand: boolean }) {
  const { name, kind, module, signature, functions } = binding
  if (functions?.length) {
    return (
      <details open={expand} className="group/binding">
        <summary className="flex items-center gap-2 list-none cursor-pointer hover:text-blue-700 [&::-webkit-details-marker]:hidden">
          <ChevronRight size={14} className="shrink-0 text-slate-500 group-open/binding:rotate-90" />
          <code className="font-medium"><BindingName name={name} /></code>
          <span className="ml-auto whitespace-nowrap text-[11px] text-slate-500">
            {functions.length} {functions.length === 1 ? 'function' : 'functions'}
          </span>
        </summary>
        <ul className="mt-2 ml-1.5 pl-3 border-l border-gray-200 space-y-1">
          {functions.map((fn, i) => <li key={i}><Signature fn={fn} /></li>)}
        </ul>
      </details>
    )
  }
  return (
    <>
      {module && <code className="text-[11px] text-slate-500">{module}</code>}
      {signature ? <Signature fn={{ name, signature }} /> : (
        <div className={`flex gap-2 items-center ${kind === 'interface' ? 'pl-[22px]' : ''}`}>
          <code><BindingName name={name} /></code>
          <span className="ml-auto text-[11px] text-slate-500">{kind}</span>
        </div>
      )}
    </>
  )
}

function BindingName({ name }: { name: string }) {
  const version = name.lastIndexOf('@')
  if (version <= 0) return name
  return <>{name.slice(0, version)}<wbr /><span className="text-slate-500 font-normal">{name.slice(version)}</span></>
}

function Signature({ fn }: { fn: WasmFunction }) {
  return (
    <div className="flex items-start gap-2">
      <code className="flex-1 min-w-0 py-0.5 leading-5 text-pretty text-slate-600">
        <span className="text-blue-800 font-medium">{fn.name}</span>{fn.signature && ': '}
        {fn.signature && <WitText source={fn.signature} />}
      </code>
      <CopyButton text={declaration(fn)} label={'Copy signature for ' + fn.name} />
    </div>
  )
}
