# Reel-strip authoring

**Status:** complete
**Area:** Emotiona

All ten slices have merged, including reel-strip authoring in personal games.

[Planning index](../plans.md) · [Independent-symbol model](symbol-model.md) · [Saved games](saved-games.md)

**Goal** An author can edit ordered reels, see how adjacency changes the math, use those reels to generate and verify a retained pool, and reopen or share the work without losing its history.

## Why

The current symbol model draws each cell independently from one set of weights. A strip lets an author control which symbols appear together within a reel window. The order of the stops can change hits and the payout distribution even when the symbols on each reel are unchanged. This makes the strip editor the source of the math used throughout Studio.

## Decisions

1. On 2026-12-15, the owner chose full reel-strip authoring as a core Studio feature and requested a complete plan, beyond the proposed test board.
2. On 2026-12-15, the owner authorized the plan to merge on green after adversarial review. The existing Emotiona batch owns implementation after completing its current slices. Every slice in this plan may merge on green.
3. On 2026-12-15, the owner placed the [rebuilt guided tour](guided-tour.md#build-order) before all reel-strip authoring. Both starting slices wait for the new journey and exercise to ship.

- Keep candidate RTP exact in both modes. When a joint forecast uses sampling, preserve its method and sample count. An unobserved payout is unseen unless a separate proof excludes it. Reject unsupported positive quotas and preserve newly observed run keys at zero quota. [#128](https://github.com/octadecimal/emotiona/pull/128)
- Preserve the submitted strip order and origin. Encode each stop as an index into the ASCII-ID-sorted symbol table and keep presentation out of math identity. Use the shared v3 schemas and vectors for Rust and Studio. Keep exact marginal RTP separate from joint support and verify the actual uncompressed UTF-8 size at every wire boundary. Preserve the first fit basis and its resolved quotas through chained arrangements. Replay from the bundle without rerunning search. [#130](https://github.com/octadecimal/emotiona/pull/130)
- Bind detail and edits to the original generated run. Preserve Playback and stage every ordered swap against the preceding edited order. Use one bank of 4,096 trial stop vectors per search and compare unrounded supply ratios. Recheck finalists with ordinary forecasts before selecting a variant. [#134](https://github.com/octadecimal/emotiona/pull/134)
- Keep a run’s original fingerprint and Playback separate from edited membership. Send the original fingerprint as `runFingerprint` even after a swap. Replay the complete bundle and retain the verified edits separately from the regenerated run. [#139](https://github.com/octadecimal/emotiona/pull/139)

## Proposed product

- Offer **Reel strips** beside the fixed-payout and independent-symbol models in personal games. Start with a labeled 5×3 Lines starter and an editable strip per column. Support the current Lines directions and Any Pays on a fixed rectangular grid, including the existing symbol art, awards and visual payline editing. Keep each model's draft and submitted history. Use explicit starter and resize actions. Switching models restores that model's draft.
- Show numbered vertical strips, the wrap seam, and the selected visible window on each reel. Link the windows to a static full-grid preview and optionally highlight one selected payline. The author can move the window, see matching symbols and award components, and inspect the chosen stop. These controls change preview state only. Actual seed detail shows the immutable strips, stop indices, grid and awarded rules from that run.
- Edit with same-reel drag reorder or equivalent Move controls, including by keyboard and touch. Insert, replace and delete stops explicitly using the symbol palette. Keep per-reel counts and percentages visible. Show adjacency across the wrap seam. Prevent removal of a symbol still referenced by stops and identify the reels to repair. Provide undo and redo for local editing.
- Stage a resize before applying it. Reducing columns removes rightmost reels from the active draft and retains them for undo. Increasing columns proposes a visible copy of the rightmost existing reel for each added column, editable before applying. Changing the row count preserves stop order. If a strip becomes shorter than the requested visible window, highlight it and require the author to add stops before applying. Show the affected paths, require explicit repair or replacement with valid paths, and save the new geometry, strips and paths as one reversible edit. Cancel restores the exact previous draft.
- At phone widths show one editable strip at a time, with a reel selector and the full grid still visible. Keep a reachable active stop, focus after edits, and screen-reader announcements for changes in order. Scroll within each strip as needed. The geometry and preview operate with reduced motion and without dragging.
- Compare the current draft forecast with the last applied reel draft or an explicitly pinned valid forecast. Show candidate RTP, hit rate, full payout distribution and, for Lines, the probability of two or more lines paying together. Identify the exact and estimated figures and their source drafts. Clear or explicitly mark stale results through edits or errors. Coalesce completed edits, cancel superseded work and bind responses to the exact math input, editor instance and request. Window movement and presentation edits need no forecast. Show the quota and supply consequences before applying. Require explicit reconciliation when an edit changes the exact payout keys.
- Allow ordinary generation, recovery, Playback, seed inspection, safe swaps and undo, Checks, export, replay, Compare and saved-game access. Open a prior run under its submitted reel order. Show compared strip changes and compare aggregate results by exact return. A shared seed can resolve to a different grid or payout. Public readers see completed accessible runs. Copies are independent.
- Offer a distinct **Optimize strip order** action to find same-count rearrangements under fixed quotas and run settings. Show the changed stops, limiting payout, candidate forecast and estimated fill. The author must generate a separate run to measure the result. An unchanged source is a valid result.

## Proposed math and contract

### Stops and identity

Use a closed engine-3 reel tuple, its own schema, API dispatch, stream domains and run fingerprint domain. Keep the existing fixed-payout and independent-symbol tuples, routes, fingerprints and results readable and unchanged. Reuse their stable symbol IDs, rule semantics and exact return representation. There are no symbol weights in the reel tuple. Provide no implicit conversion between models.

Each column has its own circular, explicitly ordered array of symbol IDs. Stops within a reel are equally likely and each reel draws independently. The selected stop is the top row. Row `r` uses `strip[(stop + r) mod length]`. Stop zero is meaningful. Rotation preserves the distribution and may change the grid associated with each seed. Preserve order and origin in canonical inputs. Presentation and manual window selection stay outside math identity. Validate each expanded strip against the symbol table and reject invalid lengths, indexed references, arithmetic overflow and unsupported tuples.

Start the admission study with the v2 geometry bounds and a ceiling of 256 stops per reel, with length at least the row count. Unequal lengths and symbols absent from a reel are valid. Slice 1 may lower proposed ceilings using measured evidence before Slice 2 freezes the contract. A compact encoding may use one byte per stop into a canonical symbol table with explicit reel boundaries. The wire shape must have one validated meaning and must preserve exact order. Budget encoded bytes, including array and JSON overhead, against the existing service and replay ceilings.

Pin every draw and forecast to a stream revision. Use a domain-separated counter lane per reel, indexed by seed and reel, with pinned byte order and bounded unbiased selection against the length. Use existing tested unbiased-selection primitives where suitable. Exhausting the retry bound is a typed failure. Separate generation, ordinary forecast, search trials and retained shuffling. Reopen a seed directly from its spec and seed ID. Verify stable stop vectors independently in Rust and TypeScript without treating a client preview as the authoritative draw.

### Forecast and selection

Evaluate all rules on the same generated grid. Retain exact rational return keys, stake and tie rules from the shared evaluator. Exact joint distributions can enumerate tuples of distinct reel windows with multiplicities under deterministic state and work ceilings. For Any Pays, also evaluate whether bounded convolution of complete symbol-count vectors can cover more exact cases. Otherwise sample whole grids using a fixed method, deterministic sample size and stream revision. Preserve the count and method of an estimate. Keys absent from samples are unseen unless proven impossible. Apply the existing supported-quota policy explicitly and surface why an unobserved positive quota cannot be planned. Return a typed limit error when the admission or retry bounds prevent calculation.

Retain structurally valid award tiers when strip contents make a match impossible. Show confirmed unreachable tiers when the engine can prove they never trigger. Do not infer a tier's reachability from a sampled histogram or infer the absence of a total return from one tier. A proven impossible total has zero mass and cannot receive a positive quota. Admit all-losing strips, including generation with a valid zero-hit, zero-RTP plan. Report why a positive target or unsupported quota cannot be planned and leave the draft for explicit correction. Count the zero outcome when observed or prove its mass through exact evaluation.

Calculate candidate expected RTP exactly in both modes, separately from sampled distribution and generated results. In Lines, one path sees one uniformly sampled row per reel, so that path sees the reel marginals independently. Generalize the full line-award expectation to distinct per-reel symbol frequencies, including the joint two-edge calculation and highest matching tier and tie rules for Both. Then sum across lines with their stake divisor. This preserves Lines expected RTP for same-count reorderings. Payout distribution and hit rate still depend on joint line outcomes. For Any Pays, convolve each symbol's visible-count distribution across the reels, apply its highest tier, then sum those expectations. Reordering can change expected RTP in this mode. Use the full joint distribution or a separate proven test for always-paying claims. The independent-cell capacity shortcut and multinomial masses do not apply.

Show old and new forecast methods side by side. Use common sampled stops for same-length comparisons whenever both forecasts use the same ordinary method and revision. Label any delta that includes an estimate. Exact zero mass and sampled zero observations have different meanings. Apply the existing bounded quota fitter to the verified payout-key distribution, without substituting independent-symbol marginals. Use the same metrics, allocation and checks for forecast, planning, generation and replay. Retain the earliest qualifying seeds per quota, preserve draw order separately from shuffled retained order, and retain short runs for diagnosis.

### Run history and frozen variants

Record the exact submitted reel math, expanded paths, algorithm revisions, plan provenance, quota basis and ordered edits in versioned immutable snapshots. Replay rebuilds from the bundle alone, verifies math and retained order, and commits state only after successful verification. Equal-return swaps use exact amounts, preserve source Playback and remain replayable in order. A strip edit creates a draft and a newly generated run, while an existing run keeps its original spec.

Optimization requires a budget at least as large as the pool and uses an unedited source run. From an edited run the author may explicitly choose its original unedited inputs, preserving the edits and original Playback. The service enforces both preconditions. Pin a bounded deterministic set of same-reel, unequal-symbol swaps. Include the source, use the same trial stop positions across candidates, deduplicate equal proposals and break ties stably. Keep length and counts per reel, rules, targets, original fitted variance and quotas, start seed, pool size and budget fixed. Score admitted contenders by the largest ratio of a positive quota to its estimated probability. Any trial with missing positive support is ineligible; keep the source as fallback. Recheck finalist support and compare with the source under the ordinary method and keep the source unless there is strict improvement. Keep the original strips and the frozen fit basis through chained variants. A normal math edit leaves that basis and requires a fresh fit or explicit quota reconciliation.

### Reference fixture

Use three four-stop reels and two visible rows. In Lines, the two straight paths each pay 8× on three As, with one stake per line. Starting with `AABB` on each reel, the 64 stop tuples include 14 single-line wins and one double win. Reorder just the middle reel to `ABAB`. The result has 16 single-line wins and no double wins. Expected RTP remains 100% while hit rate changes from 15/64 to 16/64. As an Any Pays fixture, pay 1× for three or more As. The same reordering changes hit rate and RTP from 42/64 to 44/64 in their respective units. Use a separate bounded 5×3 starter with a verified target, shortfall, recovery, winning seed and a stable replay for the integrated journey.

## Start and integration order

Decision 2 is a start condition for the entire plan. Slices 1 and 3 name the unfinished work in the existing batch, including the skyline renderer and integration since those slices can start independently. The batch coordinator also enforces the owner's sequencing for any existing picked work beyond those references. Once both entry slices can start, they can run together using the fixed reference fixture. Slice 2 freezes the contract needed by Rust and TypeScript, including the complete arrangement search and frozen-variant format. Slices 4 and 5 can then proceed independently. Slice 6 owns service routing and authoritative replay. Slice 7 owns persistence, the shared save adapter and the old-client write boundary. Slice 8 owns workspace and Compare integration in an isolated Studio test entry. Slice 9 implements arrangement search using the frozen contract and save adapter.

Before Slice 10, follow the existing isolated symbol editor and preview entry pattern. Mount the reel-enabled workspace from a test-only entry using an injected client or test service and isolated data. Exclude that entry from release build inputs. The signed-in production entry, normal model picker, routes and draft construction keep their existing user-visible model choices. Slice 10 wires the validated draft, live workspace and save adapter together in production and enables the help entry. Each earlier slice tests its own contract without requiring production exposure.

## Slices

### Slice 1: Measure reel calculations and pin limits

- **Status:** merged in #128
- **Merge:** on green
- **Depends on:** saved-games/4, saved-games/5, studio-help/1, studio-landscape/1, studio-landscape/2, symbol-model/14, guided-tour/3, guided-tour/4

The [isolated Rust study](../emotiona/reel-strips/calculation-limits.md) compares raw stop enumeration, grouped windows and Any Pays count convolution against an independent oracle. It records timing, peak memory and admission limits for exact and estimated forecasts, paired edits and arrangement search.

Rules:

- Allow up to 256 stops per reel. Apply the [admission bounds](../emotiona/reel-strips/calculation-limits.md#admission-decision) before large allocations and check actual encoded bytes against the service and replay limits.
- Use bounded exact joint evaluation when eligible. Otherwise sample 65,536 whole grids for the ordinary forecast. Share stops across paired estimates of equal lengths and recheck trial winners with the ordinary method.
- Keep candidate RTP exact in both modes. When a joint forecast uses sampling, preserve its method and sample count. An unobserved payout is unseen unless a separate proof excludes it. Reject unsupported positive quotas and preserve newly observed run keys at zero quota.

### Slice 2: Freeze the reel contract and independent vectors

- **Status:** merged in #130
- **Merge:** on green
- **Depends on:** Slice 1

The [v3 contract](../emotiona/reel-strips/v3/README.md) and [engine rules](../emotiona/reel-strips/v3/math.md) define reel forecasts, selection, arrangement search and replay. Independent [exchanges](../emotiona/reel-strips/v3/examples.json) and [vectors](../emotiona/reel-strips/v3/vectors.json) cover the reference models and a 5×3 starter with a shortfall and fixed-budget recovery.

Rules:

- Preserve the submitted strip order and origin. Encode each stop as an index into the ASCII-ID-sorted symbol table and keep presentation out of math identity.
- Use the shared v3 schemas and vectors for Rust and Studio. Keep exact marginal RTP separate from joint support and verify the actual uncompressed UTF-8 size at every wire boundary.
- Preserve the first fit basis and its resolved quotas through chained arrangements. Replay from the bundle without rerunning search.

### Slice 3: Build the isolated strip editor controls

- **Status:** merged in #129
- **Merge:** on green
- **Depends on:** saved-games/4, saved-games/5, studio-help/1, studio-landscape/1, studio-landscape/2, symbol-model/14, guided-tour/3, guided-tour/4

The isolated editor links three editable strips to a two-row grid. Authors can move stops by drag, keyboard or touch, edit symbols, inspect the wrap seam and undo or redo edits. On phones, the grid stays visible while the author works on one reel at a time.

Rules:

- Pass ordered symbol IDs and the visible row count to `ReelEditor`. Address each stop by its zero-based reel and stop indices, including repeated symbols.
- Apply each `ReelEdit` through `applyReelEdit` in the parent draft. Insert after the selected index and move to the final index on the same reel. Add a history entry only when the returned strips change.
- Keep selection, palette and window positions local to the controls. Moving a window leaves the draft and its history untouched.

### Slice 4: Implement reel math, forecasts and runs in Rust

- **Status:** merged in #134
- **Merge:** on green
- **Depends on:** Slice 2

The [Rust reel engine](../../libs/emotiona/core/src/reels/mod.rs) validates ordered strips, forecasts joint payouts and exact mean RTP, fits quotas and generates a compact run history. It reconstructs stops, wrapped cells and awards for one seed and verifies the first fit when planning a rearranged variant.

Rules:

- Use `ValidatedModel` for reel math and `admit_comparison` for two reel runs. Check the complete encoded document against `WireDocument` limits at each service boundary.
- Bind detail and edits to the original generated run. Preserve Playback and stage every ordered swap against the preceding edited order.
- Use one bank of 4,096 trial stop vectors per search and compare unrounded supply ratios. Recheck finalists with ordinary forecasts before selecting a variant.

### Slice 5: Connect the editor to a typed draft and forecast client

- **Status:** merged in #136
- **Merge:** on green
- **Depends on:** Slice 2, Slice 3

The [isolated editor](../../apps/emotiona/studio/src/reels/draft/index.html) combines reel, symbol, award, payline and quota edits in a reversible draft. It compares the current forecast with an applied or pinned baseline and stages resize repairs before the author applies them.

Rules:

- Keep the last valid applied draft and forecast separate from the raw editor draft. Restore unfinished input through `initialEditor` and save it through `onDraftChange`. Apply geometry, paths and strips together.
- Use `draftForecast` and `draftRunSpec` to validate the active inputs. Inject an abortable `ReelClient` and key the editor by session. A preview window or label change needs no forecast.
- Reconcile changed return keys before applying. Preserve the first fit basis on presentation edits and require a fresh fit or reconciliation after a math edit. Keep fixture calculations out of the live client.

### Slice 6: Serve v3 generation, seed detail and verified replay

- **Status:** merged in #139
- **Merge:** on green
- **Depends on:** Slice 4, symbol-model/11

The [authenticated v3 service](../../apps/emotiona/api/src/v3/mod.rs) forecasts, plans and generates reel runs, inspects a seed, applies ordered swaps and compares runs across models. [Replay](../../apps/emotiona/api/src/v3/bundle.rs) regenerates the run from the exported bundle and verifies its plan, checks, kind, fingerprint and edited order.

Rules:

- Send the submitted spec and the original `runFingerprint` even after a swap. Keep Playback on the regenerated run and apply verified edits in order to derive the current pool.
- Submit the complete bundle to replay. Enforce [wire limits](../emotiona/reel-strips/v3/README.md#byte-limits) on the entire uncompressed document and verify all evidence before changing state.
- Authorize stored game access separately. Compare only matching game IDs, dispatch each side by version and admit two reel legs together.

### Slice 7: Save reel drafts and mixed run histories

- **Status:** merged in #141
- **Merge:** on green
- **Depends on:** Slice 6, saved-games/5

The [save controller](../../apps/emotiona/studio/src/games/save-controller.ts) preserves private reel drafts and unfinished editor text alongside fixed and symbol work. The [games service](../../apps/emotiona/api/src/games/store/runs.rs) verifies v3 runs, frozen variants and ordered edits on restore and copy. Production authoring stays disabled until Slice 10.

Rules:

- Enable reel saves only when the client opts in and the service advertises the supported draft version. Version draft and selection writes, including conflict recovery, so a rolled-back service rejects incompatible writes.
- Keep [applied inputs and the unfinished editor](../../apps/emotiona/studio/src/games/reel-draft.ts) separate. Preserve invalid text and dormant drafts. Exclude preview windows and fixture options.
- Link variants to a verified run of the same model in the same game. Use the original submission for Playback and the verified ordered swaps for edited membership. Recheck access before returning or copying a run.

### Slice 8: Integrate reel runs, inspection and mixed Compare

- **Status:** merged in #142
- **Merge:** on green
- **Depends on:** Slice 5, Slice 6, symbol-model/13

The [isolated Studio workspace](../../apps/emotiona/studio/src/reels/workspace/workspace.tsx) connects Targets to authenticated reel runs, recovery, seed inspection, swaps and verified replay. [Compare](../../apps/emotiona/studio/src/reels/workspace/comparison.ts) aligns mixed histories by exact return and distinguishes strip and rule changes from presentation edits.

Rules:

- Keep the test entry out of release builds. Key the workspace by game session and restore unfinished editor input separately from the last applied draft and forecast.
- Use the submitted spec, original fingerprint and shuffled seed IDs for Playback. Keep ordered swaps and edited membership separate. Verify the complete replay bundle before replacing any state.
- Compare runs from the same game. Send each leg’s API version and only include a run fingerprint for v3. Distinguish missing quotas, zero quotas and unseen outcomes, and compute differences before rounding.

### Slice 9: Optimize arrangement under fixed quotas

- **Status:** merged in #144
- **Merge:** on green
- **Depends on:** Slice 7, symbol-model/12

The [search service](../../apps/emotiona/api/src/v3/search.rs) ranks same-reel swaps on a shared bank of 4,096 grids. The [isolated search panel](../../apps/emotiona/studio/src/reels/search/arrangement-search.tsx) separates trial estimates from ordinary forecasts and offers a variant only after a strict improvement. Production authoring stays disabled until Slice 10.

Rules:

- Require a budget at least as large as the pool. For edited runs, wait for **Use original inputs** before sending the submitted spec and an empty swap list to `POST /api/v3/search`. Preserve the edited history.
- Keep the source on ties. Compare unrounded limiting ratios and require ordinary support for every positive quota. Discard canceled results.
- Generate the selected spec separately. Preserve the first `fitBasis` and link each variant to its immediate source with `sourceRunId`. Restore and replay the frozen spec without searching again.

### Slice 10: Enable reel-strip authoring and verify end to end

- **Status:** merged in #146
- **Merge:** on green
- **Depends on:** Slice 7, Slice 8, Slice 9

[Studio](../../apps/emotiona/studio/src/workspace.tsx) offers Reel strips in personal games alongside Fixed payouts and Symbols. Authors can edit the 5×3 Lines starter, compare forecasts and runs, inspect seeds, optimize strip order and reopen saved work. [Production journeys](../../apps/emotiona/studio/e2e/reel-production.spec.ts) cover desktop and phone.

Rules:

- Offer reel editing only for personal games with writable, supported reel drafts. Preserve the applied draft and unfinished inputs separately when switching models. Keep the guided example on fixed payouts.
- Keep Playback bound to the original submission and show edited membership in Buckets. Verify the entire same-game replay and save its ordered edits with the run in one operation.
- Generate each optimized arrangement as a separate run linked to its immediate source. Preserve the first fit basis and leave the source and its edits intact.

## Considered and set aside

- Weighted or virtual stops, per-row reel shapes, wins defined by ways, wild substitution, cascades and bonus state are separate math features. The reel feature uses equal stops and the existing evaluation rules.
- Studio continues to be a math workbench. Static stop selection and deterministic run playback provide inspection. Playable spins and wagering stay outside the product.
- Automatic conversion of weights to a sequence would conceal the effect of adjacency and can change the payout distribution. Start with an explicit reel draft.
- A separate long-running exhaustive job adds a second planning workflow. Use bounded exact calculation and labeled whole-grid estimates, with exact candidate RTP in either case.

## Risks

- **Rare outcomes.** Sampled absence is visibly distinct from impossibility. Keep the support requirement explicit, show the method and sample count, and test a rare award that is unseen in one forecast.
- **Combinatorial growth.** Admission covers exact and ordinary and paired sampled work, key count and wire sizes. Deterministic work ceilings and fixtures guard against a method change caused by machine load.
- **Historical compatibility.** New model boundaries, additive persistence with rollback tests, and immutable canonical specs protect old and newly verified runs.
- **Shared files.** The existing batch completes before these slices start. The reel build coordinator checks file overlap and serializes shared router, workspace and saved-game changes before merge.
