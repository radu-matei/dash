import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadModule } from './load-module.mjs'

const { witTokens } = await loadModule('src/components/wasm/witTokens.ts')

function lex(source) {
  const tokens = witTokens(source)
  assert.equal(tokens.map(token => token.text).join(''), source)
  return tokens
}

test('wasm-tools declarations distinguish package versions, attributes and escaped names', () => {
  const tokens = lex([
    'package root:component;',
    'world root {',
    '  import wasi:io/poll@0.2.9;',
    '  export wasi:http/handler@0.3.0-rc.2+local;',
    '}',
    '@since(version = 0.3.0)',
    'interface types {',
    '  flags mode { read, write }',
    '  variant outcome { done, failed(error-context) }',
    '  resource pollable { constructor(); }',
    '  wait-for: async func(%type: borrow<pollable>) -> future<result<stream<u8>, _>>;',
    '}',
  ].join('\r\n'))
  const byKind = kind => tokens.filter(token => token.kind === kind).map(token => token.text)
  assert.deepEqual(byKind('keyword'), [
    'package', 'world', 'import', 'export', 'interface', 'flags', 'variant', 'resource', 'constructor', 'async', 'func',
  ])
  assert.deepEqual(byKind('type'), ['error-context', 'borrow', 'future', 'result', 'stream', 'u8', '_'])
  assert.deepEqual(byKind('number'), ['@0.2.9', '@0.3.0-rc.2+local', '0.3.0'])
  assert.deepEqual(byKind('attribute'), ['@since'])
  assert.ok(byKind('name').includes('wait-for'))
  assert.ok(byKind('name').includes('%type'))
  assert.ok(byKind('punctuation').includes('->'))
})

test('comments and quoted strings keep literal text and nested delimiters intact', () => {
  const doc = '/// docs for func 🧩'
  const block = '/* world /* import */ export */'
  const quoted = '"a \\"quoted\\" value // <script>"'
  const tokens = lex(doc + '\n' + block + '\n' + quoted + '\nfunc()')
  assert.deepEqual(tokens.filter(t => t.kind === 'comment').map(t => t.text), [doc, block])
  assert.deepEqual(tokens.filter(t => t.kind === 'string').map(t => t.text), [quoted])
  assert.deepEqual(tokens.filter(t => t.kind === 'keyword').map(t => t.text), ['func'])
})

test('partial inspection results, unrecognized characters and empty files round trip', () => {
  assert.deepEqual(lex(''), [])
  lex('💡\t!%unknown? "unfinished\\')
  const fragment = '/*'.repeat(5000) + ' unfinished'
  assert.deepEqual(lex(fragment), [{ kind: 'comment', text: fragment }])
})
