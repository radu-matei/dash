import type { WasmBinding, WasmFunction } from './client'

/** Match terms across a binding and its methods. A match on the interface
 * itself keeps all of its methods. Otherwise show only matching signatures. */
export function filterBindings(bindings: WasmBinding[], query: string): WasmBinding[] {
  const terms = query.toLowerCase().trim().split(/\s+/)
  if (!terms[0]) return bindings
  return bindings.flatMap(binding => {
    const { name, module, kind, signature, functions } = binding
    const text = [module, name, kind, signature].join(' ').toLowerCase()
    const remaining = terms.filter(term => !text.includes(term))
    if (!remaining.length) return [binding]
    const matches = functions?.filter(fn => {
      const method = declaration(fn).toLowerCase()
      return remaining.every(term => method.includes(term))
    })
    return matches?.length ? [{ ...binding, functions: matches }] : []
  })
}

export function declaration(fn: WasmFunction) {
  return fn.signature ? `${fn.name}: ${fn.signature}` : fn.name
}

/** Count top-level functions and methods inside interfaces separately from
 * the interfaces themselves. A module can also export memories and tables. */
export function bindingCounts(bindings: WasmBinding[]) {
  let interfaces = 0, functions = 0, other = 0
  for (const binding of bindings) {
    if (binding.kind === 'interface') interfaces++
    else if (binding.kind === 'function') functions++
    else other++
    functions += binding.functions?.length ?? 0
  }
  return { interfaces, functions, other }
}
