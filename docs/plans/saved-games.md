# Studio saved games

**Status:** complete
**Area:** Emotiona

All five slices have merged. Members can resume their games and open other members’ public games.

[Planning index](../plans.md) · [Studio](solar-ridge.md) · [Accounts](hosting.md) · [Payout editing](visual-configuration.md) · [Symbols](symbol-model.md)

**Goal** Start a game on a laptop, edit a target, close the tab and resume on a phone with the same draft, runs and edits. Let another member study a public result without exposing the owner's unfinished work.

## Why

Today [Studio](../../apps/emotiona/studio/src/studio.tsx) starts a memory router on Welcome. [Workspace](../../apps/emotiona/studio/src/workspace.tsx) owns the run list and selection, and [Targets](../../apps/emotiona/studio/src/targets/targets-sheet.tsx) holds field text that may never form a valid run spec. Reloading loses all three. A [replay file](solar-ridge.md#slice-6-check-export-and-replay) recovers one calculation. The [account database](hosting.md#slice-5-accounts-and-sign-in) already identifies the member across devices.

For personal games this plan revises the lifetime in Studio decisions 6 and 7 and the replacement rules in `solar-ridge/10`. It extends the game-scoped drafts in `visual-configuration/3` and the in-memory model drafts in [symbol compatibility](symbol-model.md#compatibility-and-scope). Calculation endpoints stay stateless. Samples, tours and temporary files keep their existing lifetimes. The historical decisions and slices being built stay intact.

## Decisions

1. Save personal work to the signed-in account so it can be restored on reload, after closing a tab or on another device. Include pending edits, completed runs, swaps and selection. Protect newer saves from stale tabs. Confirmed 2026-12-14.
2. Keep every personal game, with one open at a time and independent drafts and runs. Use Open game to browse saved games. Updated 2026-12-15.
3. Each game has an owner. New games default to public. The owner can make a game private. Confirmed 2026-12-14.
4. Other signed-in members can view the owner and completed runs of a public game, including settings, results and swaps. Drafts stay private. Members can experiment in a separate copy. Confirmed 2026-12-14.
5. When saves conflict, pause and offer a private copy of the local version or a confirmed discard and reload of the latest. Never overwrite the newer game. Confirmed 2026-12-14.
6. Use Welcome R2. Reloading a game's direct URL reopens that game. A fresh visit or sign-in starts on Welcome with Open game and no Recent games section. Updated 2026-12-15.
7. Disabling an account prevents owner sign-in. Other signed-in members can still view and copy its public completed runs. Private games and drafts stay private. Confirmed 2026-12-14.

- Keep workspace schema versions independent of SQLite’s account `user_version`. Preserve account and workspace records together when backing up or restoring `accounts.sqlite3`. [#69](https://github.com/octadecimal/emotiona/pull/69)
- Keep account, workspace and additive history versions independent in one WAL database. Apply migrations transactionally before serving traffic, including when releases are skipped. Preserve the database file, its permissions and intervening writes across a binary rollback. Test old writes followed by a new startup and a failed migration followed by retry. Write changed workspace records before advancing the content revision once in the same transaction. Recover only a recorded base with continuous history. A missing snapshot must never fall back to newer records. [#79](https://github.com/octadecimal/emotiona/pull/79)

## Proposed design

Use the same-origin Axum service, the account database and the existing Rust replay calculations. A game has one owner and separate revisions for content and visibility. A member's recent list is a separate record of successful opens. Opening another game on the phone must never retarget a laptop's pending save.

| Record | Durable state | Who can read it |
| --- | --- | --- |
| Game | Stable lowercase UUIDv4, owner account ID, title, visibility, content and visibility revisions, creation and save times | Owner. Other signed-in members get only public identity and completed-run metadata after the first completed run |
| Working state | Drafts by model, active model, Targets or run view, selected run ID when present | Owner only |
| Run | Stable ID and order within the game, origin, optional same-game source ID, immutable generation inputs and versions, ordered swaps, verification evidence | Owner and authorized public readers |
| Recent game | Member, game, last successful open and that member's reading position in a public game | That member, while still authorized |

Keep membership, titles and run IDs outside math identity. Names can repeat. Treat results as reproducible data. Store a compact record per run and fetch summaries in pages. Rebuild the selected run or a requested comparison on demand. A draft change should never upload past runs or cause a simulation of the whole history.

## Slices

### Slice 1: Store owned games and guard revisions

- **Status:** merged in #69
- **Depends on:** hosting/5, solar-ridge/6
- **Merge:** on green

The [games API](../../apps/emotiona/api/README.md#saved-games) stores owned games, per-model drafts, selection, recent opens and compact run records. It checks access and revisions for each change. Slice 2 connects verified runs and copies to this store.

Rules:

- Keep workspace schema versions independent of SQLite's account `user_version`. Preserve account and workspace records together when backing up or restoring `accounts.sqlite3`.
- Keep the context from `GET /api/games` with the opening account. Recheck the exact live session, context and access inside the transaction. Root has no special access to games. Disabled owners' public completed runs remain visible to active members.
- Let the server assign game IDs. Reuse an account-scoped operation ID only for an identical retry. Its receipt describes the original save, even after newer edits.
- Check content and visibility revisions separately. Publishing requires current content. Making a game private does not. Confirm the expected audience and its revision when adding or editing a result.
- Keep drafts, owner selection and private timestamps out of public responses, ordering and cursors. Record each member's opens and reading position separately. Filter inaccessible games before limiting recents.
- Verify and encode bounded run records outside the database lock. Reject oversized writes without evicting existing work.

### Slice 2: Restore verified runs and make independent copies

- **Status:** merged in #79
- **Depends on:** Slice 1
- **Merge:** on green

The [games API](../../apps/emotiona/api/README.md#save-and-restore-a-v1-run) restores verified v1 pools, diagnostics, variants and same-game replays. A visitor can copy one public result. An owner can save a conflicted workspace as a private copy, including pending changes and runs the tab never fetched.

Rules:

- Send `appendRun` and `replaceSwaps` with the expected content revision and audience. Keep the submitted spec immutable. Replace the full ordered swap list for edits and undo. Use the original trace for Playback.
- Page summaries and hydrate only requested runs against the same owner content revision or public revision. Leave unverifiable records in place and show them as unavailable. Keep v1 file checks, exact seed order, fingerprints and run permits intact.
- Offer Public by default for `copyRun`. Seed settings from the selected run's spec. Copies have fresh IDs and survive later privacy changes to the original.
- For `copyConflict`, send the acknowledged base revision and the complete pending changes in order. Keep the local version until the receipt arrives. Retry with the same operation ID and payload. Reject gaps in recorded history and never substitute newer records.
- Write changed records before advancing the content revision once in the same transaction. This lets the history triggers record writes from the previous service during rollback.
- Keep account, workspace and history versions independent in the same WAL database. Apply additive migrations transactionally before serving requests, including after skipped releases. Preserve the database file, permissions and intervening writes when rolling back the binary. Check failed and repeated startup and writes across upgrade, rollback and re-upgrade.

### Slice 3: Autosave drafts and recover interrupted work

- **Status:** merged in #84
- **Depends on:** Slice 2, visual-configuration/3
- **Merge:** on green

The [saved-games client](../../apps/emotiona/studio/src/games/client.ts) and [save controller](../../apps/emotiona/studio/src/games/save-controller.ts) restore owned games and keep interrupted edits in the open tab. Slice 4 connects these APIs to Studio.

Rules:

- Bind writes to the authenticated account context, game and open attempt. Enable editing only after a successful create or validated restore. Keep unfamiliar records read-only and send only changes to supported records.
- Preserve raw Targets fields, thresholds and unfinished payout edits with their opening values. Recompute validation and previews. A restored draft still needs a fresh plan before generation.
- Coalesce only superseded drafts. Flush on blur, slider release, Apply, Discard and navigation. Queue runs, swaps, undo and selection in order. Keep each operation until its receipt and retry with the same ID and payload.
- On content conflict, copy the acknowledged base and all pending changes into a private game, or confirm discarding local edits before reloading. Review audience changes separately before sending results.
- Lock dirty work in memory on session expiry. Verify the same account and revision before resuming. Clear it on account change, completed sign-out or abandoned recovery. Warn before leaving while dirty. Only acknowledged writes reliably survive closing the tab.

### Slice 4: Open, resume and share games from Welcome

- **Status:** merged in #95
- **Depends on:** Slice 3, solar-ridge/9, hosting/6
- **Merge:** on green

[Studio](../../apps/emotiona/studio/src/studio.tsx) opens personal games at `/games/<uuid>`. #95 added a Welcome section for up to three accessible recent games and an Open game picker for searching owned games and browsing other members’ public results. Owners can resume fixed-payout drafts across devices and readers can copy a completed run into an independent game.

Follow-up, 2026-12-15. Welcome now uses Open game to browse and resume saved games. The Recent games section was removed. Direct game URLs, access checks, reading position and stored open history still work.

Rules:

- Check access on every open. Reload the selected run paused and keep it available behind Targets. Resume interrupted payout edits explicitly. Page run summaries and hydrate results only for inspection or comparison. Only a variant’s same-game source is a default baseline.
- Keep each reader’s position separate from owner selection. Revalidate on focus and visibility return. Clear revoked results and ignore late responses. Public games expose completed runs, including diagnostics and swaps, once the first result is saved. Drafts stay private.
- Default creation and copies to Public. Show the current audience, review stale changes and keep Make private available during a content conflict. Offer a private copy of pending work or a confirmed reload. Lock pending changes on expiry and clear them on account change.
- Keep samples, tours and foreign or standalone replays outside personal history. Restore the hidden workspace on return. Confirm the audience before appending a verified same-game replay. Defer required refreshes while any workspace or dialog is active.
- Until Slice 5, keep symbol drafts and runs in this tab, preserve their order beside fixed runs and warn before losing them. Only fixed-payout work participates in autosave and sharing.

### Slice 5: Save symbol drafts and mixed histories

- **Status:** merged in #114
- **Depends on:** Slice 4, symbol-model/11, symbol-model/12, symbol-model/13
- **Merge:** on green

The [save controller](../../apps/emotiona/studio/src/games/save-controller.ts) keeps independent fixed and symbol drafts and restores the selected model and run. Members can reopen, compare and copy completed results from a mixed history. The [games API](../../apps/emotiona/api/README.md#save-and-restore-a-symbol-run) uses the existing account database and revision history.

Rules:

- Save symbol work only when the service advertises a supported draft version. Keep the warning for older services. Imported v2 replays stay in the tab. Keep the v1 replay rules.
- Keep each model’s draft private. Preserve raw text, dormant rules, IDs, grid, paylines, presentation and pending editor changes with their opening settings. Recalculate the plan before generation. Coalesce only consecutive unsent drafts for the same model.
- Dispatch by model and version. Verify the original v2 spec, exact counts, fit basis, algorithm versions, forecast, fingerprint and ordered edits before restoring or copying a run. Keep variant source links within the game and preserve unfamiliar records during edits and conflict recovery.

## Considered and set aside

- Browser storage alone cannot restore a game on a second device. Keeping an offline copy of every private draft also adds a shared-device privacy problem.
- Saving the entire React workspace as one document would repeatedly transfer large traces and tie saved data to UI internals. The [symbol study](../emotiona/symbol-model/calculation-limits.md) measured a million bytes for one 500,000-draw trace alone.
- A separate sync service or live collaborative editor adds another access boundary. Owner-only writes with revision checks cover the agreed sharing model.

## Delivery and risks

- The first two slices own Rust storage and the game API. Slice 3 owns the typed client and recovery logic. Slice 4 integrates the UI after the tour, comparison, edited search and account changes settle. Slice 5 joins the symbol work. Recheck the live interfaces before each integration. No change here authorizes a build, deployment or public traffic.
- Exercise database recovery with synthetic work. Extend the restore checks described in [hosting backups](hosting.md#slice-7-back-up-the-accounts-database) to include ownership, visibility, drafts and replay evidence when those backups are implemented. Autosave cannot protect against loss of the server database.
- A disconnected device may lose unacknowledged work if the tab closes. Make this boundary visible. Full offline editing, automatic merging, deletion, ownership transfer and anonymous sharing are outside this plan.
