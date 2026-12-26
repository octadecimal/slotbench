# Studio Interactive Playtest

**Status:** complete
**Area:** Emotiona

Proposed on Dec 17, 2026 from brainstorming and visual design review (`playtest@1`, approved Dec 17, 2026). All three slices are approved for `Merge: on green` once planned and picked by the build coordinator.

[Planning index](../plans.md) · [Studio 1.x design](../emotiona/studio-design/README.md) · [Studio workspace and integration](studio-shell.md) · [Studio features and round state](studio-features.md) · [Studio analysis](studio-analysis.md) · [Studio Generation live demo dashboard](generation-demo-dashboard.md)

**Goal** Give Studio 1.x designers an impressive, zero-scroll desktop and phone-ready **Interactive Playtest ("Spin it yourself")** workspace reachable from any stage, where they can sit down with a virtual `1×`-unit bankroll, click **Spin** or **Auto-Spin** against either **Natural** game rules or a complete **Final Weighted Pool**, feel real reel pacing, dry spells, near-misses, Free Spins, and Grid Effects cascades, watch their live session distribution converge onto expected gold markers, and inspect any spin's exact deterministic `seeded-v1` event trace—without ever touching generation evidence or pool weights.

## Why

Studio 1.x already lets designers paint manual test grids, step through single-seed traces in [FeatureTest](../../apps/emotiona/studio/src/editor/feature-test.tsx) and [RoundPlayer](../../apps/emotiona/studio/src/round-player/player.tsx), and inspect simulated bankroll curves in [Analyze → Sessions](../../apps/emotiona/studio/src/analysis/sampling-view.tsx). However, designers cannot sit down and interactively spin their own game before exporting to feel cadence, variance, dry spells, near-miss tension, and bonus frequency—nor compare how their **Natural** rules feel versus a fitted **Final Weighted Pool**.

Meanwhile, Studio's live-demo showcase standard (established by Optimize convergence and the [Generate live demo cockpit](generation-demo-dashboard.md)) demonstrates real Rust math with immediate visual craft, crisp dark/mint/gold/lavender aesthetics, and strict mathematical honesty.

## Decisions

1. **Dedicated header-level Playtest workspace with stage shortcuts (Dec 17, 2026):** Mount Interactive Playtest as a full-canvas workspace view reachable from the Studio header bar from any stage (preserving the canonical 6-stage pipeline `Game → Targets → Optimize → Generate → Analyze → Export` and the 6-tab phone bottom toolbar). Returning via `← Back to <Stage>` preserves the active stage's `<Activity>` state. Add contextual shortcuts from `Game`, `Generate`, `Analyze → Sessions`, and `Export`.
2. **Context-smart `Natural | Final Pool` source model with divergence & coverage guardrails (Dec 17, 2026):**
   - Opening Playtest from `Game`, `Targets`, or `Optimize` defaults to **Natural (Current Draft)**; opening from `Generate`, `Analyze`, or `Export` with a complete retained run defaults to **Final Pool (Selected Run)** (falling back to **Natural** with a clear notice if no run exists or the pool is provisional).
   - When the current draft's `mathHash` matches the selected run, show a clean 2-pill switch (`Natural` | `Final Pool`). Only when the draft diverges from the selected run does a third pill (`Frozen Run · Natural`) appear alongside a divergence notice, enabling apples-to-apples Natural-vs-Final comparison on the frozen run while still letting designers spin their edited draft.
   - Final Pool playtest requires complete probability coverage (`missing_probability == 0`); provisional pools keep **Final Pool** disabled with the exact missing percentage and a shortcut back to `Generate` (never silently renormalizing).
   - Switching source, switching runs, or changing draft math always starts a fresh playtest session (resetting spin index, bankroll, and realized telemetry so mixed distributions never blend on one curve).
3. **Tactile math-cabinet pacing, automatic feature choreography, and Auto-Spin stop conditions (Dec 17, 2026):**
   - Drive every visual frame strictly from deterministic `seeded-v1` events with staggered left-to-right reel column settle (`1×`, `2×`, `Turbo`), glowing SVG payline traces over Studio's vector symbol glyphs, subtle 2-scatter near-miss anticipation halo, and automatic playback choreography for **Free Spins** (sub-spins, multiplier progression, retriggers, hard-cap notices) and **Grid Effects** (mystery reveals, cascades, respins, held/sticky cell locks) with **Skip** controls.
   - Provide **Spin** (`1×`, Spacebar; clicking mid-spin snaps to settled result) and **Auto-Spin** (`10 / 25 / 50` or `Stop`) with toggleable stop conditions (**Stop on Feature** enabled by default, **Stop ≥ threshold**, and **Stop at 0× balance**).
   - Offer opt-in subtle Web Audio chimes (off by default, unlocked on user click) and instant settle with zero blocking animations under `prefers-reduced-motion: reduce`.
4. **Approved visual specification and live-demo feel (Dec 17, 2026):** Match the approved `playtest@1` study (`docs/plans/mockups/studio-playtest/2.html` and `3.html`) across desktop (`<= 800px` zero-scroll cockpit at `1280×800`), compact (`728px`), and phone (`390px`, `>= 44px` touch targets, full-width `46px` thumb Spin button, 3-column Auto grid). Include `1×`-unit virtual bankroll (`50× / 100× / 250× / 500×`), clickable Cumulative Net SVG trajectory with drawdown and purple/gold feature/big-win dots, 4-KPI Feel Deck (Realized RTP vs Expected, unambiguous Hit `>0×` & Profit `>1×`, Dry Spell `<1×`, Bonus Cadence), live **Observed vs. Expected mix** convergence bars with gold expected markers, clickable Recent Spins heat ribbon, and an in-rail `seeded-v1` Spin Event Inspector (`RoundPlayer` integration).

## Proposed architecture and shared contracts

- **Strict evidence isolation & deterministic seeding (`emotiona-playtest-v1`):**
  - Derive each paid spin's seed via SHA-256 domain separation: `SHA-256("emotiona-playtest-v1\0" || session_seed[32] || spin_index_be_u32)`. This is disjoint from generation discovery seeds and `emotiona-analysis-sampling-v1`.
  - Playtest endpoints are strictly read-only with respect to generation jobs, checkpoints, discovery evidence, and pool weights. Session history or virtual bankroll never influences future spin probabilities.
- **Backend HTTP endpoints (Slice 1):**
  - `POST /api/studio/playtest/natural` (live draft): accepts `{ draft, sessionSeed, startIndex, count, rules }` (`1 <= count <= 25`, `stepLimit <= 4096`), resolves the draft via `resolve_lines`, runs `play_resolved_round_bounded` for `startIndex..startIndex + count` under `state.run_limit` and `MAX_RESPONSE_BYTES`, and returns `{ version: 1, source: "natural-draft", snapshotId, sessionSeed, startIndex, rounds: [{ index, seedTag, round, featureEntries }] }` with `Cache-Control: private, no-store`.
  - `POST /api/generation/jobs/{id}/playtest` (authorized, digest-bound retained run): accepts `{ owner, inputDigest, resultDigest, source: "natural" | "final", sessionSeed, startIndex, count }` (`1 <= count <= 25`), verifies account ownership and `confirm_analysis_artifacts`, and:
    - for `source: "natural"`, executes `play_resolved_round_bounded` against the run's frozen snapshot;
    - for `source: "final"`, builds the verified `Pool`, rejects incomplete coverage (`!pool.missing_probability().is_zero()`) with `SampleUnavailable`, draws each spin via `run.sample(&pool, spin_seed)`, and replays its full `GeneratedRound` via `run.replay_bounded`—returning `{ version: 1, source, inputDigest, resultDigest, sessionSeed, startIndex, rounds: [{ index, seedTag, round, featureEntries, poolOutcome?: { ordinal, payout, bucketProbability } }] }`.
  - Enforce aggregate event/response byte caps per batch (returning clear `422` errors if a round exceeds step, grid-repeat, or ledger limits).
- **Frontend Studio integration (Slices 2 & 3):**
  - Add an `apps/studio/src/playtest/` module (`client.ts`, `session.ts`, `cabinet.tsx`, `telemetry.tsx`, `inspector.tsx`, `playtest-view.tsx`, `playtest.css`).
  - Extend [StudioShell](../../apps/emotiona/studio/src/studio/shell.tsx) and [EditorProps](../../apps/emotiona/studio/src/model/registry.ts) with an optional Playtest workspace toggle (`▶ Playtest` in the header bar; `openPlaytest(options)` passed to stage editors) that hides the active stage inside `<Activity mode="hidden">` while Playtest is open so editor state and scroll position survive round-trips cleanly.
  - Decode every returned round through existing `readPlayback` / `readSeededRound` boundary validators in [apps/studio/src/round-player/source.ts](../../apps/emotiona/studio/src/round-player/source.ts), checking `snapshotId === mathHash` for live drafts and `inputDigest` / `resultDigest` for retained runs.
  - Support small lookahead batching (e.g. fetching 1 round for manual Spin or up to 10 rounds at a time during Auto-Spin) with `AbortController` cancellation on Stop, Reset, Source switch, or Exit so in-flight responses from a superseded session can never commit.

## Slices

All three slices form a clean serial chain (Slice 1 backend contracts → Slice 2 Playtest workspace & Live Math Cabinet → Slice 3 Bankroll telemetry, Live Mix Convergence, Spin Inspector & phone E2E).

### Slice 1: Deterministic Playtest backend endpoints and Studio contracts

- **Status:** merged in #293
- **Merge:** on green
- **Depends on:** studio-analysis/2, studio-features/4

Added deterministic playtest HTTP endpoints (`POST /api/studio/playtest/natural` and `POST /api/generation/jobs/{id}/playtest`) using `emotiona-playtest-v1` SHA-256 per-spin seed derivation and a strict TypeScript client/boundary decoder in `apps/studio/src/playtest/client.ts`. Verified with Rust unit/integration tests and Studio Vitest unit tests covering reproducibility, domain separation, Free Spins/Grid Effects/maximum-return policies, incomplete-pool rejection, authorization/digest guards, and read-only generation store invariance.

Rules:

- Derive every paid playtest spin seed as `SHA-256("emotiona-playtest-v1\0" || session_seed[32] || spin_index_be_u32)` and format `seedTag` as the 8-character lowercase hex prefix of the derived spin seed; never reuse discovery or `emotiona-analysis-sampling-v1` seeds.
- Keep playtest requests batched to `1..=25` spins (`startIndex + count - 1 <= u32::MAX`, `stepLimit <= 4096`) and strictly read-only against generation jobs, checkpoints, discovery evidence, and pool weights, returning `Cache-Control: private, no-store` and `422` errors when step, grid-repeat, ledger/response byte caps, or Final Pool coverage (`missing_probability != 0`) fail.
- Call playtest endpoints through `apps/studio/src/playtest/client.ts` (`fetchNaturalPlaytest`, `fetchJobPlaytest`) with an `AbortSignal`, verifying `snapshotId === mathHash` for live drafts, `inputDigest` / `resultDigest` and signed-in `owner` for retained runs, and decoding every returned round through `readPlayback({ protocol: "seeded-v1", ... })`.

### Slice 2: Playtest workspace shell, Live Math Cabinet, and feature choreography

- **Status:** merged in #296
- **Merge:** on green
- **Depends on:** Slice 1, generation-demo-dashboard/4

Added the header-level Interactive Playtest workspace (`StudioShell` `▶ Playtest` trigger and `openPlaytest` shortcuts from `Game`, `Generate`, `Analyze → Sessions`, and `Export`) with `<Activity mode="hidden">` stage preservation, context-smart `Natural | Final Pool` (+ conditional `Frozen Run · Natural`) source switching with coverage and divergence guardrails, and the illuminated 5×3 Live Math Cabinet with deterministic `seeded-v1` Free Spins/Grid Effects choreography, Auto-Spin lookahead batching, stop conditions, opt-in Web Audio chimes, and reduced-motion settlement. Verified with Vitest unit tests (`cabinet.test.tsx`, `shell.test.tsx`), Playwright Studio flow specs (`studio-shell.spec.ts`), and desktop (`1280×800`, zero-scroll), compact (`728px`), and phone (`390px`, `>= 44px` touch targets) mockup parity checks.

Rules:

- Scope Playtest shell compaction and chrome overrides via `data-workspace="playtest"` (never `:has(...)`) and keep visited stages mounted inside `<Activity mode="hidden">` so returning via `← Back to <Stage>` preserves editor state and scroll position while preserving the 6-stage desktop nav and 6-tab phone bottom toolbar.
- Enforce context-smart source defaults (`Natural` from `Game`/`Targets`/`Optimize`, `Final Pool` from `Generate`/`Analyze`/`Export` only when `missingKeys === 0 && missingProbability === 0`), show `Frozen Run · Natural` only when live draft `mathHash` diverges from the selected run, never renormalize provisional pools, and reset session state with `AbortController` cancellation on any source, run, draft math, or seed change.
- Drive all cabinet frames, paylines, near-miss halos, Free Spins sub-spins, and Grid Effects transformations strictly from deterministic `seeded-v1` events returned by `apps/studio/src/playtest/client.ts`, keeping Auto-Spin batched to `<= 10` spins per request and exposing `PlaytestSessionSnapshot` + `renderRightRail` from `PlaytestView` for Slice 3's telemetry and Spin Inspector rail.

### Slice 3: Virtual bankroll, Session Feel telemetry, live mix convergence, Spin Inspector, and phone E2E

- **Status:** merged in #301
- **Merge:** on green
- **Depends on:** Slice 2

Added exact `bigint` micro-unit bankroll/drawdown/streak telemetry (`apps/studio/src/playtest/session.ts`), the Session Feel right rail (`telemetry.tsx`) with clickable Cumulative Net SVG trajectory, 4-KPI Feel Deck, 5-band Observed-vs-Expected convergence bars, and Recent Spins heat ribbon, and the in-rail `seeded-v1` Spin Event Inspector (`inspector.tsx`) reusing `RoundPlayer` projection semantics. Verified with Vitest unit/component tests (`session.test.ts`, `telemetry.test.tsx`), Playwright E2E coverage across desktop and narrow-phone (`apps/studio/e2e/studio-playtest.spec.ts`), full `corepack pnpm check`, and desktop (`1280×800`, zero-scroll), compact (`728px`), and phone (`390px`, `>= 44px` touch targets, `46px` Spin button) mockup parity checks.

Rules:

- Compute all Playtest bankroll, net return, peak-to-trough max drawdown, and cumulative curve arithmetic in exact `bigint` micro-units (`1_000_000n = 1×`) inside `apps/studio/src/playtest/session.ts`, classifying rounds unambiguously as Hit (`>0×`), Profit (`>1×`), Break-even (`=1×`), Partial (`0–1×`), and Dry (`<1×`) while allowing continuous negative net tracking unless `Stop at 0× balance` is checked.
- Drive Observed-vs-Expected convergence bands from the active game's target payout ranges (collapsed to at most 5 contiguous bands covering `[0n, ∞)`) and show gold Expected markers only from verified Final Pool `GenerationReport` weights or enumerated `/api/generation/jobs/{id}/analysis` Natural evidence—never fabricate Natural expected estimates when unavailable.
- Keep Session Feel and Spin Inspector inside the single right-rail switcher (`Session | Inspect Spin`) bounded to zero outer scroll at `1280×800`, projecting selected `seeded-v1` event frames, variable scopes, pool bucket provenance, and maximum-return policy through `apps/studio/src/round-player/frame.ts`.

## Risks

- **Server worker-slot contention during rapid Auto-Spin:** Auto-Spin fetches small deterministic batches (up to 10 spins per request, server cap 25) instead of hammering `/api` per frame, and cancels in-flight fetches immediately via `AbortController` on Stop, Reset, or source change.
- **Oversized Free Spins or cascade traces:** Bounded by existing `stepLimit: 4096`, grid-repeat limits, and `MAX_RESPONSE_BYTES`; batch endpoints return clear `422` errors without corrupting prior settled spins in the session.
- **Stale draft / run mismatch:** Every live-draft response verifies `snapshotId === mathHash` and every run-bound response verifies `inputDigest`, `resultDigest`, and account owner; editing the draft automatically invalidates any stale live-draft session before the next spin.
