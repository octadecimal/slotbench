# Impact-first Studio 1.x Live Tour (~2m)

**Status:** complete
**Area:** Emotiona

Proposed on Dec 19, 2026 and completed on Dec 18, 2026 in #377 (`570b7b5`). Resequenced Studio 1.x's consolidated hands-free Live Tour (`launchId: "quick"`) so visitors open on live Playtest, walk the causal math and verification pipeline, and finish with trimmed Game authoring highlights in about two minutes.

[Planning index](../plans.md)

**Goal** Visitors launching Studio 1.x's hands-free Live Tour immediately see a live Playtest cabinet spinning a verified frozen pool, then follow the causal engineering workflow (`Targets`, `Optimize`, `Generate`, visual-first `Analyze`, `Export`), finish with five high-impact `Game` highlights in `~2m` (21 steps), and choose at wrap-up to jump right back into Playtest or explore the sandbox.

## Why

On `origin/main`, the hands-free Live Tour (`launchId: "quick"`) runs 28 steps (`~3m`) and spends the first 11 steps (~67 seconds, 39% of the tour) stepping through `Game` authoring forms with repeated edits (two symbol weight drags, two paytable passes, two paylines passes, and two feature passes) before reaching `Targets`, live Rust genetic optimization, 10,000-seed generation, analytics, or live Playtest. Visitors evaluating Emotiona wait over a minute to see the platform's differentiating math, optimization, verification, and playable-pool capabilities.

Leading with a live Playtest cold open demonstrates the end product in the first 7 seconds, establishes why the math pipeline exists, and trims redundant authoring beats to bring the complete walkthrough to `~2m` while keeping standalone stage/subsection tours (`tourCatalog` and `"full"`) in standard workflow order (`Game` through `Export`).

## Decisions

1. **Playtest cold open for the hands-free Live Tour** (user, Dec 18, 2026): Start `launchId: "quick"` directly on `Export · Playtest` spinning live against a verified frozen pool, then walk through how Emotiona engineers it (`Targets` -> `Optimize` -> `Generate` -> `Analyze` -> `Export` [Readiness and Package] -> `Game`).
2. **Trimmed Game highlights after Export (~2m total) and Playtest/Explore wrap-up** (user, Dec 18, 2026): Trim `Game` from 11 steps (~67s) to 4 to 5 highest-impact highlight beats placed after `Export`, targeting `~2m` total, and offer both direct Playtest launch and sandbox exploration on the Quick Tour wrap-up card.

## Proposed architecture and shared contracts

### Playtest cold open, clean exit across all viewports, degraded fallback, and wrap-up launch bridge

`StudioShell` (`apps/studio/src/studio-preview/shell.tsx`) currently owns `playtestState` as local state, which creates four failure modes when `launchId: "quick"` starts on Playtest and re-enters Playtest from wrap-up:

- **External stage changes leave Playtest open (and batching race on Back to Step 1):** When `TourController` calls `setStage("targets")` (manual `Next`, `Back`, off-track `Return to step`, or autoplay under `prefers-reduced-motion: reduce`), `StudioShell`'s `stage` prop updates without calling `openStage`, leaving `playtestState.open === true` so the destination stage stays hidden inside `<Activity mode="hidden">`. Conversely, on `Back` from `Targets` to Step 1, `prepareVisit` calls `applyStepEntry` (`setStage("export")`) and `step.before` (`openPlaytest`) in the same async continuation, so React batches both updates into one commit; a naive `prevStage !== stage` effect would mistakenly close the Playtest that Step 1 just opened.
  - **Contract:** Store `openedForStage: Stage | undefined` inside `playtestState`, set to `options?.fromStage ?? stage` inside `openPlaytest(options)`. Reset `playtestState` (`{ open: false, launch: null, returnStage: undefined, openedForStage: undefined }`) and `playtestReturnScrollRef.current = null` in an effect only when `playtestState.open && playtestState.openedForStage !== stage`. When `Back` calls `setStage("export")` and `openPlaytest({ fromStage: "export", source: "final" })` in the same React batch, `openedForStage` is `"export"` and matches the committed `stage === "export"`, so Playtest stays open; when leaving Step 1 via `setStage("targets")`, `openedForStage` (`"export"`) differs from `"targets"`, so Playtest closes immediately. Because `PlaytestView` already runs `cancelAllPendingWork()` on unmount (`playtest-view.tsx`), closing Playtest aborts in-flight spin fetches and clears `playtest-auto-50` timers with zero leaks.
- **Playtest header stage pills lack `data-tour` selectors on desktop and hide at `<= 860px`:**
  - **Contract:** Add `data-tour={`stage-${id}`}` to each `.studio-playtest-stage-pill` button in `studio-playtest-shell-header`. That makes `exitClick: { selector: '[data-tour="stage-targets"]' }` click the visible desktop `Targets` pill (`> 860px`) and the visible phone bottom-toolbar `Targets` button (`<= 640px`, where `.studio-preview-bottom-toolbar` already renders `data-tour="stage-targets"` with `data-hidden={!playtestOpen && sticky.toolbarHidden}`). At intermediate widths (`641px` to `860px`) where `.studio-playtest-stage-pills` is `display: none`, `runExitClick` gracefully no-ops and `advanceFromAutoPlay` advances to Step 2, whose `applyStepEntry` sets `stage` to `"targets"` and triggers `StudioShell`'s `openedForStage !== stage` Playtest auto-close.
- **Cold-open generation failure must not trap visitors at Step 1:** `TourStatusCard` renders only `End tour`, `Back` (hidden at index 0), and `Retry`, so an ephemeral quota limit, network error, or failed bootstrap job in `ensureTourSandboxRun` would block all 21 steps.
  - **Contract:** Add optional `fallbackOnRunError?: boolean` to `TourStepEntry` (`signals.ts`), enabled only on Step 1 (`quick-export-playtest`) while keeping `Analyze` and `Export` steps strictly requiring a verified run. In `controller.tsx` `prepareVisit`, when `entry.requiresRun && entry.fallbackOnRunError` and `ensureTourSandboxRun` rejects with a non-abort error, catch the run-bootstrap error and continue to `applyStepEntry` and `step.before` so Step 1 opens Playtest in degraded `Natural Draft` mode (`resolvePlaytestSource` automatically falls back to `"natural-draft"` when `finalAvailable` is false), keeping the Playtest hook playable and Steps 2 through 21 reachable. In addition, if `TourStatusCard` enters `"error"` at index 0 of `"quick"` (for example if the Playtest cabinet itself fails to mount), show a secondary `Skip to Targets` action alongside `Retry` and `End tour`.
- **Direct Playtest launch from Step 1 and Wrap-up (`host.tsx`, `shell.tsx`, `signals.ts`, `controller.tsx`):**
  - Expose an imperative handle or optional callback ref on `StudioShell` (`{ openPlaytest: (options?: PlaytestLaunchOptions) => void }`), wired through `host.tsx` for the tour sandbox `StudioShell`.
  - In `host.tsx`, initialize `startTour("quick")` with `landingStage(available, tourSource.kind, "export")` so the sandbox never flashes `Game` before opening Playtest, and reset the tour sandbox cleanly (fresh `StudioDraft` and `activeTour.id`) when `startTour("quick")` is called while already inside an active tour (`Restart live tour` in `?` Help).
  - Pass `openPlaytest` into `TourStepContext` (with `[data-tour="export-playtest-run"]` click fallback for standalone unit-test harnesses) so Step 1 opens Playtest with `{ fromStage: "export", source: "final" }` both on initial entry and on `Back` from Step 2 (`Targets`) -> Step 1 (`Playtest`).
  - Pass `onPlaytestSandbox` from `host.tsx` to `TourController`: calling it discards any pending draft edit, dismisses `TourController` via `keepTourSandbox()`, and invokes `openPlaytest({ fromStage: tourStage ?? "game", source: "final" })` on the sandbox `StudioShell`. Explicitly requesting `source: "final"` is required because the final guided steps edit the `Game` draft (`diverged === true` in `resolvePlaytestSource`), so omitting `source: "final"` from `stage === "game"` would otherwise default to `"natural-draft"` instead of playing the verified 10,000-seed `Final Pool`.

### Cold-open 512-seed bootstrap run vs. Generate 10,000-seed Standard run handoff

Calling `ensureTourSandboxRun` at Step 1 (`requiresRun: true`) exposes two subtle interactions between `selection.tsx`, `sandbox-run.ts`, `generate.tsx`, and `quick-tour.ts`:

- **Problem A (`Generate` checks `saved.length === 0`, retry after failed search, and `Back` re-entry to Step 7):** `generationSelection.select(run, report)` in `selection.tsx` prepends the run into `saved`, so `saved.length` is already `1` after Step 1. Checking `saved.length === 0` in `quick-generate-discovery` / `quick-generate-vessels` and `saved.length > 0` in `waitForSavedGeneration` would falsely believe the 10,000-seed search already finished, skipping the launch under manual `Next` / `reducedMotion: "reduce"` and firing `generate:replay` immediately.
  - **Contract:**
    1. Add `{ readonly type: "generate:failed"; readonly jobId: string }` to `TourEvent` in `signals.ts` and emit it from `generate.tsx` whenever `enqueue` catches a submission failure or `LiveJob` reaches a terminal/stopped/unavailable state without a saved result.
    2. In `quick-tour.ts`, maintain per-sandbox-draft state in a `WeakMap<StudioDraft<unknown>, QuickGenerateState>` holding `preGenerateIds: ReadonlySet<string>` and `inFlightJobId: string | null`.
    3. **Idempotent initialization on Step 7 re-entry:** Initialize `preGenerateIds` **once per sandbox draft** (on first entry to `quick-generate-start`, or lazily in Steps 8 and 9 if jumped to directly) and **never overwrite** `preGenerateIds` or clear `inFlightJobId` on subsequent `Back`/`Next` visits to Step 7 (`quick-generate-start`). Because `Restart live tour` creates a fresh `StudioDraft`, restarts always get a clean state entry.
    4. **Real job-state tracking and failure clearing:** Set `inFlightJobId` only when `generate:started` fires (never speculatively before submit succeeds), and clear `inFlightJobId = null` on `generate:completed`, `generate:failed`, or `waitForGeneratedRun` timeout. A completed Standard run exists only when `saved.some((run) => !preGenerateIds.has(run.id))` or when `generate:completed` fires for a `runId` not in `preGenerateIds`.
    5. **Launch and retry rules:** In Step 7 `demoActions`, guard clicking `[data-tour="generate-start"]` behind `!hasGeneratedRun(ctx) && state.inFlightJobId === null` so `Back -> Step 7 -> Next` (whether in-flight or already completed) never submits a duplicate 10,000-seed job. In Steps 8 and 9 (`quick-generate-discovery` and `quick-generate-vessels`), if `!hasGeneratedRun(ctx)` and `state.inFlightJobId === null`, call `openRunConsole(ctx, '[data-tour="generate-start"]', signal)` and click `[data-tour="generate-start"]`, then wait in `waitForGeneratedRun`. If `generate:failed` fires, `waitForGeneratedRun` clears `inFlightJobId` and rejects immediately with a retryable error instead of hanging 60 seconds, so clicking `Retry` relaunches cleanly.
- **Problem B (`ensureTourSandboxRun` pins `Analyze`/`Export` to the 512-seed cold-open run):** When the 10,000-seed search completes in `generate.tsx`, `LiveJob` calls `selection?.remember(ref)` (prepending the 10,000-seed run to `saved[0]`) without changing `selection.current` (still the cold-open 512-seed run). In `sandbox-run.ts`, Step 1 of `ensureTourSandboxRun` currently checks `activeRun` before `latestSaved`, which would leave `Analyze`, `Export`, and wrap-up Playtest pinned to the 512-seed bootstrap run forever.
  - **Contract:** Track `autoSelectedRunId` in `sandbox-run.ts` whenever `ensureTourSandboxRun` itself selects a run (fresh 512/512 bootstrap or cached reuse), cleared in `clearTourSandboxRunCache()`. When `ensureTourSandboxRun` runs and `latestSaved = generationSelection.saved?.[0]` exists with `latestSaved.id !== activeRun?.id` and `activeRun` is null or matches `autoSelectedRunId`, verify `latestSaved` via `tryVerifyLive` first and promote it with `generationSelection.select(latestSaved, verified)` (updating `cachedRun` and `verifiedActiveRun`). If `latestSaved` is expired (`404`/`410`), fall back cleanly to the existing live-check and fresh 512/512 bootstrap path so standalone `Analyze`/`Export` tours, cache reuse, and 404 expiry recovery remain unchanged.

### Resequenced 21-step (~2m) Live Tour sequence

Standalone tours (`tourCatalog` and `compileTour("full")`) remain unchanged in standard workflow order (`Game` -> `Targets` -> `Optimize` -> `Generate` -> `Analyze` -> `Export`). Only `quickTourEntries` (`launchId: "quick"`) is resequenced to 21 guided steps (`123.5s` / `~2m`, plus 1 wrap-up modal = 22 compiled entries), with zero em dashes in any title, body, breadcrumb, or `preparingMessage`.

Step 8 (`quick-generate-discovery`) keeps `autoPlayMs: 14500` to match `discovery.tsx` `playbackSpeeds[1].durationMs` (`14_500` at 1x speed) so the live vessel saturation replay completes cleanly before Step 9 clicks filled vessels.

Step 1 (`quick-export-playtest`) literal copy:
- Title: `Spin a verified pool live`
- Body: `Watch Auto 50 run live on a frozen 96% RTP pool. Next, see how Emotiona engineers every odd from scratch.`

| # | Step ID | Stage label | Target | Key choreography and exit transition | `autoPlayMs` | `remainingSeconds` |
| --- | --- | --- | --- | --- | ---: | ---: |
| 1 | `quick-export-playtest` | `Export · Playtest` | `[data-tour="playtest-cabinet"]` | Cold open (`requiresRun: true`, `fallbackOnRunError: true`, `pinToolbar: true`), open Final Pool Playtest (or Natural Draft on run-bootstrap error), click `[data-tour="playtest-auto-50"]`, exit via `[data-tour="stage-targets"]` | 6500 | 124 |
| 2 | `quick-targets-mix` | `Targets · Payout mix` | `[data-tour="targets-mix"]` | Select row 3, toggle lock, switch quantity, sweep range slider left and right, exit via `[data-tour="targets-feature-tab"]` (`closeSheetFirst: true`) | 7800 | 117 |
| 3 | `quick-targets-features` | `Targets · Features` | `[data-tour="targets-features-card"]` | Select Free Spins row, type frequency `10` and mean `4`, click Apply, exit via `[data-tour="stage-optimize"]` (`closeSheetFirst: true`, `pinToolbar: true`) | 6500 | 109 |
| 4 | `quick-optimize-evolve` | `Optimize · Genetic` | `[data-tour="optimize-card"]` | Detuned baseline + `quick` genetic preset (`stage-tours.test.tsx` invariant), click `[data-tour="optimize-run"]`, wait for `waitForGeneticReport` | 7500 | 103 |
| 5 | `quick-optimize-champions` | `Optimize · Champions` | `[data-tour="optimize-candidates"]` | Click rank 2 then rank 1 holdout-verified champions | 5200 | 95 |
| 6 | `quick-optimize-apply` | `Optimize · Apply` | `[data-tour="optimize-genome"]` | Click `[data-tour="optimize-apply"]`, exit via `[data-tour="stage-generate"]` (`closeSheetFirst: true`, `pinToolbar: true`) | 4800 | 90 |
| 7 | `quick-generate-start` | `Generate · Search` | `[data-tour="generate-start"]` | `resetCanonicalDraft: true`, initialize `preGenerateIds` once per draft, open Run console, click `[data-tour="generate-start"]` only if no new run exists or is in flight | 3300 | 85 |
| 8 | `quick-generate-discovery` | `Generate · Discovery` | `[data-tour="generate-discovery"]` | Ensure new 10,000-seed run started and wait for completion (failing fast on `generate:failed`), emit `generate:replay`, dwell 14.5s matching 1x `discovery.tsx` replay | 14500 | 82 |
| 9 | `quick-generate-vessels` | `Generate · Vessels` | `[data-tour="generate-vessels"]` | Click vessel 2 and vessel 4, exit via `[data-tour="stage-analyze"]` (`closeSheetFirst: true`, `pinToolbar: true`) | 4800 | 67 |
| 10 | `quick-analyze-sessions` | `Analyze · Sessions` | `[data-tour="analyze-sessions-stage"]` | `requiresRun: true` (promotes 10,000-seed run), run 100 simulated sessions, scrub session slider, exit via `[data-tour="analyze-nav-distribution"]` | 5200 | 63 |
| 11 | `quick-analyze-distribution` | `Analyze · Distribution` | `.analysis-explorer` | Switch Chance, Variance, and RTP metrics, exit via `[data-tour="analyze-nav-symbols-lines"]` | 5500 | 57 |
| 12 | `quick-analyze-breakdowns` | `Analyze · Breakdowns` | `[data-tour="analyze-breakdown-symbols"]` | Click symbol attribution row, switch to Paylines 5x3 heatmap, exit via `[data-tour="analyze-nav-overview"]` (`closeSheetFirst: true`) | 5800 | 52 |
| 13 | `quick-analyze-overview` | `Analyze · Overview` | `[data-tour="analyze-overview-panels"]` | Click bar columns 3 and 4 for exact rational KPIs, exit via `[data-tour="analyze-nav-convergence"]` (`closeSheetFirst: true`) | 5200 | 46 |
| 14 | `quick-analyze-convergence` | `Analyze · Convergence` | `[data-tour="analyze-convergence-panels"]` | Run convergence sample and show 95% confidence band, exit via `[data-tour="stage-export"]` (`closeSheetFirst: true`, `pinToolbar: true`) | 4500 | 41 |
| 15 | `quick-export-readiness` | `Export · Readiness` | `[data-tour="export-checks"]` | Expand first two verification checks, exit via `[data-tour="export-tab-package"]` | 5200 | 36 |
| 16 | `quick-export-package` | `Export · Package` | `[data-tour="export-package-files"]` | Preview second serialized JSON file, exit via `[data-tour="stage-game"]` (`closeSheetFirst: true`, `pinToolbar: true`) | 4000 | 31 |
| 17 | `quick-game-symbols` | `Game · Symbols` | `[data-tour="symbols-card"]` | Click Star row, drag weight slider to watch live mix rebalance, exit via `[data-tour="game-tab-reels"]` (`closeSheetFirst: true`) | 4800 | 27 |
| 18 | `quick-game-reels` | `Game · Reels` | `[data-tour="reels-workspace"]` | Step cyclic reel scrubber 3 times across amber stop-1 seam, exit via `[data-tour="game-tab-paylines"]` | 4400 | 22 |
| 19 | `quick-game-paylines-draw` | `Game · Paylines` | `[data-tour="paylines-editor"]` | Click Add line and sketch a 5-reel path across the board, exit via `[data-tour="game-tab-win-rules"]` | 6400 | 18 |
| 20 | `quick-game-win-rules` | `Game · Win Rules` | `[data-tour="win-rules-workspace"]` | Select Seven brush and paint across row 1 to verify live awards, exit via `[data-tour="game-tab-features"]` | 6600 | 12 |
| 21 | `quick-game-features-flow` | `Game · Features` | `[data-tour="features-workspace"]` | Click Entry, Credit, and Retrigger nodes in the Free Spins flow graph, then advance to wrap-up | 5000 | 5 |

### Wrap-up card and Welcome / Help alignment

- **Quick Tour wrap-up (`catalog.ts` and `controller.tsx`):**
  - Keep confetti (`<TourConfettiBurst />`), `id: "tour-quick-complete-wrapup"`, `breadcrumb: "Quick tour · Complete"`, and title `Thanks for watching!`.
  - Literal body copy (zero em dashes): `You just spun a verified pool and saw how Emotiona engineers it from exact payout targets, Rust genetic optimization, and 10,000-seed generation to analytics, export readiness, and reel authoring. Jump back into Playtest, explore the sandbox, or head back to Welcome.`
  - Render Quick Tour wrap-up actions in order:
    1. `Playtest this pool` (primary button, calls `onPlaytestSandbox` to keep the sandbox alive and open Final Pool Playtest against the 10,000-seed run).
    2. `Explore sandbox` (secondary button, calls `onKeepSandbox` to dismiss the tour card and remain in the sandbox on `Game`).
    3. `Return to my game` (conditional secondary button when `hasPersonalGame` is true, calls `onEnd`).
    4. `Back to welcome` (quiet when `hasPersonalGame`, secondary otherwise, calls `onReturnToWelcome`).
- **Welcome and `?` Help alignment (`host.tsx` and `workflow-help.tsx`) and mockup supersession:**
  - `docs/plans/welcome-live-tour.md` Slice 1 is marked `in progress` on `origin/main` and is left untouched, while its `.studio-welcome-tour-card` and consolidated `WorkflowHelp` UI are already present on `origin/main` (`c01b8df`).
  - Authorizing Slice 1 of this plan explicitly supersedes **only** the `~3m` duration badges and the 6-stage trail text in `docs/plans/mockups/welcome-live-tour/1.html` per Decisions 1 and 2, while preserving that mockup's layout, CSS, responsive rules, button labels, and body copy verbatim:
    - `host.tsx` `.studio-welcome-tour-meta`: `Live in Studio · ~2m` (replaces `Live in Studio · ~3m`).
    - `host.tsx` `.studio-welcome-tour-stages`: `Playtest › Targets › Optimize › Generate › Analyze › Export › Game` (replaces `Game › Targets › Optimize › Generate › Analyze › Export`; stays hidden at phone widths so `Start live tour` and `Quick start` stay 100% inside `320x640` and Welcome stays no-scroll at `1920x955`).
    - `host.tsx` `.studio-welcome-tour-desc`: kept verbatim from `mockups/welcome-live-tour/1.html` (`Drives a real game across all 6 stages inside Studio. Pause, step back, or take over anytime.`).
    - `workflow-help.tsx` `.studio-help-duration-pill` (both active and inactive states): `Hands-free · ~2m` (replaces `Hands-free · ~3m`).
    - `workflow-help.tsx` `.studio-help-subnote`: kept verbatim from `mockups/welcome-live-tour/1.html` (`Drives all 6 stages inside Studio. Pause or take over anytime.`).

## Slices

### Slice 1: Playtest-first ~2m Live Tour, run handoff, wrap-up CTAs, and Welcome/Help alignment

- **Status:** merged in #377
- **Merge:** on green

The hands-free Live Tour (`launchId: "quick"`) opens on a live Final Pool Playtest, then walks `Targets`, `Optimize`, `Generate`, `Analyze`, `Export`, and five `Game` highlights in 21 steps (`~2m`). Its wrap-up offers `Playtest this pool` and `Explore sandbox`. The Welcome card and `?` Help say `~2m`, and Welcome shows the new stage trail. Standalone tours and `"full"` are unchanged.

Rules:

- Playtest belongs to the stage it was opened for (`openedForStage` in `shell.tsx`) and closes whenever the stage changes, so tour steps never close it themselves. Below 860px the stage pills are hidden and this is the only exit.
- `ensureTourSandboxRun` moves from a run it selected itself to a newer saved run, but never replaces a run the visitor picked. `Analyze`, `Export`, and the wrap-up Playtest therefore read the 10,000-seed run.
- The tour submits at most one 10,000-seed search per draft. `Back` and `Next` reuse a finished or in-flight search, and only a search that reported `generate:failed` may be submitted again by `Retry`. Every state that reports a failure must also offer `Budget & new search`, because `Retry` needs it to reopen the Run console when the Inspector is closed.
- Only Step 1 sets `fallbackOnRunError`: if its run cannot be prepared, Playtest opens on the Natural Draft. `Analyze` and `Export` steps still require a verified run.
- Step 8's `autoPlayMs` matches the 1x discovery replay in `discovery.tsx`, and Step 9 waits before its first click because milestone pauses let the replay end about 1s later. Change them together.
- A step that runs an `Analyze` sample clicks `Run` again when the first request was cancelled (`showSample`), because `Analyze` cancels requests whenever its effects restart.
- `remainingSeconds` on each quick step is the rounded sum of `autoPlayMs` from that step to the end. Every step's choreography must fit inside its own dwell.

## Considered and set aside

- **Opening on `Game · Overview` instead of `Export · Playtest`:** Eliminates the brief Step 1 ephemeral bootstrap call, but weakens the first-5-second hook; user explicitly chose the Playtest cold open (Decision 1).
- **Keeping all 11 existing `Game` steps after `Export` (`~3m`):** Retains redundant double-pass authoring steps across Symbols, Paytable, Paylines, and Features; user chose trimming to 4 to 5 highest-impact highlights at `~2m` (Decision 2).
- **Repeating `Export · Playtest` as a final autoplay step after `Game`:** Redundant with the cold open; replaced with a primary `Playtest this pool` wrap-up CTA so interested visitors jump straight back in on demand (Decision 2).
- **Splitting Welcome/Help `~2m` copy or shell plumbing into a separate second slice:** `host.tsx` is already modified for the `openPlaytest` wrap-up handoff and `"quick"` landing stage, and separating the `~2m` label update would leave Welcome/Help displaying `~3m` and an outdated stage order between PRs. Delivering as one cohesive slice avoids duplicate churn and lets the owner test the entire experience in one preview pass.

## Risks

- **Step 1 cold-open API latency or ephemeral generation failure:** Bootstrapping the deterministic 512/512 ephemeral run on a cold browser session takes ~1 to 2 seconds (`TourStatusCard` shows preparing progress; repeat launches reuse `cachedRun` instantaneously). If ephemeral generation fails due to quota limits or backend outage, `fallbackOnRunError: true` degrades Step 1 to `Natural Draft` Playtest (and a `Skip to Targets` action on index-0 error cards) so the visitor is never stranded.
- **Cold-open 512-seed run masking the 10,000-seed Generate run, or failed/re-entered searches breaking Retry:** Mitigated by idempotent per-draft `preGenerateIds` + `inFlightJobId` state cleared on `generate:failed` / timeout in `quick-tour.ts` and `autoSelectedRunId` promotion in `sandbox-run.ts`, covered by unit tests (`analyze-export-tours.test.tsx`, `stage-tours.test.tsx`) and live-API E2E verification (`studio-tour.spec.ts`).
- **Playtest batching race on `Back` or stuck overlay on `641px` to `860px` viewports:** Mitigated by `openedForStage` tracking in `StudioShell` (preventing same-batch close on `Back` to Step 1 while closing immediately whenever `stage !== openedForStage`), `data-tour="stage-${id}"` on desktop Playtest pills, and unit/E2E coverage across desktop and `320px` mobile.
- **Wrap-up `Playtest this pool` opening Natural Draft instead of Final Pool after `Game` edits:** Mitigated by passing `{ fromStage: tourStage ?? "game", source: "final" }` explicitly to `openPlaytest` after discarding any pending inspector edit, which `resolvePlaytestSource` honors whenever the verified 10,000-seed run has complete pool coverage.
- **Overlap with `docs/plans/welcome-live-tour.md` and `mockups/welcome-live-tour/1.html`:** That plan's Slice 1 is still marked `in progress` on `origin/main` even though its Welcome/Help code has already landed. This plan leaves `docs/plans/welcome-live-tour.md` untouched, preserves `.studio-welcome-tour-desc`, `.studio-help-subnote`, selectors, and `320x640` / `1920x955` fit verbatim, and explicitly documents that authorizing Slice 1 supersedes only the `~3m` badges and 6-stage trail text in `mockups/welcome-live-tour/1.html`.
