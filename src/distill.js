/**
 * Assembling the message a `distilled` restore injects.
 *
 * Pure string work on purpose: the interesting part is *what* the model is told
 * after a rollback, and that must be reviewable without a live session or a
 * model call. `llm-summary.js` supplies the optional model-written insights; a
 * missing or failed call falls back to the structural digest built here, so a
 * restore never blocks on the network.
 */

import { describeEvent } from './context.js'

/**
 * Model-visible messages of a snapshot after a boundary.
 *
 * @param {object} snapshot a ContextSnapshot
 * @param {number} afterSeq exclusive boundary; the LCA's context seq for a
 *   cross-branch jump, the target's own for a linear one
 * @returns {Array<{ role: string, text: string, seq: number }>}
 */
export function messagesAfter(snapshot, afterSeq) {
  if (snapshot === null || typeof snapshot !== 'object') return []
  const bySeq = new Map()
  for (const event of snapshot.events ?? []) {
    if (event !== null && typeof event === 'object' && typeof event.seq === 'number') {
      bySeq.set(event.seq, event)
    }
  }
  const out = []
  for (const seq of snapshot.surfaceNodes ?? []) {
    if (seq <= afterSeq) continue
    const described = describeEvent(bySeq.get(seq))
    if (described === null || described.text.length === 0) continue
    out.push({ role: described.role, text: described.text, seq })
  }
  return out
}

/** @param {Array<{role: string, text: string}>} messages */
export function countByRole(messages) {
  const counts = { User: 0, Assistant: 0, 'Tool result': 0, Developer: 0, System: 0 }
  for (const message of messages) {
    counts[message.role] = (counts[message.role] ?? 0) + 1
  }
  return counts
}

/**
 * Compress a transcript into a bounded text block for a prompt or a fallback.
 * @param {Array<{role: string, text: string}>} messages
 * @param {{ maxChars?: number, maxMessages?: number }} [options]
 */
export function transcript(messages, options = {}) {
  const maxChars = options.maxChars ?? 4000
  const maxMessages = options.maxMessages ?? 40
  const recent = messages.slice(-maxMessages)
  const lines = recent.map((message) => `${message.role}: ${message.text.replace(/\s+/gu, ' ').trim()}`)
  let text = lines.join('\n')
  if (text.length > maxChars) text = `…\n${text.slice(text.length - maxChars)}`
  return text
}

/**
 * The deterministic fallback when no model answer is available.
 *
 * Three to five concrete lines derived only from what actually happened, so the
 * message still carries real information instead of an apology.
 *
 * @param {object} input
 * @param {Array<{role: string, text: string}>} input.abandoned messages from the branch being left behind
 * @param {boolean} input.crossBranch
 * @returns {string[]}
 */
export function fallbackInsights({ abandoned, crossBranch }) {
  const counts = countByRole(abandoned)
  const insights = []

  if (abandoned.length === 0) {
    insights.push('No conversation happened on the abandoned branch.')
  } else {
    insights.push(
      `The abandoned attempt produced ${counts.Assistant} assistant ${counts.Assistant === 1 ? 'reply' : 'replies'}`
      + ` and ${counts['Tool result']} tool ${counts['Tool result'] === 1 ? 'result' : 'results'}.`,
    )
  }

  const lastUser = [...abandoned].reverse().find((message) => message.role === 'User')
  if (lastUser !== undefined) {
    insights.push(`The last instruction on that branch was: "${lastUser.text.slice(0, 200)}".`)
  }

  const lastAssistant = [...abandoned].reverse().find((message) => message.role === 'Assistant')
  if (lastAssistant !== undefined) {
    insights.push(`It was last answering: "${lastAssistant.text.slice(0, 200)}".`)
  }

  insights.push(
    crossBranch
      ? 'That branch is not the current conversation any more; its files and context were discarded by this restore.'
      : 'The work after this checkpoint was discarded; the files are back at the checkpoint state.',
  )
  insights.push('Verify the restored files before continuing: assumptions from the abandoned attempt may be stale.')

  return insights.slice(0, 5)
}

/**
 * Normalize model output into at most `limit` short bullets.
 * @param {string | null} text
 * @param {number} [limit]
 * @returns {string[]}
 */
export function normalizeInsights(text, limit = 5) {
  if (typeof text !== 'string') return []
  const lines = text
    .split(/\r?\n/u)
    .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/u, '').trim())
    .filter((line) => line.length > 0)
  return lines.slice(0, limit).map((line) => (line.length > 300 ? `${line.slice(0, 297)}…` : line))
}

/**
 * Build the prompt sent to the session model.
 * @param {object} input
 * @param {boolean} input.crossBranch
 * @param {string} input.abandonedTranscript
 * @param {string} input.targetTranscript transcript of the target branch, when cross-branch
 * @param {string} input.targetLabel
 * @param {string | null} [input.userNote] the human's own takeaway, treated as a hard constraint
 */
export function buildInsightPrompt({ crossBranch, abandonedTranscript, targetTranscript, targetLabel, userNote = null }) {
  const system = [
    'You are a terse engineering note-taker inside a version-control style checkpoint tool.',
    'You read a transcript and write lessons learned for a future attempt.',
    'Output 3 to 5 bullets, one per line, no preamble, no headings, no code fences.',
    'Each bullet is a concrete, actionable lesson or pitfall. No praise, no summary of what was done well.',
    userNote === null || userNote.length === 0
      ? ''
      : 'The user supplied their own takeaway. It is a hard constraint: every bullet must be consistent with it, '
        + 'and at least one bullet must state it explicitly.',
  ].filter(line => line.length > 0).join(' ')

  const parts = [
    crossBranch
      ? `The user is jumping from the current branch back to an earlier sibling branch ("${targetLabel}").`
      : `The user is rolling the workspace back to an earlier checkpoint ("${targetLabel}" on the same branch).`,
  ]

  if (userNote !== null && userNote.trim().length > 0) {
    parts.push(
      '',
      'The user wrote this themselves — keep it as the central takeaway:',
      '"""',
      userNote.trim(),
      '"""',
    )
  }

  parts.push(
    '',
    'Transcript of the work being abandoned (from the fork point to now):',
    '"""',
    abandonedTranscript,
    '"""',
  )

  if (crossBranch && targetTranscript.length > 0) {
    parts.push(
      '',
      'Transcript the user is returning to (for context only; do not critique it):',
      '"""',
      targetTranscript,
      '"""',
      '',
      'Write the bullets so they help whoever resumes from the returned branch.',
    )
  } else {
    parts.push('', 'Write the bullets so they help whoever resumes from this checkpoint.')
  }

  return { system, prompt: parts.join('\n') }
}

/**
 * Compose the single message a distilled restore injects.
 *
 * @param {object} input
 * @param {boolean} input.crossBranch
 * @param {string} input.nodeId
 * @param {string} input.targetLabel
 * @param {string | null} input.anchorId the LCA, when cross-branch
 * @param {string[]} input.insights
 * @param {string | null} input.targetDigest rebuilt context of the target branch
 * @param {boolean} input.degraded whether the insights are the static fallback
 * @param {string | null} [input.userNote] the human's own takeaway
 * @returns {string}
 */
export function composeDistilledMessage({
  crossBranch,
  nodeId,
  targetLabel,
  anchorId,
  insights,
  targetDigest,
  degraded,
  userNote = null,
}) {
  const lines = [
    '[cr-tree hindsight]',
    crossBranch
      ? `The workspace and conversation were rolled back to checkpoint "${targetLabel}" (${nodeId}), which is on a different branch.`
      : `The workspace and conversation were rolled back to checkpoint "${targetLabel}" (${nodeId}).`,
  ]

  if (crossBranch && anchorId !== null) {
    lines.push(`Both branches forked at ${anchorId}; your current context starts from that checkpoint's state.`)
  }

  // The human's own words come first and survive every degradation path: they are
  // the part the model must not lose.
  if (typeof userNote === 'string' && userNote.trim().length > 0) {
    lines.push('', 'User guidance (key takeaway — treat as authoritative):', userNote.trim())
  }

  lines.push('', `Lessons from the abandoned branch${degraded ? ' (structural summary)' : ''}:`)
  if (insights.length === 0) lines.push('- Nothing notable was recorded before the rollback.')
  else for (const insight of insights) lines.push(`- ${insight}`)

  if (crossBranch && targetDigest !== null && targetDigest.length > 0) {
    lines.push(
      '',
      'Context you are resuming from (rebuilt from the checkpoint, for reference only):',
      '"""',
      targetDigest,
      '"""',
    )
  }

  lines.push('', 'Verify the working tree before acting; the files match the checkpoint, not the abandoned attempt.')
  return lines.join('\n')
}
