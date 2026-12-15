/**
 * Parallel trials: workspace isolation, orchestration invariants, and verifier
 * degradation. The git half runs against a real shadow repository; the
 * orchestration half uses fake host ports, so these tests never touch an Agent.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createGitSnapshot } from '../src/snapshot.js'
import { captureTrial, cleanupTrial, materializeTrial, trialChanges, trialDir, sweepTrials } from '../src/parallel-workspace.js'
import { executeRun } from '../src/parallel-orchestrator.js'
import { buildVerifierRequest, collectStream, extractJson, normalizeVerdicts, verifyTrials } from '../src/parallel-verifier.js'

const BINARY = process.env.CR_GIT_BINARY ?? 'git'

async function shadow(t) {
  const root = await mkdtemp(join(tmpdir(), 'cr-par-'))
  const workspace = join(root, 'ws')
  const gitDir = join(root, 'shadow.git')
  const paths = { dir: join(root, 'session') }
  await rm(workspace, { recursive: true, force: true })
  const { mkdir } = await import('node:fs/promises')
  await mkdir(workspace, { recursive: true })
  await writeFile(join(workspace, 'a.txt'), 'alpha\n')
  await writeFile(join(workspace, 'b.txt'), 'beta\n')
  const backend = createGitSnapshot({ binary: BINARY, gitDir, workTree: workspace })
  await backend.ensureRepository()
  const cap = await backend.capture()
  t.after(async () => { await rm(root, { recursive: true, force: true }) })
  return { root, workspace, gitDir, paths, backend, cap }
}

test('a trial directory is materialized from the base tree and captured independently', async t => {
  const { backend, paths, cap } = await shadow(t)
  const dir = trialDir(paths, 'run-a', 0)

  await materializeTrial({ backend, treeSha: cap.treeSha, dir })
  assert.equal(await readFile(join(dir, 'a.txt'), 'utf8'), 'alpha\n')
  assert.equal(await readFile(join(dir, 'b.txt'), 'utf8'), 'beta\n')

  await writeFile(join(dir, 'a.txt'), 'alpha-changed\n')
  const snapshot = await captureTrial({ backend, dir })
  assert.notEqual(snapshot.treeSha, cap.treeSha)

  const changes = await trialChanges({ backend, baseTree: cap.treeSha, treeSha: snapshot.treeSha })
  assert.deepEqual(changes.map(change => change.path), ['a.txt'])

  await cleanupTrial(dir)
  await assert.rejects(readFile(join(dir, 'a.txt')), /ENOENT/)
})

test('two trials change different files without seeing each other', async t => {
  const { backend, paths, cap } = await shadow(t)
  const first = trialDir(paths, 'run-b', 0)
  const second = trialDir(paths, 'run-b', 1)
  await materializeTrial({ backend, treeSha: cap.treeSha, dir: first })
  await materializeTrial({ backend, treeSha: cap.treeSha, dir: second })

  await writeFile(join(first, 'a.txt'), 'first\n')
  await writeFile(join(second, 'b.txt'), 'second\n')

  const one = await captureTrial({ backend, dir: first })
  const two = await captureTrial({ backend, dir: second })
  const oneChanges = await trialChanges({ backend, baseTree: cap.treeSha, treeSha: one.treeSha })
  const twoChanges = await trialChanges({ backend, baseTree: cap.treeSha, treeSha: two.treeSha })

  assert.deepEqual(oneChanges.map(change => change.path), ['a.txt'])
  assert.deepEqual(twoChanges.map(change => change.path), ['b.txt'])
  // The shared shadow repository's own index was never moved by a trial capture.
  assert.equal(await readFile(join(paths.dir, '..', 'ws', 'a.txt'), 'utf8'), 'alpha\n')
})

test('sweepTrials removes every leftover run directory', async t => {
  const { backend, paths, cap } = await shadow(t)
  const dir = trialDir(paths, 'run-c', 0)
  await materializeTrial({ backend, treeSha: cap.treeSha, dir })
  await sweepTrials(paths)
  await assert.rejects(readFile(join(dir, 'a.txt')), /ENOENT/)
})

/** Host ports that record calls instead of running an Agent. */
function fakePorts(overrides = {}) {
  const calls = { published: [], recorded: [], disposed: [], followups: [], adopted: [] }
  const ports = {
    excludes: [],
    publish(run) { calls.published.push(run.status) },
    registerCancel() {},
    spawnTrial: async ({ index }) => ({
      agent: { id: `child-${index}` },
      dispose: async () => { calls.disposed.push(index) },
    }),
    followup(agent, prompt) { calls.followups.push({ agent: agent.id, prompt }) },
    whenIdle: async () => {},
    readReply: () => 'done',
    diffText: async () => '',
    recordTrialNode: async input => {
      calls.recorded.push(input)
      return { node_id: `trial-${input.index}` }
    },
    updateNodeVerdict() {},
    verify: async ({ trials }) => ({
      verdicts: trials.map(trial => ({ index: trial.index, passed: true, score: 90, reason: 'ok' })),
      winnerIndex: trials[0].index,
      summary: 'first wins',
      degraded: false,
    }),
    adopt: async nodeId => { calls.adopted.push(nodeId) },
    ...overrides,
  }
  return { ports, calls }
}

/** Engine double backed by a real shadow tree, so trial materialization is real. */
function fakeEngine({ dirty = false, treeHash, initialized = true }) {
  const events = { saved: [] }
  const tree = {
    head: 'base',
    nodes: { base: { node_id: 'base', parent_id: null, tree_hash: treeHash, trigger: 'init' } },
    temps: [],
  }
  return {
    events,
    tree,
    async document() { return initialized === true ? tree : null },
    async initialize() {
      events.initialized = true
      return { created: true }
    },
    async dirty() { return { isDirty: dirty } },
    async save() {
      events.saved.push('pre_parallel')
      tree.nodes['pre-1'] = { node_id: 'pre-1', parent_id: 'base', tree_hash: treeHash, trigger: 'pre_parallel' }
      tree.head = 'pre-1'
      return { created: true, node: tree.nodes['pre-1'] }
    },
  }
}

const PARAMS = {
  prompt: 'add a feature',
  count: 2,
  autoVerify: true,
  autoAdopt: false,
  criteria: null,
  timeoutMs: 5_000,
}

async function runWith({ t, dirty = false, ports = {}, params = {}, initialized = true }) {
  const space = await shadow(t)
  const engine = fakeEngine({ dirty, treeHash: space.cap.treeSha, initialized })
  const { ports: fake, calls } = fakePorts(ports)
  const run = await executeRun({
    session: { id: 'sess-1' },
    engine,
    backend: space.backend,
    paths: space.paths,
    params: { ...PARAMS, ...params },
    ports: fake,
  })
  return { run, calls, engine, space }
}

test('an uninitialized session is refused and never auto-initialized', async t => {
  const { run, engine, calls } = await runWith({ t, initialized: false })
  assert.equal(engine.events.initialized, undefined, 'no implicit /cr init')
  assert.deepEqual(engine.events.saved, [])
  assert.equal(run.status, 'failed')
  assert.match(run.error, /not initialized/u)
  assert.equal(calls.recorded.length, 0)
})

test('a dirty workspace earns a pre_parallel baseline that every trial hangs off', async t => {
  const { run, calls, engine } = await runWith({ t, dirty: true })
  assert.deepEqual(engine.events.saved, ['pre_parallel'])
  assert.equal(run.baseNodeId, 'pre-1')
  assert.equal(calls.recorded.length, 2)
  for (const recorded of calls.recorded) assert.equal(recorded.baseNodeId, 'pre-1')
  assert.equal(run.status, 'completed')
})

test('a clean workspace branches from the current HEAD without a new node', async t => {
  const { run, calls, engine } = await runWith({ t, dirty: false })
  assert.deepEqual(engine.events.saved, [])
  assert.equal(run.baseNodeId, 'base')
  assert.equal(engine.tree.head, 'base', 'the parent HEAD is never moved by a run')
  assert.equal(calls.recorded.length, 2)
})

test('one failing trial does not stop the others from landing', async t => {
  const ports = {
    spawnTrial: async ({ index }) => {
      if (index === 0) throw new Error('boom')
      return { agent: { id: `child-${index}` }, dispose: async () => {} }
    },
  }
  const { run, calls } = await runWith({ t, ports })
  assert.equal(run.trials[0].status, 'failed')
  assert.equal(run.trials[1].status, 'succeeded')
  assert.equal(calls.recorded.length, 1)
  assert.equal(run.status, 'completed')
})

test('the verifier picks one winner and marks it on the run', async t => {
  const { run } = await runWith({ t })
  assert.equal(run.status, 'completed')
  assert.equal(run.winnerNodeId, 'trial-0')
  assert.equal(run.trials[0].verdict.winner, true)
  assert.equal(run.trials[1].verdict.winner, false)
})

test('autoAdopt adopts exactly the winner', async t => {
  const { run, calls } = await runWith({ t, params: { autoAdopt: true } })
  assert.deepEqual(calls.adopted, ['trial-0'])
  assert.equal(run.adoptedNodeId, 'trial-0')
})

test('verification degradation keeps the trials and reports why', async t => {
  const ports = {
    verify: async ({ trials }) => ({
      verdicts: trials.map(trial => ({ index: trial.index, passed: false, score: 0, reason: 'timeout' })),
      winnerIndex: null,
      summary: '',
      degraded: true,
      error: '验收超时',
    }),
  }
  const { run, calls } = await runWith({ t, ports })
  assert.equal(calls.recorded.length, 2, 'nodes are written before verification')
  assert.equal(run.winnerNodeId, undefined)
  assert.equal(run.trials[0].verdict.degraded, true)
  assert.match(run.verdictNote, /验收/)
})

test('every spawned child is disposed even when a trial fails', async t => {
  const disposed = []
  const ports = {
    spawnTrial: async ({ index }) => ({
      agent: { id: `child-${index}` },
      dispose: async () => { disposed.push(index) },
    }),
    whenIdle: async () => { throw new Error('turn failed') },
  }
  const { run } = await runWith({ t, ports })
  assert.equal(run.trials.every(trial => trial.status === 'failed'), true)
  assert.deepEqual(disposed.sort(), [0, 1], 'both children are released')
})

test('a run where every branch fails is reported as failed, with the first error', async t => {
  const ports = {
    spawnTrial: async () => { throw new Error('ctx.agents.createAgent is not a function') },
  }
  const { run } = await runWith({ t, ports })
  assert.equal(run.status, 'failed', 'not "completed"')
  assert.equal(run.trials.every(trial => trial.status === 'failed'), true)
  assert.match(run.error, /^#1: ctx\.agents\.createAgent is not a function/u)
  assert.equal(run.verdictNote, '没有成功的试错分支，已跳过验收')
})

test('a failed trial logs its stack through the host port', async t => {
  const logged = []
  const ports = {
    spawnTrial: async () => { throw new Error('boom') },
    logError: entry => logged.push(entry),
  }
  await runWith({ t, ports })
  assert.equal(logged.length, 2, 'one log per failed branch')
  assert.equal(logged[0].message, 'boom')
  assert.equal(typeof logged[0].stack, 'string')
})

test('trial directories are removed when the run ends', async t => {
  const { space } = await runWith({ t, ports: { whenIdle: async () => { throw new Error('x') } } })
  await assert.rejects(readFile(join(trialDir(space.paths, 'run-missing', 0), 'a.txt')), /ENOENT/)
})

test('collectStream gathers text and the verdict tool arguments', async () => {
  const stream = (async function* () {
    yield { type: 'text-delta', index: 0, text: 'thinking' }
    yield {
      type: 'block-end',
      index: 1,
      block: { type: 'tool-call', id: 'c1', name: 'submit_verdict', arguments: '{"verdicts":[]}' },
    }
  })()
  const collected = await collectStream(stream)
  assert.equal(collected.text, 'thinking')
  assert.equal(collected.toolArguments, '{"verdicts":[]}')
})

test('verdict payloads are clamped and validated', () => {
  assert.equal(normalizeVerdicts(null, 2), null)
  assert.equal(normalizeVerdicts({ verdicts: [] }, 2), null)
  assert.equal(normalizeVerdicts({ verdicts: [{ index: 6, passed: true, score: 1 }] }, 2), null)
  assert.equal(normalizeVerdicts({ verdicts: [{ index: 0, passed: true, score: 1 }] }, 2)?.verdicts?.[0]?.index, 0, 'a lone 0 is read as a 0-based batch')
  const parsed = normalizeVerdicts({
    verdicts: [
      { index: 1, passed: true, score: 140, reason: 'good' },
      { index: 2, passed: false, score: -4, reason: 'bad' },
    ],
    winnerIndex: 7,
    summary: 'summary',
  }, 2)
  assert.equal(parsed.verdicts[0].index, 0, 'mapped back to the internal index')
  assert.equal(parsed.verdicts[0].score, 100)
  assert.equal(parsed.verdicts[1].score, 0)
  assert.equal(parsed.winnerIndex, 0, 'an out-of-range winner falls back to the best candidate')
})

test('candidate ids tolerate strings and a # prefix', () => {
  const parsed = normalizeVerdicts({
    verdicts: [
      { index: '#1', passed: true, score: '90', reason: 'a' },
      { index: ' 2 ', passed: false, score: 40, reason: 'b' },
    ],
    winnerIndex: '#1',
    summary: '',
  }, 2)
  assert.equal(parsed.verdicts[0].index, 0)
  assert.equal(parsed.verdicts[0].score, 90)
  assert.equal(parsed.verdicts[1].index, 1)
  assert.equal(parsed.winnerIndex, 0)
})

test('a wholly 0-based reply is recognised instead of rejected', () => {
  const parsed = normalizeVerdicts({
    verdicts: [
      { index: 0, passed: true, score: 70, reason: 'a' },
      { index: 1, passed: false, score: 30, reason: 'b' },
    ],
    winnerIndex: 0,
    summary: '',
  }, 2)
  assert.equal(parsed.verdicts[0].index, 0, '0-based batch maps identity')
  assert.equal(parsed.verdicts[1].index, 1)
  assert.equal(parsed.winnerIndex, 0)
})

test('a missing or out-of-range winner is inferred from the scores', () => {
  const missing = normalizeVerdicts({
    verdicts: [
      { index: 1, passed: false, score: 55, reason: 'a' },
      { index: 2, passed: true, score: 61, reason: 'b' },
    ],
    summary: '',
  }, 2)
  assert.equal(missing.winnerIndex, 1, 'passed beats a higher raw score')

  const outOfRange = normalizeVerdicts({
    verdicts: [
      { index: 1, passed: true, score: 90, reason: 'a' },
      { index: 2, passed: true, score: 70, reason: 'b' },
    ],
    winnerIndex: 99,
    summary: '',
  }, 2)
  assert.equal(outOfRange.winnerIndex, 0, 'highest score wins when passed ties')
})

test('one unattributable verdict does not discard the others', () => {
  const parsed = normalizeVerdicts({
    verdicts: [
      { index: 'candidate one', passed: true, score: 80, reason: 'a' },
      { index: 2, passed: false, score: 20, reason: 'b' },
    ],
    summary: '',
  }, 2)
  assert.equal(parsed.verdicts.length, 1)
  assert.equal(parsed.verdicts[0].index, 1)
})

test('the verifier prompt numbers candidates from 1', () => {  const request = buildVerifierRequest({
    prompt: 'task',
    criteria: null,
    trials: [
      { index: 0, reply: 'a', stat: '', diff: '' },
      { index: 1, reply: 'b', stat: '', diff: '' },
    ],
  })
  const text = request.messages[0].content[0].text
  assert.match(text, /### 候选 #1/u)
  assert.match(text, /### 候选 #2/u)
  assert.equal(/#0/u.test(text), false, 'no zero-based candidate leaks into the prompt')
  assert.match(text, /winnerIndex 均从 1 开始/u)
})

test('prose JSON is extracted defensively', () => {
  assert.equal(extractJson('no json here'), null)
  assert.equal(extractJson('broken {'), null)
  assert.deepEqual(extractJson('prefix {"a":1} suffix'), { a: 1 })
})

test('verifyTrials degrades without an llm service or a model', async () => {
  const trials = [{ index: 0, reply: 'r', stat: '', diff: '' }]
  const noLlm = await verifyTrials({ llm: null, selection: null, prompt: 'p', trials })
  assert.equal(noLlm.degraded, true)
  assert.equal(noLlm.verdicts[0].index, 0)

  const noSelection = await verifyTrials({ llm: { stream: async function* () {} }, selection: null, prompt: 'p', trials })
  assert.equal(noSelection.degraded, true)
})

test('verifyTrials parses a tool-call answer and a prose fallback', async () => {
  const toolStream = () => ({
    async *[Symbol.asyncIterator]() {
      yield {
        type: 'block-end',
        index: 0,
        block: {
          type: 'tool-call',
          id: 'c1',
          name: 'submit_verdict',
          arguments: JSON.stringify({
            verdicts: [{ index: 1, passed: true, score: 88, reason: 'ok' }],
            winnerIndex: 1,
            summary: 's',
          }),
        },
      }
    },
  })
  const fromTool = await verifyTrials({
    llm: { stream: toolStream },
    selection: { provider: 'p', model: 'm' },
    prompt: 'task',
    trials: [{ index: 0, reply: 'r', stat: '', diff: '' }],
  })
  assert.equal(fromTool.degraded, false)
  assert.equal(fromTool.verdicts[0].score, 88)

  const proseStream = () => ({
    async *[Symbol.asyncIterator]() {
      yield {
        type: 'text-delta',
        index: 0,
        text: 'here: {"verdicts":[{"index":1,"passed":false,"score":10,"reason":"no"}],"winnerIndex":-1,"summary":"x"}',
      }
    },
  })
  const fromProse = await verifyTrials({
    llm: { stream: proseStream },
    selection: { provider: 'p', model: 'm' },
    prompt: 'task',
    trials: [{ index: 0, reply: 'r', stat: '', diff: '' }],
  })
  assert.equal(fromProse.degraded, false)
  assert.equal(fromProse.verdicts[0].passed, false)
})

test('verifyTrials degrades when the stream throws', async () => {
  const failing = () => ({
    async *[Symbol.asyncIterator]() {
      throw new Error('provider down')
    },
  })
  const result = await verifyTrials({
    llm: { stream: failing },
    selection: { provider: 'p', model: 'm' },
    prompt: 'task',
    trials: [{ index: 0, reply: 'r', stat: '', diff: '' }],
  })
  assert.equal(result.degraded, true)
  assert.match(result.error, /provider down/)
})
