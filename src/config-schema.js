/**
 * The loader-facing Config schema.
 *
 * Schemastery is resolved defensively: a bundle installed as a directory link
 * lives outside the profile's `node_modules`, so a bare import of a DSH-shipped
 * package can fail even though the Host process already has it loaded. The
 * profile's own copy is therefore used as a fallback, and a total failure leaves
 * `Config` undefined — the loader then skips validation instead of refusing to
 * activate the plugin.
 *
 * Kept apart from `config.js` so the pure engine (and its tests) never needs the
 * package at all.
 */

import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

/** @returns {Promise<any | null>} the Schemastery default export, or null */
async function loadSchemaFactory() {
  try {
    const loaded = await import('@deepseek-ai/schemastery')
    return loaded.default ?? loaded
  } catch {
    // fall through to the profile copy
  }
  const profileDir = process.env.DSH_PROFILE_DIR
  if (typeof profileDir !== 'string' || profileDir.length === 0) return null
  try {
    const requireFromProfile = createRequire(join(profileDir, 'package.json'))
    const resolved = requireFromProfile.resolve('@deepseek-ai/schemastery')
    const loaded = await import(pathToFileURL(resolved).href)
    return loaded.default ?? loaded
  } catch {
    return null
  }
}

/** @param {any} Schema */
function buildSchema(Schema) {
  return Schema.object({
    dataDir: Schema.string()
      .description('Absolute data root. Empty means <DSH_HOME>/cr-tree.'),
    gitBinary: Schema.string()
      .description('Path of a git executable (git or git.exe). Empty probes PATH and the standard install locations.'),
    autoSave: Schema.object({
      enabled: Schema.boolean().default(true).description('Checkpoint on a fixed interval timer.'),
      intervalMinutes: Schema.natural().default(30).description('Minutes between timer checkpoints.'),
    }),
    preTurn: Schema.object({
      enabled: Schema.boolean().default(true).description('Snapshot before each new turn.'),
      keepTemps: Schema.natural().default(5).description('How many unpinned pre-turn snapshots to keep.'),
      maxMs: Schema.natural().default(8000).description('Time budget for the pre-turn snapshot.'),
    }),
    restore: Schema.object({
      autoBackup: Schema.boolean().default(true)
        .description('Save unsaved work as an auto_backup node before any restore.'),
    }),
    parallel: Schema.object({
      autoApprove: Schema.boolean().default(false)
        .description('Explicit opt-in: answer parallel-trial approval requests using a heuristic text check for paths outside the trial directory. When off, every request goes to the Host policy.'),
    }),
    extraExcludes: Schema.array(Schema.string())
      .description('Untracked paths that must survive every rollback, written into the shadow repository info/exclude (for example dist/, build/results/, artifacts/). Paths already recorded in an older snapshot are still restored from that snapshot.'),
    protect: Schema.object({
      submodules: Schema.boolean().default(true)
        .description('Detect nested git roots, report them on each node, and keep them out of clean -fd.'),
    }),
  })
}

const Schema = await loadSchemaFactory()

export const Config = Schema === null ? undefined : buildSchema(Schema)
