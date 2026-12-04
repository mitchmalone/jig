import type { NextConfig } from 'next'

const nextConfig: NextConfig = {
  // Static-first: fully prerendered. Removing this is a recorded deviation.
  output: 'export',
  // The dev server listens beyond loopback (see the dev script); let pages
  // opened at the machine's MagicDNS name reach its dev-only endpoints.
  allowedDevOrigins: ['**.ts.net'],
}

export default nextConfig
