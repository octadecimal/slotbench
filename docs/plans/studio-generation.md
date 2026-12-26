# Studio generation and pool fitting

**Status:** complete
**Area:** Emotiona

Part of the [Studio 1.x design](../emotiona/studio-design/README.md).

[Planning index](../plans.md) · [Integration and ownership](../emotiona/studio-design/roadmap.md)

**Goal** Discover valid seeds, weight exact payouts and resume unfinished searches.

## Why

A budget can expire with the target mass covered but the required variety missing. A useful run preserves evidence for both conditions.

## Decisions

1. Generate replayable outcomes from immutable games and separate discovery from weighting. (2026-12-15)
2. Keep animated progress, recorded playback and live job controls distinct. Defer sound preferences. (2026-12-15)
3. Keep pattern weighting inside the exact payout inspector. (2026-12-15)
4. Bind background work to the owner and the canonical executable input frozen at enqueue, and revalidate both before publishing recovered work. Reserve capacity before work and keep immutable evidence in an owner-scoped retention ledger. Reclaim expired evidence after its job lease ends. (2026-12-15, [#174](https://github.com/octadecimal/emotiona/pull/174))
5. Carry budget extensions forward from a replay-validated checkpoint and preserve the original frozen allocation. The extended budget gets a new run identity. (2026-12-15, [#194](https://github.com/octadecimal/emotiona/pull/194))
6. Keep the owner/job-bound status digest separate from the strong ETags of the canonical input and result artifacts. Use artifact digests together with owner-scoped reads when reopening a saved result. Status reads can continue while expensive checkpoint reads back off. Recording controls affect playback only, while job controls and connected-client time limits use owner-authorized mutations. (2026-12-15, [#200](https://github.com/octadecimal/emotiona/pull/200))
7. Hold each exact payout at its frozen probability. Split a pin evenly among its replayed seeds and by default assign the remaining conditional mass evenly to automatic seeds. Refine immutable results by minting new input and result digests. Keep verification and packages bound to those digests. Recompute every refined archive row from the verified checkpoint and pins. A diversity quota gap remains a gap after weighting. (2026-12-16, [#213](https://github.com/octadecimal/emotiona/pull/213))
8. Reject incompatible experience floors before optimizing. Keep every retained seed positive and preserve each frozen payout chance and pinned pattern share. Build natural reference evidence independently of targeted retention and prior play. Disclose unsupported or unfinished observations separately from measured frequencies. Verify a fitted archive by replaying the checkpoint and rebuilding its exact conditional weights. Keep the discovery run hash separate from the distribution hash. (2026-12-16, [#216](https://github.com/octadecimal/emotiona/pull/216))

## Slices

### Slice 1: Bounded discovery and exact weights

- **Status:** merged in #191
- **Depends on:** studio-targets/3
- **Merge:** on green

Added [deterministic Lines discovery and exact pool weighting](../../libs/emotiona/contract/src/generation.rs). Each retained seed carries the fingerprints needed to replay the complete credited round and measure diversity.

Rules:

- Pin the resolved math, execution versions, exact allocation and deterministic seed order. Resume with the same run hash and verify the completed ranges and retained seeds by replay. Reject overlapping ranges and preserve the last checkpoint when a batch exceeds its limits.
- Classify the full credited round and count only positively weighted keys toward coverage and diversity. Keep exact-key, remainder and whole-range requirements separate. Split each covered key evenly using exact conditional shares and keep missing mass unassigned.
- Draw the payout and its retained outcome with separate unbiased integer draws. Missing payout mass blocks sampling, and excessive work or integer width returns an explicit error.

### Slice 2: Durable jobs

- **Status:** merged in #174
- **Depends on:** studio-foundation/2
- **Merge:** on green

Added an owner-scoped SQLite job queue with canonical Lines inputs, restartable checkpoints, immutable artifacts and explicit limits. A deterministic test driver produces byte-identical results after a worker kill and restart.

Rules:

- Freeze the resolved snapshot, stream version and settings at submission. Bind the input digest to the job and owner, and revalidate identity and account authorization on recovery. Keep named revisions separate.
- Fence writers with expiring leases. Advance the cursor and retained IDs together, and register the final artifact in the same transaction as completion.
- Reserve bytes and charge bounded work before execution. Count interrupted claims against the budget. Retain immutable artifact bytes with their owner, size, lease protection and expiry, and reclaim terminal evidence after 24 hours.

### Slice 3: Run service and recovery

- **Status:** merged in #194
- **Depends on:** Slice 1, Slice 2
- **Merge:** on green

Added a [durable Lines generation API](../../apps/emotiona/api/README.md#durable-generation-jobs) with pause, resume, cancellation, retry, extension, and reclassification. The service reserves storage before enqueue and keeps committed evidence available after cancellation or exhaustion.

Rules:

- Carry budget extensions forward from a replay-validated checkpoint and preserve the original frozen allocation. The extended budget gets a new run identity.
- Keep canonical executable inputs and evidence owner-scoped. Require ownership when submitting a named revision and keep the frozen job recoverable independently of the revision.
- Match round, evaluator, stream, math and cap before reclassification. Replay completed seed positions under the new plan so previously unweighted payouts can enter the pool. Generate full traces on demand from verified retained seeds.
- Preserve the last committed checkpoint on quota or retention failure. Reclaim terminal evidence only after expiry when it has no active lease.
- Enable the real Lines optimizer alongside generation so [Studio Targets optimization](studio-targets.md) can submit it in production. Keep the synthetic driver behind its loopback-only test opt-in and isolate its queue and storage reservations.
- Run both cyclic and independent-cell Lines through the same generation, recovery, and trace paths. The optimizer continues to accept cyclic Lines inputs.
- A pause revokes an unexpired lease without spending the job's crash allowance. Every claim still spends account and installation work quota, and an expired lease still counts against the job.

### Slice 4: Live generation

- **Status:** merged in #200
- **Depends on:** Slice 3, studio-targets/2
- **Merge:** on green

Added [live Lines generation](../../apps/emotiona/studio/src/generation/generate.tsx) to the opt-in Studio. Designers can go straight from Targets to Generate, watch the pool fill, replay observed discovery, and extend a short search from its last committed checkpoint.

Rules:

- Freeze the current game, exact target allocation and seed order when the job starts. Bound work by seed and retained-outcome limits. Coverage and mandatory diversity determine completeness. Count unclassified attempts as searched positions and report them separately.
- Keep job status available under worker-slot pressure and back off checkpoint reads. Stop on invalid or mismatched evidence and preserve the owner's reconnect pointer across session changes.
- Keep recorded seek, speed and reduced motion separate from live pause, resume and end controls. Derive observed rates and recorded time from running intervals. Share the connected-client pause deadline across tabs.
- Keep terminal results separate from the active job. Check the owner's immutable input and result artifact digests before restoring a shared selection. Preserve the earlier result when extending a run.

### Slice 5: Conditional weight inspector

- **Status:** merged in #213
- **Depends on:** Slice 4
- **Merge:** on green

Added a saved-result payout inspector with exact chance, RTP contribution, seed, grid, pattern and experience counts. Pin a conditional pattern share or reset the payout to automatic. Back restores the selected payout and list position.

Rules:

- Preserve each frozen payout probability. Split a pinned share evenly over its retained seeds, then divide the residual evenly among automatic seeds. Reject pins without retained seeds, overweight pins and assignments that leave any represented pattern without positive weight.
- Save each refinement as a new immutable result with fresh artifact digests. An identical retry resolves to the same result. Keep the source and replay checkpoint, and repeat Analyze and Export verification for the new result. New discovery and search extensions use automatic weights.
- Recompute refined package row weights during deterministic verification. A shortfall of 197 out of 200 seeds at 900× keeps its 0.01% round chance but still blocks Verified export.

### Slice 6: Diversity fitting

- **Status:** merged in #216
- **Depends on:** Slice 5, studio-targets/4
- **Merge:** on green

Added [natural composition fitting](../../libs/emotiona/contract/src/generation/fit.rs) to the exact payout inspector. The inspector compares symbols, stacks, multiline wins, losing grids, features, patterns and repeated experiences. It shows the sample size, estimated uncertainty, residuals and the fitter's stopping condition.

Rules:

- Sample the frozen game independently of discovery, eligibility and prior play. Keep completed observations outside the allocation domain in the reference denominator. Disclose evaluator interruptions and ledger truncation separately. Fitting needs 32 matching observations and a complete reference.
- Keep every frozen payout chance, pinned pattern share and positive seed share exact. Enforce mandatory experience minima before optimizing preferences. Pool draws use fresh entropy.
- Save fits as new immutable results. Bind the residual seed shares to the replayed checkpoint with a distribution identity and recompute exact weights before export. New searches begin with automatic weights.
