# Studio export and verification

**Status:** complete
**Area:** Emotiona

Part of the [Studio 1.x design](../emotiona/studio-design/README.md).

[Planning index](../plans.md) · [Integration and ownership](../emotiona/studio-design/roadmap.md)

**Goal** Deliver verified, self-contained precomputed rounds to a consumer.

## Why

Run 09 covers the full payout probability with three seeds missing. A missing payout or invalid replay requires a different response. See the [verification rules](../emotiona/studio-design/math.md#required-checks-before-download).

## Decisions

1. Open on Readiness for every run. Include manifest, definition, exact odds, full round events and essential verification evidence. (2026-12-15)
2. Require complete math and deterministic replay for every export. Only Development may relax disclosed seed diversity. (2026-12-15)
3. Check the serialized package and release only the bytes that passed. (2026-12-15)
4. Consumer playback reads the serialized event ledger. The reader verifies award arithmetic, exact odds, file integrity and references across the entire archive before returning a round. (2026-12-15, [#168](https://github.com/octadecimal/emotiona/pull/168))
5. Keep seeded v2 archives core-only with the historical bytes. Use a distinct archive version for the optional reports and validate each optional file against verified core data. (2026-12-16, [#207](https://github.com/octadecimal/emotiona/pull/207))
6. Seeded feature archives require v7 and the exact event capabilities of the frozen evaluator. Writers and readers reject unsupported evaluator contracts. Verify every event against deterministic replay before release even when odds, totals, and file digests agree. Version 7 takes precedence for feature archives and verifies pin and policy evidence independently of the event capability contract. (2026-12-16, [#217](https://github.com/octadecimal/emotiona/pull/217))

## Slices

### Slice 1: Consumer package reader

- **Status:** merged in #168
- **Depends on:** studio-foundation/1
- **Merge:** on green

Added a [standalone consumer](../../libs/emotiona/export/README.md) for the versioned archive and a golden package containing both Foundation Lines rounds. The package includes streamed pool and event records, exact odds, prototype targets, provenance and file integrity evidence.

Rules:

- Consumer playback reads the serialized event ledger. The reader verifies award arithmetic, exact odds, file integrity and references across the entire archive before returning a round.
- The v1 target section and seeds describe the illustrative package. The writer binds actual allocations, tolerances and replay evidence to the trusted frozen run.

### Slice 2: Writer and verification gate

- **Status:** merged in #202
- **Depends on:** Slice 1, studio-generation/3
- **Merge:** on green

Added [seeded v2 packages](../../libs/emotiona/export/README.md) for authorized, completed Lines generation runs. The server reopens the privately staged archive with the consumer reader and releases only the bytes that passed.

Rules:

- Bind the decoded definition, evaluator and stream versions, frozen allocation and source artifacts to the authorized run. Replay every delivered seed and recompute exact payout mass, RTP and hit rate from the delivered weights.
- Both package types require complete payout coverage and all mandatory grid, pattern and experience minima. Only Development can carry a distinct-seed shortfall, with the required and actual counts for each affected allocation in the manifest.
- Reserve shared retention capacity before encoding. Lease source evidence through verification and reserve the verified archive through expiry and active downloads. Fence cancelled requests and authenticate each download.
- The seeded v2 event contract supports evaluators 1, 3 and 4. Later evaluators require explicit event support.

### Slice 3: Readiness and package inspection

- **Status:** merged in #207
- **Depends on:** Slice 2, studio-shell/2
- **Merge:** on green

Added opt-in Export for retained Generation runs. Studio opens on Readiness and lets designers inspect package files and step through a retained round before downloading.

Rules:

- Bind evidence and eligibility to the viewer, the selected run, and both strong artifact ETags. Reopen the staged archive before releasing its exact bytes.
- Checks apply to the frozen payout plan and resolved definition. Development may disclose a distinct-seed shortfall. Uncovered payouts, other mandatory diversity shortfalls and replay mismatches block both package types.
- Seeded v2 archives retain the original five core files. Seeded v3 archives include at least one optional report and verify each report against the core data. Both support evaluators 1, 3 and 4.

### Slice 4: Feature round interoperability

- **Status:** merged in #217
- **Depends on:** Slice 3, studio-features/4, studio-features/5
- **Merge:** on green

Added [v7 seeded feature archives](../../libs/emotiona/export/README.md#feature-archives-v7) and signed-in Studio replay for Free Spins, win-rule topology and grid effects. The consumer verifies the full 5× Free Spins study and rejects a ledger with a missing multiplier even when the final total and file evidence agree.

Rules:

- Feature archives require v7 and the exact ordered event capabilities of the frozen evaluator. Writers and readers reject unsupported evaluators. Keep the original Lines vectors and v1–5 formats. Reserve v6 for fitted distributions.
- Preserve every scoped variable change, mode transition, win, grid transformation, refill and stop needed to play the round from the ledger. Verify the complete ledger even when optional replay evidence is omitted.
- V7 takes precedence for feature archives. Independently verify distribution pins, maximum return policy and observed settlement evidence when present.
