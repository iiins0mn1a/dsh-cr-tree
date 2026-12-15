/**
 * The one-shot model call behind `distilled`.
 *
 * The options and chunk shapes match the current DSH `@deepseek-ai/dsh-llm`
 * service contract:
 *   - `ctx.llm.stream(options)` accepts a complete `GenerateOptions` and
 *     dispatches it; it does not require `prepareCall()`.
 *   - `GenerateOptions` needs `provider` + `model` + `messages`, with optional
 *     `system`, `maxTokens`, `signal`, `sessionId`, `purpose`.
 *   - chunks are `text-delta { text }` and a terminal `finish { reason }`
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
  let timer
  let timedOut = false
  // Keep the timer ref'd: while a provider stalls, this deadline is the only
  // pending handle that can wake the event loop. An unref'd deadline lets the
  // process (and `node:test`) drain before the timeout can fire, reporting the
  // call as cancelled instead of degraded. It is cleared as soon as the stream
  // settles, so a successful call never holds the process open.
  const deadline = new Promise(resolve => {
    timer = setTimeout(() => {
      timedOut = true
      controller.abort()
      resolve()
    }, timeoutMs)
  })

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
    const consume = (async () => {
      for await (const chunk of llm.stream(options)) {
        if (timedOut) break
        if (chunk === null || typeof chunk !== 'object') continue
        if (chunk.type === 'text-delta' && typeof chunk.text === 'string') {
          text += chunk.text
          if (text.length > 8000) break
        } else if (chunk.type === 'finish') {
          const kind = chunk.reason?.kind
          if (kind === 'error' || kind === 'aborted') failure = `model finished with ${kind}`
        }
      }
    })()
    // The deadline may win the race while an abort-triggered rejection is still
    // on its way; attach a handler so that late rejection is never unhandled.
    consume.catch(() => {})
    // Aborting is advisory for a provider. Racing the deadline guarantees that
    // a stalled implementation which ignores `signal` cannot block a restore.
    await Promise.race([consume, deadline])
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error)
  } finally {
    clearTimeout(timer)
  }

  if (timedOut) failure = `the model timed out after ${timeoutMs} ms`
  if (failure !== null && text.trim().length === 0) {
    return { text: null, degraded: true, reason: failure }
  }
  if (text.trim().length === 0) {
    return { text: null, degraded: true, reason: 'the model returned nothing' }
  }
  return { text: text.trim(), degraded: false }
}
