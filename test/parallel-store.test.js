/**
 * Regression test for the composer send path.
 *
 * The reported bug was `ReferenceError: result is not defined`: `startParallel`
 * returned a `const` that only existed inside its `try` block, so every click on
 * `⑂ 发 ×2` failed after the request had already been sent. The store is
 * extracted from the shipped client bundle (a dynamic client half cannot be
 * imported) and driven with injected network seams.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'index.client.js'), 'utf8')

// Both halves are extracted: the parallel view now projects the shared
// session store, so the slice must include it.
const region = source.slice(
  source.indexOf('// #region session-store'),
  source.indexOf('// #endregion parallel-store'),
)
assert.ok(region.length > 0, 'the session/parallel store regions must exist')

const { createSessionStore, createParallelStore } = new Function(
  `${region}\n  return { createSessionStore, createParallelStore }\n`,
)()

const CONFIG = Object.freeze({
  enabled: true,
  count: 2,
  autoVerify: true,
  criteria: '',
  autoAdopt: false,
})

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    map,
  }
}

function makeStore(overrides = {}) {
  const calls = []
  const store = createParallelStore({
    api: '/cr-tree',
    configKey: 'dsh-cr-tree:parallel-config',
    storage: memoryStorage(),
    enableStream: false,
    loadConfig: () => ({ ...CONFIG }),
    post: async (url, body) => {
      calls.push({ url, body })
      return {
        ok: true,
        runId: 'run-1',
        parallelRun: { runId: 'run-1', status: 'preparing', trials: [] },
      }
    },
    get: async () => ({ parallelRun: { runId: 'run-1', status: 'running', trials: [] } }),
    ...overrides,
  })
  return { store, calls }
}

test('sending returns the posted payload instead of throwing a ReferenceError', async () => {
  const { store, calls } = makeStore()
  const result = await store.startParallel('s1', { prompt: 'do it', count: 2 })

  assert.equal(result.runId, 'run-1', 'the send path resolves with the server payload')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, '/cr-tree/parallel')
  assert.equal(calls[0].body.prompt, 'do it')
  assert.equal(store.snapshot('s1').run.runId, 'run-1', 'the run snapshot is updated immediately')
})

test('a rejected send records the server error and rethrows', async () => {
  const { store } = makeStore({
    post: async () => { throw new Error('HTTP 409 · 该会话已有并行试错在运行') },
  })
  await assert.rejects(store.startParallel('s1', { prompt: 'p' }), /409/)
  assert.match(store.snapshot('s1').error, /409/u)
})

test('a slow refresh does not clobber the immediate snapshot', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  const { store } = makeStore({
    get: async () => {
      await gate
      return { parallelRun: { runId: 'run-1', status: 'completed', trials: [] } }
    },
  })
  await store.startParallel('s1', { prompt: 'p' })
  assert.equal(store.snapshot('s1').run.runId, 'run-1')
  release()
})

test('cancel and adopt post to their routes', async () => {
  const { store, calls } = makeStore()
  await store.cancelParallel('s1')
  await store.adoptNode('s1', 'trial-0')
  assert.deepEqual(calls.map(call => call.url), ['/cr-tree/parallel/cancel', '/cr-tree/parallel/adopt'])
  assert.equal(calls[1].body.nodeId, 'trial-0')
})

test('an adopt failure surfaces inline and rethrows', async () => {
  const { store } = makeStore({
    post: async (url) => {
      if (url.endsWith('/adopt')) throw new Error('HTTP 500 · bad node')
      return { ok: true }
    },
  })
  await assert.rejects(store.adoptNode('s1', 'nope'), /500/)
  assert.match(store.snapshot('s1').error, /bad node/u)
})

test('config persists to the injected storage and notifies subscribers', () => {
  const storage = memoryStorage()
  const store = createParallelStore({
    api: '/cr-tree',
    configKey: 'dsh-cr-tree:parallel-config',
    storage,
    enableStream: false,
    loadConfig: () => ({ ...CONFIG }),
    post: async () => ({ ok: true }),
    get: async () => ({}),
  })
  let seen = null
  store.subscribeConfig(value => { seen = value })
  store.setConfig({ count: 3 })
  assert.equal(seen.count, 3)
  assert.match(storage.getItem('dsh-cr-tree:parallel-config'), /"count":3/u)
})

test('a completed run can be dismissed and stays dismissed per run id', async () => {
  const { store } = makeStore()
  await store.startParallel('s1', { prompt: 'p' })
  assert.equal(store.snapshot('s1').dismissed, false)
  store.dismiss('s1', 'run-1')
  assert.equal(store.snapshot('s1').dismissed, true)
  store.dismiss('s1', 'run-2')
  assert.equal(store.snapshot('s1').dismissed, true, 'a different run id does not un-dismiss this one')
})

test('initialization starts false and flips once the state says so', async () => {
  let initialized = false
  const { store } = makeStore({
    get: async () => ({ initialized, parallelRun: null }),
  })
  const seen = []
  store.subscribeRun('s1', snapshot => seen.push(snapshot.initialized))

  assert.equal(store.snapshot('s1').initialized, false, 'unknown sessions are not initialized')
  await store.refresh('s1')
  assert.equal(store.snapshot('s1').initialized, false)

  initialized = true
  await store.refresh('s1')
  assert.equal(store.snapshot('s1').initialized, true, 'the composer controls appear without a reload')
  assert.deepEqual(seen, [false, true], 'subscribers were notified both times')
})

test('a failing state read keeps the last known initialization', async () => {
  let fail = false
  const { store } = makeStore({
    get: async () => {
      if (fail) throw new Error('HTTP 500 · boom')
      return { initialized: true, parallelRun: null }
    },
  })
  await store.refresh('s1')
  assert.equal(store.snapshot('s1').initialized, true)
  fail = true
  await store.refresh('s1')
  assert.equal(store.snapshot('s1').initialized, true)
  assert.match(store.snapshot('s1').error, /500/u)
})
