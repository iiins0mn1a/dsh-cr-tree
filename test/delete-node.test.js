/**
 * Single-node deletion: topology healing, HEAD fallback, root protection, and
 * reclamation of the refs and context files the node owned.
 */

import assert from 'node:assert/strict'
import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { after, before, test } from 'node:test'

import { normalizeConfig } from '../src/config.js'
import { createEngine } from '../src/engine.js'
import { createGitSnapshot } from '../src/snapshot.js'
import { addNode, createTree, getNode, removeNode, setHead } from '../src/tree.js'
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

function node(id, parent, extra = {}) {
  return {
    node_id: id,
    parent_id: parent,
    fs_ref: `commit-${id}`,
    context_ref: `c_${id}`,
    timestamp: extra.timestamp ?? 1,
    trigger: extra.trigger ?? 'manual',
    label: null,
    summary: null,
    context_seq: extra.context_seq ?? 0,
    tree_hash: `tree-${id}`,
    ...extra,
  }
}

test('deleting a middle node re-attaches its children to the grandparent', () => {
  const tree = createTree({ sessionId: 's', workspace: '/ws' })
  addNode(tree, node('root', null, { trigger: 'init' }))
  addNode(tree, node('a', 'root'))
  addNode(tree, node('b', 'a'))
  addNode(tree, node('c', 'a'))
  setHead(tree, 'b')

  const result = removeNode(tree, 'a')
  assert.deepEqual(result.reparented.sort(), ['b', 'c'])
  assert.equal(getNode(tree, 'b').parent_id, 'root')
  assert.equal(getNode(tree, 'c').parent_id, 'root')
  assert.equal(getNode(tree, 'a'), undefined)
  assert.equal(tree.head, 'b', 'HEAD survived because it did not point at the victim')
})

test('deleting HEAD steps the pointer back to its parent', () => {
  const tree = createTree({ sessionId: 's', workspace: '/ws' })
  addNode(tree, node('root', null, { trigger: 'init' }))
  addNode(tree, node('a', 'root'))
  addNode(tree, node('b', 'a'))
  setHead(tree, 'b')

  const result = removeNode(tree, 'b')
  assert.equal(tree.head, 'a')
  assert.equal(result.head, 'a')
})

test('a pre-turn temp parented under the victim is re-attached too', () => {
  const tree = createTree({ sessionId: 's', workspace: '/ws' })
  addNode(tree, node('root', null, { trigger: 'init' }))
  addNode(tree, node('a', 'root'))
  addNode(tree, node('t1', 'a', { trigger: 'pre_turn_temp', timestamp: 2 }))
  tree.temps = ['t1']
  setHead(tree, 'a')

  removeNode(tree, 'a')
  assert.equal(getNode(tree, 't1').parent_id, 'root', 'the temp joins the surviving branch')
  assert.deepEqual(tree.temps, ['t1'])
})

test('deleting a temp drops it from the retention list', () => {
  const tree = createTree({ sessionId: 's', workspace: '/ws' })
  addNode(tree, node('root', null, { trigger: 'init' }))
  addNode(tree, node('t1', 'root', { trigger: 'pre_turn_temp', timestamp: 2 }))
  tree.temps = ['t1']

  removeNode(tree, 't1')
  assert.deepEqual(tree.temps, [])
  assert.equal(getNode(tree, 't1'), undefined)
})

test('the root is protected', () => {
  const tree = createTree({ sessionId: 's', workspace: '/ws' })
  addNode(tree, node('root', null, { trigger: 'init' }))
  assert.throws(() => removeNode(tree, 'root'), error => error.code === 'CR_ROOT_PROTECTED')
})

test('an unknown node is refused', () => {
  const tree = createTree({ sessionId: 's', workspace: '/ws' })
  assert.throws(() => removeNode(tree, 'ghost'), error => error.code === 'CR_UNKNOWN_NODE')
})

async function setup(name) {
  const space = await scratch(name)
  spaces.push(space)
  const workspace = join(space.dir, 'ws')
  await mkdir(workspace, { recursive: true })
  await writeFile(join(workspace, 'index.txt'), 'root\n', 'utf8')

  const engine = createEngine({
    rootDir: join(space.dir, 'data'),
    sessionId: 'delete-session',
    workspace,
    backend: createGitSnapshot({
      binary,
      gitDir: join(space.dir, 'meta', 'shadow.git'),
      workTree: workspace,
    }),
    config: normalizeConfig({}),
    now: () => 1_700_000_300_000,
  })
  return { engine, workspace, session: makeSession([{ role: 'user', text: 'go' }]) }
}

test('the engine reclaims a deleted node\'s ref and context file', async () => {
  const { engine, session, workspace } = await setup('delete-gc')
  const root = await engine.initialize(session)
  await writeFile(join(workspace, 'index.txt'), 'A\n', 'utf8')
  const a = await engine.save(session, { label: 'A' })

  const refsBefore = await engine.status()
  assert.equal(refsBefore.nodes, 2)

  const result = await engine.deleteNode(a.node.node_id)
  assert.equal(result.reclaimed.refs, 1, 'the pinning ref was removed')
  assert.equal(result.reclaimed.contexts >= 0, true)

  const tree = await engine.document()
  assert.equal(tree.nodes[a.node.node_id], undefined)
  assert.equal(tree.head, root.node.node_id, 'HEAD fell back to the parent')

  const contextFiles = (await readdir(engine.paths.contextsDir)).filter(name => name.endsWith('.json'))
  const stillReferenced = new Set(Object.values(tree.nodes).map(entry => entry.context_ref))
  for (const file of contextFiles) {
    assert.equal(stillReferenced.has(file.replace(/\.json$/u, '')), true, `${file} is still referenced`)
  }
})

test('deletion never rewrites the workspace or the sync baseline', async () => {
  const { engine, session, workspace } = await setup('delete-safe')
  const root = await engine.initialize(session)
  await writeFile(join(workspace, 'index.txt'), 'A\n', 'utf8')
  const a = await engine.save(session, { label: 'A' })
  const before = await engine.document()
  const syncBefore = { ...before.sync }

  await engine.deleteNode(a.node.node_id)

  const after = await engine.document()
  assert.deepEqual(after.sync, syncBefore, 'the baseline is untouched')
  assert.equal(after.head, root.node.node_id)
  const { readFile } = await import('node:fs/promises')
  assert.equal(await readFile(join(workspace, 'index.txt'), 'utf8'), 'A\n', 'files were not restored by the delete')
})

test('deleting a node with children keeps the survivors connected', async () => {
  const { engine, session, workspace } = await setup('delete-middle')
  const root = await engine.initialize(session)
  await writeFile(join(workspace, 'index.txt'), 'A\n', 'utf8')
  const a = await engine.save(session, { label: 'A' })
  await writeFile(join(workspace, 'index.txt'), 'B\n', 'utf8')
  const b = await engine.save(session, { label: 'B' })

  const result = await engine.deleteNode(a.node.node_id)
  assert.deepEqual(result.reparented, [b.node.node_id])

  const tree = await engine.document()
  assert.equal(tree.nodes[b.node.node_id].parent_id, root.node.node_id)
  assert.equal(tree.head, b.node.node_id)
})
