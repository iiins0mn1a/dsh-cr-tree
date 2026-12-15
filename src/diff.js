/**
 * Diff plumbing for the inspector.
 *
 * Pure parsing and truncation only; the git calls live in `snapshot.js`. The
 * status letters are git's own: `A` added, `M` modified, `D` deleted.
 */

/** Lines a single-file preview may contain. */
export const DIFF_MAX_LINES = 200
/** Bytes a single-file preview may contain. */
export const DIFF_MAX_BYTES = 16 * 1024

/**
 * Parse `git diff --name-status -z --no-renames` output.
 *
 * The `-z` form is `status\0path\0` pairs, which survives spaces and newlines in
 * file names — unlike the line-oriented form.
 *
 * @param {string} output
 * @returns {Array<{ status: 'A'|'M'|'D'|string, path: string }>}
 */
export function parseNameStatus(output) {
  if (typeof output !== 'string' || output.length === 0) return []
  const parts = output.split('\0')
  const changes = []
  for (let index = 0; index + 1 < parts.length; index += 2) {
    const status = parts[index].trim()
    const path = parts[index + 1]
    if (status.length === 0 || path === undefined || path.length === 0) continue
    // A rename (`R100`) cannot appear with --no-renames, but never drop a line
    // if one ever does: report it as a modification of the new path.
    changes.push({ status: status.slice(0, 1), path })
  }
  changes.sort((left, right) => left.path.localeCompare(right.path))
  return changes
}

/**
 * @param {Array<{ status: string }>} changes
 * @returns {{ A: number, M: number, D: number, total: number }}
 */
export function countChanges(changes) {
  const counts = { A: 0, M: 0, D: 0, total: 0 }
  for (const change of changes) {
    if (change.status === 'A') counts.A += 1
    else if (change.status === 'D') counts.D += 1
    else counts.M += 1
    counts.total += 1
  }
  return counts
}

/**
 * Clamp a unified diff so a huge file cannot stall the panel.
 * @param {string} text
 * @param {{ maxLines?: number, maxBytes?: number }} [options]
 * @returns {{ text: string, truncated: boolean, lines: number }}
 */
export function truncateDiff(text, options = {}) {
  const maxLines = options.maxLines ?? DIFF_MAX_LINES
  const maxBytes = options.maxBytes ?? DIFF_MAX_BYTES
  const full = typeof text === 'string' ? text : ''
  if (full.length === 0) return { text: '', truncated: false, lines: 0 }

  let clipped = full
  let truncated = false

  if (Buffer.byteLength(clipped, 'utf8') > maxBytes) {
    // Slice bytes, then trim a partially cut code point.
    clipped = Buffer.from(clipped, 'utf8').subarray(0, maxBytes).toString('utf8')
    clipped = clipped.replace(/\uFFFD+$/u, '')
    truncated = true
  }

  const lines = clipped.split(/\r?\n/u)
  if (lines.length > maxLines) {
    clipped = lines.slice(0, maxLines).join('\n')
    truncated = true
  }

  const count = clipped.length === 0 ? 0 : clipped.split(/\r?\n/u).length
  return { text: clipped, truncated, lines: count }
}

/**
 * Split a unified diff into renderable rows.
 * @param {string} text
 * @returns {Array<{ kind: 'add'|'del'|'meta'|'hunk'|'context', text: string }>}
 */
export function diffRows(text) {
  if (typeof text !== 'string' || text.length === 0) return []
  return text.split(/\r?\n/u).map(line => {
    if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff ') || line.startsWith('index ')) {
      return { kind: 'meta', text: line }
    }
    if (line.startsWith('@@')) return { kind: 'hunk', text: line }
    if (line.startsWith('+')) return { kind: 'add', text: line }
    if (line.startsWith('-')) return { kind: 'del', text: line }
    return { kind: 'context', text: line }
  })
}

/**
 * Join per-file unified diffs under one character budget.
 *
 * A trial can change many files; the verifier must see all of them. Each file
 * gets a visible header, and anything the budget cannot cover is named in a
 * trailing note instead of disappearing silently.
 *
 * @param {{ path: string, text: string }[]} files in display order
 * @param {{ budget?: number }} [options]
 * @returns {string}
 */
export function composeDiffBundle(files, { budget = 6000 } = {}) {
  const entries = []
  for (const file of files ?? []) {
    const text = typeof file?.text === 'string' ? file.text.trim() : ''
    if (text.length === 0) continue
    entries.push({ path: file.path, text })
  }
  const parts = []
  let used = 0
  let omitted = 0
  for (let index = 0; index < entries.length; index += 1) {
    const file = entries[index]
    const text = file.text
    const header = `--- ${file.path} ---\n`
    const room = budget - used - header.length
    if (room <= 0) {
      omitted = entries.length - index
      break
    }
    if (text.length > room) {
      parts.push(`${header}${text.slice(0, room)}\n…（本文件 diff 已截断）`)
      used = budget
      omitted = entries.length - index - 1
      break
    }
    parts.push(`${header}${text}`)
    used += header.length + text.length
  }
  if (omitted > 0) parts.push(`… 另有 ${omitted} 个文件的 diff 未展示（超出 ${budget} 字符预算）`)
  return parts.join('\n')
}
