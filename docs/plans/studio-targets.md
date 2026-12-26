# Studio payout targets

**Status:** complete
**Area:** Emotiona

Part of the [Studio 1.x design](../emotiona/studio-design/README.md).

[Planning index](../plans.md) · [Integration and ownership](../emotiona/studio-design/roadmap.md)

**Goal** Edit a payout mix from broad ranges down to exact returns while conserving probability.

## Why

A count of retained seeds alone cannot express a rare award. A designer also needs to see when requested probabilities and available pays conflict.

## Decisions

1. Keep the planned mix first-class, with broad ranges and exact payout drill-down. (2026-12-15)
2. Apply valid edits immediately with one undo for the whole rebalance. (2026-12-15)
3. Separate probabilities, contributions and diversity from natural reachability. (2026-12-15)
4. Include both broad ranges and individual exact payouts in the first playable milestone. (2026-12-15)
5. When prior flexible shares provide no eligible allocation basis, carry unresolved probability forward explicitly. Development may disclose and relax a distinct-seed shortfall. Grid, pattern, and experience shortfalls remain blocking. (2026-12-15, [#170](https://github.com/octadecimal/emotiona/pull/170))
6. Only positively weighted keys contribute coverage or diversity evidence. Discovery readiness and export eligibility remain separate. Whole-range minima include positive exact carve-outs, while remainder minima cover only positive remainder allocations. (2026-12-15, [#182](https://github.com/octadecimal/emotiona/pull/182))
7. Reconcile feature, pattern, tail, and dispersion targets jointly over completed rounds. Attribute credited awards once. Treat overlapping tags as filters. Saved round-target intent contributes to target identity. Payout-only discovery requires explicit, revision-scoped opt-in when round targets are applied. (2026-12-16, [#206](https://github.com/octadecimal/emotiona/pull/206))

## Slices

### Slice 1: Allocation ledger

- **Status:** merged in #170
- **Depends on:** studio-foundation/2
- **Merge:** on green

Added an [exact Lines allocation ledger](../../apps/emotiona/studio/src/model/lines-allocation.ts) for zero, positive payout ranges and exact payouts. The six published ranges reproduce 96% RTP exactly.

Rules:

- Use v1 Lines millionth-of-wager payout keys. Positive ranges include their lower endpoint and exclude the upper endpoint except at the cap. Each exact payout is assigned to its own leaf within its range.
- Reserve locked conditional shares before distributing the remainder in proportion to prior flexible shares. Multiply conditional shares along the path and carry probability with no eligible basis as unresolved.
- Compute contributions from known conditional means. Zero-mass leaves have no conditional mean and contribute zero.
- Keep distinct-seed, grid, pattern and experience minima independent of probability. Development may disclose and relax distinct-seed shortfalls. Grid, pattern and experience shortfalls remain blocking.

### Slice 2: Live mix editor

- **Status:** merged in #179
- **Depends on:** Slice 1, studio-shell/1
- **Merge:** on green

Added the [live Lines mix editor](../../apps/emotiona/studio/src/targets/live-mix-view.tsx). Quick start and game-first configuration share one validated Lines draft with payout ranges, exact returns, and probability, hit and RTP metrics.

Rules:

- Rebalance with the exact ledger. A locked range keeps its round chance while an editable exact return can move within it. Reserve locked conditional shares first and redistribute the remaining chance proportionally among flexible siblings. The Orchard starter keeps 35% hits and 96% planned RTP through edits. A range at zero chance can be restored in RTP points when its conditional mean is known.
- Apply each valid change immediately. One undo restores a complete gesture, and a canceled slider drag rolls back only that gesture. On touch screens the slider allows vertical page scrolling. Keep invalid input and the last valid allocation when an editor is withdrawn. Explicit discard removes only unapplied input and preserves the validated draft and its history.
- Show changed seed minima in amber and list their before and after counts alongside changes to range chance. Seed minima stay independent of probability. Reachability and seed coverage require their own evidence.

### Slice 3: Feasibility and handoff

- **Status:** merged in #182
- **Depends on:** Slice 1, studio-game/1
- **Merge:** on green

Added the [Lines feasibility contract](../../libs/emotiona/contract/ROUND.md#target-feasibility) and a [check in the Targets preview](../../apps/emotiona/studio/src/targets/feasibility-check.tsx).

**Changes for members** Check the current payout mix for reachability, RTP and coverage conflicts while keeping pending editor input.

Rules:

- Bind natural support and replay evidence to the resolved math, execution versions and cap. Enumerate tractable stop spaces and use conservative discrete bounds elsewhere. Distinguish impossible, unsearched and exhausted outcomes.
- Freeze an exact allocation only when each share is explicit or the range remainder has eligible keys that can satisfy its constraints. Preserve all eligible keys at interior means and count only positive-weight keys toward coverage and diversity. Track whole-range and remainder requirements independently.
- A plausible explicit payout can enter discovery before replay coverage exists. Export still requires coverage and pool verification. The preview performs no seed search and stops showing a check when game math or the valid allocation changes. [Desktop UX slice 17](studio-desktop-ux.md#slice-17-feasibility-beside-continue) shows it again when Undo or Redo returns to the checked game and mix.

### Slice 4: Feature and pattern partitions

- **Status:** merged in #206
- **Depends on:** Slice 3, studio-features/2
- **Merge:** on green

Added [complete-round partitions](../../apps/emotiona/studio/src/targets/round-partition-view.tsx) to Targets. Inspect mutually exclusive award compositions, credited patterns and individual seeds within a payout, and save joint constraints with the planned draft.

**Changes for members** Inspect feature shares and pattern constraints within a payout and keep them in the planned draft.

Rules:

- Attribute each credited award once. A retrigger extends the current visit. Overlapping rule and symbol tags filter the same weights. Interrupted and forced outcomes carry no eligible weight.
- Reconcile payout shares and known contributions jointly with composition, pattern, visit, extension, tail and variance targets using exact weights. Report missing payout coverage separately from a conflict in represented evidence. Show conditional means only for positive mass. At one visit per 150 rounds and 37.5× per visit, Free Spins contributes 25 RTP points.
- Save applied intent in target identity and draft history. Keep replays temporary and bind them to the current authoring, execution rules and payout mix. A selected generation run may supply bounded seed evidence after owner, artifact, snapshot and cap checks. Replays must reproduce the retained payouts. Identify positive payout targets with retained seeds that the replay limit leaves out.
- Starting or extending payout-only discovery requires explicit opt-in for the current draft revision when complete-round targets are applied. Extension uses the source checkpoint's frozen payout scope.
