/**
 * The one-shot model call behind `distilled`.
 *
 * Verified against DSH the current DSH release `@deepseek-ai/dsh-llm`:
 *   - `ctx.llm.stream(options)` accepts a complete `GenerateOptions` and
 *     dispatches it; it does not require `prepareCall()` (`src/index.ts:1185`).
 *   - `GenerateOptions` needs `provider` + `model` + `messages`, with optional
 *     `system`, `maxTokens`, `signal`, `sessionId`, `purpose`
 *     (`src/types.ts:564-606`).
 *   - chunks are `text-delta { text }` and a terminal `finish { reason }`
 *     (`src/types.ts:496-508`).
 *   - the session model is `agent.model.current()`, a `ModelSelection`.
 *
 * The whole call is best-effort: any failure, timeout, missing selection, or
 * empty answer resolves to `{ text: null, degraded: true }` so the caller keeps
 * the deterministic fallback. A restore must never be blocked by a model.
 */

/**
 * @param {object} input
 * @param {any} input.llm the `llm` service
 * @param {{ provider: string, model: string, reasoningEffort?: string } | undefined} input.selection
 * @param {string} input.system
 * @param {string} input.prompt
 * @param {string} [input.sessionId]
 * @param {number} [input.timeoutMs]
 * @param {number} [input.maxTokens]
 * @param {string} [input.purpose]
 * @returns {Promise<{ text: string | null, degraded: boolean, reason?: string }>}
 */
export async function summarize({ llm, selection, system, prompt, sessionId, timeoutMs = 20_000, maxTokens = 400, purpose = 'cr-tree-distilled' }) {
  if (llm === undefined || llm === null || typeof llm.stream !== 'function') {
    return { text: null, degraded: true, reason: 'the llm service is unavailable' }
  }
  if (selection === undefined || selection === null || typeof selection.provider !== 'string' || typeof selection.model !== 'string') {
    return { text: null, degraded: true, reason: 'the session has no model selected' }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  timer.unref?.()

  let text = ''
  let failure = null
  try {
    const options = {
      provider: selection.provider,
      model: selection.model,
      ...(selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort }),
      messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
      system,
      maxTokens,
      purpose,
      signal: controller.signal,
      ...(sessionId === undefined ? {} : { sessionId }),
    }
    for await (const chunk of llm.stream(options)) {
      if (chunk === null || typeof chunk !== 'object') continue
      if (chunk.type === 'text-delta' && typeof chunk.text === 'string') {
        text += chunk.text
        if (text.length > 8000) break
      } else if (chunk.type === 'finish') {
        const kind = chunk.reason?.kind
        if (kind === 'error' || kind === 'aborted') failure = `model finished with ${kind}`
      }
    }
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error)
  } finally {
    clearTimeout(timer)
  }

  if (failure !== null && text.trim().length === 0) {
    return { text: null, degraded: true, reason: failure }
  }
  if (text.trim().length === 0) {
    return { text: null, degraded: true, reason: 'the model returned nothing' }
  }
  return { text: text.trim(), degraded: false }
}
