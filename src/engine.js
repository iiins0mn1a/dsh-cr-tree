/**
 * The checkpoint engine: capture, protect, restore, prune.
 *
 * Everything that touches the workspace or `tree.json` goes through the same
 * per-session lock, because a snapshot and a restore both drive the shadow
 * repository's index.
 */

import { readdir } from 'node:fs/promises'
import { join } from 'node:path'

import { contextRefOf, contextSeqOf, lastUserText, snapshotContext } from './context.js'
import { countChanges, parseNameStatus, truncateDiff } from './diff.js'
import { autoLabel } from './naming.js'
import { promptPreviewOf } from './preview.js'
import {
  ensureDir,
  readJson,
  removeFile,
  sessionPaths,
  withLock,
  writeJsonAtomic,
} from './dirs.js'
import {
  addNode,
  baselineOf,
  childrenOf,
  createTree,
  dirtyAgainstBaseline,
  getNode,
  isLinearTarget,
  markSynced,
  newNodeId,
  permanentAncestorId,
  pruneTemps,
  pinTemp,
  referencedRefs,
  registerTemp,
  removeNode,
  setHead,
} from './tree.js'
import { restoreAvailability } from './surface-plan.js'
import { composeExcludes, normalizeExcludes } from './excludes.js'
import { detectSubmodules } from './submodules.js'

/**
 * @param {object} options
 * @param {string} options.rootDir   data root, e.g. `<DSH_HOME>/cr-tree`
 * @param {string} options.sessionId
 * @param {string} options.workspace the directory being snapshotted
 * @param {object} options.backend   a git snapshot backend (see snapshot.js)
 * @param {object} options.config    normalized plugin config
 * @param {() => number} [options.now]
 */
export function createEngine({ rootDir, sessionId, workspace, backend, config, now = () => Date.now() }) {
  const paths = sessionPaths(rootDir, sessionId)
  const lockKey = paths.dir
  // Nested git roots are reported, never snapshotted (they would need one shadow
  // repository each), and they are always protected from `clean -fd`.
  const protectSubmodules = config.protect?.submodules !== false

  /**
   * Patterns applied to a capture: the built-ins come from the backend, this is
   * just the user's configured paths, so a configuration edit is picked up by
   * the next capture without touching `tree.json`.
   * @returns {string[]}
   */
  function configuredExcludes() {
    return normalizeExcludes(config.extraExcludes)
  }

  /**
   * Capture the workspace with a fresh exclusion set, plus the read-only
   * submodule report that explains what the snapshot does *not* contain.
   *
   * A stale `index.lock` (left by a killed git) is cleared first: without that
   * one interrupted pre-turn snapshot would poison the session forever.
   *
   * @param {AbortSignal} [signal]
   */
  async function captureNow(signal) {
    const excludes = configuredExcludes()
    await backend.clearStaleLock?.()
    let cap
    try {
      cap = await backend.capture({ signal, excludes })
    } catch (error) {
      // An aborted `git add` dies holding `index.lock`; the child has already
      // exited by the time execFile reports the abort, so the lock is ours.
      if (error?.name === 'AbortError' || error?.code === 'ABORT_ERR') {
        await backend.clearStaleLock?.({ ageMs: 0 })
      }
      throw error
    }
    const submodules = protectSubmodules
      ? await detectSubmodules({ workspace, excludes, binary: backend.binary ?? 'git' }).catch(() => [])
      : []
    return { ...cap, excludes, submodules }
  }

  /**
   * The exclusion union used before a restore.
   *
   * Never the node's list alone: a directory the user protected *after* that
   * node was created must still survive the rollback, otherwise `clean -fd`
   * deletes it. Live submodule paths are added last for the same reason.
   *
   * @param {any} node
   * @returns {Promise<string[]>}
   */
  async function excludesForRestore(node) {
    const current = configuredExcludes()
    const recorded = normalizeExcludes(node.excludes ?? [])
    let liveSubmodules = []
    if (protectSubmodules) {
      const detected = await detectSubmodules({
        workspace,
        excludes: composeExcludes(current, recorded),
        binary: backend.binary ?? 'git',
      }).catch(() => [])
      liveSubmodules = detected.map(entry => entry.path)
    }
    return composeExcludes(current, recorded, normalizeExcludes(liveSubmodules))
  }

  async function readTree() {
    return readJson(paths.tree)
  }

  /**
   * Dirty results only need to be fresh for a burst of reads: a state request
   * triggers one `git add --all + write-tree`, and the panel asks repeatedly.
   */
  const DIRTY_TTL_MS = 1500
  /** @type {{ at: number, seq: number, value: object } | null} */
  let dirtyCache = null
  /** @type {Promise<object> | null} */
  let dirtyInflight = null

  async function writeTree(tree) {
    await writeJsonAtomic(paths.tree, tree)
    // Every tree mutation is visible here, so this single hook keeps the dirty
    // cache honest without sprinkling invalidation through each operation.
    dirtyCache = null
  }

  async function requireTree() {
    const tree = await readTree()
    if (tree === null) {
      const error = new Error('cr-tree: this session has not been initialized — run /cr init first')
      error.code = 'CR_NOT_INITIALIZED'
      throw error
    }
    return tree
  }

  /**
   * Add one node for an already captured workspace state.
   * @param {any} session
   * @param {object} input
   */
  async function recordNode(session, input) {
    const tree = await requireTree()
    // Every implicit parent resolves through the nearest **permanent** ancestor:
    // pre-turn temps are side records the tree view hides, so a formal node must
    // never hang under one (a legacy tree can still have HEAD on a temp, and this
    // is what keeps the next checkpoint on the visible branch).
    const parentId = input.parentId === undefined
      ? permanentAncestorId(tree, tree.head)
      : input.parentId
    if (parentId !== null && getNode(tree, parentId) === undefined) {
      throw new Error(`cr-tree: parent ${parentId} does not exist`)
    }

    const snapshot = snapshotContext(session, now())
    const contextRef = contextRefOf(snapshot)
    const nodeId = newNodeId(now())

    // What this capture changes relative to its parent, reusing the same shadow
    // repository. Also feeds the auto label, so an unnamed checkpoint still says
    // something useful.
    const parentNode = parentId === null ? undefined : getNode(tree, parentId)
    let changes = []
    if (parentNode !== undefined && parentNode.tree_hash !== input.cap.treeSha) {
      try {
        changes = parseNameStatus(
          await backend.diffTrees(parentNode.tree_hash, input.cap.treeSha, { signal: input.signal }),
        )
      } catch {
        changes = []
      }
    }
    const label = input.label
      ?? autoLabel({
        trigger: input.trigger,
        changes,
        lastUserText: promptPreviewOf(input.pending) ?? lastUserText(snapshot),
      })

    // Pin first: the ref name carries the node id, and a node must never point
    // at a workspace state git could prune.
    const fsRef = await backend.pin(input.cap.treeSha, nodeId, `cr-tree ${input.trigger} ${nodeId}`, {
      signal: input.signal,
    })
    await ensureDir(paths.contextsDir)
    await writeJsonAtomic(join(paths.contextsDir, `${contextRef}.json`), snapshot)

    const node = {
      node_id: nodeId,
      parent_id: parentId,
      fs_ref: fsRef,
      context_ref: contextRef,
      timestamp: now(),
      trigger: input.trigger,
      label,
      summary: input.summary ?? `${input.cap.files} files, ${snapshot.surfaceNodes.length} messages`,
      context_seq: snapshot.contextSeq,
      // Preferred fork boundary for a cross-compaction restore: the last
      // turn/end (a balanced prefix), else the same value as context_seq.
      boundary_seq: snapshot.boundarySeq ?? snapshot.contextSeq,
      tree_hash: input.cap.treeSha,
      // What this snapshot deliberately left out, replayed on restore.
      ...(Array.isArray(input.cap.excludes) ? { excludes: input.cap.excludes } : {}),
      // Nested git roots whose uncommitted work is NOT part of this node.
      ...(Array.isArray(input.cap.submodules) && input.cap.submodules.length > 0
        ? { submodules: input.cap.submodules }
        : {}),
      ...(input.starred === true ? { starred: true } : {}),
      ...(input.pending === undefined || input.pending === null ? {} : { pending: input.pending }),
      // Parallel-trial metadata is additive: older trees simply lack the keys.
      ...(input.trial === undefined || input.trial === null ? {} : { trial: input.trial }),
      ...(input.verdict === undefined || input.verdict === null ? {} : { verdict: input.verdict }),
    }

    addNode(tree, node)
    // A pre-turn snapshot is a side record, never a position: moving HEAD onto it
    // would make the next formal checkpoint a child of a node the tree hides, and
    // the whole branch would vanish from the graph. A trial is also a side record:
    // it is one candidate among N and must never become the parent's position.
    const movesHead = input.trigger !== 'pre_turn_temp' && input.trigger !== 'parallel_trial'
    if (movesHead) setHead(tree, nodeId)
    const dropped =
      input.trigger === 'pre_turn_temp' ? registerTemp(tree, nodeId, config.preTurn.keepTemps) : []
    // The new node *is* the synchronized state: nothing is unsaved right after a
    // successful capture. A trial capture describes a *temporary* directory, so it
    // must never re-baseline the real workspace.
    if (movesHead) {
      markSynced(tree, { treeHash: input.cap.treeSha, contextSeq: snapshot.contextSeq, at: now() })
    }
    await writeTree(tree)
    return { tree, node, dropped }
  }

  async function collectGarbage() {
    const tree = await readTree()
    if (tree === null) return { refs: 0, contexts: 0 }
    const referenced = referencedRefs(tree)

    let refs = 0
    for (const nodeId of await backend.listPinnedRefs()) {
      if (Object.hasOwn(tree.nodes, nodeId)) continue
      await backend.removePin(nodeId)
      refs += 1
    }

    let contexts = 0
    let entries = []
    try {
      entries = await readdir(paths.contextsDir)
    } catch {
      entries = []
    }
    for (const entry of entries) {
      if (!entry.endsWith('.json')) continue
      const ref = entry.slice(0, -'.json'.length)
      if (referenced.context.has(ref)) continue
      await removeFile(join(paths.contextsDir, entry))
      contexts += 1
    }
    return { refs, contexts }
  }

  /**
   * Resolve the tree a node is compared against.
   *
   * `vs_workspace` captures the live workspace (so untracked-but-not-ignored
   * files show up as additions), `vs_parent` uses the node's parent snapshot.
   *
   * @param {any} tree
   * @param {any} node
   * @param {'vs_workspace' | 'vs_parent'} mode
   * @returns {Promise<string | null>} `null` when there is nothing to compare
   */
  async function baseTreeFor(tree, node, mode) {
    if (mode === 'vs_parent') {
      if (node.parent_id === null) return null
      const parent = getNode(tree, node.parent_id)
      return parent === undefined ? null : parent.tree_hash
    }
    const capture = await captureNow()
    return capture.treeSha
  }

  const engine = {
    paths,
    backend,

    /** Detect an initialized session without mutating anything. */
    async status() {
      const tree = await readTree()
      if (tree === null) return { initialized: false, head: null, nodes: 0, temps: 0 }
      return {
        initialized: true,
        head: tree.head,
        nodes: Object.keys(tree.nodes).length,
        temps: tree.temps.length,
        workspace: tree.workspace,
      }
    },

    /**
     * Record one parallel-trial capture as a direct child of a permanent node.
     *
     * Never moves HEAD and never re-baselines: a trial describes a throwaway
     * directory, not the parent's workspace.
     *
     * @param {any} session
     * @param {{ baseNodeId: string, capture: { treeSha: string, files: number }, index: number, total: number, prompt: string, status: string, durationMs: number, assistantSummary: string, changedFiles: string[], trialBase: { runId: string } }} input
     */
    async recordTrial(session, input) {
      return withLock(lockKey, async () => {
        const tree = await requireTree()
        const base = getNode(tree, input.baseNodeId)
        if (base === undefined) throw new Error(`cr-tree: base node ${input.baseNodeId} does not exist`)
        if (base.trigger === 'pre_turn_temp') {
          throw new Error('cr-tree: a trial node cannot hang under a pre-turn temporary node')
        }
        const recorded = await recordNode(session, {
          cap: { ...input.capture, excludes: configuredExcludes() },
          trigger: 'parallel_trial',
          label: `Trial #${input.index + 1}`,
          summary: `${input.changedFiles.length} files changed`,
          parentId: base.node_id,
          trial: {
            runId: input.trialBase.runId,
            index: input.index,
            total: input.total,
            prompt: input.prompt,
            status: input.status,
            durationMs: input.durationMs,
            assistantSummary: input.assistantSummary,
            changedFiles: input.changedFiles,
          },
        })
        return recorded.node
      })
    },

    /**
     * Promote a pre-turn snapshot to a real checkpoint, under the session lock.
     * @param {string} nodeId
     * @param {string | null} label
     */
    async pinNode(nodeId, label) {
      return withLock(lockKey, async () => {
        const tree = await requireTree()
        pinTemp(tree, nodeId, label)
        await writeTree(tree)
        return getNode(tree, nodeId)
      })
    },

    /**
     * Rename one node, under the session lock.
     * @param {string} nodeId
     * @param {string} label
     */
    async renameNode(nodeId, label) {
      return withLock(lockKey, async () => {
        const tree = await requireTree()
        const node = getNode(tree, nodeId)
        if (node === undefined) {
          const error = new Error(`cr-tree: unknown node ${nodeId}`)
          error.code = 'CR_UNKNOWN_NODE'
          throw error
        }
        node.label = label
        await writeTree(tree)
        return node
      })
    },

    /**
     * Toggle one node's milestone star, under the session lock.
     * @param {string} nodeId
     */
    async starNode(nodeId) {
      return withLock(lockKey, async () => {
        const tree = await requireTree()
        const node = getNode(tree, nodeId)
        if (node === undefined) {
          const error = new Error(`cr-tree: unknown node ${nodeId}`)
          error.code = 'CR_UNKNOWN_NODE'
          throw error
        }
        const starred = node.starred !== true
        if (starred) node.starred = true
        else delete node.starred
        await writeTree(tree)
        return { starred, node }
      })
    },

    /**
     * Merge a patch into one node (a verifier verdict, an `adopted` flag).
     * @param {string} nodeId
     * @param {object} patch
     */
    async updateNode(nodeId, patch) {
      return withLock(lockKey, async () => {
        const tree = await requireTree()
        const node = getNode(tree, nodeId)
        if (node === undefined) throw new Error(`cr-tree: unknown node ${nodeId}`)
        Object.assign(node, patch, {
          trial: node.trial === undefined ? undefined : { ...node.trial },
        })
        if (node.trial === undefined) delete node.trial
        if (patch.trial !== undefined && patch.trial !== null) node.trial = { ...patch.trial }
        await writeTree(tree)
        return node
      })
    },

    /**
     * Adopt one trial: restore its files, move HEAD, and keep `adopted` exclusive
     * within its run. The caller re-baselines afterwards.
     * @param {string} nodeId
     */
    async adoptNode(nodeId) {
      return withLock(lockKey, async () => {
        const tree = await requireTree()
        const node = getNode(tree, nodeId)
        if (node === undefined) {
          const error = new Error(`cr-tree: unknown node ${nodeId}`)
          error.code = 'CR_UNKNOWN_NODE'
          throw error
        }
        if (node.trigger === 'pre_turn_temp') {
          const error = new Error('cr-tree: cannot adopt a pre-turn temporary node')
          error.code = 'CR_NOT_ADOPTABLE'
          throw error
        }
        if (node.fs_ref === null || node.fs_ref === undefined) {
          const error = new Error(`cr-tree: node ${nodeId} has no filesystem snapshot`)
          error.code = 'CR_UNKNOWN_NODE'
          throw error
        }
        await backend.restore(node.fs_ref, { excludes: await excludesForRestore(node) })
        setHead(tree, nodeId)
        if (node.trial !== undefined && node.trial !== null) {
          const runId = node.trial.runId
          for (const other of Object.values(tree.nodes)) {
            if (other.trial === undefined || other.trial === null) continue
            if (other.trial.runId !== runId) continue
            other.trial.adopted = other.node_id === nodeId
          }
        }
        await writeTree(tree)
        return getNode(tree, nodeId)
      })
    },

    /**
     * Create the root node (workspace + context) exactly once.
     * @param {any} session
     */
    async initialize(session) {
      return withLock(lockKey, async () => {
        const existing = await readTree()
        if (existing !== null) {
          const head = existing.head === null ? undefined : getNode(existing, existing.head)
          return { tree: existing, node: head ?? null, dropped: [], created: false }
        }
        await backend.ensureRepository()
        await writeTree(createTree({ sessionId, workspace, now: now() }))
        const recorded = await recordNode(session, {
          cap: await captureNow(),
          trigger: 'init',
          label: 'init',
          summary: null,
        })
        return { ...recorded, created: true }
      })
    },

    /**
     * Save a checkpoint under the current HEAD.
     * @param {any} session
     * @param {{ trigger?: 'manual'|'timer'|'pre_turn_temp', label?: string | null, force?: boolean, parentId?: string | null, signal?: AbortSignal, pending?: unknown[] }} [input]
     */
    async save(session, input = {}) {
      return withLock(lockKey, async () => {
        const tree = await requireTree()
        const cap = await captureNow(input.signal)
        const contextSeq = contextSeqOf(session)
        const dirty = dirtyAgainstBaseline(tree, { treeSha: cap.treeSha, contextSeq })
        if (!dirty.dirty && input.force !== true) {
          return { created: false, reason: 'unchanged', fsChanged: false, contextChanged: false }
        }
        const recorded = await recordNode(session, {
          cap,
          trigger: input.trigger ?? 'manual',
          label: input.label ?? null,
          summary: null,
          signal: input.signal,
          ...(input.parentId === undefined ? {} : { parentId: input.parentId }),
          ...(input.pending === undefined ? {} : { pending: input.pending }),
        })
        return {
          ...recorded,
          created: true,
          fsChanged: dirty.fsChanged,
          contextChanged: dirty.contextChanged,
        }
      })
    },

    /**
     * Protect unsaved work before a restore.
     *
     * Returns `null` when nothing changed since HEAD, so repeated restores do not
     * pile up empty `auto_backup` nodes.
     * @param {any} session
     */
    async autoBackup(session) {
      return withLock(lockKey, async () => {
        const tree = await requireTree()
        if (tree.head === null) return null
        const cap = await captureNow()
        const dirty = dirtyAgainstBaseline(tree, { treeSha: cap.treeSha, contextSeq: contextSeqOf(session) })
        if (!dirty.dirty) return null
        const recorded = await recordNode(session, {
          cap,
          trigger: 'auto_backup',
          // No explicit label: the protective prefix and the changed files come
          // from the auto-naming heuristic.
          label: null,
          summary: null,
        })
        return recorded.node
      })
    },

    /**
     * Re-pin the synchronized baseline after a restore finished writing both the
     * workspace and the context. Without this, the very `surfaceOp`/`inject` the
     * restore performed would look like unsaved work on the next visit.
     *
     * @param {any} session
     * @param {{ treeHash?: string, contextSeq?: number }} [state]
     */
    async syncBaseline(session, state = {}) {
      return withLock(lockKey, async () => {
        const tree = await requireTree()
        const head = tree.head === null ? undefined : getNode(tree, tree.head)
        // HEAD was just moved to the restored node, so its hash describes the
        // workspace as it stands now. The previous baseline must not win here:
        // it belongs to the state the restore just replaced.
        const treeHash = state.treeHash ?? head?.tree_hash ?? tree.sync?.tree_hash
        if (treeHash === undefined) throw new Error('cr-tree: cannot sync a baseline without a filesystem hash')
        markSynced(tree, {
          treeHash,
          contextSeq: state.contextSeq ?? contextSeqOf(session),
        })
        await writeTree(tree)
        return tree.sync
      })
    },

    /**
     * Drop the short-lived dirty snapshot so the next read recomputes it.
     * Used after an out-of-band change (a compaction) that did not write the tree.
     */
    invalidateDirty() {
      dirtyCache = null
    },

    /**
     * Defensive: a compaction that replaced the newest surface node changes the
     * context seq even though the user did nothing. Realign the baseline only
     * when the new last node is the compaction summary and the files still match
     * the recorded baseline hash.
     * @param {any} session
     * @returns {Promise<{ treeHash: string, contextSeq: number } | null>}
     */
    async realignContextBaseline(session) {
      return withLock(lockKey, async () => {
        const tree = await requireTree()
        if (tree.sync === undefined || tree.sync === null) return null
        const seq = contextSeqOf(session)
        if (seq < 0 || seq === tree.sync.context_seq) return null
        const latest = typeof session.snapshotEvents === 'function'
          ? session.snapshotEvents(seq, seq + 1)[0]
          : undefined
        if (latest?.type !== 'user/message' || latest?.data?.source?.kind !== 'compact-checkpoint') return null
        const cap = await captureNow()
        if (cap.treeSha !== tree.sync.tree_hash) return null
        markSynced(tree, { treeHash: tree.sync.tree_hash, contextSeq: seq })
        await writeTree(tree)
        return { treeHash: tree.sync.tree_hash, contextSeq: tree.sync.context_seq }
      })
    },

    /**
     * Restore the workspace to a node and move HEAD there.
     * @param {string} nodeId
     */
    async restoreWorkspace(nodeId, options = {}) {
      return withLock(lockKey, async () => {
        const tree = await requireTree()
        const node = getNode(tree, nodeId)
        if (node === undefined) throw new Error(`cr-tree: unknown node ${nodeId}`)
        if (node.fs_ref === null) throw new Error(`cr-tree: node ${nodeId} has no filesystem snapshot`)

        const treeSha = await backend.treeOf(node.fs_ref)
        if (treeSha !== node.tree_hash) {
          throw new Error(
            `cr-tree: snapshot ${node.fs_ref} resolves to ${treeSha} but the node records ${node.tree_hash}`,
          )
        }

        await backend.restore(node.fs_ref, {
          signal: options.signal,
          excludes: await excludesForRestore(node),
        })
        // `headId` lets a caller restore an *invisible* snapshot (a pre-turn temp)
        // while keeping HEAD on the branch it belongs to.
        const headId = options.headId ?? nodeId
        if (getNode(tree, headId) === undefined) {
          throw new Error(`cr-tree: cannot move HEAD to unknown node ${headId}`)
        }
        setHead(tree, headId)
        await writeTree(tree)
        return node
      })
    },

    /**
     * Which restore modes are honest for this node.
     * @param {string} nodeId
     * @param {readonly number[]} surfaceNodes current surface, in model order
     */
    async planRestore(nodeId, surfaceNodes) {
      const tree = await requireTree()
      const node = getNode(tree, nodeId)
      if (node === undefined) throw new Error(`cr-tree: unknown node ${nodeId}`)
      return {
        node,
        onLinearAncestry: isLinearTarget(tree, nodeId),
        availability: restoreAvailability(surfaceNodes, node.context_seq, node.boundary_seq ?? node.context_seq),
      }
    },

    /** @param {string} nodeId */
    async node(nodeId) {
      const tree = await requireTree()
      const node = getNode(tree, nodeId)
      if (node === undefined) throw new Error(`cr-tree: unknown node ${nodeId}`)
      return node
    },

    /** @param {string} nodeId */
    async contextSnapshot(nodeId) {
      const node = await engine.node(nodeId)
      if (node.context_ref === null) return null
      return readJson(join(paths.contextsDir, `${node.context_ref}.json`))
    },

    /**
     * Delete one non-root node without touching the workspace or the context.
     *
     * Children are re-attached to the removed node's parent, HEAD steps back to
     * that parent when it pointed at the victim, and the now-unreferenced git ref
     * and context file are reclaimed.
     *
     * @param {string} nodeId
     */
    async deleteNode(nodeId) {
      return withLock(lockKey, async () => {
        const tree = await requireTree()
        const result = removeNode(tree, nodeId)
        await writeTree(tree)
        const reclaimed = await collectGarbage()
        return { ...result, reclaimed }
      })
    },

    /**
     * Name-status diff summary for one node.
     * @param {string} nodeId
     * @param {'vs_workspace' | 'vs_parent'} [mode]
     */
    async diffFor(nodeId, mode = 'vs_workspace') {
      return withLock(lockKey, async () => {
        const tree = await requireTree()
        const node = getNode(tree, nodeId)
        if (node === undefined) throw new Error(`cr-tree: unknown node ${nodeId}`)
        const baseTree = await baseTreeFor(tree, node, mode)
        if (baseTree === null) {
          return { mode, node: nodeId, base: null, target: node.tree_hash, changes: [], counts: countChanges([]) }
        }
        const changes = parseNameStatus(await backend.diffTrees(baseTree, node.tree_hash))
        return { mode, node: nodeId, base: baseTree, target: node.tree_hash, changes, counts: countChanges(changes) }
      })
    },

    /**
     * Unified diff of a single path, clamped so a huge file cannot stall the panel.
     * @param {string} nodeId
     * @param {'vs_workspace' | 'vs_parent'} mode
     * @param {string} path
     */
    async fileDiff(nodeId, mode, path) {
      return withLock(lockKey, async () => {
        const tree = await requireTree()
        const node = getNode(tree, nodeId)
        if (node === undefined) throw new Error(`cr-tree: unknown node ${nodeId}`)
        const baseTree = await baseTreeFor(tree, node, mode)
        if (baseTree === null) return { node: nodeId, path, ...truncateDiff('') }
        const text = await backend.diffFileText(baseTree, node.tree_hash, path)
        return { node: nodeId, path, ...truncateDiff(text) }
      })
    },

    /**
     * Unsaved state against the synchronization baseline.
     *
     * Computed on demand only (a state request, a turn boundary, a manual
     * refresh) — never on a background poll.
     * @param {any} session
     */
    async dirty(session) {
      const seq = contextSeqOf(session)
      const nowMs = now()
      if (dirtyCache !== null && dirtyCache.seq === seq && nowMs - dirtyCache.at < DIRTY_TTL_MS) {
        return dirtyCache.value
      }
      // Coalesce concurrent readers: one capture per burst, all callers share it.
      if (dirtyInflight !== null) return dirtyInflight
      dirtyInflight = withLock(lockKey, async () => {
        const tree = await requireTree()
        const capture = await captureNow()
        const verdict = dirtyAgainstBaseline(tree, {
          treeSha: capture.treeSha,
          contextSeq: contextSeqOf(session),
        })
        const baseline = baselineOf(tree)
        let changedFilesCount = 0
        if (baseline !== null && baseline.treeHash !== capture.treeSha) {
          try {
            changedFilesCount = parseNameStatus(
              await backend.diffTrees(baseline.treeHash, capture.treeSha),
            ).length
          } catch {
            changedFilesCount = 0
          }
        }
        return {
          isDirty: verdict.dirty,
          fsDirty: verdict.fsChanged,
          contextDirty: verdict.contextChanged,
          changedFilesCount,
        }
      }).then((value) => {
        dirtyCache = { at: now(), seq, value }
        return value
      }).finally(() => {
        dirtyInflight = null
      })
      return dirtyInflight
    },

    /** Drop temps beyond the retention window and reclaim their storage. */
    async pruneTemps() {      return withLock(lockKey, async () => {
        const tree = await requireTree()
        const removed = pruneTemps(tree, config.preTurn.keepTemps)
        if (removed.length > 0) {
          await writeTree(tree)
          await collectGarbage()
        }
        return removed
      })
    },

    collectGarbage,

    /** The whole document, for read-only views and the UI. */
    async document() {
      return requireTree()
    },
  }

  return engine
}
