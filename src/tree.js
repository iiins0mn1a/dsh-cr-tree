/**
 * The checkpoint tree document and its pure operations.
 *
 * Pure on purpose: every function takes and returns plain JSON, so the whole
 * DAG can be unit-tested without a DSH process, and `tree.json` on disk is a
 * document a user can read and diff.
 */

/** @typedef {import('./config.js').NodeTrigger} NodeTrigger */

let counter = 0

/**
 * Monotonic, sortable node id. Time prefix keeps `tree.json` readable in file
 * order; the suffix keeps ids unique inside one millisecond.
 * @param {number} [now]
 * @returns {string}
 */
export function newNodeId(now = Date.now()) {
  counter = (counter + 1) % 1296
  return `n_${now.toString(36).padStart(9, '0')}_${counter.toString(36).padStart(2, '0')}`
}

/**
 * @param {{ sessionId: string, workspace: string, now?: number }} options
 */
export function createTree({ sessionId, workspace, now = Date.now() }) {
  return {
    version: 1,
    session_id: sessionId,
    workspace,
    created_at: now,
    head: null,
    nodes: {},
    temps: [],
  }
}

/** @param {object} tree @param {string} id */
export function getNode(tree, id) {
  return Object.hasOwn(tree.nodes, id) ? tree.nodes[id] : undefined
}

/**
 * Validate and insert one node.
 * @param {object} tree
 * @param {object} node
 * @returns {object} the same tree, mutated
 */
export function addNode(tree, node) {
  if (node.node_id.length === 0) throw new Error('cr-tree: node_id is required')
  if (getNode(tree, node.node_id) !== undefined) {
    throw new Error(`cr-tree: node ${node.node_id} already exists`)
  }
  if (node.parent_id !== null && getNode(tree, node.parent_id) === undefined) {
    throw new Error(`cr-tree: parent ${node.parent_id} does not exist`)
  }
  tree.nodes[node.node_id] = node
  return tree
}

/**
 * Move HEAD. Kept separate from node creation because a restore moves HEAD
 * without creating anything.
 * @param {object} tree @param {string} id
 */
export function setHead(tree, id) {
  if (getNode(tree, id) === undefined) throw new Error(`cr-tree: cannot set HEAD to unknown node ${id}`)
  tree.head = id
  return tree
}

/** @param {object} tree @param {string} id @returns {object[]} */
export function childrenOf(tree, id) {
  return Object.values(tree.nodes)
    .filter(node => node.parent_id === id)
    .sort((a, b) => a.timestamp - b.timestamp)
}

/**
 * Root-to-node path.
 * @param {object} tree @param {string} id
 * @returns {object[]}
 */
export function ancestry(tree, id) {
  const path = []
  let cursor = id
  const seen = new Set()
  while (cursor !== null) {
    if (seen.has(cursor)) throw new Error(`cr-tree: cycle at ${cursor}`)
    seen.add(cursor)
    const node = getNode(tree, cursor)
    if (node === undefined) throw new Error(`cr-tree: unknown node ${cursor}`)
    path.unshift(node)
    cursor = node.parent_id
  }
  return path
}

/** @param {object} tree @param {string} ancestorId @param {string} id */
export function isAncestor(tree, ancestorId, id) {
  return ancestry(tree, id).some(node => node.node_id === ancestorId)
}

/**
 * Whether `hard` restore is a linear-ancestry operation for this target.
 * Cross-branch targets are still fine as files, but not as context.
 * @param {object} tree @param {string} id
 */
export function isLinearTarget(tree, id) {
  const node = getNode(tree, id)
  if (node === undefined) return false
  if (tree.head === null) return false
  return isAncestor(tree, id, tree.head)
}

/**
 * Lowest common ancestor of two nodes, by node id.
 *
 * the retention policy
 * replacement range is `(LCA, current tail]`, so the longest surviving prefix
 * stays intact and only the divergent suffix is replaced by the summary.
 *
 * @param {object} tree
 * @param {string} leftId
 * @param {string} rightId
 * @returns {string | null} the shared node id, or `null` when either is unknown
 */
export function lowestCommonAncestor(tree, leftId, rightId) {
  if (getNode(tree, leftId) === undefined || getNode(tree, rightId) === undefined) return null
  const left = new Map()
  for (const [index, node] of ancestry(tree, leftId).entries()) left.set(node.node_id, index)
  const rightPath = ancestry(tree, rightId)
  let best = null
  for (const node of rightPath) {
    if (left.has(node.node_id)) best = node.node_id
  }
  return best
}

/**
 * The nearest ancestor that is a permanent checkpoint.
 *
 * Pre-turn temp nodes hang off the last real checkpoint as siblings, not as a
 * chain under each other: a chain would give the oldest temp a child, and
 * {@link pruneTemps} deliberately refuses to drop a node that still has one, so
 * nothing would ever be pruned.
 *
 * @param {object} tree
 * @param {string | null} id
 * @returns {string | null} the permanent ancestor, or `null` for an empty tree
 */
export function permanentAncestorId(tree, id) {
  let cursor = id
  while (cursor !== null) {
    const node = getNode(tree, cursor)
    if (node === undefined) return cursor
    if (node.trigger !== 'pre_turn_temp') return cursor
    cursor = node.parent_id
  }
  return null
}

/**
 * Push a temp node and return the ones that fell out of the retention window.
 *
 * A temp that already has children is promoted instead of dropped: a branch was
 * started from it, so deleting it would orphan that branch.
 *
 * @param {object} tree
 * @param {string} id
 * @param {number} keepTemps
 * @returns {string[]} ids of nodes that may now be garbage-collected
 */
export function registerTemp(tree, id, keepTemps) {
  const node = getNode(tree, id)
  if (node === undefined) throw new Error(`cr-tree: unknown temp node ${id}`)
  if (node.pinned !== true) {
    tree.temps = tree.temps.filter(existing => existing !== id)
    tree.temps.push(id)
  }
  return pruneTemps(tree, keepTemps)
}

/**
 * Drop unpinned temps beyond the retention window.
 * @param {object} tree
 * @param {number} keepTemps
 * @returns {string[]} removed node ids
 */
export function pruneTemps(tree, keepTemps) {
  const keep = Math.max(0, Math.trunc(keepTemps))
  const removed = []
  while (tree.temps.length > keep) {
    const candidate = tree.temps[0]
    const node = getNode(tree, candidate)
    if (node === undefined) {
      tree.temps.shift()
      continue
    }
    if (childrenOf(tree, candidate).length > 0 || tree.head === candidate) {
      // Still reachable: promote rather than lose a branch or the current HEAD.
      node.pinned = true
      tree.temps.shift()
      continue
    }
    tree.temps.shift()
    delete tree.nodes[candidate]
    removed.push(candidate)
  }
  return removed
}

/**
 * Upgrade a temp node to a permanent checkpoint.
 * @param {object} tree @param {string} id @param {string | null} label
 */
export function pinTemp(tree, id, label = null) {
  const node = getNode(tree, id)
  if (node === undefined) throw new Error(`cr-tree: unknown node ${id}`)
  node.pinned = true
  node.trigger = 'manual'
  if (label !== null) node.label = label
  tree.temps = tree.temps.filter(existing => existing !== id)
  return tree
}

/**
 * The state the tree was last synchronized with, as `(tree hash, context seq)`.
 *
 * This is deliberately **not** `HEAD`'s recorded pair. A restore moves the
 * conversation forward in the append-only log — our own `surfaceOp` replacement
 * and `agent.inject()` both advance `context_seq` — so comparing against the old
 * node would report "dirty" forever and mint an `auto_backup` on every visit.
 * The baseline is re-pinned after each restore instead.
 *
 * @param {object} tree
 * @returns {{ treeHash: string, contextSeq: number } | null}
 */
export function baselineOf(tree) {
  if (tree.sync !== undefined && tree.sync !== null) {
    return { treeHash: tree.sync.tree_hash, contextSeq: tree.sync.context_seq }
  }
  const head = tree.head === null ? undefined : getNode(tree, tree.head)
  if (head === undefined) return null
  return { treeHash: head.tree_hash, contextSeq: head.context_seq }
}

/**
 * Has anything changed since the last synchronization?
 *
 * Both halves matter — a filesystem change with an unchanged conversation still
 * deserves a checkpoint, and vice versa. A missing baseline counts as dirty so
 * the first operation always records something.
 *
 * @param {object} tree
 * @param {{ treeSha: string | null, contextSeq: number | null }} current
 * @returns {{ dirty: boolean, fsChanged: boolean, contextChanged: boolean }}
 */
export function dirtyAgainstBaseline(tree, current) {
  const baseline = baselineOf(tree)
  if (baseline === null) return { dirty: true, fsChanged: true, contextChanged: true }
  const fsChanged = current.treeSha !== null && current.treeSha !== baseline.treeHash
  const contextChanged = current.contextSeq !== null && current.contextSeq !== baseline.contextSeq
  return { dirty: fsChanged || contextChanged, fsChanged, contextChanged }
}

/**
 * Record the state just synchronized, so a pure visit never mints a node.
 * @param {object} tree
 * @param {{ treeHash: string, contextSeq: number, at?: number }} state
 */
export function markSynced(tree, state) {
  tree.sync = {
    tree_hash: state.treeHash,
    context_seq: state.contextSeq,
    at: state.at ?? Date.now(),
  }
  return tree
}

/**
 * Remove one non-root node, healing the topology.
 *
 * Children (including `pre_turn_temp` side records) are re-attached to the
 * removed node's parent, so no branch is orphaned and the graph keeps its edges.
 * If the removed node was HEAD, the pointer steps back to its parent while
 * `tree.sync` stays untouched: the workspace and the conversation are never
 * modified by a deletion.
 *
 * @param {object} tree
 * @param {string} id
 * @returns {{ node: object, reparented: string[], head: string | null }}
 */
export function removeNode(tree, id) {
  const node = getNode(tree, id)
  if (node === undefined) {
    const error = new Error(`cr-tree: unknown node ${id}`)
    error.code = 'CR_UNKNOWN_NODE'
    throw error
  }
  if (node.parent_id === null) {
    const error = new Error(
      'cr-tree: the root checkpoint cannot be deleted — use /cr purge current to drop the whole tree',
    )
    error.code = 'CR_ROOT_PROTECTED'
    throw error
  }

  const reparented = []
  for (const child of Object.values(tree.nodes)) {
    if (child.parent_id !== id) continue
    child.parent_id = node.parent_id
    reparented.push(child.node_id)
  }

  if (tree.head === id) tree.head = node.parent_id
  tree.temps = tree.temps.filter(temp => temp !== id)
  delete tree.nodes[id]

  return { node, reparented, head: tree.head }
}

/**
 * Which refs are still used, so the engine can delete the rest.
 * @param {object} tree
 * @returns {{ fs: Set<string>, context: Set<string> }}
 */
export function referencedRefs(tree) {
  const fs = new Set()
  const context = new Set()
  for (const node of Object.values(tree.nodes)) {
    if (typeof node.fs_ref === 'string') fs.add(node.fs_ref)
    if (typeof node.context_ref === 'string') context.add(node.context_ref)
  }
  return { fs, context }
}

/**
 * Every node whose context reference is reachable from the tree.
 * @param {object} tree
 * @returns {Set<string>}
 */
