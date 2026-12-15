/**
 * The Last Turn preview surfaced in the sidebar dock.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { promptPreviewOf } from '../src/preview.js'

const text = value => ({ type: 'text', text: value })

test('the preview comes from the most recent claimed instruction', () => {
  const pending = [
    { content: [text('earlier steering')] },
    { content: [text('summarise what we did in B')] },
  ]
  assert.equal(promptPreviewOf(pending), 'summarise what we did in B')
})

test('blocks are joined and whitespace is collapsed', () => {
  const pending = [{ content: [text('  line one \n\n line'), { type: 'image' }, text('two  ')] }]
  assert.equal(promptPreviewOf(pending), 'line one line two')
})

test('only text blocks contribute', () => {
  const pending = [{ content: [{ type: 'image' }, { type: 'file' }] }]
  assert.equal(promptPreviewOf(pending), null)
})

test('an empty or missing capture has no preview', () => {
  assert.equal(promptPreviewOf([]), null)
  assert.equal(promptPreviewOf(null), null)
  assert.equal(promptPreviewOf(undefined), null)
  assert.equal(promptPreviewOf([{ content: [] }]), null)
  assert.equal(promptPreviewOf([{}]), null)
})

test('a long instruction is truncated with an ellipsis', () => {
  const preview = promptPreviewOf([{ content: [text('x'.repeat(400))] }], 40)
  assert.equal(preview.length, 40)
  assert.equal(preview.endsWith('…'), true)
})

test('the default budget keeps a readable one-liner', () => {
  const preview = promptPreviewOf([{ content: [text('a'.repeat(500))] }])
  assert.equal(preview.length, 140)
})
