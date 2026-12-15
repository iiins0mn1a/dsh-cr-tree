/**
 * Workspace isolation for parallel trials.
 *
 * Every trial gets a private directory seeded from the base node's tree, and a
 * private `GIT_INDEX_FILE` for both materialization and capture. The shadow
 * repository's own index is never used, so a trial can neither see nor disturb
 * the parent session's staged state, and the user's workspace `.git` is never
 * referenced at all.
 */

import { randomUUID } from 'node:crypto'
import { rm, stat } from 'node:fs/promises'
import { join } from 'node:path'

import { parseNameStatus } from './diff.js'
import { ensureDir } from './dirs.js'
import { runGit } from './git-exec.js'

/** Retry settings that survive Windows file handles held by a just-exited child. */
const RM_RETRIES = { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }

/**
 * @param {{ dir: string }} paths session paths from the engine
 * @returns {string} `<session>/trials`
 */
export function trialsRoot(paths) {
  return join(paths.dir, 'trials')
}

/** @param {{ dir: string }} paths @param {string} runId */
export function runDir(paths, runId) {
  return join(trialsRoot(paths), runId)
}

/** @param {{ dir: string }} paths @param {string} runId @param {number} index */
export function trialDir(paths, runId, index) {
  return join(runDir(paths, runId), `t${index}`)
}

/**
 * A git location whose work tree is one trial directory.
 * @param {any} backend
 * @param {string} workTree
 */
function locationOf(backend, workTree) {
  return { gitDir: backend.location.gitDir, workTree }
}

/** A private index path beside the shared object database. */
function indexFile(backend) {
  return join(backend.location.gitDir, `trial-${randomUUID()}.index`)
}

/**
 * Materialize one tree object into a trial directory.
 *
 * `read-tree` stages the tree into the private index, `checkout-index` writes it
 * to disk. Nothing is written back into the shadow repository.
 *
 * @param {{ backend: any, treeSha: string, dir: string, signal?: AbortSignal }} options
 * @returns {Promise<string>} the directory
 */
export async function materializeTrial({ backend, treeSha, dir, signal }) {
  await ensureDir(dir)
  const index = indexFile(backend)
  const location = locationOf(backend, dir)
  try {
    await runGit(backend.binary, location, ['read-tree', treeSha], { signal, env: { GIT_INDEX_FILE: index } })
    await runGit(backend.binary, location, ['checkout-index', '-a', '-f'], { signal, env: { GIT_INDEX_FILE: index } })
  } finally {
    await rm(index, { force: true })
  }
  return dir
}

/**
 * Capture one trial directory as a tree in the shadow repository.
 *
 * The exclusion file is written by the caller (same patterns as a normal
 * capture), so `.git/`, `.env` and configured paths stay out of the trial too.
 *
 * @param {{ backend: any, dir: string, signal?: AbortSignal }} options
 * @returns {Promise<{ treeSha: string, files: number }>}
 */
export async function captureTrial({ backend, dir, signal }) {
  const index = indexFile(backend)
  const location = locationOf(backend, dir)
  try {
    await runGit(backend.binary, location, ['add', '--all', '--', '.'], { signal, env: { GIT_INDEX_FILE: index } })
    const treeSha = await runGit(backend.binary, location, ['write-tree'], { signal, env: { GIT_INDEX_FILE: index } })
    const listing = await runGit(backend.binary, location, ['ls-tree', '-r', '--name-only', treeSha], { signal })
    return { treeSha, files: listing.length === 0 ? 0 : listing.split('\n').length }
  } finally {
    await rm(index, { force: true })
  }
}

/**
 * Files one trial changed relative to its base tree.
 * @param {{ backend: any, baseTree: string, treeSha: string, signal?: AbortSignal }} options
 * @returns {Promise<{ path: string, status: string }[]>}
 */
export async function trialChanges({ backend, baseTree, treeSha, signal }) {
  if (baseTree === treeSha) return []
  const raw = await backend.diffTrees(baseTree, treeSha, { signal })
  return parseNameStatus(raw)
}

/**
 * `--stat` text for the verifier prompt.
 * @param {{ backend: any, baseTree: string, treeSha: string, signal?: AbortSignal }} options
 * @returns {Promise<string>}
 */
export async function trialStat({ backend, baseTree, treeSha, signal }) {
  if (baseTree === treeSha) return ''
  try {
    return await runGit(
      backend.binary,
      backend.location,
      ['diff', '--stat', '--no-renames', baseTree, treeSha],
      { signal },
    )
  } catch {
    return ''
  }
}

/**
 * Remove one trial directory, tolerating Windows' delayed handle release.
 * @param {string} dir
 */
export async function cleanupTrial(dir) {
  try {
    await rm(dir, RM_RETRIES)
  } catch {
    // Best effort: a surviving directory is swept by the next run's sweep().
  }
}

/**
 * Reclaim every trial directory of a session.
 *
 * Called when a run starts, so a crashed run cannot leak gigabytes. The session's
 * own trees, contexts and shadow repository are untouched.
 * @param {{ dir: string }} paths
 */
export async function sweepTrials(paths) {
  try {
    await rm(trialsRoot(paths), RM_RETRIES)
  } catch {
    // ignore: the next start retries
  }
}

/**
 * Remove one trial directory and drop its metadata.
 * @param {{ dir: string }} paths
 * @param {string} runId
 * @param {number} index
 */
