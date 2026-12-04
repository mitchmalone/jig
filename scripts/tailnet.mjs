// The tailnet a stamp's dev servers admit (docs/DECISIONS.md, 2026-12-05).
// Next checks the Origin of its dev-only requests, and every tailnet's
// Funnel pages are public at `*.ts.net` names, so admitting `**.ts.net` would
// let any of them read the dev server. Only the stamping user's tailnet is
// admitted: `--tailnet`, else JIG_TAILNET (empty means none), else the
// tailscale CLI's MagicDNS suffix, else none. Zero dependencies.
import { spawnSync } from 'node:child_process'

const TAILNET = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?\.ts\.net$/

// `tail1234` or `tail1234.ts.net` → `tail1234.ts.net`, or null.
const normalize = (value) => {
  const name = value.trim().toLowerCase().replace(/\.$/, '')
  const suffix = name.endsWith('.ts.net') ? name : `${name}.ts.net`
  return TAILNET.test(suffix) ? suffix : null
}

export function parseTailscaleStatus(text) {
  try {
    const status = JSON.parse(text)
    const suffix =
      status?.MagicDNSSuffix || status?.CurrentTailnet?.MagicDNSSuffix
    return typeof suffix === 'string' && suffix ? suffix : null
  } catch {
    return null
  }
}

// The real probe: null when the CLI is missing, logged out or slow.
export function tailscaleSuffix() {
  const result = spawnSync('tailscale', ['status', '--json'], {
    encoding: 'utf8',
    timeout: 5000,
  })
  if (result.error || result.status !== 0) return null
  return parseTailscaleStatus(result.stdout)
}

export function resolveTailnet({ flag, env, probe = tailscaleSuffix }) {
  const named = (value, source) => {
    const suffix = normalize(value)
    if (!suffix)
      throw new Error(
        `${source} "${value}" is not a tailnet name: give its MagicDNS suffix, e.g. tail1234.ts.net`,
      )
    return { suffix, source }
  }
  if (flag !== undefined) return named(flag, '--tailnet')
  if (env !== undefined) return env === '' ? null : named(env, 'JIG_TAILNET')
  const probed = probe()
  const suffix = probed && normalize(probed)
  return suffix ? { suffix, source: 'tailscale status' } : null
}
