# Changelog

All notable changes to `dsh-cr-tree` are recorded here. The plugin ships as a
DSH bundle; versions follow SemVer.

## 1.7.0

### Added

- **Cross-compaction restore**: a checkpoint whose context boundary was folded
  away by `compaction/*` can be restored losslessly. The Hard card forks the
  session at the recorded `boundary_seq` (the latest `turn/end`, else
  `context_seq`), the Host clones the checkpoint tree (`tree.json`, `contexts/`,
  an independent `shadow.git`) into the child session, restores the workspace
  from the node, pins the child's baseline, and opens the new session.
- `POST /cr-tree/branch-restore` (`auth: 'required'` plus the same CSRF gate),
  `src/branch-restore.js`, and `src/compaction-sync.js` (re-aligns a stale
  baseline after `compaction/end` and broadcasts a `change` event).
- Nodes record `boundary_seq`; the state availability carries `hardViaFork` and
  `forkAtSeq` for the sidebar.

### Changed

- DSH 0.3.0-rc.2 compatibility: agent creation uses the public registry
  `ctx.agents.create(options)`; the private `agentLoop.createAgent` remains only
  as a pre-0.3 fallback.
- Every HTTP route declares `auth: 'required'` explicitly. The sidebar tab title
  is localized live through the `sidebar.right.pane.tab.title` slot.
- Tests load `foldSurface` from `@deepseek-ai/dsh-session-store` on a new host
  and from `@deepseek-ai/dsh-session` on an old one.

### Fixed

- The first Hard click after `/compact` could use a stale `hardViaFork: false`
  and fall through to `/cr restore … hard`; `compaction/end` now invalidates the
  dirty cache and always broadcasts `change` for a session that has a tree.

## 1.6.0

### Security

- CSRF gate on every write route: `Content-Type: application/json`,
  `X-CR-Tree-Client: 1`, and a same-origin `Origin`/`Host` comparison.
- `sessionId` validation at the path-building layer, refusing traversal
  (`..`, separators, control characters) with a flat `400`.
- `.gitmodules` entries and `info/exclude` patterns are sanitized; `.gitmodules`
  paths outside the workspace are never probed.
- Automatic trial approval can be disabled with `parallel.autoApprove: false`;
  home-directory and environment-variable references are rejected, and the
  trial-directory check resolves symlinks before comparing.
- SSE subscribers that fail to write are dropped instead of thrown.

### Added

- **Parallel trials**: run 2–4 sub-agents from one draft, each in its own
  isolated trial worktree, then compare them.
- **LLM-as-Verifier**: an independent model scores the branches and recommends a
  winner; a degraded verification is labelled `not verified`, never `failed`.
- `POST /cr-tree/parallel/adopt` and `/cr adopt <id>`: restore a trial's files
  and write a v4-legal context notice.
- **Config settings centre** with three tabs: language (Auto / English /
  简体中文), dependencies (git path validation and live switch), and storage.
- `GET`/`POST /cr-tree/config` for reading and updating the git override,
  persisted in `<data root>/user-config.json`.
- Bilingual UI (`en` / `zh`) with a manual override that survives host locale
  changes.
- `test/i18n.test.js`, `test/config-api.test.js`, and shared-state tests.

### Changed

- One shared SSE connection per session instead of one per UI slot.
- One stylesheet injected into `document.head`; the duplicate v1.1 overlay
  selectors were merged away.
- Dirty-state reads are cached for 1.5 s and coalesced.
- Session-surface writes are always `user/message` with `surfaceOp`, which is
  what the v4 log validator accepts at idle.

### Fixed

- `/cr adopt` parsed the node id incorrectly and could never succeed.
- Adopting a trial re-baselined before writing the notice, so the panel showed
  an immediate unsaved ghost node.
- `winnerIndex: -1` from the verifier could be overridden by a score-based
  fallback and auto-adopt a failed branch.
- Redo mutated the workspace before validating the context rollback plan.
- `pin`, `rename` and `star` wrote `tree.json` outside the engine lock and
  could lose concurrent updates.
- The verifier only ever saw the first changed file.
- `contextRefOf` hashed `takenAt`, defeating context snapshot dedupe.

## 1.5.1

- Parallel trial UI polish, adopt write-back, and the `#region parallel-store`
  test seam.

## 1.5.0

- Parallel trials with per-run snapshots and an LLM verifier.

## 1.4.0

- Star and key-node filtering; distilled hindsight restore.

## 1.3.x

- Redo from the assistant footer, with optional steering.

## 1.2.0

- Contrast token system for the panel.

## 1.1.0

- Auto-naming, diff inspector, dirty ghost node, distilled notes.

## 1.0.0

- First release: explicit init, shadow-git snapshots, restore, 2D tree.
