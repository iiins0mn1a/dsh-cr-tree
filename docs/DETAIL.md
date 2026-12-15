# Checkpoint tree — implementation detail

Version `1.7.0`. This document describes how `dsh-cr-tree` is built; the user-facing
guide is [README.md](../README.md).

## What it does

Snapshots a session's **workspace files** and its **conversation context** together,
one node per checkpoint, and restores either half — or both — from the right sidebar.

- **Explicit opt-in.** Nothing is recorded until `/cr init` runs in a session.
- **One node = files + context.** Each node stores a git tree hash of the workspace
  (in a private shadow repository, never the project's `.git`) and a serialized copy
  of the model-visible conversation at that moment.

## Data model

`tree.json` (one per session, under `<data root>/sessions/<id>/`):

```jsonc
{
  "version": 1,
  "session_id": "…",
  "workspace": "/abs/path",
  "head": "n_…",
  "nodes": {
    "n_…": {
      "node_id": "n_…",
      "parent_id": "n_… | null",
      "fs_ref": "refs/cr/<node>",        // pinned commit in the shadow repo
      "context_ref": "c_<sha256>",
      "timestamp": 1730000000000,
      "trigger": "init|manual|timer|auto_backup|pre_turn_temp|pre_parallel|parallel_trial",
      "label": "… | null",
      "summary": "… | null",
      "context_seq": 42,
      "tree_hash": "<git tree>",
      "starred": true,
      "pinned": true,
      "trial": { "runId", "index", "total", "prompt", "status", "durationMs",
                 "assistantSummary", "changedFiles", "nodeId" },
      "verdict": { "passed", "score", "reason", "winner", "degraded", "criteria" },
      "pending": [ /* the instruction a redo re-submits */ ]
    }
  },
  "temps": ["n_…"],
  "sync": { "tree_hash": "…", "context_seq": 42 }
}
```

`sync` is the pair the tree was last synchronized with — deliberately **not** HEAD's
recorded pair, because a restore moves the conversation log forward. The dirty
check compares a fresh capture (tree hash, context sequence) against `sync`.

Context snapshots live in `contexts/<ref>.json`. The ref is the SHA-256 of the
snapshot **content** with `takenAt` removed, so identical contexts dedupe.

## Engine

`src/engine.js` owns every mutation and serializes them per storage directory with
`withLock` from `src/dirs.js`. Operations: `initialize`, `save`, `planRestore`,
`restoreWorkspace`, `recordTrial`, `adoptNode`, `syncBaseline`, `deleteNode`,
`pinNode`, `renameNode`, `starNode`, `updateNode`, `pruneTemps`, `document`,
`status`, `dirty`, `collectGarbage`.

- `dirty()` caches its result for 1.5 s and coalesces concurrent readers; every tree
  write invalidates the cache (`writeTree` is the single hook).
- `adoptNode` moves HEAD and keeps `adopted` exclusive inside a run; the caller
  re-baselines.
- `syncBaseline` writes the given `(tree hash, context sequence)`; `adoptTrial` and
  the restore commands call it **after** writing the context notice.

## Snapshot layer

`src/snapshot.js` wraps git:

- `ensureRepository()` creates `<data>/sessions/<id>/shadow.git` with
  `core.bare=false`; the work tree is supplied per call through `GIT_WORK_TREE`.
- Normal captures use the shadow repository's index under the per-session lock,
  clearing a stale `index.lock` first; parallel trials use a private
  `GIT_INDEX_FILE` per trial so they never fight a capture.
- `info/exclude` is generated from `BUILTIN_EXCLUDES` + user `extraExcludes`; the
  generator re-normalizes every pattern and rejects `\r`, `\n` and `\0`.
  `extraExcludes` protects untracked paths from cleanup; a path already recorded
  in an older snapshot is still restored from that snapshot. When the data root
  lives inside the workspace, `selfPatterns()` also excludes the shadow
  repository, `tree.json`, and `contexts/`.
- `.gitmodules` paths are sanitized: absolute paths, `..` segments and anything that
  resolves outside the workspace are ignored, so a hostile submodule entry can never
  redirect a probe outside the tree.
- `capture()` returns `{ treeSha, files }`; `pin(treeSha, nodeId, message)` keeps the tree
  reachable; `diffTrees` / `diffFileText` produce the panel's diffs.

## Surface rollback (DSH v4)

At idle the log only accepts `user/message` with a `surfaceOp`. A restore or redo
therefore writes:

```js
session.append('user/message', { id, role: 'user', source: { kind: 'cr-tree-restore' },
  content: [{ type: 'text', text }] },
  { surfaceOp: { op: 'replace', startSeq, endSeq }, sourceEventSeqs })
```

`planLinearShadow` refuses a rollback unless the tail is one uninterrupted attempt;
`planDistilledShadow` keeps the tail and adds a hindsight note. `appendNotice` writes
adoption results as `user/message` with `surfaceOp: 'append'`. No `assistant/message`
is ever synthesized.

## Cross-compaction restore

`compaction-basic` replaces a surface span with one summary `user/message`; the
log stays append-only, but a checkpoint whose `context_seq` was in that span is
no longer on the surface, so `planLinearShadow` cannot name it (`not-on-surface`).
Nodes therefore record `boundary_seq` (the latest `turn/end`, else `context_seq`)
and `restoreAvailability(surfaceNodes, context_seq, boundary_seq)` returns
`hardViaFork: true` / `forkAtSeq` for such a node.

The Hard card then runs a fork-based restore: the client calls
`uiWorkspace.forkSession(current, undefined, { atSeq: forkAtSeq, allowMigration: false })`,
`POST /cr-tree/branch-restore` asks `src/branch-restore.js` to validate the source
tree and node, auto-backup a dirty source, copy `contexts/`, an independent
`shadow.git` and a rewritten `tree.json` (`head = node`, `forked_from`) into the
target session, restore the workspace from the node through the target engine,
sync the child baseline to the node's `tree_hash` and the child's latest surface
node, and finally the client calls `openSession(childId)`. The source session is
never changed except for the protective auto-backup. A fork failure cleans the
target directory and leaves the workspace untouched.

`src/compaction-sync.js` listens for `compaction/end`: it calls
`engine.realignContextBaseline(session)` (re-pins `sync.context_seq` only when
the new last surface node is a `compact-checkpoint` summary and the workspace
hash still matches the baseline), then — whenever the session has a tree —
invalidates the dirty cache and broadcasts one `change` event, because
`hardViaFork` is derived from the live surface and becomes stale even when
`tree.json` is not rewritten.

## Parallel trials

```
parallel-host.js      wiring: child Agent creation, preset mount, approvals, ports
parallel-orchestrator.js  the state machine: capture → spawn → collect → verify → adopt
parallel-workspace.js trial worktrees under <session>/trials/<runId>/t<N>/
parallel-verifier.js  builds the judging request, parses and normalizes verdicts
parallel-approval.js  answers child approval requests inside the trial directory
```

- The child agent is created with the parent's **agent preset mounted through
  `setup`** (`presets.mount(agentCtx, id)`); without that mount it would only see
  root-scoped tools.
- The trial directory is registered as an extra writable root on the child session.
- `parallel.autoApprove` defaults to `false`: every child approval request goes to
  the Host policy unless the operator explicitly opts in. With `true`, the gate is
  a heuristic text check (not a sandbox): traversal (`..`), home/env references,
  bare roots `/`, UNC paths, and absolute paths outside the trial directory are
  refused; the containment check resolves symlinks first.
- The verifier sees **every** changed file's diff, bundled under a character budget
  with per-file headers and an explicit "N files not shown" note. `winnerIndex: -1`
  is honoured: no winner is inferred from scores, so `autoAdopt` cannot adopt a
  failed branch.

## HTTP surface

`createHttpSurface({ server, readState, readStorage, readDiff, readConfig, writeConfig, branchRestore, parallel })`
registers exact routes under `/cr-tree`.

Read-only: `state`, `storage`, `diff`, `config`, `events` (SSE). Write:
`POST parallel`, `parallel/cancel`, `parallel/adopt`, `config`, `branch-restore`.

Every POST passes `postAllowed(req, res)`: JSON content type (else `415`), the
`X-CR-Tree-Client: 1` header (else `403`), and a same-origin `Origin` when one is
present (else `403`). `GET`/`HEAD` share one handler per path so `HEAD` returns the
GET headers with an empty body (`/events` accepts only `GET`/`HEAD`). Every `405`
response carries an `Allow` header. Session ids are validated with
`assertSessionId` before any path is built; an invalid one is a flat `400`, never
a `500`.

Each route is registered with an explicit `auth: 'required'`. DSH 0.3.0 turned
route admission into an authenticated check by default (a signed session Cookie),
so the declaration makes the requirement visible in this source; older hosts
ignore the unknown field. A request without that Cookie is answered `401` by the
host before the plugin's own checks run.

SSE frames are written through a helper that drops a subscriber whose socket throws.

## Client

`index.client.js` is one module with testable regions:

- `#region i18n` — the bilingual dictionary (`I18N`), `t(lang, key, vars)`, language
  normalization, the `L` handle, `installLocale(ctx)` and `usePluginLocale()`. A
  manual choice in `localStorage['dsh-cr-tree:lang']` wins over the host locale.
- `#region session-store` — one `EventSource` per session, coalesced
  `GET /cr-tree/state`, reference counting, and a broadcast to every mounted slot.
  There is deliberately no `error` listener: the browser reconnects, and a throttled
  sync runs on a native reopen.
- `#region parallel-store` — a projection over the shared store plus run snapshots,
  config, and dismissal state.
- `#region pure-predicates` — clamping/placement helpers extracted for tests.

The stylesheet is a single literal injected once into `document.head` by
`ensureStyles()` (id `dsh-cr-tree-styles`), using `color-mix(in srgb, currentColor X%, transparent)`
for derived colors and a bottom padding so the floating widget never covers the panel.

## Configuration and hot switching

Priority for the git executable: **user override** (`user-config.json`) →
`config.gitBinary` → platform candidates. `createRuntime().setGitOverride(value)`
clears the resolved-binary cache and drops every cached engine, so the change is
effective for the current session without a restart. `POST /cr-tree/config` validates
a candidate by executing it (`git --version`, 5 s timeout, `shell: false`) before
writing the file atomically, and resets the cached git probe; the candidate's
basename must be `git` or `git.exe` (case-insensitive), and a rejected value never
overwrites a working one.

## Testing map

| File | Covers |
| --- | --- |
| `tree`, `engine`, `snapshot`, `baseline`, `dirty` | the DAG, locking, captures |
| `surface-plan`, `distilled-e2e`, `session-format-v4` | rollback plans and real v4 validation |
| `http`, `parallel-integration` | routes, status codes, CSRF gate, SSE |
| `parallel`, `parallel-store`, `batch2`, `batch3` | trials, verifier, shared store, dirty cache |
| `security`, `config-api` | injection, traversal, approvals, user config |
| `i18n`, `style`, `chat-actions` | dictionary invariants, CSS audit, slot predicates |
| `compaction-branch` | cross-compaction availability, forked branch restore, `compaction/end` sync |
| `plugin-command` | the real `/cr` command handler (including `/cr log`) |

The host-dependent v4 tests load the real DSH surface fold and validator when
`DSH_INSTALL_DIR` is set; without it those 10 tests are skipped.
