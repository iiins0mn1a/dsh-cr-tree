/**
 * The DSH session seams the engine does not touch itself.
 *
 * Everything here writes to the live session log or inbox, so it is deliberately
 * thin and defensive: each message is hand-built to the exact shape the
 * factories in `@deepseek-ai/dsh-llm` produce (`{ id, role, content, source }`),
 * which avoids depending on a package this bundle cannot import.
 */

import { randomUUID } from 'node:crypto'

/**
 * Marker used when a restore wants a terse, still-visible note.
 *
 * The v4 validator refuses `developer/message` outside an open turn and step,
 * and a restore happens *between* turns — so the silent form has to be a
 * `user/message` too. `user/message` is the only surface type that may be
 * written at idle with `surfaceOp`; `tool/result` needs an open turn and
 * `system/message` needs the protected head.
 */
export const RESTORE_NOTE_PREFIX = '[cr-tree]'

/**
 * Append the surface replacement that makes the model see an earlier context.
 *
 * Verified against the shipped v4 validator. **The role matters twice over**:
 *
 * - A `developer/message` is *not* a transcript turn for the shipped adapter
 *   (the DeepSeek adapter buffers it into `systemUpdates`).
 * - Worse, v4's replay validator rejects a `developer/message` that does not
 *   match an open turn and step, and a restore always runs at idle — writing one
 *   corrupts the session on the next load (`SessionFormatError`).
 *
 * So both forms are `user/message`: an empty-content developer node was the old
 * "silent" trick, and it is simply illegal here.
 *
 * @param {any} session
 *  * @param {{ startSeq: number, endSeq: number, sourceEventSeqs: number[] }} plan
 * @param {string} text the note written into the transcript
 */
export function appendSurfaceReplacement(session, plan, text) {
  const intent = {
    surfaceOp: { op: 'replace', startSeq: plan.startSeq, endSeq: plan.endSeq },
    sourceEventSeqs: plan.sourceEventSeqs,
  }
  const body = typeof text === 'string' && text.trim().length > 0 ? text : RESTORE_NOTE_PREFIX
  session.append('user/message', {
    id: randomUUID(),
    role: 'user',
    source: { kind: 'cr-tree-restore' },
    content: [{ type: 'text', text: body }],
  }, intent)
}

/**
 * Append a plain, model-visible context note to the tail of the surface.
 *
 * Used by Adopt: a trial's result is real work, so it belongs in the transcript
 * as a `user/message`. It is deliberately *not* an `assistant/message` — that
 * type embeds a provider stream and cannot be synthesized honestly.
 *
 * @param {any} session
 * @param {string} text
 */
export function appendNotice(session, text) {
  session.append('user/message', {
    id: randomUUID(),
    role: 'user',
    source: { kind: 'cr-tree-adopt' },
    content: [{ type: 'text', text }],
  }, { surfaceOp: 'append' })
}

/**
 * Queue a context notice for the next step without waking the agent.
 *
 * `inject` writes a durable `agent/inbox/spliced` record immediately but only
 * reaches the model when a step is admitted — so a `fs_only` restore leaves a
 * pointer to the exported context without starting a turn the user did not ask
 * for.
 *
 * @param {any} agent
 * @param {string} text
 */
export function injectNotice(agent, text) {
  agent.inject({
    id: randomUUID(),
    role: 'user',
    source: { kind: 'cr-tree-reference' },
    content: [{ type: 'text', text }],
  })
}

/**
 * Append a user-visible notice without restating any earlier content.
 * @param {any} session
 * @param {string} text
 */
