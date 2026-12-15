/**
 * LLM-as-verifier for parallel trials.
 *
 * Two rules shape this module:
 *   1. The prompt is bounded. Diffs are truncated per trial and the reply is
 *      truncated, so N trials cannot blow up the context window.
 *   2. A failed verification never destroys a trial. Every failure path returns
 *      `degraded: true` with the trials untouched, because the runs are the
 *      expensive artifact and the verdict is only advice.
 */

import { createHash } from 'node:crypto'

/** Fallback criteria when the caller supplies none. */
export const DEFAULT_CRITERIA = '1. 需求完成度：是否完整实现了用户的任务\n2. 代码正确性与副作用最小化：是否引入回归、无关改动或残留文件'

/** Independent reviewer persona. */
export const VERIFIER_SYSTEM = [
  'You are a strict code-review and task-acceptance expert.',
  'You compare candidate implementations produced in parallel for one task, then judge each one on its merits.',
  'Only the supplied task, acceptance criteria, replies and diffs are evidence. Ignore style preferences that the criteria do not mention.',
  'Score each candidate 0-100. A candidate that does not build, does not address the task, or leaves the workspace inconsistent must not pass.',
  'If candidates are equivalent, still choose exactly one winner by the smallest justified margin.',
  'Reply only by calling submit_verdict.',
].join(' ')

/** Tool schema used for structured output. */
export const VERDICT_TOOL = Object.freeze({
  name: 'submit_verdict',
  description: 'Submit the per-candidate verdicts and the single winning candidate index.',
  parameters: {
    type: 'object',
    additionalProperties: false,
    required: ['verdicts', 'winnerIndex', 'summary'],
    properties: {
      verdicts: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['index', 'passed', 'score', 'reason'],
          properties: {
            index: { type: 'number', description: 'Candidate index as shown in the prompt, starting at 1.' },
            passed: { type: 'boolean' },
            score: { type: 'number', description: '0-100.' },
            reason: { type: 'string' },
          },
        },
      },
      winnerIndex: { type: 'number', description: 'Index of the best candidate, or -1 when none is acceptable.' },
      summary: { type: 'string' },
    },
  },
})

const DIFF_LIMIT_DEFAULT = 6000
const REPLY_LIMIT_DEFAULT = 4000

/**
 * @param {string} text
 * @param {number} limit
 * @returns {string}
 */
function clip(text, limit) {
  const value = String(text ?? '')
  if (value.length <= limit) return value
  return `${value.slice(0, limit)}\n…（已截断，原文 ${value.length} 字符）`
}

/**
 * Build the verifier request.
 * @param {object} input
 * @param {string} input.prompt
 * @param {string | null} [input.criteria]
 * @param {{ index: number, reply: string, stat: string, diff: string }[]} input.trials
 * @param {number} [input.diffLimit]
 * @param {number} [input.replyLimit]
 * @returns {{ system: string, messages: object[], tools: object[] }}
 */
export function buildVerifierRequest({ prompt, criteria, trials, diffLimit = DIFF_LIMIT_DEFAULT, replyLimit = REPLY_LIMIT_DEFAULT }) {
  const blocks = trials.map(trial => [
    // The model is asked about 1-based candidates (`#1`, `#2`, …) to match the UI;
    // the reply is mapped back to the internal 0-based index on parse.
    `### 候选 #${trial.index + 1}`,
    `助手回复：\n${clip(trial.reply, replyLimit) || '（无回复）'}`,
    `变更统计：\n${trial.stat.trim() || '（无文件变更）'}`,
    `核心 diff：\n${trial.diff.trim() ? clip(trial.diff, diffLimit) : '（无 diff）'}`,
  ].join('\n\n'))

  const text = [
    '## 任务',
    prompt,
    '',
    '## 验收标准',
    criteria !== null && criteria !== undefined && String(criteria).trim().length > 0 ? String(criteria) : DEFAULT_CRITERIA,
    '',
    `## 候选实现（共 ${trials.length} 路，独立工作目录并行产出）`,
    blocks.join('\n\n'),
    '',
    '请对每个候选给出 passed / score / reason，并选出唯一 winnerIndex（若全部不可接受则 winnerIndex 为 -1）。',
    '候选编号与 winnerIndex 均从 1 开始（#1 表示第一个候选）。',
  ].join('\n')

  return {
    system: VERIFIER_SYSTEM,
    messages: [{ role: 'user', content: [{ type: 'text', text }] }],
    tools: [VERDICT_TOOL],
  }
}

/**
 * Coerce whatever the model reported into a number.
 * `"1"`, `"#1"`, ` 1 ` and `1.0` all mean candidate 1.
 * @param {unknown} value
 * @returns {number | null}
 */
export function candidateNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string') return null
  const cleaned = value.trim().replace(/^#/u, '').replace(/^候选\s*/u, '')
  if (cleaned.length === 0) return null
  const parsed = Number(cleaned)
  return Number.isFinite(parsed) ? parsed : null
}

/**
 * Normalize a parsed payload into the verdict shape the tree stores.
 *
 * Real models drift: they answer 0-based despite a 1-based prompt, write `"#2"`,
 * or forget `winnerIndex`. None of that may throw away a whole verification
 * round — only an entry that cannot be attributed at all is dropped.
 *
 * @param {unknown} payload
 * @param {number} expected number of candidates
 * @returns {{ verdicts: object[], winnerIndex: number | null, summary: string } | null}
 */
export function normalizeVerdicts(payload, expected) {
  if (payload === null || typeof payload !== 'object') return null
  const raw = Array.isArray(payload.verdicts) ? payload.verdicts : null
  if (raw === null) return null

  const entries = []
  for (const entry of raw) {
    if (entry === null || typeof entry !== 'object') continue
    const reported = candidateNumber(entry.index)
    if (reported === null) continue
    entries.push({ reported, entry })
  }
  if (entries.length === 0) return null

  // 1-based unless the reply is unmistakably 0-based: every index inside
  // 0..N-1, at least one zero, and none equal to N.
  const zeroBased = entries.every(item => Number.isInteger(item.reported) && item.reported >= 0 && item.reported < expected)
    && entries.some(item => item.reported === 0)
    && entries.every(item => item.reported !== expected)

  const seen = new Set()
  const verdicts = []
  for (const { reported, entry } of entries) {
    const index = zeroBased ? reported : reported - 1
    if (!Number.isInteger(index) || index < 0 || index >= expected || seen.has(index)) continue
    seen.add(index)
    const score = Number(entry.score)
    verdicts.push({
      index,
      passed: entry.passed === true,
      score: Number.isFinite(score) ? Math.max(0, Math.min(100, Math.round(score))) : 0,
      reason: typeof entry.reason === 'string' ? entry.reason : '',
    })
  }
  if (verdicts.length === 0) return null

  const winnerRaw = candidateNumber(payload.winnerIndex)
  // An explicit -1 means "none of these is acceptable". Honour it: never fall
  // back to a score-based winner, or `autoAdopt` would adopt a failed branch.
  if (winnerRaw === -1) {
    return {
      verdicts,
      winnerIndex: null,
      summary: typeof payload.summary === 'string' ? payload.summary : '',
      noneAcceptable: true,
    }
  }
  let winnerIndex = null
  if (winnerRaw !== null) {
    const mapped = zeroBased ? winnerRaw : winnerRaw - 1
    if (Number.isInteger(mapped) && seen.has(mapped)) winnerIndex = mapped
  }
  if (winnerIndex === null) {
    // Only a candidate the model marked `passed` may be inferred; an all-failed
    // batch stays winnerless instead of promoting the least-bad failure.
    const passed = verdicts.filter(entry => entry.passed === true)
    if (passed.length > 0) {
      passed.sort((left, right) => right.score - left.score)
      winnerIndex = passed[0].index
    }
  }
  return {
    verdicts,
    winnerIndex,
    summary: typeof payload.summary === 'string' ? payload.summary : '',
  }
}

/**
 * Pull the first JSON object out of a text reply.
 * @param {string} text
 * @returns {unknown | null}
 */
export function extractJson(text) {
  const value = String(text ?? '')
  const start = value.indexOf('{')
  const end = value.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    return JSON.parse(value.slice(start, end + 1))
  } catch {
    return null
  }
}

/**
 * Collect one stream into tool-call arguments and accumulated text.
 * @param {AsyncIterable<any>} stream
 * @returns {Promise<{ text: string, toolArguments: string | null }>}
 */
export async function collectStream(stream) {
  let text = ''
  let toolArguments = null
  const pending = new Map()
  for await (const chunk of stream) {
    if (chunk === null || typeof chunk !== 'object') continue
    // `reasoning-delta` is deliberately ignored: a thinking model emits it before
    // the answer, and mixing it into the text would poison the JSON extraction.
    if (chunk.type === 'text-delta') text += chunk.text ?? ''
    if (chunk.type === 'tool-call-delta' && chunk.name === VERDICT_TOOL.name) {
      pending.set(chunk.id, (pending.get(chunk.id) ?? '') + (chunk.argumentsDelta ?? ''))
    }
    if (chunk.type === 'block-end' && chunk.block?.type === 'tool-call' && chunk.block.name === VERDICT_TOOL.name) {
      toolArguments = chunk.block.arguments ?? ''
    }
  }
  // Some adapters send only deltas and never a block-end; keep the assembled form.
  if (toolArguments === null && pending.size > 0) {
    toolArguments = [...pending.values()].join('')
  }
  return { text, toolArguments }
}

/**
 * Run one verification.
 *
 * @param {object} options
 * @param {any} options.llm the `llm` service; `null` degrades immediately
 * @param {{ provider: string, model: string, reasoningEffort?: string } | null} options.selection
 * @param {string} options.prompt
 * @param {string | null} [options.criteria]
 * @param {{ index: number, reply: string, stat: string, diff: string }[]} options.trials
 * @param {AbortSignal} [options.signal]
 * @param {number} [options.timeoutMs]
 * @returns {Promise<{ verdicts: object[], winnerIndex: number | null, summary: string, degraded: boolean, error?: string }>}
 */
export async function verifyTrials({ llm, selection, prompt, criteria = null, trials, signal, timeoutMs = 45_000, warn = null }) {
  const note = message => {
    try {
      warn?.(message)
    } catch {
      // diagnostics only
    }
  }
  const degraded = (reason) => {
    note(`cr-tree: verifier degraded: ${reason}`)
    return {
      verdicts: trials.map(trial => ({
        index: trial.index,
        passed: false,
        score: 0,
        reason: reason,
      })),
      winnerIndex: null,
      summary: '',
      degraded: true,
      error: reason,
    }
  }

  if (llm === null || llm === undefined) return degraded('宿主未提供 llm 服务，已跳过验收')
  if (selection === null || selection === undefined) return degraded('无法确定父会话的模型，已跳过验收')
  if (trials.length === 0) return degraded('没有可验收的试错结果')

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const onAbort = () => controller.abort()
  signal?.addEventListener('abort', onAbort, { once: true })

  try {
    const request = buildVerifierRequest({ prompt, criteria, trials })
    const stream = llm.stream({
      provider: selection.provider,
      model: selection.model,
      ...(selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort }),
      system: request.system,
      messages: request.messages,
      tools: request.tools,
      purpose: 'cr-tree-verifier',
      signal: controller.signal,
    })

    const { text, toolArguments } = await collectStream(stream)
    const fromTool = toolArguments === null ? null : safeParse(toolArguments)
    const parsed = normalizeVerdicts(fromTool ?? extractJson(text), trials.length)
    if (parsed === null) {
      // The verifier answered in prose the parser could not trust. Keep the runs,
      // and leave enough evidence in the host log to diagnose the next round.
      const sample = (toolArguments ?? text ?? '').slice(0, 500)
      note(`cr-tree: verifier could not parse a verdict; sample=${JSON.stringify(sample)}`)
      return degraded('验收结果无法解析，已降级保留全部试错分支')
    }
    if (parsed.winnerIndex === null) note('cr-tree: verifier returned no usable winnerIndex; ranked by score')
    return { ...parsed, degraded: false }
  } catch (error) {
    return degraded(`验收失败：${error instanceof Error ? error.message : String(error)}`)
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

/** @param {string} text */
function safeParse(text) {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
