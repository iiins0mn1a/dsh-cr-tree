/**
 * Engine behaviour against a real shadow repository and a fake session.
 *
 * Covers the initial scope, dirty-check de-duplication,
 * auto-backup, temp retention with storage reclamation, and the restore path.
 */

import assert from 'node:assert/strict'
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { after, before, test } from 'node:test'

import { normalizeConfig } from '../src/config.js'
import { createEngine } from '../src/engine.js'
import { createGitSnapshot } from '../src/snapshot.js'
import { gitForTest, makeSession, scratch, TEST_ROOT } from './helpers.js'

/** @type {string} */
let binary
/** @type {Array<{ dir: string, cleanup: () => Promise<void> }>} */
const created = []

before(async () => {
  await mkdir(TEST_ROOT, { recursive: true })
  binary = await gitForTest()
})

after(async () => {
  for (const space of created) await space.cleanup()
})

/**
 * @param {string} name
 * @param {{ role: 'user'|'assistant', text: string }[]} turns
 * @param {{ keepTemps?: number }} [options]
 */
async function setup(name, turns, options = {}) {
  const space = await scratch(name)
  created.push(space)
  const workspace = join(space.dir, 'ws')
  await mkdir(workspace, { recursive: true })
  await writeFile(join(workspace, 'index.txt'), 'v1\n', 'utf8')

  const backend = createGitSnapshot({
    binary,
    gitDir: join(space.dir, 'meta', 'shadow.git'),
    workTree: workspace,
  })
  const config = normalizeConfig({
    preTurn: { keepTemps: options.keepTemps ?? 5, enabled: true },
  })
  const engine = createEngine({
    rootDir: join(space.dir, 'data'),
    sessionId: 'session-test',
    workspace,
    backend,
    config,
    now: () => 1_700_000_000_000,
  })
  return { space, workspace, backend, engine, config, session: makeSession(turns) }
}

/** Extend the fake session as a new turn would. */
function appendTurn(session, role, text) {
  const seq = session.events.length
  if (role === 'user') {
    session.events.push({
      seq,
      type: 'user/message',
      data: { role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } },
    })
  } else {
    session.events.push({
      seq,
      type: 'assistant/message',
      data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text }] } },
    })
  }
  session.seq = session.events.length
  session.surface = { nodes: session.events.map(event => event.seq) }
}

test('initialize writes a root node holding workspace and context', async () => {
  const { engine, workspace, session } = await setup('engine-init', [
    { role: 'user', text: 'hello' },
    { role: 'assistant', text: 'hi' },
  ])

  const result = await engine.initialize(session)
  assert.equal(result.created, true)
  assert.equal(result.node.trigger, 'init')
  assert.equal(result.node.parent_id, null)
  assert.equal(result.node.context_seq, 1)
  assert.match(result.node.fs_ref, /^[0-9a-f]{40}$/u)

  const document = await engine.document()
  assert.equal(document.workspace, workspace)
  assert.equal(document.head, result.node.node_id)
  assert.equal(Object.keys(document.nodes).length, 1)

  const snapshot = await engine.contextSnapshot(result.node.node_id)
  assert.deepEqual(snapshot.surfaceNodes, [0, 1])
  assert.equal(snapshot.events.length, 2)
})

test('initialize is idempotent', async () => {
  const { engine, session } = await setup('engine-idem', [{ role: 'user', text: 'x' }])
  const first = await engine.initialize(session)
  const second = await engine.initialize(session)
  assert.equal(second.created, false)
  assert.equal(second.node.node_id, first.node.node_id)
  assert.equal(Object.keys((await engine.document()).nodes).length, 1)
})

test('save skips an unchanged workspace and context', async () => {
  const { engine, session } = await setup('engine-dirty', [{ role: 'user', text: 'x' }])
  await engine.initialize(session)

  const unchanged = await engine.save(session)
  assert.equal(unchanged.created, false)
  assert.equal(unchanged.reason, 'unchanged')
  assert.equal(Object.keys((await engine.document()).nodes).length, 1)
})

test('save detects a filesystem change, a context change, or both', async () => {
  const { engine, session, workspace } = await setup('engine-both', [{ role: 'user', text: 'x' }])
  await engine.initialize(session)

  await writeFile(join(workspace, 'index.txt'), 'v2\n', 'utf8')
  const fsOnly = await engine.save(session)
  assert.equal(fsOnly.created, true)
  assert.deepEqual([fsOnly.fsChanged, fsOnly.contextChanged], [true, false])

  appendTurn(session, 'assistant', 'reply')
  const contextOnly = await engine.save(session)
  assert.equal(contextOnly.created, true)
  assert.deepEqual([contextOnly.fsChanged, contextOnly.contextChanged], [false, true])

  const nothing = await engine.save(session)
  assert.equal(nothing.created, false)
})

test('auto backup fires only when work is unsaved', async () => {
  const { engine, session, workspace } = await setup('engine-autobackup', [{ role: 'user', text: 'x' }])
  await engine.initialize(session)

  assert.equal(await engine.autoBackup(session), null, 'clean tree needs no protection')

  await writeFile(join(workspace, 'index.txt'), 'v2\n', 'utf8')
  const backup = await engine.autoBackup(session)
  assert.equal(backup.trigger, 'auto_backup')
  assert.equal(backup.parent_id, (await engine.document()).nodes[backup.node_id].parent_id)

  assert.equal(await engine.autoBackup(session), null, 'a second backup would be an empty node')
})

test('restoring the workspace moves HEAD and reproduces the files', async () => {
  const { engine, session, workspace } = await setup('engine-restore', [{ role: 'user', text: 'x' }])
  const root = await engine.initialize(session)

  await writeFile(join(workspace, 'index.txt'), 'v2\n', 'utf8')
  await writeFile(join(workspace, 'new.txt'), 'scratch\n', 'utf8')
  await engine.save(session, { label: 'v2' })

  await engine.restoreWorkspace(root.node.node_id)

  assert.equal(await readFile(join(workspace, 'index.txt'), 'utf8'), 'v1\n')
  await assert.rejects(stat(join(workspace, 'new.txt')), /ENOENT/u)
  assert.equal((await engine.document()).head, root.node.node_id)
})

test('work after a rollback branches instead of overwriting', async () => {
  const { engine, session, workspace } = await setup('engine-branch', [{ role: 'user', text: 'x' }])
  const root = await engine.initialize(session)

  await writeFile(join(workspace, 'index.txt'), 'A\n', 'utf8')
  const a = await engine.save(session, { label: 'A' })
  await writeFile(join(workspace, 'index.txt'), 'B\n', 'utf8')
  const b = await engine.save(session, { label: 'B' })

  // Roll back to the root and continue: the old branch must survive.
  await engine.restoreWorkspace(root.node.node_id)
  await writeFile(join(workspace, 'index.txt'), 'C\n', 'utf8')
  const c = await engine.save(session, { label: 'C' })

  assert.equal(c.node.parent_id, root.node.node_id)
  const document = await engine.document()
  assert.equal(document.nodes[b.node.node_id].label, 'B', 'the abandoned branch is still there')
  assert.equal(document.nodes[a.node.node_id].label, 'A')
  assert.notEqual(c.node.node_id, b.node.node_id)
})

test('temp retention keeps the window and reclaims storage', async () => {
  const { engine, session, workspace } = await setup('engine-temps', [{ role: 'user', text: 'x' }], {
    keepTemps: 2,
  })
  await engine.initialize(session)

  const tempIds = []
  for (let index = 0; index < 5; index += 1) {
    await writeFile(join(workspace, 'index.txt'), `v${index + 2}\n`, 'utf8')
    const saved = await engine.save(session, { trigger: 'pre_turn_temp', force: true })
    tempIds.push(saved.node.node_id)
  }

  const document = await engine.document()
  assert.equal(document.temps.length, 2, 'only the window survives')
  assert.deepEqual(document.temps, tempIds.slice(-2))
  for (const dropped of tempIds.slice(0, -2)) {
    assert.equal(document.nodes[dropped], undefined)
  }
  // Temps are siblings under the last permanent node, not chained.
  const parents = new Set(document.temps.map(id => document.nodes[id].parent_id))
  assert.equal(parents.size, 1)
  assert.notEqual([...parents][0], tempIds.at(-2), 'a temp must not parent another temp')

  await engine.pruneTemps()
  const remainingRefs = await engine.collectGarbage()
  assert.deepEqual(remainingRefs.contexts >= 0, true)
  const contextFiles = await readdir(engine.paths.contextsDir)
  const referenced = new Set(Object.values(document.nodes).map(node => node.context_ref))
  for (const file of contextFiles) {
    assert.equal(referenced.has(file.replace(/\.json$/u, '')), true, `${file} is still referenced`)
  }
})

test('planRestore refuses hard when the target left the current surface', async () => {
  const { engine, session, workspace } = await setup('engine-plan', [{ role: 'user', text: 'x' }])
  const root = await engine.initialize(session)

  // Give the next node a context boundary of its own (seq 1).
  appendTurn(session, 'assistant', 'reply')
  await writeFile(join(workspace, 'index.txt'), 'A\n', 'utf8')
  const a = await engine.save(session)

  // Linear: both boundaries are still on the surface.
  const linear = await engine.planRestore(root.node.node_id, session.surface.nodes)
  assert.notEqual(linear.availability.hard, false)
  const linearA = await engine.planRestore(a.node.node_id, session.surface.nodes)
  assert.notEqual(linearA.availability.hard, false)

  // Simulate an earlier rollback: seq 1 is no longer a surface node.
  const shadowedSurface = [0, 4]
  const crossBranch = await engine.planRestore(a.node.node_id, shadowedSurface)
  assert.equal(crossBranch.availability.hard, false)
  assert.deepEqual(crossBranch.availability.fs_only, { available: true })
})

test('context snapshots are content addressed and shared', async () => {
  const { engine, session } = await setup('engine-refs', [{ role: 'user', text: 'x' }])
  const root = await engine.initialize(session)
  const again = await engine.save(session, { force: true })
  // Same conversation, same files: the context ref is identical.
  assert.equal(again.node.context_ref, root.node.context_ref)
  const files = (await readdir(engine.paths.contextsDir)).filter(name => name.endsWith('.json'))
  assert.equal(files.length, 1)
})
