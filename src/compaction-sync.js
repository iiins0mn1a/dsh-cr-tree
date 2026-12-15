/**
 * React to `compaction/end`: re-align a stale context baseline when the
 * compaction summary became the newest surface node, and always tell the panel
 * its derived availability may have changed.
 *
 * Availability (`hardViaFork`) is computed from the live surface, so a
 * compaction makes the panel's cached state stale even when `tree.json` itself
 * was not rewritten. Broadcasting `change` once per successful compaction keeps
 * the first click on an old checkpoint on the fork path.
 */

/**
 * @param {object} options
 * @param {(sessionId: string, workspace: string) => Promise<object>} options.engineFor
 * @param {(session: any) => string} options.workspaceFor
 * @param {(sessionId: string) => void} options.publish
 * @param {(message: string) => void} [options.log]
 * @param {(message: string) => void} [options.warn]
 */
export function createCompactionSync({ engineFor, workspaceFor, publish, log = () => {}, warn = log }) {
  /**
   * @param {any} session
   * @param {any} event
   */
  async function handle(session, event) {
    if (event?.type !== 'compaction/end' || event.data?.error !== undefined) return
    try {
      const workspace = workspaceFor(session)
      const engine = await engineFor(session.id, workspace)
      const synced = await engine.realignContextBaseline(session)
      if (synced !== null) log(`cr-tree: realigned baseline after compaction (seq ${synced.contextSeq})`)
      let tree = null
      try {
        tree = await engine.document()
      } catch {
        tree = null
      }
      if (tree === null || tree === undefined) return
      engine.invalidateDirty()
      // Push even when the tree was untouched: the live surface changed, so the
      // panel's cached `availability` is stale until it refreshes.
      publish(session.id)
    } catch (error) {
      warn(`cr-tree: compaction baseline realign failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return handle
}
