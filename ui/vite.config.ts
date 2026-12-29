import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'
import { icons } from '@iconify-json/simple-icons'

// Bundle only the icons we use. No remote icon lookups on a local dashboard.
const names = ['files', 'typescript', 'javascript', 'rust', 'go', 'python', 'dotnet', 'openjdk', 'redis', 'mqtt', 'rabbitmq']
const localIcons = Object.fromEntries(names.map(name => [
  'simple-icons:' + name, { width: icons.width, height: icons.height, ...icons.icons[name] },
]))

export default defineConfig({
  plugins: [react()],
  define: { __LOCAL_ICONS__: JSON.stringify(localIcons) },
  build: {
    // Output directly into the Go embed directory
    outDir: path.resolve(__dirname, '../internal/server/ui/dist'),
    emptyOutDir: true,
  },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://localhost:3001',
    },
  },
})
