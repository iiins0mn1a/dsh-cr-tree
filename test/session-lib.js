/**
 * Load the installed DSH's real surface-fold helpers.
 *
 * DSH 0.3 moved `foldSurface` from `@deepseek-ai/dsh-session` to
 * `@deepseek-ai/dsh-session-store`; `deriveEventMessage` stayed in `dsh-session`.
 * Accept both layouts so the e2e tests run against an old or a new host.
 */
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Promise<{ foldSurface: Function, deriveEventMessage: Function } | null>}
 */
export async function loadSessionLibrary(env = process.env) {
  const install = env.DSH_INSTALL_DIR
  if (typeof install !== 'string' || install.length === 0) return null
  const requireFromInstall = createRequire(join(install, 'package.json'))
  const load = async (id) => {
    try {
      return await import(pathToFileURL(requireFromInstall.resolve(id)).href)
    } catch {
      return null
    }
  }
  const store = await load('@deepseek-ai/dsh-session-store')
  const session = await load('@deepseek-ai/dsh-session')
  const foldSurface = store?.foldSurface ?? session?.foldSurface
  const deriveEventMessage = session?.deriveEventMessage ?? store?.deriveEventMessage
  if (typeof foldSurface !== 'function' || typeof deriveEventMessage !== 'function') return null
  return { foldSurface, deriveEventMessage }
}
