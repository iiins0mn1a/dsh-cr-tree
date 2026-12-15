/**
 * The exclusion policy is the only thing standing between a rollback and a
 * deleted experiment directory, so it is tested as a pure unit first.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import {
  BUILTIN_EXCLUDES,
  composeExcludes,
  normalizeExcludePath,
  normalizeExcludes,
  renderExcludeFile,
} from '../src/excludes.js'

test('normalizeExcludePath accepts the shapes people actually write', () => {
  assert.equal(normalizeExcludePath('dist/'), 'dist')
  assert.equal(normalizeExcludePath('./artifacts'), 'artifacts')
  assert.equal(normalizeExcludePath('/build/results/'), 'build/results')
  assert.equal(normalizeExcludePath('build\\results'), 'build/results')
  assert.equal(normalizeExcludePath('  logs/  '), 'logs')
})

test('normalizeExcludePath refuses paths gitignore cannot express', () => {
  assert.equal(normalizeExcludePath(''), null)
  assert.equal(normalizeExcludePath('   '), null)
  assert.equal(normalizeExcludePath('/'), null)
  assert.equal(normalizeExcludePath('../outside'), null)
  assert.equal(normalizeExcludePath('a/../../b'), null)
  assert.equal(normalizeExcludePath('!not-a-negation'), null, 'negations would re-include a built-in')
  assert.equal(normalizeExcludePath(42), null)
})

test('normalizeExcludes anchors every path and drops duplicates', () => {
  assert.deepEqual(
    normalizeExcludes(['dist/', '/dist', 'build/results', 'artifacts\\']),
    ['/dist', '/build/results', '/artifacts'],
  )
  assert.deepEqual(normalizeExcludes(undefined), [])
  assert.deepEqual(normalizeExcludes([null, 7, '']), [])
})

test('normalizeExcludes is idempotent, which is what makes stored node lists reusable', () => {
  const once = normalizeExcludes(['results/', 'deps/nested'])
  assert.deepEqual(normalizeExcludes(once), once)
})

test('composeExcludes unions groups in order without duplicates', () => {
  assert.deepEqual(
    composeExcludes(['/a'], null, ['/b', '/a'], ['/c']),
    ['/a', '/b', '/c'],
  )
  assert.deepEqual(composeExcludes(), [])
})

test('the rendered exclude file always carries the built-ins', () => {
  const text = renderExcludeFile(['/results'])
  for (const builtin of BUILTIN_EXCLUDES) assert.equal(text.includes(builtin), true)
  assert.equal(text.includes('/results'), true)
  assert.equal(text.startsWith('\n# cr-tree:'), true, 'the header says the file is generated')

  // A user list may not remove a built-in even by naming the same path.
  const tricked = renderExcludeFile(normalizeExcludes(['.git']))
  assert.equal(tricked.includes('/.git'), true)
})
