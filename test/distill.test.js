/**
 * Assembling the distilled message: pure text work, no session required.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  buildInsightPrompt,
  composeDistilledMessage,
  countByRole,
  fallbackInsights,
  messagesAfter,
  normalizeInsights,
  transcript,
} from '../src/distill.js'

function snapshotOf(entries) {
  return {
    takenAt: 1,
    contextSeq: entries.length - 1,
    throughSeq: entries.length - 1,
    header: {},
    inheritedEventCount: 0,
    surfaceNodes: entries.map(entry => entry.seq),
    events: entries.map(entry => entry.event),
  }
}

const userEvent = (seq, text) => ({
  seq,
  type: 'user/message',
  data: { role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } },
})
const assistantEvent = (seq, text) => ({
  seq,
  type: 'assistant/message',
  data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text }] } },
})

test('messagesAfter keeps only surface nodes past the boundary', () => {
  const snapshot = snapshotOf([
    { seq: 0, event: userEvent(0, 'root') },
    { seq: 1, event: assistantEvent(1, 'fork point') },
    { seq: 5, event: userEvent(5, 'later') },
    { seq: 6, event: assistantEvent(6, 'answer') },
  ])
  const after = messagesAfter(snapshot, 1)
  assert.deepEqual(after.map(message => message.seq), [5, 6])
  assert.equal(after[0].text, 'later')
})

test('messagesAfter ignores events that are not on the surface', () => {
  const snapshot = snapshotOf([{ seq: 0, event: userEvent(0, 'kept') }])
  snapshot.surfaceNodes = [0]
  snapshot.events = [userEvent(0, 'kept'), assistantEvent(3, 'shadowed away'), assistantEvent(4, '')]
  assert.deepEqual(messagesAfter(snapshot, -1).map(message => message.text), ['kept'])
})

test('messagesAfter tolerates a missing snapshot', () => {
  assert.deepEqual(messagesAfter(null, 3), [])
  assert.deepEqual(messagesAfter({}, 0), [])
})

test('countByRole counts what the fallback reports', () => {
  const counts = countByRole([
    { role: 'User', text: 'a' },
    { role: 'Assistant', text: 'b' },
    { role: 'Assistant', text: 'c' },
    { role: 'Tool result', text: 'd' },
  ])
  assert.equal(counts.Assistant, 2)
  assert.equal(counts['Tool result'], 1)
})

test('transcript is bounded from the tail', () => {
  const messages = Array.from({ length: 100 }, (_, index) => ({ role: 'User', text: `line ${index}` }))
  const short = transcript(messages, { maxChars: 60, maxMessages: 5 })
  assert.match(short, /line 99/u)
  assert.doesNotMatch(short, /line 0/u)
  assert.equal(short.length <= 62, true)
})

test('the static fallback always produces between three and five bullets', () => {
  const empty = fallbackInsights({ abandoned: [], crossBranch: false })
  assert.equal(empty.length >= 3 && empty.length <= 5, true)

  const busy = fallbackInsights({
    abandoned: [
      { role: 'User', text: 'do the thing' },
      { role: 'Assistant', text: 'doing it' },
      { role: 'Tool result', text: 'ok' },
      { role: 'Assistant', text: 'done' },
    ],
    crossBranch: true,
  })
  assert.equal(busy.length >= 3 && busy.length <= 5, true)
  assert.match(busy.join('\n'), /do the thing/u)
  assert.match(busy.join('\n'), /discarded/u)
})

test('model output is normalized into at most five clean bullets', () => {
  const raw = [
    '- First lesson.',
    '2) Second lesson.',
    '• Third lesson.',
    '',
    '   ',
    '- Fourth.',
    '- Fifth.',
    '- Sixth should be dropped.',
  ].join('\n')
  assert.deepEqual(normalizeInsights(raw), [
    'First lesson.',
    'Second lesson.',
    'Third lesson.',
    'Fourth.',
    'Fifth.',
  ])
})

test('normalizeInsights rejects non-strings and trims long bullets', () => {
  assert.deepEqual(normalizeInsights(null), [])
  assert.deepEqual(normalizeInsights(undefined), [])
  const long = normalizeInsights(`- ${'x'.repeat(400)}`)
  assert.equal(long[0].length <= 300, true)
})

test('the prompt carries the abandoned transcript and asks for bullets', () => {
  const { system, prompt } = buildInsightPrompt({
    crossBranch: false,
    abandonedTranscript: 'User: refactor the parser',
    targetTranscript: '',
    targetLabel: 'before refactor',
  })
  assert.match(system, /3 to 5 bullets/u)
  assert.match(prompt, /refactor the parser/u)
  assert.match(prompt, /before refactor/u)
  assert.doesNotMatch(prompt, /returning to/u)
})

test('a cross-branch prompt adds the target branch for context', () => {
  const { prompt } = buildInsightPrompt({
    crossBranch: true,
    abandonedTranscript: 'User: try approach C',
    targetTranscript: 'User: approach B',
    targetLabel: 'branch B',
  })
  assert.match(prompt, /sibling branch/u)
  assert.match(prompt, /approach B/u)
  assert.match(prompt, /returning to/u)
})

test('a linear message has insights but no rebuilt context block', () => {
  const text = composeDistilledMessage({
    crossBranch: false,
    nodeId: 'n_1',
    targetLabel: 'A',
    anchorId: null,
    insights: ['one', 'two'],
    targetDigest: null,
    degraded: false,
  })
  assert.match(text, /\[cr-tree hindsight\]/u)
  assert.match(text, /rolled back to checkpoint "A" \(n_1\)/u)
  assert.match(text, /- one/u)
  assert.doesNotMatch(text, /different branch/u)
  assert.doesNotMatch(text, /Context you are resuming from/u)
})

test('a cross-branch message carries both halves and the fork point', () => {
  const text = composeDistilledMessage({
    crossBranch: true,
    nodeId: 'n_b',
    targetLabel: 'B',
    anchorId: 'n_a',
    insights: ['lesson'],
    targetDigest: 'User: approach B',
    degraded: true,
  })
  assert.match(text, /different branch/u)
  assert.match(text, /forked at n_a/u)
  assert.match(text, /structural summary/u)
  assert.match(text, /Context you are resuming from/u)
  assert.match(text, /approach B/u)
})

test('a human note is written first and marked authoritative', () => {
  const text = composeDistilledMessage({
    crossBranch: false,
    nodeId: 'n_1',
    targetLabel: 'A',
    anchorId: null,
    insights: ['auto lesson'],
    targetDigest: null,
    degraded: false,
    userNote: '踩坑：别再动 schema 的默认值',
  })
  const guidanceAt = text.indexOf('User guidance')
  const lessonsAt = text.indexOf('Lessons from the abandoned branch')
  assert.notEqual(guidanceAt, -1)
  assert.equal(guidanceAt < lessonsAt, true, 'guidance precedes the generated lessons')
  assert.match(text, /踩坑：别再动 schema 的默认值/u)
})

test('the human note survives the degraded path', () => {
  const text = composeDistilledMessage({
    crossBranch: true,
    nodeId: 'n_b',
    targetLabel: 'B',
    anchorId: 'n_a',
    insights: fallbackInsights({ abandoned: [], crossBranch: true }),
    targetDigest: null,
    degraded: true,
    userNote: '重点是别丢用户的原始约束',
  })
  assert.match(text, /structural summary/u)
  assert.match(text, /重点是别丢用户的原始约束/u)
})

test('no note means no guidance block', () => {
  const text = composeDistilledMessage({
    crossBranch: false,
    nodeId: 'n_1',
    targetLabel: 'A',
    anchorId: null,
    insights: ['x'],
    targetDigest: null,
    degraded: false,
  })
  assert.equal(text.includes('User guidance'), false)
})

test('the prompt treats the note as a hard constraint', () => {
  const { system, prompt } = buildInsightPrompt({
    crossBranch: false,
    abandonedTranscript: 'User: try it',
    targetTranscript: '',
    targetLabel: 'A',
    userNote: '别再改 public API',
  })
  assert.match(system, /hard constraint/u)
  assert.match(prompt, /central takeaway/u)
  assert.match(prompt, /别再改 public API/u)
})
