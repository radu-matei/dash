export interface WasmFunction {
  name: string
  signature: string
}

export interface WasmBinding {
  kind: string
  name: string
  module?: string
  signature?: string
  functions?: WasmFunction[]
}

export interface WasmInspection {
  component: string
  dependency?: string
  status: 'ok' | 'missing' | 'remote' | 'unsupported' | 'tool-unavailable' | 'too-large' | 'error'
  message?: string
  format?: 'module' | 'component'
  cached?: boolean
  sizeBytes?: number
  wasi: string[]
  imports: WasmBinding[]
  exports: WasmBinding[]
  wit?: string
  truncated?: boolean
}

// Use manifest identifiers. The dashboard resolves the binary on the server.
export async function inspectWasm(component: string, dependency?: string, signal?: AbortSignal): Promise<WasmInspection> {
  const params = new URLSearchParams({ component })
  if (dependency) params.set('dependency', dependency)
  const res = await fetch('/api/wasm?' + params, { signal })
  if (!res.ok) {
    const body = await res.json().catch(() => null)
    throw new Error(body?.error || res.statusText || 'Could not inspect this binary.')
  }
  const result: WasmInspection = await res.json()
  return { ...result, wasi: result.wasi ?? [], imports: result.imports ?? [], exports: result.exports ?? [] }
}
