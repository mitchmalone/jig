#!/usr/bin/env node
// Stamp a new project from the jig.
//
//   node scripts/new-project.mjs --name my-thing [--dir path] \
//     [--flavors www-next,api-hono] [--layers ci,public] \
//     [--title "My Thing"] [--author "Name"] \
//     [--bundle-id com.example.my-thing] [--no-git] [--verify] \
//     [--board-scope team] [--backlog notion-data-source-id] \
//     [--port-base 13500] [--registry path/to/ports.json] [--no-ports]
//
// Each project gets a block of local ports from the jig's port registry
// (ports.json): the next free one, or --port-base. The stamp records the new
// block there, and the person stamping commits it in the jig. --registry
// points elsewhere (tests, smoke stamps); --no-ports stamps without a block
// (a re-stamp's reference for a repo stamped before the registry).
//
// Compose order: base → flavors → layers (later files overwrite earlier).
// Bringing an existing project to a later jig is scripts/restamp.mjs.
// Zero dependencies; bare Node.
import { execSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { withoutRepoGitEnv } from './git-env.mjs'
import { claimBlock, formatRegistry, readRegistry } from './ports.mjs'
import { xcodeStatus } from './xcode-status.mjs'

const jigRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const templateRoot = join(jigRoot, 'template')

function fail(message) {
  console.error(`error: ${message}`)
  process.exit(1)
}

function parseArgs(argv) {
  const args = {
    flavors: [],
    layers: [],
    git: true,
    verify: false,
    ports: true,
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const value = () => argv[++i] ?? fail(`${arg} needs a value`)
    if (arg === '--name') args.name = value()
    else if (arg === '--title') args.title = value()
    else if (arg === '--dir') args.dir = value()
    else if (arg === '--flavors')
      args.flavors = value().split(',').filter(Boolean)
    else if (arg === '--layers')
      args.layers = value().split(',').filter(Boolean)
    else if (arg === '--author') args.author = value()
    else if (arg === '--bundle-id') args.bundleId = value()
    else if (arg === '--board-scope') args.boardScope = value()
    else if (arg === '--backlog') args.backlog = value()
    else if (arg === '--port-base') args.portBase = Number(value())
    else if (arg === '--registry') args.registry = value()
    else if (arg === '--no-ports') args.ports = false
    else if (arg === '--no-git') args.git = false
    else if (arg === '--verify') args.verify = true
    else fail(`unknown argument: ${arg}`)
  }
  return args
}

const args = parseArgs(process.argv.slice(2))

if (!args.name) fail('--name is required')
if (!/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(args.name))
  fail(
    '--name must be kebab-case: lowercase letters and digits in single-hyphen-separated segments, starting with a letter',
  )

const capitalize = (part) => part[0].toUpperCase() + part.slice(1)
const nameParts = args.name.split('-')

// The human-facing name (page titles, headings, app display name). It lands
// inside quoted strings, HTML and YAML, so anything that could close one of
// those is refused rather than escaped per file type.
const title = args.title ?? nameParts.map(capitalize).join(' ')
if (!title.trim() || /['"`\\<>{}&\n]/.test(title))
  fail('--title must not be empty or contain quotes, backslashes, <>, {} or &')

// Where the project's working state lives outside the repo: the Vercel team
// whose Board carries handoffs and learnings, and the Notion data source that
// is the backlog. The defaults are the jig owner's; a fork changes them here
// or passes the flags. Neither is a secret.
const boardScope = args.boardScope ?? 'ramenamok'
if (!/^[a-z0-9][a-z0-9-]*$/.test(boardScope))
  fail('--board-scope must be a Vercel team slug: lowercase letters, digits and hyphens')
const backlogDataSource =
  args.backlog ?? '41f3d7d1-79ad-8045-a361-000b56ae7f12'
if (
  !/^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i.test(
    backlogDataSource,
  )
)
  fail('--backlog must be a Notion data source id')

const available = (kind) =>
  readdirSync(join(templateRoot, kind), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)

for (const flavor of args.flavors)
  if (!available('flavors').includes(flavor))
    fail(
      `unknown flavor "${flavor}" (have: ${available('flavors').join(', ')})`,
    )
for (const layer of args.layers)
  if (!available('layers').includes(layer))
    fail(`unknown layer "${layer}" (have: ${available('layers').join(', ')})`)

const target = resolve(args.dir ?? args.name)
if (existsSync(target) && readdirSync(target).length > 0)
  fail(`target directory is not empty: ${target}`)

const author =
  args.author ??
  (() => {
    try {
      return execSync('git config user.name', {
        encoding: 'utf8',
        env: withoutRepoGitEnv(),
      }).trim()
    } catch {
      return 'the author'
    }
  })()

// Swift module names and Xcode targets need PascalCase: my-thing → MyThing.
const pascalName = nameParts.map(capitalize).join('')
const bundleId = args.bundleId ?? `com.example.${args.name}`
if (!/^[A-Za-z0-9.-]+\.[A-Za-z0-9-]+$/.test(bundleId))
  fail('--bundle-id must be reverse-DNS, e.g. com.example.my-thing')
const bundleIdPrefix = bundleId.slice(0, bundleId.lastIndexOf('.'))

// One toolchain per repo. Flavors that swap it are named here; the CI layer
// ships one `verify-<toolchain>.yml` per entry (`verify.yml` is pnpm's).
const toolchain = args.flavors.includes('tui-bun')
  ? 'bun'
  : args.flavors.includes('desktop-swift')
    ? 'swift'
    : 'pnpm'
const pm = toolchain === 'bun' ? 'bun' : 'pnpm'

// Swift repos verify on the developer's Mac via the pre-push hook; macOS runners
// are reserved for release builds (2026-09-05 decision).
if (toolchain === 'swift' && args.layers.includes('ci'))
  fail(
    'the ci layer does not apply to desktop-swift — the pre-push hook is the gate; runners are for releases',
  )

// The Swift stamp's verify runs `pnpm build` → xcodebuild, which needs Xcode
// selected; the Command Line Tools alone fail deep inside verify. Refuse
// before writing anything rather than after a full install.
if (args.verify && toolchain === 'swift') {
  const xcode = xcodeStatus()
  if (!xcode.ok) fail(`--verify on a Swift stamp needs Xcode. ${xcode.reason}`)
}

// --- ports -----------------------------------------------------------------

// Where each dev server sits in the project's block. The rest of the block is
// the project's for anything else it runs locally.
const PORT_SLOTS = [
  { slot: 'www', offset: 0, flavor: 'www-next', server: 'Next' },
  { slot: 'web', offset: 1, flavor: 'web-vite', server: 'Vite' },
  { slot: 'api', offset: 2, flavor: 'api-hono', server: 'Hono' },
]
// The frameworks' own defaults, for a stamp without a block.
const DEFAULT_PORTS = { www: 3000, web: 5173, api: 8787 }

if (!args.ports && args.portBase !== undefined)
  fail('--port-base and --no-ports contradict each other')
const registryPath = resolve(args.registry ?? join(jigRoot, 'ports.json'))
// Claimed before anything is written, so a clash leaves no half stamp.
const portBlock = (() => {
  if (!args.ports) return null
  try {
    const registry = readRegistry(registryPath)
    const { base, isNew } = claimBlock(registry, args.name, args.portBase)
    return { registry, base, isNew, size: registry.blockSize }
  } catch (error) {
    return fail(error.message)
  }
})()
const portOf = (slot) =>
  portBlock
    ? portBlock.base + PORT_SLOTS.find((entry) => entry.slot === slot).offset
    : DEFAULT_PORTS[slot]
const servers = PORT_SLOTS.filter(({ flavor }) => args.flavors.includes(flavor))

// The stamped AGENTS.md records the ports, as the standard asks.
const portsSection = (() => {
  if (!portBlock)
    return 'No port block: this repo was stamped before the jig had a port registry. Record its local ports here.'
  const last = portBlock.base + portBlock.size - 1
  return [
    `Block \`${portBlock.base}\`–\`${last}\`, from the jig's port registry (\`ports.json\` in the jig). Dev servers listen on every interface, so they are reachable over the Tailnet at the machine's MagicDNS name.`,
    ...(servers.length > 0
      ? [
          '',
          ...servers.map(
            ({ slot, server }) => `- \`${portOf(slot)}\` ${slot} (${server})`,
          ),
        ]
      : []),
    '',
    'The rest of the block is for any other local service this project runs; list each one here.',
  ].join('\n')
})()

// --- compose ---------------------------------------------------------------

const skipNames = new Set(['FLAVOR.md', 'LAYER.md'])
const renameExceptions = new Set(['_TEMPLATE.md'])

function copyLayer(from) {
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    if (skipNames.has(entry.name)) continue
    const src = join(from, entry.name)
    const dest = join(target, entry.name)
    cpSync(src, dest, { recursive: true, force: true })
  }
}

mkdirSync(target, { recursive: true })
copyLayer(join(templateRoot, 'base'))
for (const flavor of args.flavors)
  copyLayer(join(templateRoot, 'flavors', flavor))
for (const layer of args.layers) copyLayer(join(templateRoot, 'layers', layer))

// --- post-compose fixups ---------------------------------------------------

function walk(dir, visit) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) walk(path, visit)
    visit(path, entry)
  }
}

const substitutions = [
  ['{{PROJECT_NAME}}', args.name],
  ['{{PROJECT_TITLE}}', title],
  ['{{PROJECT_PASCAL}}', pascalName],
  ['{{BUNDLE_ID_PREFIX}}', bundleIdPrefix],
  ['{{BUNDLE_ID}}', bundleId],
  ['{{AUTHOR}}', author],
  ['{{BOARD_SCOPE}}', boardScope],
  ['{{BACKLOG_DATA_SOURCE}}', backlogDataSource],
  ['{{YEAR}}', String(new Date().getFullYear())],
  ['{{PM}}', pm],
  ['{{LOCKFILE}}', pm === 'bun' ? 'bun.lock' : 'pnpm-lock.yaml'],
  ['{{PM_RUN}}', pm === 'bun' ? 'bun run' : 'pnpm'],
  ['{{PORT_WWW}}', String(portOf('www'))],
  ['{{PORT_WEB}}', String(portOf('web'))],
  ['{{PORT_API}}', String(portOf('api'))],
  ['{{PORTS}}', portsSection],
]
const substitute = (text) =>
  substitutions.reduce(
    (acc, [token, value]) => acc.replaceAll(token, value),
    text,
  )

// 1. Path fixups, deepest first so parent renames don't orphan children:
//    `_name` → `.name`, and `{{TOKEN}}` in file/directory names.
const isDotfileAlias = (name) =>
  name.startsWith('_') && !renameExceptions.has(name)
const renames = []
walk(target, (path, entry) => {
  if (isDotfileAlias(entry.name) || entry.name.includes('{{'))
    renames.push(path)
})
renames
  .sort((a, b) => b.length - a.length)
  .forEach((path) => {
    const dir = dirname(path)
    const name = path.slice(dir.length + 1)
    const renamed = isDotfileAlias(name)
      ? `.${name.slice(1)}`
      : substitute(name)
    renameSync(path, join(dir, renamed))
  })

// 2. Toolchain-dependent CI workflow: keep the matching variant. Keyed on the
// layer, not the directory — the public layer ships workflows of its own.
const workflows = join(target, '.github', 'workflows')
if (args.layers.includes('ci')) {
  const wanted =
    toolchain === 'pnpm' ? 'verify.yml' : `verify-${toolchain}.yml`
  const variants = readdirSync(workflows).filter((file) =>
    /^verify(-[a-z]+)?\.yml$/.test(file),
  )
  if (!variants.includes(wanted))
    fail(`ci layer has no workflow for the ${toolchain} toolchain`)
  // Delete the losers before renaming the winner, or `verify.yml` gets
  // renamed over and then removed as the stale pnpm variant.
  for (const file of variants)
    if (file !== wanted) rmSync(join(workflows, file))
  renameSync(join(workflows, wanted), join(workflows, 'verify.yml'))
}

// 3. Toolchain swaps drop the base files that no longer apply.
const dropped = {
  pnpm: [],
  bun: ['pnpm-workspace.yaml'],
  swift: ['tsconfig.base.json', 'eslint.config.js'],
}
for (const file of dropped[toolchain])
  rmSync(join(target, file), { force: true })

// 3b. The one-project deploy wiring (root vercel.json with web + api services,
// and the test that guards it) only makes sense when both halves are stamped.
// An API-only product picks its own deploy and records it in DEVIATIONS.md.
if (args.flavors.includes('api-hono') && !args.flavors.includes('web-vite'))
  for (const file of ['vercel.json', 'apps/api/src/deploy.test.ts'])
    rmSync(join(target, file), { force: true })

// 4. Placeholder substitution in file contents.
walk(target, (path, entry) => {
  if (!entry.isFile()) return
  if (statSync(path).size > 512 * 1024) return
  const content = readFileSync(path, 'utf8')
  const replaced = substitute(content)
  if (replaced !== content) writeFileSync(path, replaced)
})

// 5. A placeholder that survives is a template bug (a formatter reshaped it,
// or it was never registered above). Refuse to hand over a broken stamp.
// GitHub's `${{ github.x }}` expressions are lowercase and don't match.
{
  const placeholder = /\{\{\s*[A-Z][A-Z0-9_]*\s*\}\}/
  const leftovers = []
  walk(target, (path, entry) => {
    const inPath = placeholder.test(entry.name)
    const inContent =
      entry.isFile() &&
      statSync(path).size <= 512 * 1024 &&
      placeholder.test(readFileSync(path, 'utf8'))
    if (inPath || inContent) leftovers.push(relative(target, path))
  })
  if (leftovers.length > 0)
    fail(
      `unsubstituted placeholder in the stamp — fix the template, then delete ${target}:\n` +
        leftovers.map((path) => `  ${path}`).join('\n'),
    )
}

// 6. Every stamp vendors the standard — the jig is a stamp, not a runtime
// dependency; the in-repo copy governs from here on. Written last so the
// standard is never itself subject to substitution. The header names the jig
// commit, not the day, so re-stamping from the same jig changes nothing.
const jigGit = (...gitArgs) => {
  // A calling git hook exports GIT_DIR (and more in a worktree), which would
  // answer for another repo.
  try {
    return execSync(`git ${gitArgs.join(' ')}`, {
      cwd: jigRoot,
      env: withoutRepoGitEnv(),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  } catch {
    return null
  }
}
// A jig that is not a git checkout (a tarball, a copy) has no commit to name.
const isJigCheckout = jigGit('rev-parse', '--show-toplevel') !== null &&
  resolve(jigGit('rev-parse', '--show-toplevel')) === realpathSync(jigRoot)
// Uncommitted changes to what the jig stamps mean the files did not come from
// that commit: the record says so rather than naming it alone.
const jigVersion = {
  commit: isJigCheckout ? jigGit('rev-parse', 'HEAD') : null,
  isDirty:
    isJigCheckout &&
    Boolean(jigGit('status', '--porcelain', '--', 'template', 'AGENTS.md', 'scripts')),
  date:
    (isJigCheckout && jigGit('log', '-1', '--format=%cI')) ||
    new Date().toISOString().slice(0, 10),
}
{
  const standard = readFileSync(join(jigRoot, 'AGENTS.md'), 'utf8')
  const version = jigVersion.commit
    ? `at ${jigVersion.commit.slice(0, 12)} (${jigVersion.date.slice(0, 10)})`
    : `on ${jigVersion.date}`
  const stamp = `<!-- vendored from the jig ${version} -->\n\n`
  mkdirSync(join(target, 'docs'), { recursive: true })
  writeFileSync(join(target, 'docs', 'STANDARDS.md'), stamp + standard)
}

// 6b. The stamp record: which jig this repo was stamped from and what it was
// composed of, so `scripts/restamp.mjs` can bring it to a later jig. Committed
// with the project. Written the way Prettier formats JSON (a list on one line
// when it fits in 80 columns), because the stamp's own gate checks formatting.
{
  const list = (key, values, last) => {
    const inline = `  "${key}": [${values.map((v) => JSON.stringify(v)).join(', ')}]${last ? '' : ','}`
    if (inline.length <= 80) return inline
    const lines = values.map((v) => `    ${JSON.stringify(v)}`).join(',\n')
    return `  "${key}": [\n${lines}\n  ]${last ? '' : ','}`
  }
  const record = [
    '{',
    '  "jig": {',
    `    "commit": ${JSON.stringify(jigVersion.commit)},`,
    `    "date": ${JSON.stringify(jigVersion.date)}${jigVersion.isDirty ? ',' : ''}`,
    ...(jigVersion.isDirty ? ['    "dirty": true'] : []),
    '  },',
    `  "name": ${JSON.stringify(args.name)},`,
    `  "title": ${JSON.stringify(title)},`,
    ...(toolchain === 'swift'
      ? [`  "bundleId": ${JSON.stringify(bundleId)},`]
      : []),
    ...(portBlock ? [`  "portBase": ${portBlock.base},`] : []),
    list('flavors', args.flavors, false),
    list('layers', args.layers, true),
    '}',
  ]
  writeFileSync(join(target, '.jig.json'), `${record.join('\n')}\n`)
}

// 6c. The jig's side of the allocation: the registry gains the block. The
// stamp exists by now, so a block is never recorded for a stamp that failed.
if (portBlock?.isNew) {
  portBlock.registry.projects[args.name] = { base: portBlock.base }
  writeFileSync(registryPath, formatRegistry(portBlock.registry))
}

// --- git + verify ----------------------------------------------------------

// Run in the stamp's own repo, never the one a calling git hook points at.
const run = (cmd) =>
  execSync(cmd, { cwd: target, stdio: 'inherit', env: withoutRepoGitEnv() })

// 7. Swift import order depends on the project name (`<Name>Core` sorts
// either side of `SwiftUI`), so the stamp is formatted, not hand-sorted.
if (toolchain === 'swift')
  run('xcrun swift-format format -i --recursive apps packages')

if (args.git) {
  run('git init -q -b main')
  run('git add -A')
  run(`git commit -q -m "chore: stamp project from the jig" --no-verify`)
}

if (args.verify) {
  if (toolchain === 'swift') run('brew bundle --no-upgrade')
  run(`${pm} install`)
  run(`${pm} run verify`)
}

console.log(`\nstamped ${args.name} at ${target}`)
console.log(`  flavors: ${args.flavors.join(', ') || '(none)'}`)
console.log(`  layers:  ${args.layers.join(', ') || '(none)'}`)
if (portBlock) {
  const named = servers.map(({ slot }) => `${slot} ${portOf(slot)}`)
  console.log(
    `  ports:   ${portBlock.base}–${portBlock.base + portBlock.size - 1}${named.length > 0 ? ` (${named.join(', ')})` : ''}`,
  )
  console.log(
    portBlock.isNew
      ? `\nthe port block was added to ${registryPath}: commit it in the jig`
      : `\nthe port block was already ${args.name}'s in ${registryPath}`,
  )
}
console.log(`\nnext steps:`)
if (toolchain === 'swift')
  console.log(`  0. brew bundle   # XcodeGen; swift-format ships with Xcode and the Command Line Tools; verify needs Xcode`)
console.log(`  1. ${pm} install   # also installs git hooks`)
console.log(`  2. fill in AGENTS.md (identity, stack, invariants)`)
console.log(`  3. infisical init, then copy .envrc.example to .envrc`)
console.log(
  `  4. add "${title}" to the projects database, set JIG_AGENT to your agent's name, then run /session-start in Claude Code`,
)
