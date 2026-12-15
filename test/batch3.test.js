/**
 * Batch 3: one shared SSE per session, bounded locks, atomic-write cleanup and
 * the short-lived dirty cache.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'

import { normalizeConfig } from '../src/config.js'
import { lockCount, withLock, writeJsonAtomic } from '../src/dirs.js'
import { createEngine } from '../src/engine.js'
import { createGitSnapshot } from '../src/snapshot.js'
import { addNode, createTree } from '../src/tree.js'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'index.client.js'), 'utf8')
const region = source.slice(
  source.indexOf('// #region session-store'),
  source.indexOf('// #endregion parallel-store'),
)
const { createSessionStore } = new Function(`${region}\n  return { createSessionStore }\n`)()

/** A fake EventSource that records listeners and close(). */
function fakeStream() {
  const streams = []
  const make = () => {
    const listeners = new Map()
    const stream = {
      closed: false,
      addEventListener(type, handler) {
        listeners.set(type, handler)
      },
      fire(type, event) {
        const handler = listeners.get(type)
        if (handler !== undefined) handler(event)
      },
      close() {
        stream.closed = true
      },
    }
    streams.push(stream)
    return stream
  }
  return { streams, open: make }
}

test('many subscribers share one EventSource and one state read', async () => {
  const { streams, open } = fakeStream()
  let reads = 0
  let release = null
  const store = createSessionStore({
    api: '/cr-tree',
    enableStream: true,
    openStream: () => open(),
    get: async () => {
      reads += 1
      await new Promise((resolve) => { release = resolve })
      return { initialized: true, parallelRun: null }
    },
  })

  const offA = store.acquire('s1')
  const offB = store.acquire('s1')
  const offC = store.acquire('s1')
  assert.equal(streams.length, 1, 'exactly one connection per session')

  // Three concurrent refreshes collapse into the one in-flight read.
  const pending = [store.refresh('s1'), store.refresh('s1'), store.refresh('s1')]
  assert.equal(reads, 1)
  release()
  await Promise.all(pending)
  assert.equal(reads, 1)

  const seen = []
  const offListen = store.subscribe('s1', state => seen.push(state))
  assert.equal(seen.length, 1, 'a late subscriber receives the cache immediately')
  assert.equal(seen[0].initialized, true)

  offListen()
  offA()
  offB()
  assert.equal(streams[0].closed, false, 'still one live subscriber')
  offC()
  assert.equal(streams[0].closed, true, 'the last release closes the stream')
  assert.equal(store.refCount('s1'), 0)
})

test('a change event refreshes once; an error event never does', async () => {
  const { streams, open } = fakeStream()
  let reads = 0
  const store = createSessionStore({
    api: '/cr-tree',
    enableStream: true,
    openStream: () => open(),
    get: async () => {
      reads += 1
      return { initialized: true }
    },
  })
  const release = store.acquire('s2')
  await store.refresh('s2')
  const before = reads

  streams[0].fire('change')
  // No `error` listener exists at all: a native error must not trigger a read.
  assert.equal(typeof streams[0].fire, 'function')
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(reads, before + 1, 'change triggers exactly one read')

  const afterChange = reads
  streams[0].fire('error', { type: 'error' })
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(reads, afterChange, 'error alone never reloads')

  release()
})

test('reconnects sync at most once per throttle window', async () => {
  const { streams, open } = fakeStream()
  let reads = 0
  let clock = 0
  const store = createSessionStore({
    api: '/cr-tree',
    enableStream: true,
    openStream: () => open(),
    now: () => clock,
    openThrottleMs: 1500,
    get: async () => {
      reads += 1
      return { initialized: true }
    },
  })
  const release = store.acquire('s3')
  await new Promise(resolve => setTimeout(resolve, 5))
  const base = reads

  streams[0].fire('open', { data: undefined })
  streams[0].fire('open', { data: undefined })
  await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(reads, base + 1, 'two quick reconnects collapse to one sync')

  clock = 5000
  streams[0].fire('open', { data: undefined })
  await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(reads, base + 2, 'a later reconnect syncs again')

  release()
  assert.equal(streams[0].closed, true)
})

// ------------------------------------------------------------------- locks

test('withLock drops its entry once the queue drains', async () => {
  const before = lockCount()
  const first = withLock('cr-lock-a', async () => 1)
  const second = withLock('cr-lock-a', async () => 2)
  assert.deepEqual(await Promise.all([first, second]), [1, 2])
  // Let the tail microtask settle.
  await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(lockCount(), before, 'no settled lock promise is retained')
})

test('a failed atomic write leaves no temp file behind', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'cr-atomic-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  // Rename fails when the destination is an existing directory.
  const target = join(dir, 'blocked')
  await mkdir(target, { recursive: true })
  await assert.rejects(writeJsonAtomic(target, { a: 1 }))
  const leftovers = (await readdir(dir)).filter(name => name.includes('.tmp-'))
  assert.deepEqual(leftovers, [])
})

// ------------------------------------------------------------- dirty cache

test('dirty() caches within the TTL and invalidates on write', async t => {
  const root = await mkdtemp(join(tmpdir(), 'cr-dirty-'))
  const workspace = join(root, 'ws')
  await mkdir(workspace, { recursive: true })
  await writeFile(join(workspace, 'a.txt'), 'alpha\n')
  const realBackend = createGitSnapshot({ binary: 'git', gitDir: join(root, 'shadow.git'), workTree: workspace })
  await realBackend.ensureRepository()
  let captures = 0
  const backend = {
    ...realBackend,
    capture: async (...args) => {
      captures += 1
      return realBackend.capture(...args)
    },
  }
  let clock = 1_000
  const engine = createEngine({
    rootDir: join(root, 'data'),
    sessionId: 'sess',
    workspace,
    backend,
    config: normalizeConfig({}),
    now: () => clock,
  })
  const cap = await realBackend.capture()
  const ref = await realBackend.pin(cap.treeSha, 'base', 'cr base')
  const tree = createTree({ sessionId: 'sess', workspace, now: () => 1 })
  addNode(tree, {
    node_id: 'base',
    parent_id: null,
    fs_ref: ref,
    context_ref: 'c_base',
    timestamp: 1,
    trigger: 'init',
    label: 'init',
    summary: '',
    context_seq: 0,
    tree_hash: cap.treeSha,
  })
  tree.head = 'base'
  await mkdir(engine.paths.dir, { recursive: true })
  await writeJsonAtomic(engine.paths.tree, tree)
  t.after(() => rm(root, { recursive: true, force: true }))

  const session = { log: [], surface: { nodes: [] } }
  await engine.dirty(session)
  const afterFirst = captures
  clock += 500
  await engine.dirty(session)
  await engine.dirty(session)
  assert.equal(captures, afterFirst, 'reads inside the TTL reuse the cache')

  clock += 5_000
  await engine.dirty(session)
  assert.equal(captures, afterFirst + 1, 'the TTL expires after 1.5s of real time')

  // A tree write invalidates immediately, regardless of the TTL.
  await engine.syncBaseline(session)
  const beforeWrite = captures
  await engine.dirty(session)
  assert.equal(captures, beforeWrite + 1, 'a write forces a fresh capture')
})
