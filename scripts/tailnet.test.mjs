// Which tailnet a stamp's dev servers admit. The tailscale CLI is injected:
// no test runs it.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { parseTailscaleStatus, resolveTailnet } from './tailnet.mjs'

const never = () => assert.fail('the tailscale CLI was asked')

describe('resolveTailnet', () => {
  it('takes --tailnet first, short or full', () => {
    for (const flag of ['tail1234', 'tail1234.ts.net', 'TAIL1234.ts.net.'])
      assert.deepEqual(resolveTailnet({ flag, env: 'other', probe: never }), {
        suffix: 'tail1234.ts.net',
        source: '--tailnet',
      })
  })

  it('takes JIG_TAILNET next; empty means none', () => {
    assert.deepEqual(resolveTailnet({ env: 'tail1234', probe: never }), {
      suffix: 'tail1234.ts.net',
      source: 'JIG_TAILNET',
    })
    assert.equal(resolveTailnet({ env: '', probe: never }), null)
  })

  it('asks the tailscale CLI last, and copes with its absence', () => {
    assert.deepEqual(resolveTailnet({ probe: () => 'tail1234.ts.net' }), {
      suffix: 'tail1234.ts.net',
      source: 'tailscale status',
    })
    assert.equal(resolveTailnet({ probe: () => null }), null)
  })

  it('refuses anything but one tailnet label under ts.net', () => {
    for (const flag of ['ts.net', 'a.b.ts.net', '*.ts.net', 'evil.com', '-a'])
      assert.throws(() => resolveTailnet({ flag, probe: never }), /--tailnet/)
    assert.throws(
      () => resolveTailnet({ env: 'evil.com', probe: never }),
      /JIG_TAILNET/,
    )
  })

  it('ignores a probe answer that is not a tailnet name', () => {
    assert.equal(resolveTailnet({ probe: () => 'example.com' }), null)
  })
})

describe('parseTailscaleStatus', () => {
  it('reads MagicDNSSuffix', () => {
    const json = JSON.stringify({ MagicDNSSuffix: 'tail1234.ts.net' })
    assert.equal(parseTailscaleStatus(json), 'tail1234.ts.net')
  })

  it('falls back to CurrentTailnet', () => {
    const json = JSON.stringify({
      CurrentTailnet: { MagicDNSSuffix: 'tail1234.ts.net' },
    })
    assert.equal(parseTailscaleStatus(json), 'tail1234.ts.net')
  })

  it('returns null for output it cannot read', () => {
    for (const text of ['', 'not json', '{}', '{"MagicDNSSuffix": 3}'])
      assert.equal(parseTailscaleStatus(text), null)
  })
})
