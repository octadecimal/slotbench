# Symbol-driven generation

**Status:** complete
**Area:** Emotiona

All 14 slices have merged. They address the [executable authoring question](visual-configuration.md#decisions-needed-for-executable-authoring).

[Planning index](../plans.md) · [Studio plan](solar-ridge.md) · [Product rules](../emotiona/solar-ridge/product.md) · [Service v1](../emotiona/solar-ridge/service/README.md) · [Visual guide](../emotiona/solar-ridge/style-guide.md)

**Goal** A member can change a symbol's frequency or award, explain the resulting payout odds, generate a pool, and follow any seed back to the symbols that earned its payout. Reopening the file reproduces that explanation.

## Why

Today the Rust engine picks one of nine fixed payouts directly. The Targets client expects nine positions and the metrics count half-stakes. Neither the symbol sequence nor its matching rule exists in a saved draw. Adding pictures to these results would invent evidence. The new model needs its own inputs, exact payout keys and replay version.

## Decisions

1. Configure symbols, frequencies and matching rules. The engine derives the resulting payout distribution. Dylan chose the full mathematical model on 2026-12-14.
2. Support Lines with left-to-right, right-to-left or Both evaluation. Let authors draw paths visually and start from templates, with 25 lines by default. The [5×3 editor study](https://github.com/octadecimal/emotiona/blob/520458e829c814ac066192eae3cb2d33aefd9bcd/docs/plans/mockups/symbol-model/5.html) shows the selected direction. Confirmed 2026-12-14.
3. Any Pays counts each symbol across the entire grid, up to 15 occurrences on 5×3, without paylines. Confirmed 2026-12-14.
4. Bet per line. Each line independently pays for its highest qualifying match count. Confirmed 2026-12-14.
5. Use one weight per symbol for independent cell draws. Authors set columns and rows for the game, defaulting to five columns and three rows. Confirmed 2026-12-14.
6. Allow larger grids and clearly labeled estimated distributions where exact calculations cost too much. Confirmed 2026-12-14.

- Apply the [study limits](https://github.com/octadecimal/emotiona/blob/2612b2c3431f9306db258c6c1fffd5c176dc4862/docs/symbol-model/calculation-limits.md#admission-before-simulation) before allocation. The planned and run-only key union shares one 1,024-key ceiling. Select exact evaluation by input size, up to 250,000 states and 20 million work units. Keep marginal candidate RTP exact even when sampling odds. Use separate domains for 100,000 whole-grid forecast samples, 25,000 search trials per proposal and actual draws. Flag counts 1–29 as sparse. A zero sample count leaves the payout unseen. Recheck finalists with the ordinary forecast. [#49](https://github.com/octadecimal/emotiona/pull/49)
- Use the shared v2 schema, exchanges and arithmetic vectors for both Rust and Studio. Dispatch by version and leave v1 readers and fixtures unchanged. Preserve exact, reduced return keys and exact marginal RTP. Keep sampled evidence distinct from observed draws, including run-only amounts at zero quota. [#55](https://github.com/octadecimal/emotiona/pull/55)
- Carry the first fit basis and original keyed counts through subsequent symbol searches, generation and replay. Only supported ordinary forecasts are selectable. Normal editing explicitly starts a new fit. Preserve the source run and its edits, link each generated variant to its immediate source with `sourceRunId`, and start the variant without swaps. [#96](https://github.com/octadecimal/emotiona/pull/96)
- Compare exact normalized returns across versions. Distinguish a missing plan key from a zero quota and sampled absence from observed zero. Use the edited memberships for shared seed IDs, with the active retained count as denominator. A matching seed ID does not imply the same outcome. [#106](https://github.com/octadecimal/emotiona/pull/106)
- Verify the complete versioned file before changing the workspace. Match the game by UUID and keep symbol replays session-only. [#107](https://github.com/octadecimal/emotiona/pull/107)

## Compatibility and scope

Keep fixed payouts as the default for existing games, Solar Ridge and the isolated Midnight Valley tour. Preserve v1 routes, schemas, thresholds, mixer, fitted weights, search, checks, fingerprints and supported files. Never infer a symbol model from a threshold array or silently upgrade an import. Keep the [three study vectors](../emotiona/solar-ridge/reference/runs.json) authoritative, including the full-precision generation 32 thresholds. The table correction in `solar-ridge/18` is independent.

Offer symbol generation as an explicit choice in a personal game's Targets. Keep separate drafts per game and model in the existing in-memory session. Switching models restores that draft or opens a labeled starter on first use. Show any reset before applying it. Reopening a run restores its submitted model and settings. A new generation adds a run. It leaves earlier drafts of other models, submitted runs and their edits intact.

The configuration study's names, built-in artwork, match preview and award table are useful references. Its unlinked behavior belongs to the separately gated `visual-configuration/5`. This plan neither depends on that sketch nor authorizes it. Keep the synthetic math scope of the Studio plan. Exclude wagering, playable reels, certification claims, persistent accounts for drafts and standalone design files.

## Proposed model

### One grid per seed

Start with six editable symbols. Propose 2–16 symbols with stable IDs, distinct trimmed names, built-in art references and integer weights from 1 through 10,000 each. The chance of symbol i in every cell is its weight divided by the sum of weights. Show normalized frequencies. Reordering the symbol list, renaming symbols or changing art leaves the draw unchanged. Column-specific weights, adjacent reel stops, wild substitution, bonus rounds and cascades are outside this version.

Set integer dimensions on the game draft and snapshot them on every run (decisions 1 and 5). Allow custom dimensions beyond the templates. Validate positive sizes, minimum three columns for Lines and at least three cells for Any Pays. Use checked products and documented work and memory limits for untrusted requests. Slice 1 measures and pins these limits, including support for a 6×5 game and more than 25 lines. Never crop a request to fit.

**Lines** uses one row index in every column, in left-to-right storage order. Paths can cross or share cells. Reject empty sets, duplicate paths, gaps and out-of-grid cells. Use one direction for the entire Lines model. Store it and all expanded coordinates in each spec. The default 25 and the 10- and 3-line presets in the study are editable starting points for 5×3. Offer compatible presets only, including straight rows on other sizes. Editing a path never changes the source template.

For each path count identical consecutive symbols from the enabled edge, stopping at the first different symbol. Use the highest enabled tier at or below that count. Both evaluates the same path from both ends. Discard ends that reach no paying tier. Choose one winner per line by actual matching run length, then larger award, then left edge. Compare lengths before looking at the award, even when tiers are sparse. A full match pays once. Different winning lines add even when they share cells (decisions 2 and 4). With one unit staked on each of 25 lines, two 10× wins return 20 units on 25 staked, or 0.8×. A line that loses still contributes to the stake.

**Any Pays** uses one stake for the whole grid (decision 3). For each symbol use its total occurrence count, pay the highest enabled tier reached once, and add the winning symbols' awards. Ignore paths and direction entirely. For example, if A pays 2× at three and 5× at five, and B pays 1× at three, five As and three Bs pay 6×. Other symbols in this example earn nothing.

For the six-symbol 5×3 Any Pays starter, use equal weights and enable the first award at five occurrences for each symbol. Slice 2 pins the remaining tiers and verifies that the starter can fit 30% hits and 96% RTP. Never copy the Lines starter's three-match minimum blindly. For each symbol its largest losing count is one below its first tier, or the whole grid size if it has no tier. A loss is possible exactly when these capacities sum to at least the number of cells, since every symbol has positive weight. If every grid pays, show that fact before sampling and explain why a plan requesting losses cannot fill.

For both modes, propose editable minimum counts from three through the column count or cell count respectively. Missing lower tiers pay zero. Reject duplicate thresholds, decreasing awards and unreachable thresholds. Require at least one paying tier. Author positive awards through 1,000,000× to two decimal places in stake units, transmit integer hundredths and reject extra precision. Sum in hundredths before dividing by 100 times the number of stakes. Use the reduced rational return as the cross-run key. Never round 1/3× into 0.33× for selection.

### Exact and estimated distributions

Rust owns the grid evaluator. For a small grid, a grid's probability is the product of its cell probabilities. Sum that mass by total return. For Any Pays, use count vectors with multinomial multiplicities as a small-case oracle. Allow equivalent exact methods such as grouping partial results by cells used and total award. Bound the intermediate states too. For Lines, evaluate paths on the **same** grid. Independent draws of line totals would erase correlations. Use exact integer masses over a common denominator. Validate total mass and cross-check expected return against a separate calculation.

Compute exact expected candidate RTP in both modes, even when estimating the full distribution. Sum expected component awards, divide by stake count and multiply by 100. For Lines, use the marginal distribution of a single path, resolving Both jointly with the same winner rule. For Any Pays use each symbol's binomial count probabilities. Linearity of expectation holds even for overlapping paths. Label this figure separately from sampled odds and observed RTP. Bound the exact marginal work for every accepted size.

For decision 6, choose the method by versioned input-size rules before work begins. Never switch on elapsed time, CPU speed or available memory. Above the exact limit, use a fixed-size, deterministic sample of complete grids, separate from generation and search trials. Use observed sample count divided by sample size for each estimated probability. Report method, sample size, algorithm revision and counts. Label downstream fit, supply, projected metrics and search scores wherever they depend on estimates. Flag sparse evidence and explain that rare payouts can be missed. Display exact or estimated odds separately from observed run counts.

Zero observations mean **unseen**. Fit only to supported keys in the current forecast. Block an explicit positive quota with no evidence, distinguishing proven zero from insufficient sampling. Offer a larger pinned sample when within the work limit or a return to fitted quotas. A target outside sampled support gets a sampling warning and retry path, never a proof of impossibility. A real draw can still produce an unseen payout. Count and display it at its true amount with zero quota, discard it and preserve its evidence for inspection. Keep submitted plan keys stable and use a separate run key table for the union.

### Repeatability

Define one versioned byte encoding and test vectors for domain, seed, cell and retry counters. For example, derive unsigned words from SHA-256 over a fixed domain tag and fixed-width big-endian counters. For a uniform unsigned 64-bit word u and weight sum W, form the full 128-bit product u × W. Retry with the next counter if its low 64 bits are less than 2⁶⁴ mod W. Otherwise take its high 64 bits as the zero-based ticket and select by cumulative weights in stable ID order. For nearby weight proposals reuse the same underlying words within each domain. Do not key the stream by weights or the full spec. This preserves nearby quantiles while avoiding modulo bias. Use independent domains for actual grids, planning samples and search. Use row-major cell indices. Actual draw d, starting at one, uses seed + d − 1 with the v1 unsigned range check. Changing budget, targets, allocations or presentation cannot change a particular seed's grid. Re-evaluate that grid for inspection and replay. Never sample a return first and invent a compatible grid.

## From odds to a retained pool

Use three distinct populations throughout Studio. **Expected candidates** come from the symbol model alone. **Planned retained** metrics come from the quotas. **Observed** metrics come from the full draw history and the seeds actually retained, each with its own denominator. An edit to a quota never changes what a seed draws.

### Payout identity and fitting

Group all routes to the same exact award into one payout key. Sort keys by amount and keep a breakdown by winning rule. Include zero for losses. A display range can summarize several keys, but it cannot own a quota or authorize a swap. A key's position is local to a single result.

Use the following deterministic v2 fit. Quotas remain keyed to whole-grid returns even when many grids pay the same amount.

1. For pool size N, round the requested hit count H to nearest, ties up. Reserve N − H losses. Require a reachable zero for any losses. With H = 0 require zero target return and finish with all losses. Otherwise divide the target total payout by H to get the desired mean per hit. For a mean outside the positive range, clamp to the nearest supported endpoint for step 2 only if it meets the RTP tolerance at H hits. Stop if that fails or if H is positive with no supported hits. Distinguish missing sampled support, no supported hits and an exact target outside the range for that rounded hit count. Show the interval and a way to revise the targets or paytable.
2. For Low, bracket the mean with the nearest positive payouts. For a ≤ mean ≤ b, put fraction (mean − a) / (b − a) at b and the rest at a. A coincident pair puts everything there. For High, split the supported positive returns strictly below and above the mean. Within each side keep probabilities proportional to forecast mass. Use the two side means as a and b in the same formula to mix the sides. If either side is empty use Low. Medium averages Low and High equally. These are relative profiles for this paytable. They can coincide.
3. Multiply positive shares by H, combine duplicate keys before rounding, take floors, then distribute leftover hits by largest fractional remainder, breaking ties by lower payout. Use exact arithmetic.
4. Correct payout error before computing σ. Keep H fixed. For each pair of positive keys, consider moving the best feasible whole number of hits from one to the other. Choose the transfer that most reduces absolute error against the original target total, breaking ties by fewest hits moved, then lower source and destination payouts. Repeat until exact, no strict improvement or the versioned work bound. Slice 2 pins the bound and equivalent efficient searches. Never adjust explicit counts. Report any residual against tolerance and distinguish exhausted work from proof of infeasibility.
5. Process Low, Medium and High in order. Compare each with the last accepted profile that passed the projected RTP check, if any. Reuse that earlier fit if the new one fails RTP or has lower σ. Flag coincident profiles. Show projected misses and actual planned σ before Generate. Compute target σ from the final fitted counts in both quota modes. A bounded fit does not guarantee the globally closest allocation.
6. In an ordinary draft, explicit quotas replace the fitted counts only for selection and planning. Require each current key exactly once, nonnegative integer counts totaling N and positive probability for every requested seed. Keep the same target feasibility rules. On a changed key set, show additions and removals, keep surviving entries by exact amount and require reconciliation or an explicit return to fitted mode. Never transfer a removed count to the next row.

For example, with ten seeds, 40% hits, 80% RTP and reachable awards of 0×, 1×, 2× and 3×, four hits must total 8×. Low takes four 2× hits. High takes two each of 1× and 3×. Medium takes one, two and one respectively. All three keep six losses. In this example each side has only one payout, so changing its probability changes the supply forecast while leaving this fit unchanged. With more keys, refitting can change counts. Search freezes the source fit.

### Supply, selection and checks

The limiting key maximizes quota divided by forecast probability over positive quotas, lowest payout on ties. Compare before rounding, then take one ceiling for estimated draws. Keep the estimate as a decimal integer string. Highlight rare but possible outcomes and forecasts above the budget. A forecast is neither a promised fill nor an observed result.

Keep the earliest seeds up to each quota, record one-based first fill for each positive quota and continue to the end of the budget. Concatenate retained IDs by ascending payout and draw order, then apply the pinned Studio shuffle. A zero quota or an unfilled key has no fill position. Any deficit leaves overall fill absent. A short run is a valid diagnostic, including a zero budget. Lead with budget or pool edits when budget < N.

Compute RTP as 100 times mean payout, hit rate as the percentage paying above zero, and σ as population standard deviation in stakes. Use exact totals and second moments, with unavailable metrics for empty populations. Apply the five Studio checks independently before display rounding. Require absolute errors ≤ 0.10 percentage points each for RTP and hits and ≤ 0.05× for σ, exact retained size and exact counts at every key. Missing metrics fail. Only five passes allow pool export. A valid plan that projects a miss can still generate for diagnosis.

## Integration and ownership

Use a separate symbol spec and `/api/v2` routes alongside [v1](../emotiona/solar-ridge/service/README.md). The browser owns session identity, interaction and immutable run snapshots. Rust owns all authoritative calculations. Preserve Studio's same-origin access controls and service limits. This is a version boundary for symbol inputs, with no rewrite of the running v1 work.

| Work that can overlap | Ownership and join |
| --- | --- |
| 1 and 5 | 1 owns the bounded math study. 5 owns the isolated visual path editor and templates. Neither changes the live service or workspace. |
| 3 and 4 after 2 | 2 owns the shared v2 specification, schema and golden exchanges. 3 owns Rust model evaluation. 4 owns the strict TypeScript client and draft. Both consume the same examples. |
| 6 and 7 | 6 adds fitting and runs in Rust. 7 joins 4 and 5 in a fixture-backed editor. 8 exposes the Rust results. 9 joins the two sides in Studio. |
| 10, 12 and 13 after 9 | Inspection, search and comparison own separate core modules, handlers, views and journeys. 11 follows 10 for replay. 14 checks the combined experience. |

Keep new work under `crates/emotiona-core/src/symbols`, `crates/emotiona-api/src/v2`, `apps/studio/src/symbols` and `docs/symbol-model`. Slice 3 registers the core module, 8 the router and 9 the workspace model dispatch and shared session actions. Feature slices register only their own entries. Give the active Studio and visual configuration owners priority on their existing files. Serialize overlapping manifest, lockfile, module list, router, workspace and shared fixture edits in ascending eligible slice order. Refresh from main and recheck combined registrations after each overlap. Each PR owns only its own plan section.

## Slices

### Slice 1: Bound exact and estimated calculations

- **Status:** merged in #49
- **Depends on:** solar-ridge/1
- **Merge:** on green

The [isolated benchmark and measurements](../emotiona/symbol-model/calculation-limits.md) cover 25 and 32 overlapping lines in Both, a 448-tier Any Pays table and two exact cross-checks. The study leaves v1 and the live application unchanged.

Rules:

- Apply the [work, key and arithmetic bounds](../emotiona/symbol-model/calculation-limits.md#admission-before-simulation) before allocation. Reject excess work explicitly. Count planned and run-only keys together against 1,024.
- Select exact evaluation by input size, up to 250,000 states and 20 million work units. Keep marginal candidate RTP exact in either mode.
- Forecast on 100,000 complete grids and test search proposals on 25,000 in separate domains when estimating. Flag counts 1–29, treat zero observations as unseen and recheck finalists with the ordinary forecast.

### Slice 2: Publish the v2 contract and independent examples

- **Status:** merged in #55
- **Depends on:** Slice 1, solar-ridge/11
- **Merge:** on green

The [v2 contract](../emotiona/symbol-model/v2/README.md) defines symbol exchanges, calculations and file identity. Independent [examples](../emotiona/symbol-model/v2/examples.json) and [vectors](../emotiona/symbol-model/v2/vectors.json) cover both starters and the path from forecast to replay.

Rules:

- Use the shared v2 schema, exchanges and arithmetic vectors for both Rust and Studio. Dispatch by version and leave v1 readers and fixtures unchanged.
- Preserve exact, reduced return keys and exact marginal RTP. Keep sampled evidence distinct from observed draws, including run-only amounts at zero quota.
- Apply the [admission and arithmetic limits](../emotiona/symbol-model/v2/math.md#admission-and-arithmetic) before simulation. Keep the submitted plan separate from the sorted run union and verify the full trace and edited order.

### Slice 3: Derive awards and probabilities in Rust

- **Status:** merged in #65
- **Depends on:** Slice 2
- **Merge:** on green

The [Rust symbol engine](../../libs/emotiona/core/src/symbols/mod.rs) validates models, draws deterministic grids and forecasts Lines and Any Pays returns. It reconstructs winning cells and paid tiers on demand.

Rules:

- Build a `ValidatedModel` and call `admit` with the submitted seed, budget and pool size before reserving run storage. Supply weight changes in ascending symbol ID order.
- Use `draw_awards` for actual draws and `inspect_seed` for details. Keep the reduced `PayoutKey` when matching an award across tables.
- Use `forecast` for ordinary estimates and `search_trial_forecast` for trials. Read exact candidate RTP from `expected_rtp` and distinguish unseen amounts from impossible ones with `support`.

### Slice 4: Validate the symbol draft and service client

- **Status:** merged in #66
- **Depends on:** Slice 2, solar-ridge/15
- **Merge:** on green

The [symbol library](../../apps/emotiona/studio/src/symbols/index.ts) keeps editable drafts separate from submitted snapshots. It validates v2 forecasts, plans and runs against the [shared contract](../emotiona/symbol-model/v2/README.md), including exact marginal RTP, fills and shuffled seed order.

Rules:

- Keep the whole `SymbolDraft` in Undo, including raw text, paths and dormant tiers. Use `prepareSymbolForecast` for the active model and `prepareSymbolPlan` for the full request.
- Supply a transport that posts the serialized body with its abort signal. Invalidate pending work on edits and game changes. Generate only from the displayed plan returned by the same client.
- Read draw indices against the run’s key table. Join quotas by exact return and give unseen run-only keys zero quota.

### Slice 5: Draw paylines and resize the game grid

- **Status:** merged in #51
- **Merge:** on green

Added a fixture-backed payline editor with keyboard and touch controls, template previews, reversible grid resizing and separate Undo steps for path and direction edits.

Rules:

- Supply the grid and line limits from the host. Keep the draft, its tiers and Undo history together across edits.
- Store zero-based rows in left-to-right column order for every direction. Resize from the top left, leaving new columns unassigned and retaining out-of-grid rows for repair.
- Use `validatePaylines` before applying Lines. A null path result requires repair or template replacement. Check `affectedTierIds` against the active mode and preserve dormant tiers.

### Slice 6: Fit, generate and check symbol pools

- **Status:** merged in #78
- **Depends on:** Slice 3
- **Merge:** on green

The [Rust symbol engine](../../libs/emotiona/core/src/symbols/mod.rs) fits quotas, estimates supply and generates reproducible pools. It reports projected and observed metrics and keeps the complete draw history even when a pool fills early or runs short.

Rules:

- Use `ValidatedModel::plan` and `ValidatedModel::run` with the same `symbols::RunSpec`. Explicit quotas change selection and projected metrics. The fitted counts still set the target variance.
- Read `draw_keys`, fills and observed counts against `Run::keys`. Join the original plan by exact payout and give run-only amounts zero quota.
- Preserve the distinction between unseen and impossible payouts. Use the five unrounded checks to classify the result. A miss still yields a diagnostic run.

### Slice 7: Author symbols, awards and quotas together

- **Status:** merged in #80
- **Depends on:** Slice 4, Slice 5, visual-configuration/2
- **Merge:** on green

The [symbol editor](../../apps/emotiona/studio/src/symbols/editor/index.ts) combines Lines and Any Pays authoring with grid examples, read-only payout odds and quota review. The [isolated fixture](../../apps/emotiona/studio/src/symbols/editor/fixture.tsx) uses illustrative projections and leaves the live workspace unchanged.

Rules:

- Key the editor by editing session, pass the complete `SymbolDraft` back on every change and restore the last applied draft on Cancel. Keep dormant paths, raw tiers and stable symbol IDs together for Undo.
- Supply a stable `SymbolEditorProjection` scoped to the session and forward abort signals. Use `editorForecastFromService` and `editorPlanFromService` for live results and keep the displayed plan’s original submission for generation.
- Reconcile explicit counts by exact return key. Keep unseen sample outcomes distinct from impossible payouts and require repair or a return to fitted counts before Apply.

### Slice 8: Serve bounded symbol plans and runs

- **Status:** merged in #83
- **Depends on:** Slice 6, solar-ridge/2
- **Merge:** on green

The [symbol service](../../apps/emotiona/api/README.md#symbol-calculations) serves authenticated forecasts, plans and runs under `/api/v2`. The [shared exchanges](../emotiona/symbol-model/v2/examples.json) cover complete pools, shortages, empty runs and payouts unseen in the forecast.

Rules:

- POST just `versions` and `model` to `forecast` while editing. Send the same complete spec to `plan` and `runs` and verify the embedded plan matches.
- All three operations share the run limit. On `service_busy`, use `Retry-After` before retrying. A disconnected calculation keeps its slot until it finishes.
- Decode `drawKeys` as big-endian u16 indices into the run's `keys` and `shuffledSeeds` as big-endian u32 IDs. Keep the two orders separate.
- For a frozen fit, send the original weights in symbol ID order and the original keyed counts in both `fitBasis.quotas` and `quotas.counts`. The service uses the original fitted variance and checks supply against the current weights.

### Slice 9: Generate and understand a symbol run in Studio

- **Status:** merged in #91
- **Depends on:** Slice 7, Slice 8, visual-configuration/3, solar-ridge/16
- **Merge:** on green

Personal games can switch between Fixed payouts and Symbols in [Targets](../../apps/emotiona/studio/src/targets/symbol-targets.tsx). The [workspace](../../apps/emotiona/studio/src/workspace.tsx) keeps separate drafts and immutable run snapshots. Playback and Overview show grouped results, exact payouts and shortfall recovery for both symbol modes.

Rules:

- Scope each editing session to its game and client. Abort superseded requests, honor `Retry-After` and generate from the displayed plan’s original submission only.
- Use the [symbol adapters](../../apps/emotiona/studio/src/symbols/live-run.ts) to join quotas by exact return. Give run-only keys zero quota. Use integer award totals for chart calculations and keep grouped ranges for display.
- Read draw indices against the run’s keys. Follow draw order in Playback and shuffled retained IDs in Overview convergence.
- Preserve run numbering across models. Keep symbol work in memory and signal it with `onSessionOnlyChange`. Enable actions only for versions they support.

### Slice 10: Explain a seed and edit the retained order

- **Status:** merged in #97
- **Depends on:** Slice 9, solar-ridge/5
- **Merge:** on green

[Buckets](../../apps/emotiona/studio/src/symbols/symbol-buckets.tsx) shows the grid, winning components and retention reason for a symbol draw. Members can swap seeds with the same exact return and undo edits without changing Playback or aggregate metrics.

Rules:

- Send the immutable spec and one in-budget seed to `/api/v2/detail`. Check the evidence against the run's exact key and ignore late responses after a game or run change.
- Submit the entire ordered history to `/api/v2/swaps`. Apply [`edited_order`](../../libs/emotiona/core/src/symbols/edits.rs) to the original run. Each valid replacement takes the current retained seed's shuffled slot. An empty history restores the original order and fingerprint.
- Keep the session run ID and original Playback. Use the edited order for membership and the [v2 fingerprint](../../apps/emotiona/api/src/v2/edits.rs) for the ordered edits. Show Edited and pre-swap Playback while the history is nonempty.

### Slice 11: Export and verify versioned symbol runs

- **Status:** merged in #107
- **Depends on:** Slice 10, solar-ridge/6
- **Merge:** on green

Members can review all five checks and export a symbol pool or diagnostic. [Replay](../../apps/emotiona/api/src/v2/bundle.rs) regenerates the run from the file and verifies its evidence before [Studio](../../apps/emotiona/studio/src/symbols/files.ts) opens it.

Rules:

- Dispatch by the file version. Send the original JSON to the matching reader. Only v2 replay accepts a 16 MiB request. Keep the v2 export request within 64 KiB and the replay response within 8 MiB.
- Preserve the submitted spec, including explicit counts and the original fit basis. Hash it with the current plan’s resolved quotas and ordered swaps using the [v2 fingerprint](../emotiona/symbol-model/v2/README.md#files-and-math-identity). Keep presentation and session identifiers outside the hash.
- Use the regenerated run for Playback and the verified edited order for membership. Match games by UUID. Give a same-game import a fresh session-only run ID without inferring a source. Keep foreign replays read-only.

### Slice 12: Search symbol frequencies without moving the goal

- **Status:** merged in #96
- **Depends on:** Slice 9, solar-ridge/7, solar-ridge/17
- **Merge:** on green

Studio can [search symbol weights](../../apps/emotiona/studio/src/symbols/search/symbol-search.tsx) and generate a separate variant from the source or a rechecked alternative. The [search service](../../apps/emotiona/api/README.md#symbol-calculations) ranks proposals by the unrounded supply estimate and keeps the source unless an alternative strictly improves it.

Rules:

- Send the original generation inputs without swaps to `POST /api/v2/search`. For an edited run, wait for **Use original run for search**. Link the new run to its immediate source with `sourceRunId` and start it without swaps.
- Select only the source or a finalist with a supported ordinary forecast. Use its rechecked estimate and verify the selected plan before generation.
- Preserve the first `fitBasis`, its explicit counts and the original target variance through generation, further searches and replay. Join quotas by exact return. **Edit and refit** leaves the frozen comparison.

### Slice 13: Compare actual returns across models

- **Status:** merged in #106
- **Depends on:** Slice 9, solar-ridge/8
- **Merge:** on green

[Compare](../../apps/emotiona/studio/src/compare/compare.tsx) shows how two runs from the same game differ in settings, estimated and observed fill, candidate and retained results, and shared seed IDs. Fixed-payout pairs stay on v1. The [v2 comparison service](../../apps/emotiona/api/README.md#symbol-calculations) handles pairs that include a symbol run.

Rules:

- Offer available runs from the same game ID. Only preselect a variant’s available source. Validate both game IDs before regenerating either run from its original inputs and ordered swaps.
- Align the union of exact normalized returns, including v1 half-stakes. Distinguish a missing plan key from a zero quota and an unseen forecast from an observed zero. Use each run’s own quotas and subtract baseline from active before rounding.
- Count shared seed IDs after edits and divide by the active retained count. A shared ID can produce different grids and returns.

### Slice 14: Verify the combined Studio workflow

- **Status:** merged in #111
- **Depends on:** Slice 11, Slice 12, Slice 13, solar-ridge/9, visual-configuration/4
- **Merge:** on green

The [member guide](../emotiona/symbol-model/README.md) and [desktop and phone journeys](../../apps/emotiona/studio/e2e/symbol-workflow.spec.ts) follow a short pool through inspection, a swap, search, comparison, replay and Undo. Studio Help explains both symbol modes, and the baseline picker fits a 320px screen with an edited source selected.

Rules:

- Use the [study inputs](../../apps/emotiona/studio/e2e/symbol-workflow-study.ts) to check exact and estimated odds in both modes. Trial 2 lowers the estimate from 334 to 265 draws. Both runs retain 17 of 20 seeds and share 16 after the swap.
- Keep the [13-stop tour](../../apps/emotiona/studio/e2e/tour.spec.ts) on its [v1 inputs](../emotiona/solar-ridge/reference/runs.json). Check that leaving the tour or a foreign replay restores the personal run and its paused draw.

## Considered and set aside

- Editable amounts in the nine-bucket engine would still leave the match rules unable to explain a seed.
- Directly adjusting derived payout odds could create a distribution no permitted symbol weights can produce.
- Exhaustive evaluation of every grid scales poorly. Six symbols on 5×3 already give 470,184,984,576 grids. Independent per-line sampling loses joint wins. The bounded estimator samples whole grids instead.

## Delivery and risks

Use focused failing cases for each behavior, then the applicable Cargo, Vitest and Playwright checks and `corepack pnpm check`. Follow the [contributor instructions](../../AGENTS.md) for isolated previews, branch policy and current-head CI. Test the changed journeys locally and leave the full browser suite to CI. Keep the existing builds independent. A plan merge authorizes no implementation or deployment.

A small change in sampled support can shift fitted counts. Show those changes before Apply and preserve the forecast version for replay. Many keys can make exact quotas unwieldy. Use searchable or paged detail and show nonzero quotas first while keeping every key accessible. Benchmark before setting limits, reject unsupported work explicitly and preserve drafts on failure.
