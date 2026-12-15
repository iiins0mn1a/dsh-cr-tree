// Pre-release integrity check for a clean checkout:
//   - no U+FFFD replacement character in any text file (encoding damage)
//   - a small set of structural invariants in the parallel-trial Host wiring
//
// Usage: node tools/check-integrity.mjs [repo-root]
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const root = process.argv[2] ?? '.'
const files = []

function walk(path) {
  for (const name of readdirSync(path)) {
    if (name === 'node_modules' || name === '.git' || name === '.test-tmp' || name.endsWith('.tgz')) continue
    const full = join(path, name)
    const info = statSync(full)
    if (info.isDirectory()) walk(full)
    else if (/\.(js|mjs|cjs|md|json|yml|yaml)$/.test(name)) files.push(full)
  }
}
walk(root)

const damaged = []
for (const file of files) {
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    continue
  }
  if (!text.includes('\uFFFD')) continue
  const lines = text.split('\n').filter(line => line.includes('\uFFFD')).length
  damaged.push(`${relative(root, file)} (${lines} lines)`)
}

console.log(`checked ${files.length} text files under ${root}`)
console.log(`U+FFFD files: ${damaged.length}`)
for (const entry of damaged) console.log(`  ${entry}`)

const hostPath = join(root, 'src', 'parallel-host.js')
if (!existsSync(hostPath)) {
  console.error(`missing ${hostPath}`)
  process.exit(1)
}
const host = readFileSync(hostPath, 'utf8')

const markers = [
  ['adopt: notice before baseline', /appendNotice\(session, adoptionNotice\(node\)\)\s*\n\s*await engine\.syncBaseline\(session\)/u.test(host)],
  ['updateNodeVerdict awaited', /await engine\.updateNode\(nodeId, \{ verdict \}\)/u.test(host)],
  ['diffFiles port present', /async diffFiles\(baseTree, treeSha, paths\)/u.test(host)],
  ['no console.warn', !/console\.warn/u.test(host)],
  ['no unreachable document() branch', !/document\(\) === null/u.test(host)],
  ['no host source line refs', !/agent\.ts:\d+/u.test(host)],
  ['presets.mount wired', /presets\.mount\(agentCtx, resolvedPreset\)/u.test(host)],
]

let failed = 0
for (const [label, ok] of markers) {
  if (!ok) failed += 1
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}`)
}

if (damaged.length > 0 || failed > 0) process.exitCode = 1
