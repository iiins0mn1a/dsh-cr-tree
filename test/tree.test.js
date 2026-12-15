/**
 * Pure DAG operations. No git, no filesystem.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  addNode,
  ancestry,
  childrenOf,
  createTree,
  isAncestor,
  isLinearTarget,
  lowestCommonAncestor,
  newNodeId,
  permanentAncestorId,
  pinTemp,
  pruneTemps,
  referencedRefs,
  registerTemp,
  setHead,
} from '../src/tree.js'

/** @param {string} id @param {string | null} parent @param {object} [extra] */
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
    tree_hash: extra.tree_hash ?? `tree-${id}`,
    ...extra,
  }
}

function baseTree() {
  const tree = createTree({ sessionId: 's', workspace: '/ws', now: 1 })
  addNode(tree, node('root', null, { trigger: 'init', timestamp: 1 }))
  addNode(tree, node('a', 'root', { timestamp: 2 }))
  addNode(tree, node('b', 'a', { timestamp: 3 }))
  addNode(tree, node('c', 'a', { timestamp: 4 }))
  setHead(tree, 'b')
  return tree
}

test('a node cannot reference a missing parent', () => {
  const tree = createTree({ sessionId: 's', workspace: '/ws' })
  assert.throws(() => addNode(tree, node('x', 'ghost')), /parent ghost does not exist/u)
})

test('node ids are rejected when duplicated', () => {
  const tree = baseTree()
  assert.throws(() => addNode(tree, node('a', 'root')), /already exists/u)
})

test('ancestry walks root to node', () => {
  const tree = baseTree()
  assert.deepEqual(ancestry(tree, 'b').map(entry => entry.node_id), ['root', 'a', 'b'])
})

test('a sibling is not an ancestor', () => {
  const tree = baseTree()
  assert.equal(isAncestor(tree, 'c', 'b'), false)
  assert.equal(isAncestor(tree, 'a', 'b'), true)
})

test('linear target follows the current HEAD branch only', () => {
  const tree = baseTree()
  assert.equal(isLinearTarget(tree, 'b'), true)
  assert.equal(isLinearTarget(tree, 'c'), false)
  setHead(tree, 'c')
  assert.equal(isLinearTarget(tree, 'c'), true)
  assert.equal(isLinearTarget(tree, 'b'), false)
})

test('branching keeps both children of a shared parent', () => {
  const tree = baseTree()
  assert.deepEqual(childrenOf(tree, 'a').map(entry => entry.node_id), ['b', 'c'])
})

test('temps are siblings under the last permanent checkpoint', () => {
  const tree = baseTree()
  addNode(tree, node('t1', permanentAncestorId(tree, tree.head), { trigger: 'pre_turn_temp', timestamp: 5 }))
  setHead(tree, 't1')
  // The next temp must not chain under t1, or pruning could never drop t1.
  assert.equal(permanentAncestorId(tree, tree.head), 'b')
  addNode(tree, node('t2', permanentAncestorId(tree, tree.head), { trigger: 'pre_turn_temp', timestamp: 6 }))
  assert.equal(tree.nodes.t2.parent_id, 'b')
  assert.deepEqual(childrenOf(tree, 'b').map(entry => entry.node_id).sort(), ['t1', 't2'])
})

test('retention drops the oldest sibling temps', () => {
  const tree = baseTree()
  for (const id of ['t1', 't2', 't3']) {
    addNode(tree, node(id, 'b', { trigger: 'pre_turn_temp', timestamp: 10 }))
    setHead(tree, id)
    registerTemp(tree, id, 2)
  }
  assert.deepEqual(tree.temps, ['t2', 't3'])
  assert.equal(tree.nodes.t1, undefined)
})

test('a temp that owns a child is promoted instead of dropped', () => {
  const tree = baseTree()
  addNode(tree, node('t1', 'b', { trigger: 'pre_turn_temp', timestamp: 10 }))
  setHead(tree, 't1')
  addNode(tree, node('after', 't1', { trigger: 'manual', timestamp: 11 }))
  setHead(tree, 'after')
  tree.temps = ['t1']

  const dropped = pruneTemps(tree, 0)
  assert.deepEqual(dropped, [])
  assert.equal(tree.nodes.t1.pinned, true)
  assert.equal(tree.nodes.t1.trigger, 'pre_turn_temp')
})

test('the current HEAD temp is promoted rather than dropped', () => {
  const tree = baseTree()
  addNode(tree, node('t1', 'b', { trigger: 'pre_turn_temp', timestamp: 10 }))
  setHead(tree, 't1')
  tree.temps = ['t1']
  assert.deepEqual(pruneTemps(tree, 0), [])
  assert.equal(tree.nodes.t1.pinned, true)
})

test('pinning a temp turns it into a manual checkpoint', () => {
  const tree = baseTree()
  addNode(tree, node('t1', 'b', { trigger: 'pre_turn_temp', timestamp: 10 }))
  tree.temps = ['t1']
  pinTemp(tree, 't1', 'keep me')
  assert.equal(tree.nodes.t1.trigger, 'manual')
  assert.equal(tree.nodes.t1.pinned, true)
  assert.equal(tree.nodes.t1.label, 'keep me')
  assert.deepEqual(tree.temps, [])
})

test('referenced refs cover every surviving node', () => {
  const tree = baseTree()
  const refs = referencedRefs(tree)
  assert.deepEqual([...refs.fs].sort(), ['commit-a', 'commit-b', 'commit-c', 'commit-root'])
  assert.deepEqual([...refs.context].sort(), ['c_a', 'c_b', 'c_c', 'c_root'])
})

test('new node ids are unique inside one millisecond', () => {
  const ids = new Set()
  for (let index = 0; index < 500; index += 1) ids.add(newNodeId(1_700_000_000_000))
  assert.equal(ids.size, 500)
})

test('the LCA of two sibling branches is their fork point', () => {
  const tree = baseTree()
  assert.equal(lowestCommonAncestor(tree, 'b', 'c'), 'a')
})

test('the LCA of a node with itself is itself', () => {
  const tree = baseTree()
  assert.equal(lowestCommonAncestor(tree, 'b', 'b'), 'b')
})

test('the LCA with the root is the root, and an ancestor wins', () => {
  const tree = baseTree()
  assert.equal(lowestCommonAncestor(tree, 'b', 'root'), 'root')
  assert.equal(lowestCommonAncestor(tree, 'a', 'b'), 'a')
})

test('the LCA of an unknown node is null', () => {
  const tree = baseTree()
  assert.equal(lowestCommonAncestor(tree, 'b', 'ghost'), null)
})

test('the context jump anchor is the lowest common ancestor', () => {
  const tree = baseTree()
  tree.nodes.a.context_seq = 3
  tree.nodes.b.context_seq = 7
  tree.nodes.c.context_seq = 11
  const anchorId = lowestCommonAncestor(tree, 'c', 'b')
  assert.equal(anchorId, 'a')
  // The replacement for a jump C -> B therefore covers (3, tail].
  assert.equal(tree.nodes[anchorId].context_seq, 3)
})
