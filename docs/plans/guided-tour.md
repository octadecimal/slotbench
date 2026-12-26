# Guided tour introduction

**Status:** complete
**Area:** Emotiona

Expanded Dec 15, 2026 after the owner approved a three-section outline and asked the Emotiona batch to prioritize it. Slices 1–4 record the earlier tour work. Slices 5–9 deliver the expanded tour.

[Planning index](../plans.md) · [Help](studio-help.md) · [Studio navigation](studio-navigation.md) · [Saved games](saved-games.md) · [Reel strips](reel-strips.md#start-and-integration-order)

**Goal** A first-time visitor can explain what Emotiona helps slot designers make, predict how a draw fills a bucket, and follow Midnight Valley from a payout plan to a verified result they know how to save or share.

## Why

The [current tour](../../apps/emotiona/studio/src/tour/Guide.tsx) introduces Midnight Valley on the first card, reaches a 5,442-result shortfall on the fourth and defines a seed on the twelfth. [Help](../../apps/emotiona/studio/src/help/studio-help.tsx) starts with how often a spin pays and how much. Give the first two sections that same plain-language starting point and let the example apply those ideas.

Studio also supports Symbols, mixed run histories, portable replays, and shared games. A longer Midnight Valley example can show where these fit after the visitor understands the purpose of a pool.

## Decisions

1. Introduce Emotiona gently in the voice of Help. Show people around the app and explain how genetic algorithms help before getting into advanced topics. Requested Dec 15, 2026.
2. Within the first five to eight steps, a first-time visitor with no background should understand what the app does, what it's for, how it works and why it's exciting. The desired reaction is “wow that's cool”. Requested Dec 15, 2026. Under decision 5, the first seven cards teach the concepts and the example shows the payoff when the second run succeeds.
3. Withdraw the first pick and design from the finished Studio, including navigation and Game Settings. Requested Dec 15, 2026.
4. Ship the rebuilt tour in slices 3 and 4 before starting reel-strip authoring. Confirmed Dec 15, 2026. Both slices shipped before the reel build started.
5. Teach three sections in order: What is Emotiona, a bit more about how it works, and the Midnight Valley example. Define seeds, buckets, odds and genetic search before the example uses them. Let the example take more cards to cover the full Studio workflow. Approved Dec 15, 2026.
6. Prioritize the expanded tour in the Emotiona batch and merge its slices on green. Approved Dec 15, 2026.

- The optional odds exercise moved from stop 2 to stop 9 in [#126](https://github.com/octadecimal/emotiona/pull/126). The expanded outline in [#131](https://github.com/octadecimal/emotiona/pull/131) supersedes those stop numbers. Keep the exercise with the planned payout counts in Midnight Valley, after the introductory concepts.

## Build order

Start slices 5, 6 and 7 together. Slice 5 owns Guide, Sample, the card order and the fixed-payout workspace. Slices 6 and 7 own separate demonstrations with their own data. Each scene supplies stable card IDs and ordered target selectors scoped to its own root. On card entry the scene prepares the requested view, signals readiness once the target is visible, and lets the guide take focus. Preparation accepts the guide’s cancellation signal. Scene exit clears temporary interactions and aborts pending work. Slice 5 builds the controller to that contract and slice 8 connects the scenes to it. Slices 6 and 7 each mount their scene through a test-only entry excluded from release builds. This leaves the fixed-payout tour usable while the other scenes are built. Slice 9 inserts reel strips after Symbols once both the extended tour and live reel authoring are available.

The fixed-payout, Symbols and saved-game surfaces are available from `guided-tour/3`, `guided-tour/4`, `symbol-model/14`, `saved-games/5` and `studio-navigation/3`. The earlier reel prerequisite referred to merged tour slices 3 and 4. The running reel build can continue while the tour takes priority for ready dispatches. Watch for overlap in `workspace.tsx`, Guide, Sample, Help and the Studio browser journeys. Remove old stop-count assumptions early in slice 5. For overlapping changes, the later PR incorporates the earlier merge and exercises the tour on its resulting base. Reel enablement should verify whichever tour has landed by then. [Reel-strip build order](reel-strips.md#start-and-integration-order)

Use stable card identities and show the current section and card progress in compact text that fits at 320 px. Keep one teaching idea per card and make the guided path navigable through its own controls. Use the existing visual treatment and tour motion behavior. Midnight Valley stays isolated and temporary from entry through Finish. Explicit return restores the prior workspace, scroll and focus, with paused work still paused. Start no personal save, sharing change or download from navigation alone. Keep the plan, generation, search and comparison math in Studio's existing services and displays.

For each implementation slice, run `corepack pnpm check` and the affected Studio browser journeys before pushing. Verify an isolated feature-worktree preview at desktop and phone widths, share its test URLs and brief checklist, and keep it running through CI. Use each demonstration’s test-only entry until slice 8 connects it to the tour.

## Approved card outline

The card titles describe what each stop teaches. Final copy should use short sentences and explain on-screen terms in the same card where they first matter.

#### What is Emotiona?

1. **What does Emotiona help you design?** Decide how often a slot pays and how much. Emotiona helps build and test that mix of results.
2. **What are we making?** Introduce the pool as the collection of results to keep. A 3× payout pays three credits for every credit played.
3. **What do you do in Studio?** Set the mix, generate possible results, and check whether enough of each kind were collected.

#### A bit more about how it works

1. **A seed lets you replay a result.** Each draw uses a starting number. The same seed and settings recreate the same result.
2. **Buckets give results a place to go.** A 3× payout fills a spot in the 2–5× bucket. If that bucket needs two, a third cannot fill a different bucket's empty spot.
3. **Odds affect how long it takes.** The plan says what to keep. The odds say how likely each payout is on a draw. One hard-to-fill bucket can hold up the pool.
4. **How does a genetic algorithm help?** Estimate which sets of odds could fill the pool faster, mix promising sets, make small random changes and repeat. Keep the planned counts fixed.

#### An example case — Midnight Valley

Build the first pool.

1. **Set the goal.** Collect 100,000 results in 110,000 draws. Explain hit rate, return to player (RTP) and volatility in plain language in Targets.
2. **Turn the targets into a plan.** See the planned payout counts. Try the odds slider and see how changing one chance affects the estimated draws.
3. **Watch the first run.** Pause and scrub the 110,000-draw Playback. Follow a bucket as it fills, then see an extra result count toward all draws while the kept count stays fixed.
4. **Find what’s missing.** See the 5,442-result shortfall in Overview, compare drawn and kept results, and follow one deficit to the bucket for 3× payouts.

Improve and inspect the result.

5. **Search for better odds.** Follow Optimize and read its result as a prediction.
6. **Test it and compare.** Run the new odds with the same 110,000-draw limit, compare the observed fill at 101,960 with the short run, and use Run to revisit either result.
7. **Follow one spin.** Open the earlier reference run with more draws to inspect a rare payout. Filter kept and discarded results in Buckets, find the seed that paid 150×, and replay its original draw.
8. **Swap a result and undo it.** Exchange two eligible seeds with the same payout, see the history and recognize why the counts stay fixed, then undo the edit.

Build a version with symbols.

9. **Give Midnight Valley a symbol grid.** Show where the grid, symbol frequencies and awards come from in Configure symbols.
10. **See two ways to win.** Use one example grid to explain matches on Lines and matching symbol counts anywhere in Any Pays.
11. **Read the forecast, then generate.** Show what the rules are expected to produce, identify estimates, see how planned counts are fitted, then inspect a generated seed and its awards.
12. **Improve the symbol version.** Test a new set of symbol frequencies in a separate run and compare actual payouts with the source Symbols run and the fixed-payout version.

Check, keep and share the work.

13. **Check the finished pool.** See why the completed run passes and what a failed check points to on the original short run.
14. **Export and reopen a run.** See the difference between a pool and a diagnostic export. Use Open replay to recreate and verify a sample result from its file.
15. **Pick up where you left off.** Show what autosave keeps in a personal game, how Open game restores an earlier workspace, and where to find previous runs.
16. **Share a result.** Show where the owner chooses visibility in Game Settings, what a signed-in reader sees in a public game, and how Copy run creates an independent copy.

Finish by pointing people to Help and Explore Solar Ridge for practice. Insert the reel-strip walkthrough after Symbols once reel authoring is available in Studio.

## Slices

### Slice 1: Show why the search helps before teaching the controls

- **Status:** superseded by [Slice 3](#slice-3-show-how-a-designer-fills-the-pool)
- **Merge:** on green

Withdrawn in [#104](https://github.com/octadecimal/emotiona/pull/104). The local draft never shipped. Its navigation assumptions predate the new header.

### Slice 2: Explain what changes in the optional odds exercise

- **Status:** superseded by [Slice 4](#slice-4-explain-the-optional-odds-experiment)
- **Merge:** on green

Withdrawn in #104. [#103](https://github.com/octadecimal/emotiona/pull/103) closed without merging. Preserve its examples and test evidence for comparison.

### Slice 3: Show how a designer fills the pool

- **Status:** merged in #126
- **Merge:** on green

Midnight Valley shows how a designer collects a planned mix of payouts. The first eight stops follow a shortfall, a genetic search and a test of the new odds. Five more stops cover the optional odds exercise, playback, distributions, seed replay and Checks.

Rules:

- Keep the first eight stops read-only and move the optional 100×+ odds exercise to stop 9. This supersedes the earlier placement at stop 2 in solar-ridge/9 and visual-configuration/4.
- Keep one ordered list of stops with stable identities. Reuse the three [reference runs](../emotiona/solar-ridge/reference/runs.json) and one search on Back. Discard exercise edits on every exit and keep replay within stop 12.
- Distinguish the 100,348-draw estimate from the observed fill at 101,960. Compare the two 110,000-draw runs with the original short run as baseline. Explain that the all-draw percentage includes discards and the planned payouts stay fixed.
- Keep the sample isolated. Restore the entry workspace, scroll and focus on exit. Finish reveals only the sample’s navigation with Checks selected. Export only on request.

### Slice 4: Explain the optional odds experiment

- **Status:** merged in #125
- **Merge:** on green

The [practice slider](../../apps/emotiona/studio/src/tour/PlannedMixExercise.tsx) explains how the odds affect the estimated draws needed for the same payout counts. Its readout labels candidate RTP for all draws and retained RTP for kept results.

Rules:

- Start from the validated original draft wherever the exercise appears. Discard temporary changes on exit and ignore late planning responses.
- Keep the explanation outside the polite readout and give each projected value its own element. Keep the slider and tour actions reachable together at 320 × 640.

### Slice 5: Teach the basics and rebuild the fixed-payout journey

- **Status:** merged in #137
- **Merge:** on green
- **Depends on:** Slice 3, Slice 4

Seven short examples introduce payout pools, seeds, buckets, odds and genetic search. Midnight Valley then follows a shortfall through optimization, comparison, replay, a reversible swap and Checks. The [guide](../../apps/emotiona/studio/src/tour/Guide.tsx) uses a shared [scene contract](../../apps/emotiona/studio/src/tour/scene.ts) for ordered targets and section progress.

Rules:

- Use stable card IDs. Prepare each target inside its scene root before focusing the guide. Cancel pending work on exit and ignore late responses.
- Reuse the three [reference runs](../emotiona/solar-ridge/reference/runs.json) and one search on Back. The short 110,000-draw run supplies the first Playback, Overview, failed Checks, search source and comparison baseline. The new odds predict 100,348 draws and fill the pool at draw 101,960 under the same limit.
- Introduce the 500,000-draw run for seed 50,430. Practice swaps on a temporary copy. Keep the odds slider and swap optional and discard edits whenever the visitor leaves their card.
- Finish opens the optimized run’s Checks. Return restores the prior workspace.

### Slice 6: Demonstrate Symbols with a second version of Midnight Valley

- **Status:** merged in #133
- **Merge:** on green
- **Depends on:** symbol-model/14

The four [Symbols cards](../../apps/emotiona/studio/src/tour/symbols/cards.ts) use a smaller Midnight Valley study with 20 places and 100 draws. The [standalone scene](../../apps/emotiona/studio/src/tour/symbols/SymbolsScene.tsx) shows how the rules score one grid, then compares a new set of weights with the original Symbols run and a fixed-payout run.

Rules:

- Prepare each ordered target inside the scene root before moving guide focus. Cancel pending preparation and discard temporary editor changes on exit. Keep the preview entry out of release builds and personal games untouched.
- Use seed 48,362 for Lines and Any Pays. Three lemons pay 10× across two stakes on Lines. Four lemons on the same grid pay 20× on one stake in Any Pays.
- Keep the planned payout counts fixed when Cherry’s weight rises from 10 to 11. The estimate falls from 334 to 265 draws, while both runs keep 17 results. Verify the study and both same-game comparisons against the [shipped services](../../apps/emotiona/studio/e2e/tour-symbols-service.spec.ts).

### Slice 7: Teach replay files, saving and sharing in a temporary sample

- **Status:** merged in #135
- **Merge:** on green
- **Depends on:** saved-games/5, studio-navigation/3

The [standalone scene](../../apps/emotiona/studio/src/tour/keeping/KeepingScene.tsx) teaches replay files, autosave and sharing in three Midnight Valley cards. Its [test preview](../../apps/emotiona/studio/tour-keeping.html) stays outside release builds. Slice 8 connects the scene to the guide.

Rules:

- Follow `export-replay` with `open-game` and then `share-result`. Prepare each target inside the scene root before moving guide focus. Abort pending work and clear the examples on exit.
- Use `useKeepingReplayControls` to place file actions and verification results inside the guide’s focus trap while the sample workspace is inactive.
- Use the optimized pool and the short-run diagnostic. Download only on request and verify the selected file through Studio’s replay service. Keep the reopened result inside the tour.
- Use synthetic account examples only. Drafts stay private. Signed-in readers can copy completed public runs into independent games. Tour actions never create, save, copy or change the visibility of a real game.

### Slice 8: Join the full Midnight Valley walkthrough

- **Status:** merged in #140
- **Merge:** on green
- **Depends on:** Slice 5, Slice 6, Slice 7

The [guided sample](../../apps/emotiona/studio/src/tour/Sample.tsx) takes Midnight Valley from fixed payouts through Symbols, Checks, replay files, saved games and sharing. Finish opens the optimized run’s Checks and points visitors to Help and Explore Solar Ridge.

Rules:

- Insert new examples after Symbols and before Checks. Route stable card IDs through [TourScene](../../apps/emotiona/studio/src/tour/scene.ts) and keep the fixed workspace mounted so Back and Finish reuse its runs and search.
- Keep the background inert while guiding. Put replay controls and verification inside the guide. Opening the chooser alone makes no request and downloads nothing.
- Keep each target and its explanation readable together at 320 × 640. Check both directions across scene boundaries in the [tour journey](../../apps/emotiona/studio/e2e/tour.spec.ts).
- Skip and Return restore the original URL, run, paused draw, draft, scroll and focus without account writes. Cover Welcome, a personal game and a [public reader](../../apps/emotiona/studio/e2e/saved-games.spec.ts).

### Slice 9: Add a reel-strip version of Midnight Valley

- **Status:** merged in #147
- **Merge:** on green
- **Depends on:** Slice 8, reel-strips/10

Five [Reel strips cards](../../apps/emotiona/studio/src/tour/reels/cards.ts) follow Symbols. Grouping the cherries on Reel 1 lowers the forecast hit rate from 68.75% to 65.625% with the same symbol counts. Seed 48,365 shows how Reel 2 wraps from stop 3 to stop 0.

Rules:

- Keep the reorder temporary and its controls inside the guide. Clear edits on exit. Return to fixed payouts for Checks, replay and saving.
- Keep the four planned wins fixed. Optimize strip order predicts six draws instead of seven. The separate variant fills at draw 10 and its source at draw 6.
- Reproduce the recorded forecasts, seed, search, runs and comparison through the [shipped services](../../apps/emotiona/studio/e2e/tour-reels-service.spec.ts). Keep the sample independent of personal games.
