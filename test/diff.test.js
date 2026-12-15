/**
 * Diff summary and single-file diff.
 *
 * Pure parsing first, then the real thing against a scratch workspace: the
 * statuses must match what a restore would actually do, untracked-but-not-ignored
 * files included and gitignored ones excluded.
 */

import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { after, before, test } from 'node:test'

import { normalizeConfig } from '../src/config.js'
import { countChanges, diffRows, parseNameStatus, truncateDiff } from '../src/diff.js'
import { createEngine } from '../src/engine.js'
import { createGitSnapshot } from '../src/snapshot.js'
import { gitForTest, makeSession, scratch, TEST_ROOT } from './helpers.js'

let binary
const spaces = []

before(async () => {
  await mkdir(TEST_ROOT, { recursive: true })
  binary = await gitForTest()
})

after(async () => {
  for (const space of spaces) await space.cleanup()
})

test('name-status parsing handles the NUL form and sorts by path', () => {
  const output = ['M\0src/b.js\0', 'A\0src/a.js\0', 'D\0old.txt\0'].join('')
  assert.deepEqual(parseNameStatus(output), [
    { status: 'D', path: 'old.txt' },
    { status: 'A', path: 'src/a.js' },
    { status: 'M', path: 'src/b.js' },
  ])
})

test('paths with spaces survive the parse', () => {
  const output = 'M\0a file with spaces.js\0'
  assert.deepEqual(parseNameStatus(output), [{ status: 'M', path: 'a file with spaces.js' }])
})

test('empty or malformed output yields no changes', () => {
  assert.deepEqual(parseNameStatus(''), [])
  assert.deepEqual(parseNameStatus(null), [])
  assert.deepEqual(parseNameStatus('M\0'), [])
})

test('counts cover A, M and D', () => {
  const counts = countChanges([
    { status: 'A' }, { status: 'A' }, { status: 'M' }, { status: 'D' },
  ])
  assert.deepEqual(counts, { A: 2, M: 1, D: 1, total: 4 })
})

test('a diff is clamped by lines and by bytes', () => {
  const many = Array.from({ length: 500 }, (_, index) => `+line ${index}`).join('\n')
  const byLines = truncateDiff(many, { maxLines: 200 })
  assert.equal(byLines.truncated, true)
  assert.equal(byLines.lines, 200)

  const huge = `+${'x'.repeat(40_000)}`
  const byBytes = truncateDiff(huge, { maxBytes: 1024 })
  assert.equal(byBytes.truncated, true)
  assert.equal(Buffer.byteLength(byBytes.text, 'utf8') <= 1024, true)

  const small = truncateDiff('@@ -1 +1 @@\n-a\n+b')
  assert.equal(small.truncated, false)
})

test('diff rows classify every line kind', () => {
  const rows = diffRows('diff --git a/x b/x\nindex 1..2\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new\n context')
  assert.deepEqual(rows.map(row => row.kind), ['meta', 'meta', 'meta', 'meta', 'hunk', 'del', 'add', 'context'])
})

async function setup(name) {
  const space = await scratch(name)
  spaces.push(space)
  const workspace = join(space.dir, 'ws')
  await mkdir(join(workspace, 'src'), { recursive: true })
  await writeFile(join(workspace, '.gitignore'), '*.log\n.env\n', 'utf8')
  await writeFile(join(workspace, 'src', 'a.js'), 'export const a = 1\n', 'utf8')
  await writeFile(join(workspace, 'src', 'b.js'), 'export const b = 1\n', 'utf8')
  await writeFile(join(workspace, '.env'), 'SECRET=1\n', 'utf8')

  const engine = createEngine({
    rootDir: join(space.dir, 'data'),
    sessionId: 'diff-session',
    workspace,
    backend: createGitSnapshot({
      binary,
      gitDir: join(space.dir, 'meta', 'shadow.git'),
      workTree: workspace,
    }),
    config: normalizeConfig({}),
    now: () => 1_700_000_400_000,
  })
  return { engine, workspace, session: makeSession([{ role: 'user', text: 'go' }]) }
}

test('vs_parent reports modifications, additions and deletions, honouring .gitignore', async () => {
  const { engine, session, workspace } = await setup('diff-parent')
  const root = await engine.initialize(session)

  await writeFile(join(workspace, 'src', 'a.js'), 'export const a = 2\n', 'utf8')
  await writeFile(join(workspace, 'src', 'new.js'), 'export const n = 1\n', 'utf8')
  await writeFile(join(workspace, 'notes.log'), 'ignored\n', 'utf8')
  await writeFile(join(workspace, '.env'), 'SECRET=2\n', 'utf8')
  const saved = await engine.save(session, { label: 'changes' })

  const diff = await engine.diffFor(saved.node.node_id, 'vs_parent')
  const byPath = new Map(diff.changes.map(change => [change.path, change.status]))
  assert.equal(byPath.get('src/a.js'), 'M')
  assert.equal(byPath.get('src/new.js'), 'A', 'an untracked file shows as added')
  assert.equal(byPath.has('notes.log'), false, 'a gitignored file is invisible')
  assert.equal(byPath.has('.env'), false, 'an ignored file is invisible')
  assert.deepEqual(diff.counts, { A: 1, M: 1, D: 0, total: 2 })

  // Deleting a tracked file is a D.
  const { rm } = await import('node:fs/promises')
  await rm(join(workspace, 'src', 'b.js'))
  const second = await engine.save(session, { label: 'deleted b' })
  const diff2 = await engine.diffFor(second.node.node_id, 'vs_parent')
  assert.equal(diff2.changes.find(change => change.path === 'src/b.js')?.status, 'D')
})

test('vs_workspace compares against what is on disk now', async () => {
  const { engine, session, workspace } = await setup('diff-workspace')
  await engine.initialize(session)
  await writeFile(join(workspace, 'src', 'a.js'), 'export const a = 2\n', 'utf8')
  const saved = await engine.save(session, { label: 'A' })

  // Drift after the checkpoint. The comparison runs from the workspace *to* the
  // node, so it answers "what would a restore change?": A = restored/created,
  // D = removed, M = rewritten.
  await writeFile(join(workspace, 'src', 'a.js'), 'export const a = 3\n', 'utf8')
  await writeFile(join(workspace, 'src', 'later.js'), 'later\n', 'utf8')
  const { rm } = await import('node:fs/promises')
  await rm(join(workspace, 'src', 'b.js'))

  const diff = await engine.diffFor(saved.node.node_id, 'vs_workspace')
  const byPath = new Map(diff.changes.map(change => [change.path, change.status]))
  assert.equal(byPath.get('src/a.js'), 'M')
  assert.equal(byPath.get('src/later.js'), 'D', 'a file the restore would delete')
  assert.equal(byPath.get('src/b.js'), 'A', 'a file the restore would recreate, even though it is untracked now')
  assert.equal(diff.mode, 'vs_workspace')
})

test('a single-file diff is produced and clamped', async () => {
  const { engine, session, workspace } = await setup('diff-file')
  await engine.initialize(session)
  await writeFile(join(workspace, 'src', 'a.js'), 'export const a = 2\nexport const b = 2\n', 'utf8')
  const saved = await engine.save(session, { label: 'A' })

  const file = await engine.fileDiff(saved.node.node_id, 'vs_parent', 'src/a.js')
  assert.match(file.text, /-export const a = 1/u)
  assert.match(file.text, /\+export const a = 2/u)
  assert.equal(file.truncated, false)
  assert.equal(Array.isArray(diffRows(file.text)), true)
})

test('the root node has no parent diff', async () => {
  const { engine, session } = await setup('diff-root')
  const root = await engine.initialize(session)
  const diff = await engine.diffFor(root.node.node_id, 'vs_parent')
  assert.deepEqual(diff.changes, [])
  assert.equal(diff.base, null)
})
