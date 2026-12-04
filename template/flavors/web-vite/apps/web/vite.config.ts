import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react()],
  server: {
    // Listen beyond loopback, on the project's own port, so the app is
    // reachable over the Tailnet; .ts.net admits its MagicDNS names.
    host: true,
    port: {{PORT_WEB}},
    strictPort: true,
    allowedHosts: ['.ts.net'],
    // Same-origin API during dev; the browser never calls services directly.
    proxy: { '/api': 'http://localhost:{{PORT_API}}' },
  },
})
