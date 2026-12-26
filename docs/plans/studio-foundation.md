# Studio 1.x foundation

**Status:** complete
**Area:** Emotiona

Part of the [Studio 1.x design](../emotiona/studio-design/README.md).

[Planning index](../plans.md) · [Integration and ownership](../emotiona/studio-design/roadmap.md)

**Goal** Resolve one versioned game and reproduce its paid rounds across tools.

## Why

The existing Rust symbols and reels modules have separate inputs. New authoring paths must agree on one executable meaning without rewriting earlier runs.

## Decisions

1. Start 1.0.0 with the first implementation change independently of the paused 0.x tour. Deliver the rest incrementally across 1.x. (2026-12-15)
2. Use one definition, exact total-wager units and replayable whole rounds. (2026-12-15)
3. Preserve legacy originals and migrate compatible data into new copies. (2026-12-15)
4. Reuse the Foundation v1 fixture and identifiers across resolution, Studio and export. In these vectors, encode amounts as unsigned decimal integer strings in millionths of the original total wager. The fixture scale does not set authoring precision. (2026-12-15, [#165](https://github.com/octadecimal/emotiona/pull/165))
5. Use the SHA-256 of versioned canonical resolved math as executable snapshot identity. Keep presentation, authoring provenance and target identity separate. (2026-12-15, [#167](https://github.com/octadecimal/emotiona/pull/167))
6. A generated outcome must come from complete seeded execution. Manual authoring scenarios are separate. Whole-round replay binds the immutable snapshot identity, seed, execution rules, and round, stream and evaluator versions. Award deltas and totals are exact millionths of the original total wager. (2026-12-15, [#172](https://github.com/octadecimal/emotiona/pull/172))
7. Preserve legacy bundle bytes and version-bound replay evidence when creating a new copy. Confirm legacy stake semantics before converting awards. Keep unsupported rules, sources and exact ratios readable with a conversion report. Import direct payout studies as targets that require game rules and feasibility checks. (2026-12-15, [#173](https://github.com/octadecimal/emotiona/pull/173))

## Slices

### Slice 1: First versioned fixture

- **Status:** merged in #165
- **Merge:** on green

Added a pure Rust contract and a strict TypeScript reader for the same [5×3 cyclic Lines vectors](../../libs/emotiona/contract/tests/fixtures/README.md). The two rounds pin a 2.75× return and a loss. Version 1.0.0 lays the groundwork for Studio while keeping the existing workspace available.

Rules:

- Reuse the v1 vectors and their identifiers across resolution, Studio and export. Reject unsupported definition, snapshot, evaluator and round versions.
- Encode v1 amounts as unsigned decimal integer strings in millionths of the original total wager. Credit each winning line once and check every running total.
- Use the major version marker only on this slice’s squash for the 1.0.0 transition.

### Slice 2: Exact resolution and identity

- **Status:** merged in #167
- **Depends on:** Slice 1
- **Merge:** on green

Added [v1 Lines resolution](../../libs/emotiona/contract/RESOLUTION.md) in Rust and TypeScript. Shared vectors pin the exact arithmetic, canonical bytes, SHA-256 identity and compatibility with the original two round ledgers.

Rules:

- Read bounded authoring JSON from source text. Reject duplicate keys, unsigned integer fields with fraction or exponent syntax, broken references and cyclic inheritance.
- Resolve whole-collection overrides from the nearest ancestor. Evaluate bounded exact expressions with checked reduced ratios and quantize once to v1 total-wager millionths.
- Use SHA-256 of the versioned canonical resolved math as executable snapshot identity. Keep presentation, authoring provenance and target identity separate. Preserve stable event identifiers and cyclic stop order.

### Slice 3: Seeded round protocol

- **Status:** merged in #172
- **Depends on:** Slice 2
- **Merge:** on green

Added the [v1 seeded round protocol](../../libs/emotiona/contract/ROUND.md) and fixed stream and ledger vectors. The round driver applies typed effects to scoped state and credits 200× of a 700× award after 4,800× at a 5,000× hard cap.

Rules:

- Replay a complete outcome with the same resolved snapshot identity, seed, execution rules and round, stream and evaluator versions. Keep manual authoring scenarios separate from generated outcomes.
- Record exact award deltas and running totals in total-wager millionths. Credit each award ID once per round and finish immediately at a configured hard cap.
- Reject evaluation errors, unfinished rounds, uncapped arithmetic overflow and exhausted execution budgets.

### Slice 4: Legacy conversion boundary

- **Status:** merged in #173
- **Depends on:** Slice 2
- **Merge:** on green

Added a Studio adapter that verifies Fixed Payouts v1, Symbols v2 and Reel Strips v3 with their original readers and creates a separate authoring draft and report. The [synthetic fixtures](../../apps/emotiona/studio/src/legacy-conversion/fixtures/README.md) pin legacy units, short cyclic reels and an unsupported rule.

Rules:

- Preserve original bytes and open historical replay with its original version. Convert into a new draft ID and keep the historical evidence outside the new definition.
- Confirm legacy stake semantics before conversion. Keep exact award ratios, symbol weights and the original reel stop order and origin. Report unsupported rules, sources, layouts and awards that cannot resolve to whole wager millionths.
- Copy direct payout studies as targets that need rules and feasibility checks.
