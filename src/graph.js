/**
 * Graph layout for the sidebar.
 *
 * Computed on the Host so the canvas and its tests share one implementation:
 * the browser bundle cannot import server files, and duplicating a tree layout
 * is exactly the kind of thing that drifts. The Client only draws what it is
 * given.
 *
 * Shape: layered left-to-right. Depth drives x; the DFS leaf order drives y, so
 * a parent sits centred between its children.
 *
 * The same function produces both views: the full tree and the filtered "key
 * nodes" tree. Filtering never disconnects the topology — a node whose parent is
 * hidden is re-attached to the nearest visible ancestor and the edge is marked
 * `spansHidden`, so the canvas can draw it dashed.
 */

export const NODE_W = 186
export const NODE_H = 38
export const COL_GAP = 58
export const ROW_GAP = 18
export const PAD = 28

/**
 * Id of the virtual "Unsaved" node.
 *
 * It is laid out as a real child of HEAD so it always gets its own row: pinning
 * it at `(HEAD.x + dx, HEAD.y)` after layout made it overlap the first child and
 * swallow that child's clicks.
 */
export const GHOST_ID = '__unsaved__'

/**
 * @typedef {object} GraphNode
 * @property {string} node_id
 * @property {string | null} parent_id
 * @property {number} timestamp
 * @property {boolean} [temp]
 * @property {boolean} [starred]
 */

/**
 * Walk up to the nearest node that is actually drawn.
 *
 * @param {Map<string, GraphNode>} byId
 * @param {GraphNode} node
 * @param {(node: GraphNode) => boolean} [isVisible]
 * @returns {{ parentId: string | null, skipped: number }}
 */
export function resolveVisibleParent(byId, node, isVisible = candidate => candidate.temp !== true) {
  let cursor = node.parent_id
  let skipped = 0
  const seen = new Set()
  while (cursor !== null && !seen.has(cursor)) {
    seen.add(cursor)
    const parent = byId.get(cursor)
    if (parent === undefined) return { parentId: null, skipped }
    if (isVisible(parent)) return { parentId: parent.node_id, skipped }
    skipped += 1
    cursor = parent.parent_id
  }
  return { parentId: null, skipped }
}

/**
 * @param {GraphNode[]} allNodes every node, temps included
 * @param {{ keep?: (node: GraphNode) => boolean, ghost?: { parentId: string } | null }} [options]
 *   `keep` decides which non-temp nodes are drawn; omitted means "all of them".
 *   `ghost` injects the virtual unsaved node as a child of `parentId`, so it takes
 *   part in the leaf ordering instead of being painted on top afterwards.
 * @returns {{ boxes: object[], edges: object[], width: number, height: number, nodeWidth: number, nodeHeight: number, ghostId: string | null }}
 */
export function layoutGraph(allNodes, options = {}) {
  const keep = typeof options.keep === 'function' ? options.keep : () => true
  const ghost = options.ghost ?? null
  const ghostNode = ghost === null
    ? null
    : {
      node_id: GHOST_ID,
      parent_id: ghost.parentId,
      // Sorts after every real sibling: the unsaved state is the newest "child".
      timestamp: Number.MAX_SAFE_INTEGER,
      trigger: 'ghost',
      ghost: true,
    }
  const all = ghostNode === null ? allNodes : [...allNodes, ghostNode]

  const byId = new Map(all.map(node => [node.node_id, node]))
  const isVisible = node => node.ghost === true || (node.temp !== true && keep(node) === true)
  const visible = all.filter(isVisible)
  const resolved = new Map()
  for (const node of visible) resolved.set(node.node_id, resolveVisibleParent(byId, node, isVisible))

  /** @type {Map<string | null, GraphNode[]>} */
  const children = new Map()
  const roots = []
  for (const node of visible) {
    const parentId = resolved.get(node.node_id).parentId
    if (parentId === null) {
      roots.push(node)
      continue
    }
    if (!children.has(parentId)) children.set(parentId, [])
    children.get(parentId).push(node)
  }
  for (const list of children.values()) list.sort((a, b) => a.timestamp - b.timestamp)
  roots.sort((a, b) => a.timestamp - b.timestamp)

  const boxes = []
  let cursor = 0
  const walk = (node, depth) => {
    const kids = children.get(node.node_id) ?? []
    let centerY
    if (kids.length === 0) {
      centerY = cursor
      cursor += NODE_H + ROW_GAP
    } else {
      const centers = kids.map(kid => walk(kid, depth + 1))
      centerY = (centers[0] + centers[centers.length - 1]) / 2
    }
    const x = PAD + depth * (NODE_W + COL_GAP)
    const top = centerY - NODE_H / 2 + PAD
    boxes.push({
      node_id: node.node_id,
      depth,
      x,
      y: top,
      cx: x + NODE_W,
      cy: top + NODE_H / 2,
    })
    return centerY
  }
  for (const root of roots) {
    walk(root, 0)
    cursor += ROW_GAP * 2
  }

  const byNodeId = new Map(boxes.map(box => [box.node_id, box]))
  const edges = []
  for (const node of visible) {
    const { parentId, skipped } = resolved.get(node.node_id)
    if (parentId === null) continue
    const parent = byNodeId.get(parentId)
    const child = byNodeId.get(node.node_id)
    if (parent === undefined || child === undefined) continue
    edges.push({
      from: parentId,
      to: node.node_id,
      path: edgePath(parent, child),
      spansHidden: skipped > 0,
      ...(node.ghost === true ? { ghost: true } : {}),
    })
  }

  const width = boxes.reduce((max, box) => Math.max(max, box.x + NODE_W), 0) + PAD
  const height = boxes.reduce((max, box) => Math.max(max, box.y + NODE_H), 0) + PAD
  return {
    boxes,
    edges,
    width: Math.max(width, 240),
    height: Math.max(height, 120),
    nodeWidth: NODE_W,
    nodeHeight: NODE_H,
    ghostId: ghostNode === null ? null : GHOST_ID,
  }
}

/**
 * Cubic edge from a parent's right edge to a child's left edge.
 * @param {{ cx: number, cy: number }} parent
 * @param {{ x: number, cy: number }} child
 */
export function edgePath(parent, child) {
  const midX = parent.cx + (child.x - parent.cx) / 2
  return `M ${parent.cx} ${parent.cy} C ${midX} ${parent.cy} ${midX} ${child.cy} ${child.x} ${child.cy}`
}
