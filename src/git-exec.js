/**
 * Git invocation for the shadow repository.
 *
 * Two rules from the design notes ("Windows + Shadow Git") are enforced
 * here rather than at every call site:
 *
 * 1. Every invocation passes argv as an array through `execFile` — never a
 *    shell string — and passes `GIT_DIR` / `GIT_WORK_TREE` through an explicit
 *    `env`, so Windows paths with spaces, quotes, or trailing separators cannot
 *    be mis-split.
 * 2. Every invocation re-declares the line-ending and path-quoting settings
 *    with `-c`, so a hostile or inherited global/system git config cannot change
 *    how a snapshot is recorded.
 */

import { execFile } from 'node:child_process'

/**
 * Config overrides applied to every call, in addition to the repo's own config.
 *
 * Only the portable ones are unconditional. `core.fileMode=false` and
 * `core.symlinks=false` would erase Linux's executable bit and symlink handling,
 * so they are scoped to Windows — on POSIX the snapshot must preserve `+x`
 * exactly as the workspace has it.
 */
const PORTABLE_CONFIG = Object.freeze([
  'core.autocrlf=false',
  'core.safecrlf=false',
  'core.quotepath=false',
  'core.fsmonitor=false',
])

const WINDOWS_CONFIG = Object.freeze([
  'core.longpaths=true',
  'core.fileMode=false',
  'core.symlinks=false',
])

/** @param {string} [platform] Node's `process.platform` @returns {string[]} */
export function forcedConfig(platform = process.platform) {
  return platform === 'win32' ? [...PORTABLE_CONFIG, ...WINDOWS_CONFIG] : [...PORTABLE_CONFIG]
}

/** Config overrides for the running platform. */
const FORCED_CONFIG = Object.freeze(forcedConfig())

const DEFAULT_MAX_BUFFER = 32 * 1024 * 1024

/**
 * @typedef {object} GitLocation
 * @property {string} gitDir   absolute path of the shadow repository (GIT_DIR)
 * @property {string} workTree absolute path of the workspace being snapshotted
 */

/**
 * Run one git command against a shadow repository.
 *
 * Rejects with an error carrying `args`, `stderr`, and `exitCode` so a failed
 * restore reports what actually ran.
 *
 * @param {string} binary resolved git executable
 * @param {GitLocation} location
 * @param {string[]} args
 * @param {{ signal?: AbortSignal, maxBuffer?: number }} [options]
 * @returns {Promise<string>} trimmed stdout
 */
export function runGit(binary, location, args, options = {}) {
  const argv = []
  for (const entry of FORCED_CONFIG) argv.push('-c', entry)
  argv.push(...args)

  const env = {
    ...process.env,
    GIT_DIR: location.gitDir,
    GIT_WORK_TREE: location.workTree,
    // Never block a snapshot on an interactive credential prompt.
    GIT_TERMINAL_PROMPT: '0',
    // Deterministic output regardless of the calling terminal.
    GIT_PAGER: 'cat',
    LC_ALL: 'C',
    // Per-call overrides (the parallel trials run on a private GIT_INDEX_FILE so
    // a trial capture never touches the shadow repository's main index).
    ...(options.env ?? {}),
  }

  return new Promise((resolve, reject) => {
    execFile(
      binary,
      argv,
      {
        cwd: location.workTree,
        env,
        windowsHide: true,
        maxBuffer: options.maxBuffer ?? DEFAULT_MAX_BUFFER,
        signal: options.signal,
        encoding: 'utf8',
      },
      (error, stdout, stderr) => {
        if (error !== null) {
          const failure = new Error(
            `git ${args.join(' ')} failed: ${(stderr || error.message).trim()}`,
          )
          failure.args = ['git', ...argv]
          failure.stderr = stderr
          failure.exitCode = typeof error.code === 'number' ? error.code : null
          reject(failure)
          return
        }
        resolve(stdout.replace(/\r\n/gu, '\n').trim())
      },
    )
  })
}

