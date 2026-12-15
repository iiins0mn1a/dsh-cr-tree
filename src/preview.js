/**
 * The one-line prompt preview shown in the Last Turn dock.
 *
 * Kept out of `index.js` so it can be unit-tested without the loader schema, and
 * kept pure so the same function serves any future caller.
 */

/**
 * First plain-text paragraph of a captured turn instruction.
 *
 * `pending` holds the inbox messages claimed at the pre-step of the turn, in
 * order; the last entry is the most recent instruction.
 *
 * @param {Array<{ content?: Array<{ type?: string, text?: string }> }> | null | undefined} pending
 * @param {number} [limit] maximum number of characters kept
 * @returns {string | null}
 */
export function promptPreviewOf(pending, limit = 140) {
  if (!Array.isArray(pending) || pending.length === 0) return null
  const last = pending[pending.length - 1]
  const blocks = Array.isArray(last?.content) ? last.content : []
  const text = blocks
    .filter(block => block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join(' ')
    .replace(/\s+/gu, ' ')
    .trim()
  if (text.length === 0) return null
  return text.length <= limit ? text : `${text.slice(0, limit - 1)}…`
}
