import { z } from 'zod'

// The only file that reads process.env. Everything else imports `env`.
const envSchema = z.object({
  NODE_ENV: z
    .enum(['development', 'test', 'production'])
    .default('development'),
  PORT: z.coerce.number().default({{PORT_API}}),
  // Every interface, for the Tailnet; HOST=127.0.0.1 on an untrusted network.
  HOST: z.string().default('0.0.0.0'),
})

export const env = envSchema.parse(process.env)
