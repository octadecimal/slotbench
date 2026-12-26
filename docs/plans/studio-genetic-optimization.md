# Studio Genetic Optimization & Evolution Cockpit

**Status:** complete
**Area:** Emotiona

Proposed and approved on Dec 17, 2026 (revised after adversarial Rust-probe & architecture review) to add a deterministic, holdout-verified Genetic Algorithm (`lines-optimizer-v2`) and a zero-scroll Optimize Evolution Cockpit to Studio 1.x—building on [Studio game optimization](studio-optimize.md) and matching the visual craft and live-demo choreography of [Studio Generation live demo dashboard](generation-demo-dashboard.md).

[Planning index](../plans.md) · [Studio game optimization](studio-optimize.md) · [Studio Generation live demo dashboard](generation-demo-dashboard.md) · [Studio 1.x interactive guided tour](studio-tour.md)

**Goal** Add a deterministic, multi-gene Rust Genetic Algorithm with independent holdout verification (`lines-optimizer-v2`), live generation streaming via permit-free `/progress?since=<gen>`, and a zero-scroll desktop Optimize Evolution Cockpit (`<= 800px` at `1280×800`, `<= 900px` at `1440×900`) showcasing real population convergence on a 2D Swarm (`RTP × Hit Rate`), Generation Fitness Ribbon, Live Mutating Champion Genome Strip, Holdout-Verified Top Champions Leaderboard, and active `Tuning | Candidate` right-rail console.

## Why

1. **Breadth-first search stalls on multi-parameter games:** In `crates/emotiona-contract/src/optimization/parameters.rs`, `Parameters::points` walks the lattice in increasing L1 distance (`MAX_ITERATIONS = 128`). With 6–12 unlocked awards or reel counts, BFS burns its entire budget 1–2 steps from baseline and cannot discover coordinated multi-parameter tradeoffs.
2. **Feature games are siloed into single-parameter tweaks:** Because `CyclicMath` only reads unwrapped cyclic Lines tuples, Free Spins drafts fall back to `variants.rs`, which tunes only **one** cell weight or up to 63 static client-submitted strip patches. `Orchard Free Spins` cannot co-evolve its base reel counts, paytable awards, and Free Spins symbol weights together—and `fit-settings.ts` currently blocks paytable fitting on `Orchard Free Spins` because its scatter (`star`) pays less per line than `bell`.
3. **Small shared samples overfit variance without holdout verification:** A live Rust probe on `Orchard Free Spins` (payout SD `2.58×`) confirmed that optimizing on `64` shared rounds has `±32pp` RTP standard error and produced winners worse than baseline on 6 of 8 seeds when re-scored on 100,000 fresh rounds. Pairing a larger training bank (`256–1,024` shared rounds, or exact enumeration for small classic cyclic drafts) with an automatic **Holdout Verification** pass (`8,192–16,384` fresh rounds on Baseline + top `K` finalists) makes every applied champion genuinely better than baseline and gives Optimize an unforgettable, technically credible live demo beat.

## Desktop height budget (`StudioShell` at `1280×800` & `1440×900`)

Reuse `StudioShell`'s `data-stage={stage}` scoping pattern with explicit class qualification (`.studio-preview[data-stage="optimize"]` and `.studio-preview-work[data-stage="optimize"]` at `@media (min-width: 1100px)`, never bare `[data-stage="optimize"]` which also matches stage nav buttons, and never `:has(...)` across hidden `<Activity>` stages). Omit the 3rd-line `<SelectedRun />` inside Optimize's hero (matching Generate) because active run state lives in the Command Strip:

| Band | Real `StudioShell` at rest | Optimize-scoped desktop (`.studio-preview[data-stage="optimize"]`, `>= 1100px`) |
| --- | --- | --- |
| Header + Stages nav | `44px + 52px = 96px` | `96px` (unchanged) |
| Hero banner | `82px` (`~104px` with `<SelectedRun />`) | `60px` (`min-height: 60px; padding-block: 10px`, omitting 3rd-line `<SelectedRun />`) |
| `.studio-preview-work` vertical padding | `22px + 24px = 46px` | `20px` (`10px` top / `10px` bottom; gutter `max(22px, calc((100% - 1160px) / 2))`) |
| Status footer | `37px` | `32px` (`padding-block: 7px`) |
| **Total shell chrome** | `261–283px` | **`208px`** |
| **Usable cockpit height (`1280×800`)** | `517–539px` | **`592px`** (cockpit `~532px` → total `<= 740px <= 800px`) |
| **Usable cockpit height (`1440×900`)** | `617–639px` | **`692px`** (at `min-height: 880px`: taller Swarm/Ribbon & Genome cards → total `~816px <= 900px`) |

Inside the `1280×800` cockpit (`1160px` max content width): Command Strip (`42px`) + gap (`8px`) + Evolution Hero Row (`260px`, `1.12fr 1fr`: 2D Population Swarm + Generation Fitness Ribbon & 4-KPI strip + Lockstep Scrubber) + gap (`8px`) + Bottom Bento Row (`214px`, `1.12fr 1fr`: Live Mutating Champion Genome Strip + Holdout-Verified Top Champions Leaderboard) = **`532px`** (`<= 592px`, leaving `60px` headroom for conditional Stale / Blocked / Best-reachable notice sub-rows without scrolling). The `300px` right-rail `<StageInspector>` (`Tuning | Candidate`) scrolls internally only when disclosures or long diffs expand.

## Gene × Evaluator Support Matrix

Composable gene checkboxes only expose layers supported by the active draft; incompatible combinations are enforced deterministically in both Studio and Rust:

| Evaluator / Feature | `Awards` (Line paytable) | `ReelCounts` (Cyclic base) | `BaseWeights` (Indep. base) | `FeatureWeights` (FS override) | `StripArrangement` (Cyclic) | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| Classic Cyclic Lines | Supported | Supported | Blocked (source) | N/A | Supported* | *Mutually exclusive with `ReelCounts` on the same reel; reels with `ArrangementLimit` excluded from `ReelCounts`. |
| Classic Independent Lines | Supported | Blocked (source) | Supported | N/A | Blocked (source) | Strips and independent weights are mutually exclusive per mode. |
| Free Spins (`free_spins`) | Supported** | Supported** | Supported** | Supported | Supported* | **Canonical patcher mirrors inherited base awards (and base strips when no FS override exists) into the FS mode so `math_hash` matches Studio draft resolution byte-for-byte. |
| Win Rules (`win_rules`) | Line rules only | Supported (cyclic) | Supported (indep.) | N/A | Supported* | Scatter, count, and topology pays live in `rule.awards` and are untouched by `Awards` genes (explicitly disclosed). |
| Grid Effects (`grid_effects`) | Line rules only | Supported (cyclic) | Supported (indep.) | N/A | Supported* | Refill weights and coin values are untouched by current genes (explicitly disclosed). |
| `MaximumReturnPolicy` | Blocked | Blocked | Blocked | Blocked | Blocked | Preserves existing Optimize rejection (`opt/mod.rs:187`, `fit-settings.ts:252-253`). |

## Decisions

1. **Dedicated `lines-optimizer-v2` driver & Lattice default until Slice 3 ships:** Introduce `lines-optimizer-v2` alongside untouched `lines-optimizer-v1` so in-flight v1 jobs and re-serialized input byte-checks (`jobs/optimizer.rs:103-107`) never break on deploy. Keep **Lattice (`lines-optimizer-v1`)** as the UI default through Slices 1–2, then switch **Genetic (`lines-optimizer-v2`)** to the Optimize default in Slice 3 while retaining a clean `Genetic (GA) | Lattice (BFS)` switch in `Tuning`. (Dec 17, 2026)
2. **Two-stage Evolution + Independent Holdout Verification:** Run evolution over a shared training bank (`Quick`: 16 gens × 16 pop, `256` training rounds; `Standard`: 24 gens × 24 pop, `512` training rounds; `Deep`: 40 gens × 32 pop, `1,024` training rounds; exact enumeration for small pure-classic cyclic drafts — where `G` is evolved generations after Gen 0 baseline). On sampled runs, automatically re-score Baseline + Top `K` (`<= 8`) unique archive finalists on a fresh independent **Holdout bank** (`8,192` Quick / `16,384` Standard & Deep rounds, `±2pp` RTP SE). Rank the final leaderboard and gate **Apply** strictly on holdout-verified metrics (displaying nominal 95% RTP & hit intervals) so sampling luck is never presented as improvement. (Dec 17, 2026)
3. **Exempt active Free Spins scatter from cross-tier paytable order:** In `fit-settings.ts`, exclude the active `freeSpins.symbolId` from cross-tier paytable order checks (while keeping same-symbol match progression and all non-scatter tier ordering intact) so `Orchard Free Spins` can co-evolve **Base Reel Counts + Paytable Awards + Free Spins Weights** without altering its verified tour generation/export fixture. Unlocking Base Reel Counts alongside Awards + FS Weights makes `35.0%` hit rate and `96.00%` RTP genuinely reachable; narrower scopes show an honest **"Budget reached · best in scope"** status when the target lies outside the reachable frontier. (Dec 17, 2026)
4. **Canonical full-genome reconstruction, exact rational fitness, and `snapshot_hash` deduplication:** Persist each archived champion's compact full genome (raw pre-normalization weights, exact award amounts, reel counts, strip patches) and reconstruct/verify every candidate via `SearchV2::snapshot_for(&genome)` (never relying on order-dependent `snapshot_at(iteration)`). Compute selection fitness in Rust using the exact same rational/integer weighted loss and `snapshot_hash` tie-break as `apps/studio/src/studio-preview/fit-ranking.ts` (`Prioritize RTP`, `Prioritize fewer edits`, `Prioritize hit rate`, `Prioritize diversity`, or `Custom` weights frozen into `Settings`). Deduplicate by `snapshot_hash` keeping the lowest edit-count genome so GCD-equivalent independent weights never bloat the archive. Local post-run re-ranking discloses when the archive was evolved under a different priority goal. (Dec 17, 2026)
5. **Constraint-preserving repair + honest rejection accounting:** Prefer constraint-preserving crossover/mutation with deterministic repair for ties, progression order, locks, and `ArrangementLimit` so mutations remain productive; any genome that still violates hard constraints or bounds is counted in per-generation rejection totals (without fabricated 2D coordinates on the Swarm—rejections appear as a live badge/counter rather than fake plotted `×` dots). (Dec 17, 2026)
6. **Permit-free `/progress?since=<gen>` streaming, generation-aligned batches, and compact checkpoints:** Define `seedCount = totalGenerations + holdoutSteps` (`1` holdout step on sampled runs, `0` on exact runs) and `cursor = completedSteps` for `lines-optimizer-v2` with a driver-specific batch size (`OPTIMIZER_V2_BATCH = 2` generations per claim) so worker claims never hit `work_limit`. Store compact integer genomes + cached metrics + PRNG counter in checkpoints (well under the `16 MiB` ephemeral cap). Serve `GET /api/generation/jobs/:id/progress?since=<gen>` for `lines-optimizer-v2` directly by owner + digest **without** joining `generation_runs` and **without** consuming a `run_limit` worker permit; treat transient 429/network poll failures as retryable backoff in `fit-session.ts` instead of cancelling the live job. (Dec 17, 2026)
7. **Unified choreographed playback, opt-in breakthrough chimes, accessibility, and tour continuity:** Stream real generations live during multi-second Standard/Deep runs (`~1–5s` + holdout) and smoothly pace fast exact/Quick runs via `evolution-timeline.ts` (`0.5× / 1× / 2× / 4× / Max`, instant under `prefers-reduced-motion: reduce`) while committing terminal holdout results and verified Apply immediately. Reuse `apps/studio/src/playback/success-chime.ts` (off by default, persisted 🔔 toggle) for ascending pentatonic chimes on genuine `>= 2%` breakthroughs and a warm fifth on holdout confirmation. Provide roving `tabindex` keyboard inspection on Swarm dots, visible scrubber focus rings, `aria-pressed` on all toggles, a single `role="status"` (no automatic tick announcements), full `>= 44px` phone touch targets + `PhonePanelsSheet`, and preserve existing `tour-v1/optimize-tour.ts` selectors (`optimize-card`, `optimize-priority`, `optimize-candidates`, `button.studio-fit-row-trigger`) inside Slice 3 so `main` stays green before Slice 4 updates the tour. (Dec 17, 2026)

## Proposed architecture and shared contracts

- **Rust GA Core (`crates/emotiona-contract/src/optimization/`):**
  - `genome.rs`: `GeneSpace`, `CompactGenome`, `GeneSupport` matrix validation, unified canonical patcher mirroring inherited base awards/strips into Free Spins modes, `snapshot_for(&genome)` reconstruction, and exact constraint repair/verification.
  - `genetic.rs`: Deterministic seeded `GeneticSearch` (counter/SHA-derived PRNG, elitism, tournament selection, uniform/arithmetic crossover, annealed mutation, `snapshot_hash` deduplication keeping fewest edits, exact integer/rational `fit_loss` matching `fit-ranking.ts`, independent `HoldoutEvaluator` returning RTP/hit means + variance/Wilson bounds, and compact `GenerationSnapshot` telemetry).
  - `mod.rs`: Export v2 `GeneticSettings`, `GeneticConfig`, `PriorityWeights`, `GeneticCheckpoint`, and `GeneticReport` alongside untouched v1 `Settings` / `Search`.
- **API Streaming & Client Contract (`crates/emotiona-api/src/jobs/` & `apps/studio/src/studio-preview/`):**
  - `optimizer.rs`, `worker.rs`, `store.rs`, `mod.rs`: Register `"lines-optimizer-v2"`, add `OPTIMIZER_V2_BATCH` to `worker.rs` claim calculation, implement permit-free owner/digest-verified `/progress?since=<gen>` read path for optimizer v2, publish `evalsPerSecond` and holdout verification phase status, and document the v2 driver in `crates/emotiona-api/OPTIMIZATION.md`.
  - `fit-settings.ts`, `fit-service.ts`, `fit-session.ts`, `fit-candidate.ts`, `fit-variants.ts`, `fit-ranking.ts`: Add composable scope builder (exempting active `freeSpins.symbolId` from cross-tier order), v2 decoders, retryable `/progress` polling, full-genome candidate reconstruction & hash verification before Apply, and holdout-aware ranking/re-ranking disclosure.
- **Zero-Scroll Evolution Cockpit (`apps/studio/src/studio-preview/`):**
  - `evolution-timeline.ts`: Decoupled RAF playback clock, breakthrough diamond calculation, lockstep Swarm / Fitness Ribbon / Champion Genome frame interpolation, and pentatonic chime scheduler.
  - `fit-view.tsx`, `fit.css`, `shell.tsx`, `shell.css`: Implement the `.studio-preview[data-stage="optimize"]` cockpit matching the approved Slice 3 specification, preserving all existing Optimize states and controls (`Cancel`, `Undo fit`, `Continue to Generate`, Blocked/Stale/Error/Cancelled banners, Protected values, Reel & Required-payout pickers, Advanced priority sliders, Lattice BFS mode, and `tour-v1` anchors).

## Slices

### Slice 1: Deterministic Rust GA core, composable multi-gene genome, and holdout verification

- **Status:** merged in #287
- **Merge:** on green

Added `GeneSpace`, `CompactGenome`, `GeneSupport` matrix enforcement, unified canonical math patching with inherited base-to-Free-Spins award and source mirroring, exact rational `ExactLoss` matching `fit-ranking.ts`, `snapshot_hash` deduplication keeping fewest edits, order-independent `snapshot_for(&genome)` reconstruction, counter-based deterministic `GeneticSearch`, `free_spins::fast_payout`, and independent holdout verification (`8,192–16,384` fresh rounds with nominal 95% RTP & Wilson hit intervals) in `crates/emotiona-contract/src/optimization/` (`genome.rs`, `genetic.rs`, `mod.rs`), preserving `lines-optimizer-v1` backward compatibility and verified by `crates/emotiona-contract/tests/genetic_optimization.rs`.

Rules:

- Preserve 100% backward compatibility for existing `lines-optimizer-v1` Lattice (`Parameters` and `Variants`) inputs and `snapshot_at(iteration)` reconstruction.
- Mirror inherited base awards (and base strips when no Free Spins override exists) into the Free Spins mode in the canonical patcher, proved by a Rust-to-Studio `math_hash` parity test against `orchard-free-spins.json`.
- Guarantee byte-identical generation histories, checkpoints, and holdout-verified rankings for identical `(canonical_math, settings)` inputs regardless of batch/checkpoint boundaries, and include a Rust acceptance test proving GA champions beat baseline on held-out seeds on `Orchard Free Spins` (with Base Reel Counts + Awards + FS Weights unlocked).

### Slice 2: `lines-optimizer-v2` worker, permit-free `/progress?since=<gen>`, and Studio client contract

- **Status:** merged in #290
- **Merge:** on green
- **Depends on:** Slice 1

Registered the `"lines-optimizer-v2"` driver in `crates/emotiona-api/src/jobs/` (`input.rs`, `optimizer.rs`, `worker.rs`, `store.rs`, `mod.rs`) with `OPTIMIZER_V2_BATCH = 2` claim accounting, compact reservations under ephemeral caps, `evalsPerSecond` throughput, permit-free owner/digest-verified `/progress?since=<gen>` streaming (without joining `generation_runs` or acquiring `run_limit`), and updated `crates/emotiona-api/OPTIMIZATION.md`. Added Studio's composable GA settings builder (exempting active `freeSpins.symbolId` from cross-tier order), full-genome hash verification before Apply, retryable 429/network polling backoff, and holdout-aware ranking/re-ranking disclosure across `fit-settings.ts`, `fit-variants.ts`, `fit-candidate.ts`, `fit-service.ts`, `fit-ranking.ts`, and `fit-session.ts` while keeping Lattice (`lines-optimizer-v1`) as the active UI default until Slice 3 ships.

Rules:

- Never consume a `run_limit` worker permit or join `generation_runs` on `lines-optimizer-v2` `/progress` reads, and treat transient 429/network poll failures as retryable backoff in `fit-session.ts` without cancelling the live job.
- Enforce owner authorization, storage reservations, `ephemeral: true` isolation, cancellation fencing, and full-genome `snapshot_for(&genome)` hash verification before enabling Apply.

### Slice 3: Zero-scroll Optimize Evolution Cockpit and choreographed playback

- **Status:** merged in #292
- **Merge:** on green
- **Depends on:** Slice 2

Built the zero-scroll `.studio-preview[data-stage="optimize"]` Evolution Cockpit in `apps/studio/src/studio-preview/` (`evolution-timeline.ts`, `fit-view.tsx`, `fit.css`, `fit-session.ts`, `shell.tsx`, `shell.css`): switched Optimize default strategy to `Genetic (GA)` while preserving clean `Lattice (BFS)` coexistence; added the single-row Command Strip (single `role="status"`, VCR deck, opt-in `🔔` chimes off by default, `Cancel`, `Undo fit`, `Generate →`, and conditional Blocked/Stale/Error/Cancelled/Applied/Best-in-scope/Priority-diverged sub-rows); added outlier-resistant 2D Population Swarm (`RTP × Hit Rate` with Target crosshair, evolution trails, and roving `tabindex` keyboard navigation), Generation Fitness Ribbon (`Best / Median / Spread`, 4 KPIs, and accessible Lockstep Scrubber with breakthrough diamonds), balanced multi-layer Champion Genome Strip, Holdout-Verified Top Champions Leaderboard (with nominal 95% intervals), and active `<StageInspector>` (`Tuning | Candidate` with composable gene checkboxes, Reel & Required-payout pickers, Protected values, `Quick / Standard / Deep / Custom` presets, priority pills + colored Advanced sliders, and scrollable verified parameter diffs), plus `<= 640px` phone ergonomics (`>= 44px` touch targets, `PhonePanelsSheet`, and hidden idle launch bar while evolving). Verified zero vertical scroll at `1280×800` and `1440×900`, `studio-tour.spec.ts` (11/11), and Vitest fit/cockpit suites (39/39).

Rules:

- Scope desktop chrome compaction strictly to `.studio-preview[data-stage="optimize"]` and `.studio-preview-work[data-stage="optimize"]` at `@media (min-width: 1100px)` (omitting 3rd-line `<SelectedRun />` in Optimize's hero), and preserve zero vertical scroll (`scrollHeight <= viewport.height`) at `1280×800` and `1440×900`.
- Commit terminal holdout-verified results and verified Apply availability immediately when the backend finishes, keep a single `role="status"` without automatic tick announcements, respect `prefers-reduced-motion: reduce` with chimes off by default, and preserve existing `tour-v1/optimize-tour.ts` selectors (`optimize-card`, `optimize-priority`, `optimize-candidates`, `button.studio-fit-row-trigger`) so existing guided tour specs stay green.

### Slice 4: Studio Tour GA showcase and browser E2E verification

- **Status:** merged in #299
- **Merge:** on green
- **Depends on:** Slice 3, studio-tour/4

Updated `apps/studio/src/tour-v1/optimize-tour.ts` (and `stage-tours.test.tsx`) to showcase the live deterministic Rust Genetic Algorithm (`lines-optimizer-v2`, `Quick` preset, `Orchard Free Spins` with Paytable Awards + Base Reel Counts + Free Spins Weights) and Holdout Verification while preserving `ephemeral: true` isolation, `registerTourEphemeralJob` cancellation on tour exit, and automatic canonical draft reset before downstream Generate and Export steps; fixed Joyride's fixed-strategy floating shift boundary in `apps/studio/src/tour-v1/controller.tsx` so tooltips anchored to scrollable side-inspector targets stay clear of the spotlighted control; and added Playwright E2E coverage in `apps/studio/e2e/studio-genetic-optimization.spec.ts` and `apps/studio/e2e/studio-tour.spec.ts` across desktop (`1280×800`, `1440×900`) and phone (`320px`) viewports (zero-scroll verification, stable `data-tour` anchors, live GA + Holdout Verification, roving keyboard Swarm, Lattice BFS coexistence, Apply + Undo, `PhonePanelsSheet`, and stage-switch non-regression).

Rules:

- Keep tour GA jobs ephemeral (`ephemeral: true`), deterministically seeded, and cleanly reverted/reset before downstream Generate and Export tour steps.
