import { useMemo, useState, type ReactNode } from 'react'
import { ArrowLeft, Box, Braces, ChevronRight, CircleAlert, Files, Layers, Package } from 'lucide-react'
import type { AppSize, SizeBinary, SizeBreakdown } from '../../api/client'
import { componentHex } from '../../componentColors'
import { useAppStore } from '../../store/appContext'
import Inspector from '../overview/Inspector'
import InspectorHeader from '../overview/InspectorHeader'
import { SearchField } from '../Workspace'
import WasmShape from '../wasm/WasmShape'
import { amount, bytes, filterComponents, measured, share, sizeView, total, type SizeComponent } from './size'
import './app-size.css'

const byteCount = (n: number) => n.toLocaleString() + (n === 1 ? ' byte' : ' bytes')

function SizeBar({ wasm, files, scale }: { wasm: number; files: number; scale: number }) {
  const width = (n: number) => (scale ? n / scale * 100 : 0) + '%'
  return <span className="size-bar" aria-hidden="true">
    <i style={{ width: width(wasm) }} /><i style={{ width: width(files) }} />
  </span>
}

function Summary({ size }: { size: SizeBreakdown }) {
  const sum = total(size)
  return <section className="size-summary" aria-label="Size by type">
    <div><strong>{amount(size)}</strong>
      {size.incomplete && measured(size) && <span className="badge-amber">Partial</span>}
      <span>{measured(size) ? byteCount(sum) : 'Size unavailable'}</span>
    </div>
    {measured(size) && <>
      <SizeBar wasm={size.wasmBytes} files={size.fileBytes} scale={sum} />
      <dl>
        <div>
          <dt><i />Wasm binaries <span>{size.wasmCount}</span></dt>
          <dd title={byteCount(size.wasmBytes)}>{bytes(size.wasmBytes)} <span>{share(size.wasmBytes, sum)}</span></dd>
        </div>
        <div>
          <dt><i />Mounted files <span>{size.fileCount}</span></dt>
          <dd title={byteCount(size.fileBytes)}>{bytes(size.fileBytes)} <span>{share(size.fileBytes, sum)}</span></dd>
        </div>
      </dl>
    </>}
  </section>
}

type RowProps = {
  icon: ReactNode
  name: string
  detail?: string
  wasm?: number
  files?: number
  scale: number
  partial?: boolean
  unknown?: boolean
  open?: () => void
  action?: string
}

function SizeRow({ icon, name, detail, wasm = 0, files = 0, scale, partial, unknown, open, action }: RowProps) {
  const value = wasm + files
  const content = <>
    {icon}
    <span className="size-entry">
      <span className="size-line">
        <strong>{name}</strong>
        <b title={unknown ? undefined : byteCount(value)}>{unknown ? '—' : bytes(value)}</b>
      </span>
      {!unknown && scale > 0 && <SizeBar wasm={wasm} files={files} scale={scale} />}
      <span className="size-line">
        <span>{partial && <small className="badge-amber">Partial</small>}{detail}</span>
        {!unknown && scale > 0 && <span>{share(value, scale)}</span>}
      </span>
    </span>
  </>
  return open ? <button type="button" className="size-row" onClick={open} title={action}>
    {content}<ChevronRight size={15} />
  </button> : <div className="size-row">{content}</div>
}

type View = 'Components' | 'Files'

function componentDetail(c: SizeComponent) {
  const main = c.sources.find(s => !s.dependency)
  const extra = main ? c.wasmCount - 1 : c.wasmCount
  return [
    main?.name,
    extra > 0 && extra + (extra === 1 ? ' dependency' : ' dependencies'),
    c.fileCount > 0 && c.fileCount.toLocaleString() + (c.fileCount === 1 ? ' file' : ' files'),
  ].filter(Boolean).join(' · ')
}

function usesLabel(binary: SizeBinary) {
  const direct = binary.uses.filter(u => !u.dependency).map(u => u.component)
  const deps = binary.uses.filter(u => u.dependency).map(u => u.component + ' via ' + u.dependency)
  return [...direct, ...deps].join(' · ')
}

export default function AppSizeInspector({ appSize, close }: { appSize: AppSize; close: () => void }) {
  const { app, colors } = useAppStore()
  const [scope, setScope] = useState<string>()
  const [view, setView] = useState<View>('Components')
  const [binary, setBinary] = useState<SizeBinary>()
  const [query, setQuery] = useState('')
  const { size, selected, components, binaries, files, otherCount, otherBytes, missing } =
    useMemo(() => sizeView(appSize, scope), [appSize, scope])
  const scale = total(size)
  const ref = binary?.uses.find(u => u.component === selected?.component) ?? binary?.uses[0]
  const owner = ref && app?.components.find(c => c.id === ref.component)
  const drill = !!selected || components.length <= 1
  const views: [View, number][] = [['Components', components.length], ['Files', size.fileCount]]
  const showFiles = view === 'Files' && size.fileCount > 0
  const filterable = !drill && !showFiles && (components.length > 8 || binaries.length > 8)
  const shownComponents = filterable ? filterComponents(components, query) : components
  const title = binary?.name ?? selected?.component ?? 'App size'

  return <Inspector title="App size breakdown" onClose={close} wide>
    <div className="inspector-body size-inspector">
      <InspectorHeader title={title} icon={binary ? <Braces size={19} /> : selected ? <Box size={19} /> : <Package size={19} />}
        close={close} closeLabel="Close app size">
        {binary ? usesLabel(binary) : selected ? 'Component size · uncompressed' : 'Uncompressed · ' + (app?.name || 'All components')}
      </InspectorHeader>
      <div className="flex-1 overflow-y-auto" key={binary ? 'binary' : selected?.component ?? ''}>
        <div className="size-content">
          {(binary || selected) && <button className="overview-link flex items-center gap-2 self-start"
            onClick={() => binary ? setBinary(undefined) : setScope(undefined)}>
            <ArrowLeft size={14} />{binary && selected ? selected.component : 'App size'}
          </button>}
          {binary ? (owner ? <WasmShape component={owner} dependency={ref?.dependency} />
            : <p>This component is no longer available.</p>) : <>
            <Summary size={size} />
            {missing.length > 0 && <details className="size-missing" open={!measured(size)}>
              <summary><CircleAlert size={15} />Excluded from total ({missing.length}) <ChevronRight size={14} /></summary>
              <ul>{missing.map((item, index) => <li key={index}>
                <strong>{item.component} · {item.source}</strong> {item.reason}
              </li>)}</ul>
            </details>}
            {!drill && size.fileCount > 0 && <div className="tab-group size-tabs" role="group" aria-label="Break down by">
              {views.map(([name, count]) => <button className={'tab' + (name === view ? ' tab-active' : '')}
                type="button" key={name} onClick={() => { setView(name); setQuery('') }} aria-pressed={name === view}>
                {name} <span>{count}</span>
              </button>)}
            </div>}
            {filterable && <SearchField label="Filter components, binaries or dependencies"
              value={query} onChange={setQuery} />}
            {filterable && !shownComponents.length &&
              <p className="size-note" role="status">No matches. <button className="overview-link" onClick={() => setQuery('')}>Clear filter</button></p>}
            {!drill && !showFiles && shownComponents.length > 0 && <section aria-label="Size by component" className="inspector-section">
              <div className="inspector-rows">
                {shownComponents.map(c => <SizeRow key={c.component} name={c.component}
                  icon={<Box size={17} color={colors.get(c.component) ?? componentHex(c.component)} />}
                  wasm={c.wasmBytes} files={c.fileBytes} scale={scale} partial={c.incomplete} unknown={!measured(c)}
                  detail={componentDetail(c)}
                  action={'View size of ' + c.component} open={() => setScope(c.component)} />)}
              </div>
            </section>}
            {drill && binaries.length > 0 && <section className="inspector-section">
              <h3><Braces size={15} />Wasm binaries <span>{binaries.length}</span></h3>
              <div className="inspector-rows">
                {binaries.map((b, i) => <SizeRow key={i} name={b.name} icon={<Braces size={16} />}
                  wasm={b.bytes} scale={scale} detail={usesLabel(b)} action={'Inspect ' + b.name} open={() => setBinary(b)} />)}
              </div>
            </section>}
            {(drill || showFiles) && files.length > 0 && <section className="inspector-section">
              {drill && <h3><Files size={15} />Mounted files <span>{size.fileCount}</span></h3>}
              <p className="size-note">{selected ? 'Paths inside this component.' : 'One mount path per file.'} {otherCount > 0 && 'Showing the largest ' + files.length + ' files.'}</p>
              <div className="inspector-rows">
                {files.map((f, i) => <SizeRow key={i} name={f.name} icon={<Files size={16} />}
                  files={f.bytes} scale={scale} detail={f.components.join(' · ')} />)}
                {otherCount > 0 && <SizeRow name={'Other files (' + otherCount.toLocaleString() + ')'}
                  icon={<Layers size={16} />} files={otherBytes} scale={scale} />}
              </div>
            </section>}
          </>}
        </div>
      </div>
    </div>
  </Inspector>
}
