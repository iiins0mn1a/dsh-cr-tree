/**
 * Host wiring for parallel trials: the real `ports` the orchestrator asks for.
 *
 * Everything environment-specific lives here — child Agent creation, the seed
 * prefix, the model route, the verifier call and the adopt write-back — so the
 * orchestrator stays a pure state machine and the tests can drive it with fakes.
 */

import { randomUUID } from 'node:crypto'

import { normalizeExcludes } from './excludes.js'
import { composeDiffBundle } from './diff.js'
import { executeRun } from './parallel-orchestrator.js'
import { verifyTrials } from './parallel-verifier.js'
import { appendNotice } from './session-bridge.js'

/**
 * The last completed turn's event prefix, or null when no turn finished yet.
 * @param {any} session
 * @returns {any[] | null}
 */
export function seedOf(session) {
  const log = Array.isArray(session?.log) ? session.log : null
  if (log === null) return null
  for (let index = log.length - 1; index >= 0; index -= 1) {
    if (log[index]?.type === 'turn/end') return log.slice(0, index + 1)
  }
  return null
}

/**
 * The parent's current model route, as `AgentOptions`.
 * @param {any} ctx
 * @param {any} session
 * @returns {{ provider: string, model: string, reasoningEffort?: string } | null}
 */
export function modelOf(ctx, session) {
  const selection = ctx.agents?.get?.(session?.id)?.model?.current?.()
    ?? ctx.sessionProjections?.read?.('modelSelection', session?.id)?.next
    ?? null
  if (selection === null || typeof selection !== 'object') return null
  if (typeof selection.provider !== 'string' || typeof selection.model !== 'string') return null
  return {
    provider: selection.provider,
    model: selection.model,
    ...(selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort }),
  }
}

/** The assistant's final text in one child session. */
function assistantTextOf(ctx, childSessionId) {
  const child = ctx.sessions?.get?.(childSessionId)
  if (child === undefined || child === null) return ''
  let messages
  try {
    messages = child.deriveMessages()
  } catch {
    return ''
  }
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message?.role !== 'assistant') continue
    const text = (message.content ?? [])
      .filter(block => block?.type === 'text' && typeof block.text === 'string')
      .map(block => block.text)
      .join('\n')
      .trim()
    if (text.length > 0) return text
  }
  return ''
}

/**
 * @param {object} options
 * @param {any} options.ctx plugin context
 * @param {(sessionId: string, session: any) => Promise<any>} options.engineFor
 * @param {(sessionId: string) => any} options.sessionFor
 * @param {(sessionId: string) => void} options.publish SSE change
 * @param {any} options.approvals scoped approval registry
 * @param {readonly any[]} [options.extraExcludes] configured exclude paths
 */
export function createParallelHost({ ctx, engineFor, sessionFor, publish, approvals, extraExcludes = [] }) {
  /** One warning line, through the host logger when it exists. */
  const logWarn = (message) => {
    try {
      ctx?.logger?.warn?.(message)
    } catch {
      // logging is best effort
    }
  }

  /** One info line, through the host logger when it exists. */
  const logInfo = (message) => {
    try {
      (ctx?.logger?.info ?? ctx?.logger?.warn)?.call(ctx.logger, message)
    } catch {
      // logging is best effort
    }
  }

  /** @type {Map<string, object>} latest snapshot per session */
  const runs = new Map()
  /** @type {Map<string, { abort: () => void }>} */
  const cancels = new Map()
  /** @type {Map<string, Promise<object>>} */
  const pending = new Map()
  /** Sessions whose run was started but has not published its first state yet. */
  const busy = new Set()

  /** @param {string} sessionId */
  function readRun(sessionId) {
    return runs.get(String(sessionId)) ?? null
  }

  /**
   * Start one run. Throws when the preflight fails, so the HTTP route can answer
   * 400/409 instead of a silent 202.
   * @param {{ sessionId: string, prompt: string, count: number, autoVerify: boolean, criteria: string | null, autoAdopt: boolean, timeoutMs?: number, runId?: string }} params
   * @param {{ session: any, engine: any } | null} [pre] already resolved preflight
   */
  async function start(params, pre = null) {
    const sessionId = String(params.sessionId)
    if (cancels.has(sessionId)) {
      const error = new Error('该会话已有并行试错在运行')
      error.code = 'CR_PARALLEL_BUSY'
      throw error
    }
    const session = pre?.session ?? sessionFor(sessionId)
    if (session === undefined || session === null) {
      const error = new Error('会话不存在或未加载')
      error.code = 'CR_NO_SESSION'
      throw error
    }
    const engine = pre?.engine ?? await engineFor(sessionId, session)
    // Parallel trials are a derived feature of an existing checkpoint tree:
    // never initialize one behind the user's back.

    const model = modelOf(ctx, session)
    // The child needs the SAME composition as the parent. `meta.agentPreset` is
    // only metadata: the preset's plugins (bash, fs, glob, …) are mounted by the
    // caller's `setup`, the same way the Host's own session controller does it:
    //   const resolvedId = (await presets.resolve(presetId)).id
    //   setup: async (agentCtx) => { await presets.mount(agentCtx, resolvedId) }
    // Without that mount a child has only the root-scoped tools
    // (`working_directory`, `load_workspace_dependencies`) and every file/shell
    // call answers `unknown tool`.
    const presets = (() => {
      try {
        return ctx.get('agentPresets') ?? null
      } catch {
        return null
      }
    })()
    let resolvedPreset = null
    if (presets !== null) {
      try {
        const requested = presets.presetForSession?.(session) ?? undefined
        resolvedPreset = (await presets.resolve(requested)).id
      } catch (error) {
        logWarn(`cr-tree: could not resolve the parent agent preset: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    const presetSetup = async (agentCtx) => {
      if (presets === null || resolvedPreset === null) return
      await presets.mount(agentCtx, resolvedPreset)
    }
    // Agent creation is a registry operation in DSH >= 0.2.3: the public entry is
    // `ctx.agents.create(options)` — the loop registers its factory on the
    // registry, and ownership follows the accessing context, so the options are
    // the only argument. `ctx.agentLoop.createAgent(ownerCtx, options)` became
    // private in that release and is kept here only as the pre-0.2.3 fallback.
    const probe = (name) => {
      try {
        return ctx.get(name) ?? null
      } catch {
        return null
      }
    }
    const registry = probe('agents')
    const legacyLoop = probe('agentLoop')
    const factory = typeof registry?.create === 'function'
      ? { create: options => registry.create(options) }
      : typeof legacyLoop?.createAgent === 'function'
        ? { create: options => legacyLoop.createAgent(ctx, options) }
        : null
    const llm = ctx.get('llm') ?? null

    const ports = {
      excludes: normalizeExcludes(extraExcludes),
      publish(run) {
        runs.set(sessionId, run)
        publish(sessionId)
      },
      registerCancel(abort) {
        if (typeof abort === 'function') cancels.set(sessionId, { abort })
        else cancels.delete(sessionId)
      },
      async spawnTrial({ cwd, signal, runId }) {
        if (factory === null) {
          throw new Error('宿主未提供 agent 创建入口（ctx.agents.create 与 ctx.agentLoop.createAgent 均不可用），无法创建试错子会话')
        }
        const childId = `session-cr-${randomUUID()}`
        const seed = seedOf(session)
        const handle = await factory.create({
          sessionId: childId,
          meta: {
            cwd,
            parentSession: session.id,
            origin: 'subagent',
            ...(resolvedPreset === null ? {} : { agentPreset: resolvedPreset }),
            ...(seed === null ? {} : { isSeeded: true }),
          },
          ...(seed === null ? {} : { inheritedEventCount: seed.length, seed }),
          ...(model === null ? {} : { agentOptions: model }),
          setup: presetSetup,
          signal,
        })
        approvals.register(handle.agent.id, { trialDir: cwd, parentSessionId: session.id, runId })
        logInfo(`cr-tree: trial ${handle.agent.id} spawned preset=${resolvedPreset ?? '(default)'} cwd=${cwd}`)
        // Belt and braces: the session cwd is already the trial directory, but an
        // explicit grant keeps harness file tools writable there even when the
        // deployment default or a parent override points somewhere else.
        let releaseRoot = null
        try {
          const childSession = ctx.sessions?.get?.(handle.agent.id)
          // Same rule: the sandbox policy service is not injected here, so it must
          // be probed through `ctx.get`.
          const policy = ctx.get('sandboxPolicy')
          if (childSession !== undefined && childSession !== null && typeof policy?.registerWritableRoot === 'function') {
            releaseRoot = policy.registerWritableRoot(childSession, cwd) ?? null
          }
        } catch (error) {
          logWarn(`cr-tree: could not grant ${cwd} to trial ${handle.agent.id}: ${error instanceof Error ? error.message : String(error)}`)
        }
        return {
          agent: handle.agent,
          dispose: async () => {
            approvals.release(handle.agent.id)
            try {
              releaseRoot?.()
            } catch {
              // the grant dies with the session anyway
            }
            await handle.dispose()
          },
        }
      },
      followup(agent, prompt) {
        agent.followup({
          id: randomUUID(),
          role: 'user',
          source: { kind: 'cr-tree-trial' },
          content: [{ type: 'text', text: prompt }],
        })
      },
      async whenIdle(agent) {
        await agent.whenIdle()
      },
      readReply(agent) {
        // Capped, not truncated to a teaser: the audit panel shows the real text.
        return assistantTextOf(ctx, agent.id).slice(0, 16_000)
      },
      /** Surface refused or failed tool calls instead of failing silently. */
      auditTools(agent) {
        let child
        try {
          child = ctx.sessions?.get?.(agent.id)
        } catch {
          return
        }
        if (child === undefined || child === null) return
        // The mounted composition is observable in the request header the loop
        // recorded: if the tool set is still tiny, the mount did not happen.
        try {
          const header = child.requestHeader?.()
          const tools = header?.header?.tools
          const names = Array.isArray(tools) ? tools.map(tool => tool?.name).filter(Boolean) : []
          const line = `cr-tree: trial ${agent.id} preset=${resolvedPreset ?? '(default)'} tools=${names.length} [${names.slice(0, 8).join(', ')}]`
          if (names.length <= 2) logWarn(`${line} — tool set looks truncated`)
          else logInfo(line)
        } catch {
          // an absent header is not worth failing a trial over
        }
        const events = child.log ?? []
        for (const event of events) {
          if (event?.type !== 'tool/result') continue
          if (event.data?.message?.isError !== true) continue
          const text = (event.data.message.content ?? []).map(block => block.text ?? '').join(' ').slice(0, 300)
          logWarn(`cr-tree: trial ${agent.id} tool call failed: ${text}`)
        }
      },
      async diffFiles(baseTree, treeSha, paths) {
        const files = []
        for (const path of paths) {
          let text = ''
          try {
            text = await engine.backend.diffFileText(baseTree, treeSha, path)
          } catch {
            text = ''
          }
          files.push({ path, text })
        }
        return composeDiffBundle(files)
      },
      async recordTrialNode(input) {
        return engine.recordTrial(session, input)
      },
      async updateNodeVerdict(nodeId, verdict) {
        // Awaited by the orchestrator: `autoAdopt` must never read a node whose
        // verdict is still in flight.
        await engine.updateNode(nodeId, { verdict })
      },
      verify(input) {
        return verifyTrials({
          llm,
          selection: model,
          prompt: input.prompt,
          criteria: input.criteria,
          trials: input.trials,
          signal: input.signal,
          warn: logWarn,
        })
      },
      adopt(nodeId) {
        return adoptTrial(sessionId, nodeId)
      },
      /** One trial died: leave a full stack in the host log, not just in the panel. */
      logError({ index, message, stack }) {
        const text = `cr-tree: parallel trial #${index + 1} failed: ${message}\n${stack ?? ''}`
        try {
          ctx.logger?.warn?.(text)
        } catch {
          // a logger that throws must not mask the trial failure
        }
      },
    }

    const promise = executeRun({
      session,
      engine,
      backend: engine.backend,
      paths: engine.paths,
      params: {
        runId: params.runId,
        prompt: params.prompt,
        count: params.count,
        autoVerify: params.autoVerify,
        autoAdopt: params.autoAdopt,
        criteria: params.criteria,
        timeoutMs: params.timeoutMs ?? 300_000,
      },
      ports,
    }).finally(() => {
      cancels.delete(sessionId)
      pending.delete(sessionId)
    })
    pending.set(sessionId, promise)
    const run = await promise
    return run
  }

  /**
   * Abort the active run and wait (bounded) for its cleanup.
   * @param {string} sessionId
   * @returns {Promise<boolean>}
   */
  async function cancel(sessionId) {
    const entry = cancels.get(String(sessionId))
    if (entry === undefined) return false
    entry.abort()
    const running = pending.get(String(sessionId))
    if (running !== undefined) {
      await Promise.race([
        running.catch(() => undefined),
        new Promise(resolve => setTimeout(resolve, 10_000)),
      ])
    }
    return true
  }

  /**
   * Adopt one trial: restore its files, move HEAD, re-baseline, then tell the
   * parent session what happened (a `user/message`, never a fake assistant turn).
   *
   * Works off `tree.json` alone — it never reads the in-memory `runs` map, so a
   * history node stays adoptable after a reload or a host restart.
   * @param {string} sessionId
   * @param {string} nodeId
   */
  async function adoptTrial(sessionId, nodeId) {
    const session = sessionFor(sessionId) ?? null
    const engine = await engineFor(sessionId, session ?? undefined)
    let node
    try {
      node = await engine.adoptNode(nodeId)
    } catch (error) {
      const text = `cr-tree: adopt ${nodeId} failed: ${error instanceof Error ? error.message : String(error)}\n${error instanceof Error ? error.stack ?? '' : ''}`
      try {
        ctx.logger?.warn?.(text)
      } catch {
        // logging is best effort
      }
      throw error
    }

    if (session === null) {
      // Files and HEAD moved, but there is no live session to write a notice into.
      try {
        ctx.logger?.warn?.(`cr-tree: adopted ${nodeId} without a live session; context notice skipped`)
      } catch {
        // ignored
      }
      await engine.syncBaseline(session).catch(() => undefined)
      publish(sessionId)
      return { node, noticeWritten: false }
    }

    // Order matters: the notice advances the context sequence, so the baseline
    // must be pinned AFTER it — otherwise the fresh adoption is instantly dirty.
    appendNotice(session, adoptionNotice(node))
    await engine.syncBaseline(session)
    publish(sessionId)
    return { node, noticeWritten: true }
  }

  return { runs, readRun, start, launch, cancel, adoptTrial, shutdown }

  /**
   * Preflight, then run in the background and return the run id immediately.
   *
   * Everything that can refuse the request happens **before** the 202: a missing
   * session, a busy session and an uninitialized tree all throw here. Failures
   * after the response are recorded as a failed run snapshot, never swallowed —
   * the earlier `.catch(() => undefined)` is what made a dead run look like
   * "nothing happened".
   * @param {object} params
   * @returns {Promise<{ runId: string }>}
   */
  async function launch(params) {
    const sessionId = String(params.sessionId)
    if (busy.has(sessionId) || cancels.has(sessionId)) {
      const error = new Error('该会话已有并行试错在运行')
      error.code = 'CR_PARALLEL_BUSY'
      throw error
    }
    const session = sessionFor(sessionId)
    if (session === undefined || session === null) {
      const error = new Error('会话不存在或未加载')
      error.code = 'CR_NO_SESSION'
      throw error
    }
    const engine = await engineFor(sessionId, session)
    // Parallel trials are a derived view over an existing checkpoint tree:
    // refuse before reserving the session or returning 202.
    const status = await engine.status()
    if (status?.initialized !== true) {
      const error = new Error('Checkpoint tree is not initialized for this session')
      error.code = 'CR_NOT_INITIALIZED'
      throw error
    }
    busy.add(sessionId)
    const runId = `run-${randomUUID().slice(0, 8)}`
    const promise = start({ ...params, runId }, { session, engine })
      .catch((error) => {
        const failed = {
          runId,
          sessionId,
          status: 'failed',
          prompt: params.prompt,
          count: params.count,
          autoVerify: params.autoVerify,
          criteria: params.criteria ?? null,
          startedAt: Date.now(),
          finishedAt: Date.now(),
          trials: [],
          error: error instanceof Error ? error.message : String(error),
        }
        runs.set(sessionId, failed)
        try {
          ctx.logger?.warn?.(`cr-tree: parallel run ${runId} failed to start: ${failed.error}`)
        } catch {
          // logging is best effort
        }
        publish(sessionId)
        return failed
      })
      .finally(() => {
        busy.delete(sessionId)
      })
    pending.set(sessionId, promise)
    return { runId }
  }

  /** Abort every active run; used when the plugin unloads. */
  async function shutdown() {
    const active = [...pending.values()]
    for (const entry of cancels.values()) {
      try {
        entry.abort()
      } catch {
        // an already-aborted controller is fine
      }
    }
    await Promise.race([
      Promise.allSettled(active),
      new Promise(resolve => setTimeout(resolve, 5_000)),
    ])
  }
}

/**
 * The context note written back into the parent session.
 * @param {any} node
 * @returns {string}
 */
export function adoptionNotice(node) {
  const trial = node?.trial
  // The verifier verdict lives on the node, not inside the trial record.
  const verdict = node?.verdict ?? trial?.verdict ?? null
  const lines = []
  if (trial === undefined || trial === null) {
    lines.push(`已采纳检查点 ${node.node_id}。`)
  } else {
    const score = verdict === null
      ? ''
      : `（${verdict.passed === true ? '通过' : '未通过'}，${verdict.score}/100${verdict.winner === true ? '，推荐分支' : ''}）`
    lines.push(`已采纳并行试错分支 #${trial.index + 1}/${trial.total}${score}。`)
    if (trial.prompt.length > 0) lines.push(`原始任务：${trial.prompt}`)
    if (trial.assistantSummary.length > 0) lines.push(`该路结论：\n${trial.assistantSummary}`)
    if (trial.changedFiles.length > 0) {
      lines.push(`变更文件（${trial.changedFiles.length}）：\n${trial.changedFiles.map(file => `- ${file}`).join('\n')}`)
    }
  }
  lines.push('工作区文件已切换到该分支的快照，后续对话基于这个状态继续。')
  return lines.join('\n\n')
}
