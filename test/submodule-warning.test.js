/**
 * The nested-git-root warning is extracted from the shipped client bundle
 * together with the i18n dictionary, so this exercises the real localized text
 * (not a duplicated fixture).
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'index.client.js'), 'utf8')

const i18nStart = source.indexOf('// #region i18n')
const i18nEnd = source.indexOf('// #endregion i18n')
const pureStart = source.indexOf('// #region pure-predicates')
const pureEnd = source.indexOf('// #endregion pure-predicates')
assert.ok(i18nStart > 0 && i18nEnd > i18nStart, 'the i18n region must exist')
assert.ok(pureStart > 0 && pureEnd > pureStart, 'the pure-predicates region must exist')

const React = {
  useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}],
  useEffect: () => () => {},
  useReducer: initial => [initial, () => {}],
}
const region = `${source.slice(i18nStart, i18nEnd)}\n${source.slice(pureStart, pureEnd)}`
const { t, submoduleWarningText } = new Function(
  'React',
  `${region}\n  return { t, submoduleWarningText }\n`,
)(React)

const EN_TIP = 'Tip: open the workspace directly at the repository root to track and roll back its files.'
const ZH_TIP = '建议直接在目标 Git 仓库根目录打开工作区，以便正常快照与回滚。'

test('one nested git root renders a separated warning with the root tip', () => {
  const en = submoduleWarningText(t, 'en', [{ path: 'deepseek-harness' }])
  assert.equal(
    en,
    `⚠ 1 submodules outside the snapshot: deepseek-harness — internal changes are not rolled back with this node. ${EN_TIP}`,
  )
  assert.equal(en.includes('separator'), false)
  assert.equal(en.includes(EN_TIP), true)

  const zh = submoduleWarningText(t, 'zh', [{ path: 'deepseek-harness' }])
  assert.equal(
    zh,
    `⚠ 1 个子模块未纳入快照：deepseek-harness；其内部改动不会随本节点回滚。${ZH_TIP}`,
  )
  assert.equal(zh.includes('separator'), false)
  assert.equal(zh.includes(ZH_TIP), true)
})

test('multiple nested git roots use the localized list separator', () => {
  const nodes = [{ path: 'deepseek-harness' }, { path: 'dsh-cr-tree' }]
  const en = submoduleWarningText(t, 'en', nodes)
  assert.equal(
    en,
    `⚠ 2 submodules outside the snapshot: deepseek-harness, dsh-cr-tree — internal changes are not rolled back with this node. ${EN_TIP}`,
  )
  assert.equal(en.includes('separator'), false)
  assert.equal(en.includes('deepseek-harness, dsh-cr-tree — internal'), true)

  const zh = submoduleWarningText(t, 'zh', nodes)
  assert.equal(
    zh,
    `⚠ 2 个子模块未纳入快照：deepseek-harness、dsh-cr-tree；其内部改动不会随本节点回滚。${ZH_TIP}`,
  )
  assert.equal(zh.includes('separator'), false)
  assert.equal(zh.includes('deepseek-harness、dsh-cr-tree；其内部'), true)
})

test('an empty or malformed submodule list renders no warning', () => {
  assert.equal(submoduleWarningText(t, 'en', []), null)
  assert.equal(submoduleWarningText(t, 'en', undefined), null)
  assert.equal(submoduleWarningText(t, 'en', [{}]), null)
})

test('the shared list separator key resolves per language', () => {
  assert.equal(t('en', ', '), ', ')
  assert.equal(t('zh', ', '), '、')
})
