# Emotiona Studio

**Status:** complete
**Area:** Emotiona

All 18 Studio slices have merged. The [saved games plan](saved-games.md) covers persistence added after the original in-memory workflow.

[Planning index](../plans.md) · [Design packet](../emotiona/solar-ridge/README.md) · [Product specification](../emotiona/solar-ridge/product.md) · [Visual and interaction guide](../emotiona/solar-ridge/style-guide.md) · [Reference runs](../emotiona/solar-ridge/reference/runs.json)

**Goal** A viewer can create a game, explain why a draw budget falls short, test a change in generator odds, and reproduce the resulting pool from a file.

## Why

The Solar Ridge study retains 94,558 of the requested 100,000 seeds at a 110,000-draw budget. It fills the same quotas at that budget after changing the generator odds. The plan starts with exact Rust results, then gives viewers a way to see, inspect, replay, and explain the difference.

## Decisions

1. The first visit opens on Welcome, with a blank personal game path, the labeled Solar Ridge example, and the isolated Midnight Valley guided tour. The product specification governs conflicting preview copy. Confirmed 2026-12-14.
2. The initial demo uses synthetic slot math and original Emotiona replay files. It excludes wagering, reel gameplay, certification claims, and Bloom compatibility. Confirmed 2026-12-14.
3. Nx and the existing Cargo workspace organize the repository, with pnpm through Corepack and explicit Cargo targets. Rust owns the backend. The frontend uses React 19, Tailwind CSS, shadcn/ui, Radix, Hookstate, TanStack Router, and React Joyride. Confirmed 2026-12-14.
4. Frontend code and tests use strict TypeScript, type-aware linting, and validation at trust boundaries. Feature worktrees start isolated demos with separate ports and synthetic data. Confirmed 2026-12-14.
5. Plan independent work in parallel while preserving the running Rust baseline. Confirmed 2026-12-14.
6. Studio uses Vite, Vitest and Playwright. Sessions live in memory and reset on reload. Defer the chart rendering choice to Playback. Confirmed 2026-12-14.
7. Run a stateless Rust service with Axum and Tokio. Keep game sessions in the browser and use the same origin for Studio and its API. Confirmed 2026-12-14.
8. Use JSON over `POST /api/v1/plan` and `POST /api/v1/runs`. Accept targets, quota mode and counts when fixed, seed, pool size, draw budget and cumulative thresholds. Return planning values and, for runs, exact counts and half-stake totals, metrics, checks, ordered retained IDs, one bucket index per draw and fill positions. Preserve full floating-point precision and encode draw estimates as decimal strings. Reject unsupported versions. Limit pool size and budget to 500,000 each, request bodies to 64 KiB and responses to 8 MiB. A shortage is a valid result, including when the budget is smaller than the pool. Confirmed 2026-12-14.
9. Use accessible HTML controls and SVG Playback charts. Bound the number of plotted points while preserving every draw for exact seeking on desktop and phone. Canvas may be explored later for dense traces. Confirmed 2026-12-14.
10. Keep one run picker entry and a stable session run ID through edits. Preserve the original result and send an ordered list of retained and replacement seed ID pairs. Rust validates each pair against the current selection in sequence. The discarded seed must belong to the same bucket and replaces the retained seed in its exact shuffled position. Show **Edited** while swaps remain and label Playback as pre-swap. The result fingerprint includes the ordered swaps. Undo removes the last pair and restores the prior ordering and fingerprint. Confirmed 2026-12-14.
11. Export pools and diagnostics as versioned Emotiona JSON. Require exact supported schema and engine versions. Use SHA-256 over canonical generation inputs and ordered swaps. Rust regenerates the result and verifies the fingerprint, ordered IDs and checks before accepting it. Reject mismatches without changing the active game. Confirmed 2026-12-14.
12. Open a valid file from another game read-only in isolation. Returning restores the unchanged active game. Match game IDs independently of titles and keep foreign runs out of active comparisons. Confirmed 2026-12-14.
13. When a viewer chooses Optimize on an edited run, offer **Use original run for search**. Wait for explicit selection, search from the original inputs and generate a separate variant without swaps. Keep the edited run intact. Confirmed 2026-12-14.

The [original design proposal](../emotiona/solar-ridge/implementation-plan.md) records possible module and interface shapes. The confirmed decisions above govern implementation.

- Only `POST /api/v1/replay` accepts a JSON file up to 8 MiB. Keep the 64 KiB request limit for other v1 operations, including export, and the 8 MiB response limit for all operations. [#46](https://github.com/octadecimal/emotiona/pull/46)

## Parallel work

Slice numbers are stable references. Start work when the listed prerequisites have merged, the user has resolved any gate in a reviewed plan change, and the slice has been picked. The order a viewer uses the product does not determine build order.

| Work that can overlap | What lets it start | Where it comes together |
| --- | --- | --- |
| Rust baseline (1), Welcome (10), service examples (11) | Independent roots. Only 11 needs a contract decision. | Service (2) uses 1 and 11. Welcome needs neither. |
| Search (12), comparison (13), service (2) | The core from 1. Only 2 also needs 11 and a framework choice. | Optimize (7) consumes 12 and Compare (8) consumes 13. |
| Overview (4), Playback (14), targets and client (15) | Welcome provides the shell. Only 15 needs 11. Resolve chart rendering in 14 before selecting a shared chart library. | Live generation (3) joins 2, 14 and 15. Recovery (16) connects 3 and 4. |
| Inspection (5), recovery (16), odds experiment (7) | Each uses live runs from 3 plus its own listed inputs and decisions. | Replay (6) uses swaps. Compare (8) uses variants. Edited-run search (17) joins 5 and 7. Tour (9) exercises the integrated paths. |

Slice 10 initializes frontend manifests, the lockfile, routing, theme and session boundary. Slice 2 initializes service registration. Keep feature modules and tests separate. Slice 14 owns any approved Playback dependency and lockfile update. Slice 15 uses the existing tooling. Slice 4 ships its own accessible HTML and SVG renderer for Slice 16 to reuse.

When ready branches overlap in a manifest, lockfile, Rust module list, service registry or route table, merge those PRs in this priority order, skipping absent or blocked branches: 1, 10, 11, 2, 12, 13, 4, 14, 15, 3, 5, 7, 16, 6, 8, 17, 9. This breaks ties between eligible PRs without holding up unrelated work. After each overlapping merge, verify the combined registrations and rerun affected checks. Each PR edits only its own slice section.

Use [reference runs](../emotiona/solar-ridge/reference/runs.json) for summary values. They contain shuffled prefixes, not complete histories. Use small, explicit test histories with known order for chart and cursor behavior. Keep fixtures out of production paths. Never synthesize missing draws from totals. Live acceptance uses Rust results. Apply decisions 3, 4 and 6 throughout.

## Slices

### Slice 1: Deterministic Rust baseline

- **Status:** merged in #8
- **Merge:** after testing

`emotiona-core` now plans quotas, estimates supply and evaluates seeded draws. Its tests reproduce all three [reference runs](../emotiona/solar-ridge/reference/runs.json), including the 5,442-seed shortfall and the changed generator’s fill at draw 101,960.

Rules:

- Use the fitted profile for the volatility target even when quotas are fixed.
- Keep the earliest qualifying seeds, shuffle them deterministically and count every draw in the budget. A short run has no last fill.
- Compute candidate and retained metrics with their own counts. Leave rates unavailable for empty denominators and evaluate all five checks before display rounding.

### Slice 2: Serve plans and runs

- **Status:** merged in #22
- **Depends on:** Slice 1, Slice 11
- **Merge:** on green

`emotiona-api` serves the [v1 contract](../emotiona/solar-ridge/service/README.md) at `POST /api/v1/plan` and `POST /api/v1/runs`. The stateless service binds to `EMOTIONA_ADDR`, defaults to `127.0.0.1:8080` and rejects invalid addresses.

Rules:

- Keep calculations in `emotiona-core`. Collect `drawBuckets` in the evaluation loop, including discards after the final fill. Use `shuffledSeeds` for sampling.
- Validate inputs and encode results at the service boundary. Run simulations off the async runtime workers and return JSON errors for unknown API routes.
- Treat a shortage as a successful response. Compute deficits from planned and retained counts. When the budget is smaller than the pool, offer to raise the budget or reduce the pool.

### Slice 3: Welcome through Playback

- **Status:** merged in #26
- **Depends on:** Slice 2, Slice 14, Slice 15
- **Merge:** on green

Personal games and the Solar Ridge example open editable Targets. Generate sends the submitted settings to the live service and opens Playback. The run picker keeps earlier runs available until the game is replaced or the page reloads.

Rules:

- Keep each submitted spec and validated result together under a unique run ID. Use the saved study thresholds for the original generator.
- Pass the selected run ID and zero-based bucket index to `openBucket`, and the source run ID to `startExperiment`. Hide unregistered actions and omit experiments when the budget is below the pool size.
- Reopen Targets with the submitted settings and the short run’s missing count and bucket deficits. Preserve the run when generating another.
- On HTTP 503 `service_busy`, keep the inputs and offer a manual retry. Never resubmit automatically.

### Slice 4: Explain results and shortfalls

- **Status:** merged in #19
- **Depends on:** Slice 10
- **Merge:** on green

The isolated [Overview preview](../../apps/emotiona/studio/overview.html) compares candidates and retained outcomes, explains RTP contribution and convergence, and lists missing seeds by payout range. The tight run shows 5,442 missing across seven buckets.

Rules:

- Divide each share by its own population. Show the fraction kept within each bucket separately and mark empty denominators unavailable.
- Plot candidates in draw order and retained seeds in shuffled sampling order. Supply the run’s history and unrounded check verdicts from the host.
- Chart and row selections carry the same run and bucket IDs. When the budget is below the pool size, explain the limit of one seed per draw and offer budget and pool edits.

### Slice 5: Inspect, swap, and undo

- **Status:** merged in #39
- **Depends on:** Slice 3
- **Merge:** on green

Open Buckets from an Overview bar, a data row or Playback. Filter candidates, find seeds across payout ranges and replay the original draw. In the initial run, seed 50,430 pays 150× at draw 2,140.

Rules:

- Keep inspection state, the original result and ordered swaps with one session run ID. Reject stale bucket actions and responses. Show Edited and label Playback as pre-swap while swaps remain.
- Send the original spec and complete swap list to `POST /api/v1/swaps`. Reuse `emotiona_core::swaps::apply_swaps` for validation and the canonical SHA-256 fingerprint. A same-bucket replacement takes the retained seed’s shuffled slot.
- Undo removes the last pair. An empty list restores the original order and fingerprint. Keep edited runs out of search until Slice 17.

### Slice 6: Check, export, and replay

- **Status:** merged in #46
- **Depends on:** Slice 5
- **Merge:** on green

Checks shows each observed value, target, tolerance and verdict. Save a passing pool or a diagnostic as [Emotiona JSON](../emotiona/solar-ridge/service/README.md#export-and-replay) and reopen it from Checks or Welcome.

Rules:

- Only `POST /api/v1/replay` accepts a JSON file up to 8 MiB. Keep the 64 KiB request limit for other v1 operations, including export, and the 8 MiB response limit for all operations.
- Regenerate the original run in Rust, apply swaps in order and verify both versions, the fingerprint, file type, checks and exact sampling order before opening a file. Keep game metadata and session run IDs outside the fingerprint.
- Match games by lowercase UUIDv4. Give same-game imports a fresh run ID. Keep other games read-only and out of comparisons. Preserve the active workspace on return, cancellation or error.

### Slice 7: Test changed odds

- **Status:** merged in #35
- **Depends on:** Slice 3, Slice 12
- **Merge:** on green

Studio shows the estimated draws and payout odds for each generation returned by [the search service](../emotiona/solar-ridge/service/README.md#search-response). Viewers can pause, select a generation and generate a separate run to measure actual fill.

Rules:

- Offer `startExperiment(sourceRunId)` only for the selected unedited run when its budget covers the pool. Slice 17 handles the choice to use an edited run’s original inputs.
- Send only the generation inputs to `POST /api/v1/search`. Freeze the source plan’s quota counts and change only the thresholds for the variant. Use the saved generation 32 thresholds for the reference study.
- Keep the original run and store its `sourceRunId` on the variant for comparison. Measure fill by evaluating the full budget.

### Slice 8: Compare actual runs

- **Status:** merged in #48
- **Depends on:** Slice 7, Slice 13
- **Merge:** on green

Compare shows what changed between two runs in the same game. The Solar Ridge variant fills at draw 101,960 while its source falls 5,442 seeds short. They share 92,217 of the variant’s 100,000 retained seeds.

Rules:

- Default only to a variant’s same-game `sourceRunId`. When the source is missing, wait for the viewer to select another run from that game. Same-game imports get a new local ID and no source. Keep foreign replays outside the workspace.
- Send each run’s game ID, original inputs and complete ordered swaps to [`POST /api/v1/compare`](../emotiona/solar-ridge/service/README.md#compare). Check that the IDs match before evaluating either run.
- Subtract the baseline from the active run before rounding. Keep estimates separate from observed fill and measure each bucket against its own quota. Divide shared IDs by the active run’s retained count after edits, leaving the percentage unavailable for an empty selection.

### Slice 9: Finish the isolated guided tour

- **Status:** merged in #72
- **Depends on:** Slice 6, Slice 8, Slice 16, Slice 17
- **Merge:** on green

Start the [guided tour](../../apps/emotiona/studio/src/tour/Guide.tsx) from Welcome or a workspace. Thirteen stops follow Midnight Valley from the planned payout mix through seed inspection, the 5,442-seed shortfall and the changed generator’s fill at draw 101,960.

Rules:

- Give the sample a separate game ID and workspace. Keep the original workspace mounted and inactive. Skip, Escape and Return to studio restore focus, scroll and paused activity.
- Use the live controls and reference inputs. Reuse runs and the search result on Back. Keep the planned-mix exercise within stop 2 and preserve the `tune-100-plus-odds` trigger.
- Pan only between guided views and mount just the destination. Start chart motion when the tooltip is ready. Use instant navigation and static milestones with reduced motion.
- Finish keeps the sample open for inspection, explicit export and replay. Explain when the sample clears and remind members to export before returning. Never start a download automatically.

### Slice 10: Welcome and session foundation

- **Status:** merged in #12
- **Merge:** on green

Studio opens on Welcome and offers a named personal game or the labeled Solar Ridge example. The Nx project includes the workspace frame, strict frontend checks, isolated component tests and desktop and phone browser journeys.

Rules:

- Use the session game ID for identity and the game kind for example labels. Names can repeat.
- Keep one active game in memory. Explain the reload reset on Welcome and confirm before discarding personal work. Canceling a replacement keeps the current game.
- Return focus to the invoking control on cancel and to the new heading on navigation. Show actions only when their destination is available.

### Slice 11: Define service examples and validation rules

- **Status:** merged in #20
- **Merge:** on green

The [v1 service contract](../emotiona/solar-ridge/service/README.md) defines the planning and generation requests, responses and recoverable errors. Its validator checks the [HTTP examples](../emotiona/solar-ridge/service/examples.json) and [study summaries](../emotiona/solar-ridge/service/study.json) against the schema and reference vectors.

Rules:

- Use the shared examples in both handler and client tests. Keep game identity in the browser.
- Preserve the saved cumulative thresholds, exact half-stake totals and decimal-string draw estimates.
- Record a zero-based bucket for every draw. Fill positions start at one. Zero and unfilled quotas have no fill event. A shortage returns HTTP 200 with `lastFillAt` set to `null`.

### Slice 12: Search generator odds in Rust

- **Status:** merged in #11
- **Depends on:** Slice 1
- **Merge:** on green

`emotiona-core` now reports the best generator odds at each generation from 0 through 32, alongside the theoretical optimum for odds proportional to quotas. For Solar Ridge, generation 32 estimates 100,348 draws and a separate run fills the pool at draw 101,960.

Rules:

- Keep the source quotas, targets, pool size, seed and budget fixed. Reject budgets smaller than the pool.
- Derive the starting odds from adjacent thresholds. Rank by unrounded score and preserve insertion order on ties.
- Replay the selected thresholds in a separate run to measure actual fill. An estimate alone cannot establish that the pool fills.

### Slice 13: Compare completed calculations in Rust

- **Status:** merged in #10
- **Depends on:** Slice 1
- **Merge:** on green

`emotiona_core::comparison::compare` compares two evaluated runs, including incomplete pools. The saved variant and tight run share 92,217 retained seeds, and the variant’s candidate RTP is 34.71 percentage points higher.

Rules:

- Check game identity in the caller. Pass the active run first and subtract the baseline before rounding.
- Measure each bucket’s surplus or deficit against its own run’s quota. Keep the estimate separate from the observed fill, which is absent for a short run.
- Divide shared retained IDs by the active run’s retained count. Leave the percentage unavailable when that count is zero.

### Slice 14: Playback controls and draw history

- **Status:** merged in #21
- **Depends on:** Slice 10
- **Merge:** on green

The isolated Playback view reconstructs selection in draw order. Viewers can pause, change speed, seek to an exact draw, step through quota milestones or skip to the budget. The chart and data tables show what was known at the selected draw.

Rules:

- Key `Playback` by run ID. Pass a stable, validated `PlaybackRun` with the pre-swap `drawBuckets` as `bucketIndices`, quotas, payouts, starting seed and target RTP in percent.
- Sample only the SVG trace. Keep every draw available for seeking, including discards after the final fill. Moving the cursor leaves the run unchanged.
- Reveal a shortage at the budget. Supply `onRecover` to open targets with the missing count and per-bucket deficits.

### Slice 15: Targets and validated service client

- **Status:** merged in #23
- **Depends on:** Slice 10, Slice 11
- **Merge:** on green

The Targets sheet previews the planned payout mix, keep fraction, limiting bucket and estimated draws for fitted or explicit quotas. The typed client validates [v1 service](../emotiona/solar-ridge/service/README.md) responses and passes the submitted inputs and validated run to the host.

Rules:

- Supply the session game, initial inputs and a transport that posts the serialized JSON with the supplied abort signal. Keep recorded examples in tests and the isolated preview.
- Invalidate pending plans and runs on edits or game changes. Accept a generated run only when its plan matches the displayed plan.
- Require explicit counts to total the pool size. Allow a smaller draw budget and explain why each draw can supply at most one seed.

### Slice 16: Live Overview and recovery

- **Status:** merged in #33
- **Depends on:** Slice 3, Slice 4
- **Merge:** on green

Generate opens Playback. Overview shows the selected run’s live results and offers an editable 110,000-draw budget after the successful 500,000-draw run with a 100,000-seed pool. Earlier runs remain available in the picker.

Rules:

- Use `drawBuckets` for candidate order and look up each `shuffledSeeds` entry at its offset from the starting seed for retained sampling order. Preserve the service’s check verdicts and actual fill position.
- Send chart and row selections to `openBucket` with the selected run ID and zero-based bucket index. Offer `startExperiment` with the short run ID only when registered and the budget can cover the pool.
- Reopen Targets with the short run’s settings and deficits. Focus the requested budget or pool field and keep the original run intact.

### Slice 17: Connect edited runs to search

- **Status:** merged in #45
- **Depends on:** Slice 5, Slice 7
- **Merge:** on green

From Playback or a short run’s Overview, viewers can start an experiment without undoing their seed swaps. Cancel or Escape returns focus to the action and leaves the edited run selected.

Rules:

- Hide experiments below the pool size. For an edited run, wait for **Use original run for search** before starting search or calling `startExperiment`.
- Send only the original generation inputs with the source plan’s fixed quotas to `POST /api/v1/search`. Rust rejects swaps in search requests.
- Preserve the edited selection and link the separate variant to its source with `sourceRunId`. Start the variant with no swaps. The tight run’s 48,293 ↔ 138,402 pair is invalid under generation 32 odds.

### Slice 18: Align the original probability table with the study

- **Status:** merged in #67
- **Merge:** on green

The [original probability table](../emotiona/solar-ridge/product.md#reference-run-for-acceptance) now matches all nine buckets in both the initial and tight runs. The probabilities for 10–20×, 20–50× and 50–100× are 0.90%, 0.36% and 0.11%, respectively.

Rules:

- Derive each original probability by subtracting the previous cumulative threshold from the current one in the [reference runs](../emotiona/solar-ridge/reference/runs.json), starting at zero. Check each bucket individually because errors can cancel out in the total.

## Delivery

Build each authorized slice from the protected default branch and run the relevant tests for that slice. For UI changes, exercise the affected browser journeys and verify the feature-worktree preview with synthetic data before handoff. Use the product specification and the three screenshots for observable acceptance, with the product specification governing older labels. Hosting, authentication, deployment, Hybrid, and optional zoom are outside this implementation plan.
