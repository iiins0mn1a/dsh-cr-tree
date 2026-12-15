/**
 * Real-git integration tests for the shadow snapshot backend.
 *
 * The two non-negotiables from the design notes
 *   1. a restore leaves the workspace's own `.git/` directory intact, and
 *   2. a restore leaves `.gitignore`d files (`.env`) intact.
 */

import assert from 'node:assert/strict'
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { after, before, test } from 'node:test'

import { createGitSnapshot } from '../src/snapshot.js'
import { runGit } from '../src/git-exec.js'
import { gitForTest, scratch, TEST_ROOT } from './helpers.js'

/** @type {string} */
let binary
/** @type {{ dir: string, cleanup: () => Promise<void> }} */
let space
/** @type {string} */
let workspace
/** @type {string} */
let gitDir
/** @type {ReturnType<typeof createGitSnapshot>} */
let backend

before(async () => {
  await mkdir(TEST_ROOT, { recursive: true })
  binary = await gitForTest()
  space = await scratch('snapshot')
  workspace = join(space.dir, 'ws')
  gitDir = join(space.dir, 'meta', 'shadow.git')

  await mkdir(join(workspace, '.git', 'objects'), { recursive: true })
  await writeFile(join(workspace, '.git', 'config'), '[core]\n\trepositoryformatversion = 0\n', 'utf8')
  await writeFile(join(workspace, '.gitignore'), '*.log\n.env\n', 'utf8')
  await writeFile(join(workspace, 'README.md'), 'v1\n', 'utf8')
  await mkdir(join(workspace, 'src'), { recursive: true })
  await writeFile(join(workspace, 'src', 'a.txt'), 'a1\n', 'utf8')
  await writeFile(join(workspace, '.env'), 'SECRET=1\n', 'utf8')
  await writeFile(join(workspace, 'app.log'), 'noise\n', 'utf8')
  await mkdir(join(workspace, 'ignored-dir'), { recursive: true })
  await writeFile(join(workspace, 'ignored-dir', 'cache.log'), 'cache\n', 'utf8')

  backend = createGitSnapshot({ binary, gitDir, workTree: workspace })
  await backend.ensureRepository()
})

after(async () => {
  await space?.cleanup()
})

test('capture records tracked files and skips ignored ones', async () => {
  const capture = await backend.capture()
  assert.match(capture.treeSha, /^[0-9a-f]{40}$/u)
  // README.md, .gitignore, src/a.txt
  assert.equal(capture.files, 3)
})

test('a restore reproduces the snapshot exactly and protects ignored state', async () => {
  const first = await backend.capture()
  const ref = await backend.pin(first.treeSha, 'n_first', 'first snapshot')

  // Mutate the workspace the way real work would.
  await writeFile(join(workspace, 'README.md'), 'v2\n', 'utf8')
  await rm(join(workspace, 'src', 'a.txt'))
  await writeFile(join(workspace, 'extra.txt'), 'scratch\n', 'utf8')
  await mkdir(join(workspace, 'feature'), { recursive: true })
  await writeFile(join(workspace, 'feature', 'new.js'), 'export {}\n', 'utf8')
  // Ignored state a restore must NOT touch.
  await writeFile(join(workspace, '.env'), 'SECRET=2\n', 'utf8')
  await writeFile(join(workspace, 'app.log'), 'more noise\n', 'utf8')
  await mkdir(join(workspace, '.git', 'refs'), { recursive: true })
  await writeFile(join(workspace, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8')

  const second = await backend.capture()
  assert.notEqual(second.treeSha, first.treeSha)

  await backend.restore(ref)

  // 1. Exact content restore.
  assert.equal(await readFile(join(workspace, 'README.md'), 'utf8'), 'v1\n')
  assert.equal(await readFile(join(workspace, 'src', 'a.txt'), 'utf8'), 'a1\n')

  // 2. Files created after the snapshot are gone.
  await assert.rejects(stat(join(workspace, 'extra.txt')), /ENOENT/u)
  await assert.rejects(stat(join(workspace, 'feature')), /ENOENT/u)

  // 3. The workspace's own .git directory survives, intact.
  assert.equal((await stat(join(workspace, '.git'))).isDirectory(), true)
  assert.equal(await readFile(join(workspace, '.git', 'config'), 'utf8'), '[core]\n\trepositoryformatversion = 0\n')
  assert.equal(await readFile(join(workspace, '.git', 'HEAD'), 'utf8'), 'ref: refs/heads/main\n')

  // 4. Ignored files are untouched by the restore.
  assert.equal(await readFile(join(workspace, '.env'), 'utf8'), 'SECRET=2\n')
  assert.equal(await readFile(join(workspace, 'app.log'), 'utf8'), 'more noise\n')
  assert.equal(await readFile(join(workspace, 'ignored-dir', 'cache.log'), 'utf8'), 'cache\n')
})

test('restoring is idempotent and matches the recorded tree id', async () => {
  const capture = await backend.capture()
  const ref = await backend.pin(capture.treeSha, 'n_idem', 'idempotent')
  await writeFile(join(workspace, 'README.md'), 'drifted\n', 'utf8')
  await backend.restore(ref)
  const afterRestore = await backend.capture()
  assert.equal(afterRestore.treeSha, capture.treeSha)
  assert.equal(await backend.treeOf(ref), capture.treeSha)
})

test('the shadow repository never writes into the workspace', async () => {
  const entries = await readdir(workspace)
  assert.equal((await stat(join(workspace, '.git'))).isDirectory(), true)
  assert.equal(entries.includes('shadow.git'), false)
  // git's own metadata lives where we put it, not in the workspace.
  assert.equal((await stat(join(gitDir, 'config'))).isDirectory(), false)
})

test('pins are listed and removable', async () => {
  const capture = await backend.capture()
  await backend.pin(capture.treeSha, 'n_gc', 'garbage candidate')
  assert.equal((await backend.listPinnedRefs()).includes('n_gc'), true)
  await backend.removePin('n_gc')
  assert.equal((await backend.listPinnedRefs()).includes('n_gc'), false)
})

test('a non-git workspace is snapshotted without inventing a repository', async () => {
  const plain = await scratch('snapshot-plain')
  try {
    const plainWork = join(plain.dir, 'ws')
    await mkdir(plainWork, { recursive: true })
    await writeFile(join(plainWork, 'index.txt'), 'hello\n', 'utf8')

    const plainBackend = createGitSnapshot({
      binary,
      gitDir: join(plain.dir, 'meta', 'shadow.git'),
      workTree: plainWork,
    })
    await plainBackend.ensureRepository()
    const capture = await plainBackend.capture()
    const ref = await plainBackend.pin(capture.treeSha, 'n_plain', 'plain')
    await writeFile(join(plainWork, 'index.txt'), 'changed\n', 'utf8')
    await plainBackend.restore(ref)

    assert.equal(await readFile(join(plainWork, 'index.txt'), 'utf8'), 'hello\n')
    assert.deepEqual(await readdir(plainWork), ['index.txt'])
  } finally {
    await plain.cleanup()
  }
})

test('session data inside the workspace stays out of captures', async () => {
  const plain = await scratch('snapshot-inside')
  try {
    const work = join(plain.dir, 'ws')
    const sessionDir = join(work, 'cr-tree', 'sessions', 'sess')
    const gitDir = join(sessionDir, 'shadow.git')
    await mkdir(join(sessionDir, 'contexts'), { recursive: true })
    await writeFile(join(work, 'a.txt'), 'a\n', 'utf8')
    await writeFile(join(sessionDir, 'tree.json'), '{"x":1}\n', 'utf8')
    await writeFile(join(sessionDir, 'contexts', 'c.json'), 'ctx\n', 'utf8')

    const inside = createGitSnapshot({ binary, gitDir, workTree: work })
    await inside.ensureRepository()
    const capture = await inside.capture()
    const listing = await runGit(binary, inside.location, ['ls-tree', '-r', '--name-only', capture.treeSha])
    const files = listing.split('\n').filter(Boolean)

    assert.deepEqual(files, ['a.txt'])
  } finally {
    await plain.cleanup()
  }
})
