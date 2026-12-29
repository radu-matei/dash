import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'

// Exercise the same TypeScript modules Vite builds, including their local imports.
export async function loadModule(path) {
  const { outputFiles } = await build({
    absWorkingDir: fileURLToPath(new URL('../', import.meta.url)),
    entryPoints: [path], bundle: true, write: false, format: 'esm', platform: 'node',
  })
  return import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'))
}
