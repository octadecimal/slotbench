# Studio game optimization

**Status:** complete
**Area:** Emotiona

Part of the [Studio 1.x design](../emotiona/studio-design/README.md).

[Planning index](../plans.md) · [Integration and ownership](../emotiona/studio-design/roadmap.md)

**Goal** Fit unlocked game parameters and explicitly adopt a candidate.

## Why

A payout plan can be reached by weighting while remaining difficult to discover. Designers need to see how changing the natural game affects that gap.

## Decisions

1. Make game fitting optional and keep pool weighting separate. (2026-12-15)
2. Share Basic presets and Advanced priorities. Require explicit application and grouped undo. (2026-12-15)
3. Bind candidate fitting to the active mathematical source. Rank only admissible snapshots measured using the same natural-odds method and, for sampled searches, the same recorded draws. (2026-12-15, [#190](https://github.com/octadecimal/emotiona/pull/190))
4. Reconstruct a candidate from its frozen source, verify its canonical math hash, and recheck the live source and target identities before applying changes in one draft revision. (2026-12-15, [#193](https://github.com/octadecimal/emotiona/pull/193))
5. Filter by the frozen scope and hard constraints before soft ranking. Priority changes rerank the existing eligible evidence locally, and applying a candidate remains a separate draft action. (2026-12-15, [#199](https://github.com/octadecimal/emotiona/pull/199))
6. Use a common bank of complete paid rounds for sampled comparisons. A required payout that goes unobserved leaves reachability unresolved and excludes that trial from adoption. (2026-12-16, [#212](https://github.com/octadecimal/emotiona/pull/212))

## Slices

### Slice 1: Bounded candidate search

- **Status:** merged in #190
- **Depends on:** studio-targets/3, studio-generation/2
- **Merge:** on green

Added an opt-in [Lines optimizer job](../../apps/emotiona/api/OPTIMIZATION.md) that compares immutable candidate snapshots for unlocked awards and reel counts.

Rules:

- Bind candidate fitting to the active mathematical source. Rank only admissible snapshots measured using the same natural-odds method and, for sampled searches, the same recorded draws.
- Preserve strip lengths, position and count locks, award increments, ties and order. Store each candidate as a delta with its own math hash against the frozen input. The initial driver accepts cyclic Lines.
- Record convergence and rejection reasons with the budget. A wall-clock stop retains completed evidence, and cancellation fences result publication.

### Slice 2: Comparison and adoption

- **Status:** merged in #193
- **Depends on:** Slice 1, studio-targets/2
- **Merge:** on green

The opt-in [Optimize editor](../../apps/emotiona/studio/src/optimize/fit-view.tsx) runs bounded cyclic Lines comparisons from the stage, a paytable row or the reel-stop Inspector. It displays current, planned and proposed odds, sample limits, convergence, and the selected candidate's award and reel changes. Applying the fit creates one undoable draft revision.

Rules:

- Reconstruct each candidate from the frozen source and verify its canonical math hash before enabling Apply. Recheck live source and target identities immediately before editing.
- Preserve targets, locks and all prior strip positions in history. Keep candidates with equal return independently selectable by snapshot identity.
- Retain measured evidence from a time-limited result and show a missing baseline explicitly. A cancelled or stale comparison cannot update the draft.

### Slice 3: Priority controls

- **Status:** merged in #199
- **Depends on:** Slice 2
- **Merge:** on green

The Optimize editor ranks measured candidates with four Basic presets and
Advanced weights. The selected candidate shows each normalized loss, its
weight, and the weighted mean.

Rules:

- Filter by frozen scope and hard constraints before ranking. Priority changes
  reorder the existing eligible evidence locally. The preview follows the
  leader until the designer selects a candidate. Apply verifies the selected
  candidate against the live draft and records a separate, undoable edit.
- Freeze the scales at search start. Divide absolute RTP and hit-rate gaps by
  5 percentage points without clipping, and divide changed parameters by
  eligible parameters. Diversity loss is the fraction missing from a goal of
  16 distinct round payouts, including zero.
- Compare exact weighted means and resolve ties by snapshot hash. Keep custom
  weights across modes and preset changes. Give at least one available goal
  a nonzero weight to rank or apply a candidate.

### Slice 4: Arrangement and distribution fitting

- **Status:** merged in #212
- **Depends on:** Slice 3, studio-game/7, studio-features/3
- **Merge:** on green

The [Optimize editor](../../apps/emotiona/studio/src/optimize/fit-view.tsx)
fits bounded length changes, order and clustering on one reel or one
eligible independent cell weight in the base game or an explicit Free Spins
override. It previews changes before applying one undoable revision.

Rules:

- Keep protected stops, counts and cyclic separation, stack and visibility
  limits. Move stops without changing counts, and resize only at the strip
  tail. Validate the configuration before ranking and adoption.
- Use a common bank of complete paid rounds for sampled comparisons.
  Reject incomplete trials and require an observation for any explicitly
  selected exact payout. Unobserved payouts leave reachability unresolved
  and receive advice outside the ranking.
- Freeze the source, Targets and hard constraints through reranking.
  Verify the candidate hash and live draft revision before applying, then
  restore the full prior draft with one undo. Keep the classic exact search
  for award and reel-count scopes.
