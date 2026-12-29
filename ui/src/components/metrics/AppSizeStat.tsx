import { useEffect, useState } from 'react'
import { ArrowRight, Package } from 'lucide-react'
import { getAppSize, type AppSize } from '../../api/client'
import { amount, bytes, measured } from './size'
import AppSizeInspector from './AppSizeInspector'

// This scan can include a large directory tree. Keep it independent of the
// three-second telemetry poll. Recheck on mount, rebuild and manual refresh.
export default function AppSizeStat({ status, refresh }: { status?: string; refresh: number }) {
  const [size, setSize] = useState<AppSize | null>()
  const [open, setOpen] = useState(false)
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    if (status === 'building' || status === 'restarting') return
    const ctrl = new AbortController()
    getAppSize(ctrl.signal).then(result => {
      if (!ctrl.signal.aborted) setSize(result)
    }).catch(() => {
      if (!ctrl.signal.aborted) { setSize(null); setOpen(false) }
    })
    return () => ctrl.abort()
  }, [status, refresh, retry])

  let detail = size === null ? 'Retry measurement' : 'Measuring…'
  if (size) {
    detail = !measured(size) ? 'Size unavailable' : size.fileCount
      ? bytes(size.wasmBytes) + ' Wasm · ' + bytes(size.fileBytes) + ' files'
      : size.wasmCount + (size.wasmCount === 1 ? ' Wasm binary' : ' unique Wasm binaries')
  }

  return <>
    <button className="metrics-stat app-size" type="button" disabled={size === undefined}
      aria-haspopup={size ? 'dialog' : undefined} title={size ? 'View app size breakdown' : undefined}
      onClick={() => {
        if (size) setOpen(true)
        else { setSize(undefined); setRetry(n => n + 1) }
      }}>
      <span><Package size={15} />App size{size?.incomplete && measured(size) && <small className="badge-amber">Partial</small>}
        {size && <ArrowRight size={14} className="ml-auto" />}</span>
      <strong>{size ? amount(size) : '—'}</strong>
      <span>{detail}</span>
    </button>
    {open && size && <AppSizeInspector appSize={size} close={() => setOpen(false)} />}
  </>
}
