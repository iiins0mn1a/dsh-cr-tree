/**
 * The panel's styles are plain strings in index.client.js, so a typo in a token
 * or a class name is invisible to every other test. These assertions keep the
 * v1.2 contrast layer honest: no dangling `var(--cr-*)`, no style rule aimed at a
 * class the markup never uses, and the interactive families keep their states.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'index.client.js'), 'utf8')

const blocks = [...source.matchAll(/const STYLE = `([\s\S]*?)`\n/g)]
const css = blocks.length === 0 ? '' : blocks[0][1]

test('exactly one merged stylesheet exists', () => {
  assert.equal(blocks.length, 1, 'the base and override sheets are merged into one')
  assert.equal(css.includes('.cr-root'), true)
  // Batch 3: the sheet is injected globally, not rendered inside the panel.
  assert.equal(source.includes('STYLE_EXTRA'), false)
  assert.equal(source.includes('ensureStyles'), true)
})

test('no selector is defined twice after the merge', () => {
  const seen = new Map()
  for (const line of css.split('\n')) {
    const brace = line.indexOf('{')
    if (brace <= 0) continue
    const selector = line.slice(0, brace).trim()
    if (selector.length === 0) continue
    seen.set(selector, (seen.get(selector) ?? 0) + 1)
  }
  assert.deepEqual([...seen.entries()].filter(([, count]) => count > 1).map(([selector]) => selector), [])
})

test('every var(--cr-*) has a definition', () => {
  const defined = new Set([...css.matchAll(/(--cr-[a-z0-9-]+)\s*:/g)].map(match => match[1]))
  const used = new Set([...css.matchAll(/var\((--cr-[a-z0-9-]+)\)/g)].map(match => match[1]))
  assert.deepEqual([...used].filter(token => !defined.has(token)), [])
})

// Tab kinds and slot ids are plain strings that start with `cr-` but are never
// class names, so the class scan has to ignore them.
const NON_CLASS_STRINGS = new Set([
  'cr-tree', 'cr-tree-open', 'cr-tree-redo', 'cr-tree-footer',
  'cr-tree-parallel-toggle', 'cr-tree-parallel-dock', 'cr-tree-parallel-send',
])

test('no style rule targets a class the markup never uses', () => {
  const styled = new Set([...css.matchAll(/\.(cr-[a-z0-9-]+)/g)].map(match => match[1]))
  const markup = new Set(
    [...source.matchAll(/'((?:cr-[a-z0-9-]+\s*)+)'/g)]
      .flatMap(match => match[1].trim().split(/\s+/))
      .filter(name => !NON_CLASS_STRINGS.has(name)),
  )
  assert.deepEqual([...styled].filter(name => !markup.has(name)), [])
})

test('interactive controls keep hover, focus and disabled states', () => {
  for (const base of ['cr-card', 'cr-cta', 'cr-tool', 'cr-danger', 'cr-field']) {
    assert.equal(new RegExp(`\\.${base}:hover`).test(css), true, `${base} needs :hover`)
  }
  for (const base of ['cr-card', 'cr-cta', 'cr-tool', 'cr-danger', 'cr-field']) {
    assert.equal(
      new RegExp(`\\.${base}:focus(-visible)?`).test(css),
      true,
      `${base} needs a visible focus state`,
    )
  }
  assert.equal(/\.cr-card:disabled/.test(css), true)
  assert.equal(/\.cr-danger:disabled/.test(css), true)
  assert.equal(/\.cr-danger-solid/.test(css), true)
})

test('inputs wear a recess well and a 2px focus ring', () => {
  const field = css.match(/\.cr-field,\.cr-name-input\{([^}]*)\}/)
  assert.ok(field, '.cr-field/.cr-name-input share one rule')
  assert.match(field[1], /inset 0 1px 2px/)
  assert.match(field[1], /border:1\.5px solid/)

  const focus = css.match(/\.cr-field:focus,\.cr-name-input:focus\{([^}]*)\}/)
  assert.ok(focus)
  assert.match(focus[1], /outline:2px solid/)
})

test('restore cards carry a resting arrow and drop it when disabled', () => {
  assert.match(css, /\.cr-card-arrow\{/)
  assert.match(css, /\.cr-card:hover:not\(:disabled\) \.cr-card-arrow\{transform:translateX/)
  assert.match(css, /\.cr-card:disabled \.cr-card-arrow\{display:none\}/)
})
