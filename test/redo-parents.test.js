/**
 * `init -> pre_turn_temp -> redo (auto backup) -> manual save`
 *
 * Regression: the pre-turn snapshot used to become HEAD, so the redo restore and
 * the following manual checkpoint both hung under the hidden temp node and the
 * graph rendered three disconnected roots.
 */

import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { after, before, test } from 'node:test'

import { normalizeConfig } from '../src/config.js'
import { createEngine } from '../src/engine.js'
import { layoutGraph } from '../src/graph.js'
import { createGitSnapshot } from '../src/snapshot.js'
import { permanentAncestorId } from '../src/tree.js'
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

  const engine = createEngine({
    rootDir: join(space.dir, 'data'),
    sessionId: 'redo-session',
    workspace,
    backend: createGitSnapshot({
      binary,
      gitDir: join(space.dir, 'meta', 'shadow.git'),
      workTree: workspace,
    }),
    config: normalizeConfig({}),
    now: () => 1_700_000_200_000,
  })
  return { engine, workspace, session: makeSession([{ role: 'user', text: 'go' }]) }
}

/** A turn appends an assistant reply; the surface grows with it. */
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

/** Mirror of the Host's state projection, for the graph assertions. */
function graphOf(tree) {
  return layoutGraph(Object.values(tree.nodes).map(node => ({
    node_id: node.node_id,
    parent_id: node.parent_id,
    timestamp: node.timestamp,
    temp: node.trigger === 'pre_turn_temp' && node.pinned !== true,
  })))
}

test('a pre-turn temp never becomes HEAD', async () => {
  const { engine, session } = await setup('redo-head')
  const init = await engine.initialize(session)
  await engine.save(session, { trigger: 'pre_turn_temp', force: true })
  const tree = await engine.document()
  assert.equal(tree.head, init.node.node_id, 'HEAD stays on the branch')
  assert.equal(tree.temps.length, 1)
  assert.equal(tree.nodes[tree.temps[0]].parent_id, init.node.node_id)
})

test('redo restore returns HEAD to the branch, not to the temp', async () => {
  const { engine, session, workspace } = await setup('redo-ancestor')
  const init = await engine.initialize(session)

  const temp = (await engine.save(session, { trigger: 'pre_turn_temp', force: true })).node
  // The turn then runs and changes the workspace and the conversation.
  await writeFile(join(workspace, 'index.txt'), 'during the turn\n', 'utf8')
  turnReplied(session)

  const tree = await engine.document()
  const branchId = permanentAncestorId(tree, temp.node_id)
  assert.equal(branchId, init.node.node_id)

  await engine.restoreWorkspace(temp.node_id, { headId: branchId })
  await engine.syncBaseline(session, { treeHash: temp.tree_hash })
  assert.equal((await engine.document()).head, init.node.node_id)
  assert.equal(await engine.autoBackup(session), null, 'the redo baseline is clean')
})

test('the whole sequence keeps both formal nodes on the init branch', async () => {
  const { engine, session, workspace } = await setup('redo-sequence')
  const init = await engine.initialize(session)

  // 1. a turn starts: the pre-turn snapshot is recorded, HEAD does not move
  const temp = (await engine.save(session, { trigger: 'pre_turn_temp', force: true })).node
  assert.equal((await engine.document()).head, init.node.node_id)

  // 2. the turn changes things
  await writeFile(join(workspace, 'index.txt'), 'attempt one\n', 'utf8')
  turnReplied(session)

  // 3. redo: protect the abandoned attempt, then return to the temp's branch
  const backup = await engine.autoBackup(session)
  assert.notEqual(backup, null)
  assert.equal(backup.parent_id, init.node.node_id)
  assert.equal(backup.trigger, 'auto_backup')

  const treeBeforeRestore = await engine.document()
  const branchId = permanentAncestorId(treeBeforeRestore, temp.node_id)
  await engine.restoreWorkspace(temp.node_id, { headId: branchId })
  await engine.syncBaseline(session, { treeHash: temp.tree_hash })

  // 4. the re-run turn advances the conversation again, then the user saves
  turnReplied(session, 'second attempt')
  const manual = await engine.save(session, { label: 'checkpoint' })
  assert.equal(manual.created, true)
  assert.equal(manual.node.parent_id, init.node.node_id, 'the checkpoint joins the init branch')

  // 5. the graph draws both as children of init
  const tree = await engine.document()
  const graph = graphOf(tree)
  assert.equal(graph.boxes.some(box => box.node_id === temp.node_id), false, 'the temp is hidden')
  const edges = graph.edges.map(edge => `${edge.from}>${edge.to}`)
  const initId = init.node.node_id
  assert.equal(edges.includes(`${initId}>${backup.node_id}`), true, 'auto backup links to init')
  assert.equal(edges.includes(`${initId}>${manual.node.node_id}`), true, 'checkpoint links to init')
  assert.equal(edges.includes(`${initId}>${temp.node_id}`), false, 'the hidden temp gets no edge')
  assert.equal(graph.boxes.filter(box => box.depth === 0).length, 1, 'exactly one root')

  // Both formal nodes are siblings at depth 1, drawn on separate rows.
  const backupBox = graph.boxes.find(box => box.node_id === backup.node_id)
  const manualBox = graph.boxes.find(box => box.node_id === manual.node.node_id)
  assert.equal(backupBox.depth, 1)
  assert.equal(manualBox.depth, 1)
  assert.notEqual(backupBox.y, manualBox.y)
})

test('dirty legacy data that parented a checkpoint under a temp still draws an edge', async () => {
  const graph = layoutGraph([
    { node_id: 'init', parent_id: null, timestamp: 1, temp: false },
    { node_id: 't1', parent_id: 'init', timestamp: 2, temp: true },
    { node_id: 'legacy', parent_id: 't1', timestamp: 3, temp: false },
  ])
  assert.deepEqual(graph.edges.map(edge => `${edge.from}>${edge.to}`), ['init>legacy'])
  assert.equal(graph.boxes.filter(box => box.depth === 0).length, 1)
})

test('a legacy tree whose HEAD still points at a temp saves onto the branch', async () => {
  const { engine, session, workspace } = await setup('redo-legacy-head')
  const init = await engine.initialize(session)
  const temp = (await engine.save(session, { trigger: 'pre_turn_temp', force: true })).node

  // Reproduce the old corruption: HEAD parked on the temp node.
  const tree = await engine.document()
  tree.head = temp.node_id
  const { writeJsonAtomic } = await import('../src/dirs.js')
  await writeJsonAtomic(engine.paths.tree, tree)

  await writeFile(join(workspace, 'index.txt'), 'changed\n', 'utf8')
  turnReplied(session)
  const saved = await engine.save(session, { label: 'after legacy head' })

  assert.equal(saved.created, true)
  assert.equal(saved.node.parent_id, init.node.node_id, 'the checkpoint heals onto the visible branch')
  const graph = graphOf(await engine.document())
  assert.equal(graph.edges.some(edge => edge.from === init.node.node_id && edge.to === saved.node.node_id), true)
})
