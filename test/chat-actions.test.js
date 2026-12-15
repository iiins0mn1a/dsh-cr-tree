/**
 * The footer's two pure predicates ship inside the client bundle (a dynamic
 * client half may only `require('react')`, so it cannot import a shared module).
 * They are therefore extracted from the real source between the
 * `pure-predicates` markers and evaluated here — the shipped code is what runs.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'index.client.js'), 'utf8')

const region = source.slice(
  source.indexOf('// #region pure-predicates'),
  source.indexOf('// #endregion pure-predicates'),
)
assert.ok(region.length > 0, 'the pure-predicates region must exist')

const factory = new Function(`${region}
  return { latestAssistantMessageId, redoTempOf, popoverPlacement }
`)
const { latestAssistantMessageId, redoTempOf, popoverPlacement } = factory()

/** Minimal stand-in for the ChatSnapshot surface those predicates read. */
function snapshotOf(turns, closingByTurn) {
  const nodes = new Map()
  const keysByTurn = new Map()
  for (const turn of turns) {
    const keys = [`head:${turn}`]
    const closing = closingByTurn[turn]
    if (closing !== undefined) {
      const key = `closing:${turn}`
      nodes.set(key, closing)
      keys.push(key)
    }
    keysByTurn.set(turn, keys)
  }
  return {
    timeline: { turnOrder: [...turns] },
    locations: { getTurn: turn => keysByTurn.get(turn) ?? [] },
    nodes: { get: key => nodes.get(key) },
  }
}

const tail = messageId => ({ kind: 'turn-tail', data: { closing: { finalNode: { messageId } } } })

test('the newest turn’s closing message id is recognised', () => {
  const snapshot = snapshotOf([1, 2], { 2: tail('m-latest') })
  assert.equal(latestAssistantMessageId(snapshot), 'm-latest')
})

test('a historical turn is not reported as latest', () => {
  const snapshot = snapshotOf([1, 2], {
    1: tail('m-first'),
    2: tail('m-latest'),
  })
  // getTurn(2) is the last turn, so it wins over turn 1.
  assert.equal(latestAssistantMessageId(snapshot), 'm-latest')
  assert.notEqual(latestAssistantMessageId(snapshot), 'm-first')
})

test('an unfinished turn (no closing node) reports nothing', () => {
  const snapshot = snapshotOf([1, 2], { 2: { kind: 'turn-tail', data: { closing: null } } })
  assert.equal(latestAssistantMessageId(snapshot), undefined)
})

test('a missing or malformed snapshot never throws', () => {
  assert.equal(latestAssistantMessageId(undefined), undefined)
  assert.equal(latestAssistantMessageId({}), undefined)
  assert.equal(latestAssistantMessageId({ timeline: { turnOrder: [] } }), undefined)
  assert.equal(latestAssistantMessageId({ timeline: { turnOrder: [1] } }), undefined)
})

test('redo is offered only when a restorable pre-turn snapshot exists', () => {
  assert.equal(redoTempOf(null), null)
  assert.equal(redoTempOf({ initialized: false, temps: [{ node_id: 'temp', timestamp: 2 }] }), null)
  assert.equal(redoTempOf({ initialized: true, temps: [] }), null)
  assert.equal(redoTempOf({ initialized: true }), null)

  const ready = redoTempOf({
    initialized: true,
    temps: ['t', 'temp_old', 'temp_new'].map((node_id, index) => ({ node_id, timestamp: index + 1 })),
    availability: { temp_new: { fs_only: true } },
  })
  assert.equal(ready.node_id, 'temp_new', 'the newest snapshot is the one Redo rewinds to')
})

test('a snapshot whose workspace half is gone is not offered', () => {
  assert.equal(redoTempOf({
    initialized: true,
    temps: [{ node_id: 'temp', timestamp: 3 }],
    availability: { temp: { fs_only: false, hard: false, reason: 'missing' } },
  }), null)
})

test('unknown availability does not hide the action', () => {
  const temp = redoTempOf({ initialized: true, temps: [{ node_id: 'temp', timestamp: 1 }] })
  assert.equal(temp.node_id, 'temp')
})

const CARD = { width: 288, height: 42 }
const VIEWPORT = { width: 1280, height: 800 }

test('the card opens to the right of the icon, vertically centred', () => {
  const place = popoverPlacement({ right: 120, top: 500, height: 24 }, CARD, VIEWPORT)
  assert.equal(place.left, 128, 'right edge + 8px gap, never over the button')
  assert.equal(place.top, 500 + 12 - 21, 'centred on the icon')
})

test('a card that would overflow the right edge is pulled back inside', () => {
  const place = popoverPlacement({ right: 1200, top: 100, height: 24 }, CARD, VIEWPORT)
  assert.equal(place.left + CARD.width <= VIEWPORT.width - 8, true)
  assert.equal(place.left, VIEWPORT.width - CARD.width - 8)
})

test('a narrow window still keeps the whole card on screen', () => {
  const narrow = { width: 320, height: 600 }
  const place = popoverPlacement({ right: 200, top: 100, height: 24 }, CARD, narrow)
  assert.equal(place.left >= 8, true)
  assert.equal(place.left + CARD.width <= narrow.width - 8, true)
})

test('vertical clamping keeps the card inside both edges', () => {
  const topEdge = popoverPlacement({ right: 100, top: 0, height: 24 }, CARD, VIEWPORT)
  assert.equal(topEdge.top, 8)
  const bottomEdge = popoverPlacement({ right: 100, top: 790, height: 24 }, CARD, VIEWPORT)
  assert.equal(bottomEdge.top + CARD.height <= VIEWPORT.height - 8, true)
})
