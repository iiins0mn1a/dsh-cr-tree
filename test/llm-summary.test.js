/**
 * The distilled model call must degrade, never block a restore.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { summarize } from '../src/llm-summary.js'

const SELECTION = { provider: 'deepseek-account', model: 'deepseek-flash' }

function chunkStream(chunks) {
  return {
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) yield chunk
    },
  }
}

test('a successful call returns the accumulated text', async () => {
  const seen = []
  const result = await summarize({
    llm: {
      stream(options) {
        seen.push(options)
        return chunkStream([
          { type: 'text-delta', index: 0, text: '- first' },
          { type: 'text-delta', index: 0, text: '\n- second' },
          { type: 'finish', reason: { kind: 'stop' } },
        ])
      },
    },
    selection: SELECTION,
    system: 'be terse',
    prompt: 'hello',
    sessionId: 's1',
    timeoutMs: 1000,
  })
  assert.deepEqual(result, { text: '- first\n- second', degraded: false })
  assert.equal(seen[0].provider, 'deepseek-account')
  assert.equal(seen[0].model, 'deepseek-flash')
  assert.equal(seen[0].purpose, 'cr-tree-distilled')
  assert.equal(seen[0].system, 'be terse')
  assert.equal(seen[0].messages[0].content[0].text, 'hello')
})

test('a missing llm service degrades', async () => {
  const result = await summarize({ llm: undefined, selection: SELECTION, system: 's', prompt: 'p' })
  assert.equal(result.degraded, true)
  assert.equal(result.text, null)
  assert.match(result.reason, /llm service/u)
})

test('a session with no model selection degrades', async () => {
  const result = await summarize({ llm: { stream: () => chunkStream([]) }, selection: undefined, system: 's', prompt: 'p' })
  assert.equal(result.degraded, true)
  assert.match(result.reason, /no model selected/u)
})

test('a throwing stream degrades with the reason', async () => {
  const result = await summarize({
    llm: {
      stream() {
        return {
          async *[Symbol.asyncIterator]() {
            yield { type: 'text-delta', index: 0, text: 'partial' }
            throw new Error('provider exploded')
          },
        }
      },
    },
    selection: SELECTION,
    system: 's',
    prompt: 'p',
  })
  // Partial text is still better than nothing.
  assert.equal(result.degraded, false)
  assert.equal(result.text, 'partial')
})

test('an error finish with no text degrades', async () => {
  const result = await summarize({
    llm: {
      stream: () => chunkStream([{ type: 'finish', reason: { kind: 'error' } }]),
    },
    selection: SELECTION,
    system: 's',
    prompt: 'p',
  })
  assert.equal(result.degraded, true)
  assert.match(result.reason, /error/u)
})

test('an empty answer degrades', async () => {
  const result = await summarize({
    llm: { stream: () => chunkStream([{ type: 'finish', reason: { kind: 'stop' } }]) },
    selection: SELECTION,
    system: 's',
    prompt: 'p',
  })
  assert.equal(result.degraded, true)
  assert.match(result.reason, /returned nothing/u)
})

test('a slow model is abandoned at the timeout', async () => {
  const started = Date.now()
  const result = await summarize({
    llm: {
      stream(options) {
        return {
          async *[Symbol.asyncIterator]() {
            // Never yields: emulates a provider that stalls.
            await new Promise((resolve, reject) => {
              options.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
            })
            yield { type: 'finish', reason: { kind: 'stop' } }
          },
        }
      },
    },
    selection: SELECTION,
    system: 's',
    prompt: 'p',
    timeoutMs: 40,
  })
  assert.equal(result.degraded, true)
  assert.equal(Date.now() - started < 5000, true)
})

test('a late rejection after the timeout is not unhandled', async () => {
  const unhandled = []
  const onUnhandled = reason => unhandled.push(reason)
  process.on('unhandledRejection', onUnhandled)
  try {
    const result = await summarize({
      llm: {
        stream(options) {
          return {
            async *[Symbol.asyncIterator]() {
              await new Promise((_, reject) => {
                options.signal.addEventListener('abort', () => reject(new Error('late abort')), { once: true })
              })
            },
          }
        },
      },
      selection: SELECTION,
      system: 's',
      prompt: 'p',
      timeoutMs: 20,
    })
    assert.equal(result.degraded, true)
    assert.match(result.reason, /timed out/u)
    await new Promise(resolve => setTimeout(resolve, 50))
    assert.deepEqual(unhandled, [], 'the aborted stream rejection is handled')
  } finally {
    process.off('unhandledRejection', onUnhandled)
  }
})
