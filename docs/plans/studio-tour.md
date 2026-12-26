# Studio 1.x interactive guided tour

**Status:** complete
**Area:** Emotiona

Proposed on Dec 16, 2026 following the Studio 1.x tour brainstorm and revised after an adversarial architecture review against `main` (`149d9ae`, including `generation-scale/3` and `studio-visual-fidelity/1`). Coordinated with the remaining [Studio 1.x visual fidelity](studio-visual-fidelity.md) slices (`2–13`) so stage tour targets wire directly onto the finalized UI without throwaway selectors or rebase churn. All 5 slices merged (`#255` and `#269`).

[Planning index](../plans.md) · [Studio shell](studio-shell.md) · [Studio 1.x visual fidelity](studio-visual-fidelity.md) · [Hands-on guided tour for 0.x](interactive-tour.md)

**Goal** Let first-time and returning designers learn Studio 1.x by performing real actions directly on the live Studio UI—either in a full end-to-end walkthrough across all six stages (~6–8 minutes) or by launching any individual stage or nested subsection tour from the nav Help menu—inside an isolated temporary sandbox that leaves personal drafts, browser storage, and run history untouched.

## Why

The [0.x guided tour](interactive-tour.md) ran over separate `<Sample />` scenes with `blockTargetInteraction: true` and portaled cloned mini-controls into Joyride tooltips. That required parallel tour UI maintenance and did not build muscle memory for where real Studio controls live; its remaining slices were paused on Dec 15, 2026 in favor of Studio 1.x.

Studio 1.x is now the default landing (`#231`), organized into six stages (`Game → Targets → Optimize → Generate → Analyze → Export`) with nested sub-views. Currently, clicking the `?` Help icon in [workflow-help.tsx](../../apps/emotiona/studio/src/studio/workflow-help.tsx) opens only a static two-paragraph text modal. Replacing it with a composable, interactive Joyride tour directly over the real `StudioShell` gives visitors a hands-on full walkthrough from Welcome or the nav, while letting returning designers jump straight into a focused 30-second subsection tour (such as `Paytable`, `Reels`, `Features`, or `Round replay`).

**Work in flight:** `generation-scale/3` (`#237`, Preview preset `512` searched / `512` retained per-bucket), release version/refresh controls (`#242`), and `studio-visual-fidelity/1` (`#238`, single right-rail `<StageInspector>`, header top-right draft controls, and `Game › Overview`) are already merged on `main`. Remaining [Studio 1.x visual fidelity](studio-visual-fidelity.md) slices (`2–13`) rebuild the individual stage editors and inspectors. Sequencing stage-specific tour slices (`Slices 3–5`) behind those slices avoids duplicate selector work and merge conflicts, while `Slice 1` (fixture + ephemeral tour job support) and `Slice 2` (tour engine, sandbox, Help menu, and `Game › Overview` pilot) can proceed immediately on `main`.

## Decisions

1. **Client-guaranteed sandbox isolation + ephemeral server tour jobs:**
   - *Client isolation (guaranteed):* Launching any tour mounts an ephemeral `StudioShell` + `GenerationSelectionProvider` in a fourth host surface (`surface: "tour"`), keeping the user's real draft mounted (`visible={false}`) and untouched in memory, with memory-only storage namespaces, disabled persistence controls, suppressed `beforeunload`, deferred release-update auto-reloads (carrying forward [studio-help.md](studio-help.md) Slice 1), and full state/scroll/focus restoration on exit.
   - *Server job policy (ephemeral):* Tour Optimize and Generate jobs use a lightweight `ephemeral` job flag in `crates/emotiona-api/src/jobs/` so tour runs are excluded from `/api/generation/history`, expire quickly (`10m` TTL instead of `24h`), are cancelled via `/cancel` on tour exit, and are cached/reused within a tour session so tours never pollute the user's Run history or exhaust `TOTAL_ROWS = 512` / `OWNER_ROWS = 64` quotas on the VPS. (Dec 16, 2026)
2. **Dedicated full-featured tour fixture (`Orchard Free Spins`), also exposed as a Welcome starter template:** Author a compact 5×3 Lines + Free Spins fixture that combines multi-tier symbols, 5 paylines, and active Free Spins with target buckets tuned for the `512`/`512` per-bucket Preview preset (`retainedOutcomesFloor <= 512`, every positive bucket natural probability `>= 4%`, at least one Free-Spins-only payout bucket with trigger rate `>= 5%` so per-bucket retention always keeps Free Spins rounds, and Verified Export readiness passing). Pin a fixed sandbox `seedPrefix` in tour mode for 100% deterministic runs while proving reliability over `>= 200` random prefixes in Rust tests. Register it in [production.ts](../../apps/emotiona/studio/src/studio/production.ts) as a fourth Welcome starter template (updating [studio-welcome.spec.ts](../../apps/emotiona/studio/e2e/studio-welcome.spec.ts)) while keeping a distinct sandbox-only source ID (`"tour-orchard-free-spins"`). (Dec 16, 2026)
3. **Composable nested tour tree with canonical fixture guard:** Author each leaf tour once in a single ordered tree covering all six stages and their subsections (targeting ~6–8 minutes total for **Run full tour** via concise 2–3 step leaves):
   - **Game:** `Overview`, `Symbols`, `Reels`, `Paytable`, `Paylines`, `Win Rules`, `Features`
   - **Targets:** single stage tour (covering `Payout mix` and `Feature contributions`)
   - **Optimize:** single stage tour
   - **Generate:** single stage tour (covering `Discovery`, `Shortfall`, and `Pattern Weights`)
   - **Analyze:** `Results` (`Overview`, `Distribution`, `Sessions`), `Breakdowns` (`Symbols & Lines`, `Features`, `Pool Diversity`), `Experiments` (`Convergence`, `Parameter Sweep`, noting `Compare Runs`)
   - **Export:** `Readiness`, `Package`, `Round replay`
   Launching a stage chains its nested leaf tours with interactive sub-tab click bridges. Launching **Run full tour** opens with a 1-card welcome intro and chains all six stages with interactive top-nav/phone-toolbar stage-click bridges. Standalone launches skip the welcome card. To prevent earlier sandbox edits (paytable, weights, targets, candidate apply) from invalidating coverage or Verified Export before **Generate**, every mutating leaf either reverts via Undo or **Generate** entry/bootstrap resets cleanly to the canonical `orchardFreeSpins` snapshot (disclosed in the step copy). (Dec 16, 2026)
4. **Interactive spotlight clicks with edge-triggered state advancement:** Action steps set `blockTargetInteraction: false` and `disableFocusTrap: true` so pointer, touch, and keyboard users can interact directly with the real spotlighted Studio control (with a `"Go to control"` focus button inside the tour card for keyboard users), while the overlay dims and blocks pointer clicks outside the spotlight. Advancement is edge-triggered against a baseline snapshot captured at step entry—watching real Studio state (`stage`, `draft` signals, lifted view signals, and lightweight tour events)—so pressing **Back** never auto-bounces forward. Every interactive step includes **Skip step** (executing `performSkip` safely), **Back**, and **End tour**, plus calm off-track recovery (`"Return to step"`) if the user navigates elsewhere via keyboard or browser controls. (Dec 16, 2026)
5. **Replace the static Help dialog with the Help tour popover and add Welcome entry:** Remove the static two-paragraph `WorkflowHelp` dialog completely (folding key stage notes—Pause/Resume, selecting Saved results, untying an award for Parameter Sweep—into the relevant tour step copy and updating [studio-full-workflow.spec.ts](../../apps/emotiona/studio/e2e/studio-full-workflow.spec.ts)). Turn the nav `?` Help icon button into an accessible Radix Popover (`@radix-ui/react-popover`) disclosure list offering **Run full tour** and the six stages (current stage auto-expanded and badged with an accessible current-stage label; clicking a stage label launches that stage tour; clicking its sibling `aria-expanded` chevron toggles subsections; clicking a subsection launches that leaf tour). While a tour is active, `?` opens a compact switcher/End-tour menu. Add a secondary **"Take the tour"** CTA on the 1.x Welcome screen ([host.tsx](../../apps/emotiona/studio/src/studio/host.tsx)) that launches the full tour directly. (Dec 16, 2026)
6. **Skip standalone HTML mockups (owner-approved Dec 16, 2026):** Reuse Studio 1.x's dark-surface popover, button, and Joyride card tokens rather than authoring separate HTML mockups, and include desktop (`1280px`, `1100px` condensed alongside `#242`'s version button) and narrow-phone (`320px`) captures in Slice 2's PR for visual review. (Dec 16, 2026)
7. **Reconcile superseded 0.x decisions & coordinate with `studio-visual-fidelity`:** This plan supersedes [interactive-tour.md](interactive-tour.md) for Studio 1.x (replacing its focus-trapped tooltip controls, no-background-click-through rule, and no-backend-changes rule) and supersedes [studio-navigation.md](studio-navigation.md) Decision 3 for 1.x (unifying Guided tour and Help into the single `?` button). Carry forward [studio-help.md](studio-help.md) Slice 1's release-update deferral while touring. Land `Slice 1` immediately, pilot `Slice 2` on `Game › Overview` on `main` (which already includes `studio-visual-fidelity/1`), and sequence `Slices 3–5` behind the visual-fidelity slices (`2–13`) that finalize each stage's UI. (Dec 16, 2026)

## Proposed architecture and shared contracts

- **Sandbox isolation contract (`StudioPreviewHost` in [host.tsx](../../apps/emotiona/studio/src/studio/host.tsx)):**
  - Add a fourth host surface `surface: "tour"` alongside `"legacy" | "chooser" | "draft"`. Keep the user's real `StudioShell` mounted with `visible={false}` when entering from an open draft so `<Activity>` stage state and any active user polling survive untouched, and restore scroll **after** the real shell's `visible` heading-focus layout effect on exit.
  - Block launching a tour while the user's real draft has uncommitted `draft.pending` inspector input (displaying a concise notice until applied or discarded).
  - Add an in-memory storage mode (`storage: "memory"`) to `GenerationSelectionProvider` ([selection.tsx](../../apps/emotiona/studio/src/runs/selection.tsx)) and [live-state.ts](../../apps/emotiona/studio/src/runs/live-state.ts) so tour sessions never read or write `emotiona:generation-results:${owner}`, `emotiona:generation-live:${owner}`, or `emotiona:generation-deadlines:${owner}`.
  - Assign the sandbox a dedicated source ID (`"tour-orchard-free-spins"`) absent from `registry.sources`, suppress `writeRoute`, `remember`, `savedPosition`, and `beforeunload` warnings, hide/disable persistence controls (`Save draft`, `Saved history`, `Fork`, `Share`, `Bookmark`, `Open another draft`, `PersonalLibrary`—preventing writes to `emotiona:studio:revision:${owner}:${game}`), treat `previewRefreshSafe` as `false` while touring, and intercept browser `popstate` to exit the tour and restore the prior surface.
- **Ephemeral server tour jobs (`crates/emotiona-api/src/jobs/`):**
  - Add an `ephemeral INTEGER NOT NULL DEFAULT 0` column on `generation_jobs` (idempotent SQLite migration) accepted as an optional `ephemeral?: boolean` flag on generation and optimizer job submission.
  - Ephemeral jobs are omitted from `/api/generation/history`, receive a short `10m` retention TTL, are cancelled via `/cancel` when the tour exits or aborts a step, and are counted against a small dedicated ephemeral cap so tours never starve real owner/global job quotas or appear in Run history.
- **Single ordered tour tree (`apps/studio/src/tour-v1/catalog.ts`):**
  - Define stages and nested subsections as a typed tree of `TourNode` items. Each leaf declares an `entry` contract (`stage`, optional `gameView` / `analyzeView` / `exportView`, `requiresRun?: boolean`, `resetCanonicalDraft?: boolean`) and 2–3 concise steps.
  - `compileTour(launchId)` flattens `"full"`, any stage ID, or any leaf ID into `CompiledStep[]` with breadcrumb metadata (`Game › Paytable · 2 of 3` for standalone leaves; `1 of 6 · Game › Paytable · 2 of 3` for full tour), injecting the 1-card intro for `"full"` and interactive click-bridge steps between sibling subsections and stages. Omit **Continue to next** on the final leaf (`Export › Round replay`), showing **Done** only.
- **Observable UI signals & edge-triggered advancement (`apps/studio/src/tour-v1/signals.ts`):**
  - Lift `analyzeView` ([view.tsx](../../apps/emotiona/studio/src/analysis/view.tsx)) and `exportView` ([export.tsx](../../apps/emotiona/studio/src/export/export.tsx)) into per-draft/per-run signals mirroring `gameView(draft)` ([lines-game-view.ts](../../apps/emotiona/studio/src/model/lines-game-view.ts)).
  - Add a lightweight `tourEvents` emitter (`emitTourEvent`) for ephemeral interactions that intentionally do not mutate `StudioDraft` (Overview `Shuffle grid`, Reels scrub, Paylines `"All"` overlay, Distribution metric toggle, Sessions scrub, Readiness check expand, Package `{ }` card select, Round replay `Next →`).
  - Each `action` step captures a baseline snapshot on entry and subscribes **only** to that step's predicate dependencies (minimizing re-renders per [AGENTS.md](../../AGENTS.md#implementation)), advancing only on a new change relative to baseline. Pressing **Back** discards uncommitted `draft.pending`, restores the prior step's `entry` state, and shows previously completed/skipped steps with `"Completed ✓"`, **Next**, and **Try again**.
- **Joyride 3.2.0, dual-shell scoping, sticky chrome, Escape & phone sheets (`apps/studio/src/tour-v1/controller.tsx`):**
  - Scope every `data-tour="<id>"` lookup strictly inside the sandbox root container + active visible stage/inspector container (never matching the hidden real `StudioShell`, hidden `<Activity>` stages, or hidden `data-inspector-stage` hosts).
  - Run async `before` preparation (switching stage/view, waiting for Optimize/Generate, or bootstrapping `requiresRun`) outside Joyride's 1s/5s timeouts with tour-owned loading, retry, and exit cards; abort in-flight controllers and cancel ephemeral jobs on exit or navigation.
  - Extend [sticky-chrome.ts](../../apps/emotiona/studio/src/stage-kit/sticky-chrome.ts) with a tour hook exposing current `stickyHeight` and a `pinToolbar` flag so scrolling never hides the phone bottom stage toolbar mid-step; re-measure spotlights on `transitionend` and `resize`, and mark header/toolbar targets `isFixed`.
  - Set `dismissKeyAction: false` on Joyride. Let the innermost open Radix layer (sheet, popover, select) and aside handle `Escape` first; handle `Escape` to end the tour only when focus is inside the tour card and no inner dialog is open.
  - **Phone modal sheet strategy (`<= 640px`):** Because `PhonePanelsSheet` and the phone Draft sheet are modal Radix `Dialog`s (which set `<main inert>`, `aria-hidden` body portals, and trap focus), when a phone sheet is open during a tour, dock the active `TourCard` inside the open sheet's content container (`hideOverlay` while the sheet is open) so `Skip step`, `Back`, and `End tour` stay clickable and keyboard-reachable without dismissing the sheet.

## Slices

### Slice 1: Orchard Free Spins fixture, template registration, and ephemeral tour jobs

- **Status:** merged in #255
- **Merge:** after testing

Studio 1.x ships the verified 5×3 Lines + Star Free Spins fixture (**Orchard Free Spins**) as a Welcome starter template alongside ephemeral server tour job support (`ephemeral: true`, 10-minute TTL, excluded from Run history, isolated row/queue/byte quotas, and `/trace` + `/package-readiness` lease/source support).

Rules:

- Keep `apps/studio/src/studio-preview/orchard-free-spins.ts` in exact `linesAuthoringJson` parity with `crates/emotiona-contract/tests/fixtures/orchard-free-spins.json`, with `retainedOutcomesFloor <= 512`, `>= 4%` natural probability on every positive bucket, `>= 5%` Free Spins trigger rate, exhaustive base-only payout strictly below the `10×` Free Spins-only tier, and Verified Export eligibility across `>= 200` random prefixes.
- Keep ephemeral jobs (`ephemeral = 1`) excluded from real owner/total row, queue, and byte quotas (`OWNER_QUEUED`, `TOTAL_QUEUED`, `OWNER_ROWS`, `TOTAL_ROWS`, `OWNER_BYTES`, `TOTAL_BYTES`), `/api/generation/history`, `generation_expired_history` archival, bookmarks, and cross-pool `compatible` lookups, while enforcing separate bounded ephemeral caps and `10m` (`600s`) TTL.

### Slice 2: Interactive tour engine, isolated sandbox, Help popover, and Overview pilot

- **Status:** merged in #269
- **Depends on:** Slice 1, studio-visual-fidelity/1
- **Merge:** after testing

Studio 1.x replaces the static `WorkflowHelp` dialog with an accessible Radix Popover tour launcher (`?`), adds the Welcome **Take the tour** CTA, mounts tours in an isolated `surface: "tour"` `StudioShell` sandbox with memory-only generation storage and full state/scroll/focus restoration, and ships the Joyride 3.2.0 interactive engine with sticky-chrome pinning, phone-sheet coach card docking, and the **Game › Overview** pilot.

Rules:

- Keep `.studio-help-popover` and `.studio-preview.studio-help-popover` styled with an opaque dark surface (`var(--preview-surface, #131923)`) and `min-height: 0` so the portaled Radix popover never turns transparent or inherits `.studio-preview`'s `100dvh` height.
- Keep `resolveTourTarget` scoped to the active phone sheet dialog (`sheetDock.closest('[role="dialog"]')`) and sandbox root container so hidden real-shell or inactive `<Activity>` controls are never spotlighted.

### Slice 3: Game nested subsection tours

- **Status:** merged in #269
- **Depends on:** Slice 2, studio-visual-fidelity/2, studio-visual-fidelity/3, studio-visual-fidelity/4, studio-visual-fidelity/5, studio-visual-fidelity/6
- **Merge:** after testing

All seven **Game** subsections (`Overview`, `Symbols`, `Reels`, `Paytable`, `Paylines`, `Win Rules`, and `Features`) are launchable individually from `?` and chain via interactive sub-tab click bridges when running the **Game** tour across desktop and `320px` phone widths.

### Slice 4: Targets, Optimize, and Generate stage tours

- **Status:** merged in #269
- **Depends on:** Slice 2, studio-visual-fidelity/7, studio-visual-fidelity/8, studio-visual-fidelity/9, studio-visual-fidelity/10
- **Merge:** after testing

**Targets**, **Optimize**, and **Generate** stage tours run interactively against the live API using deterministic `ephemeral: true` jobs with `/cancel` cleanup on tour exit (`ephemeral-jobs.ts`), canonical `orchardFreeSpins` snapshot reset ahead of **Generate**, and zero leaks into `/api/generation/history` or user drafts.

### Slice 5: Analyze, Export nested tours, and Full Tour integration

- **Status:** merged in #269
- **Depends on:** Slice 3, Slice 4, studio-visual-fidelity/11, studio-visual-fidelity/12, studio-visual-fidelity/13
- **Merge:** after testing

**Analyze** (`Results`, `Breakdowns`, `Experiments`) and **Export** (`Readiness`, `Package`, `Round replay`) nested tours auto-prepare and reuse a cached ephemeral `512/512` Orchard Free Spins run with automatic 404/10m TTL expiry fallback, and **Run full tour** walks end-to-end across all 6 stages and 16 subsections through interactive stage/sub-tab click bridges to the wrap-up card.

Rules:

- Reset lifted `analyzeView(draft)` to `"Overview"` and `exportView(draft)` to `"Readiness"` when switching retained runs (or leaving Export) outside tour mode so non-tour navigation matches remount defaults while keeping tour-driven view selection intact.
