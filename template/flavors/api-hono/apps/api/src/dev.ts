import { serve } from '@hono/node-server'

import { app } from './app'
import { env } from './env'

// 0.0.0.0 is every interface; localhost is one of them and opens in a browser.
const host = env.DEV_HOST === '0.0.0.0' ? 'localhost' : env.DEV_HOST

serve({ fetch: app.fetch, port: env.PORT, hostname: env.DEV_HOST }, (info) => {
  console.warn(`api listening on http://${host}:${info.port}`)
})
