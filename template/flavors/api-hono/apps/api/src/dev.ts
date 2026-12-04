import { serve } from '@hono/node-server'

import { app } from './app'
import { env } from './env'

serve({ fetch: app.fetch, port: env.PORT, hostname: env.HOST }, (info) => {
  console.warn(`api listening on http://localhost:${info.port}`)
})
