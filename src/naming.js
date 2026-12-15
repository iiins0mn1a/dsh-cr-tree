/**
 * Smart auto-naming.
 *
 * Deliberately LLM-free: a checkpoint label is produced at capture time, inside
 * the pre-turn budget and on every timer tick, so it has to be microseconds and
 * deterministic. The heuristic mixes what actually changed with what the user
 * last asked for.
 */

/** Keep labels on one readable line in a narrow capsule. */
export const LABEL_MAX = 46

/** Last path segment, tolerant of both separators. */
export function baseName(path) {
  const parts = String(path ?? '').split(/[\\/]/u).filter(part => part.length > 0)
  return parts.length === 0 ? String(path ?? '') : parts[parts.length - 1]
}

const VERB = { A: '新增', M: '修改', D: '删除', R: '重命名' }

function truncate(text, limit) {
  const value = String(text ?? '').trim()
  if (value.length <= limit) return value
  return `${value.slice(0, Math.max(0, limit - 1))}…`
}

/**
 * Describe a change set in a few words.
 *
 * @param {Array<{ status: string, path: string }>} changes
 * @returns {string | null}
 */
export function describeChanges(changes) {
  if (!Array.isArray(changes) || changes.length === 0) return null
  const first = changes[0]
  const verb = VERB[first.status] ?? '修改'
  const name = baseName(first.path)
  if (changes.length === 1) return `${verb} ${name}`
  return `${verb} ${name} 等 ${changes.length} 文件`
}

/**
 * Build the label for a checkpoint nobody named.
 *
 * @param {object} input
 * @param {'init'|'manual'|'timer'|'auto_backup'|'pre_turn_temp'} input.trigger
 * @param {Array<{ status: string, path: string }>} [input.changes] changes against the parent
 * @param {string | null} [input.lastUserText] the latest instruction, for context
 * @returns {string}
 */
export function autoLabel({ trigger, changes = [], lastUserText = null }) {
  const files = describeChanges(changes)
  const ask = typeof lastUserText === 'string' && lastUserText.trim().length > 0
    ? truncate(lastUserText.replace(/\s+/gu, ' '), 14)
    : null

  let body
  if (files !== null && ask !== null) body = `${files} · ${ask}`
  else if (files !== null) body = files
  else if (ask !== null) body = ask
  else body = 'checkpoint'

  if (trigger === 'auto_backup') return truncate(`保护: ${body}`, LABEL_MAX + 4)
  if (trigger === 'timer' && files === null) return truncate(`定时 · ${body}`, LABEL_MAX)
  if (trigger === 'init') return 'init'
  return truncate(body, LABEL_MAX)
}
