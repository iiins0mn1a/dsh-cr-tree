/**
 * Scoped approval answering for parallel-trial children.
 *
 * The host request (`ApprovalRequestEvent`) carries only `agent`, `toolName`,
 * `callId`, `reason`, `displayReason` and a `signal` — **no paths**. So the only
 * trustworthy scope signal is which Agent is asking. This module therefore:
 *
 *   - passes everything through (`next()`) unless the asking Agent is one of our
 *     live trial children, so no other plugin or session is ever affected;
 *   - allows a trial child (`allowed-once`) because its whole purpose is to work
 *     inside an isolated directory;
 *   - still refuses when the request text names an absolute path outside that
 *     child's trial directory — the one escape a text-only payload can reveal.
 *
 * Documented limitation: a shell command whose effect lands outside the trial
 * directory without naming a path is invisible here; that boundary belongs to
 * the sandbox policy, not to the approval gate.
 */

import { basename, dirname, isAbsolute, join, normalize, resolve, sep } from 'node:path'
import { realpathSync } from 'node:fs'

/**
 * Path-looking tokens in free text.
 *
 * Covers UNC paths, Windows drive paths, POSIX absolute paths and a bare `/`.
 * Spaces are kept inside a token until a shell/JSON delimiter, so a path under
 * a directory with spaces is not silently truncated into a different path.
 */
const PATH_TOKEN = /(?:\\\\|\/\/|[A-Za-z]:[\\/]|\/)[^\n\r"'`;,()&|]+/gu
const UNC_PREFIX = /^(?:\\\\|\/\/)/u
const DRIVE_PREFIX = /^[A-Za-z]:[\\/]/u
const BARE_ROOT = /(?:^|[\s"'`=:(])\/(?=$|[\s"'`;,)&|])/u

/**
 * A `..` segment, in any separator style and at any token boundary.
 *
 * `../x`, `..\x`, `a/../b`, and a bare `cd ..` all count: a relative hop cannot
 * be resolved without the tool's cwd, so the policy refuses every form.
 */
const PARENT_SEGMENT = /(?:^|[\s\\/'"`=:(])\.\.(?:[\\/]|$|[\s'"`),;])/u

/**
 * Whether any human-readable field of a request names a parent-directory hop.
 *
 * A relative path cannot be resolved without the tool's cwd, so the policy is
 * blunt on purpose: a `..` segment is refused rather than guessed about.
 * @param {{ reason?: string, displayReason?: Record<string, string> }} req
 * @returns {boolean}
 */
export function hasTraversal(req) {
  const texts = []
  if (typeof req?.reason === 'string') texts.push(req.reason)
  const display = req?.displayReason
  if (display !== null && typeof display === 'object') {
    for (const value of Object.values(display)) {
      if (typeof value === 'string') texts.push(value)
    }
  }
  return texts.some(text => PARENT_SEGMENT.test(text))
}

/**
 * Absolute paths mentioned in a request's human-readable fields.
 * @param {{ reason?: string, displayReason?: Record<string, string> }} req
 * @returns {string[]}
 */
export function pathsInRequest(req) {
  const texts = []
  if (typeof req?.reason === 'string') texts.push(req.reason)
  const display = req?.displayReason
  if (display !== null && typeof display === 'object') {
    for (const value of Object.values(display)) {
      if (typeof value === 'string') texts.push(value)
    }
  }
  const out = new Set()
  for (const text of texts) {
    for (const match of text.matchAll(PATH_TOKEN)) {
      const token = match[0].trim()
      if (token.length > 0) out.add(token)
    }
    if (BARE_ROOT.test(text)) out.add('/')
  }
  return [...out]
}

/**
 * Whether a token names an absolute path on any supported platform.
 *
 * A Windows drive or UNC token is still an escape attempt when it appears on
 * POSIX (and a POSIX root token on Windows): the heuristic is intentionally
 * cross-platform, not only native to the running Host.
 * @param {string} path
 */
function isAbsolutePathToken(path) {
  return isAbsolute(path) || DRIVE_PREFIX.test(path) || UNC_PREFIX.test(path)
}

/**
 * Home-directory and environment-variable references.
 *
 * These expand to locations outside the trial directory, and the request payload
 * carries text only — so a mention is treated as an escape attempt.
 */
const HOME_REFERENCE = /(?:^|[\s"'`=:(])~(?:[\\/]|$)|(?:\$env:[A-Za-z_][A-Za-z0-9_]*|\$\{env:[^}]+\}|\$(?:\{[A-Za-z_][A-Za-z0-9_]*\}|[A-Za-z_][A-Za-z0-9_]*))|%[A-Za-z_][A-Za-z0-9_]*%/iu

/**
 * Whether any human-readable field names a home directory or an env expansion.
 * @param {{ reason?: string, displayReason?: Record<string, string> }} req
 * @returns {boolean}
 */
export function hasHomeReference(req) {
  return textsOf(req).some(text => HOME_REFERENCE.test(text))
}

/** @param {{ reason?: string, displayReason?: Record<string, string> }} req @returns {string[]} */
function textsOf(req) {
  const texts = []
  if (typeof req?.reason === 'string') texts.push(req.reason)
  const display = req?.displayReason
  if (display !== null && typeof display === 'object') {
    for (const value of Object.values(display)) {
      if (typeof value === 'string') texts.push(value)
    }
  }
  return texts
}

/**
 * Resolve a path through symlinks, tolerating the part that does not exist yet.
 *
 * A trial directory is created before the child runs, but a file inside it may
 * not exist; resolving the nearest existing ancestor still catches a symlink or
 * junction that points outside.
 * @param {string} path
 * @returns {string}
 */
function realpathOfNearest(path) {
  let current = resolve(path)
  const tail = []
  for (let depth = 0; depth < 64; depth += 1) {
    try {
      const real = realpathSync.native !== undefined ? realpathSync.native(current) : realpathSync(current)
      return tail.length === 0 ? real : join(real, ...tail.reverse())
    } catch {
      const parent = dirname(current)
      if (parent === current) return resolve(path)
      tail.push(basename(current))
      current = parent
    }
  }
  return resolve(path)
}

/**
 * Whether `candidate` stays inside `root` after normalization **and** symlink
 * resolution.
 *
 * Windows paths are compared case-insensitively: `C:\Temp\T1` and `c:\temp\t1`
 * are the same directory, and a case-sensitive prefix test would refuse a
 * legitimate write inside the trial.
 * @param {string} root
 * @param {string} candidate
 * @returns {boolean}
 */
export function isInside(root, candidate) {
  const fold = value => (process.platform === 'win32' ? value.toLowerCase() : value)
  const base = fold(normalize(realpathOfNearest(root)))
  const target = fold(normalize(realpathOfNearest(candidate)))
  if (target === base) return true
  return target.startsWith(base.endsWith(sep) ? base : `${base}${sep}`)
}

/**
 * @param {object} [options]
 * @param {boolean} [options.autoApprove] explicit opt-in; when false (the
 *   default), every request is passed back to the host's own policy
 * @param {(entry: object) => void} [options.onDecision] diagnostics hook
 */
export function createTrialApprovals({ onDecision, autoApprove = false } = {}) {
  /** @type {Map<string, { trialDir: string, parentSessionId: string, runId: string }>} */
  const active = new Map()

  /**
   * @param {string} childSessionId
   * @param {{ trialDir: string, parentSessionId: string, runId: string }} entry
   */
  function register(childSessionId, entry) {
    active.set(String(childSessionId), entry)
  }

  /** @param {string} childSessionId */
  function release(childSessionId) {
    active.delete(String(childSessionId))
  }

  /**
   * The policy itself, without cordis: `null` means "pass through".
   * @param {{ agent?: { id?: string }, toolName?: string, reason?: string, displayReason?: Record<string, string> }} req
   * @returns {null | 'allowed-once' | 'rejected'}
   */
  function decide(req) {
    const id = String(req?.agent?.id ?? '')
    const entry = active.get(id)
    if (entry === undefined) return null
    // The operator disabled automatic approval for trials: defer to the host.
    if (autoApprove !== true) {
      onDecision?.({ childSessionId: id, toolName: req?.toolName, outcome: 'passthrough', outside: [] })
      return null
    }
    // A relative hop cannot be resolved here, so it is refused outright.
    if (hasTraversal(req) === true) {
      onDecision?.({ childSessionId: id, toolName: req?.toolName, outcome: 'rejected', outside: ['..'] })
      return 'rejected'
    }
    // `~`, `$HOME`, `%USERPROFILE%` … all expand outside the trial directory.
    if (hasHomeReference(req) === true) {
      onDecision?.({ childSessionId: id, toolName: req?.toolName, outcome: 'rejected', outside: ['home'] })
      return 'rejected'
    }
    const outside = pathsInRequest(req).filter((path) => {
      if (UNC_PREFIX.test(path)) return true
      if (!isAbsolutePathToken(path)) return false
      // A drive path cannot be checked against a POSIX trial directory (and
      // vice versa), so treat it as outside rather than silently allowing it.
      if (DRIVE_PREFIX.test(path) && process.platform !== 'win32') return true
      return !isInside(entry.trialDir, path)
    })
    const outcome = outside.length > 0 ? 'rejected' : 'allowed-once'
    onDecision?.({ childSessionId: id, toolName: req?.toolName, outcome, outside })
    return outcome
  }

  /**
   * The waterfall listener: `ctx.on('approval/request', listener)`.
   * @param {any} req
   * @param {() => Promise<any>} next
   */
  async function listener(req, next) {
    const outcome = decide(req)
    if (outcome === null) return next()
    return outcome
  }

  return { active, register, release, decide, listener }
}
