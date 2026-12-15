/**
 * Integration protection tests against a real shadow repository.
 *
 * These encode the exact failure modes found in the audit:
 *   - a directory protected only *after* a node was created must survive a
 *     rollback to that node (the union, not the node's own list);
 *   - a nested git root must never be deleted by `clean -fd`;
 *   - an abandoned `index.lock` must not poison the session forever.
 */

import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { access, mkdir, readFile, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { after, before, test } from 'node:test'

import { normalizeConfig } from '../src/config.js'
import { createEngine } from '../src/engine.js'
import { createGitSnapshot } from '../src/snapshot.js'
import { gitForTest, makeSession, scratch, TEST_ROOT } from './helpers.js'

let binary
const created = []

before(async () => {
  await mkdir(TEST_ROOT, { recursive: true })
  binary = await gitForTest()
})

after(async () => {
  for (const space of created) await space.cleanup()
})

/** @param {string} cwd @param {string[]} args */
function git(cwd, args) {
  return new Promise((resolve, reject) => {
    execFile(binary, args, { cwd, windowsHide: true, encoding: 'utf8' }, (error, stdout, stderr) => {
      if (error !== null) {
        reject(new Error(`git ${args.join(' ')}: ${String(stderr).trim() || error.message}`))
        return
      }
      resolve(String(stdout).trim())
    })
  })
}

/** @param {string} path */
async function exists(path) {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

/**
 * A workspace plus the engine over it. `setup()` returns the pieces so a test
 * can build a second engine with a changed config, exactly like a reloaded
 * plugin would.
 */
async function setup(name, { extraExcludes = [] } = {}) {
  const space = await scratch(name)
  created.push(space)
  const workspace = join(space.dir, 'ws')
  const gitDir = join(space.dir, 'meta', 'shadow.git')
  await mkdir(workspace, { recursive: true })
  await writeFile(join(workspace, 'a.txt'), 'root\n', 'utf8')

  const backend = createGitSnapshot({ binary, gitDir, workTree: workspace })
  const config = normalizeConfig({ extraExcludes })
  const engine = createEngine({
    rootDir: join(space.dir, 'data'),
    sessionId: 'session-protect',
    workspace,
    backend,
    config,
    now: () => 1_700_000_000_000,
  })
  return { space, workspace, gitDir, backend, engine, config }
}

/** Build a second engine over the same tree with a different config. */
function reload(fixture, extraExcludes) {
  return createEngine({
    rootDir: join(fixture.space.dir, 'data'),
    sessionId: 'session-protect',
    workspace: fixture.workspace,
    backend: fixture.backend,
    config: normalizeConfig({ extraExcludes }),
    now: () => 1_700_000_001_000,
  })
}

test('a directory protected after the fact survives a rollback to an older node', async () => {
  const fixture = await setup('protected-later')
  const { workspace, engine, backend } = fixture
  const session = makeSession([{ role: 'user', text: 'go' }])

  const first = await engine.initialize(session)
  const nodeA = first.node.node_id

  // The user only now decides that experiment output must never be touched.
  const reloaded = reload(fixture, ['build/results/'])
  await mkdir(join(workspace, 'build', 'results'), { recursive: true })
  await writeFile(join(workspace, 'build', 'results', 'y.log'), 'precious\n', 'utf8')

  await reloaded.restoreWorkspace(nodeA)

  assert.equal(await exists(join(workspace, 'build', 'results', 'y.log')), true,
    'the artefact must survive clean -fd')
  const excludes = await readFile(join(backend.location.gitDir, 'info', 'exclude'), 'utf8')
  assert.match(excludes, /\/build\/results/u)
})

test('without the union, the same rollback deletes the artefact (guards the mechanism)', async () => {
  const fixture = await setup('unprotected-control')
  const { workspace } = fixture
  const backend = createGitSnapshot({
    binary,
    gitDir: join(fixture.space.dir, 'meta', 'shadow.git'),
    workTree: workspace,
  })
  await backend.ensureRepository()
  await mkdir(join(workspace, 'results'), { recursive: true })
  await writeFile(join(workspace, 'results', 'x.log'), 'v1\n', 'utf8')
  const capture = await backend.capture()
  const ref = await backend.pin(capture.treeSha, 'old', 'old')

  await writeFile(join(workspace, 'results', 'y.log'), 'precious\n', 'utf8')
  await backend.restore(ref)   // no `excludes` option: the pre-fix path

  assert.equal(await exists(join(workspace, 'results', 'y.log')), false,
    'this is the deletion the union prevents')
})

test('a nested git root is recorded, protected, and never deleted by a rollback', async () => {
  const fixture = await setup('submodule')
  const { workspace, engine } = fixture
  const session = makeSession([{ role: 'user', text: 'go' }])

  const first = await engine.initialize(session)
  const before = first.node.node_id
  assert.deepEqual(first.node.submodules ?? [], [], 'nothing nested yet')

  const nested = join(workspace, 'deps', 'nested')
  await mkdir(nested, { recursive: true })
  await git(nested, ['init', '-q'])
  await writeFile(join(nested, 'f.txt'), 'one\n', 'utf8')
  await git(nested, ['add', '-A'])
  await git(nested, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'n1'])
  await writeFile(join(nested, 'f.txt'), 'two\n', 'utf8')

  const saved = await engine.save(session, { trigger: 'manual', force: true })
  assert.equal(saved.created, true)
  const recorded = saved.node.submodules
  assert.equal(Array.isArray(recorded), true)
  assert.deepEqual(recorded.map(item => item.path), ['deps/nested'])
  assert.equal(recorded[0].dirty, true, 'its uncommitted work is reported')

  // Roll back to the node captured before the submodule existed.
  await engine.restoreWorkspace(before)

  assert.equal(await exists(join(nested, '.git')), true, 'the nested repository survives clean -fd')
  assert.equal(await exists(join(nested, 'f.txt')), true)
  assert.equal((await readFile(join(nested, 'f.txt'), 'utf8')).trim(), 'two',
    'and its uncommitted content is left alone, which is why the node warns')
})

test('an abandoned index.lock is cleared before the next capture', async () => {
  const fixture = await setup('stale-lock')
  const { engine, gitDir } = fixture
  const session = makeSession([{ role: 'user', text: 'go' }])
  await engine.initialize(session)

  const lock = join(gitDir, 'index.lock')
  await writeFile(lock, '', 'utf8')
  const old = new Date(Date.now() - 10 * 60_000)
  await utimes(lock, old, old)

  const saved = await engine.save(session, { trigger: 'manual', force: true })
  assert.equal(saved.created, true, 'the capture ran despite the abandoned lock')
  assert.equal(await exists(lock), false, 'and the stale lock is gone')
})

test('a lock younger than the grace window is left alone', async () => {
  const fixture = await setup('fresh-lock')
  const { engine, gitDir } = fixture
  const session = makeSession([{ role: 'user', text: 'go' }])
  await engine.initialize(session)

  const lock = join(gitDir, 'index.lock')
  await writeFile(lock, '', 'utf8')

  await assert.rejects(() => engine.save(session, { trigger: 'manual', force: true }))
  assert.equal(await exists(lock), true, 'a live lock is never removed underneath another process')
  await utimes(lock, new Date(0), new Date(0))
  await fixture.backend.clearStaleLock({ ageMs: 0 })
})

test('a forced clear removes a lock even when its timestamp is in the future', async () => {
  const fixture = await setup('future-lock')
  const lock = join(fixture.gitDir, 'index.lock')
  await mkdir(fixture.gitDir, { recursive: true })
  await writeFile(lock, '', 'utf8')
  const future = new Date(Date.now() + 60_000)
  await utimes(lock, future, future)

  assert.equal(await fixture.backend.clearStaleLock({ ageMs: 60_000 }), false, 'a future-dated lock is not stale')
  assert.equal(await exists(lock), true)
  assert.equal(await fixture.backend.clearStaleLock({ ageMs: 0 }), true, 'a forced clear ignores the clock skew')
  assert.equal(await exists(lock), false)
})

test('an aborted capture clears its own lock and leaves no half-written node', async () => {
  const fixture = await setup('abort')
  const { engine, backend } = fixture
  const session = makeSession([{ role: 'user', text: 'go' }])
  const initialized = await engine.initialize(session)
  const nodesBefore = Object.keys(initialized.tree.nodes).length

  // Simulate the interruption: `git add` dies holding the index lock.
  const lock = join(backend.location.gitDir, 'index.lock')
  await writeFile(lock, '', 'utf8')
  const aborting = {
    ...backend,
    async capture() {
      const error = new Error('aborted')
      error.name = 'AbortError'
      throw error
    },
  }
  const engineWithAbort = createEngine({
    rootDir: join(fixture.space.dir, 'data'),
    sessionId: 'session-protect',
    workspace: fixture.workspace,
    backend: aborting,
    config: fixture.config,
    now: () => 1_700_000_002_000,
  })

  await assert.rejects(() => engineWithAbort.save(session, { trigger: 'manual', force: true }))
  assert.equal(await exists(lock), false, 'the abort path removes the lock it created')

  const tree = JSON.parse(await readFile(join(fixture.space.dir, 'data', 'sessions', 'session-protect', 'tree.json'), 'utf8'))
  assert.equal(Object.keys(tree.nodes).length, nodesBefore, 'no half-written node reached tree.json')
})

test('protection can be turned off for submodules', async () => {
  const space = await scratch('protect-off')
  created.push(space)
  const workspace = join(space.dir, 'ws')
  await mkdir(workspace, { recursive: true })
  await writeFile(join(workspace, 'a.txt'), 'root\n', 'utf8')
  const backend = createGitSnapshot({ binary, gitDir: join(space.dir, 'shadow.git'), workTree: workspace })
  const engine = createEngine({
    rootDir: join(space.dir, 'data'),
    sessionId: 'session-off',
    workspace,
    backend,
    config: normalizeConfig({ protect: { submodules: false } }),
    now: () => 1_700_000_003_000,
  })
  const nested = join(workspace, 'deps', 'nested')
  await mkdir(nested, { recursive: true })
  await git(nested, ['init', '-q'])
  await writeFile(join(nested, 'f.txt'), 'x\n', 'utf8')
  await git(nested, ['add', '-A'])
  await git(nested, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'n1'])

  const saved = await engine.initialize(makeSession([{ role: 'user', text: 'go' }]))
  assert.equal(saved.node.submodules, undefined, 'with the switch off nothing is probed or recorded')
})
