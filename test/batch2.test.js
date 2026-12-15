/**
 * Batch 2 regressions: parsing, verifier winner semantics, engine locking,
 * context-ref dedupe, multi-file diffs and the adopt baseline order.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { parseCrInput } from '../src/command-parse.js'
import { contextRefOf } from '../src/context.js'
import { composeDiffBundle } from '../src/diff.js'
import { createEngine } from '../src/engine.js'
import { normalizeVerdicts } from '../src/parallel-verifier.js'
import { appendNotice } from '../src/session-bridge.js'
import { createGitSnapshot } from '../src/snapshot.js'
import { addNode, createTree } from '../src/tree.js'
import { writeJsonAtomic } from '../src/dirs.js'
import { normalizeConfig } from '../src/config.js'

const here = dirname(fileURLToPath(import.meta.url))
const BINARY = process.env.CR_GIT_BINARY ?? 'git'

// ---------------------------------------------------------------- parsing

test('/cr adopt parses exactly one node id', () => {
  assert.deepEqual(parseCrInput('adopt n_0mx4hye1m_0v'), { verb: 'adopt', nodeId: 'n_0mx4hye1m_0v' })
  assert.equal(parseCrInput('adopt').verb, 'invalid')
  assert.equal(parseCrInput('adopt a b').verb, 'invalid')
  assert.deepEqual(parseCrInput('  adopt   n_1  '), { verb: 'adopt', nodeId: 'n_1' })
})

// --------------------------------------------------------------- verifier

test('winnerIndex -1 keeps every candidate unranked', () => {
  const parsed = normalizeVerdicts({
    verdicts: [
      { index: 1, passed: false, score: 40, reason: 'a' },
      { index: 2, passed: false, score: 60, reason: 'b' },
    ],
    winnerIndex: -1,
    summary: 'neither is acceptable',
  }, 2)
  assert.equal(parsed.winnerIndex, null, 'no score-based fallback may override -1')
  assert.equal(parsed.noneAcceptable, true)
  assert.equal(parsed.verdicts.every(entry => entry.passed === false), true)
})

test('an all-failed batch never gets an inferred winner', () => {
  const parsed = normalizeVerdicts({
    verdicts: [
      { index: 1, passed: false, score: 90, reason: 'a' },
      { index: 2, passed: false, score: 20, reason: 'b' },
    ],
    summary: '',
  }, 2)
  assert.equal(parsed.winnerIndex, null, 'the least-bad failure is not a winner')
})

test('a passed candidate is still inferred when winnerIndex is missing', () => {
  const parsed = normalizeVerdicts({
    verdicts: [
      { index: 1, passed: false, score: 95, reason: 'a' },
      { index: 2, passed: true, score: 70, reason: 'b' },
    ],
    summary: '',
  }, 2)
  assert.equal(parsed.winnerIndex, 1, 'passed outranks a higher failing score')
})

// ------------------------------------------------------- context ref dedupe

test('identical context content shares one ref regardless of takenAt', () => {
  const content = { surfaceNodes: [1, 2], messages: [{ id: 'm1', text: 'hello' }] }
  const first = contextRefOf({ ...content, takenAt: 1_000 })
  const second = contextRefOf({ ...content, takenAt: 9_999_999 })
  assert.equal(first, second)
  assert.equal(first.startsWith('c_'), true)
})

// -------------------------------------------------------- multi-file diff

test('the diff bundle names every changed file', () => {
  const bundle = composeDiffBundle([
    { path: 'a.txt', text: '@@ -1 +1 @@\n-old\n+new' },
    { path: 'b.txt', text: '@@ -1 +1 @@\n-x\n+y' },
  ], { budget: 10_000 })
  assert.match(bundle, /--- a\.txt ---/u)
  assert.match(bundle, /--- b\.txt ---/u)
  assert.match(bundle, /\+new/u)
  assert.match(bundle, /\+y/u)
})

test('the diff bundle truncates with an explicit remainder note', () => {
  const big = 'x'.repeat(500)
  const bundle = composeDiffBundle([
    { path: 'a.txt', text: big },
    { path: 'b.txt', text: big },
    { path: 'c.txt', text: big },
  ], { budget: 600 })
  assert.match(bundle, /本文件 diff 已截断/u)
  assert.match(bundle, /未展示/u)
  assert.equal(bundle.length < 900, true)
})

test('the diff bundle counts omitted files once after a truncation', () => {
  const big = 'x'.repeat(500)
  const bundle = composeDiffBundle([
    { path: 'a.txt', text: big },
    { path: 'b.txt', text: big },
    { path: 'c.txt', text: big },
  ], { budget: 200 })
  assert.match(bundle, /本文件 diff 已截断/u)
  assert.match(bundle, /另有 2 个文件的 diff 未展示/u)
  assert.doesNotMatch(bundle, /另有 3 个文件/u)
})

// ------------------------------------------------------------- engine lock

async function engineFixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'cr-b2-'))
  const workspace = join(root, 'ws')
  await mkdir(workspace, { recursive: true })
  await writeFile(join(workspace, 'a.txt'), 'alpha\n')
  const backend = createGitSnapshot({ binary: BINARY, gitDir: join(root, 'shadow.git'), workTree: workspace })
  await backend.ensureRepository()
  const engine = createEngine({
    rootDir: join(root, 'data'),
    sessionId: 'sess',
    workspace,
    backend,
    config: normalizeConfig({}),
  })
  const cap = await backend.capture()
  const baseRef = await backend.pin(cap.treeSha, 'base', 'cr base')
  const tree = createTree({ sessionId: 'sess', workspace, now: () => 1 })
  addNode(tree, {
    node_id: 'base',
    parent_id: null,
    fs_ref: baseRef,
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
  return { engine, tree, workspace, cap, baseRef }
}

test('rename/star/pin serialize through the engine lock without lost writes', async t => {
  const { engine } = await engineFixture(t)
  await engine.initialize?.({})

  await Promise.all([
    engine.renameNode('base', 'first'),
    engine.renameNode('base', 'second'),
    engine.starNode('base'),
    engine.updateNode('base', { summary: 'touched' }),
  ])

  const tree = await engine.document()
  const node = tree.nodes.base
  assert.equal(node.starred, true, 'the star survived the concurrent renames')
  assert.equal(node.summary, 'touched', 'the patch survived too')
  assert.equal(['first', 'second'].includes(node.label), true)
})

test('renameNode reports CR_UNKNOWN_NODE for a missing id', async t => {
  const { engine } = await engineFixture(t)
  await assert.rejects(engine.renameNode('nope', 'x'), (error) => {
    assert.equal(error.code, 'CR_UNKNOWN_NODE')
    return true
  })
})

// ------------------------------------------------- adopt baseline ordering

test('adopt leaves the session clean after the notice is written', async t => {
  const { engine, cap, baseRef } = await engineFixture(t)
  const tree = await engine.document()
  addNode(tree, {
    node_id: 'trial-0',
    parent_id: 'base',
    fs_ref: baseRef,
    context_ref: 'c_trial',
    timestamp: 2,
    trigger: 'parallel_trial',
    label: 'Trial #1',
    summary: '',
    context_seq: 0,
    tree_hash: cap.treeSha,
    trial: { runId: 'r1', index: 0, total: 2, prompt: 'p', status: 'succeeded', durationMs: 1, assistantSummary: 'done', changedFiles: [] },
  })
  await writeJsonAtomic(engine.paths.tree, tree)

  const log = []
  const session = {
    log,
    surface: { nodes: log.map(event => event.seq) },
    snapshotEvents: (from, to) => log.slice(from, to),
    deriveMessages: () => [],
    append(type, data, intent) {
      log.push({ seq: log.length, type, data, ...intent })
      this.surface.nodes.push(log.length - 1)
    },
  }

  await engine.adoptNode('trial-0')
  appendNotice(session, '已采纳试错分支 #1/2')
  await engine.syncBaseline(session)

  const dirty = await engine.dirty(session)
  assert.equal(dirty.isDirty, false, 'the baseline covers both the new HEAD and the new context seq')
  assert.equal(log.length, 1, 'the notice was written once')
})

// --------------------------------------------- redo ordering (static guard)

test('redo validates the context plan before touching the workspace', async () => {
  const source = readFileSync(join(here, '..', 'index.js'), 'utf8')
  const start = source.indexOf('async function redoCommand')
  const body = source.slice(start)
  const plan = body.indexOf('planLinearShadow')
  const restore = body.indexOf('await engine.restoreWorkspace')
  assert.equal(plan > 0 && restore > 0, true, 'both steps are present in redoCommand')
  assert.equal(plan < restore, true, 'the plan must be validated before the workspace is restored')
})
