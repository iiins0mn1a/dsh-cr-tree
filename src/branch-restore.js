/**
 * Cross-compaction restore: copy one session's checkpoint tree into a freshly
 * forked session, restore the workspace from the chosen node, and pin the new
 * session's baseline so it starts clean.
 *
 * The source session is never mutated beyond an optional protective auto-backup
 * (unsaved work in the workspace must survive the file restore). The target
 * session must not have a checkpoint tree yet: it is a brand-new fork.
 */

import { existsSync } from 'node:fs'
import { cp, rm } from 'node:fs/promises'

import { ensureDir, readJson, sessionPaths, writeJsonAtomic } from './dirs.js'
import { contextSeqOf } from './context.js'

/** @param {string} code @param {string} message */
function fail(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

/**
 * @param {object} options
 * @param {string} options.dataRoot
 * @param {string} options.sourceSessionId
 * @param {string} options.targetSessionId
 * @param {string} options.nodeId
 * @param {(sessionId: string, workspace: string) => Promise<object>} options.engineFor
 * @param {(sessionId: string) => any} options.sessionFor
 * @param {(message: string) => void} [options.log]
 */
export async function branchRestore({
  dataRoot,
  sourceSessionId,
  targetSessionId,
  nodeId,
  engineFor,
  sessionFor,
  log = () => {},
}) {
  if (sourceSessionId === targetSessionId) {
    throw fail('CR_BRANCH_SAME_SESSION', 'sourceSessionId and targetSessionId must differ')
  }
  const sourcePaths = sessionPaths(dataRoot, sourceSessionId)
  const targetPaths = sessionPaths(dataRoot, targetSessionId)

  // 1. source tree, target node and a fresh target session.
  const sourceTree = await readJson(sourcePaths.tree)
  if (sourceTree === null) {
    throw fail('CR_NOT_INITIALIZED', `checkpoint tree is not initialized for session ${sourceSessionId}`)
  }
  const node = sourceTree.nodes?.[nodeId]
  if (node === undefined || node === null) {
    throw fail('CR_UNKNOWN_NODE', `checkpoint tree: unknown node ${nodeId}`)
  }
  if (node.fs_ref === null || node.fs_ref === undefined) {
    throw fail('CR_UNKNOWN_NODE', `checkpoint tree: node ${nodeId} has no filesystem snapshot`)
  }
  const existingTarget = await readJson(targetPaths.tree)
  if (existingTarget !== null) {
    throw fail('CR_TARGET_HAS_TREE', `session ${targetSessionId} already has a checkpoint tree`)
  }
  const workspace = typeof sourceTree.workspace === 'string' && sourceTree.workspace.length > 0
    ? sourceTree.workspace
    : null
  if (workspace === null) {
    throw fail('CR_NOT_INITIALIZED', `checkpoint tree for session ${sourceSessionId} has no workspace`)
  }

  const sourceEngine = await engineFor(sourceSessionId, workspace)

  // 2. Protect the current workspace state in the source tree before replacing
  //    files. Only a live session has a context to snapshot; without one we can
  //    still take the filesystem capture through the engine's own auto-backup
  //    only when a session-shaped context is available, so skip it.
  let backup = null
  const sourceSession = sessionFor(sourceSessionId)
  if (sourceSession !== undefined && sourceSession !== null) {
    const dirty = await sourceEngine.dirty(sourceSession)
    if (dirty?.isDirty === true) backup = await sourceEngine.autoBackup(sourceSession)
  } else {
    log(`cr-tree: branch restore ${sourceSessionId} → ${targetSessionId} without a live source session; no auto-backup`)
  }

  // 3. Copy the tree into the target session BEFORE touching the workspace, so a
  //    failed copy can be cleaned up without any file having moved.
  let targetEngine = null
  try {
    await ensureDir(targetPaths.dir)
    if (existsSync(sourcePaths.contextsDir)) {
      await cp(sourcePaths.contextsDir, targetPaths.contextsDir, { recursive: true })
    }
    await cp(sourcePaths.gitDir, targetPaths.gitDir, { recursive: true })
    // Re-read: the protective auto-backup above may have added a node.
    const latest = await readJson(sourcePaths.tree)
    const cloned = {
      ...latest,
      session_id: targetSessionId,
      workspace,
      head: nodeId,
      temps: [],
      forked_from: { sessionId: sourceSessionId, nodeId },
    }
    delete cloned.sync
    await writeJsonAtomic(targetPaths.tree, cloned)

    // 4. Restore the workspace from the copied repository (self-contained).
    targetEngine = await engineFor(targetSessionId, workspace)
    await targetEngine.restoreWorkspace(nodeId)

    // 5. Pin the child's baseline so opening it shows a clean session.
    const targetSession = sessionFor(targetSessionId)
    const contextSeq = targetSession !== undefined && targetSession !== null
      ? contextSeqOf(targetSession)
      : node.context_seq
    await targetEngine.syncBaseline(targetSession ?? null, { treeHash: node.tree_hash, contextSeq })
  } catch (error) {
    // Nothing was restored from a partially copied tree; drop the leftovers.
    await rm(targetPaths.dir, { recursive: true, force: true }).catch(() => undefined)
    throw error
  }

  return {
    ok: true,
    sourceSessionId,
    targetSessionId,
    nodeId,
    backupNodeId: backup?.node_id ?? null,
  }
}
