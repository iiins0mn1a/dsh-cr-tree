/**
 * Parallel trial orchestration.
 *
 * One run per session: a shared base node, N isolated working directories, N
 * hidden child agents, then (optionally) one verification round and an adopt.
 *
 * Invariants this module must not break:
 *   - trial nodes are direct children of a *permanent* base node, never of a
 *     `pre_turn_temp`;
 *   - the parent HEAD does not move while trials run or while they wait for an
 *     adopt;
 *   - every child handle is disposed and every trial directory removed in a
 *     `finally`, whatever way the run ends.
 */

import { randomUUID } from 'node:crypto'

import { getNode, permanentAncestorId } from './tree.js'
import {
  captureTrial,
  cleanupTrial,
  materializeTrial,
  sweepTrials,
  trialChanges,
  trialDir,
  trialStat,
} from './parallel-workspace.js'

/** @returns {'preparing'} */
function initialState({ runId, sessionId, prompt, count, autoVerify, criteria, baseNodeId, startedAt }) {
  return {
    runId,
    sessionId,
    baseNodeId,
    prompt,
    count,
    autoVerify,
    criteria,
    status: 'preparing',
    startedAt,
    trials: [],
  }
}

/**
 * Wrap a promise with a deadline that rejects as a timeout.
 * @template T
 * @param {Promise<T>} promise
 * @param {number} ms
 * @param {AbortController} controller aborted when the deadline hits
 * @returns {Promise<T>}
 */
function withTimeout(promise, ms, controller) {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort()
      reject(new Error(`trial timed out after ${Math.round(ms / 1000)}s`))
    }, ms)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

/**
 * Run one parallel trial batch.
 *
 * @param {object} options
 * @param {any} options.session parent session
 * @param {any} options.engine cr-tree engine for that session
 * @param {any} options.backend shadow git snapshot backend
 * @param {{ dir: string }} options.paths engine paths
 * @param {{ prompt: string, count: number, autoVerify: boolean, autoAdopt: boolean, criteria: string | null, timeoutMs: number }} options.params
 * @param {object} options.ports host capabilities (children, llm, publish, adopt)
 * @param {() => number} [options.now]
 * @returns {Promise<object>} the final run state
 */
export async function executeRun({ session, engine, backend, paths, params, ports, now = () => Date.now() }) {
  const runId = params.runId ?? `run-${randomUUID().slice(0, 8)}`
  const master = new AbortController()
  ports.registerCancel?.(() => master.abort())
  const children = []
  const dirs = []
  let baseNodeId = null

  const run = initialState({
    runId,
    sessionId: session.id,
    prompt: params.prompt,
    count: params.count,
    autoVerify: params.autoVerify,
    criteria: params.criteria,
    baseNodeId: null,
    startedAt: now(),
  })
  const publish = () => ports.publish({ ...run, trials: run.trials.map(trial => ({ ...trial })) })
  publish()

  try {
    // 1. The base node. The tree must already exist: this feature is a derived
    //    view over checkpoints and must never initialize one implicitly.
    if (await engine.document() === null) {
      const error = new Error('Checkpoint tree is not initialized for this session')
      error.code = 'CR_NOT_INITIALIZED'
      throw error
    }
    const dirty = await engine.dirty(session)
    if (dirty.isDirty === true) {
      const saved = await engine.save(session, { trigger: 'pre_parallel', label: 'pre-parallel baseline', force: true })
      if (saved.created === true) ports.publishNote?.(`记录并行前基线 ${saved.node.node_id}`)
    }

    const tree = await engine.document()
    const head = tree?.head ?? null
    if (head === null) throw new Error('cr-tree: no HEAD to branch trials from')
    baseNodeId = permanentAncestorId(tree, head) ?? head
    const baseNode = getNode(tree, baseNodeId)
    if (baseNode === undefined) throw new Error(`cr-tree: base node ${baseNodeId} is missing`)
    run.baseNodeId = baseNodeId
    run.status = 'running'
    publish()

    // 2. Isolated working directories, all materialized from the base tree.
    await sweepTrials(paths)
    if (Array.isArray(ports.excludes)) await backend.writeExcludes(ports.excludes)
    for (let index = 0; index < params.count; index += 1) {
      const dir = trialDir(paths, runId, index)
      dirs.push(dir)
      await materializeTrial({ backend, treeSha: baseNode.tree_hash, dir, signal: master.signal })
      run.trials.push({ index, status: 'preparing', startedAt: now() })
    }
    publish()

    // 3. Children, in parallel. One failure never affects the others.
    const outcomes = await Promise.all(run.trials.map(trial => runTrial({ trial, ...{ run, runId, params, ports, backend, baseNode, dirs, master, children, now, publish } })))
    publish()

    // 4. Verification (optional, never destructive).
    if (params.autoVerify === true) {
      const usable = outcomes.filter(outcome => outcome.status === 'succeeded' && outcome.snapshot !== null)
      if (usable.length > 0) {
        run.status = 'verifying'
        publish()
        const verdict = await ports.verify({
          prompt: params.prompt,
          criteria: params.criteria,
          trials: await Promise.all(usable.map(outcome => ({
            index: outcome.index,
            reply: outcome.assistantSummary,
            stat: outcome.stat,
            diff: outcome.diff,
          }))),
          signal: master.signal,
        })
        await applyVerdicts(run, outcomes, verdict, ports)
        publish()
      } else {
        run.verdictNote = '没有成功的试错分支，已跳过验收'
      }
    }

    // 5. Optional auto-adopt of the winner.
    if (params.autoAdopt === true && run.winnerNodeId !== undefined && run.winnerNodeId !== null) {
      try {
        await ports.adopt(run.winnerNodeId)
        run.adoptedNodeId = run.winnerNodeId
      } catch (error) {
        run.error = `自动采纳失败：${error instanceof Error ? error.message : String(error)}`
      }
    }

    // A run whose every branch failed is a failure, not a completion: the panel
    // and the stored snapshot both have to say so.
    const succeeded = outcomes.filter(outcome => outcome.status === 'succeeded').length
    if (master.signal.aborted === true) {
      run.status = 'cancelled'
    } else if (succeeded === 0) {
      run.status = 'failed'
      const failed = outcomes.find(outcome => typeof outcome.error === 'string' && outcome.error.length > 0)
      run.error = failed === undefined
        ? '所有试错分支均失败（无错误详情）'
        : `#${failed.index + 1}: ${failed.error}`
    } else {
      run.status = 'completed'
    }
    return finish()
  } catch (error) {
    run.status = master.signal.aborted ? 'cancelled' : 'failed'
    run.error = error instanceof Error ? error.message : String(error)
    return finish()
  } finally {
    for (const handle of children) {
      // runTrial releases its own handle first; this is only the safety net for
      // one spawned immediately before a crash.
      if (handle.__crDisposed === true) continue
      try {
        await handle.dispose()
      } catch {
        // a child that already died needs no disposal
      }
    }
    for (const dir of dirs) await cleanupTrial(dir)
    master.abort()
    ports.registerCancel?.(null)
  }

  function finish() {
    run.finishedAt = now()
    rejectPending(run)
    publish()
    return run
  }
}

/** Mark every trial that never settled as cancelled. */
function rejectPending(run) {
  for (const trial of run.trials) {
    if (trial.status === 'preparing' || trial.status === 'running') {
      trial.status = 'cancelled'
      trial.finishedAt = run.finishedAt
    }
  }
}

/**
 * Drive one child, capture its directory, and record its node.
 * Never throws: failures land in the trial record.
 */
async function runTrial({ trial, run, runId, params, ports, backend, baseNode, dirs, master, children, now, publish }) {
  const index = trial.index
  const controller = new AbortController()
  const onMasterAbort = () => controller.abort()
  master.signal.addEventListener('abort', onMasterAbort, { once: true })
  const startedAt = now()
  trial.startedAt = startedAt
  trial.status = 'running'
  publish()

  let handle = null
  try {
    handle = await ports.spawnTrial({ runId, index, cwd: dirs[index], signal: controller.signal })
    children.push(handle)
    ports.followup(handle.agent, params.prompt, runId, index)
    await withTimeout(ports.whenIdle(handle.agent), params.timeoutMs, controller)

    const snapshot = await captureTrial({ backend, dir: dirs[index], signal: undefined })
    const changes = await trialChanges({ backend, baseTree: baseNode.tree_hash, treeSha: snapshot.treeSha })
    const stat = await trialStat({ backend, baseTree: baseNode.tree_hash, treeSha: snapshot.treeSha })
    // Every changed file is diffed, not just the first: a multi-file trial whose
    // second file broke something must still be reviewable.
    const changedPaths = changes.map(change => change.path)
    const diff = typeof ports.diffFiles === 'function'
      ? await ports.diffFiles(baseNode.tree_hash, snapshot.treeSha, changedPaths)
      : (await ports.diffText?.(baseNode.tree_hash, snapshot.treeSha, changedPaths[0] ?? null)) ?? ''
    const reply = ports.readReply(handle.agent) ?? ''
    // A child that ran with no tools, or whose writes were refused, must not look
    // like a silent success: surface the refused calls in the host log.
    ports.auditTools?.(handle.agent)

    // A trial with no change and no reply is still recorded: it is evidence that
    // this path produced nothing, and it keeps the fan-out shape honest.
    const node = await ports.recordTrialNode({
      baseNodeId: baseNode.node_id,
      capture: snapshot,
      index,
      total: params.count,
      prompt: params.prompt,
      status: 'succeeded',
      durationMs: now() - startedAt,
      assistantSummary: reply,
      changedFiles: changes.map(change => change.path),
      trialBase: { runId },
    })

    trial.status = 'succeeded'
    trial.nodeId = node.node_id
    trial.changedFilesCount = changes.length
    trial.changedFiles = changes.map(change => change.path)
    // The full reply, not a摘要: the audit panel and the adopt notice both read it.
    trial.assistantSummary = reply.slice(0, 16_000)
    trial.assistantPreview = reply.slice(0, 200)
    trial.finishedAt = now()
    publish()
    return { index, status: 'succeeded', snapshot, assistantSummary: reply, stat, diff, nodeId: node.node_id }
  } catch (error) {
    const cancelled = master.signal.aborted && controller.signal.aborted
    trial.status = cancelled ? 'cancelled' : 'failed'
    trial.error = error instanceof Error ? error.message : String(error)
    trial.finishedAt = now()
    ports.logError?.({
      index,
      message: trial.error,
      stack: error instanceof Error ? error.stack : undefined,
    })
    publish()
    return { index, status: trial.status, snapshot: null, error: trial.error }
  } finally {
    master.signal.removeEventListener('abort', onMasterAbort)
    if (handle !== null) {
      try {
        await handle.dispose()
      } catch {
        // ignored: the finally in executeRun disposes the rest
      }
      handle.__crDisposed = true
    }
  }
}

/**
 * Attach verdicts to trial records and to the recorded nodes.
 * A degraded verification still records every node, marked as unverified.
 */
async function applyVerdicts(run, outcomes, verdict, ports) {
  const byIndex = new Map(verdict.verdicts.map(entry => [entry.index, entry]))
  for (const outcome of outcomes) {
    if (outcome.status !== 'succeeded') continue
    const entry = byIndex.get(outcome.index)
    const trial = run.trials.find(item => item.index === outcome.index)
    if (trial === undefined) continue
    const judged = {
      passed: entry?.passed ?? false,
      score: entry?.score ?? 0,
      reason: entry?.reason ?? (verdict.error ?? '未验收'),
      winner: verdict.degraded !== true && verdict.winnerIndex === outcome.index,
      ...(run.criteria === null ? {} : { criteria: run.criteria }),
      ...(verdict.degraded === true ? { degraded: true } : {}),
    }
    trial.verdict = judged
    if (judged.winner === true) run.winnerNodeId = outcome.nodeId
    // Await the durable write: `autoAdopt` runs right after this function and
    // must never observe a node without its verdict.
    await ports.updateNodeVerdict?.(outcome.nodeId, judged)
  }
  if (verdict.degraded === true) {
    run.verdictNote = verdict.error ?? '验收降级：试错分支已保留，未产生胜出者'
  } else if (verdict.summary.length > 0) {
    run.verdictSummary = verdict.summary
  }
}
