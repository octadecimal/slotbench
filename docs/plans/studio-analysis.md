# Studio analysis

**Status:** complete
**Area:** Emotiona

Part of the [Studio 1.x design](../emotiona/studio-design/README.md).

[Planning index](../plans.md) · [Integration and ownership](../emotiona/studio-design/roadmap.md)

**Goal** Compare natural, planned and final outcomes through one grouped navigation.

## Why

Targeted discovery biases observations. Designers need the denominator, method and uncertainty behind each displayed number.

## Decisions

1. Keep Overview concise and use one grouped navigation for all nine views. (2026-12-15)
2. Distinguish exact, estimated and simulated results and keep sessions descriptive. (2026-12-15)
3. Reconcile exclusive contribution rows to credited RTP using the frozen effective pool weights. Show unexamined credited RTP and missing probability explicitly. Count feature entry probability once per paid round and count visits and retriggers as separate event rates. (2026-12-16, [#218](https://github.com/octadecimal/emotiona/pull/218))

## Slices

### Slice 1: Overview and distribution

- **Status:** merged in #196
- **Depends on:** studio-generation/3, studio-shell/1
- **Merge:** on green

Analyze opens the selected generation result with exact weighted round statistics, a responsive grouped list and a persistent return inspector. The explorer compares Natural, Planned and Final chance, RTP and variance by range and exact payout.

**Changes for members** Review a short summary and drill into exact returns and contributions.

Rules:

- Use authorized, digest-bound generation evidence. Retained search frequencies never substitute for natural probabilities.
- Unrepresented mass stays unassigned. Full-pool moments and quantiles require complete probability coverage. Undefined ratios and unsupported natural limits stay explicit.
- Distinguish the configured cap, cap frequency, observed maximum and any proven natural uncapped maximum.

### Slice 2: Sessions and convergence

- **Status:** merged in #208
- **Depends on:** Slice 1, studio-shell/2
- **Merge:** on green

Sessions and Convergence draw fresh seeded rounds from the selected run's frozen natural rules or complete final pool. Sessions report cumulative net return, realized RTP, drawdown, streaks, feature entries and ending-return percentiles. Convergence estimates RTP at cumulative sample checkpoints and shows the sample standard error and approximate intervals.

**Changes for members** Explore Sessions and Convergence from the same grouped list and replay the recorded rounds of a selected session.

Rules:

- Sampling requires an explicit request and uses authorized, digest-bound evidence. Final sampling requires complete probability coverage.
- Session replay uses the original draw sequence. Samples leave job state and pool weights unchanged.
- Convergence intervals are pointwise estimates. Work limits apply to complete samples.

### Slice 3: Breakdown reconciliation

- **Status:** merged in #218
- **Depends on:** Slice 1, studio-generation/6
- **Merge:** on green

Symbols & Lines, Features and Pool Diversity share the selected run and payout filter in Analyze. Exclusive award rows reconcile to credited RTP using the frozen effective pool weights. Feature entry probability, visits and retriggers use paid-round denominators. Pool Diversity shows distinct seeds, grids, patterns and experiences, with an independent natural comparison for a selected payout.

**Changes for members** Follow credited awards, feature entries and repeated experiences to the recorded events in a saved generation result.

Rules:

- Attribute every credited award once. Overlapping diagnostic tags describe their associated credits. Keep missing probability and any unexamined credited RTP visible.
- Use the retained pool for exact Final weights. Estimate natural composition from an independent sample of complete rounds with the matching payout.
