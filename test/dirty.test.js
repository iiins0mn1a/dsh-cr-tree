/**
 * The unsaved-state signal and the automatic label it feeds.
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
  await mkdir(join(workspace, 'src'), { recursive: true })
  await writeFile(join(workspace, 'src', 'tree.js'), 'export const tree = 1\n', 'utf8')

  const engine = createEngine({
    rootDir: join(space.dir, 'data'),
    sessionId: 'dirty-session',
    workspace,
    backend: createGitSnapshot({
      binary,
      gitDir: join(space.dir, 'meta', 'shadow.git'),
      workTree: workspace,
    }),
    config: normalizeConfig({}),
    now: () => 1_700_000_500_000,
  })
  return { engine, workspace, session: makeSession([{ role: 'user', text: 'go' }]) }
}

/** Advance the fake conversation, which moves `context_seq`. */
function turnReplied(session, text = 'done') {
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

test('a freshly initialized tree is clean', async () => {
  const { engine, session } = await setup('dirty-clean')
  await engine.initialize(session)
  assert.deepEqual(await engine.dirty(session), {
    isDirty: false,
    fsDirty: false,
    contextDirty: false,
    changedFilesCount: 0,
  })
})

test('an edited file marks the tree dirty and counts the files', async () => {
  const { engine, session, workspace } = await setup('dirty-files')
  await engine.initialize(session)

  await writeFile(join(workspace, 'src', 'tree.js'), 'export const tree = 2\n', 'utf8')
  await writeFile(join(workspace, 'src', 'engine.js'), 'export const engine = 1\n', 'utf8')

  const dirty = await engine.dirty(session)
  assert.equal(dirty.isDirty, true)
  assert.equal(dirty.fsDirty, true)
  assert.equal(dirty.contextDirty, false)
  assert.equal(dirty.changedFilesCount, 2)
})

test('a new turn with unchanged files is still dirty on the context side', async () => {
  const { engine, session } = await setup('dirty-context')
  await engine.initialize(session)
  turnReplied(session, 'a reply')

  const dirty = await engine.dirty(session)
  assert.equal(dirty.isDirty, true)
  assert.equal(dirty.fsDirty, false)
  assert.equal(dirty.contextDirty, true)
  assert.equal(dirty.changedFilesCount, 0)
})

test('saving clears the dirty state', async () => {
  const { engine, session, workspace } = await setup('dirty-cleared')
  await engine.initialize(session)
  await writeFile(join(workspace, 'src', 'tree.js'), 'export const tree = 3\n', 'utf8')
  turnReplied(session)

  assert.equal((await engine.dirty(session)).isDirty, true)
  await engine.save(session, {})
  assert.equal((await engine.dirty(session)).isDirty, false)
})

test('a restoration re-pins the baseline so a visit is not dirty', async () => {
  const { engine, session, workspace } = await setup('dirty-after-restore')
  const root = await engine.initialize(session)
  await writeFile(join(workspace, 'src', 'tree.js'), 'export const tree = 4\n', 'utf8')
  await engine.save(session, { label: 'A' })

  await engine.restoreWorkspace(root.node.node_id)
  await engine.syncBaseline(session)
  assert.equal((await engine.dirty(session)).isDirty, false)
})

test('an unnamed checkpoint is labelled from the files it changed', async () => {
  const { engine, session, workspace } = await setup('dirty-label')
  await engine.initialize(session)

  await writeFile(join(workspace, 'src', 'tree.js'), 'export const tree = 5\n', 'utf8')
  await writeFile(join(workspace, 'src', 'graph.js'), 'export const graph = 1\n', 'utf8')
  const saved = await engine.save(session, {})

  assert.match(saved.node.label, /(graph|tree)\.js/u)
  assert.match(saved.node.label, /2 文件/u)
  assert.notEqual(saved.node.label, 'checkpoint')
})

test('an explicit label is never overridden', async () => {
  const { engine, session, workspace } = await setup('dirty-explicit')
  await engine.initialize(session)
  await writeFile(join(workspace, 'src', 'tree.js'), 'export const tree = 6\n', 'utf8')
  const saved = await engine.save(session, { label: '我的备注' })
  assert.equal(saved.node.label, '我的备注')
})

test('an auto backup gets the protective prefix', async () => {
  const { engine, session, workspace } = await setup('dirty-auto')
  await engine.initialize(session)
  await writeFile(join(workspace, 'src', 'tree.js'), 'export const tree = 7\n', 'utf8')
  const backup = await engine.autoBackup(session)
  assert.match(backup.label, /^保护: /u)
  assert.match(backup.label, /tree\.js/u)})
