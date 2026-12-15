/**
 * Global storage inventory and purging.
 *
 * Everything here works on a real scratch directory tree so the recursive size
 * walk, the broken-directory tolerance, and the delete semantics are exercised
 * against the filesystem rather than a mock.
 */

import assert from 'node:assert/strict'
import { mkdir, readFile, stat, utimes, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { after, before, test } from 'node:test'

import {
  assertSessionId,
  directorySize,
  listStorage,
  purgeStorage,
  sessionStorageDir,
} from '../src/storage.js'
import { scratch, TEST_ROOT } from './helpers.js'

const spaces = []

before(async () => {
  await mkdir(TEST_ROOT, { recursive: true })
})

after(async () => {
  for (const space of spaces) await space.cleanup()
})

async function scratchRoot(name) {
  const space = await scratch(name)
  spaces.push(space)
  return space
}

function treeDocument(sessionId, workspace, nodeCount) {
  const nodes = {}
  for (let index = 1; index <= nodeCount; index += 1) {
    nodes[`n_${index}`] = {
      node_id: `n_${index}`,
      parent_id: index === 1 ? null : 'n_1',
      fs_ref: `c${index}`,
      context_ref: `ctx${index}`,
      timestamp: 1_700_000_000_000 + index,
      trigger: index === 1 ? 'init' : 'manual',
      label: null,
      summary: null,
      context_seq: index,
      tree_hash: `t${index}`,
    }
  }
  return { version: 1, session_id: sessionId, workspace, created_at: 1, head: 'n_1', nodes, temps: [] }
}

test('directorySize walks nested directories', async () => {
  const space = await scratchRoot('storage-size')
  const root = space.dir
  await mkdir(join(root, 'a', 'b', 'c'), { recursive: true })
  await writeFile(join(root, 'a', 'one.txt'), 'x'.repeat(100))
  await writeFile(join(root, 'a', 'b', 'two.txt'), 'y'.repeat(250))
  await writeFile(join(root, 'a', 'b', 'c', 'three.txt'), 'z'.repeat(1000))

  const size = await directorySize(root)
  assert.equal(size, 100 + 250 + 1000)
})

test('directorySize reports zero for a missing directory', async () => {
  const space = await scratchRoot('storage-missing')
  assert.equal(await directorySize(join(space.dir, 'nope')), 0)
})

test('directorySize never follows symlinks', async t => {
  const space = await scratchRoot('storage-symlink')
  const root = space.dir
  const real = join(root, 'real')
  await mkdir(real, { recursive: true })
  await writeFile(join(real, 'payload.bin'), 'p'.repeat(300))

  // A directory symlink and a file symlink, both pointing at real content.
  try {
    const { symlink } = await import('node:fs/promises')
    await symlink(real, join(root, 'dir-link'), 'dir')
    await symlink(join(real, 'payload.bin'), join(root, 'file-link'), 'file')
  } catch (error) {
    // Windows needs Developer Mode or elevation for symlinks.
    t.skip(`symlinks unavailable here: ${error.code ?? error.message}`)
    return
  }

  const size = await directorySize(root)
  assert.equal(size, 300, 'only the real directory is counted, exactly once')
})

test('the inventory reports totals, ordering, current flag and broken dirs', async () => {
  const space = await scratchRoot('storage-list')
  const root = join(space.dir, 'root')
  const older = join(root, 'sessions', 'session-older')
  const newer = join(root, 'sessions', 'session-newer')
  const broken = join(root, 'sessions', 'session-broken')

  await mkdir(join(older, 'contexts'), { recursive: true })
  await writeFile(join(older, 'tree.json'), JSON.stringify(treeDocument('session-older', 'C:\\ws\\older', 2)))
  await writeFile(join(older, 'contexts', 'ctx.json'), 'c'.repeat(500))

  await mkdir(newer, { recursive: true })
  await writeFile(join(newer, 'tree.json'), JSON.stringify(treeDocument('session-newer', 'C:\\ws\\newer', 1)))

  await mkdir(broken, { recursive: true })
  await writeFile(join(broken, 'orphan.bin'), 'o'.repeat(64))
  await writeFile(join(broken, 'tree.json'), '{ this is not json')

  // Distinct timestamps so the ordering assertion is meaningful. A damaged tree
  // has no readable mtime of its own, so it falls back to the directory's.
  await utimes(join(older, 'tree.json'), new Date(1_700_000_000_000), new Date(1_700_000_000_000))
  await utimes(join(newer, 'tree.json'), new Date(1_700_000_900_000), new Date(1_700_000_900_000))
  await utimes(broken, new Date(1_600_000_000_000), new Date(1_600_000_000_000))

  const listing = await listStorage(root, { currentSessionId: 'session-newer' })
  assert.equal(listing.sessions.length, 3)
  assert.deepEqual(listing.sessions.map(entry => entry.session_id), [
    'session-newer',
    'session-older',
    'session-broken',
  ])
  assert.equal(listing.sessions[0].is_current, true)
  assert.equal(listing.sessions[0].workspace, 'C:\\ws\\newer')
  assert.equal(listing.sessions[0].node_count, 1)
  assert.equal(listing.sessions[1].node_count, 2)
  assert.equal(listing.sessions[1].size_bytes >= 500, true)

  const damaged = listing.sessions[2]
  assert.equal(damaged.readable, false)
  assert.equal(damaged.workspace, null)
  assert.equal(damaged.node_count, 0)
  assert.equal(damaged.size_bytes >= 64, true)

  const total = listing.sessions.reduce((sum, entry) => sum + entry.size_bytes, 0)
  assert.equal(listing.total_bytes, total)
})

test('an absent storage root lists as empty', async () => {
  const space = await scratchRoot('storage-empty')
  const listing = await listStorage(join(space.dir, 'nothing-here'))
  assert.deepEqual(listing.sessions, [])
  assert.equal(listing.total_bytes, 0)
})

test('purging removes exactly one session directory', async () => {
  const space = await scratchRoot('storage-purge')
  const root = join(space.dir, 'root')
  const keep = join(root, 'sessions', 'session-keep')
  const drop = join(root, 'sessions', 'session-drop')
  await mkdir(keep, { recursive: true })
  await mkdir(join(drop, 'shadow.git', 'objects'), { recursive: true })
  await writeFile(join(keep, 'tree.json'), '{}')
  await writeFile(join(drop, 'tree.json'), '{}')
  await writeFile(join(drop, 'shadow.git', 'objects', 'blob'), 'b'.repeat(32))

  assert.equal(await purgeStorage(root, 'session-drop'), true)
  await assert.rejects(stat(drop), /ENOENT/u)
  assert.equal(await readFile(join(keep, 'tree.json'), 'utf8'), '{}', 'the neighbour survives')
  assert.equal(await purgeStorage(root, 'session-drop'), false, 'a second purge is a no-op')
})

test('purging the current session leaves its workspace alone', async () => {
  const space = await scratchRoot('storage-workspace')
  const root = join(space.dir, 'root')
  const workspace = join(space.dir, 'ws')
  const session = join(root, 'sessions', 'session-live')
  await mkdir(session, { recursive: true })
  await mkdir(workspace, { recursive: true })
  await writeFile(join(session, 'tree.json'), '{}')
  await writeFile(join(workspace, 'app.js'), 'console.log(1)\n')

  await purgeStorage(root, 'session-live')

  assert.equal(await readFile(join(workspace, 'app.js'), 'utf8'), 'console.log(1)\n')
})

test('session ids cannot escape the storage root', () => {
  assert.equal(assertSessionId('session-24183765-027f-4e12'), 'session-24183765-027f-4e12')
  for (const bad of ['..', '.', '', 'a/b', 'a\\b', '../etc', '.hidden', 'x'.repeat(200)]) {
    assert.throws(() => assertSessionId(bad), error => error.code === 'CR_INVALID_SESSION_ID', String(bad))
  }
})

test('resolving a session directory stays inside the root', () => {
  // `join('C:', ...)` is absolute on Windows but relative on POSIX, where it
  // resolves against the cwd. Use an absolute root on every platform: the
  // resolver's contract is to return the resolved session directory.
  const root = resolve('/data/cr-tree')
  assert.equal(sessionStorageDir(root, 'session-a'), join(root, 'sessions', 'session-a'))
  assert.throws(() => sessionStorageDir(root, '../escape'), /not a valid session id/u)
})
