/**
 * The synchronization baseline.
 *
 * Regression: visiting two branches alternately used to mint an `auto_backup`
 * on every jump, because a restore advances the append-only log (our own
 * `surfaceOp`) while the target node records the *older* `context_seq`.
 */

import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { after, before, test } from 'node:test'

import { normalizeConfig } from '../src/config.js'
import { createEngine } from '../src/engine.js'
import { createGitSnapshot } from '../src/snapshot.js'
import { gitForTest, makeSession, scratch, TEST_ROOT } from './helpers.js'

let binary
const spaces = []

before(async () => {
  await mkdir(TEST_ROOT, { recursive: true })
  binary = await gitForTest()
})

after(async () => {
  for (const space of spaces) await space.cleanup()
})

async function setup(name) {
  const space = await scratch(name)
  spaces.push(space)
  const workspace = join(space.dir, 'ws')
  await mkdir(workspace, { recursive: true })
  await writeFile(join(workspace, 'index.txt'), 'root\n', 'utf8')

  const backend = createGitSnapshot({
    binary,
    gitDir: join(space.dir, 'meta', 'shadow.git'),
    workTree: workspace,
  })
  const engine = createEngine({
    rootDir: join(space.dir, 'data'),
    sessionId: 'baseline-session',
    workspace,
    backend,
    config: normalizeConfig({}),
    now: () => 1_700_000_100_000,
  })
  return { engine, workspace, session: makeSession([{ role: 'user', text: 'go' }]) }
}

/** Extend the fake conversation as a real turn would. */
function advance(session, text = 'reply') {
  const seq = session.events.length
  session.events.push({
    seq,
    type: 'assistant/message',
    data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text }] } },
  })
  session.seq = session.events.length
  session.surface = { nodes: session.events.map(event => event.seq) }
  return session
}

test('a capture pins the baseline to the node it just wrote', async () => {
  const { engine, session } = await setup('baseline-capture')
  const root = await engine.initialize(session)
  const document = await engine.document()
  assert.deepEqual(document.sync?.context_seq, root.node.context_seq)
  assert.equal(document.sync?.tree_hash, root.node.tree_hash)
})

test('alternating branch visits mint no extra auto backups', async () => {
  const { engine, session, workspace } = await setup('baseline-visits')
  const root = await engine.initialize(session)

  await writeFile(join(workspace, 'index.txt'), 'A\n', 'utf8')
  const a = await engine.save(session, { label: 'A' })
  await engine.restoreWorkspace(root.node.node_id)
  await engine.syncBaseline(session)

  advance(session, 'branch B work')
  await writeFile(join(workspace, 'index.txt'), 'B\n', 'utf8')
  const b = await engine.save(session, { label: 'B' })

  // Land on A with the same sequence the real restore performs.
  await engine.restoreWorkspace(a.node.node_id)
  await engine.syncBaseline(session)
  const count = Object.keys((await engine.document()).nodes).length

  for (let round = 0; round < 4; round += 1) {
    assert.equal(await engine.autoBackup(session), null, 'leaving A must not look dirty')
    await engine.restoreWorkspace(b.node.node_id)
    await engine.syncBaseline(session)
    assert.equal(await engine.autoBackup(session), null, 'leaving B must not look dirty')
    await engine.restoreWorkspace(a.node.node_id)
    await engine.syncBaseline(session)
  }

  assert.equal(Object.keys((await engine.document()).nodes).length, count, 'no node was added by visiting')
})

test('without a baseline re-pin the tree does look dirty (why the pin exists)', async () => {
  const { engine, session, workspace } = await setup('baseline-why')
  await engine.initialize(session)

  await writeFile(join(workspace, 'index.txt'), 'A\n', 'utf8')
  const a = await engine.save(session, { label: 'A' })

  // The conversation moves on, then the user jumps back to A but the caller
  // forgets to re-pin the baseline — the stale context seq makes it look dirty.
  advance(session, 'more talk')
  await engine.restoreWorkspace(a.node.node_id)
  const backup = await engine.autoBackup(session)
  assert.notEqual(backup, null)
  assert.equal(backup.trigger, 'auto_backup')
})

test('a pure visit is "unchanged" for a manual save too', async () => {
  const { engine, session, workspace } = await setup('baseline-save')
  const root = await engine.initialize(session)
  await writeFile(join(workspace, 'index.txt'), 'A\n', 'utf8')
  const a = await engine.save(session, { label: 'A' })

  await engine.restoreWorkspace(a.node.node_id)
  await engine.syncBaseline(session)
  assert.equal((await engine.save(session)).created, false)

  await engine.restoreWorkspace(root.node.node_id)
  await engine.syncBaseline(session)
  assert.equal((await engine.save(session)).created, false)
})

test('syncBaseline keeps the filesystem hash when only the context advanced', async () => {
  const { engine, session, workspace } = await setup('baseline-partial')
  await engine.initialize(session)
  await writeFile(join(workspace, 'index.txt'), 'A\n', 'utf8')
  await engine.save(session, { label: 'A' })

  advance(session, 'a reply that moves context_seq')
  const before = await engine.document()
  const synced = await engine.syncBaseline(session)

  assert.equal(synced.tree_hash, before.sync.tree_hash)
  assert.notEqual(synced.context_seq, before.sync.context_seq)
  assert.equal(await engine.autoBackup(session), null)
})
