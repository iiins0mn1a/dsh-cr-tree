/**
 * Configuration defaults and normalization for dsh-cr-tree.
 *
 * Kept free of DSH imports so the engine and its unit tests can load it under a
 * plain Node process. `index.js` owns the Schemastery schema and calls
 * {@link normalizeConfig} on the validated row.
 */

/** @typedef {'init'|'manual'|'timer'|'auto_backup'|'pre_turn_temp'} NodeTrigger */

/**
 * Candidate git artifacts tried in order when `gitBinary` is unset.
 *
 * DSH is often started before the shell PATH learns about a freshly installed
 * Git, so an explicit absolute path list is more reliable than `git` alone. The
 * list is platform-specific: POSIX installs put git on PATH or in a handful of
 * fixed prefixes, while Windows commonly installs outside PATH.
 */
const WINDOWS_GIT_CANDIDATES = Object.freeze([
  'git',
  ...(process.env.LOCALAPPDATA
    ? [`${process.env.LOCALAPPDATA}\\Programs\\Git\\cmd\\git.exe`]
    : []),
  'C:\\Program Files\\Git\\cmd\\git.exe',
  'C:\\Program Files (x86)\\Git\\cmd\\git.exe',
])

const POSIX_GIT_CANDIDATES = Object.freeze([
  'git',
  '/usr/bin/git',
  '/usr/local/bin/git',
  '/opt/homebrew/bin/git',
  '/opt/local/bin/git',
])

/**
 * @param {string} [platform] Node's `process.platform`
 * @returns {readonly string[]}
 */
export function gitBinaryCandidates(platform = process.platform) {
  return platform === 'win32' ? WINDOWS_GIT_CANDIDATES : POSIX_GIT_CANDIDATES
}

export const DEFAULT_CONFIG = Object.freeze({
  /** Absolute data root. `null` means `<DSH_HOME>/cr-tree`. */
  dataDir: null,
  /** Explicit git executable. `null` probes {@link gitBinaryCandidates}. */
  gitBinary: null,
  autoSave: Object.freeze({
    enabled: true,
    intervalMinutes: 30,
  }),
  preTurn: Object.freeze({
    enabled: true,
    keepTemps: 5,
    maxMs: 8000,
  }),
  restore: Object.freeze({
    autoBackup: true,
  }),
  parallel: Object.freeze({
    /** Automatically answer trial-child approval requests inside their trialDir. */
    autoApprove: true,
  }),
  /** Paths that must survive every rollback. */
  extraExcludes: Object.freeze([]),
  protect: Object.freeze({
    /** Keep live nested git roots out of `clean -fd` and report them per node. */
    submodules: true,
  }),
})

function asPositiveInt(value, fallback) {
  const number = Number(value)
  return Number.isSafeInteger(number) && number > 0 ? number : fallback
}

function asBool(value, fallback) {
  return typeof value === 'boolean' ? value : fallback
}

/**
 * Merge a raw loader config over the defaults.
 *
 * Accepts partial or missing input: a row inserted by another bundle, or an
 * older patch that predates a field, must not fail the plugin.
 *
 * @param {Record<string, unknown> | undefined} raw
 * @returns {typeof DEFAULT_CONFIG}
 */
export function normalizeConfig(raw) {
  const input = raw ?? {}
  const autoSave = input.autoSave ?? {}
  const preTurn = input.preTurn ?? {}
  const parallel = input.parallel ?? {}
  const restore = input.restore ?? {}

  return {
    dataDir: typeof input.dataDir === 'string' && input.dataDir.length > 0 ? input.dataDir : null,
    gitBinary: typeof input.gitBinary === 'string' && input.gitBinary.length > 0 ? input.gitBinary : null,
    autoSave: {
      enabled: asBool(autoSave.enabled, DEFAULT_CONFIG.autoSave.enabled),
      intervalMinutes: asPositiveInt(autoSave.intervalMinutes, DEFAULT_CONFIG.autoSave.intervalMinutes),
    },
    preTurn: {
      enabled: asBool(preTurn.enabled, DEFAULT_CONFIG.preTurn.enabled),
      keepTemps: asPositiveInt(preTurn.keepTemps, DEFAULT_CONFIG.preTurn.keepTemps),
      maxMs: asPositiveInt(preTurn.maxMs, DEFAULT_CONFIG.preTurn.maxMs),
    },
    restore: {
      autoBackup: asBool(restore.autoBackup, DEFAULT_CONFIG.restore.autoBackup),
    },
    parallel: {
      autoApprove: asBool(parallel.autoApprove, DEFAULT_CONFIG.parallel.autoApprove),
    },
    extraExcludes: Array.isArray(input.extraExcludes)
      ? input.extraExcludes.filter(item => typeof item === 'string' && item.length > 0)
      : [],
    protect: {
      submodules: asBool(input.protect?.submodules, DEFAULT_CONFIG.protect.submodules),
    },
  }
}

