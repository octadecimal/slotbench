# Studio features and round state

**Status:** complete
**Area:** Emotiona

Part of the [Studio 1.x design](../emotiona/studio-design/README.md).

[Planning index](../plans.md) · [Integration and ownership](../emotiona/studio-design/roadmap.md)

**Goal** Build and test multi-step paid rounds with structured rules.

## Why

A feature can retrigger on its last spin. Evaluating a static winning grid misses the counter, multiplier and termination order.

## Decisions

1. Share one definition across Flow, Rules and Test. Defer visual programming to its own design. (2026-12-15)
2. Use replayable state and complete-round returns. Keep manual scenarios separate. (2026-12-15)
3. Evaluate simultaneous guards on the same pre-action state. Execute matching rules by descending priority and ascending stable ID, and abort before applying actions if multiple controls match. (2026-12-15, [#178](https://github.com/octadecimal/emotiona/pull/178))
4. Complete-round discovery classifies the final settled total across all modes. An interrupted round supplies no reusable outcome. A feature spin credits wins using its current multiplier. Advance the next multiplier and check retriggers before testing for feature exit. Hard caps clip the final credit exactly and terminate the round before another transition or draw. (2026-12-15, [#197](https://github.com/octadecimal/emotiona/pull/197))
5. Forced feature traces have no seeded replay identity and are ineligible for generation or reusable evidence. (2026-12-16, [#203](https://github.com/octadecimal/emotiona/pull/203))
6. Bind explicit settlement policies and their versions to canonical math. A policy change invalidates frozen allocation and replay evidence. Preserve the credited and raw award ledger alongside pool eligibility. Keep excluded natural outcomes out of allocated probability and block either package type when eligibility leaves an allocation uncovered. Use archive v4 for unpinned explicit policies with any supplement selection. Keep the v5 distribution hash independent of discovery checkpoint identity and verify maximum return evidence for pinned runs. (2026-12-16, [#214](https://github.com/octadecimal/emotiona/pull/214))

## Slices

### Slice 1: Modes and transition safety

- **Status:** merged in #178
- **Depends on:** studio-foundation/3
- **Merge:** on green

Added [bounded mode programs](../../libs/emotiona/contract/MODES.md) to the seeded round driver. Synthetic rounds pin nested returns, reset, stable trigger order and fresh paid-round state.

Rules:

- Compile typed expressions and reject invalid references, inheritance cycles, push cycles and excess resources. Inherit rules by stable ID. Revert removes a local override and detach preserves the effective rules.
- Evaluate simultaneous guards on the same pre-action state. Execute matching rules by descending priority and ascending stable ID, and abort before applying actions if multiple controls match.
- Return restores the caller's feature frame. Reset unwinds to the base and dispatches return there once. Clear spin scope on spin start and feature transitions. Preserve round state only until the paid round completes.
- Include the resolved mode program in replay identity. Propagate errors and budget exhaustion without producing a classified round.

### Slice 2: Free Spins

- **Status:** merged in #197
- **Depends on:** Slice 1, studio-game/8
- **Merge:** on green

Evaluator 5 runs [seeded Free Spins](../../libs/emotiona/contract/FREE-SPINS.md) with an inherited feature mode and configurable scatter thresholds. The replay fixture checks a two-spin award plus a three-spin retrigger, a 17× complete round, exact hard-cap settlement and an interrupted trace.

Rules:

- Credit base wins before entering the feature. Consume one spin, reveal and evaluate its grid, then credit accepted wins using the current multiplier. Advance the next multiplier and add any retrigger spins before testing for exit.
- Clip the final credit to the hard cap and settle immediately. A round that exhausts its step budget produces no classified outcome.
- Bind the feature configuration and both resolved mode definitions to replay identity. Classify discovery by the complete settled return and reproduce the full event sequence from its seed.

### Slice 3: Structured feature editor

- **Status:** merged in #203
- **Depends on:** Slice 2, studio-shell/2
- **Merge:** on green

Added opt-in Free Spins to Lines. Flow arranges selectable nodes by stable
ID, Rules edits ordered conditions and actions, and Test steps through typed
state and awards from the same executable definition. The desktop and phone
journeys verify shared thresholds, the final-spin retrigger, undo, draft reopen
and hash restoration.

Rules:

- Resolve the feature mode with inherited Base game math and an optional independent cell-weight override. Bind effective math to the evaluator 5 hash and keep presentation outside it.
- Disabling Free Spins or adopting its removal clears unchanged Win Rules installed by opt-in.
- Adopting payouts alone makes their Win Rules explicit. Adopting payouts and Free Spins together preserves whether the source revision's Win Rules were installed automatically.
- Credit each spin before advancing its multiplier and checking for a retrigger. Check for exit after adding retrigger spins.
- Forced test traces have no seeded replay identity and are ineligible for generation or reusable evidence. The Lines optimizer excludes active Free Spins.

### Slice 4: Grid effects and respins

- **Status:** merged in #211
- **Depends on:** Slice 3, studio-game/9
- **Merge:** on green

Grid Effects adds an opt-in round program with shared Flow, Rules and Test views.
Evaluator 7 replays settled seeds with before and after grids, changed positions,
sticky holds, draw identities and credited awards.

Rules:

- Run up to eight ordered actions before evaluating Win Rules on the starting grid and each repeat. Select cells by position, symbol, eligibility or a seeded draw. Mystery draws each selected replacement independently from the authored refill weights. Collection removes selected coins and credits their weighted values.
- A respin redraws each unheld cell from the same refill weights up to the repeat limit. A cascade removes the unheld positions of accepted wins, drops survivors and draws from those weights to fill the gaps. Sticky and inactive cells stay fixed. A cascade that still needs to repeat at its limit remains unclassified.
- Set a repeat limit from one to eight. The round driver enforces its own step and award limits. A draft can activate Grid Effects or Free Spins.
- Forced grids remain test scenarios outside the reusable library. Evaluator 7 is outside the Free Spins Targets evidence contract. Export requires consumer parity in studio-export/4.

### Slice 5: Configurable maximum return

- **Status:** merged in #214
- **Depends on:** Slice 2, studio-generation/3, studio-analysis/1, studio-export/2
- **Merge:** on green

Added versioned maximum return policies to Lines settlement, discovery, reporting and package verification. The Free Spins study starts with a 4,800× award and schedules two 700× spins under a 5,000× threshold.

Rules:

- Keep immediate hard stop when the draft omits a policy. Bind each explicit policy and its version to canonical math so a policy change invalidates frozen evidence.
- Finish scheduled spins under capped continuation, crediting zero after the threshold. Natural limit and pool exclusion credit exact wide totals. A natural maximum requires mathematical evidence.
- Keep natural observations above the allocation key range in reports and samples. Keep an excluded outcome out of every weighted bucket, including loss. Block either package type when eligible outcomes leave positive probability uncovered.
- Bind the policy, threshold, raw awards and credited awards to replay and verify the full checkpoint. Use archive v4 for unpinned explicit policies with or without supplements. Pinned v5 packages retain their distribution identity and verify policy evidence independently. Keep existing evaluator admission.
