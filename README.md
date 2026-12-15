# dsh-cr-tree

**English | [简体中文](README.zh-CN.md)**

A **checkpoint tree** for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)
sessions: every checkpoint pairs a **workspace file snapshot** with a **conversation
context snapshot**, and you can return to either half — or both — at any time.

- Version: `1.7.0`
- Host: DSH Web and Desktop
- UI: right-sidebar panel, a session-header entry, and a Redo action under the
  newest assistant message
- Dependency: a system `git` executable (snapshots use a private shadow
  repository; **your project's `.git` is never touched**)

---

## Why

A chat transcript tells you what was said, not what the files looked like. A file
snapshot tells you what was on disk, not which conversation produced it. `cr-tree`
records both in the same node, so a restore is one action instead of two guesses.

---

## Install

```bash
# Web (and CLI-backed profiles) — from a packed release
npm pack            # produces dsh-cr-tree-<version>.tgz
dsh plugin --profile web add ./dsh-cr-tree-1.7.0.tgz

# or from this directory (development link)
dsh plugin --profile web add .

# Desktop: install through the Plugins page (Add plugin) or the Desktop-bundled
# CLI. The standalone npm CLI rejects `--profile desktop` (reserved for Desktop).
```

Restart DSH after installing. The plugin is a bundle: it registers a
`/cr` command, a right-sidebar tab type, and the client slots listed below.

### Slots used

| Slot | Purpose |
| --- | --- |
| `sidebar.right.pane.tab` | the checkpoint panel |
| `sidebar.right.pane.tab.title` | live-localized tab title |
| `conversation.session.header.actions` | header button (also listens for "open") |
| `conversation.chat.assistant-actions` | Redo entry under the newest answer |
| `conversation.input.left` | parallel-trial master switch |
| `conversation.input.right` | send the draft as N parallel trials |
| `conversation.input.dock` | run progress, comparison panel, adopt |

---

## Getting started

```
/cr init          # create the tree for this session (explicit, nothing recorded before this)
/cr save          # checkpoint now
/cr status        # HEAD, baseline, node counts, git binary
/cr log 10        # newest checkpoints
/cr restore n_… hard      # files + context
/cr restore n_… fs_only   # files only
/cr restore n_… distilled <note>   # files + a distilled hindsight note
/cr redo [steering]        # re-run the last turn with an optional new constraint
```

Full command list: `/cr` with no arguments prints the built-in usage.

---

## Features

### Explicit checkpoints

Nothing is recorded until you run `/cr init`. After that, checkpoints come from
three places: manual `save`, a fixed 30-minute interval timer (configurable), and a
pre-turn snapshot taken when a new turn starts. Pre-turn snapshots are temporary
and pruned; `pin` promotes one into a real checkpoint.

### Shadow Git isolation

Snapshots are taken with a **private repository** under the plugin's data
directory (`git --git-dir=<data>/sessions/<session>/shadow.git --work-tree=…`).
Your project's `.git`, its index, and its refs are never read for the snapshot
and never written. A snapshot is a tree hash plus pinned commit objects. Normal
captures use the shadow repository's index under the per-session lock (stale
locks are cleared first); parallel trials use a private `GIT_INDEX_FILE` per
trial so they never fight a capture.

### Three restore modes

| Mode | Files | Conversation |
| --- | --- | --- |
| `hard` | restored | earlier context is replaced, so the model sees the old state again |
| `fs_only` | restored | kept; a note points the model at an exported context file |
| `distilled` | restored | kept, plus a short hindsight note injected into the next step |

`hard`, `distilled`, and redo write a **v4-legal** `user/message` with a
`surfaceOp` (see [DSH v4 log compliance](#dsh-v4-log-compliance)); `/cr save`
only writes checkpoint data, and `fs_only` leaves the session log untouched (it
exports the context to a file and queues an inbox note).

### Restoring across a compaction

DSH compacts long conversations by replacing a surface range with one summary
`user/message` (`compaction/start` → `compaction/summary` → replacement →
`compaction/end`). The log stays append-only, but a checkpoint whose
`context_seq` fell inside that range is no longer on the live surface — an
in-place `surfaceOp: replace` can no longer name it.

Such a checkpoint still restores **losslessly**. When the host exposes
`uiWorkspace.forkSession` / `openSession` (DSH 0.3.0+), the Hard card is enabled
with the hint “Restored from before a compaction — opens a new branch.” Clicking
it forks the session at the checkpoint's `boundary_seq` (the latest `turn/end`,
else `context_seq`), the Host clones the checkpoint tree (`tree.json`,
`contexts/`, an independent `shadow.git`) into the child session, restores the
workspace from the node, pins the child's baseline, and opens the new session.
The fork's log ends at the checkpoint, so the original multi-turn structure is
intact and the compaction never happened there. On older hosts the card stays
disabled and Files only remains available. After a successful `compaction/end`
the plugin re-aligns a stale baseline and broadcasts one `change` event, so the
panel's availability is fresh as soon as the compaction finishes.

### Redo with steering

The newest assistant message carries a Redo action. It restores the files to the
pre-turn snapshot, removes the failed attempt from the model-visible surface, and
re-submits the original instruction — optionally with an added constraint
(`/cr redo use the streaming API`).

### Parallel trials + LLM-as-Verifier

From the composer you can run the current draft **N times in parallel** (2–4).
Each branch runs in its own isolated trial directory and produces its own node.

- The trial entry points are hidden until the session's tree is initialized —
  parallel trials are a derived feature, and this plugin never initializes a
  session behind your back.
- A separate model reads every branch's reply and diff and returns per-branch
  verdicts, a score, and a recommended winner. The comparison panel shows all
  branches; a degraded verification is labelled **not verified**, never *failed*.
- Adopt a branch with `✓ Adopt` in the panel or `/cr adopt <node>`: its files are
  restored, HEAD moves to that node, a context notice is written, and the sync
  baseline is pinned *after* the notice so the session does not immediately look
  dirty.

### Config settings centre

The toolbar's **Config** button opens three tabs:

1. **Language** — `Follow host (Auto)`, `English`, `简体中文`. The manual choice is
   stored in `localStorage` under `dsh-cr-tree:lang`; `Auto` follows the DSH host
   locale (and later host changes).
2. **Dependencies** — shows the **effective** git path and version, and lets you
   enter another executable. The path is executed once (`git --version`) before it
   is stored, so a typo cannot break later snapshots; a rejected path never
   overwrites a working one. `Restore default` clears the override.
3. **Storage** — per-session disk usage, purge other sessions, or delete this
   session's tree (with confirmation). The workspace and chat log are untouched.

### Safe by construction

- Writes go through `/cr`; the HTTP layer exposes only the routes listed below.
- Every write route enforces `Content-Type: application/json`, an
  `X-CR-Tree-Client: 1` header, and a same-origin `Origin`.
- Session ids are validated before a path is built.
- During a trial the child agent's approval requests go to the Host policy by
  default. Setting `parallel.autoApprove: true` opts into a **heuristic text
  check**: requests naming traversal, home/environment references, bare roots or
  UNC paths, or absolute paths outside the trial directory are refused. This is
  not a sandbox; the underlying `sandboxPolicy` still bounds what the Host lets
  the child do.

---

## Configuration

Plugin config (DSH profile row):

```jsonc
{
  "dataDir": null,           // default: <DSH_HOME>/cr-tree
  "gitBinary": null,         // null probes PATH and standard install dirs
  "autoSave": { "enabled": true, "intervalMinutes": 30 },
  "preTurn": { "enabled": true, "keepTemps": 5, "maxMs": 8000 },
  "restore": { "autoBackup": true },
  "parallel": { "autoApprove": false },  // opt-in heuristic approval for trials
  "extraExcludes": [],       // untracked paths that survive rollback; old snapshots still restore recorded paths
  "protect": { "submodules": true }
}
```

User-level overrides written by the Config panel live in
`<data root>/user-config.json` (`{ "gitBinary": string | null }`) and take
precedence over the plugin config. They apply **without a restart**: the runtime
drops its cached engines when the override changes.

Data layout:

```
<data root>/
  user-config.json
  sessions/<session-id>/
    tree.json               the DAG document
    contexts/<ref>.json     serialized context snapshots
    exports/<node>.md       read-only exports for fs_only
    shadow.git/             the private snapshot repository
    trials/<runId>/t<N>/    trial worktrees
```

---

## HTTP API

All routes live under `/cr-tree` on the Host's own origin.

### Read-only

| Route | Returns |
| --- | --- |
| `GET`/`HEAD /cr-tree/state?session=<id>` | tree, nodes, head, dirty state, availability, current parallel run |
| `GET`/`HEAD /cr-tree/storage?session=<id>` | per-session storage listing (session optional) |
| `GET`/`HEAD /cr-tree/diff?session=<id>&node=<id>&mode=…` | unified diff (workspace or parent) |
| `GET`/`HEAD /cr-tree/config` | `{ gitBinary, resolvedGit, gitVersion, gitError }` |
| `GET /cr-tree/events?session=<id>` | server-sent events: `ready`, `change`, `open`, `ping` |

`HEAD` returns exactly the GET headers with no body.

### Write / execute

| Route | Body | Effect |
| --- | --- | --- |
| `POST /cr-tree/parallel` | `{ sessionId, prompt, count, autoVerify, criteria?, autoAdopt }` | start N trials (202) |
| `POST /cr-tree/parallel/cancel` | `{ sessionId }` | cancel the running trials |
| `POST /cr-tree/parallel/adopt` | `{ sessionId, nodeId }` | adopt one branch |
| `POST /cr-tree/config` | `{ gitBinary: string \| null }` | validate, store and apply a git override |
| `POST /cr-tree/branch-restore` | `{ sourceSessionId, targetSessionId, nodeId }` | clone a checkpoint tree into a forked session and restore the workspace (backing the cross-compaction Hard restore) |

Every `POST` requires:

1. `Content-Type: application/json` (a charset parameter is allowed) — otherwise `415`;
2. `X-CR-Tree-Client: 1` — otherwise `403`;
3. when `Origin` is present, its host must equal the `Host` header — otherwise `403`.

A cross-site page cannot send the custom header, and a same-origin request from
the DSH page always can. No `Access-Control-Allow-*` header is ever set.

**DSH 0.3.0 and later** also require an authenticated session on every host
route: the browser holds a signed Cookie issued by the launch token, and
same-origin calls from the DSH page carry it automatically. A script that calls
`/cr-tree/*` without that Cookie receives `401` before any of the checks above
run. The plugin declares `auth: 'required'` explicitly on every route instead of
relying on the host default.

Error codes: `400` invalid JSON / invalid session id / invalid git binary,
`404` unknown node, `405` wrong method (`Allow` is set), `409` a run is already
in progress, `415` / `403` as above.

---

## DSH v4 log compliance

At idle the session log only accepts `user/message` with a `surfaceOp`; a
`developer/message` outside an open turn and step is rejected by the v4
relationship validator. `cr-tree` therefore:

- writes every restore/redo replacement as `user/message` with
  `surfaceOp: { op: 'replace', startSeq, endSeq }` and `sourceEventSeqs`;
- writes adoption notices as `user/message` with `surfaceOp: 'append'`;
- never synthesizes an `assistant/message`.

When `DSH_INSTALL_DIR` points at a DSH installation, the test suite loads the
host's real surface fold and v4 relationship validator to check generated logs
(`test/session-format-v4.test.js` and `test/distilled-e2e.test.js`); without that
variable those 10 host-dependent tests are skipped.

---

## Development

```bash
node --test                       # full suite
node tools/check-css.mjs index.client.js   # CSS tokens / classes / duplicate selectors
node tools/check-integrity.mjs .   # U+FFFD encoding damage + Host structure markers
```

Requirements: Node 20+, a working `git` on `PATH` (or configured).

---

## License

[MIT](LICENSE) © 2026 dsh-cr-tree contributors
