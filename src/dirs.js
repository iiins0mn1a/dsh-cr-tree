/**
 * Per-session storage layout and durable JSON I/O.
 *
 * One session owns exactly one directory, so a user can copy it away, inspect
 * it, or delete it without touching anything else:
 *
 *   <root>/sessions/<session_id>/
 *     tree.json              the DAG document
 *     contexts/<ref>.json    serialized Session Context snapshots
 *     exports/<node>.md      read-only context exports for `fs_only`
 *     shadow.git/            the shadow repository (never the workspace `.git`)
 */

import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

/**
 * Session ids come from DSH (`session-<uuid>`); anything path-like is refused.
 *
 * The guard lives here — the lowest module that turns an id into a path — so
 * every caller (engine, storage, HTTP) inherits it. `..`, separators, NUL and
 * control characters can never match the accepted shape.
 */
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u

/**
 * @param {string} sessionId
 * @returns {string}
 */
export function assertSessionId(sessionId) {
  if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId) || sessionId === '.' || sessionId === '..') {
    const error = new Error(`cr-tree: "${String(sessionId)}" is not a valid session id`)
    error.code = 'CR_INVALID_SESSION_ID'
    throw error
  }
  return sessionId
}

/**
 * @param {string} rootDir
 * @param {string} sessionId
 */
export function sessionPaths(rootDir, sessionId) {
  // Validate before any path is built: a caller that forgets to check must not be
  // able to read `sessions/../../etc`.
  assertSessionId(sessionId)
  const dir = join(rootDir, 'sessions', sessionId)
  return {
    dir,
    tree: join(dir, 'tree.json'),
    contextsDir: join(dir, 'contexts'),
    exportsDir: join(dir, 'exports'),
    gitDir: join(dir, 'shadow.git'),
  }
}

/** @param {string} path */
export async function ensureDir(path) {
  await mkdir(path, { recursive: true })
}

/**
 * Read a JSON document.
 * @param {string} path
 * @returns {Promise<unknown | null>} parsed value, or `null` when absent
 */
export async function readJson(path) {
  let text
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    if (error !== null && typeof error === 'object' && error.code === 'ENOENT') return null
    throw error
  }
  return JSON.parse(text)
}

/**
 * Write JSON atomically: the reader either sees the previous document or the
 * complete next one, never a torn file.
 * @param {string} path
 * @param {unknown} value
 */
export async function writeJsonAtomic(path, value) {
  await ensureDir(dirname(path))
  const temporary = `${path}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 10)}`
  try {
    await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
    await rename(temporary, path)
  } catch (error) {
    // Never leave a `.tmp-*` corpse behind when the write or the rename fails.
    await rm(temporary, { force: true }).catch(() => undefined)
    throw error
  }
}

/** @param {string} path */
export async function removeFile(path) {
  await rm(path, { force: true })
}

const locks = new Map()

/** Test seam: how many session locks are currently retained. */
export function lockCount() {
  return locks.size
}

/**
 * Serialize work per storage directory.
 *
 * Snapshots and restores touch the same index and the same `tree.json`; two
 * concurrent operations would interleave `git add` with `git checkout-index`.
 * The chain is process-local, which matches one Host process per profile.
 *
 * @template T
 * @param {string} key
 * @param {() => Promise<T>} operation
 * @returns {Promise<T>}
 */
export function withLock(key, operation) {
  const previous = locks.get(key) ?? Promise.resolve()
  const next = previous.then(operation, operation)
  // Keep the chain alive without leaking the result or an unhandled rejection.
  const tail = next.then(
    () => undefined,
    () => undefined,
  )
  locks.set(key, tail)
  // Drop the entry once nothing else is queued behind it: a long-lived process
  // must not accumulate one settled promise per session forever.
  void tail.then(() => {
    if (locks.get(key) === tail) locks.delete(key)
  })
  return next
}
