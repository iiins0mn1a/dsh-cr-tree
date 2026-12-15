/**
 * Session Context snapshots.
 *
 * A snapshot is the smallest thing that can reproduce what the model saw at a
 * point in time: the header, the inherited-event floor, the surface node order,
 * and the raw event log up to that moment. It is plain JSON so it can live next
 * to the shadow repository and be inspected by hand.
 */

import { createHash } from 'node:crypto'

/**
 * @typedef {object} ContextSnapshot
 * @property {number} takenAt
 * @property {number} contextSeq  last surface node included; the restore boundary
 * @property {number} throughSeq  last log event included (`session.seq - 1`)
 * @property {unknown} header
 * @property {number} inheritedEventCount
 * @property {number[]} surfaceNodes
 * @property {unknown[]} events
 */

/**
 * Minimal session surface, duck-typed so tests need no DSH process.
 * @typedef {object} SessionLike
 * @property {{ readonly nodes: readonly number[] }} surface
 * @property {number} seq
 * @property {unknown} header
 * @property {number} inheritedEventCount
 * @property {(from: number, to: number) => unknown[]} snapshotEvents
 */

/**
 * Current surface node seqs, in model order.
 * @param {SessionLike} session
 * @returns {number[]}
 */
export function surfaceNodesOf(session) {
  return [...session.surface.nodes]
}

/**
 * The restore boundary for a snapshot taken right now.
 * @param {SessionLike} session
 * @returns {number} last surface node seq, or -1 when the surface is empty
 */
export function contextSeqOf(session) {
  const nodes = session.surface.nodes
  return nodes.length === 0 ? -1 : nodes[nodes.length - 1]
}

/**
 * The preferred fork boundary for a snapshot taken right now.
 *
 * A fork at the last `turn/end` inherits a balanced prefix, so the Host adds no
 * synthetic closers (`openTurnClosers`) and the child surface ends exactly at
 * the checkpoint. Older sessions / stub sessions fall back to the context seq.
 * @param {SessionLike} session
 * @returns {number}
 */
export function boundarySeqOf(session) {
  if (typeof session.snapshotEvents === 'function' && typeof session.seq === 'number' && session.seq > 0) {
    const events = session.snapshotEvents(0, session.seq)
    for (let index = events.length - 1; index >= 0; index -= 1) {
      if (events[index]?.type === 'turn/end') return events[index].seq
    }
  }
  return contextSeqOf(session)
}

/**
 * Capture everything needed to reproduce the current model view.
 * @param {SessionLike} session
 * @param {number} [now]
 * @returns {ContextSnapshot}
 */
export function snapshotContext(session, now = Date.now()) {
  const throughSeq = session.seq - 1
  return {
    takenAt: now,
    contextSeq: contextSeqOf(session),
    boundarySeq: boundarySeqOf(session),
    throughSeq,
    header: session.header,
    inheritedEventCount: session.inheritedEventCount,
    surfaceNodes: surfaceNodesOf(session),
    events: throughSeq < 0 ? [] : session.snapshotEvents(0, session.seq),
  }
}

/**
 * Content-addressed ref for a snapshot.
 * @param {ContextSnapshot} snapshot
 * @returns {string}
 */
export function contextRefOf(snapshot) {
  // Hash the CONTENT only: `takenAt` changes on every capture, so including it
  // made two identical contexts produce different refs and defeated dedupe.
  const { takenAt: _takenAt, ...content } = snapshot ?? {}
  const hash = createHash('sha256').update(JSON.stringify(content)).digest('hex')
  return `c_${hash.slice(0, 16)}`
}

/**
 * Text of one content block, tolerating block types this build does not know.
 * @param {unknown} block
 * @returns {string}
 */
function blockText(block) {
  if (block === null || typeof block !== 'object') return ''
  const record = /** @type {Record<string, unknown>} */ (block)
  if (typeof record.text === 'string') return record.text
  const kind = typeof record.type === 'string' ? record.type : 'block'
  if (typeof record.name === 'string') return `[${kind}: ${record.name}]`
  return `[${kind}]`
}

/**
 * @param {unknown} message
 * @returns {string}
 */
function messageText(message) {
  if (message === null || typeof message !== 'object') return ''
  const content = /** @type {Record<string, unknown>} */ (message).content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map(blockText).filter(part => part.length > 0).join('\n')
}

/**
 * Role label and body for one surface event.
 *
 * Mirrors `deriveEventMessage` closely enough for a human-readable export:
 * empty system/developer nodes contribute nothing, log-only events contribute
 * nothing.
 *
 * @param {any} event
 * @returns {{ role: string, text: string } | null}
 */
export function describeEvent(event) {
  if (event === null || typeof event !== 'object') return null
  switch (event.type) {
    case 'user/message':
      return { role: 'User', text: messageText(event.data) }
    case 'assistant/message': {
      const text = messageText(event.data?.message)
      return text.length === 0 ? null : { role: 'Assistant', text }
    }
    case 'developer/message': {
      const text = messageText(event.data?.message)
      return text.length === 0 ? null : { role: 'Developer', text }
    }
    case 'system/message': {
      const text = messageText(event.data?.message)
      return text.length === 0 ? null : { role: 'System', text }
    }
    case 'tool/result':
      return { role: 'Tool result', text: messageText(event.data?.message) }
    default:
      return null
  }
}

/**
 * The most recent user instruction inside a snapshot.
 *
 * Used by auto-naming, so it reads only surface nodes and never re-derives the
 * whole conversation.
 *
 * @param {ContextSnapshot} snapshot
 * @returns {string | null}
 */
export function lastUserText(snapshot) {
  if (snapshot === null || typeof snapshot !== 'object') return null
  const bySeq = new Map()
  for (const event of snapshot.events ?? []) {
    if (event !== null && typeof event === 'object' && typeof event.seq === 'number') bySeq.set(event.seq, event)
  }
  const nodes = snapshot.surfaceNodes ?? []
  for (let index = nodes.length - 1; index >= 0; index -= 1) {
    const event = bySeq.get(nodes[index])
    if (event?.type !== 'user/message') continue
    const described = describeEvent(event)
    if (described !== null && described.text.length > 0) return described.text
  }
  return null
}

/**
 * Render a snapshot as the read-only Markdown a `fs_only` restore hands to the
 * session (and to the user).
 *
 * @param {ContextSnapshot} snapshot
 * @param {{ nodeId: string, label?: string | null, sessionId: string, workspace: string }} meta
 * @returns {string}
 */
export function renderMarkdown(snapshot, meta) {
  const bySeq = new Map()
  for (const event of snapshot.events) {
    if (event !== null && typeof event === 'object' && typeof event.seq === 'number') {
      bySeq.set(event.seq, event)
    }
  }

  const lines = [
    `# Checkpoint context — ${meta.label ?? meta.nodeId}`,
    '',
    `- Session: \`${meta.sessionId}\``,
    `- Workspace at capture: \`${meta.workspace}\``,
    `- Captured: ${new Date(snapshot.takenAt).toISOString()}`,
    `- Messages: ${snapshot.surfaceNodes.length}`,
    '',
    '> Read-only reference exported by dsh-cr-tree. This is the conversation as the',
    '> model saw it at this checkpoint; the live session continues from its own context.',
    '',
    '---',
    '',
  ]

  for (const seq of snapshot.surfaceNodes) {
    const described = describeEvent(bySeq.get(seq))
    if (described === null) continue
    lines.push(`## ${described.role}`, '')
    lines.push(described.text.length === 0 ? '_(empty)_' : described.text, '')
  }

  return lines.join('\n')
}
