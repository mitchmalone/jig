#!/usr/bin/env node
// Bring an existing project to this jig.
//
//   node scripts/restamp.mjs <project-dir>            # report only (dry run)
//   node scripts/restamp.mjs <project-dir> --apply    # write what the jig owns
//     [--flavors a,b] [--layers c,d]   # required when the repo has no .jig.json;
//                                      # otherwise they change the composition
//     [--name n] [--title "T"] [--bundle-id id]   # when they can't be read back
//     [--reference <dir>]   # keep the fresh stamp it compares against
//     [--force]             # write anyway: uncommitted or ignored changes,
//                           # symlinks, a target outside git. Never through
//                           # a symlinked directory that leads out of the repo
//
// It stamps the project's composition afresh into a scratch directory and
// compares, by owner (scripts/restamp-rules.mjs):
//   jig-owned      replaced whole with --apply
//   shared         never written; how each differs from the jig is reported
//   project-owned  never touched, except by the listed migrations
// When the flags change the recorded composition, the recorded one is stamped
// too: an added part's files are created where the repo has none (never over
// a file, never into an app it already has), a dropped part's jig-owned files
// are removed, and the rest it left is reported, never deleted.
// Zero dependencies; bare Node and git.
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { withoutRepoGitEnv } from './git-env.mjs'
import {
  MIGRATIONS,
  OWNED,
  classify,
  ownedDirectories,
} from './restamp-rules.mjs'

const generator = join(
  dirname(fileURLToPath(import.meta.url)),
  'new-project.mjs',
)

function fail(message) {
  console.error(`error: ${message}`)
  process.exit(1)
}

// --- arguments ---------------------------------------------------------------

const args = { apply: false, force: false }
{
  const argv = process.argv.slice(2)
  const list = (text) => text.split(',').filter(Boolean)
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const value = () => argv[++i] ?? fail(`${arg} needs a value`)
    if (arg === '--apply') args.apply = true
    else if (arg === '--force') args.force = true
    else if (arg === '--flavors') args.flavors = list(value())
    else if (arg === '--layers') args.layers = list(value())
    else if (arg === '--name') args.name = value()
    else if (arg === '--title') args.title = value()
    else if (arg === '--bundle-id') args.bundleId = value()
    else if (arg === '--reference') args.reference = value()
    else if (arg.startsWith('--')) fail(`unknown argument: ${arg}`)
    else if (args.dir) fail(`one project directory at a time (got ${arg} too)`)
    else args.dir = arg
  }
}
if (!args.dir) fail('usage: restamp.mjs <project-dir> [--apply]')
const target = resolve(args.dir)
if (!existsSync(target) || !statSync(target).isDirectory())
  fail(`not a directory: ${target}`)

// --- what the project is -----------------------------------------------------

const readJson = (path) => {
  if (!existsSync(join(target, path))) return null
  try {
    return JSON.parse(readFileSync(join(target, path), 'utf8'))
  } catch (cause) {
    return fail(`${path} is not valid JSON: ${cause.message}`)
  }
}

const record = readJson('.jig.json')
const sessionConfig = readJson('session.config.json')

const flavors = args.flavors ?? record?.flavors
if (!flavors)
  fail(
    `${target} has no .jig.json (it was stamped before the jig recorded its composition). Name what it was stamped with: --flavors a,b [--layers c,d]. Pass --flavors '' for a base-only repo`,
  )
const layers = args.layers ?? record?.layers ?? []
const name = args.name ?? record?.name ?? readJson('package.json')?.name
if (!name) fail('cannot tell the project name: no .jig.json or package.json name. Pass --name')
const title = args.title ?? record?.title ?? sessionConfig?.backlog?.project
// A repo stamped before the record keeps its bundle id in the XcodeGen spec.
const bundleId =
  args.bundleId ??
  record?.bundleId ??
  (existsSync(join(target, 'apps/app/project.yml'))
    ? readFileSync(join(target, 'apps/app/project.yml'), 'utf8').match(
        /PRODUCT_BUNDLE_IDENTIFIER:\s*['"]?([A-Za-z0-9.-]+)/,
      )?.[1]
    : undefined)

// --- the reference: today's stamp of the same composition --------------------

const scratch = mkdtempSync(join(tmpdir(), 'jig-restamp-'))
const reference = args.reference
  ? resolve(args.reference)
  : join(scratch, 'current', name)
const cleanUp = () => rmSync(scratch, { recursive: true, force: true })
// Every exit, a fail() or a throw included, takes the scratch stamp with it.
process.on('exit', cleanUp)

// Returns the generator's complaint, or null when the stamp was made.
function stampInto(dir, withFlavors, withLayers) {
  const optional = (flag, value) => (value ? [flag, value] : [])
  const stamped = spawnSync(
    process.execPath,
    [
      generator,
      '--name',
      name,
      '--dir',
      dir,
      '--no-git',
      '--flavors',
      withFlavors.join(','),
      '--layers',
      withLayers.join(','),
      ...optional('--title', title),
      ...optional('--bundle-id', bundleId),
      ...optional('--board-scope', sessionConfig?.board?.scope),
      ...optional('--backlog', sessionConfig?.backlog?.dataSource),
    ],
    { encoding: 'utf8', env: withoutRepoGitEnv() },
  )
  return stamped.status === 0 ? null : stamped.stderr.trim()
}
{
  const problem = stampInto(reference, flavors, layers)
  if (problem) fail(`could not stamp the reference:\n${problem}`)
}

// A changed composition: the recorded one is stamped from this jig too, so
// what an added part brings and what a dropped part leaves can be named.
// Without a record there is no earlier composition to compare with. A
// recorded part this jig no longer has is named and left out of that stamp.
const templateRoot = join(dirname(generator), '..', 'template')
const inJig = (kind) => {
  const parts = readdirSync(join(templateRoot, kind), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
  return (part) => parts.includes(part)
}
const isFlavor = inJig('flavors')
const isLayer = inJig('layers')
const recordedAll = {
  flavors: record?.flavors ?? flavors,
  layers: record?.layers ?? layers,
}
const vanished = [
  ...recordedAll.flavors.filter((part) => !isFlavor(part)),
  ...recordedAll.layers.filter((part) => !isLayer(part)),
]
const recordedFlavors = recordedAll.flavors.filter(isFlavor)
const recordedLayers = recordedAll.layers.filter(isLayer)
const added = [
  ...flavors.filter((part) => !recordedFlavors.includes(part)),
  ...layers.filter((part) => !recordedLayers.includes(part)),
]
const dropped = [
  ...recordedFlavors.filter((part) => !flavors.includes(part)),
  ...recordedLayers.filter((part) => !layers.includes(part)),
]
let previous =
  added.length > 0 || dropped.length > 0
    ? join(scratch, 'recorded', name)
    : null
// A recorded composition that could not be stamped (a combination today's
// generator refuses, a Swift stamp off a Mac) cannot be compared with: say
// so, and re-stamp without it. What the dropped parts left is then known
// only roughly, and the record that names them is the one --apply rewrites.
let unstampable = null
if (previous) {
  unstampable = stampInto(previous, recordedFlavors, recordedLayers)
  if (unstampable) {
    console.error(
      `warning: could not stamp the recorded composition, so what the added parts bring is not listed, and of what the dropped parts leave only the jig-owned files are, never removed:\n${unstampable}`,
    )
    previous = null
  }
}

// --- compare ----------------------------------------------------------------

const filesUnder = (root, dir = '') => {
  if (!existsSync(join(root, dir))) return []
  return readdirSync(join(root, dir), { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)))
}
const text = (root, path) => readFileSync(join(root, path), 'utf8')
// lstat, not exists: a dangling symlink is still there, and still not ours.
const lstat = (path) => {
  try {
    return lstatSync(join(target, path))
  } catch {
    return null
  }
}
const here = (path) => lstat(path) !== null
const isLink = (path) => lstat(path)?.isSymbolicLink() ?? false

// Where a write lands: the real directory it is made in, or, for a create,
// the nearest one that exists. A symlinked directory on the way can lead out
// of the repo, and git does not look past one, so nothing else catches it.
const realTarget = realpathSync.native(target)
function escapes(path) {
  let dir = dirname(join(target, path))
  while (dir !== target) {
    try {
      lstatSync(dir)
      break
    } catch {
      dir = dirname(dir)
    }
  }
  let real
  try {
    real = realpathSync.native(dir)
  } catch {
    return true // a dangling symlink: it leads nowhere we can check
  }
  const inside = relative(realTarget, real)
  return inside === '..' || inside.startsWith('../') || isAbsolute(inside)
}

// A calling git hook exports GIT_DIR (and more in a worktree), which would
// point git at the hook's repo instead of the project.
const git = (gitArgs, cwd) =>
  spawnSync('git', gitArgs, { cwd, env: withoutRepoGitEnv(), encoding: 'utf8' })

// A jig that is not a git checkout names only the day it stamped, in the
// record and the standard's header. When nothing else the jig owns differs,
// keep the recorded day, so a re-stamp on a later day changes nothing.
{
  const now = JSON.parse(text(reference, '.jig.json')).jig
  const then = record?.jig
  if (now.commit === null && then?.commit === null && then.date && then.date !== now.date) {
    const pinned = {
      '.jig.json': text(reference, '.jig.json').replace(
        `"date": ${JSON.stringify(now.date)}`,
        `"date": ${JSON.stringify(then.date)}`,
      ),
      'docs/STANDARDS.md': text(reference, 'docs/STANDARDS.md').replace(
        `<!-- vendored from the jig on ${now.date} -->`,
        `<!-- vendored from the jig on ${then.date} -->`,
      ),
    }
    const current = (path) =>
      here(path) &&
      existsSync(join(target, path)) &&
      text(target, path) === (pinned[path] ?? text(reference, path))
    const unchanged =
      filesUnder(reference)
        .filter((path) => classify(path) === 'owned')
        .every(current) &&
      ownedDirectories.every((dir) =>
        filesUnder(target, dir).every((path) => existsSync(join(reference, path))),
      )
    if (unchanged)
      for (const [path, content] of Object.entries(pinned))
        writeFileSync(join(reference, path), content)
  }
}

// Which added or dropped part ships a stamped path: the one whose template
// has it (`_name` stamps as `.name`, `{{TOKEN}}` as anything). A path no
// changed part ships on its own (wiring two parts make together) is put down
// to the change as a whole.
const partFiles = new Map()
// The template files of a part that stamp as `path`.
function shippedBy(part, path) {
  if (!partFiles.has(part)) {
    const kind = isFlavor(part) ? 'flavors' : 'layers'
    const root = join(templateRoot, kind, part)
    partFiles.set(
      part,
      filesUnder(root).map((file) => {
        const pattern = file
          .split('/')
          .map((segment) =>
            segment
              .replace(/^_(?!TEMPLATE\.md$)/, '.')
              .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
              .replace(/\\\{\\\{\s*[A-Z][A-Z0-9_]*\s*\\\}\\\}/g, '.*'),
          )
          .join('/')
        return { file: join(root, file), pattern: new RegExp(`^${pattern}$`) }
      }),
    )
  }
  return partFiles
    .get(part)
    .filter(({ pattern }) => pattern.test(path))
    .map(({ file }) => file)
}
function partOf(path, parts) {
  for (const part of parts) if (shippedBy(part, path).length > 0) return part
  return parts.length === 1 ? parts[0] : 'the composition change'
}
// Which dropped part brought a package.json entry: among the parts that ship
// the file, the one whose template names the key.
function partWithKey(path, key) {
  const shipping = dropped.filter((part) => shippedBy(part, path).length > 0)
  const naming = shipping.filter((part) =>
    shippedBy(part, path).some((file) =>
      readFileSync(file, 'utf8').includes(JSON.stringify(key)),
    ),
  )
  if (naming.length === 1) return naming[0]
  if (shipping.length === 1) return shipping[0]
  return dropped.length === 1 ? dropped[0] : 'the composition change'
}

// Files the new composition has and the recorded one lacks, and the reverse.
const fresh = new Set(
  previous ? filesUnder(reference).filter((path) => !existsSync(join(previous, path))) : [],
)
const gone = previous
  ? filesUnder(previous)
      .filter((path) => !existsSync(join(reference, path)))
      .sort()
  : []

const writes = [] // { path, action: 'create' | 'update' | 'remove' | 'migrate', owner, content?, note?, why? }
const shared = [] // { path, lines: [] }
const missingShared = []
const absentProject = []
const unclassified = []
const leftovers = [] // { path, why }: what a dropped part left, never deleted
const occupied = [] // { path, why }: an added part's app the repo already has
let ownedCurrent = 0

// package.json: only what the jig asks for. What the project added is its own.
function packageDrift(path) {
  const jig = JSON.parse(text(reference, path))
  let mine
  try {
    mine = JSON.parse(text(target, path))
  } catch {
    return ['not valid JSON here']
  }
  const lines = []
  const show = (value) => JSON.stringify(value)
  for (const key of ['type', 'packageManager', 'engines', 'workspaces'])
    if (show(jig[key]) !== show(mine[key]))
      lines.push(`${key}: jig ${show(jig[key])} · here ${show(mine[key])}`)
  for (const group of ['scripts', 'dependencies', 'devDependencies'])
    for (const [key, value] of Object.entries(jig[group] ?? {})) {
      const current = mine[group]?.[key]
      if (current === undefined)
        lines.push(`${group}.${key}: missing here (jig ${show(value)})`)
      else if (current !== value)
        lines.push(`${group}.${key}: jig ${show(value)} · here ${show(current)}`)
    }
  return lines
}

// Ignore files: only the jig's entries the project lacks.
function ignoreDrift(path) {
  const entries = (root) =>
    text(root, path)
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'))
  const mine = new Set(entries(target))
  const lacking = entries(reference).filter((line) => !mine.has(line))
  return lacking.length > 0
    ? ['entries the jig has and this repo lacks:', ...lacking.map((line) => `  ${line}`)]
    : []
}

// Everything else: a unified diff, from this repo (-) to the jig (+).
function textDrift(path) {
  if (text(target, path) === text(reference, path)) return []
  const diff = git(
    ['diff', '--no-index', '--no-color', join(target, path), join(reference, path)],
    tmpdir(),
  ).stdout
  const body = diff.split('\n').filter((line) => !/^(diff --git|index |--- |\+\+\+ )/.test(line))
  return [`--- ${path} (here)`, `+++ ${path} (jig)`, ...body].filter(
    (line, index, all) => line !== '' || index < all.length - 1,
  )
}

// Summaries are indented under the file; a diff keeps column 0 so the report
// can be read as a patch.
const indent = (lines) => lines.map((line) => `    ${line}`)
const drift = (path) =>
  path === 'package.json'
    ? indent(packageDrift(path))
    : /(^|\/)\.(git|prettier)ignore$/.test(path)
      ? indent(ignoreDrift(path))
      : textDrift(path)

for (const path of filesUnder(reference).sort()) {
  const owner = classify(path)
  const content = text(reference, path)
  const why = fresh.has(path) ? ` (new from ${partOf(path, added)})` : ''
  if (owner === 'owned') {
    if (!here(path)) writes.push({ path, action: 'create', owner, content, why })
    else if (!existsSync(join(target, path)) || text(target, path) !== content)
      writes.push({ path, action: 'update', owner, content })
    else ownedCurrent++
  } else if (fresh.has(path) && !here(path)) {
    // A part this re-stamp adds: its starting files are stamped where the
    // repo has nothing, as a fresh stamp would. Never over a file, and
    // never into an app or package the repo already has: half a stamped
    // app mixed into someone's own is worse than none.
    if (owner === 'unclassified') unclassified.push(path)
    const app = path.match(/^(?:apps|packages)\/[^/]+\//)?.[0]
    if (app && here(app.slice(0, -1))) {
      if (!occupied.some((left) => left.path === app))
        occupied.push({ path: app, why })
    } else writes.push({ path, action: 'create', owner, content, why })
  } else if (owner === 'shared' || owner === 'unclassified') {
    if (owner === 'unclassified') unclassified.push(path)
    if (!here(path)) {
      // A shared file inside an app the project does not have is not missing.
      const app = path.match(/^(?:apps|packages)\/[^/]+\//)?.[0]
      if (!app || here(app)) missingShared.push(path)
    } else {
      const lines = drift(path)
      if (lines.length > 0) shared.push({ path, lines })
    }
  } else if (!here(path) && !/^(apps|packages)\//.test(path)) {
    absentProject.push(path)
  }
}

// A part this re-stamp drops: the jig-owned files only it shipped go, like
// any file the jig stops shipping. The rest (an app, a workflow, a licence)
// is the project's to remove: named, never deleted. One line per app or
// package the new composition no longer has, not one per file in it.
for (const path of gone) {
  if (!here(path)) continue
  const why = ` (dropped with ${partOf(path, dropped)})`
  if (classify(path) === 'owned') {
    writes.push({ path, action: 'remove', owner: 'owned', why })
    continue
  }
  const app = path.match(/^(?:apps|packages)\/[^/]+\//)?.[0]
  const whole = app && filesUnder(reference, app).length === 0
  const named = whole ? app : path
  if (!leftovers.some((left) => left.path === named))
    leftovers.push({ path: named, why })
}

// Without the recorded stamp, a dropped part's jig-owned files are told from
// the repo itself: one the new stamp lacks is named, never removed, since
// nothing says which part shipped it. Once --apply rewrites .jig.json,
// nothing will name it again.
if (unstampable)
  for (const path of OWNED.filter((pattern) => !pattern.endsWith('/')))
    if (here(path) && !existsSync(join(reference, path)))
      leftovers.push({
        path,
        why: ' (owned; the recorded composition could not be stamped)',
      })

// A file both compositions stamp can still carry a dropped part's entries:
// the package.json scripts and dependencies only the recorded stamp has,
// which this repo still has (a script calling a file that just went).
const entryGroups = ['scripts', 'dependencies', 'devDependencies']
const packageFiles = previous
  ? filesUnder(previous).filter(
      (path) =>
        /(^|\/)package\.json$/.test(path) &&
        existsSync(join(reference, path)) &&
        existsSync(join(target, path)),
    )
  : []
for (const path of packageFiles.sort()) {
  let then, now, mine
  try {
    then = JSON.parse(text(previous, path))
    now = JSON.parse(text(reference, path))
    mine = JSON.parse(text(target, path))
  } catch {
    continue // not valid JSON here: the shared report says so
  }
  for (const group of entryGroups)
    for (const key of Object.keys(then[group] ?? {}))
      if (now[group]?.[key] === undefined && mine[group]?.[key] !== undefined)
        leftovers.push({
          path: `${path}: ${group}.${key}`,
          why: ` (dropped with ${partWithKey(path, key)})`,
        })
}

// A jig-owned directory is replaced whole: what the jig no longer ships goes.
for (const dir of ownedDirectories)
  for (const path of filesUnder(target, dir))
    if (
      !existsSync(join(reference, path)) &&
      !writes.some((write) => write.path === path)
    )
      writes.push({ path, action: 'remove', owner: 'owned' })

for (const { file, summary, migrate } of MIGRATIONS) {
  if (!here(file)) continue
  const content = migrate(text(target, file))
  if (content !== null)
    writes.push({ path: file, action: 'migrate', owner: 'project', content, note: summary })
}

// --- report -----------------------------------------------------------------

const out = []
const version = ({ commit, date, dirty } = {}) =>
  commit
    ? `${commit.slice(0, 12)} (${String(date).slice(0, 10)})${dirty ? ' with uncommitted changes' : ''}`
    : `an unversioned jig (${String(date).slice(0, 10)})`
const jigNow = JSON.parse(text(reference, '.jig.json')).jig

out.push(`re-stamp ${name} at ${target}${args.apply ? '' : ' (dry run)'}`)
out.push(`  stamped from: ${record ? version(record.jig) : 'no record (.jig.json absent)'}`)
out.push(`  this jig:     ${version(jigNow)}`)
out.push(`  flavors:      ${flavors.join(', ') || '(none)'}`)
out.push(`  layers:       ${layers.join(', ') || '(none)'}`)

if (added.length > 0 || dropped.length > 0 || vanished.length > 0)
  out.push(
    `  recorded:     flavors ${recordedAll.flavors.join(', ') || '(none)'} · layers ${recordedAll.layers.join(', ') || '(none)'}`,
  )
for (const part of vanished)
  out.push(
    `  dropped:      ${part} is no longer in the jig; what it left is not listed`,
  )
if (unstampable)
  out.push(
    '  compared:     not with it: the recorded composition could not be stamped (see the warning)',
    `                --apply overwrites the old record in .jig.json, the one place the dropped parts are named${args.force ? '' : ', so it needs --force'}`,
  )

// What --apply refuses whatever the flags: a write that lands outside the repo.
const caveat = (path) =>
  escapes(path)
    ? ' (outside this repo through a symlinked directory: --apply refuses it)'
    : isLink(path)
      ? ' (a symlink here: --apply refuses it without --force)'
      : ''

out.push('', `jig-owned: replaced whole${args.apply ? '' : ' with --apply'}`)
for (const { path, action, why = '' } of writes.filter((write) => write.owner === 'owned'))
  out.push(`  ${action.padEnd(8)}${path}${why}${caveat(path)}`)
out.push(`  ${ownedCurrent} already current`)

const started = writes.filter(
  (write) => write.action === 'create' && write.owner !== 'owned',
)
if (started.length > 0 || occupied.length > 0) {
  out.push(
    '',
    `added to the composition: stamped where this repo has no file${args.apply ? '' : ', with --apply'}`,
  )
  for (const { path, why } of started)
    out.push(`  create  ${path}${why}${caveat(path)}`)
  for (const { path, why } of occupied)
    out.push(`  skip    ${path}${why}: exists here; not stamped into`)
}

if (leftovers.length > 0) {
  out.push('', 'dropped from the composition: never deleted. Remove what this repo no longer uses')
  for (const { path, why } of leftovers) out.push(`  left    ${path}${why}`)
}

const migrations = writes.filter((write) => write.action === 'migrate')
if (migrations.length > 0) {
  out.push('', `migrations: the one change the new jig needs in a project file${args.apply ? '' : ', made with --apply'}`)
  for (const { path, note } of migrations) out.push(`  migrate ${path}: ${note}`)
}

if (shared.length > 0 || missingShared.length > 0) {
  out.push('', 'shared: never written. Merge what you want by hand')
  for (const path of missingShared) out.push(`  missing ${path}`)
  for (const { path, lines } of shared) {
    out.push('', `  ${path}`)
    out.push(...lines)
  }
}

if (absentProject.length > 0) {
  out.push('', 'project-owned: never touched. The jig stamps these once and this repo has none')
  for (const path of absentProject) out.push(`  absent  ${path}`)
}

if (unclassified.length > 0) {
  out.push('', 'unclassified (a jig bug: add them to scripts/restamp-rules.mjs); treated as shared')
  for (const path of unclassified) out.push(`  ${path}`)
}

const clean =
  writes.length === 0 &&
  shared.length === 0 &&
  missingShared.length === 0 &&
  absentProject.length === 0 &&
  leftovers.length === 0 &&
  occupied.length === 0 &&
  vanished.length === 0

// --- apply ------------------------------------------------------------------

// A write that lands outside the repo, through a symlinked directory, is
// refused even with --force: git cannot get it back, and it is not the
// project's file to change.
if (args.apply) {
  const away = writes.filter(({ path }) => escapes(path)).map(({ path }) => path)
  if (away.length > 0)
    fail(
      `these paths lead outside ${target} through a symlinked directory, and --apply would write or remove there; --force does not override this. Replace the symlinked directory with a real one first:\n${away.join('\n')}`,
    )
}

// The record of a composition that could not be stamped is all that names
// what its dropped parts left; --apply would overwrite it with the new one.
if (args.apply && unstampable && !args.force)
  fail(
    `the recorded composition (flavors ${recordedAll.flavors.join(', ') || '(none)'} · layers ${recordedAll.layers.join(', ') || '(none)'}) could not be stamped, so what the dropped parts left is not fully known, and --apply would overwrite the old record in .jig.json that names them. Run without --apply and remove what is listed as left, or pass --force`,
  )

// What --apply would lose without git to get it back: a change not
// committed (staged, unstaged, untracked, deleted), a gitignored file, or a
// symlink the project chose (writing through it would change its target).
if (args.apply && writes.length > 0 && !args.force) {
  const links = writes.filter(({ path }) => isLink(path)).map(({ path }) => path)
  if (links.length > 0)
    fail(
      `these jig-owned paths are symlinks here, and --apply would write through them; replace them with files, or pass --force to replace the links:\n${links.join('\n')}`,
    )
  const inRepo =
    git(['rev-parse', '--is-inside-work-tree'], target).stdout?.trim() === 'true'
  if (!inRepo)
    fail(
      `${target} is not a git work tree, so --apply could not be undone; commit it to git first, or pass --force`,
    )
  const status = git(
    [
      '--literal-pathspecs',
      'status',
      '--porcelain',
      '--ignored',
      '--untracked-files=all',
      '--',
      ...writes.map(({ path }) => path),
    ],
    target,
  )
  if (status.status !== 0) fail(`git status failed in ${target}: ${status.stderr.trim()}`)
  const dirty = status.stdout.trimEnd()
  if (dirty)
    fail(
      `these files have uncommitted changes, or are gitignored, and --apply would overwrite or remove them; commit or stash them, or pass --force:\n${dirty}`,
    )
}

if (args.apply)
  for (const { path, action, content } of writes) {
    const file = join(target, path)
    if (action === 'remove' || isLink(path)) rmSync(file)
    if (action !== 'remove') {
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, content)
    }
  }

out.push('')
if (clean) out.push('nothing to do: this repo matches the jig')
else if (args.apply && writes.length > 0)
  out.push(
    `applied ${writes.length} change${writes.length === 1 ? '' : 's'}. Merge the shared files, run the project's verify, and commit`,
  )
else if (writes.length > 0)
  out.push(`dry run: nothing written. Re-run with --apply${unstampable ? ' --force' : ''} to make the ${writes.length} change${writes.length === 1 ? '' : 's'} listed to be written`)
else
  out.push(
    `${args.apply ? 'nothing written' : 'dry run'}: the jig-owned files are current; what is listed above is for you to merge or remove`,
  )

if (args.reference) out.push(`reference stamp kept at ${reference}`)
console.log(out.join('\n'))
