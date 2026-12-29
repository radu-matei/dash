import type { SpinRuntime } from '../../api/client'
import type { WasmInspection } from './client'

// A P3 guest can still import Preview 2 interfaces. Only the HTTP export
// determines the handler, and dependencies have no independent HTTP worker.
export function httpPolicy(shape: WasmInspection, runtime?: SpinRuntime) {
  if (shape.status !== 'ok') return
  const p3 = shape.exports.some(e => /^wasi:http\/handler@0\.3\.\d+$/.test(e.name))
  const p2 = shape.exports.some(e => /^wasi:http\/incoming-handler@0\.2\.\d+$/.test(e.name))
  if (p3 === p2) return
  if (p2) return { version: 2, fields: [] }
  // Defaults verified against Spin 4.4.0. Preserve CLI ranges as ranges.
  const known = runtime?.version === '4.4.0'
  return { version: 3, fields: [
    ['Requests per instance', runtime?.reuse ?? (known ? '128' : 'Spin default')],
    ['Concurrent requests', runtime?.concurrent ?? (known ? '16' : 'Spin default')],
    ['Idle timeout', runtime?.idleTimeout ?? (known ? '1s' : 'Spin default')],
    ['Request timeout', runtime?.requestTimeout ?? (known ? 'None' : 'Spin default')],
  ] }
}
