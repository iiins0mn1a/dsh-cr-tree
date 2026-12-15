# dsh-cr-tree

**English | [简体中文](README.zh-CN.md)**

A branching **checkpoint tree** for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)
sessions. Each checkpoint pairs a **workspace file snapshot** with a **conversation
context snapshot**, letting you roll back files, context, or both in one step.

- **Version:** `1.7.0`
- **Host:** DSH Web and Desktop
- **UI:** Right-sidebar tree panel, session-header button, Redo under the newest assistant message, and composer controls for parallel trials
- **Dependency:** System `git` (snapshots live in a private shadow repo — **your project's `.git` is never touched**)

---

## Why

Working with a coding agent is rarely linear. Halfway through a refactor, an agent
takes a wrong turn: five turns and a dozen edited files later, you want to back up
and try another angle.

Plain Git only solves half of that problem:

- `git checkout` reverts your files, but the model's context is still full of the
  dead-end attempt and keeps pulling it back toward the same bad assumptions.
- Rewinding chat or starting a new session leaves your working tree out of sync,
  while committing throwaway checkpoints pollutes your real `.git` history.
- Often a failed branch isn't a total waste — you uncovered a real constraint (an
  incompatible API, a failing dependency), and a blind reset makes the model hit
  the exact same wall again.

`dsh-cr-tree` tracks **workspace files and conversation context together** as a
branching tree, backed by a private shadow Git repository that never touches your
project's `.git`:

- **Roll back in sync** — restore files, context, or both in one action, even
  across conversation compactions via lossless session forking.
- **Keep the lesson, drop the noise** — `distilled` restore rewinds the dead-end
  branch while carrying forward a concise hindsight note so the next attempt starts
  smarter.
- **Branch and compare in parallel** — run 2–4 isolated trials from the same
  checkpoint, let an independent model review the diffs, and adopt the winner
  cleanly.

---

## Install

```bash
# Web (and CLI-backed profiles) — from a packed release
npm pack            # produces dsh-cr-tree-<version>.tgz
dsh plugin --profile web add ./dsh-cr-tree-1.7.0.tgz

# or link directly from this directory (for development)
dsh plugin --profile web add .

# Desktop: install via the Plugins page (Add plugin) or the Desktop-bundled CLI.
# The standalone npm CLI rejects `--profile desktop` (reserved for Desktop).
```

Restart DSH after installing. The bundle registers the `/cr` command, a
right-sidebar tab type, and the client slots below.

### Client slots

| Slot | Purpose |
| --- | --- |
| `sidebar.right.pane.tab` | Checkpoint tree panel |
| `sidebar.right.pane.tab.title` | Live-localized tab title |
| `conversation.session.header.actions` | Header button (also listens for `open` events) |
| `conversation.chat.assistant-actions` | Redo action under the newest assistant message |
| `conversation.input.left` | Parallel-trial toggle |
| `conversation.input.right` | Send the current draft as N parallel trials |
| `conversation.input.dock` | Live trial progress, comparison view, and adopt |

---

## Quick start

```
/cr init                          # initialize the tree for this session (opt-in)
/cr save [label]                  # take a checkpoint now
/cr status                        # show HEAD, baseline, node counts, and git binary
/cr log 10                        # list recent checkpoints
/cr restore n_… hard              # restore files + conversation context
/cr restore n_… fs_only           # restore files only (keep current conversation)
/cr restore n_… distilled [note]  # restore files + rewind context with hindsight
/cr redo [steering]               # re-run the last turn with an optional constraint
```

Run `/cr` with no arguments to print the full command list.

---

## Features

### Explicit checkpoints & shadow Git isolation

Nothing is recorded until you run `/cr init`. After initialization, checkpoints
come from three sources: manual `/cr save`, a configurable 30-minute interval
timer, and automatic pre-turn snapshots taken before each new turn. Pre-turn
snapshots are temporary and pruned automatically; use `pin` to promote one into a
permanent checkpoint.

All file snapshots are stored in a **private repository** inside the plugin's data
directory (`git --git-dir=<data>/sessions/<session>/shadow.git --work-tree=…`).
Your project's `.git`, index, and refs are never read or modified. Each snapshot
stores a tree hash with pinned commit objects; normal captures run under a
per-session lock (clearing stale `index.lock` files first), while parallel trials
each use a dedicated `GIT_INDEX_FILE` so they never contend with normal captures.

### Three restore modes

| Mode | Workspace files | Conversation context |
| --- | --- | --- |
| `hard` | Restored | Rolled back to the checkpoint so the model sees the earlier state |
| `fs_only` | Restored | Kept as-is; an inbox note points the model to an exported Markdown copy of the checkpoint's conversation |
| `distilled` | Restored | Rolled back to the checkpoint (or fork point) and replaced with a concise hindsight note summarizing lessons from the abandoned attempt |

`hard`, `distilled`, and `redo` write **v4-legal** `user/message` events with a
`surfaceOp` (see [DSH v4 log compliance](#dsh-v4-log-compliance)). `/cr save` only
writes checkpoint metadata, and `fs_only` leaves the session log untouched.

### Lossless restore across compaction

When DSH compacts a long conversation, it replaces an older surface span with a
single summary message (`compaction/start` → `compaction/summary` → replacement →
`compaction/end`). Although the underlying log remains append-only, any checkpoint
whose `context_seq` fell inside the compacted span is no longer on the live
surface, so an in-place `surfaceOp: replace` cannot target it.

On **DSH 0.3.0+** (when `uiWorkspace.forkSession` and `openSession` are available),
those checkpoints still restore **losslessly**. The Hard restore card stays enabled
with the hint *"Restored from before a compaction — opens a new branch."* Clicking
it:

1. Forks the session at the checkpoint's `boundary_seq` (the latest `turn/end`, or
   `context_seq` as fallback), producing a clean log where the compaction never
   happened.
2. Clones the checkpoint tree (`tree.json`, `contexts/`, and an independent
   `shadow.git`) into the child session, restores the workspace, and pins the
   child's sync baseline.
3. Opens the new forked session.

On older hosts the Hard card stays disabled for pre-compaction nodes, while
`fs_only` remains available. After every successful `compaction/end`, the plugin
re-aligns any stale baseline and broadcasts a `change` event so the sidebar
updates immediately.

### Steered Redo

The newest assistant message includes a **Redo** action (also available via
`/cr redo [constraint]`). It restores files to the pre-turn snapshot, removes the
failed attempt from the model-visible surface, and re-submits your original prompt
— optionally with an added steering constraint (for example,
`/cr redo use the streaming API`).

### Parallel trials & LLM-as-Verifier

From the composer, you can run your current draft **2–4 times in parallel**, each
in its own isolated trial worktree producing its own checkpoint node:

- Trial controls stay hidden until `/cr init` has been run — parallel trials build
  on an existing tree and never initialize a session behind your back.
- An independent verifier model reviews every branch's reply and diffs, returning
  per-branch verdicts, a score, and a recommended winner. If verification degrades,
  branches are labelled **not verified** — never *failed*.
- Adopt any branch via `✓ Adopt` in the panel or `/cr adopt <node>`: files are
  restored, `HEAD` moves to that node, a context notice is written, and the sync
  baseline is pinned *after* the notice so the session does not immediately appear
  dirty.

### Settings panel

The toolbar's **Config** button opens three tabs:

1. **Language** — `Follow host (Auto)`, `English`, or `简体中文`. Manual choices
   persist in `localStorage` (`dsh-cr-tree:lang`); `Auto` tracks the DSH host
   locale and live locale switches.
2. **Dependencies** — displays the active `git` binary and version, and lets you
   set an override. Any candidate path is verified via `git --version` before
   saving, so a typo cannot break snapshots; `Restore default` clears the override.
3. **Storage** — per-session disk usage, purging other sessions, or deleting the
   current session's tree (with confirmation). Your workspace and chat log are
   never touched.

---

## Configuration

Plugin configuration (in your DSH profile):

```jsonc
{
  "dataDir": null,           // default: <DSH_HOME>/cr-tree
  "gitBinary": null,         // null probes PATH and standard install dirs
  "autoSave": { "enabled": true, "intervalMinutes": 30 },
  "preTurn": { "enabled": true, "keepTemps": 5, "maxMs": 8000 },
  "restore": { "autoBackup": true },
  "parallel": { "autoApprove": false },  // opt-in heuristic approval for trials
  "extraExcludes": [],       // untracked paths preserved across rollback; paths already recorded in old snapshots still restore
  "protect": { "submodules": true }
}
```

Overrides saved from the Config panel are written to
`<data root>/user-config.json` (`{ "gitBinary": string | null }`) and take
precedence over the profile config. Changes apply **without restarting DSH** — the
runtime invalidates cached engines when the override updates.

### Data layout

```
<data root>/
  user-config.json
  sessions/<session-id>/
    tree.json               checkpoint DAG document
    contexts/<ref>.json     serialized context snapshots
    exports/<node>.md       read-only exports for fs_only
    shadow.git/             private snapshot repository
    trials/<runId>/t<N>/    isolated trial worktrees
```

---

## Security & HTTP API

### Security model

- General mutations go through the `/cr` command; the HTTP layer exposes only the
  explicit routes below.
- Session IDs are validated before any filesystem path is constructed.
- During parallel trials, child-agent approval requests defer to the Host policy by
  default (`parallel.autoApprove: false`). Opting into `parallel.autoApprove: true`
  enables a **heuristic text check** that rejects traversal (`..`), home/env
  references, bare roots, UNC paths, and absolute paths outside the trial
  directory. This is not a sandbox; the Host's `sandboxPolicy` remains the real
  enforcement boundary.

### Routes

All routes are served under `/cr-tree` on the Host's own origin.

#### Read-only

| Route | Returns |
| --- | --- |
| `GET`/`HEAD /cr-tree/state?session=<id>` | Tree, nodes, `HEAD`, dirty state, restore availability, active parallel run |
| `GET`/`HEAD /cr-tree/storage?session=<id>` | Per-session storage listing (`session` optional) |
| `GET`/`HEAD /cr-tree/diff?session=<id>&node=<id>&mode=…` | Unified diff (`vs_workspace` or `vs_parent`) |
| `GET`/`HEAD /cr-tree/config` | `{ gitBinary, resolvedGit, gitVersion, gitError }` |
| `GET /cr-tree/events?session=<id>` | Server-Sent Events: `ready`, `change`, `open`, `ping` |

`HEAD` returns identical headers to `GET` with an empty body.

#### Write / execute

| Route | Body | Effect |
| --- | --- | --- |
| `POST /cr-tree/parallel` | `{ sessionId, prompt, count, autoVerify, criteria?, autoAdopt }` | Launch N parallel trials (`202`) |
| `POST /cr-tree/parallel/cancel` | `{ sessionId }` | Cancel the active trial run |
| `POST /cr-tree/parallel/adopt` | `{ sessionId, nodeId }` | Adopt a trial branch |
| `POST /cr-tree/config` | `{ gitBinary: string \| null }` | Validate, persist, and hot-switch the `git` override |
| `POST /cr-tree/branch-restore` | `{ sourceSessionId, targetSessionId, nodeId }` | Clone a checkpoint tree into a forked session and restore the workspace |

Every `POST` route enforces:

1. `Content-Type: application/json` (optional charset parameter) — otherwise `415`;
2. `X-CR-Tree-Client: 1` header — otherwise `403`;
3. Same-origin `Origin` matching `Host` whenever `Origin` is present — otherwise `403`.

No `Access-Control-Allow-*` headers are ever emitted.

On **DSH 0.3.0+**, every host route also requires an authenticated session Cookie
(issued by the launch token and sent automatically on same-origin page requests).
Unauthenticated requests receive `401` before the checks above run. All routes in
this plugin explicitly declare `auth: 'required'`.

Status codes: `400` invalid JSON / session ID / git binary, `404` unknown node,
`405` method not allowed (`Allow` header set), `409` parallel run already active or
target session already initialized, `415` / `403` as above.

---

## DSH v4 log compliance

At idle, DSH v4 session logs only accept `user/message` events with a `surfaceOp`;
writing a `developer/message` outside an open turn/step fails the v4 relationship
validator. Accordingly, `dsh-cr-tree`:

- writes restore and redo replacements as `user/message` with
  `surfaceOp: { op: 'replace', startSeq, endSeq }` and `sourceEventSeqs`;
- writes trial adoption notices as `user/message` with `surfaceOp: 'append'`;
- never synthesizes an `assistant/message`.

When `DSH_INSTALL_DIR` points to a DSH installation, the test suite loads the
host's real surface fold and v4 relationship validator (`test/session-format-v4.test.js`
and `test/distilled-e2e.test.js`). Without it, those 10 host-dependent tests are
skipped automatically.

---

## Development

```bash
node --test                                # full test suite
node tools/check-css.mjs index.client.js   # CSS tokens, classes, duplicate selectors
node tools/check-integrity.mjs .           # encoding damage (U+FFFD) & host invariants
```

Requirements: Node 20+ and a working `git` executable on `PATH` (or configured).

---

## License

[MIT](LICENSE) © 2026 dsh-cr-tree contributors
