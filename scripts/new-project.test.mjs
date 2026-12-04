// Generator tests: stamp into a temp dir without installing anything.
// The slow stamp-install-verify pass lives in smoke.mjs.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  mkdirSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { withoutRepoGitEnv } from './git-env.mjs'
import { parseXcodeProbe } from './xcode-status.mjs'

const jigRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const scratch = mkdtempSync(join(tmpdir(), 'jig-test-'))
after(() => rmSync(scratch, { recursive: true, force: true }))

// Every stamp here allocates from a scratch registry. The jig's own
// ports.json is a record of real projects; a test that wrote it would hand a
// real block to `my-thing`.
const realRegistry = join(jigRoot, 'ports.json')
const readRealRegistry = () =>
  existsSync(realRegistry) ? readFileSync(realRegistry, 'utf8') : null
const realRegistryBefore = readRealRegistry()
after(() => assert.equal(readRealRegistry(), realRegistryBefore))
const testRegistry = join(scratch, 'ports.json')

const isMac = process.platform === 'darwin'
const PNPM = ['--flavors', 'www-next,api-hono,web-vite', '--layers', 'ci,public']
const BUN = ['--flavors', 'tui-bun', '--layers', 'ci,public']
const SWIFT = ['--flavors', 'desktop-swift', '--layers', 'public']

// No test asks the real tailscale CLI for a tailnet: an empty JIG_TAILNET
// means none, and a test that wants one sets it or passes --tailnet.
const stampEnv = { ...process.env, JIG_TAILNET: '' }

let counter = 0
function stamp(name, extra = [], { root = jigRoot, env = {} } = {}) {
  const dir = join(scratch, `stamp-${counter++}`)
  const result = spawnSync(
    process.execPath,
    [
      join(root, 'scripts', 'new-project.mjs'),
      '--name',
      name,
      '--dir',
      dir,
      '--no-git',
      '--registry',
      testRegistry,
      ...extra,
    ],
    { encoding: 'utf8', env: { ...stampEnv, ...env } },
  )
  return {
    dir,
    status: result.status,
    stderr: result.stderr,
    stdout: result.stdout,
  }
}

function stampOk(name, extra, options) {
  const result = stamp(name, extra, options)
  assert.equal(result.status, 0, result.stderr)
  return result.dir
}

function files(dir) {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
}

const read = (dir, path) => readFileSync(join(dir, path), 'utf8')
const TOKEN = /\{\{\s*[A-Z][A-Z0-9_]*\s*\}\}/

describe('placeholders', () => {
  const compositions = { pnpm: PNPM, bun: BUN, ...(isMac && { swift: SWIFT }) }
  for (const [label, extra] of Object.entries(compositions)) {
    it(`leaves no placeholder in a ${label} stamp`, () => {
      const dir = stampOk('my-thing', extra)
      const leftovers = files(dir).filter(
        (path) => TOKEN.test(path) || TOKEN.test(readFileSync(path, 'utf8')),
      )
      assert.deepEqual(leftovers, [])
    })
  }

  it('fails the stamp when a template placeholder cannot be substituted', () => {
    // The original bug: a formatter reshaped the token inside JSX.
    const root = join(scratch, 'jig-copy')
    for (const part of ['scripts', 'template', 'AGENTS.md'])
      cpSync(join(jigRoot, part), join(root, part), { recursive: true })
    writeFileSync(
      join(root, 'template/flavors/web-vite/apps/web/src/app.tsx'),
      'export const App = () => <h1>{{ PROJECT_NAME }}</h1>\n',
    )
    const result = stamp('my-thing', ['--flavors', 'web-vite'], { root })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /unsubstituted placeholder/)
    assert.match(result.stderr, /apps\/web\/src\/app\.tsx/)
  })

  it('vendors the standard verbatim', () => {
    const dir = stampOk('my-thing')
    const standard = readFileSync(join(jigRoot, 'AGENTS.md'), 'utf8')
    assert.ok(read(dir, 'docs/STANDARDS.md').endsWith(standard))
  })
})

describe('project name', () => {
  for (const name of ['my-', 'a--b', '-a', 'My-Thing', '1st'])
    it(`rejects "${name}" before writing anything`, () => {
      const result = stamp(name)
      assert.notEqual(result.status, 0)
      assert.match(result.stderr, /kebab-case/)
      assert.equal(existsSync(result.dir), false)
    })

  it('derives a human title from the kebab name', () => {
    const dir = stampOk('my-thing', PNPM)
    assert.match(read(dir, 'apps/web/index.html'), /<title>My Thing<\/title>/)
    assert.match(read(dir, 'apps/web/src/app.tsx'), /'My Thing'/)
    assert.match(read(dir, 'apps/www/src/app/layout.tsx'), /title: 'My Thing'/)
    assert.match(read(dir, 'apps/www/src/app/page.tsx'), /'My Thing'/)
    assert.match(read(dir, 'AGENTS.md'), /^# AGENTS\.md — My Thing$/m)
    assert.match(read(dir, 'package.json'), /"name": "my-thing"/)
  })

  it('takes an explicit --title', () => {
    const dir = stampOk('my-thing', [...PNPM, '--title', 'MyThing 2.0'])
    assert.match(read(dir, 'apps/web/index.html'), /<title>MyThing 2\.0</)
  })

  it('rejects a title that would break out of a string or tag', () => {
    const result = stamp('my-thing', ['--title', "Mitch's <App>"])
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /--title/)
  })
})

describe('composition', () => {
  it('keeps the Bun hooks when the public layer is added', () => {
    const dir = stampOk('my-thing', BUN)
    const hooks = read(dir, 'lefthook.yml')
    assert.match(hooks, /bunx eslint/)
    assert.doesNotMatch(hooks, /pnpm/)
    assert.match(read(dir, '.lefthook/gitleaks.yml'), /gitleaks/)
    assert.deepEqual(readdirSync(join(dir, '.github/workflows')).sort(), [
      'gitleaks.yml',
      'release.yml',
      'verify.yml',
    ])
    assert.match(read(dir, '.github/workflows/verify.yml'), /setup-bun/)
  })

  it('only adds gitleaks with the public layer', () => {
    const dir = stampOk('my-thing', ['--flavors', 'web-vite'])
    assert.equal(existsSync(join(dir, '.lefthook')), false)
    assert.equal(existsSync(join(dir, '.github/workflows/gitleaks.yml')), false)
  })

  it('runs gitleaks in CI with the public layer, with or without ci', () => {
    for (const layers of ['public', 'ci,public']) {
      const dir = stampOk('my-thing', [
        '--flavors',
        'web-vite',
        '--layers',
        layers,
      ])
      const workflow = read(dir, '.github/workflows/gitleaks.yml')
      // The whole history, not just the tip: a secret removed in a later
      // commit is still in the repo.
      assert.match(workflow, /fetch-depth: 0/)
      assert.match(workflow, /gitleaks git .*--redact/)
      // The CLI from a pinned, checksummed release: gitleaks-action needs a
      // paid license for organization repos.
      assert.doesNotMatch(workflow, /gitleaks\/gitleaks-action/)
      assert.match(workflow, /GITLEAKS_VERSION: \d+\.\d+\.\d+/)
      assert.match(workflow, /sha256sum --check/)
      // Bounded: a hung download or scan can't eat runner minutes, and a
      // newer push to the same PR cancels the stale run.
      assert.match(workflow, /timeout-minutes: \d+/)
      assert.match(workflow, /concurrency:/)
      assert.match(workflow, /cancel-in-progress:/)
    }
  })

  it('stamps desktop-swift with the public layer', { skip: !isMac }, () => {
    const dir = stampOk('my-thing', SWIFT)
    assert.match(read(dir, 'lefthook.yml'), /swift-format/)
    assert.match(read(dir, '.lefthook/gitleaks.yml'), /gitleaks/)
    assert.deepEqual(readdirSync(join(dir, '.github/workflows')).sort(), [
      'gitleaks.yml',
      'release.yml',
    ])
  })

  it('refuses the ci layer on desktop-swift before writing anything', () => {
    const result = stamp('my-thing', [
      '--flavors',
      'desktop-swift',
      '--layers',
      'ci',
    ])
    assert.notEqual(result.status, 0)
    assert.equal(existsSync(result.dir), false)
  })
})

describe('node version', () => {
  // One file names the Node major: the jig owns it, so a re-stamp moves
  // every project. engines and CI follow it rather than repeating a number.
  const NODE = '26'

  it('pins the stamp to the current LTS in .node-version', () => {
    const dir = stampOk('my-thing', PNPM)
    assert.equal(read(dir, '.node-version'), `${NODE}\n`)
    assert.equal(
      JSON.parse(read(dir, 'package.json')).engines.node,
      `>=${NODE}`,
    )
  })

  it('has CI read the version from .node-version', () => {
    const dir = stampOk('my-thing', PNPM)
    const workflow = read(dir, '.github/workflows/verify.yml')
    assert.match(workflow, /node-version-file: \.node-version/)
    assert.doesNotMatch(workflow, /node-version: /)
  })

  it('types every package against the same Node major', () => {
    const dir = stampOk('my-thing', PNPM)
    const pins = files(dir)
      .filter((path) => path.endsWith('package.json'))
      .flatMap((path) => {
        const manifest = JSON.parse(readFileSync(path, 'utf8'))
        return [manifest.dependencies, manifest.devDependencies]
          .map((deps) => deps?.['@types/node'])
          .filter(Boolean)
      })
    assert.ok(pins.length > 0)
    for (const pin of pins) assert.equal(pin, `^${NODE}.0.0`)
  })

  it(
    'pins the Swift stamp too: its tooling runs on Node',
    { skip: !isMac },
    () => {
      const dir = stampOk('my-thing', SWIFT)
      assert.equal(read(dir, '.node-version'), `${NODE}\n`)
      assert.equal(
        JSON.parse(read(dir, 'package.json')).engines.node,
        `>=${NODE}`,
      )
    },
  )

  it('pins Node in a Bun stamp too: scripts/session.mjs runs on Node', () => {
    const dir = stampOk('my-thing', BUN)
    assert.equal(read(dir, '.node-version'), `${NODE}\n`)
    const workflow = read(dir, '.github/workflows/verify.yml')
    assert.match(workflow, /setup-bun/)
    assert.match(workflow, /node-version-file: \.node-version/)
    assert.doesNotMatch(workflow, /node-version: /)
  })

  it('pins every app Vercel builds to the Node major', () => {
    // Vercel ignores .node-version: engines.node in the manifest it builds
    // from overrides the project's Node setting.
    const dir = stampOk('my-thing', PNPM)
    for (const app of ['apps/www', 'apps/web', 'apps/api']) {
      const manifest = JSON.parse(read(dir, `${app}/package.json`))
      assert.equal(manifest.engines?.node, `${NODE}.x`, app)
    }
  })

  it('runs the jig itself on the Node it stamps', () => {
    assert.equal(read(jigRoot, '.node-version'), `${NODE}\n`)
    assert.equal(
      JSON.parse(read(jigRoot, 'package.json')).engines.node,
      `>=${NODE}`,
    )
    const workflow = read(jigRoot, '.github/workflows/verify.yml')
    assert.match(workflow, /node-version-file: \.node-version/)
    assert.doesNotMatch(workflow, /node-version: /)
  })
})

describe('deploy topology', () => {
  it('stamps web and api as services of one Vercel project', () => {
    const dir = stampOk('my-thing', PNPM)
    const config = JSON.parse(read(dir, 'vercel.json'))
    assert.deepEqual(Object.keys(config.services).sort(), ['api', 'web'])
    assert.equal(config.services.api.root, 'apps/api')
    assert.ok(existsSync(join(dir, 'apps/api', config.services.api.entrypoint)))
    assert.deepEqual(config.rewrites[0], {
      source: '/api/(.*)',
      destination: { service: 'api' },
    })
    assert.equal(existsSync(join(dir, 'apps/api/vercel.json')), false)
    assert.ok(existsSync(join(dir, 'apps/api/src/deploy.test.ts')))
  })

  it('gives every Vercel build an ignore step', () => {
    const dir = stampOk('my-thing', PNPM)
    const app = JSON.parse(read(dir, 'vercel.json'))
    for (const service of Object.values(app.services))
      assert.match(service.ignoreCommand, /git diff --quiet/)
    const www = JSON.parse(read(dir, 'apps/www/vercel.json'))
    assert.match(www.ignoreCommand, /:\/apps\/www/)
  })

  // Vercel skips the build when the ignore step exits 0. Comparing against
  // HEAD^ cancelled a first deployment whose commit did not touch the app,
  // and missed changes in a push of several commits; the last deployed
  // commit is $VERCEL_GIT_PREVIOUS_SHA.
  it('builds unless nothing the app depends on changed since the last deployment', () => {
    const dir = stampOk('my-thing', PNPM)
    const app = JSON.parse(read(dir, 'vercel.json'))
    const www = JSON.parse(read(dir, 'apps/www/vercel.json'))
    const steps = {
      web: [app.services.web.ignoreCommand, 'apps/web/x'],
      api: [app.services.api.ignoreCommand, 'apps/api/x'],
      www: [www.ignoreCommand, 'apps/www/x'],
    }
    const env = {
      ...Object.fromEntries(
        Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
      ),
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@jig.invalid',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@jig.invalid',
    }
    const repo = join(scratch, `ignore-${counter++}`)
    mkdirSync(join(repo, 'apps/www'), { recursive: true })
    const git = (...args) =>
      spawnSync('git', args, { cwd: repo, encoding: 'utf8', env }).stdout.trim()
    const commit = (path) => {
      mkdirSync(dirname(join(repo, path)), { recursive: true })
      writeFileSync(join(repo, path), `${counter++}`)
      git('add', '-A')
      git('commit', '-q', '--no-verify', '-m', path)
      return git('rev-parse', 'HEAD')
    }
    git('init', '-q', '-b', 'main')
    const run = (command, cwd, previous) =>
      spawnSync('sh', ['-c', command], {
        cwd,
        env:
          previous === undefined
            ? env
            : { ...env, VERCEL_GIT_PREVIOUS_SHA: previous },
      }).status
    const builds = (name, previous) => {
      const [command] = steps[name]
      const cwd = join(repo, name === 'www' ? 'apps/www' : '')
      return run(command, cwd, previous) !== 0
    }

    for (const [name, [, file]] of Object.entries(steps)) {
      const base = commit('README.md')
      commit(file)
      commit('README.md')
      assert.equal(builds(name), true, `${name}: no previous deployment`)
      assert.equal(builds(name, base), true, `${name}: changed two commits back`)
      assert.equal(builds(name, 'f'.repeat(40)), true, `${name}: unknown commit`)
      const last = git('rev-parse', 'HEAD')
      commit('README.md')
      assert.equal(builds(name, last), false, `${name}: nothing it uses changed`)
    }
  })

  it('leaves the deploy wiring out of an API-only stamp', () => {
    const dir = stampOk('my-thing', ['--flavors', 'api-hono'])
    assert.equal(existsSync(join(dir, 'vercel.json')), false)
    assert.equal(existsSync(join(dir, 'apps/api/src/deploy.test.ts')), false)
    assert.ok(existsSync(join(dir, 'apps/api/src/index.ts')))
  })
})

describe('stamped docs and env', () => {
  it('names the gate with the pnpm toolchain', () => {
    const dir = stampOk('my-thing', PNPM)
    assert.match(read(dir, 'AGENTS.md'), /`pnpm verify`/)
    assert.match(read(dir, 'CONTRIBUTING.md'), /`pnpm install`/)
  })

  it('names the gate with the Bun toolchain', () => {
    const dir = stampOk('my-thing', BUN)
    assert.match(read(dir, 'AGENTS.md'), /`bun run verify`/)
    assert.doesNotMatch(read(dir, 'AGENTS.md'), /pnpm/)
    assert.match(read(dir, 'CONTRIBUTING.md'), /`bun install`/)
  })

  it('ships the Infisical recipe, not dotenv examples', () => {
    const dir = stampOk('my-thing', PNPM)
    assert.match(read(dir, '.envrc.example'), /infisical export/)
    assert.equal(existsSync(join(dir, '.env.api.example')), false)
    assert.match(read(dir, '.gitignore'), /^\.envrc$/m)
  })
})

describe('session system', () => {
  it('stamps the two session commands and the script they drive', () => {
    const dir = stampOk('my-thing')
    for (const skill of ['session-start', 'session-end'])
      assert.match(
        read(dir, `.claude/skills/${skill}/SKILL.md`),
        new RegExp(`^---\\nname: ${skill}\\n`),
      )
    assert.match(read(dir, 'scripts/session.mjs'), /^#!\/usr\/bin\/env node/)
  })

  it('points the project at its own channel and backlog entries', () => {
    const dir = stampOk('my-thing', ['--title', 'MyThing'])
    assert.deepEqual(JSON.parse(read(dir, 'session.config.json')), {
      board: { scope: 'ramenamok', channel: 'my-thing' },
      backlog: {
        dataSource: '41f3d7d1-79ad-8045-a361-000b56ae7f12',
        project: 'MyThing',
      },
    })
  })

  it("takes another owner's team and backlog", () => {
    const dir = stampOk('my-thing', [
      '--board-scope',
      'acme',
      '--backlog',
      'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    ])
    const config = JSON.parse(read(dir, 'session.config.json'))
    assert.equal(config.board.scope, 'acme')
    assert.equal(
      config.backlog.dataSource,
      'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    )
  })

  it('rejects settings that would break the stamped JSON', () => {
    for (const flag of ['--board-scope', '--backlog']) {
      const result = stamp('my-thing', [flag, 'a"b'])
      assert.notEqual(result.status, 0)
      assert.match(result.stderr, new RegExp(flag))
    }
  })

  it('keeps decisions in the repo and nothing else of the old docs system', () => {
    const dir = stampOk('my-thing', PNPM)
    assert.ok(existsSync(join(dir, 'docs/DECISIONS.md')))
    for (const retired of ['STATUS.md', 'ROADMAP.md', 'JOURNAL.md', 'plans'])
      assert.equal(existsSync(join(dir, 'docs', retired)), false, retired)
  })

  it('leaves no pointer to a retired doc anywhere in a stamp', () => {
    const dir = stampOk('my-thing', PNPM)
    const stale = files(dir).filter((path) =>
      /docs\/(STATUS|ROADMAP|JOURNAL)\.md|docs\/plans|plans\/active/.test(
        readFileSync(path, 'utf8'),
      ),
    )
    assert.deepEqual(stale, [])
  })

  it('names the session commands in the stamped AGENTS.md', () => {
    const agents = read(stampOk('my-thing'), 'AGENTS.md')
    assert.match(agents, /\/session-start/)
    assert.match(agents, /\/session-end/)
    assert.match(agents, /`my-thing`/)
  })

  it('gives public repos a curated learnings file, private repos none', () => {
    assert.ok(existsSync(join(stampOk('my-thing', PNPM), 'docs/LEARNINGS.md')))
    assert.equal(
      existsSync(join(stampOk('my-thing'), 'docs/LEARNINGS.md')),
      false,
    )
  })

  // Stamping Swift runs swift-format, which only a Mac has.
  it(
    'keeps the session script beside the Swift flavor scripts',
    { skip: !isMac },
    () => {
    const dir = stampOk('my-thing', ['--flavors', 'desktop-swift'])
    assert.ok(existsSync(join(dir, 'scripts/session.mjs')))
    assert.ok(existsSync(join(dir, 'scripts/xcode.mjs')))
    },
  )
})

describe('port registry', () => {
  // A fresh registry per test: the allocation is the behaviour under test.
  function registry(projects = {}, range = { first: 13000, last: 14999 }) {
    const path = join(scratch, `ports-${counter++}.json`)
    writeFileSync(
      path,
      `${JSON.stringify({ range, blockSize: 10, projects }, null, 2)}\n`,
    )
    return path
  }
  const projects = (path) => JSON.parse(readFileSync(path, 'utf8')).projects
  const portBase = (dir) => JSON.parse(read(dir, '.jig.json')).portBase

  it('gives the first stamp the first block and records it in the jig', () => {
    const ports = registry()
    const result = stamp('my-thing', [...PNPM, '--registry', ports])
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(projects(ports)['my-thing'], { base: 13000 })
    assert.equal(portBase(result.dir), 13000)
    assert.match(result.stdout, /13000–13009/)
    assert.ok(result.stdout.includes(`${ports}: commit it in the jig`))
  })

  it('takes the next free block, stepping over legacy ports', () => {
    const ports = registry({
      first: { base: 13000 },
      legacy: { ports: [13015], note: 'picked by hand' },
    })
    const dir = stampOk('my-thing', ['--registry', ports])
    assert.equal(portBase(dir), 13020)
    assert.deepEqual(Object.keys(projects(ports)), [
      'first',
      'legacy',
      'my-thing',
    ])
  })

  it('writes the block into each dev server, bound beyond loopback', () => {
    const ports = registry({ first: { base: 13000 } })
    const dir = stampOk('my-thing', [...PNPM, '--registry', ports])
    // DEV_HOST overrides the bind address: 127.0.0.1 on untrusted wifi. Not
    // HOST, which tcsh and some CI images set to the machine's hostname.
    const www = JSON.parse(read(dir, 'apps/www/package.json'))
    assert.equal(www.scripts.dev, 'next dev -H ${DEV_HOST:-0.0.0.0} -p 13010')
    const web = JSON.parse(read(dir, 'apps/web/package.json'))
    assert.equal(web.scripts.dev, 'vite --host ${DEV_HOST:-0.0.0.0}')
    const vite = read(dir, 'apps/web/vite.config.ts')
    assert.doesNotMatch(vite, /host: true/)
    assert.match(vite, /port: 13011,/)
    assert.match(vite, /strictPort: true,/)
    assert.match(vite, /'\/api': 'http:\/\/localhost:13012'/)
    const env = read(dir, 'apps/api/src/env.ts')
    assert.match(env, /PORT: z\.coerce\.number\(\)\.default\(13012\)/)
    assert.match(env, /DEV_HOST: z\.string\(\)\.default\('0\.0\.0\.0'\)/)
    assert.doesNotMatch(env, /^\s*HOST:/m)
    const dev = read(dir, 'apps/api/src/dev.ts')
    assert.match(dev, /hostname: env\.DEV_HOST/)
    // It logs the address it bound, not always localhost.
    assert.match(dev, /env\.DEV_HOST === '0\.0\.0\.0'/)
  })

  // Next checks the Origin of dev-only requests; every tailnet's Funnel
  // pages are public at ts.net names, so `**.ts.net` admits any of them.
  it("admits only the stamping user's tailnet", () => {
    const ports = registry()
    for (const [name, extra, env] of [
      ['by-flag', ['--tailnet', 'tail1234'], {}],
      ['by-full-name', ['--tailnet', 'tail1234.ts.net'], {}],
      ['by-env', [], { JIG_TAILNET: 'tail1234.ts.net' }],
    ]) {
      const result = stamp(name, [...PNPM, '--registry', ports, ...extra], {
        env,
      })
      assert.equal(result.status, 0, `${name}: ${result.stderr}`)
      const next = read(result.dir, 'apps/www/next.config.ts')
      assert.match(next, /allowedDevOrigins: \['\*\*\.tail1234\.ts\.net'\],/)
      assert.doesNotMatch(next, /'\*\*\.ts\.net'/)
      const vite = read(result.dir, 'apps/web/vite.config.ts')
      assert.match(vite, /allowedHosts: \['\.tail1234\.ts\.net'\],/)
      assert.doesNotMatch(vite, /'\.ts\.net'/)
      assert.match(result.stdout, /tailnet: +tail1234\.ts\.net/)
    }
  })

  it('omits ts.net origins without a tailnet, and says so', () => {
    const result = stamp('my-thing', [...PNPM, '--registry', registry()])
    assert.equal(result.status, 0, result.stderr)
    const next = read(result.dir, 'apps/www/next.config.ts')
    assert.doesNotMatch(next, /^\s*allowedDevOrigins/m)
    const vite = read(result.dir, 'apps/web/vite.config.ts')
    assert.doesNotMatch(vite, /^\s*allowedHosts/m)
    assert.match(result.stdout, /tailnet: +none/)
    assert.match(result.stdout, /--tailnet/)
    assert.match(read(result.dir, 'AGENTS.md'), /no tailnet/i)
  })

  it('refuses a --tailnet that is not a tailnet name', () => {
    for (const name of ['ts.net', 'a.b.ts.net', '*.ts.net', 'evil.com']) {
      const result = stamp('my-thing', [...PNPM, '--tailnet', name])
      assert.notEqual(result.status, 0, name)
      assert.match(result.stderr, /--tailnet/)
      assert.equal(existsSync(result.dir), false)
    }
  })

  it('lists the ports in the stamped AGENTS.md, for the servers it has', () => {
    const ports = registry()
    const full = read(
      stampOk('my-thing', [...PNPM, '--registry', ports, '--tailnet', 'tl']),
      'AGENTS.md',
    )
    assert.match(full, /^## Local ports$/m)
    assert.match(full, /`13000`–`13009`/)
    assert.match(full, /^- `13000` www/m)
    assert.match(full, /^- `13001` web/m)
    assert.match(full, /^- `13002` api/m)
    // The trade-off of listening on every interface, and the way out.
    assert.match(full, /every interface/)
    assert.match(full, /public wifi/)
    assert.match(full, /DEV_HOST=127\.0\.0\.1/)
    assert.doesNotMatch(full, /(?<!DEV_)HOST=/)
    assert.match(full, /MagicDNS name/)
    assert.match(full, /tl\.ts\.net/)
    const web = read(
      stampOk('web-only', ['--flavors', 'web-vite', '--registry', ports]),
      'AGENTS.md',
    )
    assert.match(web, /^- `13011` web/m)
    assert.doesNotMatch(web, /` www|` api/)
  })

  it('says nothing about listening when the stamp has no dev server', () => {
    const text = read(
      stampOk('no-servers', ['--registry', registry()]),
      'AGENTS.md',
    )
    assert.match(text, /^## Local ports$/m)
    assert.match(text, /`13000`–`13009`/)
    assert.doesNotMatch(text, /every interface|DEV_HOST=|MagicDNS/)
  })

  // A stamp that ran alongside took this block between the claim and the
  // write. The preload plays that stamp: on the registry's second read (the
  // write's re-check) it records `rival` at this stamp's block first.
  const rivalPreload = `data:text/javascript,${encodeURIComponent(`
    import fs from 'node:fs'
    import { syncBuiltinESMExports } from 'node:module'
    const path = process.env.RACE_REGISTRY
    const { readFileSync, writeFileSync } = fs
    let reads = 0
    fs.readFileSync = (file, ...rest) => {
      if (file === path && ++reads === 2) {
        const registry = JSON.parse(readFileSync(path, 'utf8'))
        registry.projects.rival = { base: 13000 }
        writeFileSync(path, JSON.stringify(registry))
      }
      return readFileSync(file, ...rest)
    }
    syncBuiltinESMExports()
  `)}`
  function stampLosingRace(dir) {
    const ports = registry()
    const result = spawnSync(
      process.execPath,
      [
        '--import',
        rivalPreload,
        join(jigRoot, 'scripts', 'new-project.mjs'),
        ...['--name', 'my-thing', '--dir', dir, '--no-git'],
        ...['--registry', ports],
      ],
      { encoding: 'utf8', env: { ...stampEnv, RACE_REGISTRY: ports } },
    )
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /changed while my-thing was stamped/)
    assert.match(result.stderr, /Removed the stamp/)
    assert.deepEqual(projects(ports), { rival: { base: 13000 } })
  }

  it('removes its stamp when it loses the registry race', () => {
    const dir = join(scratch, `stamp-${counter++}`)
    stampLosingRace(dir)
    assert.equal(existsSync(dir), false)
  })

  it('empties, not removes, a target that existed before it', () => {
    const dir = join(scratch, `stamp-${counter++}`)
    mkdirSync(dir)
    stampLosingRace(dir)
    assert.equal(existsSync(dir), true)
    assert.deepEqual(readdirSync(dir), [])
  })

  it('gives a name already in the registry its own block again', () => {
    const ports = registry({ 'my-thing': { base: 13500 } })
    const before = readFileSync(ports, 'utf8')
    const dir = stampOk('my-thing', ['--registry', ports])
    assert.equal(portBase(dir), 13500)
    assert.equal(readFileSync(ports, 'utf8'), before)
  })

  it('refuses to stamp over a legacy entry of the same name', () => {
    const ports = registry({ wriker: { ports: [4612], note: 'by hand' } })
    const result = stamp('wriker', ['--registry', ports])
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /wriker/)
    assert.match(result.stderr, /--no-ports/)
    assert.equal(existsSync(result.dir), false)
    // --no-ports is the way through, and leaves the registry alone.
    const before = readFileSync(ports, 'utf8')
    stampOk('wriker', ['--registry', ports, '--no-ports'])
    assert.equal(readFileSync(ports, 'utf8'), before)
  })

  it('takes --port-base and records it', () => {
    const ports = registry()
    const dir = stampOk('my-thing', [
      '--registry',
      ports,
      '--port-base',
      '13700',
    ])
    assert.equal(portBase(dir), 13700)
    assert.deepEqual(projects(ports)['my-thing'], { base: 13700 })
  })

  it('refuses a --port-base that overlaps another project, before writing', () => {
    const ports = registry({
      other: { base: 13000 },
      legacy: { ports: [4612], note: 'picked by hand' },
    })
    const before = readFileSync(ports, 'utf8')
    for (const base of ['13005', '4610']) {
      const result = stamp('my-thing', [
        '--registry',
        ports,
        '--port-base',
        base,
      ])
      assert.notEqual(result.status, 0)
      assert.match(result.stderr, /overlaps (other|legacy)/)
      assert.equal(existsSync(result.dir), false)
    }
    assert.equal(readFileSync(ports, 'utf8'), before)
  })

  it('refuses a --port-base that is not a usable port', () => {
    // Integers only: Number() reads 1e4 as 10000 and 0x32c8 as 13000.
    for (const base of ['80', '65530', 'abc', '1e4', '0x32c8', '13000.0']) {
      const result = stamp('my-thing', ['--port-base', base])
      assert.notEqual(result.status, 0)
      assert.match(result.stderr, /--port-base/)
    }
  })

  it('fails before writing when the range is full', () => {
    const ports = registry(
      { a: { base: 13000 }, b: { base: 13010 } },
      { first: 13000, last: 13019 },
    )
    const result = stamp('my-thing', ['--registry', ports])
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /no free port block/)
    assert.equal(existsSync(result.dir), false)
  })

  it('stamps without a block when asked, and leaves the registry alone', () => {
    const ports = registry()
    const before = readFileSync(ports, 'utf8')
    const result = stamp('my-thing', [
      ...PNPM,
      '--registry',
      ports,
      '--no-ports',
    ])
    assert.equal(result.status, 0, result.stderr)
    assert.equal(portBase(result.dir), undefined)
    assert.equal(readFileSync(ports, 'utf8'), before)
    // --registry has nothing to do then: say so rather than ignore it.
    assert.match(result.stderr, /warning: --no-ports ignores --registry/)
  })

  it('stamps a name that is an Object.prototype key', () => {
    const ports = registry()
    const dir = stampOk('constructor', [...PNPM, '--registry', ports])
    assert.equal(portBase(dir), 13000)
    assert.deepEqual(projects(ports).constructor, { base: 13000 })
  })

  it('seeds the jig registry with the ports projects picked by hand', () => {
    const seeded = JSON.parse(realRegistryBefore)
    assert.equal(seeded.blockSize, 10)
    assert.deepEqual(seeded.range, { first: 13000, last: 14999 })
    for (const name of [
      'wriker',
      'emberstash',
      'trivia-bard',
      'backcountry-games',
      'fikja',
      'scuttler',
    ])
      assert.ok(seeded.projects[name]?.ports.length > 0, name)
    // Wriker's e2e stack uses 4630, 4631 and 4633; nothing uses 4632.
    assert.deepEqual(
      seeded.projects.wriker.ports,
      [4610, 4611, 4612, 4613, 4630, 4631, 4633, 6399],
    )
  })

  // A linked worktree's ports.json is its branch's copy, stale as soon as
  // main records another stamp. The registry is the main worktree's.
  const empty = { range: { first: 13000, last: 14999 }, blockSize: 10 }
  // A jig repo with a linked worktree on branch `feature`.
  function linkedJig() {
    const main = join(scratch, `jig-main-${counter++}`)
    for (const part of ['scripts', 'template', 'AGENTS.md'])
      cpSync(join(jigRoot, part), join(main, part), { recursive: true })
    writeFileSync(
      join(main, 'ports.json'),
      JSON.stringify({ ...empty, projects: {} }),
    )
    const git = (args, cwd = main) => {
      const result = spawnSync(
        'git',
        [
          '-c',
          'user.name=Test',
          '-c',
          'user.email=test@example.com',
          '-c',
          'commit.gpgsign=false',
          ...args,
        ],
        { cwd, encoding: 'utf8', env: withoutRepoGitEnv() },
      )
      assert.equal(result.status, 0, result.stderr)
    }
    git(['init', '-q', '-b', 'main'])
    git(['add', '-A'])
    git(['commit', '-q', '--no-verify', '-m', 'jig'])
    const linked = join(scratch, `jig-linked-${counter++}`)
    git(['worktree', 'add', '-q', '-b', 'feature', linked])
    return { main, linked }
  }
  function stampFrom(jig) {
    const dir = join(scratch, `stamp-${counter++}`)
    const result = spawnSync(
      process.execPath,
      [
        join(jig, 'scripts', 'new-project.mjs'),
        '--name',
        'my-thing',
        '--dir',
        dir,
        '--no-git',
      ],
      { encoding: 'utf8', env: withoutRepoGitEnv(stampEnv) },
    )
    return { ...result, dir }
  }

  it("uses the main worktree's registry from a linked worktree", () => {
    const { main, linked } = linkedJig()
    // Main has recorded a stamp since the branch was cut.
    writeFileSync(
      join(main, 'ports.json'),
      JSON.stringify({ ...empty, projects: { other: { base: 13000 } } }),
    )
    const staleBefore = readFileSync(join(linked, 'ports.json'), 'utf8')

    const { dir, ...result } = stampFrom(linked)
    assert.equal(result.status, 0, result.stderr)
    assert.equal(portBase(dir), 13010)
    assert.deepEqual(projects(join(main, 'ports.json')), {
      other: { base: 13000 },
      'my-thing': { base: 13010 },
    })
    assert.equal(readFileSync(join(linked, 'ports.json'), 'utf8'), staleBefore)
    assert.ok(result.stdout.includes(join(main, 'ports.json')), result.stdout)
  })

  // Before the registry lands on main's branch, main has no ports.json; a
  // stamp must not start an unseeded one there.
  it("keeps the worktree's registry while main has none, and warns", () => {
    const { main, linked } = linkedJig()
    rmSync(join(main, 'ports.json'))
    const { dir, ...result } = stampFrom(linked)
    assert.equal(result.status, 0, result.stderr)
    assert.equal(portBase(dir), 13000)
    assert.equal(existsSync(join(main, 'ports.json')), false)
    assert.deepEqual(projects(join(linked, 'ports.json')), {
      'my-thing': { base: 13000 },
    })
    assert.match(result.stderr, /main worktree has no ports\.json/)
  })
})

describe('parseXcodeProbe', () => {
  it('accepts a working xcodebuild', () => {
    assert.deepEqual(parseXcodeProbe({ status: 0, stderr: '' }), {
      ok: true,
      reason: '',
    })
  })

  it('quotes the first stderr line when Xcode is not usable', () => {
    const { ok, reason } = parseXcodeProbe({
      status: 1,
      stderr:
        "\nxcode-select: error: tool 'xcodebuild' requires Xcode, but active developer directory '/Library/Developer/CommandLineTools' is a command line tools instance\nmore\n",
    })
    assert.equal(ok, false)
    assert.match(reason, /^Xcode not usable: xcode-select: error: tool 'xcodebuild' requires Xcode/)
    assert.doesNotMatch(reason, /more/)
    assert.match(reason, /xcode-select -p and xcodebuild -license/)
  })

  it('names a missing binary and a timeout', () => {
    const missing = parseXcodeProbe({ status: null, error: { code: 'ENOENT' } })
    assert.deepEqual(missing, { ok: false, reason: 'xcodebuild not found' })
    const timedOut = parseXcodeProbe({
      status: null,
      stderr: '',
      error: { code: 'ETIMEDOUT', message: 'spawnSync xcodebuild ETIMEDOUT' },
    })
    assert.match(timedOut.reason, /ETIMEDOUT/)
  })
})

describe('git environment', () => {
  // A git hook (lefthook pre-push → pnpm verify) exports GIT_DIR, and in a
  // linked worktree GIT_WORK_TREE and GIT_INDEX_FILE too. A stamp that
  // inherited them ran `git init` and its commit against the hook's repo.
  it('stamps its own repo and leaves the repo a hook points at untouched', () => {
    const base = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
    )
    const identity = {
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@jig.invalid',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@jig.invalid',
    }
    const sentinel = join(scratch, `sentinel-${counter++}`)
    mkdirSync(sentinel)
    const git = (args, cwd = sentinel) =>
      spawnSync('git', args, {
        cwd,
        encoding: 'utf8',
        env: { ...base, ...identity },
      })
    git(['init', '-q', '-b', 'main'])
    git(['commit', '-q', '--allow-empty', '--no-verify', '-m', 'sentinel'])
    const head = git(['rev-parse', 'HEAD']).stdout.trim()
    const config = readFileSync(join(sentinel, '.git', 'config'), 'utf8')

    const dir = join(scratch, `stamp-${counter++}`)
    const result = spawnSync(
      process.execPath,
      [
        join(jigRoot, 'scripts', 'new-project.mjs'),
        '--name',
        'hooked',
        '--dir',
        dir,
        '--registry',
        testRegistry,
        ...PNPM,
      ],
      {
        encoding: 'utf8',
        env: {
          ...base,
          ...identity,
          JIG_TAILNET: '',
          GIT_DIR: join(sentinel, '.git'),
          GIT_WORK_TREE: sentinel,
          GIT_INDEX_FILE: join(sentinel, '.git', 'index'),
          GIT_PREFIX: '',
          GIT_OBJECT_DIRECTORY: join(sentinel, '.git', 'objects'),
          GIT_COMMON_DIR: join(sentinel, '.git'),
        },
      },
    )
    assert.equal(result.status, 0, result.stderr)

    assert.equal(git(['rev-parse', 'HEAD']).stdout.trim(), head)
    assert.equal(git(['log', '--oneline']).stdout.trim().split('\n').length, 1)
    assert.equal(readFileSync(join(sentinel, '.git', 'config'), 'utf8'), config)
    assert.equal(git(['status', '--porcelain']).stdout, '')

    assert.ok(existsSync(join(dir, '.git')), 'the stamp has its own repo')
    assert.match(
      git(['log', '--oneline'], dir).stdout,
      /chore: stamp project from the jig/,
    )
  })
})
