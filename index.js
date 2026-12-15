/**
 * dsh-cr-tree — Host half.
 *
 * Registers the `/cr` command, the HTTP surface, checkpoints and the three
 * restore modes (`hard`, `fs_only`, `distilled`), redo, parallel trials, timer
 * autosave, and pre-turn snapshots.
 */

import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { normalizeConfig } from './src/config.js'
import { Config } from './src/config-schema.js'
import { parseCrInput, USAGE } from './src/command-parse.js'
import { renderMarkdown, snapshotContext } from './src/context.js'
import {
  buildInsightPrompt,
  composeDistilledMessage,
  fallbackInsights,
  messagesAfter,
  normalizeInsights,
  transcript,
} from './src/distill.js'
import { ensureDir, readJson, sessionPaths } from './src/dirs.js'
import { diffRows } from './src/diff.js'
import { createHttpSurface } from './src/http.js'
import { branchRestore } from './src/branch-restore.js'
import { createCompactionSync } from './src/compaction-sync.js'
import { createParallelHost } from './src/parallel-host.js'
import { createTrialApprovals } from './src/parallel-approval.js'
import { layoutGraph } from './src/graph.js'
import { summarize } from './src/llm-summary.js'
import { createRuntime, resolveDshHome } from './src/runtime.js'
import { readUserConfig, userConfigPath, verifyGitBinary, writeUserConfig } from './src/user-config.js'
import { promptPreviewOf } from './src/preview.js'
import {
  appendSurfaceReplacement,
  injectNotice,
  RESTORE_NOTE_PREFIX,
} from './src/session-bridge.js'
import { describeRefusal, planDistilledShadow, planLinearShadow, restoreAvailability } from './src/surface-plan.js'
import { listStorage, purgeStorage } from './src/storage.js'
import { isAncestor, lowestCommonAncestor, permanentAncestorId } from './src/tree.js'

export const name = 'cr-tree'
export { Config, parseCrInput }
export const inject = ['commands', 'workingDirectory', 'agents', 'sessions', 'timer']

function stamp(timestamp) {
  return new Date(timestamp).toISOString().replace('T', ' ').slice(0, 19)
}

function nodeLine(node, head) {
  const marker = node.node_id === head ? '*' : ' '
  return `${marker} ${node.node_id}  ${stamp(node.timestamp)}  ${node.trigger.padEnd(13)}${node.label ?? ''}`
}

/**
 * One line describing the nested git roots a node did not capture.
 *
 * The snapshot records a gitlink, never the submodule's working tree, so this
 * warning is the only thing between "I rolled back" and "my submodule work is
 * still the new one".
 * @param {any} node
 * @returns {string | null}
 */
function submoduleWarning(node) {
  const submodules = Array.isArray(node?.submodules) ? node.submodules : []
  if (submodules.length === 0) return null
  const dirty = submodules.filter(item => item.dirty === true).length
  const paths = submodules.map(item => item.path).join(', ')
  return `⚠ Uncaptured submodules (${submodules.length}): ${paths}. `
    + (dirty > 0
      ? `${dirty} hold uncommitted changes — they will NOT roll back with this node.`
      : 'Their working trees are left as they are; they do not roll back.')
}

/** Keep only the parts of an inbox message a re-run needs. */
function serializePending(messages) {
  return (messages ?? [])
    .filter(message => message !== null && typeof message === 'object' && Array.isArray(message.content))
    .slice(0, 8)
    .map(message => ({ content: message.content, source: message.source }))
}

/** Rebuild the instruction a redo re-submits, optionally steered. */
function rebuildInstruction(pending, steering) {
  const blocks = pending.flatMap(entry => (Array.isArray(entry.content) ? entry.content : []))
  if (typeof steering === 'string' && steering.length > 0) {
    blocks.push({ type: 'text', text: `\n\n[additional constraint] ${steering}` })
  }
  return blocks
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {Record<string, unknown> | undefined} rawConfig
 */
export function apply(ctx, rawConfig) {
  const config = normalizeConfig(rawConfig)
  const runtime = createRuntime({ config, homeDir: resolveDshHome() })

// A stored override must win from the very first snapshot, so it is applied as
// soon as the file is readable (the first engine is built lazily, later).
void readUserConfig(runtime.dataRoot).then((stored) => {
  if (stored.gitBinary !== null) runtime.setGitOverride(stored.gitBinary)
}).catch(() => undefined)

/**
 * The panel's Dependencies tab.
 * @returns {Promise<{ gitBinary: string | null, resolvedGit: string | null, gitVersion: string | null, gitError: string | null }>}
 */
async function readConfigState() {
  const stored = await readUserConfig(runtime.dataRoot)
  const status = await runtime.gitStatus()
  return { gitBinary: stored.gitBinary, ...status }
}

/**
 * Validate and persist a git override, then make it effective immediately.
 * A rejected candidate never touches the stored configuration.
 * @param {{ gitBinary?: unknown }} body
 */
async function writeConfigState(body) {
  const raw = body?.gitBinary
  if (raw !== undefined && raw !== null && typeof raw !== 'string') {
    const error = new Error('cr-tree: gitBinary must be a string or null')
    error.code = 'CR_INVALID_GIT_BINARY'
    throw error
  }
  const candidate = typeof raw === 'string' ? raw.trim() : ''
  if (candidate.length === 0) {
    // Clearing the override: forget it, re-resolve the default, persist.
    await writeUserConfig(runtime.dataRoot, { gitBinary: null })
    runtime.setGitOverride(null)
    gitProbe = null
    return readConfigState()
  }
  const checked = await verifyGitBinary(candidate)
  await writeUserConfig(runtime.dataRoot, { gitBinary: checked.binary })
  runtime.setGitOverride(checked.binary)
  gitProbe = null
  ctx.logger?.info?.(`cr-tree: git override set to ${checked.binary} (${checked.version}) at ${userConfigPath(runtime.dataRoot)}`)
  return readConfigState()
}

  /** @type {Map<string, () => void>} */
  const autosaveReleases = new Map()
  /** @type {{ available: boolean, binary: string | null } | null} */
  let gitProbe = null

  /**
   * The HTTP surface, created when (and only when) the browser carrier exists.
   *
   * `ctx.get('webServer')` at apply time is a one-shot probe: this plugin can
   * activate before the web server service is provided, the probe
   * returns undefined, and every route stays unregistered for the process
   * lifetime — the panel then fetches a 404 with an empty body. `ctx.inject`
   * re-runs when the service appears (and again if it is replaced), which is the
   * same pattern the sidebar tab type needs on the client.
   */
  // The HTTP surface is created before the parallel host exists, so the routes
  // close over this stable facade instead of a `const` declared later (TDZ).
  const parallelPorts = {
    readRun: sessionId => parallel?.readRun(sessionId) ?? null,
    launch: params => (parallel === null
      ? Promise.reject(new Error('parallel host is not ready'))
      : parallel.launch(params)),
    cancel: sessionId => (parallel === null ? Promise.resolve(false) : parallel.cancel(sessionId)),
    adoptTrial: (sessionId, nodeId) => (parallel === null
      ? Promise.reject(new Error('parallel host is not ready'))
      : parallel.adoptTrial(sessionId, nodeId)),
  }
  let parallel = null
  let http = null

  /**
   * Cross-compaction restore: the client forks the session first, then asks the
   * Host to clone the checkpoint tree into that child and restore the files.
   * @param {{ sourceSessionId: string, targetSessionId: string, nodeId: string }} params
   */
  function branchRestoreState(params) {
    return branchRestore({
      dataRoot: runtime.dataRoot,
      sourceSessionId: params.sourceSessionId,
      targetSessionId: params.targetSessionId,
      nodeId: params.nodeId,
      engineFor: (sessionId, workspace) => runtime.engineFor(sessionId, workspace),
      sessionFor: sessionId => ctx.sessions.get(sessionId),
      log: message => ctx.logger?.warn?.(message),
    })
  }

  ctx.inject(['webServer'], (injected) => {
    const webServer = injected.get('webServer')
    if (webServer === undefined || webServer === null) return undefined
    http = createHttpSurface({
      server: webServer,
      readState: sessionState,
      readStorage: storageState,
      readDiff: diffState,
      readConfig: readConfigState,
      writeConfig: writeConfigState,
      branchRestore: branchRestoreState,
      parallel: parallelPorts,
    })
    return () => {
      http?.dispose()
      http = null
    }
  })

  // Parallel trials: the approval answerer is registered for this plugin's
  // lifetime (it passes every non-trial request straight through), and the host
  // owns the per-session run snapshots the panel reconnects to.
  const approvals = createTrialApprovals({
    autoApprove: config.parallel.autoApprove,
    onDecision: info => ctx.logger?.info?.(`cr-tree trial approval ${info.outcome} (${info.toolName ?? 'unknown'})`),
  })
  ctx.on('approval/request', approvals.listener)

  // A compaction changes the live surface, so the panel's cached availability
  // is stale even when `tree.json` is not rewritten: realign + invalidate the
  // dirty cache + broadcast `change` on every successful `compaction/end`.
  const onCompactionEnd = createCompactionSync({
    engineFor: (sessionId, workspace) => runtime.engineFor(sessionId, workspace),
    workspaceFor: session => ctx.workingDirectory.get(session),
    publish: sessionId => { http?.publish(sessionId) },
    log: message => ctx.logger?.info?.(message),
    warn: message => ctx.logger?.warn?.(message),
  })
  ctx.on('session/event', (session, event) => {
    void onCompactionEnd(session, event)
  })
  parallel = createParallelHost({
    ctx,
    approvals,
    extraExcludes: config.extraExcludes,
    sessionFor: sessionId => ctx.sessions.get(sessionId),
    engineFor: async (sessionId, session) => {
      if (session !== undefined && session !== null) {
        return runtime.engineFor(sessionId, ctx.workingDirectory.get(session))
      }
      // Adopt must work on a historical node even when the session is not live
      // (after a reload or a host restart): the workspace lives in tree.json.
      const tree = await readJson(sessionPaths(runtime.dataRoot, sessionId).tree)
      if (tree === null || typeof tree.workspace !== 'string') {
        const error = new Error('会话未加载，且本地没有该会话的检查点树')
        error.code = 'CR_NO_SESSION'
        throw error
      }
      return runtime.engineFor(sessionId, tree.workspace)
    },
    publish: (sessionId) => { http?.publish(sessionId) },
  })
  // Stale trial directories are reclaimed when the next run for that session
  // starts (`executeRun` → `sweepTrials`), so activation does not have to scan
  // every session directory here.

  ctx.effect(() => () => {
    http?.dispose()
    http = null
    void parallel?.shutdown?.()
    runtime.releaseAll()
    for (const release of autosaveReleases.values()) release()
    autosaveReleases.clear()
  }, 'cr-tree: teardown')

  /** @param {any} session */
  async function engineForSession(session) {
    return runtime.engineFor(session.id, ctx.workingDirectory.get(session))
  }

  /** Resolve git once; the UI shows whether snapshots are even possible. */
  async function gitStatus() {
    if (gitProbe !== null) return gitProbe
    try {
      gitProbe = { available: true, binary: await runtime.gitBinaryOrThrow() }
    } catch {
      gitProbe = { available: false, binary: null }
    }
    return gitProbe
  }

  /**
   * One JSON snapshot for the sidebar. Reads `tree.json` directly so a cold
   * session (no live Agent) still renders its tree.
   * @param {string} sessionId
   */
  async function sessionState(sessionId) {
    const tree = await readJson(sessionPaths(runtime.dataRoot, sessionId).tree)
    const git = await gitStatus()
    const session = ctx.sessions.get(sessionId)
    const surfaceNodes = session === undefined ? null : [...session.surface.nodes]

    if (tree === null) {
      return {
        session: sessionId,
        initialized: false,
        workspace: session === undefined ? null : ctx.workingDirectory.get(session),
        dataDir: runtime.dataRoot,
        git,
        nodes: [],
        temps: [],
        head: null,
        availability: {},
        parallelRun: parallelPorts.readRun(sessionId),
      }
    }

    const availability = {}
    for (const node of Object.values(tree.nodes)) {
      if (surfaceNodes === null) {
        availability[node.node_id] = { hard: null, reason: null, distilled: null, fs_only: true, hardViaFork: false, forkAtSeq: null }
        continue
      }
      const verdict = restoreAvailability(surfaceNodes, node.context_seq, node.boundary_seq ?? node.context_seq)
      availability[node.node_id] = {
        hard: verdict.hard !== false,
        reason: verdict.hard === false
          ? describeRefusal(node.context_seq < 0 ? 'no-context-seq' : 'not-on-surface')
          : null,
        distilled: verdict.distilled !== null,
        fs_only: true,
        hardViaFork: verdict.hardViaFork === true,
        forkAtSeq: verdict.forkAtSeq ?? null,
      }
    }

    const nodes = Object.values(tree.nodes)
      .sort((a, b) => a.timestamp - b.timestamp)
      .map(node => ({
        node_id: node.node_id,
        parent_id: node.parent_id,
        timestamp: node.timestamp,
        trigger: node.trigger,
        label: node.label,
        summary: node.summary,
        context_seq: node.context_seq,
        boundary_seq: node.boundary_seq ?? node.context_seq,
        pinned: node.pinned === true,
        temp: node.trigger === 'pre_turn_temp' && node.pinned !== true,
        has_pending: Array.isArray(node.pending) && node.pending.length > 0,
        prompt_preview: promptPreviewOf(node.pending),
        starred: node.starred === true,
        /** Nested git roots this node did not capture (gitlink only). */
        submodules: Array.isArray(node.submodules) ? node.submodules : [],
        // Parallel-trial metadata travels with the node: the badge needs
        // `trial.index`, and the inspector renders TrialBlock from it.
        ...(node.trial === undefined || node.trial === null ? {} : { trial: node.trial }),
        ...(node.verdict === undefined || node.verdict === null ? {} : { verdict: node.verdict }),
      }))

    // Unsaved state is computed on demand (a state request), never polled.
    let dirty = null
    if (session !== undefined && git.available) {
      try {
        const engine = await runtime.engineFor(sessionId, ctx.workingDirectory.get(session))
        dirty = await engine.dirty(session)
      } catch {
        dirty = null
      }
    }

    const headId = tree.head
    // The unsaved ghost joins the layout as a real child of HEAD, so it always
    // owns a row of its own (see GHOST_ID in src/graph.js).
    const headVisible = headId !== null && nodes.some(node => node.node_id === headId)
    const ghost = dirty?.isDirty === true && headVisible ? { parentId: headId } : null
    const layoutOptions = ghost === null ? {} : { ghost }
    const graphKey = layoutGraph(nodes, {
      keep: node => node.starred === true
        || node.node_id === headId
        || node.trigger === 'init'
        || node.trigger === 'manual'
        // A trial (and the baseline it branched from) is a deliberate artifact the
        // user asked for, never background noise: keep it in the key view too.
        || node.trigger === 'parallel_trial'
        || node.trigger === 'pre_parallel',
      ...layoutOptions,
    })

    return {
      session: sessionId,
      initialized: true,
      workspace: tree.workspace,
      dataDir: runtime.dataRoot,
      git,
      head: tree.head,
      temps: tree.temps,
      availability,
      /** Paths excluded from every snapshot, for the panel's protection hint. */
      protectedPaths: config.extraExcludes ?? [],
      /** Uncaptured nested roots of HEAD, for the canvas + inspector warnings. */
      headSubmodules: (() => {
        const head = tree.head === null ? undefined : tree.nodes[tree.head]
        return Array.isArray(head?.submodules) ? head.submodules : []
      })(),
      dirty,
      nodes,
      // Laid out on the Host so the canvas and its tests share one algorithm.
      graph: layoutGraph(nodes, layoutOptions),
      graphKey,
      parallelRun: parallelPorts.readRun(sessionId),
    }
  }

  /**
   * Diff summary or single-file diff for one node.
   * @param {{ sessionId: string, nodeId: string, mode: string, file: string | null }} query
   */
  async function diffState({ sessionId, nodeId, mode, file }) {
    const session = ctx.sessions.get(sessionId)
    if (session === undefined) {
      return { error: 'This session is not live; open it to inspect its diffs.' }
    }
    const engine = await runtime.engineFor(sessionId, ctx.workingDirectory.get(session))
    if (file !== null) {
      const result = await engine.fileDiff(nodeId, mode, file)
      return { ...result, rows: diffRows(result.text) }
    }
    return engine.diffFor(nodeId, mode)
  }

  /**
   * Global storage inventory. `sessionId` only marks which row is current.
   * @param {string | null} sessionId
   */
  async function storageState(sessionId) {
    const listing = await listStorage(runtime.dataRoot, { currentSessionId: sessionId })
    return { ...listing, git: await gitStatus() }
  }

  /**
   * Stop everything that owns one session's tree, then delete its directory.
   *
   * Only `<root>/sessions/<id>/` is removed: the workspace, its `.git`, and the
   * DSH chat log are untouched. The running agent is not cancelled — its tree is
   * gone, so the next checkpoint simply reports "not initialized".
   *
   * @param {string} sessionId
   */
  async function purgeSessionTree(sessionId) {
    const release = autosaveReleases.get(sessionId)
    autosaveReleases.delete(sessionId)
    release?.()
    runtime.release(sessionId)
    const existed = await purgeStorage(runtime.dataRoot, sessionId)
    http?.publish(sessionId)
    return existed
  }

  /**
   * Timer checkpoint. Sessions that were never initialized are left alone: the
   * plugin only takes over a conversation after an explicit `/cr init`.
   * @param {any} agent
   */
  async function autosaveTick(agent) {
    const session = agent.session
    try {
      const engine = await engineForSession(session)
      if (!(await engine.status()).initialized) return
      const result = await engine.save(session, { trigger: 'timer' })
      if (result.created) http?.publish(session.id)
    } catch (error) {
      ctx.logger?.warn?.(`cr-tree: timer checkpoint skipped for ${session.id}: ${String(error)}`)
    }
  }

  /**
   * Capture the state a turn is about to start from.
   *
   * Runs inside `agent/pre-step`, so it must be bounded: the loop awaits this
   * listener before issuing the model request. A timeout only skips the
   * snapshot; it never fails the turn.
   *
   * @param {any} agent
   * @param {{ messages?: any[], turn?: number, step?: number }} payload
   */
  async function preTurnSnapshot(agent, payload) {
    if (!config.preTurn.enabled) return
    const session = agent.session
    const engine = await engineForSession(session)
    if (!(await engine.status()).initialized) return

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), config.preTurn.maxMs)
    timer.unref?.()
    try {
      const result = await engine.save(session, {
        trigger: 'pre_turn_temp',
        force: true,
        signal: controller.signal,
        pending: serializePending(payload.messages),
      })
      if (result.created) {
        await engine.pruneTemps().catch(() => {})
        http?.publish(session.id)
      }
    } finally {
      clearTimeout(timer)
    }
  }

  if (config.autoSave.enabled) {
    const intervalMs = config.autoSave.intervalMinutes * 60_000
    const armAutosave = (agent) => {
      if (autosaveReleases.has(agent.id)) return
      // The plugin's own context owns the timer, so plugin unload clears it; the
      // per-agent map also clears it when that agent is disposed.
      autosaveReleases.set(
        agent.id,
        ctx.interval(() => {
          void autosaveTick(agent)
        }, intervalMs),
      )
    }
    ctx.on('agent/created', ({ agent }) => armAutosave(agent))
    ctx.on('agent/disposed', ({ agent }) => {
      const release = autosaveReleases.get(agent.id)
      autosaveReleases.delete(agent.id)
      release?.()
    })
    // Agents that were already live when this plugin activated keep a timer too.
    for (const agent of ctx.agents.list()) armAutosave(agent)
  }

  if (config.preTurn.enabled) {
    ctx.on('agent/pre-step', async (payload, next) => {
      if (payload.step !== 1) return next()
      try {
        await preTurnSnapshot(payload.agent, payload)
      } catch (error) {
        ctx.logger?.warn?.(`cr-tree: pre-turn snapshot skipped: ${String(error)}`)
      }
      return next()
    })
  }

  /** @param {any} invocation */
  async function run(invocation) {
    const parsed = parseCrInput(invocation.rawInput)
    const session = invocation.agent.session
    const ports = {
      engineForSession,
      publish: () => http?.publish(session.id),
      llm: ctx.get('llm'),
    }

    switch (parsed.verb) {
      case 'help':
        return { kind: 'success', text: USAGE }
      case 'invalid':
        return { kind: 'error', text: `${parsed.reason}\n\n${USAGE}` }
      case 'unknown':
        return { kind: 'error', text: `Unknown subcommand "${parsed.word}".\n\n${USAGE}` }

      case 'open': {
        const delivered = http?.open(session.id) === true
        return delivered
          ? { kind: 'success', text: 'Opening the Checkpoints panel.' }
          : {
            kind: 'error',
            text: 'No Checkpoints tab is listening in this window. '
              + 'Open it once from the tree button in the conversation header (or the sidebar guide), then /cr open works.',
          }
      }

      case 'adopt': {
        try {
          const adopted = await parallel.adoptTrial(session.id, parsed.nodeId)
          const node = adopted?.node ?? adopted
          const trial = node?.trial
          const branch = trial === undefined || trial === null ? '?' : trial.index + 1
          return {
            kind: 'success',
            text: `已采纳试错分支 #${branch}（${node?.node_id ?? parsed.nodeId}）。`
              + (adopted?.noticeWritten === false
                ? '工作区已切换到该分支快照；会话未打开，上下文回填已跳过。'
                : '工作区已切换到该分支快照，并已写回上下文。'),
          }
        } catch (error) {
          return { kind: 'error', text: `采纳失败：${error instanceof Error ? error.message : String(error)}` }
        }
      }

      case 'init': {
        const engine = await engineForSession(session)
        const result = await engine.initialize(session)
        http?.publish(session.id)
        // Opening the panel is best-effort: it only succeeds when a window is listening.
        const opened = http?.open(session.id) === true
        if (!result.created) {
          return {
            kind: 'success',
            text: `Already initialized at ${result.node?.node_id ?? '(no head)'}.\nData: ${engine.paths.dir}`,
          }
        }
        return {
          kind: 'success',
          text: `Initialized.\nRoot node: ${result.node.node_id}\nData: ${engine.paths.dir}`
            + (opened ? '\nOpened the Checkpoints panel.' : ''),
        }
      }

      case 'save': {
        const engine = await engineForSession(session)
        const result = await engine.save(session, { trigger: 'manual', label: parsed.label })
        if (!result.created) {
          return { kind: 'success', text: 'Nothing changed since the last checkpoint — no node created.' }
        }
        http?.publish(session.id)
        const changed = [result.fsChanged ? 'files' : null, result.contextChanged ? 'context' : null]
          .filter(Boolean)
          .join(' + ')
        return {
          kind: 'success',
          text: `Saved ${result.node.node_id}${parsed.label === null ? '' : ` "${parsed.label}"`} (${changed}).`,
        }
      }

      case 'pin': {
        const engine = await engineForSession(session)
        try {
          await engine.pinNode(parsed.nodeId, parsed.label)
        } catch (error) {
          return { kind: 'error', text: `${error instanceof Error ? error.message : String(error)}` }
        }
        http?.publish(session.id)
        return { kind: 'success', text: `Pinned ${parsed.nodeId} as a checkpoint.` }
      }

      case 'rename': {
        const engine = await engineForSession(session)
        try {
          await engine.renameNode(parsed.nodeId, parsed.label)
        } catch (error) {
          if (error?.code === 'CR_UNKNOWN_NODE') {
            return { kind: 'error', text: `Unknown node ${parsed.nodeId}.` }
          }
          throw error
        }
        http?.publish(session.id)
        return { kind: 'success', text: `Renamed ${parsed.nodeId} to "${parsed.label}".` }
      }

      case 'delete': {
        const engine = await engineForSession(session)
        try {
          const result = await engine.deleteNode(parsed.nodeId)
          http?.publish(session.id)
          return {
            kind: 'success',
            text: [
              `Deleted checkpoint ${parsed.nodeId}.`,
              result.reparented.length === 0
                ? 'It had no children.'
                : `Re-attached ${result.reparented.length} child node(s) to ${result.node.parent_id}.`,
              `HEAD is now ${result.head ?? '(none)'}; the workspace and context were not touched.`,
            ].join('\n'),
          }
        } catch (error) {
          if (error?.code === 'CR_ROOT_PROTECTED') {
            return { kind: 'error', text: `${error.message}` }
          }
          throw error
        }
      }

      case 'purge': {
        if (parsed.target === 'current') {
          const existed = await purgeSessionTree(session.id)
          return {
            kind: 'success',
            text: existed
              ? `Deleted this session's checkpoint tree. The workspace and chat log are untouched.`
              : 'This session had no checkpoint tree.',
          }
        }

        if (parsed.target === 'others') {
          const listing = await listStorage(runtime.dataRoot, { currentSessionId: session.id })
          const targets = listing.sessions.filter(entry => entry.session_id !== session.id)
          let removed = 0
          for (const entry of targets) {
            if (await purgeSessionTree(entry.session_id)) removed += 1
          }
          return {
            kind: 'success',
            text: `Purged ${removed} of ${targets.length} other session tree(s). This session was kept.`,
          }
        }

        const existed = await purgeSessionTree(parsed.target)
        return {
          kind: 'success',
          text: existed
            ? `Deleted the checkpoint tree for ${parsed.target}.`
            : `No checkpoint tree exists for ${parsed.target}.`,
        }
      }

      case 'star': {
        const engine = await engineForSession(session)
        let outcome
        try {
          outcome = await engine.starNode(parsed.nodeId)
        } catch (error) {
          if (error?.code === 'CR_UNKNOWN_NODE') {
            return { kind: 'error', text: `Unknown node ${parsed.nodeId}.` }
          }
          throw error
        }
        http?.publish(session.id)
        return { kind: 'success', text: `${outcome.starred ? 'Starred' : 'Unstarred'} ${parsed.nodeId}.` }
      }

      case 'status': {
        const engine = await engineForSession(session)
        const state = await engine.status()
        if (!state.initialized) return { kind: 'success', text: 'Not initialized. Run /cr init.' }
        const document = await engine.document()
        const headNode = document.head === null ? null : document.nodes[document.head]
        const git = await gitStatus()
        return {
          kind: 'success',
          text: [
            `Workspace: ${state.workspace}`,
            `Data: ${engine.paths.dir}`,
            `Git: ${git.available ? git.binary : 'MISSING — snapshots cannot run'}`,
            `HEAD: ${state.head ?? '(none)'}${headNode === null ? '' : `  ${stamp(headNode.timestamp)}  ${headNode.trigger}`}`,
            `Nodes: ${state.nodes}   Temps: ${state.temps}`,
            `Baseline: ${document.sync === undefined ? '(none)' : `seq ${document.sync.context_seq}`}`,
            `Protected: ${(config.extraExcludes ?? []).length === 0 ? '(none configured)' : config.extraExcludes.join(', ')}`,
            ...(headNode === null ? [] : [submoduleWarning(headNode)].filter(line => line !== null)),
          ].join('\n'),
        }
      }

      case 'log': {
        const engine = await engineForSession(session)
        const document = await engine.document()
        const nodes = Object.values(document.nodes)
          .sort((a, b) => b.timestamp - a.timestamp)
          .slice(0, parsed.count)
        if (nodes.length === 0) return { kind: 'success', text: 'No checkpoints yet.' }
        return { kind: 'success', text: ['* = HEAD', ...nodes.map(node => nodeLine(node, document.head))].join('\n') }
      }

      case 'restore':
        return restoreCommand(ctx, config, session, invocation.agent, parsed, ports)
      case 'redo':
        return redoCommand(ctx, config, session, invocation.agent, parsed, ports)

      default:
        return { kind: 'error', text: USAGE }
    }
  }

  ctx.commands.register({
    name: 'cr',
    description: 'Checkpoint tree: init, open, save, status, log, pin, rename, star, delete, restore, redo, adopt, purge',
    input: { hint: 'init | open | save [label] | log [n] | restore <node> hard|fs_only|distilled [note] | redo [steering] | adopt <node> | purge current|others' },
    handler: run,
  })
}

/**
 * Execute one restore.
 *
 * Order matters and is shared by every mode: protect unsaved work first, then
 * move files, then touch the context, then re-pin the baseline so this visit is
 * not mistaken for unsaved work on the next one.
 */
async function restoreCommand(ctx, config, session, agent, parsed, ports) {
  const engine = await ports.engineForSession(session)
  const surfaceNodes = [...session.surface.nodes]
  const plan = await engine.planRestore(parsed.nodeId, surfaceNodes)
  const target = plan.node

  if (parsed.mode === 'hard' && plan.availability.hard === false) {
    const text = plan.availability.hardViaFork === true
      ? 'hard restore refused: this checkpoint predates a compaction — restore it as a new branch from the sidebar (Files only still works here)'
      : `hard restore refused: ${describeRefusal(target.context_seq < 0 ? 'no-context-seq' : 'not-on-surface')}`
    return { kind: 'error', text }
  }

  if (parsed.mode === 'distilled') {
    return distilledCommand(ctx, config, session, agent, parsed, ports, engine, plan)
  }

  const backup = config.restore.autoBackup ? await engine.autoBackup(session) : null
  await engine.restoreWorkspace(parsed.nodeId)

  const lines = [
    `Restored workspace to ${parsed.nodeId}${target.label === null ? '' : ` "${target.label}"`}.`,
    backup === null ? 'Nothing unsaved to protect.' : `Protected the previous state as ${backup.node_id}.`,
  ]
  const uncaptured = submoduleWarning(target)
  if (uncaptured !== null) lines.push(uncaptured)

  if (parsed.mode === 'hard') {
    const replacement = plan.availability.hard === false ? null : plan.availability.hard.plan
    if (replacement === null || replacement === undefined) {
      lines.push('Context was already at this node — nothing to shadow.')
    } else {
      appendSurfaceReplacement(session, replacement,
        `${RESTORE_NOTE_PREFIX} 已回滚到检查点 ${parsed.nodeId}`
        + `${target.label === null ? '' : `「${target.label}」`}：此前多出的对话已从上下文中移除，工作区已同步。`,
      )
      lines.push(`Context rolled back to this node (shadowed seq ${replacement.startSeq}..${replacement.endSeq}).`)
    }
    await engine.syncBaseline(session)
  } else if (parsed.mode === 'fs_only') {
    const snapshot = await engine.contextSnapshot(parsed.nodeId)
    if (snapshot === null) {
      lines.push('This node has no stored context to export.')
    } else {
      await ensureDir(engine.paths.exportsDir)
      const exportPath = join(engine.paths.exportsDir, `${parsed.nodeId}-${Date.now().toString(36)}.md`)
      await writeFile(
        exportPath,
        renderMarkdown(snapshot, {
          nodeId: parsed.nodeId,
          label: target.label,
          sessionId: session.id,
          workspace: (await engine.status()).workspace ?? '',
        }),
        'utf8',
      )
      injectNotice(
        agent,
        `[cr-tree] Workspace restored to checkpoint ${parsed.nodeId}. `
        + `The conversation context was NOT rolled back — that checkpoint's history is exported read-only at:\n${exportPath}\n`
        + 'Read that file when you need the earlier state of the conversation.',
      )
      lines.push(`Context kept; this node's history exported to ${exportPath}.`)
    }
    await engine.syncBaseline(session)
  }

  ports.publish()
  return { kind: 'success', text: lines.join('\n') }
}

/**
 * `distilled`: roll back, then tell the model what was learned on the way out.
 *
 * Linear jump (the target is an ancestor of HEAD): the anchor is the target, so
 * `(target, tail]` is replaced and the insights come from that span.
 *
 * Cross-branch jump (`C -> B`, LCA `A`): the anchor is the LCA, so `(A, tail]`
 * is replaced by one message carrying both the target branch's rebuilt context
 * and the hindsight harvested from the abandoned branch.
 */
async function distilledCommand(ctx, config, session, agent, parsed, ports, engine, plan) {
  const tree = await engine.document()
  const target = plan.node
  const headId = tree.head
  const linear = headId !== null && isAncestor(tree, target.node_id, headId)
  const crossBranch = !linear
  const anchorId = linear ? target.node_id : (headId === null ? null : lowestCommonAncestor(tree, target.node_id, headId))
  const anchorNode = anchorId === null ? null : tree.nodes[anchorId]
  if (anchorNode === undefined || anchorNode === null) {
    return { kind: 'error', text: 'distilled restore refused: this node has no shared fork point with the current branch.' }
  }
  const label = target.label ?? target.node_id

  const surfaceNodes = [...session.surface.nodes]
  const distilled = planDistilledShadow(surfaceNodes, anchorNode.context_seq)
  if (!distilled.ok) {
    return { kind: 'error', text: `distilled restore refused: ${describeRefusal(distilled.reason)}` }
  }

  // Read both transcripts before the restore changes the surface.
  const before = snapshotContext(session)
  const targetSnapshot = await engine.contextSnapshot(target.node_id)
  const abandoned = messagesAfter(before, anchorNode.context_seq)
  const targetBranch = crossBranch && targetSnapshot !== null
    ? messagesAfter(targetSnapshot, anchorNode.context_seq)
    : []

  const { system, prompt } = buildInsightPrompt({
    crossBranch,
    abandonedTranscript: transcript(abandoned),
    targetTranscript: transcript(targetBranch),
    targetLabel: label,
    userNote: parsed.note ?? null,
  })

  const summary = await summarize({
    llm: ports.llm,
    selection: agent.model?.current?.(),
    system,
    prompt,
    sessionId: session.id,
    timeoutMs: 20_000,
    maxTokens: 400,
  })

  const insights = summary.degraded
    ? fallbackInsights({ abandoned, crossBranch })
    : normalizeInsights(summary.text)
  const text = composeDistilledMessage({
    crossBranch,
    nodeId: target.node_id,
    targetLabel: label,
    anchorId: crossBranch ? anchorId : null,
    insights,
    targetDigest: crossBranch ? transcript(targetBranch, { maxChars: 2000, maxMessages: 12 }) : null,
    degraded: summary.degraded,
    userNote: parsed.note ?? null,
  })

  const backup = config.restore.autoBackup ? await engine.autoBackup(session) : null
  await engine.restoreWorkspace(target.node_id)

  const lines = [
    `Restored workspace to ${parsed.nodeId}${target.label === null ? '' : ` "${target.label}"`}.`,
    backup === null ? 'Nothing unsaved to protect.' : `Protected the previous state as ${backup.node_id}.`,
  ]
  const uncaptured = submoduleWarning(target)
  if (uncaptured !== null) lines.push(uncaptured)

  if (distilled.plan === null) {
    lines.push('Context was already at this anchor — nothing to replace.')
  } else {
    appendSurfaceReplacement(session, distilled.plan, text)
    lines.push(
      `Context rebuilt from the ${crossBranch ? `fork point ${anchorId}` : 'target node'} `
      + `(shadowed seq ${distilled.plan.startSeq}..${distilled.plan.endSeq}).`,
    )
  }
  lines.push(
    crossBranch
      ? `Injected: target-branch context digest + ${insights.length} hindsight insight(s).`
      : `Injected ${insights.length} hindsight insight(s).`,
  )
  if (summary.degraded) lines.push(`Model summary unavailable (${summary.reason}); used the structural summary.`)
  if (typeof parsed.note === 'string' && parsed.note.length > 0) {
    lines.push('Your guidance was preserved verbatim as the lead takeaway.')
  }

  await engine.syncBaseline(session)
  ports.publish()
  return { kind: 'success', text: lines.join('\n') }
}

/**
 * `redo`: re-run the last turn from its pre-turn snapshot.
 *
 * The captured instruction is re-submitted after the surface is rolled back, so
 * the old copy is shadowed and the new turn is the only one the model sees.
 */
async function redoCommand(ctx, config, session, agent, parsed, ports) {
  const engine = await ports.engineForSession(session)
  const tree = await engine.document()
  const tempId = tree.temps.length === 0 ? undefined : tree.temps[tree.temps.length - 1]
  const temp = tempId === undefined ? undefined : tree.nodes[tempId]
  if (temp === undefined) {
    return { kind: 'error', text: 'No pre-turn snapshot to redo. One is recorded at the start of each turn.' }
  }
  const pending = Array.isArray(temp.pending) ? temp.pending : []
  if (pending.length === 0) {
    return { kind: 'error', text: 'The last turn recorded no instruction to re-submit.' }
  }

  // Validate the context plan BEFORE touching anything: refusing after
  // `restoreWorkspace` would leave the workspace overwritten and un-baselined.
  const replacement = planLinearShadow([...session.surface.nodes], temp.context_seq)
  if (!replacement.ok) {
    return { kind: 'error', text: `redo refused: ${describeRefusal(replacement.reason)}` }
  }

  try {
    if (agent.status === 'running') {
      agent.cancel({ kind: 'user' })
      await agent.whenIdle()
    }
  } catch (error) {
    ctx.logger?.warn?.(`cr-tree: could not settle the agent before redo: ${String(error)}`)
  }

  const backup = config.restore.autoBackup ? await engine.autoBackup(session) : null
  // HEAD returns to the branch the temp belongs to, never to the temp itself:
  // the temp is a hidden side record, not a position in the tree.
  const treeAfterBackup = await engine.document()
  const branchId = permanentAncestorId(treeAfterBackup, temp.node_id) ?? temp.node_id
  await engine.restoreWorkspace(temp.node_id, { headId: branchId })

  if (replacement.plan !== null) {
    appendSurfaceReplacement(session, replacement.plan,
      `${RESTORE_NOTE_PREFIX} 已回退到本轮开始前的状态（redo）：上一次尝试已从上下文中移除。`,
    )
  }

  const content = rebuildInstruction(pending, parsed.steering)
  // Pin the baseline *before* waking the agent: the new turn's pre-step snapshot
  // takes the lock immediately, and a later pin would overwrite its result. The
  // workspace is at the temp's snapshot while HEAD names the branch, so the
  // filesystem hash has to be stated explicitly.
  await engine.syncBaseline(session, { treeHash: temp.tree_hash })
  agent.followup({ id: randomUUID(), role: 'user', source: { kind: 'cr-user' }, content })
  ports.publish()

  const lines = [
    `Re-running the last turn from ${temp.node_id}.`,
    backup === null ? 'Nothing unsaved to protect.' : `Protected the previous state as ${backup.node_id}.`,
  ]
  const uncaptured = submoduleWarning(temp)
  if (uncaptured !== null) lines.push(uncaptured)
  if (replacement.plan !== null) {
    lines.push(`Shadowed the previous attempt (seq ${replacement.plan.startSeq}..${replacement.plan.endSeq}).`)
  }
  lines.push(parsed.steering === null ? 'Re-submitted the original instruction.' : `Re-submitted it with: "${parsed.steering}".`)
  return { kind: 'success', text: lines.join('\n') }
}
