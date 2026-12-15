/**
 * Host runtime glue: resolve git, resolve the data root, and keep one engine
 * per (session, workspace) pair.
 *
 * Kept separate from `index.js` so the resolution rules can be unit-tested and
 * the plugin entry stays a thin command surface.
 */

import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { gitBinaryCandidates } from './config.js'
import { createEngine } from './engine.js'
import { createGitSnapshot } from './snapshot.js'

/**
 * `DSH_HOME` first, then `~/.dsh` — the same order `@deepseek-ai/dsh-home-paths`
 * uses. Reimplemented locally so a bundle never depends on the resolution of a
 * shipped package.
 * @param {NodeJS.ProcessEnv} [env]
 * @param {() => string} [home]
 * @returns {string}
 */
export function resolveDshHome(env = process.env, home = homedir) {
  const configured = env.DSH_HOME
  if (typeof configured === 'string' && configured.length > 0 && configured !== '~') {
    return configured
  }
  return join(home(), '.dsh')
}

/**
 * @param {string} binary
 * @returns {Promise<string | null>}
 */
export function probeGit(binary) {
  return new Promise(resolve => {
    execFile(
      binary,
      ['--version'],
      { windowsHide: true, encoding: 'utf8', timeout: 15_000 },
      (error, stdout) => {
        if (error !== null) {
          resolve(null)
          return
        }
        resolve(typeof stdout === 'string' && stdout.includes('git version') ? binary : null)
      },
    )
  })
}

/**
 * Find a usable git, preferring the configured path.
 * @param {{ gitBinary: string | null }} config
 * @returns {Promise<string | null>}
 */
export async function resolveGit(config) {
  const candidates = config.gitBinary === null ? gitBinaryCandidates() : [config.gitBinary]
  const tried = []
  for (const candidate of candidates) {
    tried.push(candidate)
    const found = await probeGit(candidate)
    if (found !== null) return found
  }
  const error = new Error(
    'cr-tree needs a system git executable and none answered "--version". '
    + `Tried: ${tried.join(', ')}. `
    + 'Install git (for example `apt install git` or `brew install git`), '
    + 'or set `gitBinary` in the plugin config to its absolute path.',
  )
  error.code = 'CR_GIT_MISSING'
  throw error
}

/**
 * @param {object} options
 * @param {ReturnType<import('./config.js').normalizeConfig>} options.config
 * @param {string} [options.homeDir]
 * @param {string} [options.gitBinary]
 * @param {string | null} [options.userGit] a previously saved user override
 */
export function createRuntime({ config, homeDir, gitBinary, userGit = null }) {
  const dataRoot = config.dataDir ?? join(homeDir ?? resolveDshHome(), 'cr-tree')
  /** @type {Map<string, { engine: object, workspace: string }>} */
  const engines = new Map()
  /** User override from the panel; wins over the plugin config. */
  let override = typeof userGit === 'string' && userGit.length > 0 ? userGit : null
  /** Resolved binary, cached until the override or the config changes. */
  let cachedBinary = typeof gitBinary === 'string' && gitBinary.length > 0 ? gitBinary : null

  return {
    dataRoot,

    /** @returns {string | null} the user override, if one is set. */
    userGitBinary() {
      return override
    },

    /** @returns {string} */
    async gitBinaryOrThrow() {
      if (override !== null) return override
      if (cachedBinary !== null) return cachedBinary
      cachedBinary = await resolveGit(config)
      return cachedBinary
    },

    /**
     * Apply (or clear) the user override and drop every cached engine, so the
     * next snapshot — in the current session too — uses the new executable.
     * @param {string | null} value
     */
    setGitOverride(value) {
      override = typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
      cachedBinary = null
      engines.clear()
      return override
    },

    /**
     * What the panel shows: the effective binary, its version, or why it failed.
     * @returns {Promise<{ resolvedGit: string | null, gitVersion: string | null, gitError: string | null }>}
     */
    async gitStatus() {
      try {
        const binary = await this.gitBinaryOrThrow()
        const version = await new Promise((resolve, reject) => {
          execFile(
            binary,
            ['--version'],
            { shell: false, windowsHide: true, timeout: 5_000, encoding: 'utf8' },
            (error, stdout) => {
              if (error !== null) reject(error)
              else resolve(String(stdout ?? '').trim().split(/\r?\n/u)[0].trim())
            },
          )
        })
        return { resolvedGit: binary, gitVersion: version, gitError: null }
      } catch (error) {
        return {
          resolvedGit: null,
          gitVersion: null,
          gitError: error instanceof Error ? error.message : String(error),
        }
      }
    },

    /**
     * Engine for one session, rebuilt when the session's effective directory
     * changes (the working directory is model-visible mutable state).
     * @param {string} sessionId
     * @param {string} workspace
     */
    async engineFor(sessionId, workspace) {
      const cached = engines.get(sessionId)
      if (cached !== undefined && cached.workspace === workspace) return cached.engine
      const binary = await this.gitBinaryOrThrow()
      const backend = createGitSnapshot({
        binary,
        gitDir: join(dataRoot, 'sessions', sessionId, 'shadow.git'),
        workTree: workspace,
        extraExcludes: config.extraExcludes,
      })
      const engine = createEngine({
        rootDir: dataRoot,
        sessionId,
        workspace,
        backend,
        config,
      })
      engines.set(sessionId, { engine, workspace })
      return engine
    },

    /** Forget a session's cached engine (agent disposal, plugin unload). */
    release(sessionId) {
      engines.delete(sessionId)
    },

    releaseAll() {
      engines.clear()
    },
  }
}
