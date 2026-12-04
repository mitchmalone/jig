import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react()],
  server: {
    // The project's own port; the dev script sets the bind address.
    port: {{PORT_WEB}},
    strictPort: true,
{{VITE_ALLOWED_HOSTS}}
    // Same-origin API during dev; the browser never calls services directly.
    proxy: { '/api': 'http://localhost:{{PORT_API}}' },
  },
})
