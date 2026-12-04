// The port registry: one block of local ports per project, so every stack
// can run side by side on one machine (docs/DECISIONS.md, 2026-12-05).
// The registry is the jig's `ports.json`. A project entry is either
// `{ "base": n }`, a block the generator allocated, or `{ "ports": [...] }`,
// ports a project picked by hand before the registry, which nothing may take.
// Zero dependencies.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'

const EMPTY = {
  range: { first: 13000, last: 14999 },
  blockSize: 10,
  projects: {},
}

const isPort = (value) =>
  Number.isInteger(value) && value >= 1024 && value <= 65535

export function readRegistry(path) {
  if (!existsSync(path)) return structuredClone(EMPTY)
  let registry
  try {
    registry = JSON.parse(readFileSync(path, 'utf8'))
  } catch (cause) {
    throw new Error(`${path} is not valid JSON: ${cause.message}`)
  }
  const { range, blockSize, projects } = registry ?? {}
  const isValid =
    isPort(range?.first) &&
    isPort(range?.last) &&
    Number.isInteger(blockSize) &&
    blockSize > 0 &&
    projects !== null &&
    typeof projects === 'object' &&
    Object.values(projects).every((entry) =>
      Array.isArray(entry?.ports)
        ? entry.ports.length > 0 && entry.ports.every(isPort)
        : isPort(entry?.base),
    )
  if (!isValid)
    throw new Error(
      `${path} is not a port registry: it needs "range" {first, last}, "blockSize" and "projects", each project { "base": n } or { "ports": [...] }`,
    )
  return registry
}

// The ports an entry holds, as [first, last] spans.
const spans = (entry, size) =>
  entry.ports
    ? entry.ports.map((port) => [port, port])
    : [[entry.base, entry.base + size - 1]]

// The block `name` gets: its own if the registry has one, `requested` if
// given and free, else the first free block of the range. `isNew` says the
// registry needs the entry added.
export function claimBlock(registry, name, requested) {
  const { range, blockSize: size, projects } = registry
  // Own keys only: `constructor` is a kebab-case name, and an inherited
  // Object.prototype value would read as a block the name already holds.
  const own = Object.hasOwn(projects, name) ? projects[name] : undefined
  if (own?.ports)
    throw new Error(
      `${name} is in the port registry with ports it picked by hand (${own.ports.join(', ')}): it is an existing project. Re-stamp it with scripts/restamp.mjs, stamp it without a block (--no-ports), or choose another name`,
    )
  if (own) {
    if (requested !== undefined && requested !== own.base)
      throw new Error(
        `${name} already has the block at ${own.base} in the port registry; drop --port-base, or change the registry by hand`,
      )
    return { base: own.base, isNew: false }
  }
  const taken = Object.entries(projects).flatMap(([other, entry]) =>
    spans(entry, size).map(([from, to]) => ({ other, from, to })),
  )
  const clash = (base) =>
    taken.find(({ from, to }) => from <= base + size - 1 && to >= base)
  if (requested !== undefined) {
    if (!isPort(requested) || !isPort(requested + size - 1))
      throw new Error(
        `--port-base must be a port from 1024 to ${65536 - size}, so its block of ${size} fits`,
      )
    const hit = clash(requested)
    if (hit)
      throw new Error(
        `--port-base ${requested}: the block ${requested}–${requested + size - 1} overlaps ${hit.other} (${hit.from === hit.to ? hit.from : `${hit.from}–${hit.to}`}) in the port registry`,
      )
    return { base: requested, isNew: true }
  }
  for (let base = range.first; base + size - 1 <= range.last; base += size)
    if (!clash(base)) return { base, isNew: true }
  throw new Error(
    `no free port block in ${range.first}–${range.last}: widen "range" in the port registry`,
  )
}

// Adds `name`'s block to the registry at `path`. The file is read again
// here, not reused from the claim, so an entry another stamp wrote during
// this stamp is kept, and a block it took is refused rather than shared.
// Unlocked: this narrows the race to the moment of writing, not closes it.
// Returns whether the file changed.
export function recordBlock(path, name, base) {
  const registry = readRegistry(path)
  let claim
  try {
    claim = claimBlock(registry, name, base)
  } catch (error) {
    throw new Error(
      `the port registry changed while ${name} was stamped: ${error.message}`,
    )
  }
  if (!claim.isNew) return false
  registry.projects[name] = { base }
  writeFileSync(path, formatRegistry(registry))
  return true
}

// One line per project, so each stamp adds one line to the diff.
const inline = (value) => {
  if (Array.isArray(value)) return `[${value.map(inline).join(', ')}]`
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  const entries = Object.entries(value)
  if (entries.length === 0) return '{}'
  return `{ ${entries.map(([key, v]) => `${JSON.stringify(key)}: ${inline(v)}`).join(', ')} }`
}

export function formatRegistry(registry) {
  const { projects, ...head } = registry
  const lines = Object.entries(head).map(
    ([key, value]) => `  ${JSON.stringify(key)}: ${inline(value)},`,
  )
  const entries = Object.entries(projects).map(
    ([name, entry]) => `    ${JSON.stringify(name)}: ${inline(entry)}`,
  )
  const body =
    entries.length === 0
      ? '  "projects": {}'
      : `  "projects": {\n${entries.join(',\n')}\n  }`
  return `{\n${[...lines, body].join('\n')}\n}\n`
}
