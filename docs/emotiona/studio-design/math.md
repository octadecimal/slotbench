# Mathematics and execution

[Master design](README.md) · [Game and Studio](game.md) · [Planning map](roadmap.md)

## Invariants

- One paid round costs **1×**. A 5× award always means five times the original wager, including during a feature. More paylines add opportunities without rescaling awards. Currency, denomination and bet conversion belong outside the engine. Keep defined values and payout keys exact. Separate numerical precision from permitted authoring increments.
- A seed plus the resolved definition, random stream and engine versions reproduces a complete paid round, including all intermediate events, features and retriggers. Configuration, seed and event identity must survive export and independent verification. Presentation-only edits must not change mathematics.
- **Natural** is the distribution from the game's own source and rules. **Planned** is the intended complete-round payout distribution. **Final** is what sampling the verified weighted pool delivers. Label provisional results. A targeted search proves existence, not unbiased probability.
- A hit returns more than zero, a profitable round more than 1×, break-even exactly 1× and a partial return between zero and 1×. Net loss includes zero and partial returns. Avoid ambiguous “win frequency” labels.
- Distinguish mathematical support, collected population and sampling probability. A proven impossibility needs evidence. No discovery yet, budget exhausted and impossible are different states.

## Targets and fitting

Apply valid Targets edits immediately. Update the charts and highlight all affected ranges live. Group one slider gesture or field edit and its automatic balancing into one undo action. Keep the last valid mix visible during an invalid edit and explain the conflict. The two-range balancing algorithm, fixed totals and sample feature allocation in the study are illustrative. Game-level reachability remains a separate check.

Begin with broad disjoint payout ranges, then drill into exact total returns, award compositions or winning patterns, and individual outcomes. Explicit exact allocations consume the parent budget. Allocate only the residual to flexible siblings. Define interval endpoints, including 0×, 1× and the cap. Avoid double-counting overlapping symbol filters. Each outcome must have one unambiguous place in any probability partition.

Set probabilities, diversity or population requirements and RTP contributions independently subject to feasibility. The expected return from a bucket equals its probability times its conditional mean. With probability in percent and mean in wager units, the product is RTP percentage points. A 2% slice at 5× contributes 10 points. Locking two determines the third when defined. Zero mass has no conditional mean. Validate reachable discrete returns, integer populations, bounds, locks and totals. A 30% hit rate with minimum 5× implies RTP at least 150%. Explain conflicts and show actionable adjustments without silently relaxing hard settings.

An illustrative mix from the discussion follows. Means summarize the distribution within each range. They need not be single achievable payouts.

| Total return | Round chance | Mean | RTP points |
| --- | ---: | ---: | ---: |
| Zero | 65% | 0× | 0 |
| Above zero to below 1× | 15% | 0.4× | 6 |
| 1× to below 5× | 17% | 2× | 34 |
| 5× to below 20× | 2.5% | 10× | 25 |
| 20× to below 100× | 0.45% | 40× | 18 |
| 100× and above | 0.05% | 260× | 13 |
| Total | 100% | 0.96× | 96 |

Treat overall RTP, volatility, hit rate, tail frequencies, maximum win and feature targets as related constraints. Offer starting volatility profiles. Comparative charts should expose distribution shape, probability and contribution. Show achieved values alongside requests. For feature attribution, count each award once. At one entry per 150 rounds and a 37.5× mean per entry, Free Spins contributes 25 points. Base 66 plus Free Spins 25 plus Hold & Spin 5 gives 96. Define whether retriggers extend one visit and distinguish entry probability from expected entries per round. Per-feature distributions must reconcile jointly with complete rounds.

Maximum-win policy is configurable. Default to hard cap and end immediately. Also allow capped continuation, natural-limit design or excluding over-cap rounds from the retained pool. At 4,800× plus 700× under a 5,000× hard cap, award 200× and finish. Report theoretical uncapped maximum where determinable, configured cap, observed maximum and cap frequency separately.

## Two optimization stages

**Optimize review.** Basic defaults to a single preset for closest RTP, closest hit rate, fewest edits or most diversity. Advanced exposes relative weights for the same four goals. Retain custom values across mode changes. Zero ignores a goal. Require at least one nonzero weight. Scope and hard constraints filter eligible candidates before soft ranking. Rerank live with a visible score breakdown. Distinguish reranking existing solutions from running a new search. The sample scores and convergence curves are illustrative. Define normalization and tie handling during planning.

Compare the current game, candidate and target, with animated convergence, parameter diffs and warnings for rebuilt strips. Offer explicit Apply and Undo for a whole fit, preserving the prior strips. Keep the planned mix unchanged. Immediate application in Targets does not authorize a candidate change.

1. Game fitting adjusts permitted unlocked awards, frequencies, clustering, strip order and eligible distributions toward the requested natural math. Preserve game structure unless explicitly adjustable. Support automatic, hard locks, bounded settings and prioritized soft preferences. Give live diagnostics, explicit candidate acceptance by default and opt-in continuous adjustment for selected groups. Compare alternatives by distance to target, original game changes, variety, simplicity and dependence on weighting. Suggest ways to enable unreachable awards and preview consequences.
2. Pool fitting selects and weights replayable seeds to deliver the plan. By default preserve natural characteristics where possible. Allow tolerances, priorities and explicit targets for observed frequencies by reel, stack and winning-pattern distributions, multi-line wins, symbol contributions, feature composition, repetition and losing-grid variety. Show differences against the natural baseline. Do not alter later probabilities in response to session history.

A leaf's probability is the product of its conditional shares along its path. Normalize sibling weights within their parent's allocation and protect pinned mass. If 10× has 1% probability, an individual seed with 2% of that bucket has 0.02% unconditional probability. Equal-weight pools are a special case. A 1-in-10-million jackpot can be represented by ten outcomes within a 100,000-seed pool without assigning each seed equal probability. A positive target needs an eligible outcome. Reweighting cannot manufacture missing diversity.

## Computation and evidence

Choose analytical methods or exact enumeration where practical, simulation for large spaces, targeted discovery for rare events and exact final-pool analysis. Label method, uncertainty, evidence and convergence. Preserve calculation settings and allow advanced controls, feasibility diagnostics and reverse-solving. A confidence interval for sampled results cannot certify an unobserved outcome as impossible.

Run persistent server-side workers against immutable snapshots. Support browser disconnect, job progress, cancel and retain partial evidence, pause, restart, extend budgets, retry missing buckets and reject stale updates. Consider preview, standard, thorough and custom budgets covering time, seeds, iterations, convergence, diversity, uncertainty and resources. Reuse compatible indexed outcomes by definition and evaluator identity. Track distinct seeds, grids, patterns, award composition, event sequences and full experiences separately.

Preserve filling buckets, live history, rates, missing counts, provisional return, variety, pause, seek, speed and reduced-motion behavior. Omit sound controls from Generate. Distinguish watching recorded discovery from controlling an actual job. A budget expiry yields partial evidence and suggested next actions. Never relabel a shortfall as success.

## Analyze, experiment and deliver

Generate defaults to automatic pattern weighting. Keep manual fine-tuning inside the bucket inspector. Selecting an exact return opens its weight controls in place of the list. Keep the payout chance and RTP contribution visible, indicate customized shares and allow returning to the list. Weight changes within a payout must preserve its total probability. Distinguish incomplete seed quotas from missing payout probability and let the designer extend a targeted search without losing collected seeds.

Use the grouped Analyze navigation (study B). Results contains Overview, Distribution and Sessions. Breakdowns contains Symbols & Lines, Features and Pool Diversity. Experiments contains Convergence, Compare Runs and Parameter Sweep. Show a left sidebar on wide screens and the same groups above the content on narrower screens. Keep the contextual inspector available. Distinguish fixed run data, estimates with uncertainty and simulated session results.

- Analyze exact or estimated distributions, contributions to RTP and variance, hit breakdown, mean, standard deviation, coefficient of variation, skew, percentiles, tail odds, maximums, feature frequencies, uncertainty and convergence. Define volatility units before comparing games.
- Simulate independent rounds from natural math or the retained pool. Show cumulative return, drawdowns, streaks, features, largest wins, realized RTP and session percentiles. Replay representative and outlying sessions. Keep simulations descriptive.
- Autosave drafts. Reuse identical immutable snapshots. Keep named revisions, forked experiments, diffs, selective adoption, side-by-side outcomes and parameter sweeps. Separate job, revision and result. Invalidate only where dependencies justify it. A paytable change can affect feature flow. Re-evaluate accordingly. Keep lightweight summaries and provenance. Make heavy pools and traces subject to explicit retention settings with bookmarked results protected.
- Personal reusable games and components include symbols, line sets, strips, tables, behaviors, mixes, constraints and distributions. Map dependencies and validate imports from sheets, CSV or definitions. Independent copies with origin metadata are the proposed default.
- Verify required math, replay, reachability, probability mass and mandatory quotas separately from preferences. Classify verified, verified with deviations, incomplete and invalid. Seven seeds can carry the intended probability for ten but cannot satisfy a mandatory count of ten. Verified exports require all mandatory checks. Development exports may relax only disclosed seed diversity requirements. Both package types require complete, valid math and deterministic replay.
- Export a versioned game definition, seeds, exact effective odds, complete event sequences, math summary and verification manifest. Each outcome supplies every grid, winning position, transformation, transition, counter, multiplier, intermediate award and final return needed for presentation without executing the math. Include revision, engine settings, integrity evidence and unresolved requirements. Studio's generic player should consume the same events in natural, pool, selected, scenario and automated playback modes.

## Export review

Always enter Export on **Readiness**, including for a completed run. Keep the selected revision and run visible across Readiness, Package and Round replay. Changing runs refreshes eligibility and evidence. Expand each check to see the measured result, requirement and any gap. Never let a previous selection bypass a failed check.

| Run evidence | Verified | Development |
| --- | --- | --- |
| Mandatory checks pass | Available | Available |
| 197 of 200 required 900× seeds, full 0.01% probability represented | Blocked | Available with the missing count disclosed |
| Deterministic replay mismatch | Blocked | Blocked for this run |

Package previews the manifest, resolved definition, frozen targets, weighted pool and complete rounds. Keep identity, verification status, gaps, exact odds and essential math in the core package. Allow omitting the detailed math report and supporting replay evidence. See the [consumer archive format](../../../libs/emotiona/export/README.md) for the released files.

Round replay pairs the grid and running total with the ordered events and selected event payload. A newly opened round starts at its first recorded grid. An event without a grid says so, and the board never fills one in. In the sample, the paid spin awards 2× and two free spins add 1× and 2×. A consumer should reconstruct the 5× result using the delivered events alone. Keep these events even when the optional replay evidence is omitted.

A missing seed count and missing probability coverage require separate checks. Run 09 demonstrates only the former. Never silently redistribute unrepresented probability or claim the incomplete pool delivers the target RTP.

### Required checks before download

For both package types, require a valid outcome for each positive allocation, exact total probability of one, the intended distribution, RTP within mandatory tolerance, valid outcomes and deterministic replay. Missing coverage blocks export even if redistributing that mass would preserve RTP. Keep partial results available inside Studio for diagnosis and further generation. In the seed shortfall example, the 197 retained seeds still carry the full planned 0.01%.

Serialize the candidate package, then read it back using the consumer format. Validate the manifest, file integrity and references, recompute the distribution and RTP from the delivered weights, and replay every retained seed against the delivered definition and events. Compare with the approved run. Release only the exact bytes that passed. A failed or unfinished check blocks download. Optional reports never disable verification. Test with a changed weight, a missing round and a mismatched award introduced after serialization.

## Separate proposal for a counter across paid rounds

Choose small cyclic strips in Game and one marker in Grid Effects. Exclude features and repeats. The host keeps counters from 0 to 6 by player, game revision and stake. Start at zero and restore on resume or stake return. Add visible markers once per initial grid. Below seven, save the sum.

At seven or more, reset to zero, discard excess and use Mystery to convert every marker to a wild before evaluating wins. Keep wilds off the strips. With five saved and two revealed, conversion alone pays 0× without a winning line. The proposed crossing prize is a flat 2×. To include it, enable wild own pay for a scatter with minimum one and one 2× award at count one. Exclude the wild's own line awards. Allow substitution and overlap and sum both rules. Pay 2× once or 12× with a 10× line. Require a cap in wager multiples covering the largest combined award.

Version replay and the package together. Bind entry and exit counters to seed, revision, normalized wager, rules and events. Reject stale state. The host commits wager, settlement and counter atomically under the original round ID. Retries return the same result without another debit, award or advance. Test concurrency, interruption and stake switching. Preserve existing versions.

Enumerate all stops. Reject games exceeding one million combinations or ten million path checks across both branches, or with seven unreachable from zero. Optimize scores both branches once per reveal. For each entry state, group by exit state and payout. Divide counts by total combinations. Verify exit probabilities and unit row sums. Block export unless every positive group has reproducible evidence meeting its distinct-seed minimum. Search up to 1,000,000 seeds per entry state, stop once every group is covered and stop if the request is cancelled. Studio names each search and cancels it by that name, because a proxy can keep the closed request open; the service orders it against the one write and reports a run already saved. It keeps this history in memory only, for ten minutes and 64 ended or early searches per account. About a search it has not seen run it confirms nothing, and Studio says that a run may still be saved. It still refuses such a search if it arrives while the record of its cancel is kept. Sample by exact group mass for the current state, then uniformly among distinct retained seeds within that group.

Playtest carries exit states forward. Analyze solves for exact rational stationary weights on the recurrent class reachable from zero, including periodic chains. Weight each state's mean return accordingly. Targets checks feasibility only. Disable payout reweighting and independent-spin variance estimates.
