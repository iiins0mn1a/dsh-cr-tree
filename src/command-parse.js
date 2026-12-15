/**
 * `/cr` subcommand grammar.
 *
 * Separate from the plugin entry so it can be tested without loading the
 * Schemastery schema the loader needs.
 */

export const USAGE = [
  'Usage: /cr <subcommand>',
  '  init                         create this session\'s tree (workspace + context root)',
  '  adopt <id>                   adopt one parallel-trial node (restore files + move HEAD)',
  '  open                         open the sidebar panel on this session',
  '  save [label]                 checkpoint the current workspace and context',
  '  status                       show initialization, HEAD and the sync baseline',
  '  log [n]                      list checkpoints (default 20)',
  '  pin <node> [label]           promote a pre-turn snapshot to a checkpoint',
  '  rename <node> <label>        rename a checkpoint',
  '  delete <node>                delete a checkpoint (children are re-attached)',
  '  restore <node> <mode>        mode: hard | fs_only | distilled [note]',
  '  star <node>                  toggle the milestone star on a checkpoint',
  '  redo [steering]              re-run the last turn, optionally with an added constraint',
  '  purge current|<id>|others    delete this, one named, or every other session tree',
].join('\n')

/**
 * Parse `/cr` input. `rawInput` arrives unsplit from the command registry, so
 * the subcommand grammar lives here.
 *
 * @param {string} rawInput
 * @returns {Record<string, unknown>}
 */
export function parseCrInput(rawInput) {
  const text = rawInput.trim()
  if (text.length === 0) return { verb: 'help' }
  const match = /^(?<word>[A-Za-z][A-Za-z0-9_-]*)(?:\s+(?<rest>[\s\S]*))?$/u.exec(text)
  if (match === null) return { verb: 'invalid', reason: 'subcommand must start with a letter' }
  // Only the subcommand word is case-insensitive; labels keep their own casing.
  const word = match.groups.word.toLowerCase()
  const rest = (match.groups.rest ?? '').trim()

  switch (word) {
    case 'adopt': {
      const [nodeId, ...extra] = rest.split(/\s+/u).filter(part => part.length > 0)
      if (nodeId === undefined || extra.length > 0) {
        return { verb: 'invalid', reason: 'adopt takes one node id' }
      }
      return { verb: 'adopt', nodeId }
    }
    case 'init':
      return rest.length === 0 ? { verb: 'init' } : { verb: 'invalid', reason: 'init takes no arguments' }
    case 'open':
      return rest.length === 0 ? { verb: 'open' } : { verb: 'invalid', reason: 'open takes no arguments' }
    case 'save':
      return { verb: 'save', label: rest.length === 0 ? null : rest }
    case 'status':
      return { verb: 'status' }
    case 'log': {
      if (rest.length === 0) return { verb: 'log', count: 20 }
      const count = Number(rest)
      return Number.isSafeInteger(count) && count > 0 && count <= 200
        ? { verb: 'log', count }
        : { verb: 'invalid', reason: 'log takes a count between 1 and 200' }
    }
    case 'pin': {
      const [nodeId, ...label] = rest.split(/\s+/u).filter(part => part.length > 0)
      if (nodeId === undefined) return { verb: 'invalid', reason: 'pin takes <node> [label]' }
      return { verb: 'pin', nodeId, label: label.length === 0 ? null : label.join(' ') }
    }
    case 'rename': {
      const [nodeId, ...label] = rest.split(/\s+/u).filter(part => part.length > 0)
      if (nodeId === undefined || label.length === 0) {
        return { verb: 'invalid', reason: 'rename takes <node> <label>' }
      }
      return { verb: 'rename', nodeId, label: label.join(' ') }
    }
    case 'restore': {
      const [node, mode, ...noteParts] = rest.split(/\s+/u).filter(part => part.length > 0)
      if (node === undefined || mode === undefined) {
        return { verb: 'invalid', reason: 'restore takes <node> <mode>; mode is one of hard, fs_only, distilled' }
      }
      if (!['hard', 'fs_only', 'distilled'].includes(mode)) {
        return { verb: 'invalid', reason: `unknown restore mode "${mode}"` }
      }
      if (noteParts.length > 0 && mode !== 'distilled') {
        return { verb: 'invalid', reason: 'only distilled accepts a note: /cr restore <node> distilled <note>' }
      }
      return {
        verb: 'restore',
        nodeId: node,
        mode,
        ...(noteParts.length === 0 ? {} : { note: noteParts.join(' ') }),
      }
    }
    case 'star': {
      const [nodeId, ...extra] = rest.split(/\s+/u).filter(part => part.length > 0)
      if (nodeId === undefined || extra.length > 0) return { verb: 'invalid', reason: 'star takes <node>' }
      return { verb: 'star', nodeId }
    }
    case 'delete': {
      const [nodeId, ...extra] = rest.split(/\s+/u).filter(part => part.length > 0)
      if (nodeId === undefined || extra.length > 0) return { verb: 'invalid', reason: 'delete takes <node>' }
      return { verb: 'delete', nodeId }
    }
    case 'purge': {
      const parts = rest.split(/\s+/u).filter(part => part.length > 0)
      if (parts.length !== 1) {
        return { verb: 'invalid', reason: 'purge takes exactly one of: current | others | <session_id>' }
      }
      return { verb: 'purge', target: parts[0] }
    }
    case 'redo':
      return { verb: 'redo', steering: rest.length === 0 ? null : rest }
    default:
      return { verb: 'unknown', word }
  }
}
