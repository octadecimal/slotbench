# Large-scale Lines generation

**Status:** complete
**Area:** Emotiona

Extends [Studio generation and pool fitting](studio-generation.md) and [Studio export and verification](studio-export.md) to support deep seed discovery without overwhelming retention, storage, or live polling. Accepted by the owner on 2026-12-16, with all three slices picked for a build that merges on green.

[Planning index](../plans.md)

**Goal** Search up to 500,000 seeds and retain up to 10,000 outcomes per Lines generation run with deterministic per-bucket retention, fast durable execution, slim live polling, and full export verification.

## Why

Studio 1.x currently caps `lines-generation-v1` at 4,096 searched seeds and 2,048 retained seeds across the UI, API, and SQLite schema, and retains every matching seed globally (including 0× losses) until `max_retained` aborts the job. Rare payouts and diversity minima routinely need 100,000 to 500,000 searched seeds to discover, while weighted pools only need on the order of 10,000 retained outcomes to feel organic.

Release benchmarks of `emotiona-contract` on single-threaded execution show the round evaluator is not the bottleneck:

- Classic 5-line base game (`evaluatorVersion: 1`): 100k seeds in 0.22s, 500k in 1.11s (~449k seeds/s).
- 20-line wild win-rules game (`evaluatorVersion: 4`): 100k seeds in 1.22s, 500k in 6.11s (~82k seeds/s).
- 20-line Free Spins game with retriggers (`evaluatorVersion: 5`): 100k seeds in 2.18s, 500k in 10.83s (~46k seeds/s).

The real bottlenecks are uncapped retention of common payouts, 64-seed batching with a 128-batch/min owner throttle, a 2 MiB per-owner SQLite storage quota, full-outcome payloads on 750ms `/progress` polls, and hardcoded `4096` client validators.

## Decisions

1. Raise `lines-generation-v1` ceilings to `500,000` searched seeds and `10,000` retained outcomes. Offer Studio presets Preview (`512` searched / `512` retained), Standard (`10,000` / `2,048`), Thorough (`100,000` / `10,000`), and Custom up to `500,000` / `10,000`. (2026-12-16)
2. Introduce deterministic per-bucket retention caps derived from the frozen allocation and `max_retained`. Guarantee each positive payout bucket its mandatory diversity minima, allocate remaining capacity sublinearly across buckets (e.g. square-root probability weighting) so common payouts such as 0× do not starve rare tiers, discard additional hits to saturated buckets without aborting the run, and stop early once every bucket is saturated and all exact, remainder, and whole-range minima are met. Preserve legacy uncapped global-limit semantics when deserializing historical v1 inputs and v2–v7 archives that omit the new policy. (2026-12-16)
3. Retain full deterministic `0..searched` omission verification in `emotiona-export` (validated by the 1.1s–10.8s 500k benchmark), while skipping `describe()` and SHA-256 fingerprinting for hits discarded by saturated buckets. (2026-12-16)
4. Decouple `lines-generation-v1` batch size (`4,096` seeds/batch) and lease duration (`30s`) from `seed-stub-v1` and `lines-optimizer-v1` (`64`), rebuild the SQLite `generation_jobs` constraint to allow `seed_count` up to `500,000` and early-saturated completion, raise retention quotas (`OWNER_BYTES = 64 MiB`, `TOTAL_BYTES = 512 MiB`) so 10k-outcome results and uncompressed USTAR exports fit comfortably, and serve slim summary reports on `GET /progress` while preserving full outcomes on immutable `/result`. (2026-12-16)
5. Enforce hard per-bucket retention caps and contiguous prefix scans from ordinal `0`: each bucket keeps strictly its earliest `cap` matches (derived deterministically in exact integer arithmetic via house-monotone Sainte-Laguë square-root weighting; rejecting runs with `Error::RetentionLimit` whenever `max_retained` cannot fund every positive bucket's mandatory exact, remainder, and whole-range floor); unmet diversity minima are reported as shortfalls; and per-bucket runs stop early once every positive bucket reaches its cap. (2026-12-16, [#229](https://github.com/octadecimal/emotiona/pull/229))
6. Reserve seeded consumer archive version 8 (`PER_BUCKET_VERSION = 8`) for `RetentionPolicy::PerBucket` runs, taking precedence over v2–v7 while composing with optional supplements (`math-report.json`, `replay-evidence.json`), `maximumReturn`, `patternPins`, `diversityFits`, and v7 feature `requiredEventCapabilities`. Keep legacy `GlobalLimit` runs on v2–v7 with exact historical bytes and full-budget verification; accept saturated early-stop prefixes (`0..searched` where `0 < searched <= seed_budget`) only under v8. (2026-12-16, [#229](https://github.com/octadecimal/emotiona/pull/229))
7. Key `lines-generation-v1` scaling behavior on retention policy: `PerBucket` jobs get the 500,000 / 10,000 limits, `GENERATION_BATCH = 4,096`, slim `GET /progress` summaries (omitting `outcomes`, `weightPins`, `diversityFits`, `patternSharePerSeed`, and `seedShares` while keeping full results on `/result`), and `failed` / `retained_outcomes` (versus `seed_budget`) when all positive buckets saturate with unmet diversity minima (both admitted for Development v8 export staging); `GlobalLimit` jobs keep legacy `4,096` / `2,048` bounds (`0 < max_retained <= seed_budget`), `BATCH = 64`, and full `/progress` outcomes. Keep HTTP follow requests bounded to at most one `GENERATION_BATCH`: per-bucket rescans for `reclassify`, cap-changing `extend`, and cold checkpoints beyond one batch re-enter the durable queue from ordinal `0` in `GENERATION_BATCH` units under normal per-owner work-rate budgets (`OWNER_BATCHES_PER_MINUTE = 256`, `TOTAL_BATCHES_PER_MINUTE = 1,024`). (2026-12-17, [#232](https://github.com/octadecimal/emotiona/pull/232))
8. Key Studio extension defaults and bounds in `apps/studio/src/generation/generate.tsx` on the source job's `retentionPolicy`: `global-limit` keeps `4,096` / `2,048` ceilings (`canExtend` below either bound, doubling both up to `4,096` / `2,048`); `per-bucket` keeps `maxRetained` unchanged by default when extending `seed_budget` or non-`retained_outcomes` failures, raises both by default on `retained_outcomes` below `10,000`, and omits extend actions/copy when `retained_outcomes` fails at `10,000`. Scale `starterMix` minima in `apps/studio/src/targets/live-mix-starter.ts` to `180, 96, 72, 36, 14, 2` (total `400`) so `Quick start` fits Preview (`512` / `512`), and block per-bucket Start and Extend in `BudgetForm` whenever the diversity floor `N = zeroFloor + sum(max(exactFloor, rangeFloor))` exceeds `maxRetained`. Decode `/progress` and `/result` through separate trust-boundary decoders, surface per-bucket caps and saturation in `discovery.tsx`, lift downstream ordinal/budget/payload ceilings (`500,000` / `10,000` / `499,999` / `64 MiB`), strictly validate `targets.settings.retentionPolicy` in `apps/studio/src/export/client.ts` (absent defaults to `global-limit`, unknown throws), and preview `"version": 8` in `export.tsx` for `per-bucket` packages. (2026-12-17, [#237](https://github.com/octadecimal/emotiona/pull/237))

## Slices

### Slice 1: Per-bucket retention and 500k discovery contract

- **Status:** merged in #229
- **Depends on:** studio-generation/6, studio-export/4
- **Merge:** on green

Merge condition (user, 2026-12-16): "All slices approved for merge on-green after adversarial review".

Added [deterministic per-bucket retention](../../libs/emotiona/contract/src/generation/retention.rs) and decoupled the `lines-generation-v1` ceilings (`MAX_SEED_BUDGET = 500,000`, `MAX_RETAINED_SEEDS = 10,000`) from the feasibility probe limit (`MAX_SEARCH_SEEDS = 10,000`). Updated `emotiona-export` with archive version 8 for per-bucket runs so saturated early-stop ranges verify cleanly while historical v2–v7 archives remain byte-identical.

Rules:

- Bind `RetentionPolicy` into `Settings` and `run_hash`. Historical v1 inputs and v2–v7 archives that omit `retentionPolicy` decode as `GlobalLimit`, omit the field on re-serialization, and keep legacy uncapped global-limit semantics.
- Derive per-bucket retention caps deterministically from the frozen allocation and `max_retained` using exact integer arithmetic: reject per-bucket runs with `Error::RetentionLimit` whenever `max_retained` cannot fund every positive bucket's mandatory exact, remainder and whole-range floor; allocate surplus sublinearly by square-root probability using house-monotone Sainte-Laguë apportionment so common payouts cannot starve rare tiers and increasing `max_retained` never reduces any bucket cap.
- Require per-bucket discovery scans and checkpoints to form a single contiguous prefix starting at ordinal 0 (`Error::InvalidRange` on non-zero starts or gaps). Per-bucket retention caps are hard: each bucket keeps exactly its earliest `cap` matches; unmet diversity minima are reported as shortfalls; per-bucket runs stop once every positive bucket reaches its cap. Skip `describe()` and SHA-256 fingerprinting for hits to full buckets without aborting, expose per-bucket `retentionCap` and `saturated` state on `Bucket` and `is_saturated()` on `Pool`/`Discovery`/`Generation`, and rescan previously scanned ranges on `extend()` when `max_retained` changes caps.
- Reserve archive version 8 for per-bucket runs, composing with optional supplements, maximum-return policies, pattern pins, diversity fits and v7 feature event capabilities. Keep v2–v7 archive labels, bytes and full-budget verification unchanged; accept saturated early-stop prefixes only under v8 once every positive bucket reaches its cap while replaying the full `0..searched` prefix deterministically.

### Slice 2: Durable queue scaling, SQLite migration, and slim progress

- **Status:** merged in #232
- **Depends on:** Slice 1
- **Merge:** on green

Merge condition (user, 2026-12-16): "All slices approved for merge on-green after adversarial review".

Scaled the durable generation queue, SQLite store, background worker, progress endpoint, and export staging in [`crates/emotiona-api/src/jobs`](../../apps/emotiona/api/src/jobs/generation.rs) to execute 500,000-seed / 10,000-retained per-bucket runs cleanly while keeping legacy `GlobalLimit` runs compatible with Studio until Slice 3 lands.

Rules:

- `lines-generation-v1` behavior is keyed on retention policy: `PerBucket` jobs get the 500k/10k limits, 4,096-seed batches and slim `/progress`; `GlobalLimit` jobs keep `main`'s legacy 4,096-seed limit (`0 < max_retained <= seed_budget`), 64-seed batches and full `/progress` outcomes.
- Rebuild `generation_jobs` in [`retention.rs`](../../apps/emotiona/api/src/jobs/retention.rs) with `PRAGMA foreign_keys = OFF` outside the migration transaction (verified by `PRAGMA foreign_key_check` before commit and unconditionally restoring `PRAGMA foreign_keys = ON`) to lift `CHECK (seed_count BETWEEN 1 AND 500000)` and allow `state = 'succeeded'` on early-saturated `lines-generation-v1` runs (`cursor > 0`), while keeping `cursor = seed_count` for `seed-stub-v1` and `lines-optimizer-v1` and preserving existing rows, indexes, views, triggers, and foreign keys idempotently across restarts.
- Decouple `GENERATION_BATCH = 4096` (for `PerBucket` `lines-generation-v1`) from `BATCH = 64` (kept for `seed-stub-v1`, `lines-optimizer-v1`, and legacy `GlobalLimit`), raise `LEASE_SECONDS` to `30` and `WARM_CHECKPOINTS` to `8`, recalibrate work rate budgets (`OWNER_BATCHES_PER_MINUTE = 256`, `TOTAL_BATCHES_PER_MINUTE = 1024`), and raise storage quotas (`OWNER_BYTES = 64 MiB`, `TOTAL_BYTES = 512 MiB`).
- Keep HTTP follow requests bounded to at most one `GENERATION_BATCH`: per-bucket rescans for `reclassify` and cap-changing `extend` (and cold checkpoints beyond one batch) queue from ordinal 0 and run in `GENERATION_BATCH` units through the durable worker under normal per-owner work-rate budgets; `GlobalLimit` keeps its in-request behavior.
- End saturated per-bucket runs with unmet diversity minima as `failed` / `retained_outcomes` (keeping `seed_budget` only for runs that exhausted their seed budget without saturating), and admit both `seed_budget` and `retained_outcomes` terminal runs for Development v8 export staging.
- Serve slim summary reports on `GET /api/generation/jobs/{id}/progress` for `PerBucket` runs (same `Report` envelope without `weightPins` or `diversityFits`, `pool` with `saturated`, `shortfalls`, `maximumReturn`, and `buckets` with `payout`, `probability`, `conditionalShare`, `missingStatus`, `diversity`, `retentionCap`, and `saturated`, omitting `outcomes`, `patternSharePerSeed`, and `seedShares`) while preserving full outcomes and weight maps on immutable `/result` and verifying full replay in export staging for both full-budget and early-saturated v8 archives (`0 < cursor <= seed_count`).

### Slice 3: Studio 500k/10k budgets, validators, and bucket saturation UI

- **Status:** merged in #237
- **Depends on:** Slice 2
- **Merge:** on green

Merge condition (user, 2026-12-16): "All slices approved for merge on-green after adversarial review".

Updated Studio's Generation, Targets, Analysis, Export, and Run History flows in [`apps/studio/src`](../../apps/emotiona/studio/src) to configure, monitor, extend, inspect, analyze, and export `per-bucket` Lines generation runs up to 500,000 searched seeds and 10,000 retained outcomes across desktop and narrow-phone viewports while preserving legacy `global-limit` job bounds.

Rules:

- Configure Studio presets in [`generate.tsx`](../../apps/emotiona/studio/src/generation/generate.tsx) as Preview (`512` searched / `512` retained), Standard (`10,000` / `2,048`), Thorough (`100,000` / `10,000`), and Custom up to `500,000` / `10,000`, submitting `retentionPolicy: "per-bucket"`. Key extension defaults and caps on the source job's `retentionPolicy`: `global-limit` keeps `4,096` / `2,048` ceilings (`canExtend` below either bound, doubling both up to `4,096` / `2,048`); `per-bucket` keeps `maxRetained` unchanged by default when extending `seed_budget` or non-`retained_outcomes` failures, raises both by default on `retained_outcomes` below `10,000`, and omits extend actions/copy when `retained_outcomes` fails at `maxRetained = 10,000`.
- Scale `starterMix` in [`live-mix-starter.ts`](../../apps/emotiona/studio/src/model/live-mix-starter.ts) to `180, 96, 72, 36, 14, 2` (total `400`) so `Quick start` runs succeed under the Preview preset (`512` / `512`), and enforce `BudgetForm`'s diversity-floor lower bound `N` (`zeroFloor + sum(max(exactFloor, rangeFloor))`) on per-bucket Start and Extend submissions before hitting the API.
- Validate `/progress` and `/result` with separate trust-boundary decoders (`decodeGenerationProgress` / `jobProgressReport` vs `decodeGenerationReport` / `jobReport`) in [`report.ts`](../../apps/emotiona/studio/src/runs/report.ts) so slim `per-bucket` `/progress` omits `outcomes`, `weightPins`, `diversityFits`, `patternSharePerSeed`, and `seedShares` while `/result` continues to require `outcomes`.
- Display pool retained limit, saturated bucket count, `All buckets saturated` completion state, and per-bucket `Cap N` / `Saturated` badges in [`discovery.tsx`](../../apps/emotiona/studio/src/generation/discovery.tsx) while keeping vessel updates scoped and halting rain animation on saturated groups.
- Lift hardcoded ordinal, budget, and payload limits (`maxSeedBudget = 500_000`, `maxRetainedSeeds = 10_000`, `maxOrdinal = 499_999`, `maxArtifactBytes = 64 MiB`) across Generation, Targets, Analysis, Export, and Run History; strictly validate `targets.settings.retentionPolicy` in [`export/client.ts`](../../apps/emotiona/studio/src/export/client.ts); and preview `"version": 8` in [`export.tsx`](../../apps/emotiona/studio/src/export/export.tsx) for `per-bucket` packages.
