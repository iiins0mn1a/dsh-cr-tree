/**
 * Graph layout: the edges the canvas draws.
 *
 * The layout runs on the Host and is carried in the state payload, so these
 * tests cover exactly what the browser receives.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { GHOST_ID, layoutGraph } from '../src/graph.js'

/** @param {string} id @param {string | null} parent @param {object} [extra] */
function node(id, parent, extra = {}) {
  return {
    node_id: id,
    parent_id: parent,
    timestamp: extra.timestamp ?? 1,
    trigger: 'manual',
    temp: false,
    ...extra,
  }
}

test('a linear chain gets one edge per parent and increasing depth', () => {
  const graph = layoutGraph([
    node('init', null, { timestamp: 1 }),
    node('a', 'init', { timestamp: 2 }),
    node('b', 'a', { timestamp: 3 }),
  ])
  assert.deepEqual(graph.edges.map(edge => `${edge.from}>${edge.to}`), ['init>a', 'a>b'])
  const depths = new Map(graph.boxes.map(box => [box.node_id, box.depth]))
  assert.equal(depths.get('init'), 0)
  assert.equal(depths.get('a'), 1)
  assert.equal(depths.get('b'), 2)
})

test('a fork draws two edges from the shared parent', () => {
  const graph = layoutGraph([
    node('init', null, { timestamp: 1 }),
    node('auto', 'init', { timestamp: 2 }),
    node('checkpoint', 'init', { timestamp: 3 }),
  ])
  const fromInit = graph.edges.filter(edge => edge.from === 'init').map(edge => edge.to).sort()
  assert.deepEqual(fromInit, ['auto', 'checkpoint'])
  // The two children sit at the same depth, on different rows.
  const [auto, checkpoint] = ['auto', 'checkpoint'].map(id => graph.boxes.find(box => box.node_id === id))
  assert.equal(auto.depth, 1)
  assert.notEqual(auto.y, checkpoint.y)
})

test('temp nodes are hidden but their children keep the lineage', () => {
  const graph = layoutGraph([
    node('init', null, { timestamp: 1 }),
    node('t1', 'init', { timestamp: 2, temp: true }),
    node('after', 't1', { timestamp: 3 }),
  ])
  assert.equal(graph.boxes.some(box => box.node_id === 't1'), false, 'temps are not drawn')
  assert.deepEqual(graph.edges.map(edge => `${edge.from}>${edge.to}`), ['init>after'])
  assert.equal(graph.boxes.find(box => box.node_id === 'after').depth, 1)
})

test('an orphaned formal node is re-attached to its nearest visible ancestor', () => {
  // Dirty legacy data: the parent chain is entirely temps.
  const graph = layoutGraph([
    node('init', null, { timestamp: 1 }),
    node('t1', 'init', { timestamp: 2, temp: true }),
    node('t2', 't1', { timestamp: 3, temp: true }),
    node('formal', 't2', { timestamp: 4 }),
  ])
  assert.deepEqual(graph.edges.map(edge => `${edge.from}>${edge.to}`), ['init>formal'])
})

test('a node whose parent is missing becomes a root rather than throwing', () => {
  const graph = layoutGraph([
    node('init', null, { timestamp: 1 }),
    node('lost', 'ghost', { timestamp: 2 }),
  ])
  assert.equal(graph.boxes.length, 2)
  assert.equal(graph.edges.length, 0)
})

test('edge paths are cubic curves between capsule edges', () => {
  const graph = layoutGraph([
    node('init', null, { timestamp: 1 }),
    node('a', 'init', { timestamp: 2 }),
  ])
  const [edge] = graph.edges
  assert.match(edge.path, /^M [\d.]+ [\d.]+ C /u)
  const parent = graph.boxes.find(box => box.node_id === 'init')
  assert.equal(edge.path.startsWith(`M ${parent.cx} ${parent.cy}`), true)
})

test('an empty forest still reports usable geometry', () => {
  const graph = layoutGraph([])
  assert.deepEqual(graph.boxes, [])
  assert.deepEqual(graph.edges, [])
  assert.equal(graph.width >= 240, true)
  assert.equal(graph.height >= 120, true)
})

test('the layout is stable: reordering input does not move boxes', () => {
  const nodes = [
    node('init', null, { timestamp: 1 }),
    node('a', 'init', { timestamp: 2 }),
    node('b', 'init', { timestamp: 3 }),
  ]
  const forward = layoutGraph(nodes)
  const reversed = layoutGraph([...nodes].reverse())
  assert.deepEqual(
    forward.boxes.map(box => [box.node_id, box.x, box.y]),
    reversed.boxes.map(box => [box.node_id, box.x, box.y]),
  )
})

test('the key-nodes filter hides auto and timer nodes but keeps the anchors', () => {
  const nodes = [
    node('init', null, { timestamp: 1, trigger: 'init' }),
    node('auto', 'init', { timestamp: 2, trigger: 'auto_backup' }),
    node('timer', 'init', { timestamp: 3, trigger: 'timer' }),
    node('manual', 'init', { timestamp: 4, trigger: 'manual' }),
    node('starred-auto', 'manual', { timestamp: 5, trigger: 'auto_backup', starred: true }),
    node('head-auto', 'manual', { timestamp: 6, trigger: 'auto_backup' }),
  ]
  const graph = layoutGraph(nodes, {
    keep: entry => entry.starred === true
      || entry.node_id === 'head-auto'
      || entry.trigger === 'init'
      || entry.trigger === 'manual',
  })
  const ids = graph.boxes.map(box => box.node_id).sort()
  assert.deepEqual(ids, ['head-auto', 'init', 'manual', 'starred-auto'])
})

test('edges that span a hidden node are marked and re-attached upward', () => {
  const nodes = [
    node('init', null, { timestamp: 1, trigger: 'init' }),
    node('auto', 'init', { timestamp: 2, trigger: 'auto_backup' }),
    node('after', 'auto', { timestamp: 3, trigger: 'manual' }),
  ]
  const filtered = layoutGraph(nodes, {
    keep: entry => entry.trigger === 'init' || entry.trigger === 'manual',
  })
  assert.deepEqual(filtered.edges.map(edge => `${edge.from}>${edge.to}`), ['init>after'])
  assert.equal(filtered.edges[0].spansHidden, true, 'the canvas draws this one dashed')

  const full = layoutGraph(nodes)
  assert.equal(full.edges.find(edge => edge.to === 'after').spansHidden, false)
})

test('filtering never disconnects a node whose whole ancestry is hidden', () => {
  const nodes = [
    node('init', null, { timestamp: 1, trigger: 'init' }),
    node('auto1', 'init', { timestamp: 2, trigger: 'auto_backup' }),
    node('auto2', 'auto1', { timestamp: 3, trigger: 'timer' }),
    node('manual', 'auto2', { timestamp: 4, trigger: 'manual' }),
  ]
  const filtered = layoutGraph(nodes, {
    keep: entry => entry.trigger === 'init' || entry.trigger === 'manual',
  })
  assert.deepEqual(filtered.edges.map(edge => `${edge.from}>${edge.to}`), ['init>manual'])
  assert.equal(filtered.boxes.length, 2)
})

/** Two capsule rectangles overlap when both axes intersect. */
function overlaps(left, right, width, height) {
  return left.x < right.x + width
    && right.x < left.x + width
    && left.y < right.y + height
    && right.y < left.y + height
}

function assertNoOverlap(graph) {
  for (let i = 0; i < graph.boxes.length; i += 1) {
    for (let j = i + 1; j < graph.boxes.length; j += 1) {
      assert.equal(
        overlaps(graph.boxes[i], graph.boxes[j], graph.nodeWidth, graph.nodeHeight),
        false,
        `${graph.boxes[i].node_id} overlaps ${graph.boxes[j].node_id}`,
      )
    }
  }
}

test('the unsaved ghost is laid out beside one existing child, not on top of it', () => {
  const nodes = [
    node('init', null, { timestamp: 1, trigger: 'init' }),
    node('after', 'init', { timestamp: 2 }),
  ]
  const graph = layoutGraph(nodes, { ghost: { parentId: 'init' } })

  assert.equal(graph.ghostId, GHOST_ID)
  assert.equal(graph.boxes.length, 3)
  assertNoOverlap(graph)

  const ghost = graph.boxes.find(box => box.node_id === GHOST_ID)
  const child = graph.boxes.find(box => box.node_id === 'after')
  assert.equal(ghost.depth, child.depth, 'the ghost is a sibling of the real child')
  assert.notEqual(ghost.y, child.y)
  assert.deepEqual(graph.edges.filter(edge => edge.to === GHOST_ID).map(edge => edge.from), ['init'])
  assert.equal(graph.edges.find(edge => edge.to === GHOST_ID).ghost, true)
})

test('the unsaved ghost sits below two existing children without covering either', () => {
  const nodes = [
    node('init', null, { timestamp: 1, trigger: 'init' }),
    node('left', 'init', { timestamp: 2 }),
    node('right', 'init', { timestamp: 3 }),
  ]
  const graph = layoutGraph(nodes, { ghost: { parentId: 'init' } })

  assert.equal(graph.boxes.length, 4)
  assertNoOverlap(graph)

  const ghost = graph.boxes.find(box => box.node_id === GHOST_ID)
  const siblings = graph.boxes.filter(box => box.node_id !== 'init' && box.node_id !== GHOST_ID)
  assert.equal(ghost.depth, 1)
  for (const sibling of siblings) assert.notEqual(ghost.y, sibling.y)
  assert.equal(ghost.y > Math.max(...siblings.map(box => box.y)), true, 'it is the last child')
})

test('the ghost participates in the fit bounds', () => {
  const nodes = [
    node('init', null, { timestamp: 1, trigger: 'init' }),
    node('after', 'init', { timestamp: 2 }),
  ]
  const plain = layoutGraph(nodes)
  const withGhost = layoutGraph(nodes, { ghost: { parentId: 'init' } })

  const ghost = withGhost.boxes.find(box => box.node_id === GHOST_ID)
  assert.equal(ghost.x + withGhost.nodeWidth <= withGhost.width, true, 'inside the width bound')
  assert.equal(ghost.y + withGhost.nodeHeight <= withGhost.height, true, 'inside the height bound')
  assert.equal(withGhost.height > plain.height, true, 'the extra row grows the canvas')
})

test('no ghost id is reported when the option is absent or null', () => {
  const nodes = [node('init', null, { timestamp: 1, trigger: 'init' })]
  assert.equal(layoutGraph(nodes).ghostId, null)
  assert.equal(layoutGraph(nodes, { ghost: null }).ghostId, null)
  assert.equal(layoutGraph(nodes).boxes.length, 1)
})
