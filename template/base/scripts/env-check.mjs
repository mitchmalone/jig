#!/usr/bin/env node
// The env check: no .env file in the working tree holds a value. Values live
// in Infisical and reach the shell through direnv (see docs/STANDARDS.md,
// "Environment & Configuration", and docs/SECRETS.md).
//
//   node scripts/env-check.mjs [dir]   # default: the git root
//
// An env file is `.env` or `.env.<anything>`, at any depth, tracked,
// untracked or gitignored: a gitignored file is still a value on disk.
// Dependency and build trees (`node_modules`, `.git`, `.build`, `target`,
// `.venv`, `vendor`, `Pods`) are skipped, and so is `.envrc` (the direnv
// recipe). A key may be left empty (`KEY=`, `KEY=""`) or hold a placeholder
// in angle brackets (`KEY=<from infisical>`); anything else is a value,
// defaults like `PORT=3000` included. Lines are read the way dotenv reads
// them (`export KEY=`, `KEY: value`, CRLF or CR endings, a quoted value that
// spans lines, an unquoted PEM block). The report names only file, line and
// a key that matched at the start of a line, never any part of a value: a
// line that can only be base64 padding is reported by number alone. Zero
// dependencies. Exit codes: 0 clean, 1 a value was found, 2 the check could
// not run (a missing or unreadable root, an env file that can't be read, or
// any other error). An unreadable directory below the root is skipped with a
// warning.
import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync, realpathSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '.build',
  'target',
  '.venv',
  'vendor',
  'Pods',
])
// The key is what dotenv accepts ([\w.-]+), so nothing dotenv would load
// slips past as "not an assignment".
const ASSIGNMENT = /^\s*(?:export\s+)?([\w.-]+)(?:\s*=|:(?=\s|$))(.*)$/

export const isEnvFile = (name) => name === '.env' || name.startsWith('.env.')

// Index of the first unescaped `quote` in text at or after `from`, or -1.
function closingQuote(text, quote, from) {
  for (let i = from; i < text.length; i++) {
    if (text[i] === '\\') i++
    else if (text[i] === quote) return i
  }
  return -1
}

const isPlaceholder = (value) => value === '' || /^<[^<>]*>$/.test(value)

// Reads a value as dotenv does. Returns { value } for a value on one line,
// or { open: quote } for a quoted value that doesn't close on its line.
function readValue(raw) {
  const text = raw.trim()
  const quote = text[0]
  if (quote === '"' || quote === "'" || quote === '`') {
    const close = closingQuote(text, quote, 1)
    if (close === -1) return { open: quote }
    const rest = text.slice(close + 1).trim()
    // Text after the closing quote is fine only as a comment.
    if (rest === '' || rest.startsWith('#'))
      return { value: text.slice(1, close) }
    return { value: text }
  }
  return { value: text.replace(/(^|\s+)#.*$/, '').trim() }
}

// The marker that ends an unquoted PEM block, when the value opens one.
function pemEnd(value) {
  const begin = /-----BEGIN ([^-]+)-----/.exec(value)
  if (!begin || value.includes('-----END ')) return null
  return `-----END ${begin[1]}`
}

// Each line that assigns a value, as { line, key }. A line that can only be
// base64 padding inside an unquoted multi-line value (`abc==` reads as a key)
// gets key null, so the report never prints its text.
export function assignedKeys(text) {
  const found = []
  let open = null // what closes a multi-line value still open
  text.split(/\r\n?|\n/).forEach((line, index) => {
    if (open) {
      const closed =
        open.length === 1
          ? closingQuote(line, open, 0) !== -1
          : line.includes(open)
      if (closed) open = null
      return // a line inside a value is never read as a key
    }
    if (/^\s*#/.test(line)) return
    const match = ASSIGNMENT.exec(line)
    if (!match) return
    if (/^=+\s*$/.test(match[2])) {
      found.push({ line: index + 1, key: null })
      return
    }
    const read = readValue(match[2])
    open = read.open ?? pemEnd(read.value)
    if (read.open || !isPlaceholder(read.value))
      found.push({ line: index + 1, key: match[1] })
  })
  return found
}

const SKIPPABLE = new Set(['EACCES', 'EPERM', 'ENOENT'])
const warnSkip = (path, code) =>
  console.error(`env-check: skipped ${path}: ${code}`)

// Relative paths of every env file under root. Symlinked directories are
// not followed; a symlinked file is. An unreadable directory below the root
// is passed to onSkip and skipped; an unreadable root throws.
export function findEnvFiles(root, onSkip = warnSkip) {
  const found = []
  const walk = (dir) => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch (error) {
      if (dir === root || !SKIPPABLE.has(error.code)) throw error
      onSkip(relative(root, dir), error.code)
      return
    }
    for (const entry of entries) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(path)
      } else if (isEnvFile(entry.name)) {
        found.push(relative(root, path))
      }
    }
  }
  walk(root)
  return found
}

function gitRoot() {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  } catch {
    return process.cwd()
  }
}

export function main(argv) {
  const root = resolve(argv[0] ?? gitRoot())
  let files
  try {
    files = findEnvFiles(root)
  } catch (error) {
    console.error(`env-check: cannot read ${root}: ${error.code ?? error}`)
    return 2
  }
  const problems = []
  for (const file of files) {
    let text
    try {
      text = readFileSync(join(root, file), 'utf8')
    } catch (error) {
      // A dangling symlink holds nothing. Any other env file that can't be
      // read may hold a value, so the check can't pass.
      if (error.code === 'ENOENT') continue
      console.error(`env-check: cannot read ${file}: ${error.code ?? error}`)
      return 2
    }
    for (const { line, key } of assignedKeys(text))
      problems.push(`  ${file}:${line} ${key ?? '(part of a value)'}`)
  }
  if (problems.length === 0) {
    console.log('env-check: no .env file holds a value')
    return 0
  }
  console.error(
    [
      'env-check: these .env keys hold values. Move each value to Infisical,',
      'then delete the file or empty the key. See docs/SECRETS.md in a',
      'stamped project, "Migrating a repo" (template/base/docs in the jig):',
      ...problems,
    ].join('\n'),
  )
  return 1
}

function run(argv) {
  try {
    return main(argv)
  } catch (error) {
    console.error(`env-check: could not run: ${error.message ?? error}`)
    return 2
  }
}

const invoked = process.argv[1] && realpathSync(process.argv[1])
if (invoked === fileURLToPath(import.meta.url))
  process.exit(run(process.argv.slice(2)))
