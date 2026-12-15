/**
 * The shadow Git snapshot backend.
 *
 * The workspace's own `.git` is never read, written, or referenced: the shadow
 * repository lives in the plugin's metadata directory and reaches the workspace
 * only through `GIT_DIR` + `GIT_WORK_TREE`.
 *
 * Exclusion strategy (this is what keeps restore safe):
 *   `.git/`, `.git`, and the plugin's own shadow repo (when `dataDir` happens to
 *   sit inside the workspace) are written into the shadow repo's `info/exclude`.
 *   Git then treats them as ignored, so
 *     - `git add -A` never records them, and
 *     - `git clean -fd` (which never takes `-x`) never deletes them.
 */

import { execFile } from 'node:child_process'
import { stat, unlink, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'

import { ensureDir } from './dirs.js'
import { composeExcludes, normalizeExcludes, renderExcludeFile } from './excludes.js'
import { forcedConfig, runGit } from './git-exec.js'

/**
 * @typedef {object} SnapshotCapture
 * @property {string} treeSha  git tree id; doubles as the dirty-check fingerprint
 * @property {number} files    number of recorded paths
 */

/**
 * @param {object} options
 * @param {string} options.binary   resolved git executable
 * @param {string} options.gitDir   shadow repository directory
 * @param {string} options.workTree workspace being snapshotted
 * @param {readonly string[]} [options.extraExcludes]
 */
export function createGitSnapshot({ binary, gitDir, workTree, extraExcludes = [] }) {
  const location = { gitDir, workTree }

  /** Run git without GIT_DIR/GIT_WORK_TREE, for `init` and version probing. */
  const runPlain = (args) =>
    new Promise((resolve, reject) => {
      execFile(
        binary,
        args,
        {
          cwd: workTree,
          env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_PAGER: 'cat', LC_ALL: 'C' },
          windowsHide: true,
          encoding: 'utf8',
          maxBuffer: 32 * 1024 * 1024,
        },
        (error, stdout, stderr) => {
          if (error !== null) {
            reject(new Error(`git ${args.join(' ')} failed: ${(stderr || error.message).trim()}`))
            return
          }
          resolve(stdout.replace(/\r\n/gu, '\n').trim())
        },
      )
    })

  /**
   * Rewrite `info/exclude`.
   *
   * The set is generated, never merged: the caller passes the complete list
   * (built-ins included through {@link renderExcludeFile}), so a removed path
   * really disappears and a new one takes effect on the next call. This is what
   * makes `extraExcludes` hot-reloadable.
   *
   * @param {readonly string[]} [patterns] absolute ignore patterns such as `/results`
   */
  async function writeExcludes(patterns = normalizeExcludes(extraExcludes)) {
    await ensureDir(join(gitDir, 'info'))
    await writeFile(join(gitDir, 'info', 'exclude'), renderExcludeFile(composeExcludes(selfPatterns(), patterns)), 'utf8')
  }

  /**
   * The plugin's own files when the data root lives inside the workspace: its
   * shadow repository, the session tree document, and context snapshots. Without
   * these the next capture would swallow its own object database or metadata.
   * @returns {string[]}
   */
  function selfPatterns() {
    const patterns = []
    const add = (absolute) => {
      const rel = relative(workTree, absolute)
      if (rel.length === 0 || rel.startsWith('..') || isAbsolute(rel)) return
      // gitignore patterns are always POSIX, whatever the host separator is.
      patterns.push(`/${rel.split(sep).join('/')}`)
    }
    add(gitDir)
    const sessionDir = dirname(gitDir)
    add(join(sessionDir, 'tree.json'))
    add(join(sessionDir, 'contexts'))
    return patterns
  }

  /**
   * Delete a shadow-repo index lock left behind by an interrupted git.
   *
   * Only a lock older than `ageMs` is removed: a live git from another process
   * holds its lock for milliseconds, so an old one is provably abandoned. The
   * engine calls this under its per-session serial lock, so two snapshots of the
   * same session can never race here.
   *
   * @param {{ ageMs?: number }} [options]
   * @returns {Promise<boolean>} whether a stale lock was removed
   */
  async function clearStaleLock({ ageMs = 60_000 } = {}) {
    const lock = join(gitDir, 'index.lock')
    let info
    try {
      info = await stat(lock)
    } catch {
      return false
    }
    // A forced clear (ageMs <= 0) must not depend on the filesystem clock:
    // Windows can report an mtime a fraction of a millisecond ahead of
    // Date.now(), which made `Date.now() - mtimeMs < 0` skip the unlink.
    if (ageMs > 0 && Date.now() - info.mtimeMs < ageMs) return false
    try {
      await unlink(lock)
      return true
    } catch {
      return false
    }
  }

  return {
    location,

    /** Resolved git executable, for read-only probes of nested repositories. */
    binary,

    /** Rewrite `info/exclude` with a complete (already normalized) pattern set. */
    writeExcludes,

    /** Remove an index lock older than `ageMs`; returns whether it was removed. */
    clearStaleLock,

    /** Create the repository if absent and (re)apply the platform-safe config. */
    async ensureRepository() {
      await ensureDir(gitDir)
      const head = await runPlain(['--git-dir', gitDir, 'rev-parse', '--git-dir']).catch(() => null)
      if (head === null) await runPlain(['init', '--bare', '--quiet', gitDir])

      // A bare repository refuses work-tree operations; GIT_WORK_TREE supplies
      // the tree at call time, so the repo itself must not claim to be bare.
      await runGit(binary, location, ['config', 'core.bare', 'false'])
      await runGit(binary, location, ['config', 'user.name', 'dsh-cr-tree'])
      await runGit(binary, location, ['config', 'user.email', 'cr-tree@localhost'])
      // `core.fileMode=false` here would drop the executable bit on POSIX, so the
      // Windows-only keys come from the same platform branch every git call uses.
      for (const entry of forcedConfig()) {
        const [key, value] = entry.split('=')
        await runGit(binary, location, ['config', key, value])
      }
      await writeExcludes()
    },

    /**
     * Record the current workspace and return its tree id.
     * Ignored files are never added, so `.env`, `.git/` and every configured
     * exclusion stay out of snapshots.
     * @param {{ signal?: AbortSignal, excludes?: readonly string[] }} [options]
     * @returns {Promise<SnapshotCapture>}
     */
    async capture(options = {}) {
      // The exclusion set is refreshed per capture, which is what makes a
      // configuration change take effect without re-initializing the session.
      if (Array.isArray(options.excludes)) await writeExcludes(options.excludes)
      const gitOptions = { signal: options.signal }
      await runGit(binary, location, ['add', '--all', '--', '.'], gitOptions)
      const treeSha = await runGit(binary, location, ['write-tree'], gitOptions)
      const listing = await runGit(binary, location, ['ls-tree', '-r', '--name-only', treeSha], gitOptions)
      const files = listing.length === 0 ? 0 : listing.split('\n').length
      return { treeSha, files }
    },

    /**
     * Pin a captured tree under a stable ref so git never prunes it.
     * @param {string} treeSha
     * @param {string} nodeId
     * @param {string} message
     * @param {{ signal?: AbortSignal }} [options]
     * @returns {Promise<string>} commit id
     */
    async pin(treeSha, nodeId, message, options = {}) {
      const commitSha = await runGit(binary, location, ['commit-tree', treeSha, '-m', message], options)
      await runGit(binary, location, ['update-ref', `refs/cr/${nodeId}`, commitSha], options)
      return commitSha
    },

    /**
     * Resolve a node's fs reference to the tree it holds.
     * @param {string} ref commit id or `refs/cr/<nodeId>`
     * @param {{ signal?: AbortSignal }} [options]
     * @returns {Promise<string>}
     */
    async treeOf(ref, options = {}) {
      return runGit(binary, location, ['rev-parse', `${ref}^{tree}`], options)
    },

    /**
     * Make the workspace byte-identical to `ref`.
     *
     * Order matters: stage the target tree, force every index entry onto disk,
     * then delete what the target does not contain. `clean` is called without
     * `-x` on purpose — ignored paths (`.git/`, `.env`, configured exclusions)
     * must survive.
     *
     * The exclusion set is written *before* `clean` runs, because the ignore
     * stack is read from the working tree, and `checkout-index` has just
     * replaced it with the target node's older `.gitignore`. Writing the union
     * first is what keeps a later-protected directory from being deleted.
     *
     * @param {string} ref
     * @param {{ signal?: AbortSignal, excludes?: readonly string[] }} [options]
     */
    async restore(ref, options = {}) {
      if (Array.isArray(options.excludes)) await writeExcludes(options.excludes)
      const gitOptions = { signal: options.signal }
      await runGit(binary, location, ['read-tree', ref], gitOptions)
      await runGit(binary, location, ['checkout-index', '-a', '-f'], gitOptions)
      await runGit(binary, location, ['clean', '-f', '-d'], gitOptions)
    },

    /**
     * Node ids that currently own a pinning ref.
     * @returns {Promise<string[]>}
     */
    async listPinnedRefs() {
      const output = await runGit(binary, location, ['for-each-ref', '--format=%(refname)', 'refs/cr/'])
      if (output.length === 0) return []
      return output
        .split('\n')
        .map(line => line.trim())
        .filter(line => line.startsWith('refs/cr/'))
        .map(line => line.slice('refs/cr/'.length))
    },

    /**
     * Drop a node's pin so git can eventually prune its objects.
     * @param {string} nodeId
     */
    async removePin(nodeId) {
      await runGit(binary, location, ['update-ref', '-d', `refs/cr/${nodeId}`])
    },

    /**
     * Name-status diff between two captured trees.
     *
     * `-z` keeps paths with spaces intact; `--no-renames` keeps the status set to
     * A/M/D so the inspector's three badges are exhaustive.
     *
     * @param {string} fromTree
     * @param {string} toTree
     * @param {{ signal?: AbortSignal }} [options]
     * @returns {Promise<string>} raw NUL-separated output
     */
    async diffTrees(fromTree, toTree, options = {}) {
      return runGit(binary, location, ['diff', '--name-status', '-z', '--no-renames', fromTree, toTree], options)
    },

    /**
     * Unified diff of one path between two trees.
     * @param {string} fromTree
     * @param {string} toTree
     * @param {string} path
     * @param {{ signal?: AbortSignal, contextLines?: number }} [options]
     * @returns {Promise<string>}
     */
    async diffFileText(fromTree, toTree, path, options = {}) {
      const unified = `--unified=${options.contextLines ?? 3}`
      return runGit(
        binary,
        location,
        ['diff', '--no-color', '--no-ext-diff', '--no-renames', unified, fromTree, toTree, '--', path],
        { signal: options.signal },
      )
    },
  }
}
