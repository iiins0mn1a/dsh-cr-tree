/**
 * User-level settings that live beside the session trees.
 *
 * Only the fields a user changes from the panel belong here: they must survive a
 * DSH restart and apply to every session, unlike the per-session checkpoint data.
 * The file is small and always written atomically, so a crash can never leave a
 * half-written preference behind.
 */

import { execFile } from 'node:child_process'
import { basename, join } from 'node:path'

import { readJson, writeJsonAtomic } from './dirs.js'

/** @param {string} dataRoot */
export function userConfigPath(dataRoot) {
  return join(dataRoot, 'user-config.json')
}

/**
 * @param {unknown} raw
 * @returns {{ gitBinary: string | null }}
 */
function normalizeUserConfig(raw) {
  if (raw === null || typeof raw !== 'object') return { gitBinary: null }
  const value = raw.gitBinary
  return {
    gitBinary: typeof value === 'string' && value.trim().length > 0 ? value.trim() : null,
  }
}

/**
 * @param {string} dataRoot
 * @returns {Promise<{ gitBinary: string | null }>}
 */
export async function readUserConfig(dataRoot) {
  const raw = await readJson(userConfigPath(dataRoot)).catch(() => null)
  return normalizeUserConfig(raw)
}

/**
 * @param {string} dataRoot
 * @param {{ gitBinary?: string | null }} patch
 * @returns {Promise<{ gitBinary: string | null }>}
 */
export async function writeUserConfig(dataRoot, patch) {
  const current = await readUserConfig(dataRoot)
  const next = normalizeUserConfig({ ...current, ...patch })
  await writeJsonAtomic(userConfigPath(dataRoot), next)
  return next
}

/** @param {string} value @param {string} what */
function refuse(value, what) {
  const error = new Error(`cr-tree: ${what} contains a control character`)
  error.code = 'CR_INVALID_GIT_BINARY'
  return error
}

/**
 * Validate one candidate executable by actually running it.
 *
 * A path in a config file is only a claim; the panel must not accept a typo that
 * would silently break every later snapshot, so the binary has to answer
 * `--version` with a real git banner before it is stored.
 *
 * @param {string} candidate
 * @returns {Promise<{ binary: string, version: string }>}
 */
export function verifyGitBinary(candidate) {
  if (typeof candidate !== 'string' || candidate.trim().length === 0) {
    const error = new Error('cr-tree: the git path must not be empty')
    error.code = 'CR_INVALID_GIT_BINARY'
    return Promise.reject(error)
  }
  if (/[\r\n\0]/u.test(candidate)) return Promise.reject(refuse(candidate, 'the git path'))
  const binary = candidate.trim()
  const name = basename(binary).toLowerCase()
  if (name !== 'git' && name !== 'git.exe') {
    const failure = new Error(`cr-tree: "${binary}" is not a git executable (expected git or git.exe)`)
    failure.code = 'CR_INVALID_GIT_BINARY'
    return Promise.reject(failure)
  }
  return new Promise((resolve, reject) => {
    execFile(
      binary,
      ['--version'],
      { shell: false, windowsHide: true, timeout: 5_000, encoding: 'utf8' },
      (error, stdout) => {
        if (error !== null) {
          const failure = new Error(
            `cr-tree: "${binary}" could not be executed as git (${error.code ?? error.message})`,
          )
          failure.code = 'CR_INVALID_GIT_BINARY'
          reject(failure)
          return
        }
        const line = typeof stdout === 'string' ? stdout.trim().split(/\r?\n/u)[0].trim() : ''
        if (!/^git version\b/iu.test(line)) {
          const failure = new Error(`cr-tree: "${binary}" is not git (--version said "${line.slice(0, 120)}")`)
          failure.code = 'CR_INVALID_GIT_BINARY'
          reject(failure)
          return
        }
        resolve({ binary, version: line })
      },
    )
  })
}
