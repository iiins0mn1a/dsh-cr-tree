/**
 * Smart auto-naming heuristics.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { autoLabel, baseName, describeChanges, LABEL_MAX } from '../src/naming.js'

const change = (status, path) => ({ status, path })

test('baseName handles both separators', () => {
  assert.equal(baseName('src/deep/file.js'), 'file.js')
  assert.equal(baseName('src\\deep\\file.js'), 'file.js')
  assert.equal(baseName('file.js'), 'file.js')
})

test('a single change names the file and the verb', () => {
  assert.equal(describeChanges([change('M', 'src/surface-plan.js')]), '修改 surface-plan.js')
  assert.equal(describeChanges([change('A', 'src/new.js')]), '新增 new.js')
  assert.equal(describeChanges([change('D', 'old.js')]), '删除 old.js')
})

test('several changes collapse into a count', () => {
  const label = describeChanges([
    change('M', 'src/tree.js'),
    change('A', 'src/new.js'),
    change('D', 'gone.js'),
  ])
  assert.equal(label, '修改 tree.js 等 3 文件')
})

test('an empty change set has no description', () => {
  assert.equal(describeChanges([]), null)
  assert.equal(describeChanges(undefined), null)
})

test('a change set wins over the last instruction', () => {
  const label = autoLabel({
    trigger: 'manual',
    changes: [change('M', 'surface-plan.js'), change('M', 'tree.js')],
    lastUserText: '优化树图布局',
  })
  assert.match(label, /修改 surface-plan\.js 等 2 文件/u)
  assert.match(label, /优化树图布局/u)
})

test('with no file change the instruction is used', () => {
  const label = autoLabel({ trigger: 'manual', changes: [], lastUserText: '优化树图布局的交互体验与视觉层级' })
  assert.equal(label.startsWith('优化树图布局'), true)
  assert.equal(label.length <= 15, true)
})

test('with neither, the trigger supplies a fallback', () => {
  assert.equal(autoLabel({ trigger: 'manual', changes: [], lastUserText: null }), 'checkpoint')
  assert.match(autoLabel({ trigger: 'timer', changes: [], lastUserText: null }), /定时/u)
})

test('auto backups keep their protective prefix', () => {
  const label = autoLabel({
    trigger: 'auto_backup',
    changes: [change('M', 'tree.js'), change('M', 'engine.js')],
    lastUserText: null,
  })
  assert.match(label, /^保护: /u)
  assert.match(label, /修改 tree\.js 等 2 文件/u)
})

test('the root checkpoint is always "init"', () => {
  assert.equal(autoLabel({ trigger: 'init', changes: [change('A', 'a.js')], lastUserText: 'go' }), 'init')
})

test('labels stay on one readable line', () => {
  const label = autoLabel({
    trigger: 'manual',
    changes: [change('M', `very-deep-folder/${'x'.repeat(80)}.ts`)],
    lastUserText: 'y'.repeat(80),
  })
  assert.equal(label.length <= LABEL_MAX + 1, true)
  assert.equal(label.includes('\n'), false)
})
