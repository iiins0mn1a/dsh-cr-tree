/**
 * The `surfaceOp` boundary rules, as verified against DSH the current DSH release
 * (`@deepseek-ai/dsh-session/src/surface.ts`).
 *
 * VERIFIED FACTS the rules below encode:
 *
 * 1. A replacement is **one event**, not a message array.
 *    `SurfaceOp` is `{ op: 'replace'; startSeq: SessionSeq; endSeq: SessionSeq }`
 *    and the replacer is the event carrying that op — a single
 *    `developer/message`. There is no way to re-materialize N historic messages
 *    in one append (no multi-message surface op exists).
 * 2. `startSeq` and `endSeq` must be **current surface nodes**:
 *    `replacementRange()` looks them up with `nodes.indexOf(...)` and throws
 *    `"not found in surface"` otherwise (`surface.ts:414-434`).
 * 3. `sourceEventSeqs` must list **every** shadowed node, be non-empty and
 *    duplicate-free (`surface.ts:340-364`).
 * 4. A replacement may not cover surface node 0 when that node is the
 *    `system/message` prompt (`assertSystemHeadRewrite`, `surface.ts:491-504`).
 * 5. An **empty** `developer/message` projects to no message at all
 *    (`deriveEventMessage`, `surface.ts:135-143`), which is what makes a silent
 *    restore possible.
 *
 * CONSEQUENCES, and the rule this plugin lands on:
 *
 * - **Linear ancestor restore** (`keepSeq` is still on the current surface):
 *   shadow everything after it and replace with one empty `developer/message`.
 *   The model sees exactly the target context, bit for bit — full `hard`.
 *
 * - **Cross-branch jump** (target already shadowed by an earlier restore, e.g.
 *   `A → B`, roll back to `A`, advance to `C`, then jump back to `B`): `B`'s
 *   nodes are no longer current, so no `startSeq` can name them and `hard` is
 *   impossible. We refuse to fake it. The target is still reachable as
 *   files (`fs_only`), and `distilled` can rebuild a clean context by collapsing
 *   the whole current tail into one summary `developer/message`.
 */

/**
 * @typedef {object} ShadowPlan
 * @property {number} startSeq first shadowed surface node
 * @property {number} endSeq last shadowed surface node
 * @property {number[]} sourceEventSeqs every shadowed node, for `sourceEventSeqs`
 */

/**
 * @typedef {{ ok: true, plan: ShadowPlan | null }} ShadowFeasible
 * @typedef {{ ok: false, reason: 'no-context-seq' | 'not-on-surface' }} ShadowInfeasible
 */

/**
 * Plan the silent (empty `developer/message`) replacement for a linear restore.
 *
 * `plan: null` means the target is already the tail of the surface: nothing has
 * to be shadowed and the append can be skipped entirely.
 *
 * @param {readonly number[]} surfaceNodes current surface node seqs, in model order
 * @param {number | null | undefined} keepSeq last node to keep
 * @returns {ShadowFeasible | ShadowInfeasible}
 */
export function planLinearShadow(surfaceNodes, keepSeq) {
  if (keepSeq === null || keepSeq === undefined || keepSeq < 0) {
    return { ok: false, reason: 'no-context-seq' }
  }
  const index = surfaceNodes.indexOf(keepSeq)
  if (index === -1) return { ok: false, reason: 'not-on-surface' }
  const shadowed = surfaceNodes.slice(index + 1)
  if (shadowed.length === 0) return { ok: true, plan: null }
  return {
    ok: true,
    plan: {
      startSeq: shadowed[0],
      endSeq: shadowed[shadowed.length - 1],
      sourceEventSeqs: [...shadowed],
    },
  }
}

/**
 * Plan a collapse of the whole tail into one summary node.
 *
 * Used by `distilled` when a linear boundary cannot be named. Node 0 is left
 * alone because a replacement may not cover the system prompt.
 *
 * @param {readonly number[]} surfaceNodes
 * @returns {ShadowPlan | null} `null` when there is nothing to collapse
 */
export function planCollapseShadow(surfaceNodes) {
  const shadowed = surfaceNodes.slice(1)
  if (shadowed.length === 0) return null
  return {
    startSeq: shadowed[0],
    endSeq: shadowed[shadowed.length - 1],
    sourceEventSeqs: [...shadowed],
  }
}

/**
 * @typedef {object} RestoreAvailability
 * @property {true | { plan: ShadowPlan | null }} hard
 *   `false` when the target is not on the current surface.
 * @property {ShadowPlan | null} distilled
 * @property {{ available: true }} fs_only
 */

/**
 * Decide which restore modes are honestly available for a target node.
 *
 * This is the single place the "no faked hard restore" rule is applied, so the
 * command handler and the sidebar both report the same thing.
 *
 * @param {readonly number[]} surfaceNodes
 * @param {number | null | undefined} keepSeq target context boundary
 * @returns {RestoreAvailability}
 */
export function restoreAvailability(surfaceNodes, keepSeq, boundarySeq = null) {
  const linear = planLinearShadow(surfaceNodes, keepSeq)
  if (linear.ok) {
    return {
      hard: { plan: linear.plan },
      distilled: linear.plan,
      fs_only: { available: true },
      hardViaFork: false,
      forkAtSeq: null,
    }
  }
  // A node whose context boundary was folded away by compaction can still be
  // restored losslessly in the same session — by forking the Log at the
  // checkpoint's boundary (a new session that never saw the compaction).
  const hasContext = typeof keepSeq === 'number' && Number.isInteger(keepSeq) && keepSeq >= 0
  const hardViaFork = hasContext
  return {
    hard: false,
    distilled: planCollapseShadow(surfaceNodes),
    fs_only: { available: true },
    hardViaFork,
    forkAtSeq: hardViaFork ? (typeof boundarySeq === 'number' ? boundarySeq : keepSeq) : null,
  }
}

/**
 * Plan the replacement a `distilled` restore performs.
 *
 * Same mechanic as {@link planLinearShadow}, different anchor: for a jump
 * between sibling branches the anchor is the **LCA's context boundary**, so the
 * range replaced is `(LCA, current tail]` and the summary message must carry
 * both halves of the story:
 *
 *   - the target node's context rebuilt from its snapshot, and
 *   - the hindsight insights harvested from the branch being left behind.
 *
 * plan is only accepted when the tail is one uninterrupted attempt; see the
 * and the injected content. Callers must resolve the anchor with
 * `lowestCommonAncestor()` in `tree.js` and pass the LCA's `context_seq` here.
 *
 * @param {readonly number[]} surfaceNodes
 * @param {number | null | undefined} anchorSeq context boundary of the LCA
 * @returns {ShadowFeasible | ShadowInfeasible}
 */
export function planDistilledShadow(surfaceNodes, anchorSeq) {
  return planLinearShadow(surfaceNodes, anchorSeq)
}

/**
 * Human-readable reason for a refused `hard` restore.
 * @param {'no-context-seq' | 'not-on-surface'} reason
 * @returns {string}
 */
export function describeRefusal(reason) {
  if (reason === 'no-context-seq') {
    return 'this node has no recorded context boundary (it was saved before any context existed)'
  }
  return (
    'this node belongs to another branch: its messages were already shadowed by an earlier rollback, '
    + 'and DSH cannot re-materialize old messages (a surface replacement is a single event). '
    + 'Use fs_only, or distilled to rebuild the context from a summary.'
  )
}
