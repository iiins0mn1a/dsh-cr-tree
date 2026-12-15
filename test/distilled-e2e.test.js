/**
 * End-to-end projection test for `distilled`.
 *
 * The unit tests prove the text is assembled correctly; this one proves it
 * survives the **real** DSH surface fold and message projection, which is where
 * the earlier bug lived: a `developer/message` is not a transcript turn for the
 * shipped adapter (`dsh-llm-deepseek/src/the session serializer` buffers it into
 * out-of-band `systemUpdates`), so the payload could be reordered or dropped.
 * `distilled` therefore writes a `user/message`, exactly as
 * `dsh-compaction-basic` does for its checkpoint.
 *
 * The library is loaded from the running installation (it cannot be resolved
 * from the workspace); the test is skipped when no installation is reachable.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  buildInsightPrompt,
  composeDistilledMessage,
  fallbackInsights,
  messagesAfter,
  transcript,
} from '../src/distill.js'
import { appendSurfaceReplacement, RESTORE_NOTE_PREFIX } from '../src/session-bridge.js'

import { loadSessionLibrary } from './session-lib.js'

function userEvent(seq, text, source = { kind: 'user' }) {
  return {
    seq,
    type: 'user/message',
    // Every surface-eligible event carries its marker; `append` is the ordinary one.
    surfaceOp: 'append',
    data: { id: `m${seq}`, role: 'user', content: [{ type: 'text', text }], source },
  }
}
function assistantEvent(seq, text) {
  return {
    seq,
    type: 'assistant/message',
    surfaceOp: 'append',
    data: { turn: 1, step: 1, message: { id: `a${seq}`, role: 'assistant', content: [{ type: 'text', text }] } },
  }
}

/** A fake live session: records what the bridge appends. */
function recordingSession(events) {
  const log = [...events]
  return {
    get seq() {
      return log.length
    },
    surface: { nodes: log.map(event => event.seq) },
    snapshotEvents: (from, to) => log.slice(from, to),
    append(type, data, intent) {
      log.push({
        seq: log.length,
        type,
        data,
        surfaceOp: intent?.surfaceOp,
        sourceEventSeqs: intent?.sourceEventSeqs,
      })
    },
    log,
  }
}

const sessionLib = await loadSessionLibrary()
const skip = sessionLib === null
  ? { skip: 'the DSH installation is not reachable (set DSH_INSTALL_DIR)' }
  : false

/**
 * Project a log through the real surface fold.
 * @returns {Promise<string[]>} the model-visible text of each derived message
 */
async function project(log) {
  const { foldSurface, deriveEventMessage } = sessionLib
  const folded = foldSurface(log, [])
  const texts = []
  for (const seq of folded.nodes) {
    const message = deriveEventMessage(log[seq], folded.projectedMessages)
    if (message === null) continue
    texts.push((message.content ?? []).map(block => block.text ?? '').join(''))
  }
  return texts
}

test('the derived transcript replaces the abandoned range and keeps the distilled payload', skip, async () => {
  // A (0..1), then the abandoned branch C (2..3).
  const base = [
    userEvent(0, 'A: the fork point context'),
    assistantEvent(1, 'A: acknowledged'),
    userEvent(2, 'C: try the wrong approach'),
    assistantEvent(3, 'C: wrong approach done'),
  ]
  const session = recordingSession(base)

  const text = '[cr-tree hindsight]\n- C tried the wrong approach'
  appendSurfaceReplacement(session, { startSeq: 2, endSeq: 3, sourceEventSeqs: [2, 3] },
    text,
  )

  const projected = await project(session.log)
  assert.equal(projected.length, 3, 'A survives, the two C messages collapse into one')
  assert.match(projected[0], /A: the fork point/u)
  assert.match(projected[2], /C tried the wrong approach/u)
  assert.equal(
    projected.some(message => message.includes('wrong approach done')),
    false,
    'the abandoned assistant turn is gone',
  )
})

test('a "silent" restore still writes a legal user note, never a developer message', skip, async () => {
  const base = [
    userEvent(0, 'A context'),
    assistantEvent(1, 'A reply'),
    userEvent(2, 'abandoned'),
  ]
  const session = recordingSession(base)
  appendSurfaceReplacement(session, { startSeq: 2, endSeq: 2, sourceEventSeqs: [2] },
    `${RESTORE_NOTE_PREFIX} 已回滚`,
  )
  // v4 rejects a developer/message at idle, so the silent form must be a
  // user/message carrying a terse note instead.
  assert.equal(session.log.at(-1).type, 'user/message')
  assert.equal(session.log.some(event => event.type === 'developer/message'), false)
  const projected = await project(session.log)
  assert.deepEqual(projected, ['A context', 'A reply', '[cr-tree] 已回滚'])
})

test('a cross-branch distilled message carries BOTH the target digest and the hindsight', skip, async () => {
  // One real log: A (0..1), branch B (2..3), the rollback to A (4, shadowing B),
  // then branch C (5..6). The live surface is [0,1,4,5,6].
  const base = [
    userEvent(0, 'A: fork point'),
    assistantEvent(1, 'A: ok'),
    userEvent(2, 'B: TARGET-BRANCH-MARKER what we did'),
    assistantEvent(3, 'B: TARGET-BRANCH-REPLY'),
    {
      seq: 4,
      type: 'developer/message',
      surfaceOp: { op: 'replace', startSeq: 2, endSeq: 3 },
      sourceEventSeqs: [2, 3],
      data: { turn: 1, step: 1, message: { id: 'd4', role: 'developer', content: [] } },
    },
    userEvent(5, 'C: ABANDONED-MARKER the wrong path'),
    assistantEvent(6, 'C: ABANDONED-REPLY'),
  ]

  // B's own context snapshot, taken while its branch was live.
  const targetSnapshot = { surfaceNodes: [0, 1, 2, 3], events: base.slice(0, 4) }
  // The live surface at the moment of the distilled jump.
  const currentSnapshot = { surfaceNodes: [0, 1, 4, 5, 6], events: base }

  const abandoned = messagesAfter(currentSnapshot, 1)
  const targetBranch = messagesAfter(targetSnapshot, 1)
  assert.equal(abandoned.length, 2, 'C increments were captured')
  assert.equal(targetBranch.length, 2, 'B increments were captured from its snapshot')

  const insights = fallbackInsights({ abandoned, crossBranch: true })
  const text = composeDistilledMessage({
    crossBranch: true,
    nodeId: 'n_b',
    targetLabel: 'B',
    anchorId: 'n_a',
    insights,
    targetDigest: transcript(targetBranch, { maxChars: 2000, maxMessages: 12 }),
    degraded: true,
  })

  // The replacement covers (A, tail] on the live surface.
  const session = recordingSession(base)
  appendSurfaceReplacement(session, { startSeq: 4, endSeq: 6, sourceEventSeqs: [4, 5, 6] },
    text,
  )

  const projected = await project(session.log)
  assert.equal(projected.length, 3, 'only A survives plus the single distilled turn')
  const joined = projected.join('\n---\n')
  assert.match(joined, /TARGET-BRANCH-MARKER/u, 'the model sees what the target branch did')
  assert.match(joined, /ABANDONED-MARKER/u, 'the model sees what was learned on the abandoned branch')
  assert.match(joined, /ABANDONED-REPLY/u, 'the abandoned reply is quoted as a lesson')
  // …but it is quoted, not replayed: the only message carrying it is the distilled one.
  assert.equal(
    projected.filter(message => message.includes('ABANDONED-REPLY')).length,
    1,
    'the abandoned turn is not restored as its own message',
  )
  assert.match(projected[2], /cr-tree hindsight/u, 'the payload occupies the replacement position')
})

test('the prompt handed to the model carries both transcripts', skip, async () => {
  const { prompt, system } = buildInsightPrompt({
    crossBranch: true,
    abandonedTranscript: 'User: C: ABANDONED-MARKER',
    targetTranscript: 'User: B: TARGET-BRANCH-MARKER',
    targetLabel: 'B',
  })
  assert.match(system, /3 to 5 bullets/u)
  assert.match(prompt, /ABANDONED-MARKER/u)
  assert.match(prompt, /TARGET-BRANCH-MARKER/u)
})
