/**
 * Compaction-boundary restore: a node whose context boundary was folded away by
 * `compaction/*` gets a fork-based Hard restore instead of being limited to
 * Files only. Also covers the defensive compaction/end baseline realignment.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { branchRestore } from '../src/branch-restore.js'
import { normalizeConfig } from '../src/config.js'
import { boundarySeqOf, contextSeqOf } from '../src/context.js'
import { createEngine } from '../src/engine.js'
import { createHttpSurface } from '../src/http.js'
import { createGitSnapshot } from '../src/snapshot.js'
import { restoreAvailability } from '../src/surface-plan.js'
import { readJson } from '../src/dirs.js'

const BINARY = process.env.CR_GIT_BINARY ?? 'git'

function makeSession(surfaceNodes, events) {
  return {
    seq: events.length,
    surface: { nodes: [...surfaceNodes] },
    header: { id: 'session-fixture', version: 4 },
    inheritedEventCount: 0,
    snapshotEvents: (from, to) => events.slice(from, to),
    eventAt: seq => events[seq],
    deriveMessages: () => [],
  }
}

/** A tiny balanced transcript: turn/start, user/message (surface), turn/end. */
function baseEvents() {
  return [
    { type: 'turn/start', seq: 0, data: { turn: 1 } },
    {
      type: 'user/message',
      seq: 1,
      surfaceOp: 'append',
      data: { id: 'm1', role: 'user', content: [{ type: 'text', text: 'first' }], source: { kind: 'user' } },
    },
    { type: 'turn/end', seq: 2, data: { turn: 1 } },
  ]
}

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'cr-branch-'))
  const workspace = join(root, 'ws')
  await mkdir(workspace, { recursive: true })
  await writeFile(join(workspace, 'a.txt'), 'one\n')
  t.after(() => rm(root, { recursive: true, force: true }))

  const engines = new Map()
  const makeEngine = (sessionId) => {
    const backend = createGitSnapshot({
      binary: BINARY,
      gitDir: join(root, 'sessions', sessionId, 'shadow.git'),
      workTree: workspace,
    })
    return createEngine({
      rootDir: root,
      sessionId,
      workspace,
      backend,
      config: normalizeConfig({}),
    })
  }
  const engineFor = async (sessionId) => {
    if (!engines.has(sessionId)) engines.set(sessionId, makeEngine(sessionId))
    return engines.get(sessionId)
  }
  return { root, workspace, engineFor, makeEngine }
}

// --------------------------------------------------------------- availability

test('a boundary folded by compaction is restorable by fork, not by replace', () => {
  const surface = [0, 2, 4]
  const verdict = restoreAvailability(surface, 1, 3)
  assert.equal(verdict.hard, false, 'an in-place replace cannot target a folded node')
  assert.equal(verdict.hardViaFork, true)
  assert.equal(verdict.forkAtSeq, 3, 'the recorded turn/end boundary is preferred')
  assert.equal(verdict.fs_only.available, true)

  const fallback = restoreAvailability(surface, 1)
  assert.equal(fallback.hardViaFork, true)
  assert.equal(fallback.forkAtSeq, 1, 'an old node without boundary_seq falls back to context_seq')
})

test('a node without context is not offered a fork, and a live boundary keeps replace', () => {
  const noContext = restoreAvailability([0, 1], -1)
  assert.equal(noContext.hard, false)
  assert.equal(noContext.hardViaFork, false)
  assert.equal(noContext.forkAtSeq, null)

  const none = restoreAvailability([0, 1], null)
  assert.equal(none.hardViaFork, false)

  const live = restoreAvailability([0, 1, 4], 1, 3)
  assert.notEqual(live.hard, false)
  assert.equal(live.hardViaFork, false)
  assert.equal(live.forkAtSeq, null)
})

test('boundarySeqOf prefers the latest turn/end and falls back to the context seq', () => {
  const balanced = makeSession([1], baseEvents())
  assert.equal(boundarySeqOf(balanced), 2)
  assert.equal(contextSeqOf(balanced), 1)

  const unbalanced = makeSession([1], baseEvents().slice(0, 2))
  assert.equal(boundarySeqOf(unbalanced), 1, 'no turn/end → same value as context_seq')
})

// ------------------------------------------------------------- branch-restore

test('branch-restore clones the tree, protects dirty work, restores files and starts clean', async t => {
  const { root, workspace, engineFor, makeEngine } = await fixture(t)
  const sourceSession = makeSession([1], baseEvents())
  const sourceEngine = await engineFor('src')
  const init = await sourceEngine.initialize(sourceSession)
  assert.equal(init.node.context_seq, 1)
  assert.equal(init.node.boundary_seq, 2)

  // A second checkpoint with different files, so the restore target is not HEAD.
  await writeFile(join(workspace, 'a.txt'), 'two\n')
  const saved = await sourceEngine.save(sourceSession)
  assert.equal(saved.created, true)
  assert.equal(saved.node.boundary_seq, 2)

  // Unsaved work in the workspace must be protected before files are replaced.
  await writeFile(join(workspace, 'a.txt'), 'unsaved\n')

  const targetSession = makeSession([1], baseEvents())
  const result = await branchRestore({
    dataRoot: root,
    sourceSessionId: 'src',
    targetSessionId: 'tgt',
    nodeId: init.node.node_id,
    engineFor: (sessionId) => engineFor(sessionId),
    sessionFor: (sessionId) => (sessionId === 'src' ? sourceSession : sessionId === 'tgt' ? targetSession : undefined),
  })

  assert.equal(result.ok, true)
  assert.equal(typeof result.backupNodeId, 'string', 'dirty source work was auto-backed up')

  const sourceTree = await readJson(join(root, 'sessions', 'src', 'tree.json'))
  const backup = sourceTree.nodes[result.backupNodeId]
  assert.equal(backup.trigger, 'auto_backup')
  assert.equal(backup.tree_hash !== saved.node.tree_hash, true, 'the backup captured the unsaved state')

  const targetTree = await readJson(join(root, 'sessions', 'tgt', 'tree.json'))
  assert.equal(targetTree.session_id, 'tgt')
  assert.equal(targetTree.workspace, workspace)
  assert.equal(targetTree.head, init.node.node_id)
  assert.deepEqual(targetTree.forked_from, { sessionId: 'src', nodeId: init.node.node_id })
  assert.equal(backup.node_id in targetTree.nodes, true, 'the protective backup travels with the cloned tree')
  assert.equal(existsSync(join(root, 'sessions', 'tgt', 'shadow.git')), true)
  assert.equal(targetTree.nodes[init.node.node_id].context_seq, 1)

  // Files are restored to the target node.
  assert.equal(await readFile(join(workspace, 'a.txt'), 'utf8'), 'one\n')

  // The target starts clean (no Unsaved ghost after switching to the fork).
  const targetEngine = makeEngine('tgt')
  const dirty = await targetEngine.dirty(targetSession)
  assert.equal(dirty.isDirty, false)
  assert.equal(dirty.fsDirty, false)
  assert.equal(dirty.contextDirty, false)

  // The cloned repository is self-contained: removing the source leaves the
  // target able to resolve its own pinned snapshot.
  await rm(join(root, 'sessions', 'src'), { recursive: true, force: true })
  const independent = makeEngine('tgt')
  const treeSha = await independent.backend.treeOf(init.node.fs_ref)
  assert.equal(treeSha, init.node.tree_hash)
  await independent.restoreWorkspace(init.node.node_id)
  assert.equal(await readFile(join(workspace, 'a.txt'), 'utf8'), 'one\n')
})

test('branch-restore refuses a target that already has a tree and leaves the workspace alone', async t => {
  const { root, workspace, engineFor } = await fixture(t)
  const sourceSession = makeSession([1], baseEvents())
  const sourceEngine = await engineFor('src')
  const init = await sourceEngine.initialize(sourceSession)
  const targetSession = makeSession([1], baseEvents())

  await branchRestore({
    dataRoot: root,
    sourceSessionId: 'src',
    targetSessionId: 'tgt',
    nodeId: init.node.node_id,
    engineFor,
    sessionFor: (sessionId) => (sessionId === 'src' ? sourceSession : targetSession),
  })
  const before = await readFile(join(workspace, 'a.txt'), 'utf8')
  await writeFile(join(workspace, 'a.txt'), 'keep-me\n')

  await assert.rejects(
    branchRestore({
      dataRoot: root,
      sourceSessionId: 'src',
      targetSessionId: 'tgt',
      nodeId: init.node.node_id,
      engineFor,
      sessionFor: (sessionId) => (sessionId === 'src' ? sourceSession : targetSession),
    }),
    error => error.code === 'CR_TARGET_HAS_TREE',
  )
  assert.equal(await readFile(join(workspace, 'a.txt'), 'utf8'), 'keep-me\n')
  assert.equal(before, 'one\n')
})

test('branch-restore skips the backup when the source is already clean', async t => {
  const { root, workspace, engineFor } = await fixture(t)
  const sourceSession = makeSession([1], baseEvents())
  const sourceEngine = await engineFor('src')
  const init = await sourceEngine.initialize(sourceSession)
  // Move the workspace away and back so the source tree's baseline matches again.
  await writeFile(join(workspace, 'a.txt'), 'two\n')
  await sourceEngine.save(sourceSession)
  await sourceEngine.restoreWorkspace(init.node.node_id)
  await sourceEngine.syncBaseline(sourceSession)
  // The source tree is now at the init node, its baseline is the init hash, and
  // the workspace matches it: a clean source.
  const clean = await sourceEngine.dirty(sourceSession)
  assert.equal(clean.isDirty, false)

  const targetSession = makeSession([1], baseEvents())
  const result = await branchRestore({
    dataRoot: root,
    sourceSessionId: 'src',
    targetSessionId: 'tgt',
    nodeId: init.node.node_id,
    engineFor,
    sessionFor: (sessionId) => (sessionId === 'src' ? sourceSession : targetSession),
  })
  assert.equal(result.backupNodeId, null, 'a clean source needs no auto-backup')
})

// --------------------------------------------------------- branch-restore HTTP

function fakeServer() {
  const routes = new Map()
  return {
    routes,
    register(route) {
      routes.set(route.path, route)
      return () => routes.delete(route.path)
    },
  }
}

function fakeRequest(method, url, body, headers = {}) {
  const request = new EventEmitter()
  request.method = method
  request.url = url
  request.destroy = () => {}
  request.headers = {
    'content-type': 'application/json',
    'x-cr-tree-client': '1',
    host: '127.0.0.1:60794',
    ...headers,
  }
  if (body !== undefined) {
    queueMicrotask(() => {
      request.emit('data', Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)))
      request.emit('end')
    })
  } else {
    queueMicrotask(() => request.emit('end'))
  }
  return request
}

function fakeResponse() {
  const out = { status: 0, headers: {}, body: null }
  return {
    out,
    writeHead(status, headers) {
      out.status = status
      out.headers = headers ?? {}
    },
    end(body) {
      out.body = body === undefined ? null : String(body)
    },
    on() {},
  }
}

test('POST /cr-tree/branch-restore validates its input, keeps the CSRF gate and requires auth', async () => {
  const calls = []
  const server = fakeServer()
  const http = createHttpSurface({
    server,
    readState: async () => ({ initialized: true }),
    branchRestore: async (params) => {
      calls.push(params)
      return { ok: true, ...params }
    },
  })
  const route = server.routes.get('/cr-tree/branch-restore')
  assert.equal(route.auth, 'required')

  const plain = fakeResponse()
  await route.handler(fakeRequest('POST', '/cr-tree/branch-restore', { sourceSessionId: 'a', targetSessionId: 'b', nodeId: 'n' }, { 'content-type': 'text/plain' }), plain)
  assert.equal(plain.out.status, 415)

  const noHeader = fakeResponse()
  await route.handler(fakeRequest('POST', '/cr-tree/branch-restore', { sourceSessionId: 'a', targetSessionId: 'b', nodeId: 'n' }, { 'x-cr-tree-client': undefined }), noHeader)
  assert.equal(noHeader.out.status, 403)

  const missing = fakeResponse()
  await route.handler(fakeRequest('POST', '/cr-tree/branch-restore', { sourceSessionId: 'a', nodeId: 'n' }), missing)
  assert.equal(missing.out.status, 400)

  const traversal = fakeResponse()
  await route.handler(fakeRequest('POST', '/cr-tree/branch-restore', { sourceSessionId: '../x', targetSessionId: 'b', nodeId: 'n' }), traversal)
  assert.equal(traversal.out.status, 400)

  const same = fakeResponse()
  await route.handler(fakeRequest('POST', '/cr-tree/branch-restore', { sourceSessionId: 'a', targetSessionId: 'a', nodeId: 'n' }), same)
  assert.equal(same.out.status, 400)

  assert.equal(calls.length, 0, 'no rejected request reached the handler')

  const ok = fakeResponse()
  await route.handler(fakeRequest('POST', '/cr-tree/branch-restore', { sourceSessionId: 'a', targetSessionId: 'b', nodeId: 'n1' }), ok)
  assert.equal(ok.out.status, 200)
  assert.deepEqual(calls, [{ sourceSessionId: 'a', targetSessionId: 'b', nodeId: 'n1' }])
  http.dispose()
})

// ------------------------------------------------- compaction/end realignment

test('compaction/end publishes a change even when the baseline was not rewritten', async () => {
  const { createCompactionSync } = await import('../src/compaction-sync.js')
  const published = []
  const invalidated = []
  const engine = {
    realignContextBaseline: async () => null,
    document: async () => ({ nodes: {}, head: null }),
    invalidateDirty: () => { invalidated.push(1) },
  }
  const handle = createCompactionSync({
    engineFor: async () => engine,
    workspaceFor: () => '/ws',
    publish: sessionId => published.push(sessionId),
  })

  await handle({ id: 'session-a' }, { type: 'compaction/end', data: {} })
  assert.deepEqual(published, ['session-a'], 'the panel is told to refresh after compaction')
  assert.equal(invalidated.length, 1, 'the cached dirty snapshot is dropped')

  // A failed compaction must not wake the panel, and unrelated events are ignored.
  await handle({ id: 'session-a' }, { type: 'compaction/end', data: { error: { message: 'boom' } } })
  await handle({ id: 'session-a' }, { type: 'compaction/start', data: {} })
  assert.deepEqual(published, ['session-a'])

  // A session without a checkpoint tree is not broadcast to.
  const noTree = {
    realignContextBaseline: async () => null,
    document: async () => { throw new Error('not initialized') },
    invalidateDirty: () => { throw new Error('should not invalidate') },
  }
  const handleOrphan = createCompactionSync({
    engineFor: async () => noTree,
    workspaceFor: () => '/ws',
    publish: sessionId => published.push(sessionId),
    warn: () => {},
  })
  await handleOrphan({ id: 'session-b' }, { type: 'compaction/end', data: {} })
  assert.deepEqual(published, ['session-a'])
})

test('realignContextBaseline re-pins after a compaction summary replaces the tail', async t => {
  const { workspace, engineFor } = await fixture(t)
  const session = makeSession([1], baseEvents())
  const engine = await engineFor('src')
  const init = await engine.initialize(session)
  assert.equal(init.node.context_seq, 1)

  const summary = {
    type: 'user/message',
    seq: 4,
    surfaceOp: { op: 'replace', startSeq: 1, endSeq: 1 },
    data: {
      id: 'm4',
      role: 'user',
      content: [{ type: 'text', text: '[compacted]' }],
      source: { kind: 'compact-checkpoint' },
    },
  }
  const compactedEvents = [
    { type: 'turn/start', seq: 0, data: { turn: 1 } },
    { type: 'user/message', seq: 1, surfaceOp: 'append', data: { id: 'm1', role: 'user', content: [{ type: 'text', text: 'first' }], source: { kind: 'user' } } },
    { type: 'turn/end', seq: 2, data: { turn: 1 } },
    { type: 'compaction/start', seq: 3, data: { compactionId: 'c1', turn: null } },
    summary,
  ]
  const compacted = makeSession([4], compactedEvents)

  // The files did not move: only the surface tail changed to the summary.
  const realigned = await engine.realignContextBaseline(compacted)
  assert.equal(realigned.contextSeq, 4)
  assert.equal(realigned.treeHash, init.node.tree_hash)
  const dirty = await engine.dirty(compacted)
  assert.equal(dirty.isDirty, false, 'compaction alone must not show as unsaved work')

  // A changed workspace still reports dirty and blocks realignment.
  await writeFile(join(workspace, 'a.txt'), 'edited\n')
  const changed = makeSession([4], compactedEvents)
  const blocked = await engine.realignContextBaseline(changed)
  assert.equal(blocked, null, 'a modified workspace is real work, not a compaction')
})

test('realignContextBaseline ignores a non-compaction tail change', async t => {
  const { engineFor } = await fixture(t)
  const engine = await engineFor('src')
  const init = await engine.initialize(makeSession([1], baseEvents()))

  const events = [
    { type: 'turn/start', seq: 0, data: { turn: 1 } },
    { type: 'user/message', seq: 1, surfaceOp: 'append', data: { id: 'm1', role: 'user', content: [{ type: 'text', text: 'first' }], source: { kind: 'user' } } },
    { type: 'turn/end', seq: 2, data: { turn: 1 } },
    {
      type: 'user/message',
      seq: 3,
      surfaceOp: 'append',
      data: { id: 'm3', role: 'user', content: [{ type: 'text', text: 'typed by the user' }], source: { kind: 'user' } },
    },
  ]
  const normal = makeSession([3], events)
  const result = await engine.realignContextBaseline(normal)
  assert.equal(result, null, 'a normal new user message stays unsaved work')
  const tree = await engine.document()
  assert.equal(tree.sync.context_seq, init.node.context_seq)
})
