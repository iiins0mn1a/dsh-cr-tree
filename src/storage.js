/**
 * Global (cross-session) storage management.
 *
 * Every session owns exactly one directory under `<root>/sessions/<id>/`, so a
 * purge is a single recursive delete of that directory and nothing else. The
 * workspace, its `.git`, and the DSH chat log are never touched.
 */

import { lstat, readdir, readFile, rm, stat } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'

import { assertSessionId } from './dirs.js'

export { assertSessionId }

/**
 * Resolve a session directory, refusing anything that escapes the root.
 * @param {string} rootDir
 * @param {string} sessionId
 */
export function sessionStorageDir(rootDir, sessionId) {
  assertSessionId(sessionId)
  const root = resolve(rootDir)
  const dir = resolve(root, 'sessions', sessionId)
  if (dir !== join(root, 'sessions', sessionId) || !dir.startsWith(`${join(root, 'sessions')}${sep}`)) {
    const error = new Error('cr-tree: refused to resolve a session directory outside the storage root')
    error.code = 'CR_PATH_ESCAPE'
    throw error
  }
  return dir
}

/**
 * Real on-disk size of a directory tree.
 *
 * Missing or unreadable entries contribute zero instead of failing the scan: a
 * half-written or externally damaged directory should still be listable (and
 * deletable).
 *
 * @param {string} dir
 * @param {number} [depth] guard against pathological nesting
 * @returns {Promise<number>}
 */
export async function directorySize(dir, depth = 0) {
  if (depth > 24) return 0
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return 0
  }
  let total = 0
  for (const entry of entries) {
    const full = join(dir, entry.name)
    // `lstat`, never `stat`: on Linux a symlink into a large or cyclic tree must
    // not be followed — it either counts bytes that are not ours or never ends.
    // `Dirent.isDirectory()` is false for symlinks, so a linked directory is
    // skipped before any recursion happens.
    let info
    try {
      info = await lstat(full)
    } catch {
      continue
    }
    if (info.isSymbolicLink()) continue
    if (info.isDirectory()) {
      total += await directorySize(full, depth + 1)
      continue
    }
    if (info.isFile()) total += info.size
  }
  return total
}

/**
 * @typedef {object} StorageEntry
 * @property {string} session_id
 * @property {string | null} workspace
 * @property {number} node_count
 * @property {number} temp_count
 * @property {number} size_bytes
 * @property {number} updated_at
 * @property {boolean} is_current
 * @property {boolean} readable whether tree.json parsed
 */

/**
 * Describe one session directory, tolerating a damaged tree.
 * @param {string} rootDir
 * @param {string} sessionId
 * @param {string | null} currentSessionId
 * @returns {Promise<StorageEntry>}
 */
export async function readSessionStorage(rootDir, sessionId, currentSessionId = null) {
  const dir = sessionStorageDir(rootDir, sessionId)
  const sizeBytes = await directorySize(dir)
  let updatedAt = 0
  try {
    updatedAt = (await stat(dir)).mtimeMs
  } catch {
    updatedAt = 0
  }

  let tree = null
  try {
    tree = JSON.parse(await readFile(join(dir, 'tree.json'), 'utf8'))
    updatedAt = (await stat(join(dir, 'tree.json'))).mtimeMs
  } catch {
    tree = null
  }

  const nodes = tree !== null && typeof tree.nodes === 'object' && tree.nodes !== null
    ? Object.values(tree.nodes)
    : []
  const temps = Array.isArray(tree?.temps) ? tree.temps : []

  return {
    session_id: sessionId,
    workspace: typeof tree?.workspace === 'string' ? tree.workspace : null,
    node_count: nodes.length,
    temp_count: temps.length,
    size_bytes: sizeBytes,
    updated_at: updatedAt,
    is_current: sessionId === currentSessionId,
    readable: tree !== null,
  }
}

/**
 * List every session tree under the root, newest first.
 *
 * @param {string} rootDir
 * @param {{ currentSessionId?: string | null }} [options]
 * @returns {Promise<{ root: string, total_bytes: number, sessions: StorageEntry[] }>}
 */
export async function listStorage(rootDir, options = {}) {
  const current = options.currentSessionId ?? null
  const sessionsRoot = join(rootDir, 'sessions')
  let names = []
  try {
    const entries = await readdir(sessionsRoot, { withFileTypes: true })
    names = entries.filter(entry => entry.isDirectory()).map(entry => entry.name)
  } catch {
    names = []
  }

  const sessions = []
  for (const name of names) {
    try {
      assertSessionId(name)
    } catch {
      continue
    }
    try {
      sessions.push(await readSessionStorage(rootDir, name, current))
    } catch {
      // unreadable directory: still report it so it can be purged by hand
      sessions.push({
        session_id: name,
        workspace: null,
        node_count: 0,
        temp_count: 0,
        size_bytes: 0,
        updated_at: 0,
        is_current: name === current,
        readable: false,
      })
    }
  }

  sessions.sort((left, right) => right.updated_at - left.updated_at)
  const totalBytes = sessions.reduce((sum, entry) => sum + entry.size_bytes, 0)
  return { root: resolve(rootDir), total_bytes: totalBytes, sessions }
}

/**
 * Delete one session's tree directory.
 *
 * `maxRetries` is not paranoia: `shadow.git` can briefly hold handles on Windows
 * right after a git process exits.
 *
 * @param {string} rootDir
 * @param {string} sessionId
 * @returns {Promise<boolean>} whether a directory existed
 */
export async function purgeStorage(rootDir, sessionId) {
  const dir = sessionStorageDir(rootDir, sessionId)
  let existed = true
  try {
    await stat(dir)
  } catch {
    existed = false
  }
  await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  return existed
}
