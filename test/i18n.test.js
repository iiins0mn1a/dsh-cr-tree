/**
 * The bilingual dictionary and its runtime contract.
 *
 * The region is extracted verbatim, so these assertions also guarantee that the
 * shipped client really exposes the same table the tests check.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'index.client.js'), 'utf8')
const start = source.indexOf('// #region i18n')
const end = source.indexOf('// #endregion i18n')
assert.ok(start > 0 && end > start, 'the i18n region must exist')

const region = source.slice(start, end)
// A minimal React stand-in: the region only uses useState/useEffect.
const React = { useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}], useEffect: () => () => {} }
const api = new Function('React', `${region}\n  return { I18N, ZH, t, normalizeLang, L, currentLang, langPreference, setLangPreference, installLocale, applyLangPreference, subscribeLocale }\n`)(React)
const { I18N, t, normalizeLang, L, currentLang, langPreference, setLangPreference, installLocale, applyLangPreference, subscribeLocale } = api

const CJK = /[\u4e00-\u9fff]/u
const placeholders = text => [...String(text).matchAll(/\{(\w+)\}/gu)].map(match => match[1]).sort()

test('both languages carry exactly the same key set', () => {
  const en = Object.keys(I18N.en).sort()
  const zh = Object.keys(I18N.zh).sort()
  assert.deepEqual(en, zh)
  assert.equal(en.length > 50, true, `dictionary looks too small: ${en.length} keys`)
})

test('every value is a non-empty string with matching placeholders', () => {
  for (const key of Object.keys(I18N.en)) {
    const en = I18N.en[key]
    const zh = I18N.zh[key]
    assert.equal(typeof en, 'string', `en ${key}`)
    assert.equal(typeof zh, 'string', `zh ${key}`)
    assert.equal(en.trim().length > 0, true, `empty en value for ${key}`)
    assert.equal(zh.trim().length > 0, true, `empty zh value for ${key}`)
    assert.deepEqual(placeholders(en), placeholders(zh), `placeholder mismatch for ${key}`)
  }
})

test('the English dictionary contains no Chinese characters', () => {
  const offenders = Object.entries(I18N.en).filter(([, value]) => CJK.test(value)).map(([key]) => key)
  assert.deepEqual(offenders, [])
})

test('every user-visible string outside the dictionary is translated', () => {
  const outside = source.slice(0, start) + source.slice(end)
  const literals = []
  for (const pattern of [/'[^'\n]*[\u4e00-\u9fff][^'\n]*'/gu, /"[^"\n]*[\u4e00-\u9fff][^"\n]*"/gu, /`[^`\n]*[\u4e00-\u9fff][^`\n]*`/gu]) {
    for (const match of outside.matchAll(pattern)) literals.push(match[0])
  }
  assert.deepEqual(literals, [], 'hardcoded Chinese remains in the client')
})

/**
 * Bare English UI text outside the dictionary: attributes and text children that
 * never went through `t()`. Technical identifiers (module ids, class names, CSS,
 * keyboard keys, slot names) are explicitly allowed.
 */
const BARE_ALLOW = new Set([
  'Enter', 'Escape', 'HEAD', 'Git', 'English', 'POST', 'EventSource', 'currentColor',
  'document.head', 'response.json()', 'Unexpected end of JSON input', 'no tab type',
  'openTab', 'messageId', 'openStream', 'sidebarRight', 'remote.commands', 'ctx.effect',
  'onAdoptTrial', 'state.temps', 'state.nodes', '<style>', 'no judgement was produced',
])

function bareEnglish(source) {
  const outside = source.slice(0, start) + source.slice(end)
  const offenders = []
  const add = (text, line) => {
    const value = text.replace(/\\'/gu, "'")
    if (value.length < 3 || !/[A-Za-z]{3,}/u.test(value)) return
    if (BARE_ALLOW.has(value)) return
    if (/^[A-Z]$/u.test(value)) return
    // technical shapes: identifiers, paths, URLs, CSS, template interpolation
    if (/^[a-z][A-Za-z0-9_.:/$-]*$/u.test(value)) return
    if (/^(cr-|--|var\(|https?:|\/|#|@|\[|&)/u.test(value)) return
    if (/^(translate|scale|edge-|purge:|node:|1px |position: |overflow:)/u.test(value)) return
    if (value.includes('${') || value.includes('://')) return
    offenders.push(`${line}: ${value}`)
  }
  const attribute = /(?:\btitle|\bplaceholder|\blabel|\bdesc|\bemptyText|'aria-label')\s*:\s*'((?:[^'\\\n]|\\.){3,})'/gu
  for (const match of outside.matchAll(attribute)) {
    add(match[1], outside.slice(0, match.index).split('\n').length)
  }
  const child = /h\('(?:div|span|button|p|small|strong|li)',\s*(?:null|\{[^}]*\}),\s*'((?:[^'\\\n]|\\.){3,})'/gu
  for (const match of outside.matchAll(child)) {
    add(match[1], outside.slice(0, match.index).split('\n').length)
  }
  const conditional = /\?\s*'((?:[^'\\\n]|\\.){3,})'\s*:/gu
  for (const match of outside.matchAll(conditional)) {
    add(match[1], outside.slice(0, match.index).split('\n').length)
  }
  return offenders
}

test('no bare English UI text remains outside the dictionary', () => {
  assert.deepEqual(bareEnglish(source), [])
})

test('language tags normalize to the two shipped ids', () => {
  assert.equal(normalizeLang('zh-CN'), 'zh')
  assert.equal(normalizeLang('zh-Hant-TW'), 'zh')
  assert.equal(normalizeLang('en-US'), 'en')
  assert.equal(normalizeLang('fr'), 'en')
  assert.equal(normalizeLang(''), 'en')
  assert.equal(normalizeLang(undefined), 'en')
})

test('t() interpolates and follows the language', () => {
  assert.equal(t('en', 'Checkpoints'), 'Checkpoints')
  assert.equal(t('zh-CN', 'Checkpoints'), '检查点')
  assert.equal(t('fr', 'Checkpoints'), 'Checkpoints', 'unknown languages fall back to English')
  assert.equal(t('zh', '{n} files', { n: 3 }), '3 文件')
  assert.equal(t('en', '{n} files', { n: 1 }), '1 files')
  assert.equal(t('zh', 'Truncated at {n} lines', { n: 40 }), '截断至 40 行')
  assert.equal(t('zh', 'No such key'), 'No such key', 'a missing key shows itself')
  assert.equal(t('zh', '{n} files', { other: 1 }), '{n} 文件', 'unknown variables stay literal')
})

test('switching the preference notifies even when the language stays the same', () => {
  const store = new Map()
  globalThis.localStorage = {
    getItem: key => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
  }
  // A Chinese Host: `auto` and `zh` resolve to the same active language.
  installLocale({ get: () => ({ getLocale: () => ({ active: 'zh' }) }) })
  assert.equal(L.current, 'zh')

  const seen = []
  const off = subscribeLocale(lang => seen.push(lang))

  setLangPreference('zh')
  assert.equal(langPreference(), 'zh')
  assert.equal(seen.length, 1, 'auto → zh must notify the switcher')
  assert.equal(L.current, 'zh')

  setLangPreference('auto')
  assert.equal(langPreference(), 'auto')
  assert.equal(seen.length, 2, 'zh → auto must notify too')
  assert.equal(L.current, 'zh', 'auto still resolves to the host language')

  setLangPreference('en')
  assert.equal(seen.length, 3)
  assert.equal(L.current, 'en')

  off()
  setLangPreference('auto')
  assert.equal(seen.length, 3, 'a released subscriber is not called again')
  assert.equal(L.current, 'zh')
  delete globalThis.localStorage
})

test('a manual language choice wins over the Host, and auto follows it again', () => {
  const store = new Map()
  globalThis.localStorage = {
    getItem: key => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
  }
  // A Host that reports English: the override must still win.
  const ctx = { get: () => ({ getLocale: () => ({ active: 'en' }) }) }
  installLocale(ctx)
  assert.equal(L.current, 'en')

  setLangPreference('zh')
  assert.equal(langPreference(), 'zh')
  assert.equal(L.current, 'zh', 'a manual Chinese choice beats the English Host')

  setLangPreference('en')
  assert.equal(L.current, 'en')

  setLangPreference('zh')
  installLocale({ get: () => ({ getLocale: () => ({ active: 'en' }), subscribe: () => () => {} }) })
  assert.equal(L.current, 'zh', 're-installing the Host does not clobber the override')

  setLangPreference('auto')
  assert.equal(langPreference(), 'auto')
  applyLangPreference()
  assert.equal(L.current, 'en', 'auto follows the Host language again')
  delete globalThis.localStorage
})
