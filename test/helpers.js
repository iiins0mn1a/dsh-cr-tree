/**
 * Shared test fixtures. No DSH process is required: the session is a duck-typed
 * object exposing exactly the four members `context.js` reads.
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { probeGit } from '../src/runtime.js'
import { gitBinaryCandidates } from '../src/config.js'

/** Test scratch space lives inside the workspace so the file sandbox allows it. */
export const TEST_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '.test-tmp')

/**
 * @param {string} name
 * @returns {Promise<{ dir: string, cleanup: () => Promise<void> }>}
 */
export async function scratch(name) {
  const dir = await mkdtemp(join(TEST_ROOT, `${name}-`))
  return { dir, cleanup: () => rm(dir, { recursive: true, force: true }) }
}

/**
 * Resolve the git executable the same way the plugin does, once per process.
 * @returns {Promise<string>}
 */
let cachedGit
export async function gitForTest() {
  if (cachedGit !== undefined) return cachedGit
  for (const candidate of gitBinaryCandidates()) {
    if ((await probeGit(candidate)) !== null) {
      cachedGit = candidate
      return candidate
    }
  }
  throw new Error('these tests need a system git; none of the candidates answered --version')
}

/**
 * @typedef {{ role: 'user' | 'assistant', text: string }} Turn
 */

/**
 * Build a session-shaped object from a plain conversation.
 *
 * @param {Turn[]} turns
 * @param {{ id?: string }} [options]
 */
export function makeSession(turns, options = {}) {
  /** @type {any[]} */
  const events = []
  for (const turn of turns) {
    const seq = events.length
    if (turn.role === 'user') {
      events.push({
        seq,
        type: 'user/message',
        data: { role: 'user', content: [{ type: 'text', text: turn.text }], source: { kind: 'user' } },
      })
    } else {
      events.push({
        seq,
        type: 'assistant/message',
        data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: turn.text }] } },
      })
    }
  }
  const session = {
    id: options.id ?? 'session-test',
    header: { version: 1, id: options.id ?? 'session-test', createdAt: 1700000000000, cwd: '/ws' },
    inheritedEventCount: 0,
    seq: events.length,
    surface: { nodes: events.map(event => event.seq) },
    events,
    snapshotEvents(from, to) {
      return events.slice(from, to)
    },
  }
  return session
}

/**
 * Replace a session's surface with an explicit node list, simulating an earlier
 * shadow replacement.
 * @param {ReturnType<typeof makeSession>} session
 * @param {number[]} nodes
 */
export function setSurface(session, nodes) {
  session.surface = { nodes }
  return session
}
