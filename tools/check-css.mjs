// Static audit for the panel's CSS layer: token definitions vs. usages, and
// class names used by markup vs. class names actually styled. Catches typos that
// a unit test cannot see and a screenshot would only reveal late.
import { readFileSync } from 'node:fs'

const file = process.argv[2]
const source = readFileSync(file, 'utf8')

const styleBlocks = [...source.matchAll(/const STYLE = `([\s\S]*?)`\n/g)]
if (styleBlocks.length !== 1) {
  console.error(`expected 1 style literal, found ${styleBlocks.length}`)
  process.exit(1)
}
const css = styleBlocks[0][1]

// 1. custom properties
const defined = new Set([...css.matchAll(/(--cr-[a-z0-9-]+)\s*:/g)].map(match => match[1]))
const used = new Set([...css.matchAll(/var\((--cr-[a-z0-9-]+)\)/g)].map(match => match[1]))
const undefinedTokens = [...used].filter(token => !defined.has(token))

// 2. class names
// Tab kinds and slot ids are plain strings starting with `cr-` but are not
// class names, so the class scan ignores them.
const NON_CLASS_STRINGS = new Set([
  'cr-tree', 'cr-tree-open', 'cr-tree-redo', 'cr-tree-footer',
  'cr-tree-parallel-toggle', 'cr-tree-parallel-dock', 'cr-tree-parallel-send',
])
const styled = new Set([...css.matchAll(/\.(cr-[a-z0-9-]+)/g)].map(match => match[1]))
const markup = new Set(
  // Every 'cr-…' literal that is a class name; this also catches conditional ones
  // such as `className: edge.ghost === true ? 'cr-ghost-edge' : undefined`.
  [...source.matchAll(/'((?:cr-[a-z0-9-]+\s*)+)'/g)]
    .flatMap(match => match[1].trim().split(/\s+/))
    .filter(name => !NON_CLASS_STRINGS.has(name)),
)

const unstyled = [...markup].filter(name => !styled.has(name))
const unused = [...styled].filter(name => !markup.has(name))

// 3. disabled / focus affordances exist for the interactive families
const families = ['.cr-card', '.cr-field', '.cr-tool', '.cr-cta', '.cr-danger', '.cr-name-input']
const missingStates = []
for (const family of families) {
  const base = family.slice(1)
  const hasFocus = css.includes(`${base}:focus`) || css.includes(`${base}:focus-visible`)
  const hasHover = new RegExp(`${base}:hover`).test(css)
  if (!hasHover && base !== 'cr-name-input') missingStates.push(`${base}: no :hover`)
  if (!hasFocus) missingStates.push(`${base}: no :focus`)
}
if (!/\.cr-card:disabled/.test(css)) missingStates.push('cr-card: no :disabled')
if (!/\.cr-danger:disabled/.test(css)) missingStates.push('cr-danger: no :disabled')

const report = []
if (undefinedTokens.length > 0) report.push(`undefined tokens: ${undefinedTokens.join(', ')}`)
if (unstyled.length > 0) report.push(`markup classes with no rule: ${unstyled.join(', ')}`)
if (unused.length > 0) report.push(`styled classes never used in markup: ${unused.join(', ')}`)
for (const entry of missingStates) report.push(`state: ${entry}`)

// The sheet must be a single deduplicated cascade: one rule per selector.
const selectorCount = new Map()
for (const line of css.split('\n')) {
  const brace = line.indexOf('{')
  if (brace <= 0) continue
  const selector = line.slice(0, brace).trim()
  if (selector.length === 0) continue
  selectorCount.set(selector, (selectorCount.get(selector) ?? 0) + 1)
}
const duplicated = [...selectorCount.entries()].filter(([, count]) => count > 1).map(([selector]) => selector)
if (duplicated.length > 0) report.push(`duplicate selectors: ${duplicated.slice(0, 8).join(' | ')}`)

console.log(`tokens defined=${defined.size} used=${used.size} | classes styled=${styled.size} in markup=${markup.size}`)
if (report.length === 0) console.log('OK · no dangling tokens, no unknown classes, states present')
else {
  console.log(`PROBLEMS (${report.length}):`)
  for (const entry of report) console.log(' -', entry)
  process.exitCode = 1
}
