// The port registry's write: it re-reads the file, so an entry another
// stamp wrote while this one composed survives, and its block is refused.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { claimBlock, readRegistry, recordBlock } from './ports.mjs'

const scratch = mkdtempSync(join(tmpdir(), 'jig-ports-test-'))
after(() => rmSync(scratch, { recursive: true, force: true }))

let counter = 0
function registry(projects = {}) {
  const path = join(scratch, `ports-${counter++}.json`)
  const range = { first: 13000, last: 14999 }
  writeFileSync(path, JSON.stringify({ range, blockSize: 10, projects }))
  return path
}
const projects = (path) => JSON.parse(readFileSync(path, 'utf8')).projects

describe('recordBlock', () => {
  it('keeps an entry another stamp wrote after this one claimed', () => {
    const path = registry({ first: { base: 13000 } })
    const { base } = claimBlock(readRegistry(path), 'mine')
    // Another stamp records its block while this one composes.
    writeFileSync(
      path,
      JSON.stringify({
        ...JSON.parse(readFileSync(path, 'utf8')),
        projects: { first: { base: 13000 }, theirs: { base: 13100 } },
      }),
    )
    recordBlock(path, 'mine', base)
    assert.deepEqual(projects(path), {
      first: { base: 13000 },
      theirs: { base: 13100 },
      mine: { base: 13010 },
    })
  })

  it('refuses a block another stamp took after this one claimed', () => {
    const path = registry()
    const { base } = claimBlock(readRegistry(path), 'mine')
    writeFileSync(
      path,
      JSON.stringify({
        ...JSON.parse(readFileSync(path, 'utf8')),
        projects: { theirs: { base: 13000 } },
      }),
    )
    const before = readFileSync(path, 'utf8')
    assert.throws(() => recordBlock(path, 'mine', base), /theirs/)
    assert.equal(readFileSync(path, 'utf8'), before)
  })

  it('leaves the file alone when the name already holds the block', () => {
    const path = registry({ mine: { base: 13500 } })
    const before = readFileSync(path, 'utf8')
    recordBlock(path, 'mine', 13500)
    assert.equal(readFileSync(path, 'utf8'), before)
  })

  it('refuses when the name got another block meanwhile', () => {
    const path = registry({ mine: { base: 13500 } })
    assert.throws(() => recordBlock(path, 'mine', 13000), /13500/)
  })
})

describe('claimBlock', () => {
  // A kebab-case name can be an Object.prototype key; it is still new.
  it('allocates for a name that is an Object.prototype key', () => {
    const path = registry()
    assert.deepEqual(claimBlock(readRegistry(path), 'constructor'), {
      base: 13000,
      isNew: true,
    })
    assert.equal(recordBlock(path, 'constructor', 13000), true)
    assert.deepEqual(projects(path), { constructor: { base: 13000 } })
  })
})
