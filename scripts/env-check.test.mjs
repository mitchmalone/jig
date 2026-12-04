// Tests for the stamped env check. It lives in the template (every project
// gets a copy); its tests live here, where the jig's gate runs them.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  assignedKeys,
  findEnvFiles,
  isEnvFile,
} from '../template/base/scripts/env-check.mjs'

const jigRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const script = join(jigRoot, 'template/base/scripts/env-check.mjs')
const scratch = mkdtempSync(join(tmpdir(), 'jig-env-check-'))
after(() => rmSync(scratch, { recursive: true, force: true }))

let counter = 0
function tree(files) {
  const dir = join(scratch, `tree-${counter++}`)
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), content)
  }
  return dir
}

// A git hook exports GIT_DIR and friends, which would point every git call
// in these trees at the jig's own repo. Run each child without them.
const env = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')),
)
const check = (cwd, args = []) =>
  spawnSync(process.execPath, [script, ...args], {
    cwd,
    env,
    encoding: 'utf8',
  })

describe('isEnvFile', () => {
  it('matches .env and .env.<anything>', () => {
    for (const name of ['.env', '.env.local', '.env.api.example', '.env.prod'])
      assert.equal(isEnvFile(name), true, name)
  })

  it('leaves the direnv recipe and look-alikes alone', () => {
    for (const name of ['.envrc', '.envrc.example', 'env.ts', '.environment'])
      assert.equal(isEnvFile(name), false, name)
  })
})

describe('assignedKeys', () => {
  it('finds a key with a value, by line, never returning the value', () => {
    const found = assignedKeys('# comment\nAPI_KEY=sk-live-123\n')
    assert.deepEqual(found, [{ line: 2, key: 'API_KEY' }])
    assert.doesNotMatch(JSON.stringify(found), /sk-live/)
  })

  it('allows empty values, quoted or not', () => {
    const text = 'A=\nB=""\nC=\'\'\nD= \nexport E=\nF=  # note\n'
    assert.deepEqual(assignedKeys(text), [])
  })

  it('allows an angle-bracket placeholder', () => {
    assert.deepEqual(assignedKeys('A=<your-key>\nB="<from infisical>"\n'), [])
  })

  it('counts everything else as a value, including "changeme"', () => {
    const text = 'export A=1\nB = "x"\nC=changeme\nD=<a>b\n'
    assert.deepEqual(
      assignedKeys(text).map(({ key }) => key),
      ['A', 'B', 'C', 'D'],
    )
  })

  it('reads any key dotenv reads, a leading digit or dot included', () => {
    const text = '1KEY=secret\n.KEY=x\nmy.key-2=y\n'
    assert.deepEqual(
      assignedKeys(text).map(({ key }) => key),
      ['1KEY', '.KEY', 'my.key-2'],
    )
  })

  it('ignores comments, blanks and lines that are not assignments', () => {
    assert.deepEqual(assignedKeys('\n# A=1\n  # B=2\nnot an assignment\n'), [])
  })

  it('reports a multi-line PEM value once, under its key', () => {
    const text = [
      'A=',
      'CERT="-----BEGIN CERTIFICATE-----',
      'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC==',
      'abc==',
      '-----END CERTIFICATE-----"',
      'B=',
      '',
    ].join('\n')
    const found = assignedKeys(text)
    assert.deepEqual(found, [{ line: 2, key: 'CERT' }])
    assert.doesNotMatch(JSON.stringify(found), /MIIE|abc/)
  })

  it('reports a multi-line JSON value once, under its key', () => {
    const text = [
      "SERVICE_ACCOUNT='{",
      '  "token=abc": "x",',
      '  "client_secret=": "y"',
      "}'",
      'C=1',
      '',
    ].join('\n')
    assert.deepEqual(assignedKeys(text), [
      { line: 1, key: 'SERVICE_ACCOUNT' },
      { line: 5, key: 'C' },
    ])
  })

  it('reports a quote that never closes, and nothing after it', () => {
    assert.deepEqual(assignedKeys('A=`one\nB=two\n'), [{ line: 1, key: 'A' }])
  })

  it('splits CRLF and CR-only line endings', () => {
    assert.deepEqual(assignedKeys('A=\r\nB=1\r\n'), [{ line: 2, key: 'B' }])
    assert.deepEqual(assignedKeys('A=\rB=1\rC=\r'), [{ line: 2, key: 'B' }])
  })

  it('reads the export prefix and the colon syntax', () => {
    const text = 'export A=1\nexport B=\nC: 2\nD:\nE: ""\n'
    assert.deepEqual(
      assignedKeys(text).map(({ key }) => key),
      ['A', 'C'],
    )
  })

  it('allows an empty quoted value followed by a comment', () => {
    const text = 'A="" # note\nB=\'\'  # note\nC="<x>" # note\n'
    assert.deepEqual(assignedKeys(text), [])
  })

  it('counts text after a closing quote that is not a comment', () => {
    assert.deepEqual(assignedKeys('A="" x\n'), [{ line: 1, key: 'A' }])
  })
})

describe('findEnvFiles', () => {
  it('finds env files at any depth, gitignored or not', () => {
    const dir = tree({
      '.env': '',
      'apps/api/.env.local': '',
      'apps/api/src/env.ts': '',
      '.envrc': '',
      '.gitignore': '.env*\n',
    })
    assert.deepEqual(findEnvFiles(dir).sort(), ['.env', 'apps/api/.env.local'])
  })

  it('skips dependency and build trees', () => {
    const dir = tree({
      'node_modules/pkg/.env': 'A=1',
      '.git/.env': 'A=1',
      'apps/web/node_modules/x/.env.test': 'A=1',
      '.build/checkouts/x/.env': 'A=1',
      'target/debug/.env': 'A=1',
      '.venv/lib/x/.env': 'A=1',
      'vendor/x/.env': 'A=1',
      'apps/ios/Pods/x/.env': 'A=1',
    })
    assert.deepEqual(findEnvFiles(dir), [])
  })

  it('warns about and skips a directory it cannot read', () => {
    const dir = tree({ '.env': '', 'locked/.env': 'A=1' })
    chmodSync(join(dir, 'locked'), 0o000)
    const skipped = []
    try {
      const found = findEnvFiles(dir, (path) => skipped.push(path))
      assert.deepEqual(found, ['.env'])
      assert.deepEqual(skipped, ['locked'])
    } finally {
      chmodSync(join(dir, 'locked'), 0o755)
    }
  })

  it('does not follow a symlinked directory', () => {
    const dir = tree({ 'real/.env': 'A=1' })
    symlinkSync(join(dir, 'real'), join(dir, 'link'))
    assert.deepEqual(findEnvFiles(dir), ['real/.env'])
  })
})

describe('the command', () => {
  it('passes a tree with no env values', () => {
    const dir = tree({ '.env.example': 'API_KEY=\nDB=<neon url>\n' })
    const result = check(dir, [dir])
    assert.equal(result.status, 0, result.stderr)
  })

  it('fails on a value, naming the file, line and key but not the value', () => {
    const dir = tree({ 'apps/api/.env.local': 'A=\nSECRET=hunter2\n' })
    const result = check(dir, [dir])
    assert.equal(result.status, 1)
    assert.match(result.stderr, /apps\/api\/\.env\.local:2 SECRET/)
    assert.match(result.stderr, /docs\/SECRETS\.md .*\n.*"Migrating a repo"/)
    assert.doesNotMatch(result.stderr + result.stdout, /hunter2/)
  })

  it('checks the git root when run from a subdirectory', () => {
    const dir = tree({ '.env': 'A=1\n', 'apps/api/x.ts': '' })
    const init = spawnSync('git', ['init', '-q'], { cwd: dir, env })
    assert.equal(init.status, 0, String(init.stderr))
    const result = check(join(dir, 'apps/api'))
    assert.equal(result.status, 1)
    assert.match(result.stderr, /^\s*\.env:1 A$/m)
  })

  it('never prints a line of a multi-line value', () => {
    const dir = tree({
      '.env': 'KEY="-----BEGIN-----\nabc==\ntoken=hunter2\n-----END-----"\n',
    })
    const result = check(dir, [dir])
    assert.equal(result.status, 1)
    assert.match(result.stderr, /^\s*\.env:1 KEY$/m)
    assert.doesNotMatch(result.stderr + result.stdout, /abc|token|hunter2/)
  })

  it('never prints a line of an unquoted PEM value', () => {
    // Built from parts so the secret scanner doesn't take it for a real key.
    const edge = (word) => `-----${word} PRIVATE KEY-----`
    const dir = tree({
      '.env': [
        `KEY=${edge('BEGIN')}`,
        'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7Us8cKj==',
        'Proc-Type: 4,ENCRYPTED',
        'Us8cKj=',
        edge('END'),
        'B=2',
        '',
      ].join('\n'),
    })
    const result = check(dir, [dir])
    assert.equal(result.status, 1)
    assert.match(result.stderr, /^\s*\.env:1 KEY$/m)
    assert.match(result.stderr, /^\s*\.env:6 B$/m)
    assert.doesNotMatch(result.stderr + result.stdout, /MIIE|Proc|Us8c/)
  })

  it('reports a padded base64 line by number, never by its text', () => {
    const dir = tree({
      '.env': 'CERT=QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo\nYWJjZGVmZ2hpamts==\n',
    })
    const result = check(dir, [dir])
    assert.equal(result.status, 1)
    assert.match(result.stderr, /^\s*\.env:1 CERT$/m)
    assert.match(result.stderr, /^\s*\.env:2 \(part of a value\)$/m)
    assert.doesNotMatch(result.stderr + result.stdout, /QUJD|YWJj/)
  })

  it('fails with exit 2 when an env file is unreadable', () => {
    const dir = tree({ '.env': 'A=secret\n' })
    chmodSync(join(dir, '.env'), 0o000)
    try {
      const result = check(dir, [dir])
      assert.equal(result.status, 2, result.stderr)
      assert.match(result.stderr, /^env-check: cannot read \.env: EACCES$/m)
      assert.doesNotMatch(result.stdout, /no \.env file holds a value/)
    } finally {
      chmodSync(join(dir, '.env'), 0o644)
    }
  })

  it('exits 2 with one line when the root is missing', () => {
    const result = check(scratch, [join(scratch, 'no-such-dir')])
    assert.equal(result.status, 2)
    assert.match(result.stderr, /^env-check: cannot read .*no-such-dir/)
    assert.equal(result.stderr.trim().split('\n').length, 1, result.stderr)
  })

  it('warns, skips and still passes when a directory is unreadable', () => {
    const dir = tree({ '.env.example': 'A=\n', 'locked/x': '' })
    chmodSync(join(dir, 'locked'), 0o000)
    try {
      const result = check(dir, [dir])
      assert.equal(result.status, 0, result.stderr)
      assert.match(result.stderr, /skipped locked/)
    } finally {
      chmodSync(join(dir, 'locked'), 0o755)
    }
  })

  it('runs through a symlink, the way the jig reaches it', () => {
    const dir = tree({ '.env': 'A=1\n' })
    const link = join(scratch, `link-${counter++}.mjs`)
    symlinkSync(script, link)
    const result = spawnSync(process.execPath, [link, dir], {
      env,
      encoding: 'utf8',
    })
    assert.equal(result.status, 1)
  })
})
