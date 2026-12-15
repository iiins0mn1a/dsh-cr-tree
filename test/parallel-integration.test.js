/**
 * Integration tests for the Step 1b wiring: trial nodes, adopt, the scoped
 * approval answerer and the POST routes. Git runs for real; the session is a
 * stub, because these paths never talk to an Agent.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { normalizeConfig } from '../src/config.js'
import { createEngine } from '../src/engine.js'
import { createHttpSurface } from '../src/http.js'
import { createTrialApprovals, hasTraversal, isInside, pathsInRequest } from '../src/parallel-approval.js'
import { adoptionNotice, createParallelHost } from '../src/parallel-host.js'
import { appendNotice } from '../src/session-bridge.js'
import { createGitSnapshot } from '../src/snapshot.js'
import { addNode, createTree } from '../src/tree.js'
import { writeJsonAtomic } from '../src/dirs.js'
import { loadSessionLibrary } from './session-lib.js'

const sessionLib = await loadSessionLibrary()
const foldSkip = sessionLib === null
  ? { skip: 'the DSH installation is not reachable (set DSH_INSTALL_DIR)' }
  : false

/** A session stub that records appends into a real log array. */
function recordingSession(events = []) {
  const log = [...events]
  return {
    log,
    surface: { nodes: log.map(event => event.seq) },
    deriveMessages: () => [],
    /** `snapshotContext` reads the durable prefix through this seam. */
    snapshotEvents: (from, to) => log.slice(from, to),
    get seq() {
      return log.length
    },
    append(type, data, intent) {
      log.push({ seq: log.length, type, data, surfaceOp: intent?.surfaceOp })
    },
  }
}

/** Project a log through the real surface fold. */
async function project(log) {
  const { foldSurface, deriveEventMessage } = sessionLib
  const folded = foldSurface(log, [])
  const texts = []
  for (const seq of folded.nodes) {
    const message = deriveEventMessage(log[seq], folded.projectedMessages)
    if (message === null) continue
    texts.push((message.content ?? []).map(block => block.text ?? '').join(''))
  }
  return texts
}

const BINARY = process.env.CR_GIT_BINARY ?? 'git'

/** A workspace + shadow repo + engine with a hand-written tree.json. */
async function fixture(t, build) {
  const root = await mkdtemp(join(tmpdir(), 'cr-int-'))
  const workspace = join(root, 'ws')
  const dataRoot = join(root, 'data')
  await mkdir(workspace, { recursive: true })
  await writeFile(join(workspace, 'a.txt'), 'alpha\n')
  const backend = createGitSnapshot({ binary: BINARY, gitDir: join(root, 'shadow.git'), workTree: workspace })
  await backend.ensureRepository()
  const engine = createEngine({
    rootDir: dataRoot,
    sessionId: 'sess',
    workspace,
    backend,
    config: normalizeConfig({}),
  })
  const first = await backend.capture()
  const baseRef = await backend.pin(first.treeSha, 'base', 'cr base')

  await writeFile(join(workspace, 'a.txt'), 'beta\n')
  const second = await backend.capture()
  const trialRef = await backend.pin(second.treeSha, 'trial-0', 'cr trial')

  // Leave the workspace at the base state so adopt has something to roll back.
  await backend.restore(baseRef)

  const tree = createTree({ sessionId: 'sess', workspace, now: () => 1 })
  addNode(tree, {
    node_id: 'base',
    parent_id: null,
    fs_ref: baseRef,
    context_ref: 'ctx-base',
    timestamp: 1,
    trigger: 'init',
    label: 'init',
    summary: '',
    context_seq: 0,
    tree_hash: first.treeSha,
  })
  const trial = (id, index, adopted) => ({
    node_id: id,
    parent_id: 'base',
    fs_ref: id === 'trial-0' ? trialRef : baseRef,
    context_ref: `ctx-${id}`,
    timestamp: 2 + index,
    trigger: 'parallel_trial',
    label: `trial #${index}`,
    summary: '',
    context_seq: 0,
    tree_hash: id === 'trial-0' ? second.treeSha : first.treeSha,
    trial: {
      runId: 'run-1',
      index,
      total: 2,
      prompt: 'do the thing',
      status: 'succeeded',
      durationMs: 5,
      assistantSummary: 'done',
      changedFiles: ['a.txt'],
      ...(adopted === true ? { adopted: true } : {}),
    },
  })
  addNode(tree, trial('trial-0', 0, false))
  addNode(tree, trial('trial-1', 1, true))
  tree.head = 'base'
  await mkdir(engine.paths.dir, { recursive: true })
  await writeJsonAtomic(engine.paths.tree, tree)

  t.after(async () => { await rm(root, { recursive: true, force: true }) })
  return { root, workspace, engine, tree, first, second, baseRef, trialRef }
}

test('adoptNode restores the trial files, moves HEAD and keeps adopted exclusive', async t => {
  const { workspace, engine } = await fixture(t)
  assert.equal(await readFile(join(workspace, 'a.txt'), 'utf8'), 'alpha\n')

  const adopted = await engine.adoptNode('trial-0')
  assert.equal(await readFile(join(workspace, 'a.txt'), 'utf8'), 'beta\n')

  const tree = await engine.document()
  assert.equal(tree.head, 'trial-0')
  assert.equal(adopted.trial.adopted, true)
  assert.equal(tree.nodes['trial-1'].trial.adopted, false, 'the sibling loses its flag')
  assert.equal(tree.nodes.base.trial, undefined, 'unrelated nodes are untouched')
})

test('adoptNode refuses a pre-turn temporary node', async t => {
  const { engine, tree } = await fixture(t)
  addNode(tree, {
    node_id: 'temp',
    parent_id: 'base',
    fs_ref: null,
    context_ref: 'ctx-temp',
    timestamp: 9,
    trigger: 'pre_turn_temp',
    label: 'temp',
    summary: '',
    context_seq: 0,
    tree_hash: 'x',
  })
  await writeJsonAtomic(engine.paths.tree, tree)
  await assert.rejects(engine.adoptNode('temp'), /pre-turn temporary/)
})

test('recordTrial refuses to hang under a pre-turn temporary node', async t => {
  const { engine, tree } = await fixture(t)
  addNode(tree, {
    node_id: 'temp',
    parent_id: 'base',
    fs_ref: null,
    context_ref: 'ctx-temp',
    timestamp: 9,
    trigger: 'pre_turn_temp',
    label: 'temp',
    summary: '',
    context_seq: 0,
    tree_hash: 'x',
  })
  await writeJsonAtomic(engine.paths.tree, tree)
  await assert.rejects(
    engine.recordTrial({ id: 'sess' }, {
      baseNodeId: 'temp',
      capture: { treeSha: 'x', files: 1 },
      index: 0,
      total: 2,
      prompt: 'p',
      status: 'succeeded',
      durationMs: 1,
      assistantSummary: 's',
      changedFiles: [],
      trialBase: { runId: 'r' },
    }),
    /pre-turn temporary/,
  )
})

test('updateNode merges a verdict without touching HEAD', async t => {
  const { engine } = await fixture(t)
  const before = await engine.document()
  const verdict = { passed: true, score: 92, reason: 'meets the criteria', winner: true }
  await engine.updateNode('trial-0', { verdict })

  const after = await engine.document()
  assert.equal(after.head, before.head, 'HEAD is not a side effect of a verdict')
  assert.deepEqual(after.nodes['trial-0'].verdict, verdict)
  assert.equal(after.nodes['trial-0'].trial.runId, 'run-1', 'trial metadata survives the merge')
})

test('appendNotice writes a user/message with an append surface op', () => {
  const calls = []
  const session = { append: (...args) => calls.push(args) }
  appendNotice(session, '已采纳试错分支 #0')
  const [type, data, intent] = calls[0]
  assert.equal(type, 'user/message')
  assert.equal(data.role, 'user')
  assert.equal(data.content[0].type, 'text')
  assert.match(data.content[0].text, /已采纳/)
  assert.deepEqual(intent, { surfaceOp: 'append' })
})

test('the approval answerer passes non-trial sessions through', async () => {
  const approvals = createTrialApprovals()
  let called = false
  const outcome = await approvals.listener({ agent: { id: 'someone-else' }, toolName: 'bash' }, async () => {
    called = true
    return 'available-from-elsewhere'
  })
  assert.equal(called, true)
  assert.equal(outcome, 'available-from-elsewhere')
})

test('the approval answerer allows an in-scope trial path and refuses escapes', () => {
  const approvals = createTrialApprovals({ autoApprove: true })
  const trialDir = join(tmpdir(), 'cr-trial-scope')
  approvals.register('child-1', { trialDir, parentSessionId: 'parent', runId: 'run-1' })

  assert.equal(
    approvals.decide({ agent: { id: 'child-1' }, toolName: 'write', reason: `write ${join(trialDir, 'src', 'a.ts')}` }),
    'allowed-once',
  )
  assert.equal(
    approvals.decide({ agent: { id: 'child-1' }, toolName: 'write', reason: 'write /etc/passwd' }),
    'rejected',
  )
  assert.equal(
    approvals.decide({ agent: { id: 'child-1' }, toolName: 'bash', reason: `cd ${trialDir} && ls` }),
    'allowed-once',
  )
  approvals.release('child-1')
  assert.equal(approvals.decide({ agent: { id: 'child-1' }, toolName: 'write' }), null)
})

test('path helpers normalize before comparing', () => {
  const root = join(tmpdir(), 'cr-root')
  assert.equal(isInside(root, join(root, 'a', '..', 'b')), true)
  assert.equal(isInside(root, join(root, '..', 'escape')), false)
  assert.deepEqual(pathsInRequest({ reason: `edit ${join(root, 'x.txt')}`, displayReason: { en: 'also /tmp/y' } }).length, 2)
})

test('a case-different path inside the trial is still allowed', () => {
  const trialDir = join(tmpdir(), 'Cr-Trial-Case')
  const approvals = createTrialApprovals({ autoApprove: true })
  approvals.register('child-case', { trialDir, parentSessionId: 'parent', runId: 'run-case' })
  const flipped = process.platform === 'win32' ? trialDir.toUpperCase() : trialDir
  assert.equal(
    approvals.decide({ agent: { id: 'child-case' }, toolName: 'write', reason: `write ${join(flipped, 'a.txt')}` }),
    'allowed-once',
  )
  assert.equal(
    approvals.decide({ agent: { id: 'child-case' }, toolName: 'write', reason: `write ${join(trialDir, '..', 'sibling', 'a.txt')}` }),
    'rejected',
    'a parent hop is refused even when the prefix would match',
  )
})

// ---------------------------------------------------------------- HTTP routes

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

function fakeResponse() {
  const out = { status: 0, headers: {}, body: null, chunks: [] }
  return {
    out,
    writeHead(status, headers) {
      out.status = status
      out.headers = headers ?? {}
    },
    write(chunk) {
      out.chunks.push(String(chunk))
    },
    end(body) {
      out.body = body === undefined ? null : String(body)
    },
    on() {},
  }
}

function fakeRequest(method, url, body, headers = {}) {
  const request = new EventEmitter()
  request.method = method
  request.url = url
  request.destroy = () => {}
  // Same shape the browser sends from the DSH page: JSON, the custom header and
  // a Host that matches the page origin.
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

function surfaceWith(parallel) {
  const server = fakeServer()
  const http = createHttpSurface({
    server,
    readState: async () => ({ session: 'sess', initialized: true, nodes: [] }),
    parallel,
  })
  return { server, http }
}

const PARALLEL = {
  readRun: () => ({ runId: 'run-x', status: 'running', trials: [] }),
  launch: () => ({ runId: 'run-x' }),
  cancel: async () => true,
  adoptTrial: async () => ({ node_id: 'trial-0', trial: { index: 0 } }),
}

test('GET state carries the parallel run snapshot', async () => {
  const { server, http } = surfaceWith(PARALLEL)
  const res = fakeResponse()
  await server.routes.get('/cr-tree/state').handler(fakeRequest('GET', '/cr-tree/state?session=sess'), res)
  assert.equal(res.out.status, 200)
  assert.equal(JSON.parse(res.out.body).parallelRun.runId, 'run-x')
  http.dispose()
})

test('POST /parallel answers 202 with a run id', async () => {
  const { server, http } = surfaceWith(PARALLEL)
  const res = fakeResponse()
  await server.routes.get('/cr-tree/parallel').handler(
    fakeRequest('POST', '/cr-tree/parallel', { sessionId: 'sess', prompt: 'do it', count: 2 }),
    res,
  )
  assert.equal(res.out.status, 202)
  const body = JSON.parse(res.out.body)
  assert.equal(body.ok, true)
  assert.equal(body.runId, 'run-x')
  http.dispose()
})

test('a non-POST method is refused with 405 and an Allow header', async () => {
  const { server, http } = surfaceWith(PARALLEL)
  const res = fakeResponse()
  await server.routes.get('/cr-tree/parallel').handler(fakeRequest('GET', '/cr-tree/parallel'), res)
  assert.equal(res.out.status, 405)
  assert.equal(res.out.headers.allow, 'POST')
  http.dispose()
})

test('invalid JSON and invalid parameters are 400', async () => {
  const { server, http } = surfaceWith(PARALLEL)
  const broken = fakeResponse()
  await server.routes.get('/cr-tree/parallel').handler(fakeRequest('POST', '/cr-tree/parallel', '{not json'), broken)
  assert.equal(broken.out.status, 400)

  const missing = fakeResponse()
  await server.routes.get('/cr-tree/parallel').handler(fakeRequest('POST', '/cr-tree/parallel', { sessionId: 'sess' }), missing)
  assert.equal(missing.out.status, 400)

  const badCount = fakeResponse()
  await server.routes.get('/cr-tree/parallel').handler(
    fakeRequest('POST', '/cr-tree/parallel', { sessionId: 'sess', prompt: 'p', count: 9 }),
    badCount,
  )
  assert.equal(badCount.out.status, 400)
  http.dispose()
})

test('a busy session is a 409 and a throwing adopt is a 500', async () => {
  const busy = {
    ...PARALLEL,
    launch: () => {
      const error = new Error('该会话已有并行试错在运行')
      error.code = 'CR_PARALLEL_BUSY'
      throw error
    },
  }
  const { server, http } = surfaceWith(busy)
  const conflict = fakeResponse()
  await server.routes.get('/cr-tree/parallel').handler(
    fakeRequest('POST', '/cr-tree/parallel', { sessionId: 'sess', prompt: 'p' }),
    conflict,
  )
  assert.equal(conflict.out.status, 409)
  http.dispose()

  const broken = surfaceWith({
    ...PARALLEL,
    adoptTrial: async () => { throw new Error('bad node') },
  })
  const failed = fakeResponse()
  await broken.server.routes.get('/cr-tree/parallel/adopt').handler(
    fakeRequest('POST', '/cr-tree/parallel/adopt', { sessionId: 'sess', nodeId: 'nope' }),
    failed,
  )
  assert.equal(failed.out.status, 500)
  broken.http.dispose()
})

test('recordTrial keeps the trigger, a 1-based label and the trial metadata', async t => {
  const { engine, second } = await fixture(t)
  const session = recordingSession()
  const node = await engine.recordTrial(session, {
    baseNodeId: 'base',
    capture: { treeSha: second.treeSha, files: 2 },
    index: 1,
    total: 2,
    prompt: 'do the thing',
    status: 'succeeded',
    durationMs: 12,
    assistantSummary: 'the full reply text',
    changedFiles: ['a.txt'],
    trialBase: { runId: 'run-1' },
  })

  assert.equal(node.trigger, 'parallel_trial', 'never demoted to manual')
  assert.equal(node.label, 'Trial #2', 'labels are 1-based')
  assert.equal(node.trial.index, 1)
  assert.equal(node.trial.total, 2)
  assert.equal(node.trial.assistantSummary, 'the full reply text')
  assert.deepEqual(node.trial.changedFiles, ['a.txt'])

  const tree = await engine.document()
  assert.equal(tree.head, 'base', 'recording a trial never moves HEAD')
  assert.equal(tree.sync, undefined, 'and never re-baselines the workspace')

  const judged = await engine.updateNode(node.node_id, {
    verdict: { passed: true, score: 88, reason: 'solid', winner: true },
  })
  assert.equal(judged.verdict.score, 88)
  const stored = await engine.document()
  assert.equal(stored.nodes[node.node_id].verdict.winner, true, 'the verdict is persisted')
})

test('the adoption notice carries the 1-based branch, score, reply and files', () => {
  const text = adoptionNotice({
    node_id: 'n1',
    trial: {
      runId: 'run-1',
      index: 1,
      total: 2,
      prompt: '生成一个暗号',
      status: 'succeeded',
      durationMs: 10,
      assistantSummary: '完整的回答正文。',
      changedFiles: ['src/secret.txt'],
    },
    verdict: { passed: true, score: 88, reason: 'ok', winner: true },
  })
  assert.match(text, /#2\/2/u)
  assert.match(text, /88\/100/u)
  assert.match(text, /生成一个暗号/u)
  assert.match(text, /完整的回答正文/u)
  assert.match(text, /src\/secret\.txt/u)
})

test('adoptTrial works from tree.json alone, with no in-memory run', async t => {
  const { engine, workspace } = await fixture(t)
  const warnings = []
  const host = createParallelHost({
    ctx: {
      get: () => null,
      logger: { warn: message => warnings.push(message) },
      sessions: { get: () => undefined },
    },
    approvals: { register() {}, release() {} },
    engineFor: async () => engine,
    // No live session: exactly the state after a plugin reload or a host restart.
    sessionFor: () => undefined,
    publish: () => {},
    extraExcludes: [],
  })

  const adopted = await host.adoptTrial('sess', 'trial-0')
  assert.equal(adopted.node.node_id, 'trial-0')
  assert.equal(adopted.noticeWritten, false, 'no live session means no context notice')
  assert.equal(await readFile(join(workspace, 'a.txt'), 'utf8'), 'beta\n', 'files moved')
  const tree = await engine.document()
  assert.equal(tree.head, 'trial-0')
  assert.equal(tree.nodes['trial-0'].trial.adopted, true)
  assert.equal(warnings.some(line => /without a live session/u.test(line)), true)
})

test('adopting an unknown node reports CR_UNKNOWN_NODE', async t => {
  const { engine } = await fixture(t)
  await assert.rejects(engine.adoptNode('nope'), (error) => {
    assert.equal(error.code, 'CR_UNKNOWN_NODE')
    return true
  })
})

test('a trial child gets the parent preset mounted through setup', async t => {
  const { engine } = await fixture(t)
  const mounted = []
  const captured = []
  const presets = {
    presetForSession: () => 'standard',
    resolve: async (id) => ({ id: id ?? 'standard' }),
    mount: async (agentCtx, id) => { mounted.push(id) },
  }
  const factory = {
    create: async (options) => {
      captured.push(options)
      // The factory awaits setup before publication; the test does the same.
      if (typeof options.setup === 'function') await options.setup({}, {})
      return {
        agent: { id: `child-${captured.length - 1}`, followup() {}, async whenIdle() {} },
        dispose: async () => {},
      }
    },
  }
  const host = createParallelHost({
    ctx: {
      get: name => {
        if (name === 'agentPresets') return presets
        if (name === 'agents') return factory
        return undefined
      },
      logger: { info() {}, warn() {} },
      sessions: { get: () => undefined },
      agents: { get: () => undefined },
    },
    approvals: { register() {}, release() {} },
    engineFor: async () => engine,
    sessionFor: () => recordingSession(),
    publish: () => {},
    extraExcludes: [],
  })

  const run = await host.start({
    sessionId: 'sess',
    prompt: '写一个文件',
    count: 1,
    autoVerify: false,
    criteria: null,
    autoAdopt: false,
    timeoutMs: 5_000,
  })

  assert.ok(captured.length >= 1, `one child was created (run=${run.status}/${run.error ?? ''})`)
  assert.equal(captured[0].meta.agentPreset, 'standard', 'the preset id travels as metadata')
  assert.equal(typeof captured[0].setup, 'function', 'the composition setup is supplied')
  assert.deepEqual(mounted, ['standard'], 'setup mounts the preset, which registers the tools')
  assert.equal(captured[0].meta.cwd.includes('trials'), true)
})

test('the public ctx.agents.create wins over the legacy agentLoop.createAgent', async t => {
  const { engine } = await fixture(t)
  const created = []
  const legacyCalls = []
  const registry = {
    create: async (options) => {
      created.push(options)
      return {
        agent: { id: `child-${created.length - 1}`, followup() {}, async whenIdle() {} },
        dispose: async () => {},
      }
    },
  }
  // The old private path is still present on 0.2.x hosts; on 0.3+ it is absent.
  // Either way it must not be the one used when the registry offers `create`.
  const legacyLoop = {
    createAgent: async () => {
      legacyCalls.push(1)
      throw new Error('legacy agentLoop.createAgent must not be called')
    },
  }
  const host = createParallelHost({
    ctx: {
      get: name => {
        if (name === 'agents') return registry
        if (name === 'agentLoop') return legacyLoop
        if (name === 'agentPresets') return { presetForSession: () => 'standard', resolve: async id => ({ id: id ?? 'standard' }), mount: async () => {} }
        return undefined
      },
      logger: { info() {}, warn() {} },
      sessions: { get: () => undefined },
      agents: { get: () => undefined },
    },
    approvals: { register() {}, release() {} },
    engineFor: async () => engine,
    sessionFor: () => recordingSession(),
    publish: () => {},
    extraExcludes: [],
  })

  const run = await host.start({
    sessionId: 'sess',
    prompt: '写一个文件',
    count: 1,
    autoVerify: false,
    criteria: null,
    autoAdopt: false,
    timeoutMs: 5_000,
  })

  assert.ok(created.length >= 1, `one child was created (run=${run.status}/${run.error ?? ''})`)
  assert.equal(legacyCalls.length, 0, 'the private agentLoop.createAgent is never used when agents.create exists')
  // The registry signature takes the options object alone — no ownerCtx parameter.
  assert.equal(typeof created[0].sessionId, 'string')
  assert.equal(created[0].sessionId.startsWith('session-cr-'), true)
  assert.equal('ownerCtx' in created[0], false)
})

test('an uninitialized tree is refused with 400, not a silent 202', async () => {
  const gate = {
    ...PARALLEL,
    launch: async () => {
      const error = new Error('Checkpoint tree is not initialized for this session')
      error.code = 'CR_NOT_INITIALIZED'
      throw error
    },
  }
  const { server, http } = surfaceWith(gate)
  const res = fakeResponse()
  await server.routes.get('/cr-tree/parallel').handler(
    fakeRequest('POST', '/cr-tree/parallel', { sessionId: 'sess', prompt: 'p' }),
    res,
  )
  assert.equal(res.out.status, 400)
  assert.match(JSON.parse(res.out.body).error, /not initialized/u)
  http.dispose()
})

test('POST /parallel refuses an uninitialized tree through the real launch preflight', async t => {
  const root = await mkdtemp(join(tmpdir(), 'cr-int-uninit-'))
  t.after(async () => { await rm(root, { recursive: true, force: true }) })
  const workspace = join(root, 'ws')
  await mkdir(workspace, { recursive: true })
  const backend = createGitSnapshot({ binary: BINARY, gitDir: join(root, 'shadow.git'), workTree: workspace })
  const engine = createEngine({
    rootDir: join(root, 'data'),
    sessionId: 'sess',
    workspace,
    backend,
    config: normalizeConfig({}),
  })
  const host = createParallelHost({
    ctx: {
      get: () => null,
      logger: { info() {}, warn() {} },
      sessions: { get: () => undefined },
      agents: { get: () => undefined },
    },
    approvals: { register() {}, release() {} },
    engineFor: async () => engine,
    sessionFor: () => recordingSession(),
    publish: () => {},
    extraExcludes: [],
  })
  const { server, http } = surfaceWith(host)
  const res = fakeResponse()
  await server.routes.get('/cr-tree/parallel').handler(
    fakeRequest('POST', '/cr-tree/parallel', { sessionId: 'sess', prompt: 'p', count: 2 }),
    res,
  )
  assert.equal(res.out.status, 400)
  const body = JSON.parse(res.out.body)
  assert.equal(body.code, 'CR_NOT_INITIALIZED')
  assert.match(body.error, /not initialized/u)
  assert.equal(host.readRun('sess'), null, 'the refused launch records no run snapshot')
  http.dispose()
})

test('a failed launch is recorded as a failed run, never swallowed', async () => {
  // The host records the failure itself; this pins the shape the banner reads.
  const failing = {
    ...PARALLEL,
    readRun: () => ({
      runId: 'run-x',
      sessionId: 'sess',
      status: 'failed',
      prompt: 'p',
      count: 2,
      trials: [],
      error: '#1: ctx.agentLoop.createAgent is not a function',
    }),
  }
  const { server, http } = surfaceWith(failing)
  const res = fakeResponse()
  await server.routes.get('/cr-tree/state').handler(fakeRequest('GET', '/cr-tree/state?session=sess'), res)
  const body = JSON.parse(res.out.body)
  assert.equal(body.parallelRun.status, 'failed')
  assert.match(body.parallelRun.error, /createAgent/u)
  http.dispose()
})

test('the CSRF gate refuses non-JSON, missing-header and cross-origin POSTs', async () => {
  const { server, http } = surfaceWith(PARALLEL)
  const route = server.routes.get('/cr-tree/parallel')

  const plain = fakeResponse()
  await route.handler(
    fakeRequest('POST', '/cr-tree/parallel', { sessionId: 'sess', prompt: 'p' }, { 'content-type': 'text/plain' }),
    plain,
  )
  assert.equal(plain.out.status, 415)

  const noHeader = fakeResponse()
  await route.handler(
    fakeRequest('POST', '/cr-tree/parallel', { sessionId: 'sess', prompt: 'p' }, { 'x-cr-tree-client': undefined }),
    noHeader,
  )
  assert.equal(noHeader.out.status, 403)

  const crossSite = fakeResponse()
  await route.handler(
    fakeRequest('POST', '/cr-tree/parallel', { sessionId: 'sess', prompt: 'p' }, { origin: 'https://evil.example' }),
    crossSite,
  )
  assert.equal(crossSite.out.status, 403)

  const badOrigin = fakeResponse()
  await route.handler(
    fakeRequest('POST', '/cr-tree/parallel', { sessionId: 'sess', prompt: 'p' }, { origin: 'not a url' }),
    badOrigin,
  )
  assert.equal(badOrigin.out.status, 403)

  const sameOrigin = fakeResponse()
  await route.handler(
    fakeRequest('POST', '/cr-tree/parallel', { sessionId: 'sess', prompt: 'p', count: 2 }, { origin: 'http://127.0.0.1:60794' }),
    sameOrigin,
  )
  assert.equal(sameOrigin.out.status, 202, 'the DSH page origin is accepted')
  http.dispose()
})

test('a traversal session id never reaches the filesystem', async () => {
  const { server, http } = surfaceWith(PARALLEL)

  const state = fakeResponse()
  await server.routes.get('/cr-tree/state').handler(fakeRequest('GET', '/cr-tree/state?session=../../etc'), state)
  assert.equal(state.out.status, 400)

  const adopt = fakeResponse()
  await server.routes.get('/cr-tree/parallel/adopt').handler(
    fakeRequest('POST', '/cr-tree/parallel/adopt', { sessionId: '../escape', nodeId: 'n1' }),
    adopt,
  )
  assert.equal(adopt.out.status, 400)
  http.dispose()
})

test('a dead SSE subscriber is dropped instead of throwing on publish', async () => {
  const { server, http } = surfaceWith(PARALLEL)
  const dead = fakeResponse()
  // The handshake succeeds; the socket dies afterwards.
  let writes = 0
  dead.write = (chunk) => {
    writes += 1
    if (writes > 1) throw new Error('write after end')
    dead.out.chunks.push(String(chunk))
  }
  await server.routes.get('/cr-tree/events').handler(fakeRequest('GET', '/cr-tree/events?session=sess'), dead)
  assert.equal(dead.out.status, 200)

  assert.equal(http.publish('sess'), false, 'publishing to a dead socket is not an error')
  assert.equal(http.publish('sess'), false, 'the dead listener was removed, so it is not retried')
})

test('HEAD answers with the GET headers and no body', async () => {
  const { server, http } = surfaceWith(PARALLEL)
  const request = fakeRequest('HEAD', '/cr-tree/state?session=sess')
  const response = fakeResponse()
  response.req = request
  await server.routes.get('/cr-tree/state').handler(request, response)
  assert.equal(response.out.status, 200)
  assert.equal(response.out.body, null, 'no body is written for HEAD')
  assert.equal(Number(response.out.headers['content-length']) > 0, true, 'content-length matches GET')
  http.dispose()
})

test('cancel and adopt answer 200', async () => {  const { server, http } = surfaceWith(PARALLEL)
  const cancelled = fakeResponse()
  await server.routes.get('/cr-tree/parallel/cancel').handler(
    fakeRequest('POST', '/cr-tree/parallel/cancel', { sessionId: 'sess' }),
    cancelled,
  )
  assert.equal(cancelled.out.status, 200)
  assert.equal(JSON.parse(cancelled.out.body).cancelled, true)

  const adopted = fakeResponse()
  await server.routes.get('/cr-tree/parallel/adopt').handler(
    fakeRequest('POST', '/cr-tree/parallel/adopt', { sessionId: 'sess', nodeId: 'trial-0' }),
    adopted,
  )
  assert.equal(adopted.out.status, 200)
  assert.equal(JSON.parse(adopted.out.body).ok, true)
  http.dispose()
})

test('a parent-directory segment in the request text is refused', () => {
  const approvals = createTrialApprovals({ autoApprove: true })
  const trialDir = join(tmpdir(), 'cr-trial-traversal')
  approvals.register('child-2', { trialDir, parentSessionId: 'parent', runId: 'run-2' })

  assert.equal(
    approvals.decide({ agent: { id: 'child-2' }, toolName: 'write', reason: 'write ../outside.txt' }),
    'rejected',
  )
  assert.equal(
    approvals.decide({ agent: { id: 'child-2' }, toolName: 'bash', reason: 'cd .. && rm -rf repo' }),
    'rejected',
  )
  assert.equal(hasTraversal({ reason: 'no traversal here' }), false)
  assert.equal(hasTraversal({ displayReason: { en: 'a/../b' } }), true)
})

test('appendNotice folds into the derived transcript as an appended turn', foldSkip, async () => {
  const session = recordingSession([
    { seq: 0, type: 'user/message', surfaceOp: 'append', data: { id: 'm0', role: 'user', content: [{ type: 'text', text: 'task A' }] } },
    { seq: 1, type: 'assistant/message', surfaceOp: 'append', data: { turn: 1, step: 1, message: { id: 'a1', role: 'assistant', content: [{ type: 'text', text: 'reply A' }] } } },
  ])
  appendNotice(session, '已采纳试错分支 #1/2（通过，92 分）。')

  const projected = await project(session.log)
  assert.equal(projected.length, 3, 'the note joins the transcript, nothing is replaced')
  assert.match(projected[2], /已采纳试错分支/u)
  assert.match(projected[0], /task A/u, 'earlier turns are untouched')
})

test('adopt followed by syncBaseline leaves the session clean', async t => {
  const { engine } = await fixture(t)
  const session = recordingSession()
  await engine.adoptNode('trial-0')
  await engine.syncBaseline(session)
  const dirty = await engine.dirty(session)
  assert.equal(dirty.isDirty, false, 'the adopted state is the new baseline')
})
