/**
 * Read-only detection of nested git roots (submodules and embedded repos).
 *
 * This module never writes anything: it reads `.gitmodules`, scans a few
 * directory levels, and runs `git --no-optional-locks -C <root>` for HEAD and
 * status. `--no-optional-locks` keeps git from refreshing the submodule's own
 * index, so a probe cannot dirty the repository it inspects.
 *
 * A nested root is reported even when its git never answers: `head` and `dirty`
 * become null, and the snapshot continues. Losing the detail is acceptable;
 * losing the snapshot is not.
 */

import { execFile } from 'node:child_process'
import { readdir, readFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

/** Directories that never hold a submodule worth reporting. */
const SKIP_NAMES = new Set(['node_modules', '.hg', '.svn', 'dist', 'build', 'target'])

/** Hard caps, so one pathological workspace cannot stall a turn. */
const MAX_ROOTS = 24
const MAX_DEPTH_DEFAULT = 3
const PROBE_TIMEOUT_DEFAULT = 1500

/**
 * @typedef {object} SubmoduleState
 * @property {string} path      workspace-relative POSIX path
 * @property {string | null} head  the nested repository's HEAD, when readable
 * @property {boolean | null} dirty  uncommitted work inside it, when readable
 */

/**
 * @param {object} options
 * @param {string} options.workspace absolute workspace root
 * @param {readonly string[]} [options.excludes] normalized patterns to skip
 * @param {string} [options.binary] git executable
 * @param {number} [options.maxDepth]
 * @param {number} [options.timeoutMs]
 * @returns {Promise<SubmoduleState[]>} sorted by path
 */
export async function detectSubmodules({
  workspace,
  excludes = [],
  binary = 'git',
  maxDepth = MAX_DEPTH_DEFAULT,
  timeoutMs = PROBE_TIMEOUT_DEFAULT,
} = {}) {
  if (typeof workspace !== 'string' || workspace.length === 0) return []

  const skip = new Set()
  for (const pattern of excludes) {
    const clean = String(pattern).replace(/^\/+/u, '').replace(/\/+$/u, '')
    if (clean.length > 0) skip.add(clean)
  }

  const roots = new Set()
  for (const declared of await declaredPaths(workspace)) roots.add(declared)
  await scanForNestedRoots(workspace, '', 0, maxDepth, skip, roots)
  if (roots.size === 0) return []

  const ordered = [...roots].filter(path => path.length > 0).sort().slice(0, MAX_ROOTS)
  const out = []
  for (const path of ordered) {
    const absolute = join(workspace, ...path.split('/'))
    const [head, status] = await Promise.all([
      gitProbe(binary, ['rev-parse', 'HEAD'], absolute, timeoutMs),
      gitProbe(binary, ['status', '--porcelain'], absolute, timeoutMs),
    ])
    out.push({
      path,
      head: head === null || head.length === 0 ? null : head,
      dirty: status === null ? null : status.length > 0,
    })
  }
  return out
}

/**
 * Paths declared by `.gitmodules`.
 * @param {string} workspace
 * @returns {Promise<string[]>}
 */
async function declaredPaths(workspace) {
  let text
  try {
    text = await readFile(join(workspace, '.gitmodules'), 'utf8')
  } catch {
    return []
  }
  const out = []
  for (const line of text.split(/\r?\n/u)) {
    const match = /^\s*path\s*=\s*(.+)$/u.exec(line)
    if (match === null) continue
    const value = match[1].trim().replace(/\\/gu, '/').replace(/^\.\//u, '').replace(/\/+$/u, '')
    if (value.length === 0) continue
    // `.gitmodules` is repository-controlled input: a `path = ../../outside`
    // entry must never become a probe directory outside the workspace.
    if (value.startsWith('/') || /^[A-Za-z]:/u.test(value)) continue
    if (value.split('/').some(part => part.length === 0 || part === '.' || part === '..')) continue
    const absolute = resolve(workspace, ...value.split('/'))
    const rel = relative(workspace, absolute)
    if (rel.length === 0 || rel.startsWith('..') || isAbsolute(rel)) continue
    out.push(value)
  }
  return out
}

/**
 * Breadth-limited scan for directories that own a `.git` entry.
 * @param {string} root workspace root
 * @param {string} relative current POSIX-relative directory ('' at the root)
 * @param {number} depth
 * @param {number} maxDepth
 * @param {Set<string>} skip excluded workspace-relative paths
 * @param {Set<string>} roots collected roots
 */
async function scanForNestedRoots(root, relative, depth, maxDepth, skip, roots) {
  if (depth > maxDepth) return
  let entries
  try {
    entries = await readdir(join(root, remainder(relative)), { withFileTypes: true })
  } catch {
    return
  }
  if (entries.some(entry => entry.name === '.git') && relative.length > 0) {
    roots.add(relative)
    return
  }
  if (depth === maxDepth) return
  for (const entry of entries) {
    if (entry.isDirectory() !== true) continue
    if (SKIP_NAMES.has(entry.name)) continue
    const child = relative.length === 0 ? entry.name : `${relative}/${entry.name}`
    if (skip.has(child)) continue
    await scanForNestedRoots(root, child, depth + 1, maxDepth, skip, roots)
  }
}

/** @param {string} relative */
function remainder(relative) {
  return relative.length === 0 ? '' : relative.split('/').join(sep)
}

/**
 * Run one read-only git command in a nested root.
 * @param {string} binary
 * @param {string[]} args
 * @param {string} cwd
 * @param {number} timeoutMs
 * @returns {Promise<string | null>} trimmed stdout, or null when git failed or timed out
 */
function gitProbe(binary, args, cwd, timeoutMs) {
  return new Promise(resolve => {
    execFile(
      binary,
      ['--no-optional-locks', '-C', cwd, ...args],
      { cwd, timeout: timeoutMs, windowsHide: true, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 },
      (error, stdout) => {
        resolve(error === null ? String(stdout).trim() : null)
      },
    )
  })
}
