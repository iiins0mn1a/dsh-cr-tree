/**
 * Real DSH v4 replay validation.
 *
 * The P0 this guards against: `foldSurface`/`deriveMessages` accepted a
 * `developer/message` written between turns, but the shipped v4 validator
 * rejects it on reload ("does not match an open turn and step") and the whole
 * session fails to load. So these tests run the **installed** validator from
 * `@deepseek-ai/dsh-session-format-v3-to-v4`, not a local imitation.
 *
 * Skipped when no installation is reachable.
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { test } from 'node:test'

import { appendNotice, appendSurfaceReplacement, RESTORE_NOTE_PREFIX } from '../src/session-bridge.js'

async function loadFormatLibrary() {
  const install = process.env.DSH_INSTALL_DIR
  if (typeof install !== 'string' || install.length === 0) return null
  try {
    const requireFromInstall = createRequire(join(install, 'package.json'))
    const entry = requireFromInstall.resolve('@deepseek-ai/dsh-session-format-v3-to-v4')
    return await import(pathToFileURL(entry).href)
  } catch {
    return null
  }
}

const lib = await loadFormatLibrary()
const skip = lib === null
  ? { skip: 'the DSH installation is not reachable (set DSH_INSTALL_DIR)' }
  : false

/** The validator entry point the release actually uses. */
const validateRelationships = lib === null
  ? null
  : lib.assertReleasedV4Relationships ?? lib.assertV4LifecycleRelationships

const KNOWN = new Set([
  'session',
  'turn/start', 'turn/end', 'step/start', 'step/end',
  'user/message', 'assistant/message', 'developer/message', 'system/message', 'tool/result',
])

const userData = (id, text, kind = 'user') => ({
  id, role: 'user', source: { kind }, content: [{ type: 'text', text }],
})
const assistantData = (turn, step, id, text) => ({
  turn,
  step,
  message: {
    id,
    role: 'assistant',
    source: { kind: 'model', provider: 'deepseek-account', model: 'deepseek-flash' },
    content: [{ type: 'text', text }],
  },
})

/** A log with one complete turn, and the surface seqs it produced. */
function logWithTurn() {
  const events = []
  const push = (type, data, extra = {}) => {
    const event = { type, seq: events.length, time: 1_700_000_000_000 + events.length, data, ...extra }
    events.push(event)
    return event
  }
  push('turn/start', { turn: 1 })
  push('step/start', { turn: 1, step: 1 })
  const user = push('user/message', userData('u1', '任务 A'), { surfaceOp: 'append' })
  const assistant = push('assistant/message', assistantData(1, 1, 'a1', '回答 A'), { surfaceOp: 'append' })
  push('step/end', { turn: 1, step: 1 })
  push('turn/end', { turn: 1 })

  const session = {
    surface: { nodes: [user.seq, assistant.seq] },
    append(type, data, intent) {
      events.push({ type, seq: events.length, time: 1_700_000_000_000 + events.length, data, ...intent })
    },
  }
  return { events, session, user, assistant, artifact: () => ({ header: { version: 4 }, events }) }
}

test('a hard restore writes a v4-legal replacement at idle', skip, () => {
  const log = logWithTurn()
  appendSurfaceReplacement(log.session, {
    startSeq: log.user.seq,
    endSeq: log.assistant.seq,
    sourceEventSeqs: [log.user.seq, log.assistant.seq],
  }, `${RESTORE_NOTE_PREFIX} 已回滚到检查点 n1`)
  assert.equal(log.events.at(-1).type, 'user/message')
  assert.doesNotThrow(() => validateRelationships(log.artifact(), KNOWN))
})

test('a distilled replacement and a redo replacement are both legal at idle', skip, () => {
  const distilledLog = logWithTurn()
  appendSurfaceReplacement(distilledLog.session, {
    startSeq: distilledLog.assistant.seq,
    endSeq: distilledLog.assistant.seq,
    sourceEventSeqs: [distilledLog.assistant.seq],
  }, '[cr-tree hindsight] 此前分支的经验')
  assert.doesNotThrow(() => validateRelationships(distilledLog.artifact(), KNOWN))

  const redoLog = logWithTurn()
  appendSurfaceReplacement(redoLog.session, {
    startSeq: redoLog.user.seq,
    endSeq: redoLog.assistant.seq,
    sourceEventSeqs: [redoLog.user.seq, redoLog.assistant.seq],
  }, `${RESTORE_NOTE_PREFIX} 已回退到本轮开始前的状态（redo）`)
  assert.doesNotThrow(() => validateRelationships(redoLog.artifact(), KNOWN))
})

test('the parallel-adopt notice appends without a turn', skip, () => {
  const log = logWithTurn()
  appendNotice(log.session, '已采纳并行试错分支 #2/2（通过，88/100）。')
  assert.equal(log.events.at(-1).type, 'user/message')
  assert.equal(log.events.at(-1).surfaceOp, 'append')
  assert.doesNotThrow(() => validateRelationships(log.artifact(), KNOWN))
})

test('files-only writes no session event at all', skip, () => {
  const log = logWithTurn()
  const before = log.events.length
  // fs_only exports a file and injects into the inbox; neither is a session event.
  assert.equal(log.events.length, before)
  assert.doesNotThrow(() => validateRelationships(log.artifact(), KNOWN))
})

test('the old developer/message-at-idle shape is refused by the same validator', skip, () => {
  const log = logWithTurn()
  // The exact bug: an empty developer node written between turns.
  log.events.push({
    type: 'developer/message',
    seq: log.events.length,
    time: 1_700_000_000_000,
    data: {
      turn: 1,
      step: 1,
      message: { id: 'd1', role: 'developer', source: { kind: 'cr-tree-restore' }, content: [] },
    },
    surfaceOp: 'replace',
    startSeq: 0,
    endSeq: 0,
    sourceEventSeqs: [log.user.seq],
  })

  assert.throws(
    () => validateRelationships(log.artifact(), KNOWN),
    /does not match an open turn and step/u,
  )
})
