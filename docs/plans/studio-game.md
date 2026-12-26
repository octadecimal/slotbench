# Studio game configuration

**Status:** complete
**Area:** Emotiona

Part of the [Studio 1.x design](../emotiona/studio-design/README.md).

[Planning index](../plans.md) · [Integration and ownership](../emotiona/studio-design/roadmap.md)

**Goal** Edit one game’s symbols, source, strips, paytable, geometry and winning rules.

## Why

The existing source-specific workflows force a choice between authored rules and desired odds. The [editor design](../emotiona/studio-design/game.md) keeps them together.

## Decisions

1. Make reel strips central, with per-reel lengths, locks and live independent or linked scrolling. (2026-12-15)
2. Keep symbol and paytable cells read-only. Edit through the inspector with automatic, locked, bounded and preferred values. (2026-12-15)
3. Separate payline geometry from rules. Pay in multiples of the original total wager. (2026-12-15)
4. Start with editable 5×3 Lines, highest qualifying award per enabled path summed across paths. Add scatter and Free Spins later in 1.x. (2026-12-15)
5. Game editors share one validated Lines draft, with presentation and fit settings outside executable math identity. Structural symbol changes require explicit reference handling and publish as one undoable revision. (2026-12-15, [#175](https://github.com/octadecimal/emotiona/pull/175))
6. Keep reel bounds and locks in authoring state. Executable math uses the actual ordered strips. Apply strip changes only when every affected reel satisfies its length, position and count constraints. (2026-12-15, [#183](https://github.com/octadecimal/emotiona/pull/183))
7. Paytable row suggestions must preserve locks, bounds and ties on each cell’s exact increment grid. Report infeasibility before changing the draft. (2026-12-15, [#181](https://github.com/octadecimal/emotiona/pull/181))
8. Painted scenarios exercise the evaluator and may use unreachable grids. Only verified seeded outcomes count toward seed quotas. (2026-12-15, [#189](https://github.com/octadecimal/emotiona/pull/189))
9. The resolved active draw source is the sole source of natural odds. Inactive authoring settings stay out of mathematical identity. Cyclic stops and independent cell draws carry different evaluator identities and reveal payloads. (2026-12-15, [#192](https://github.com/octadecimal/emotiona/pull/192))
10. Bind executable behavior to the evaluator version and canonical math identity. Record accepted and rejected candidates before applying the hard cap so replay shows both the award decision and the credited value. (2026-12-15, [#195](https://github.com/octadecimal/emotiona/pull/195))
11. Layout and adjacency are executable math. Inactive cells do not participate in matching, bonuses, or visible outcome diversity. (2026-12-15, [#198](https://github.com/octadecimal/emotiona/pull/198))

## Slices

### Slice 1: Cyclic Lines evaluator

- **Status:** merged in #176
- **Depends on:** studio-foundation/3
- **Merge:** on green

The [v1 Lines evaluator](../../libs/emotiona/contract/ROUND.md#cyclic-lines-evaluator-v1) reveals and pays one seeded 5×3 round, explains qualifying matches, and counts exact payouts for bounded stop products. An independent reference verifies both the seeded credits and exact distribution across all 72 fixture tuples.

Rules:

- Draw each reel independently over its own cyclic strip length. Count distinct stop tuples separately even when their visible symbols repeat.
- Select the highest qualifying left-to-right award per enabled geometry. Break ties by choosing the longest qualifying match. Credit distinct lines in ascending ID order in original-total-wager units until the round finishes or reaches its hard cap.
- Keep pre-cap match traces separate from credited amounts and reject exact enumeration above the reported work limit.

### Slice 2: Symbols and parameter inspector

- **Status:** merged in #175
- **Depends on:** studio-shell/1, studio-foundation/2
- **Merge:** on green

Added the opt-in [Symbols editor](../../apps/emotiona/studio/src/editor/symbols-library.tsx) and a validated 5×3 Orchard Lines starter. Members select a read-only row to edit its symbol in the Inspector and follow its reel and paytable references.

Rules:

- Share one validated Lines draft across game editors. Keep presentation, grouping and fit settings outside executable math identity. The active strips determine current odds.
- Keep selection and mode independent of revision history. Structural changes require explicit reference handling and publish as one undoable revision. A replacement keeps its existing awards where match counts overlap.
- Register finished editors under the [preview contract](studio-shell.md#preview-contract). Hold the draft and unapplied input across capability rollback. Require confirmation before discarding session-only work.

### Slice 3: Live reel manipulation

- **Status:** merged in #180
- **Depends on:** Slice 2, Slice 1
- **Merge:** on green

Added the [Reels editor](../../apps/emotiona/studio/src/editor/reels-editor.tsx) to the opt-in Lines preview. Members can drag across the wrap seam, scroll one reel or link the bank, inspect a selected stop, and swap, move, copy or lock positions.

Rules:

- Keep each reel's viewing offset and selection outside draft history and executable math identity. Update the three visible rows during input.
- Validate each strip edit as one undoable draft revision and make the previous forecast stale. Stop locks constrain strip changes and symbol remaps without changing the executable hash.
- Keep the preview session-only and warn before discarding edits. Preserve Symbols and Paytable references in the shared Game navigation.

### Slice 4: Mixed lengths and constraints

- **Status:** merged in #183
- **Depends on:** Slice 3
- **Merge:** on green

The [Reels editor](../../apps/emotiona/studio/src/editor/reels-editor.tsx) lets members configure one reel or an entire bank in the opt-in Lines preview. Each reel has independent length bounds, an optional fixed length, and position and count locks. The Inspector shows the actual share of the selected symbol and can find its next occurrence on another reel.

Rules:

- Keep reel bounds and locks in authoring state. Executable math uses the actual ordered strips.
- Apply strip changes only when every affected reel satisfies its length, position and count constraints. Resizing trims the tail or appends the selected symbol and publishes one undoable revision.
- Wrap each view modulo its own strip length, including strips shorter than the visible window. Linking applies the same signed delta to every reel.

### Slice 5: Paytable authoring

- **Status:** merged in #181
- **Depends on:** Slice 2, Slice 1
- **Merge:** on green

Added an opt-in [Paytable](../../apps/emotiona/studio/src/editor/paytable.tsx) for Orchard Lines. Members can inspect an exact award, adjust its fit controls, or compare and apply a suggested progression.

Rules:

- Resolve awards in exact multiples of the original total wager for every line count. Apply the default or cell increment exactly. Editing a specific award locks it.
- Disabled matches contribute no executable award. Preserve the prior amount in the session draft so the designer can re-enable the award.
- Suggestions keep locks, bounds, existing ties and tier order on the exact increment grid. Report infeasible rows before mutation and apply accepted changes as one undoable revision.

### Slice 6: Paths and scenario testing

- **Status:** merged in #189
- **Depends on:** Slice 5
- **Merge:** on green

Added opt-in [Paylines](../../apps/emotiona/studio/src/editor/paylines.tsx) and [Win Rules](../../apps/emotiona/studio/src/editor/lines-scenario.tsx) views. Members can draw paths, mirror or duplicate them, load presets, generate up to 243 distinct paths, inspect coverage and test a painted grid without running generation. Disabling line 4 changes the starter scenario from 26× to 1×.

Rules:

- Validate one position per reel and unique enabled geometry. Keep copies disabled until reshaped or the conflicting line is disabled. Count only enabled paths in the coverage heatmap and executable definition. Apply each path change as one undoable revision.
- Use the Lines evaluator to trace qualifying matches and highlight the actual positions of each credited award. Painted scenarios may use unreachable grids. Only verified seeded outcomes count toward seed quotas.

### Slice 7: Weights, counts and clustering

- **Status:** merged in #192
- **Depends on:** Slice 4
- **Merge:** on green

The opt-in [Reels editor](../../apps/emotiona/studio/src/editor/reels-editor.tsx) compares requested and achieved frequencies, regenerates unlocked stops, and switches between cyclic reels and independent cells. Both source configurations remain available when switching or undoing.

Rules:

- The active source supplies natural odds and executable identity. Cyclic stops retain their historical evaluator and replay identity. Independent cells use normalized relative weights and a separate seeded reveal.
- Resolve reel weights to integer counts with stable symbol ID ties while respecting locked counts and positions. Validate cyclic separation, stack limits and every visible window across the seam. Apply settings and stops in one undoable revision, and distinguish infeasibility from search exhaustion.
- Source switches invalidate prior math evidence. A painted grid uses the same payout rules under either source and remains separate from seeded evidence.

### Slice 8: Wilds, scatter and award resolution

- **Status:** merged in #195
- **Depends on:** Slice 6
- **Merge:** on green

Members can configure [Win Rules](../../apps/emotiona/studio/src/editor/win-rules-editor.tsx), choose how simultaneous wins pay, and inspect accepted and rejected matches on the painted grid. The [v4 evaluator](../../libs/emotiona/contract/WIN_RULES.md) uses the same award logic for both natural sources, seeded discovery, and playback.

Rules:

- Set wild exclusions and own pay, line direction, scatter thresholds and exact counts, and the minimum and resolution for each rule. Use priority, exclusivity, and overlap to resolve conflicts. By default choose the highest award per path or symbol. Explicit Sum with shared positions enabled can stack qualifying prefixes, wild substitutes, and scatter thresholds.
- Scope each multiplier to cells used in the match, cells used as substitutes, or the grid. Two 2× multipliers on 10× pay 20× with Highest, 30× with Additive Bonus, and 40× with Product.
- Bind executable behavior to the evaluator version and canonical math identity. Preserve accepted and rejected candidates before applying the hard cap so replay explains the award decision and the credited value. Painted results carry no seed evidence.

### Slice 9: Ways and topology

- **Status:** merged in #198
- **Depends on:** Slice 8
- **Merge:** on green

Members can edit five reels with one to three rows each and toggle individual cells in the opt-in Win Rules editor. Painted scenarios show which combinations, patterns, or connected clusters paid and why other matches were rejected. The [v6 evaluator](../../libs/emotiona/contract/WIN_RULES.md#topology-evaluator-v6) applies the same rules to seeded rounds and exact natural enumeration.

Rules:

- Layout and adjacency are executable math. Inactive cells do not participate in matching, bonuses, or visible outcome diversity. Both cyclic reels and independent cells are supported. Enabled paylines used by line rules must stay on active cells.
- Ways pay distinct consecutive-reel combinations at the longest qualifying award count and deduplicate equivalent directions. Custom patterns pay at their exact size and reject duplicate geometry. Clusters pay maximal groups at their exact size using edges or edges and corners. Overlap, priority, and cap handling use shared Win Rules resolution.
- Show the 4,000-candidate limit and reject oversized work before evaluation. Painted scenarios use production math and carry no seed evidence.
