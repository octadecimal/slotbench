# Real-game optimization extensions

**Status:** complete
**Area:** Emotiona

Extends [Studio Genetic Optimization & Evolution Cockpit](studio-genetic-optimization.md) (`lines-optimizer-v2`) to close the remaining real-game restrictions left blocked or untouched after `studio-genetic-optimization/4`: non-Hard-Stop `MaximumReturnPolicy` modes (`CappedContinuation`, `NaturalLimit`, `PoolExclusion`), non-line Win Rules & Ways/Clusters/Topology (`rule.awards`), Grid Effects refill/coin weights, Free Spins rule parameters, and contextual Paytable/Reels inspector Fit shortcuts. Approved by the owner on 2026-12-17 for sequential build and merge on green while preserving the approved Evolution Cockpit visual specification (`docs/plans/mockups/studio-genetic-optimization/3.html`).

[Planning index](../plans.md) · [Studio Genetic Optimization & Evolution Cockpit](studio-genetic-optimization.md) · [Studio game optimization](studio-optimize.md) · [Mathematics and execution](../emotiona/studio-design/math.md)

**Goal** Lift every remaining Optimize block in Studio 1.x so `lines-optimizer-v2` optimizes real games under all four Maximum Return policies, evolves non-line Win Rules / Ways / Clusters / Topology awards alongside Grid Effects refill weights and Free Spins rules, exposes honest policy and unclassified-round diagnostics inside the existing zero-scroll Evolution Cockpit, and unlocks contextual Paytable and Reels inspector Fit actions across all supported game drafts.

## Why

[Studio Genetic Optimization & Evolution Cockpit](studio-genetic-optimization.md) introduces `lines-optimizer-v2`, independent holdout verification, and the zero-scroll Evolution Cockpit, while explicitly deferring four real-game areas in its Gene × Evaluator Support Matrix:

1. **`MaximumReturnPolicy` remains blocked.** `CappedContinuation`, `NaturalLimit`, and `PoolExclusion` are rejected in both `crates/emotiona-contract/src/optimization/mod.rs` and `apps/studio/src/studio-preview/fit-settings.ts`, preventing optimization whenever a designer chooses any non-Hard-Stop cap policy.
2. **Non-line Win Rules and Topology (`evaluatorVersion: 4 | 6`) awards stay fixed.** Scatter, count, ways, and cluster pays stored in `win_rules` (`rule.awards`) are untouched by line-paytable `Awards` genes.
3. **Grid Effects and Free Spins rule knobs cannot co-evolve.** `GridEffects` refill weights (`config.refill`) and `Collect` coin weights (`action.values`), as well as `FreeSpins` rule parameters (`initialSpins`, `retriggerSpins`, `initialMultiplier`, `multiplierIncrement`), are fixed during evolution.
4. **Contextual inspector shortcuts stay gated.** `"Fit this paytable row"`, `"Fit this reel"`, and `"Fit arrangement"` in [paytable-inspector.tsx](../../apps/emotiona/studio/src/editor/paytable-inspector.tsx) and [reel-inspector.tsx](../../apps/emotiona/studio/src/editor/reel-inspector.tsx) remain disabled whenever `fitBlockReason` flags a non-classic draft.

## Extended Gene × Evaluator Support Matrix

Builds directly on the support matrix in [studio-genetic-optimization.md](studio-genetic-optimization.md):

| Evaluator / Feature | `RuleAwards` (Scatter/Ways/Cluster) | `GridRefillWeights` (`grid_effects`) | `FreeSpinsRules` (`free_spins`) | `MaximumReturnPolicy` (all 4 kinds) |
| --- | --- | --- | --- | --- |
| Classic Lines (Cyclic / Indep.) | N/A | N/A | N/A | Supported |
| Win Rules (`v4`, Wilds/Scatters) | Supported (`rule.awards`) | N/A | N/A | Supported |
| Ways / Clusters / Topology (`v6`) | Supported (`rule.awards`) | N/A | N/A | Supported |
| Free Spins (`v5`) | Supported (if non-line rules) | N/A | Supported (`initialSpins`, `retriggerSpins`, `initialMultiplier`, `multiplierIncrement`) | Supported |
| Grid Effects (`v7`) | Supported (if non-line rules) | Supported (`refill` + opt-in `Collect` coin weights) | N/A | Supported |

## Decisions

1. **Additive extension on `lines-optimizer-v2` without conflicting cockpit layouts:** Extend `lines-optimizer-v2` (`genome.rs`, `genetic.rs`, `fit-settings.ts`, `fit-view.tsx`) using additive serde fields (`#[serde(default)]` / `skip_serializing_if`) so existing v1 and v2 jobs stay backward-compatible, and render all new gene checkboxes and policy badges strictly inside the existing zero-scroll Evolution Cockpit (`docs/plans/mockups/studio-genetic-optimization/3.html`) without breaking its `<= 800px` (`1280×800`) and `<= 900px` (`1440×900`) desktop height budgets. (2026-12-17)
2. **Exact `MaximumReturnPolicy` and unclassified-round semantics in training and holdout:** Unwrap and re-bind `emotiona-maximum-return-math` inside the canonical patcher and score all 4 policies deterministically in both GA training and `HoldoutEvaluator`:
   - `HardStop` (default): stops immediately at `cap`; every settled round is eligible.
   - `CappedContinuation`: plays to completion, credits `min(raw, cap)`, and records `clipped` count.
   - `NaturalLimit`: scores uncapped `u128` totals (`totalUnits`, `sumSqUnits`) and records `overLimit` and `maxPayout`.
   - `PoolExclusion`: computes candidate RTP and hit rate over **pool-eligible rounds** (`eligibleRounds`, matching what Generate will retain), records `excluded` count, and rejects trials with `eligibleRounds == 0`.
   - Track `StepLimit` / `GridRepeatLimit` unclassified attempts explicitly (`unclassified`) and reject any trial with `unclassified > 0` as `IncompleteNaturalEvidence` so unsafe configurations never rank or become eligible for Apply. (2026-12-17)
3. **Constraint-preserving canonical patching for non-line awards, Grid Effects weights, and Free Spins rules:** Respect all paytable bounds/increments/ties/monotonicity on `win_rules` `rule.awards`, symbol weight locks/bounds and `grid_effects::Config::normalize` on `GridEffects` refill weights, and `free_spins::Config::validate` + `WinRules::normalize_with_multiplier` overflow checks on Free Spins rule edits. Verify byte-identical `math_hash` parity between Rust `snapshot_for(&genome)` and Studio `linesAuthoringJson`. (2026-12-17)
4. **Contextual inspector shortcuts target matching composable v2 scopes:** Enable `"Fit this paytable row"`, `"Fit this reel"`, and `"Fit arrangement"` in [paytable-inspector.tsx](../../apps/emotiona/studio/src/editor/paytable-inspector.tsx) and [reel-inspector.tsx](../../apps/emotiona/studio/src/editor/reel-inspector.tsx) whenever the draft supports that gene family (regardless of Free Spins, Win Rules, Ways/Clusters, Grid Effects, or Maximum Return policy), opening Optimize with the matching composable scope pre-selected. (2026-12-17)

## Slices

### Slice 1: `MaximumReturnPolicy` support and unclassified-attempt accounting in `lines-optimizer-v2`

- **Status:** merged in #302
- **Merge:** on green
- **Depends on:** studio-genetic-optimization/4

Unblocked all four `MaximumReturnPolicy` modes (`HardStop`, `CappedContinuation`, `NaturalLimit`, `PoolExclusion`) in `lines-optimizer-v2` (`crates/emotiona-contract/src/optimization/` `genome.rs`, `genetic.rs`, `mod.rs`, `variants.rs`, plus `lines.rs`, `maximum_return.rs`, `free_spins.rs`), updated `crates/emotiona-api/OPTIMIZATION.md`, and updated Studio's `fit-service.ts` decoder to accept zero-eligible `distinctPayouts: 0` payloads. Canonical patching unwraps and re-binds `emotiona-maximum-return-math` with byte-identical `math_hash` parity; training and holdout metrics emit additive serde-default policy telemetry (`eligibleRounds`, `clipped`, `overLimit`, `excluded`, `unclassified`, `maxPayout`) plus `maximumReturnPolicy` and `baselineHoldoutMetrics` on `GeneticReport`, score `PoolExclusion` strictly over `eligibleRounds` (rejecting `eligibleRounds == 0`), allow `NaturalLimit` constraints above `cap` with uncapped `u128` totals, reject `StepLimit`/`GridRepeatLimit` `unclassified > 0` attempts as `IncompleteNaturalEvidence` without falling back to unverified training candidates, and omit `holdoutConfidence` below 2 eligible rounds.

Rules:

- Keep `lines-optimizer-v1` Hard-Stop only and omit additive policy telemetry fields on clean Hard Stop `lines-optimizer-v2` reports for full backward compatibility.
- Reject any candidate with `unclassified > 0` (`StepLimit` / `GridRepeatLimit`) as `IncompleteNaturalEvidence` in both training and holdout, keep rejected baselines out of `best_metrics` / `best_loss_so_far`, and never fall back to unverified training candidates when holdout verification fails.
- Score `PoolExclusion` strictly over `eligibleRounds` (rejecting `eligibleRounds == 0`), score `NaturalLimit` over uncapped `u128` totals with constraints allowed above `cap`, and omit `holdoutConfidence` when fewer than 2 eligible rounds exist.

### Slice 2: Non-line Win Rules (`Ways`/`Clusters`/`Topology`), Grid Effects refill weights, and Free Spins rule genes

- **Status:** merged in #303
- **Merge:** on green
- **Depends on:** Slice 1

Extended `lines-optimizer-v2` (`crates/emotiona-contract/src/optimization/` `genome.rs`, `genetic.rs`, `mod.rs`, plus `win_rules.rs`, `win_rules/topology.rs`, `grid_effects.rs`, `free_spins.rs`) and worker storage reservation (`crates/emotiona-api/src/jobs/optimizer.rs`, `OPTIMIZATION.md`) to co-evolve non-line `WinRules` (`Ways`/`Clusters`/`Topology`/`Scatter`/`Count`/`Pattern`) `rule.awards` (`ruleAwards`, `ruleAwardTies`, `ruleAwardOrder`) via a shared bound-propagating `repair_award_ladder`, `GridEffects` `refill` weights and opt-in `Collect` coin weights (`1..=10,000` with GCD normalization), and opt-in `FreeSpins` rule genes (`initialSpins`, `retriggerSpins`, `initialMultiplier`, `multiplierIncrement` with combined overflow repair and `free_spins::Config::validate` / `WinRules::normalize_with_multiplier`). Added additive `GeneSupport` flags, `skip_serializing_if = "Vec::is_empty"` on new `GeneticSettings` lists for byte-identical pre-Slice-2 `InputV2` resume compatibility, dynamic `archive_limit()` scaling (`32..=128`), and upfront `storage_bytes` rejection with timeout (`maxSeconds`) archive-size reservation accounting.

Rules:

- Preserve byte-identical re-serialization for pre-Slice-2 `InputV2` jobs (`skip_serializing_if = "Vec::is_empty"` on additive `GeneticSettings` Vec fields) so in-flight v2 checkpoints resume cleanly across deploys.
- Enforce `snapshot_for(&genome)` canonical `math_hash` parity and constraint preservation (bound-propagating award ladders, `grid_effects::Config::normalize`, `free_spins::Config::validate`, and `WinRules::normalize_with_multiplier`) across all new gene families and all four Maximum Return policies.
- Reject oversized `lines-optimizer-v2` jobs up front with `storage_bytes` and budget `archive_limit + 1` ranked entries whenever `maxSeconds` can emit a full unverified archive on timeout.

### Slice 3: Studio policy diagnostics, extended gene toggles, and Inspector Fit shortcuts

- **Status:** merged in #305
- **Merge:** on green
- **Depends on:** Slice 2

Unblocked all four `MaximumReturnPolicy` modes (`HardStop`, `CappedContinuation`, `NaturalLimit`, `PoolExclusion`) in Studio's `lines-optimizer-v2` client (`fit-settings.ts`, `fit-candidate.ts`, `fit-service.ts`, `fit-session.ts`, `fit-ranking.ts`, `evolution-timeline.ts`, `optimize-tour.ts`) while keeping `fitBlockReason` (Lattice v1) Hard-Stop only. Added composable scope construction, strict policy/metrics decoding (`u128` bounds, policy-kind verification, zero-eligible checks, `NaturalLimit` uncapped totals and extreme-ppm telemetry), `eligibleRounds`-scoped `PoolExclusion` RTP/hit/CI scoring, and full canonical `mathHash` verification for `ruleAwards`, `gridRefillWeights`, opt-in `gridCollectWeights`, and opt-in `freeSpinsRules`. Extended the Evolution Cockpit (`fit-view.tsx`, `fit.css`) with conditional gene checkboxes, active `paytableSymbolId` filter indicator and clear action, disabled excluded reels, active Maximum Return policy pills, nonzero `Clipped`/`Excluded`/`Over limit`/`Unclassified` diagnostics, and before → after diffs while preserving zero desktop scroll (`<= 800px` at `1280×800`, `<= 900px` at `1440×900`) and `>= 44px` phone touch targets matching `3.html`. Enabled `"Fit this paytable row"`, `"Fit this reel"`, and `"Fit arrangement"` in `paytable-inspector.tsx` and `reel-inspector.tsx` across all supported real-game drafts, verified by unit tests and `apps/studio/e2e/studio-optimize-real-games.spec.ts`.

Rules:

- Preserve zero desktop vertical scroll (`<= 800px` at `1280×800`, `<= 900px` at `1440×900`), `>= 44px` phone touch targets (including gene checkbox labels), and exact `3.html` spacing on Hard Stop drafts while rendering non-Hard-Stop policy badges and extended gene toggles strictly conditionally.
- Verify `expectedPolicyKind`, `u128` bounds, zero-eligible invariants, `eligibleRounds + excluded + unclassified <= rounds`, and intra-rule award order before enabling Apply, and score `PoolExclusion` RTP/hit/CI strictly over `eligibleRounds`.
- Keep line `awards` enabled only when a draft has a line rule, preserve Free Spins rule baselines above default upper caps (`16` / `8`), and clear or surface `paytableSymbolId` filters explicitly when opened from contextual inspector shortcuts.
