/**
 * The `surfaceOp` boundary rules.
 *
 * These assertions encode the verified DSH behaviour: a replacement is a single
 * event over a contiguous range of CURRENT surface nodes, so a node that an
 * earlier rollback shadowed can never be a boundary again.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  describeRefusal,
  planCollapseShadow,
  planDistilledShadow,
  planLinearShadow,
  restoreAvailability,
} from '../src/surface-plan.js'

const LINEAR_SURFACE = [0, 1, 2, 3, 4]

test('plans a shadow for every node after the boundary', () => {
  const result = planLinearShadow(LINEAR_SURFACE, 2)
  assert.equal(result.ok, true)
  assert.deepEqual(result.plan, {
    startSeq: 3,
    endSeq: 4,
    sourceEventSeqs: [3, 4],
  })
})

test('keeps sourceEventSeqs covering every shadowed node exactly once', () => {
  const result = planLinearShadow(LINEAR_SURFACE, 0)
  assert.equal(result.ok, true)
  assert.deepEqual(result.plan.sourceEventSeqs, [1, 2, 3, 4])
  assert.equal(new Set(result.plan.sourceEventSeqs).size, result.plan.sourceEventSeqs.length)
})

test('a boundary already at the tail needs no replacement at all', () => {
  const result = planLinearShadow(LINEAR_SURFACE, 4)
  assert.deepEqual(result, { ok: true, plan: null })
})

test('a boundary that an earlier rollback shadowed is refused, not faked', () => {
  // 0 and 4 survived a replacement; 1..3 were shadowed.
  const crossBranchSurface = [0, 4]
  const result = planLinearShadow(crossBranchSurface, 2)
  assert.deepEqual(result, { ok: false, reason: 'not-on-surface' })
})

test('a missing boundary is refused with its own reason', () => {
  assert.deepEqual(planLinearShadow([0, 1], null), { ok: false, reason: 'no-context-seq' })
  assert.deepEqual(planLinearShadow([], undefined), { ok: false, reason: 'no-context-seq' })
})

test('collapse keeps node 0 so the system prompt is never covered', () => {
  const plan = planCollapseShadow([0, 7, 9])
  assert.deepEqual(plan, { startSeq: 7, endSeq: 9, sourceEventSeqs: [7, 9] })
})

test('collapse has nothing to do for a bare system-prompt surface', () => {
  assert.equal(planCollapseShadow([0]), null)
  assert.equal(planCollapseShadow([]), null)
})

test('hard restore is available on a linear surface', () => {
  const availability = restoreAvailability(LINEAR_SURFACE, 1)
  assert.deepEqual(availability.hard, { plan: { startSeq: 2, endSeq: 4, sourceEventSeqs: [2, 3, 4] } })
  assert.deepEqual(availability.fs_only, { available: true })
  assert.notEqual(availability.distilled, undefined)
})

test('a cross-branch target keeps fs_only and distilled but loses hard', () => {
  const availability = restoreAvailability([0, 4], 2)
  assert.equal(availability.hard, false)
  assert.deepEqual(availability.fs_only, { available: true })
  assert.deepEqual(availability.distilled, { startSeq: 4, endSeq: 4, sourceEventSeqs: [4] })
})

test('refusal text explains the single-event limitation', () => {
  assert.match(describeRefusal('not-on-surface'), /single event/u)
  assert.match(describeRefusal('no-context-seq'), /no recorded context boundary/u)
})

test('a distilled jump anchors the replacement after the LCA, not after the target', () => {
  // Branch C is current; the user jumps back to sibling branch B; LCA is A,
  // whose context boundary sits at seq 1. The replaced range is (1, tail].
  const surface = [0, 1, 4, 5]
  assert.deepEqual(planDistilledShadow(surface, 1), {
    ok: true,
    plan: { startSeq: 4, endSeq: 5, sourceEventSeqs: [4, 5] },
  })
})

test('a distilled jump whose LCA left the surface is refused', () => {
  assert.deepEqual(planDistilledShadow([0, 5], 2), { ok: false, reason: 'not-on-surface' })
})

test('a distilled jump already at the LCA tail needs no replacement', () => {
  assert.deepEqual(planDistilledShadow([0, 1], 1), { ok: true, plan: null })
})
