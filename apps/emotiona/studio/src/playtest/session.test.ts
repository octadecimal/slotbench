import { describe, expect, it } from "vitest";
import { formatPayout } from "../preferences/format";
import type { GenerationReport } from "../runs/report";
import { readPlayback } from "../round-player/source";
import { orchardLines } from "../model/lines-starter";
import { orchardFreeSpins } from "../model/orchard-free-spins";
import type { PlaytestRound } from "./client";
import {
  formatBandLabel,
  formatSessionPercent,
  buildPayoutBands,
  classifyPlaytestPayout,
  computePlaytestSessionMetrics,
  decodeNaturalPlaytestReference,
  formatAllocationPercent,
  formatPercent,
} from "./session";

const MOCK_HASH = "a".repeat(64);
const INPUT_DIGEST = "b".repeat(64);
const RESULT_DIGEST = "c".repeat(64);

function makeRound(
  index: number,
  payout: bigint,
  featureEntries = 0,
  cap = "10000000",
): PlaytestRound {
  const seed = Array.from({ length: 32 }, (_, i) => (index + i) & 0xff);
  const seedTag = seed
    .slice(0, 4)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  const events: Record<string, unknown>[] = [
    {
      sequence: 0,
      modePath: ["base"],
      delta: "0",
      runningTotal: "0",
      payload: { kind: "round-started" },
    },
    {
      sequence: 1,
      modePath: ["base"],
      delta: "0",
      runningTotal: "0",
      payload: { kind: "spin-started" },
    },
    {
      sequence: 2,
      modePath: ["base"],
      delta: "0",
      runningTotal: "0",
      payload: {
        kind: "grid-revealed",
        stops: [0, 0, 0, 0, 0],
        columns: [
          ["cherry", "lemon", "bell"],
          ["lemon", "bell", "cherry"],
          ["bell", "diamond", "seven"],
          ["cherry", "seven", "lemon"],
          ["seven", "cherry", "bell"],
        ],
      },
    },
  ];
  if (payout > 0n) {
    events.push({
      sequence: events.length,
      modePath: ["base"],
      delta: payout.toString(),
      runningTotal: payout.toString(),
      payload: {
        kind: "award-applied",
        id: "middle",
        requested: payout.toString(),
      },
    });
  }
  events.push({
    sequence: events.length,
    modePath: ["base"],
    delta: "0",
    runningTotal: payout.toString(),
    payload: { kind: "round-completed", reason: "finished" },
  });
  const playback = readPlayback({
    kind: "natural",
    protocol: "seeded-v1",
    round: {
      version: 1,
      streamVersion: 1,
      evaluatorVersion: 1,
      snapshotId: MOCK_HASH,
      seed,
      wager: "1000000",
      rules: { stepLimit: 4096, cap },
      total: payout.toString(),
      events,
    },
  });
  return {
    index,
    seedTag,
    payout,
    featureEntries,
    snapshotId: MOCK_HASH,
    seed,
    playback,
  };
}

function makeOrchardReport(): GenerationReport {
  const buckets = [
    { payout: 0n, probability: 65 },
    { payout: 500_000n, probability: 12 },
    { payout: 1_000_000n, probability: 8 },
    { payout: 2_000_000n, probability: 8.5 },
    { payout: 10_000_000n, probability: 6.5 },
  ];
  return {
    snapshotHash: MOCK_HASH,
    runHash: "d".repeat(64),
    sourceJob: null,
    retentionPolicy: "per-bucket",
    saturated: false,
    searched: 512,
    unclassifiedAttempts: 0,
    maximumReturn: undefined,
    seedBudget: 512,
    maxRetained: 512,
    retained: 100,
    missingKeys: 0,
    missingProbability: 0,
    assignedRtp: 96,
    shortfalls: [],
    groups: buckets.map((b, rangeSlot) => ({
      id: b.payout.toString(),
      rangeSlot,
      name: `${b.payout}`,
      minimum: 1,
      retained: 20,
      covered: 1,
      chance: b.probability,
      retentionCap: 100,
      saturatedCount: 0,
      saturated: false,
      buckets: [
        {
          payout: b.payout,
          probability: b.probability,
          diversity: {
            distinctSeeds: 20,
            grids: 20,
            patterns: 2,
            experiences: 2,
          },
          retentionCap: 100,
          saturated: false,
        },
      ],
    })),
  };
}

describe("Playtest payout classification", () => {
  it("classifies miss, partial (0-1x), break-even (=1x), profit (>1x), hit (>0x), and dry (<1x) unambiguously", () => {
    expect(classifyPlaytestPayout(0n)).toEqual({
      category: "miss",
      isHit: false,
      isProfit: false,
      isBreakEven: false,
      isPartial: false,
      isDry: true,
      isBigWin: false,
    });
    expect(classifyPlaytestPayout(500_000n)).toEqual({
      category: "partial",
      isHit: true,
      isProfit: false,
      isBreakEven: false,
      isPartial: true,
      isDry: true,
      isBigWin: false,
    });
    expect(classifyPlaytestPayout(1_000_000n)).toEqual({
      category: "break-even",
      isHit: true,
      isProfit: false,
      isBreakEven: true,
      isPartial: false,
      isDry: false,
      isBigWin: false,
    });
    expect(classifyPlaytestPayout(1_500_000n)).toEqual({
      category: "profit",
      isHit: true,
      isProfit: true,
      isBreakEven: false,
      isPartial: false,
      isDry: false,
      isBigWin: false,
    });
    expect(classifyPlaytestPayout(2_000_000n)).toEqual({
      category: "profit",
      isHit: true,
      isProfit: true,
      isBreakEven: false,
      isPartial: false,
      isDry: false,
      isBigWin: true,
    });
  });
});

describe("Playtest exact bigint session telemetry & convergence", () => {
  it("computes exact bigint bankroll, net, peak-to-trough drawdown, and zero floating-point drift on fractional payouts", () => {
    // 0.1x repeated 30 times would accumulate IEEE-754 drift in floats; bigint stays exact.
    const history = [
      makeRound(0, 3_333_333n), // net +2.333333x (peak +2.333333x, dd 0)
      makeRound(1, 0n), // net +1.333333x (dd 1.0x)
      makeRound(2, 100_000n), // net +0.433333x (dd 1.9x)
      makeRound(3, 100_000n), // net -0.466667x (dd 2.8x)
      makeRound(4, 1_000_000n), // net -0.466667x (break-even ends dry spell!)
      makeRound(5, 2_500_000n, 1), // net +1.033333x (profit + feature)
      makeRound(6, 5_000_000n), // net +5.033333x (new peak, profit run 2)
    ];

    const metrics = computePlaytestSessionMetrics({
      source: "final",
      startBankrollMicros: 50_000_000n,
      history,
      draft: orchardFreeSpins,
      runReport: makeOrchardReport(),
      naturalReference: null,
    });

    // Exact sum: 3_333_333 + 0 + 100_000 + 100_000 + 1_000_000 + 2_500_000 + 5_000_000 = 12_033_333n
    // 7 spins * 1_000_000n = 7_000_000n -> net = +5_033_333n
    expect(metrics.totalPayoutMicros).toBe(12_033_333n);
    expect(metrics.netMicros).toBe(5_033_333n);
    expect(metrics.balanceMicros).toBe(55_033_333n);
    expect(metrics.peakNetMicros).toBe(5_033_333n);
    expect(metrics.maxDrawdownMicros).toBe(2_800_000n);
    expect(metrics.bestRoundMicros).toBe(5_000_000n);
    expect(metrics.curvePoints).toEqual([
      0n,
      2_333_333n,
      1_333_333n,
      433_333n,
      -466_667n,
      -466_667n,
      1_033_333n,
      5_033_333n,
    ]);

    // Unambiguous counts
    expect(metrics.paidSpins).toBe(7);
    expect(metrics.hitCount).toBe(6); // all except spin 1 (0x)
    expect(metrics.profitCount).toBe(3); // 3.333333x, 2.5x, 5x
    expect(metrics.breakEvenCount).toBe(1); // 1x
    expect(metrics.partialCount).toBe(2); // two 0.1x
    expect(metrics.dryCount).toBe(3); // 0x + two 0.1x
    expect(metrics.maxDrySpell).toBe(3); // spins 1, 2, 3
    expect(metrics.currentDrySpell).toBe(0);
    expect(metrics.maxProfitRun).toBe(2); // spins 5, 6
    expect(metrics.currentProfitRun).toBe(2);
    expect(metrics.featureEntries).toBe(1);
    expect(metrics.featureRounds).toBe(1);

    // Convergence bucket counts for Orchard Free Spins bands: 0x, 0-1x, 1-2x, 2-5x, 5x+
    expect(metrics.convergence.map((b) => b.label)).toEqual([
      "0×",
      "0–1×",
      "1–2×",
      "2–5×",
      "5×+",
    ]);
    expect(metrics.convergence.map((b) => b.observedCount)).toEqual([
      1, 2, 1, 2, 1,
    ]);
    expect(metrics.convergence.map((b) => b.expectedProbability)).toEqual([
      0.65, 0.12, 0.08, 0.085, 0.065,
    ]);
    expect(metrics.expected.available).toBe(true);
    expect(metrics.expected.rtp).toBeCloseTo(0.96, 6);
    expect(metrics.expected.hitRate).toBeCloseTo(0.35, 6);
  });

  it("tracks negative bankroll continuously without clamping when Stop at 0x balance is unchecked", () => {
    const history = [makeRound(0, 0n), makeRound(1, 0n), makeRound(2, 0n)];
    const metrics = computePlaytestSessionMetrics({
      source: "natural-draft",
      startBankrollMicros: 2_000_000n,
      history,
      draft: orchardFreeSpins,
      runReport: null,
      naturalReference: null,
    });
    expect(metrics.balanceMicros).toBe(-1_000_000n);
    expect(metrics.netMicros).toBe(-3_000_000n);
    expect(metrics.maxDrawdownMicros).toBe(3_000_000n);
    expect(metrics.currentDrySpell).toBe(3);
    expect(metrics.maxDrySpell).toBe(3);
    // Natural expected markers are never fabricated when unavailable
    expect(metrics.expected.available).toBe(false);
    expect(metrics.expected.rtp).toBeNull();
    expect(metrics.expected.hitRate).toBeNull();
    expect(
      metrics.convergence.every((b) => b.expectedProbability === null),
    ).toBe(true);
  });

  it("collapses >5 target ranges into 5 compact non-overlapping bands", () => {
    // orchardLines uses starterMix which has 0x + 5 positive ranges = 6 ranges
    const bands = buildPayoutBands(orchardLines);
    expect(bands).toHaveLength(5);
    expect(bands.map((b) => b.label)).toEqual([
      "0×",
      "0–1×",
      "1–5×",
      "5–20×",
      "20×+",
    ]);
    expect(bands[4]?.upperMicros).toBeNull();
  });

  it("decodes enumerated Natural evidence strictly and rejects unavailable/mismatched payloads", () => {
    const valid = decodeNaturalPlaytestReference(
      {
        version: 1,
        inputDigest: INPUT_DIGEST,
        resultDigest: RESULT_DIGEST,
        snapshotHash: MOCK_HASH,
        cap: "10000000",
        distribution: {
          method: "enumerated",
          combinations: "4",
          counts: {
            "0": 3,
            "4000000": 1,
          },
          uncappedMaximum: "4000000",
        },
      },
      {
        inputDigest: INPUT_DIGEST,
        resultDigest: RESULT_DIGEST,
        snapshotHash: MOCK_HASH,
      },
    );
    expect(valid).not.toBeNull();
    expect(valid?.rtp).toBeCloseTo(1.0, 6);
    expect(valid?.hitRate).toBeCloseTo(0.25, 6);

    const metrics = computePlaytestSessionMetrics({
      source: "natural",
      startBankrollMicros: 100_000_000n,
      history: [makeRound(0, 4_000_000n)],
      draft: orchardFreeSpins,
      runReport: makeOrchardReport(),
      naturalReference: valid,
    });
    expect(metrics.expected.available).toBe(true);
    expect(metrics.expected.sourceLabel).toBe("Natural");
    expect(metrics.convergence[0]?.expectedProbability).toBeCloseTo(0.75, 6);
    expect(metrics.convergence[3]?.expectedProbability).toBeCloseTo(0.25, 6);

    // Unavailable / unsupported / digest mismatch all return null
    expect(
      decodeNaturalPlaytestReference(
        {
          version: 1,
          inputDigest: INPUT_DIGEST,
          resultDigest: RESULT_DIGEST,
          snapshotHash: MOCK_HASH,
          distribution: {
            method: "unavailable",
            combinations: "248832",
            limit: 10000,
          },
        },
        {
          inputDigest: INPUT_DIGEST,
          resultDigest: RESULT_DIGEST,
          snapshotHash: MOCK_HASH,
        },
      ),
    ).toBeNull();

    expect(
      decodeNaturalPlaytestReference(
        {
          version: 1,
          inputDigest: "f".repeat(64),
          resultDigest: RESULT_DIGEST,
          snapshotHash: MOCK_HASH,
          distribution: {
            method: "enumerated",
            combinations: "4",
            counts: { "0": 4 },
          },
        },
        {
          inputDigest: INPUT_DIGEST,
          resultDigest: RESULT_DIGEST,
          snapshotHash: MOCK_HASH,
        },
      ),
    ).toBeNull();
  });

  it("formats percentages and exact allocation fractions cleanly", () => {
    expect(formatPercent(0.96)).toBe("96.0%");
    expect(
      formatAllocationPercent({ numerator: 65n, denominator: 1000n }),
    ).toBe("6.5%");
    expect(
      formatAllocationPercent({ numerator: 1n, denominator: 10_000n }),
    ).toBe("0.01%");
  });

  it("tracks mixed-wager sessions (1× + 1.25× Ante + 100× Buy Bonus) with exact bankroll, totalWageredMicros, realizedRtp, and wager-normalized classification", () => {
    const anteMode = {
      kind: "ante-bet" as const,
      id: "ante-bet",
      cost: "1250000",
    };
    const buyMode = {
      kind: "buy-bonus" as const,
      id: "buy-free-spins",
      cost: "100000000",
      featureModeId: "free-spins",
    };

    // Per-round classification against wager cost
    expect(classifyPlaytestPayout(1_000_000n, 1_250_000n)).toMatchObject({
      category: "partial",
      isPartial: true,
      isProfit: false,
      isDry: true,
    });
    expect(classifyPlaytestPayout(1_250_000n, 1_250_000n)).toMatchObject({
      category: "break-even",
      isBreakEven: true,
      isDry: false,
    });
    expect(classifyPlaytestPayout(145_000_000n, 100_000_000n)).toMatchObject({
      category: "profit",
      isProfit: true,
      isBigWin: false,
    });
    expect(classifyPlaytestPayout(200_000_000n, 100_000_000n)).toMatchObject({
      category: "profit",
      isProfit: true,
      isBigWin: true,
    });

    const history: PlaytestRound[] = [
      makeRound(0, 0n), // cost 1×, payout 0× => net -1×
      {
        ...makeRound(1, 2_500_000n),
        wagerMicros: 1_250_000n,
        wagerMode: anteMode,
      }, // cost 1.25×, payout 2.5× => net +1.25× (profit)
      {
        ...makeRound(2, 145_000_000n, 1, "5000000000"),
        wagerMicros: 100_000_000n,
        wagerMode: buyMode,
      }, // cost 100×, payout 145× => net +45× (profit)
    ];

    const metrics = computePlaytestSessionMetrics({
      source: "natural-draft",
      startBankrollMicros: 200_000_000n,
      history,
      draft: orchardFreeSpins,
      runReport: null,
      naturalReference: null,
    });

    // Total staked = 1 + 1.25 + 100 = 102.25× = 102_250_000n
    // Total won = 0 + 2.5 + 145 = 147.5× = 147_500_000n
    // Net = +45.25× = +45_250_000n
    // Balance = 245.25× = 245_250_000n
    expect(metrics.totalWageredMicros).toBe(102_250_000n);
    expect(metrics.totalPayoutMicros).toBe(147_500_000n);
    expect(metrics.netMicros).toBe(45_250_000n);
    expect(metrics.balanceMicros).toBe(245_250_000n);
    expect(metrics.realizedRtp).toBeCloseTo(147.5 / 102.25, 6);
    expect(metrics.profitCount).toBe(2);
    expect(metrics.dryCount).toBe(1);
    expect(metrics.curvePoints).toEqual([
      0n,
      -1_000_000n,
      250_000n,
      45_250_000n,
    ]);
  });
});

describe("Playtest display-aware convergence labels", () => {
  const usd = {
    unitMode: "currency",
    currency: "USD",
    baseStake: 1,
    precision: "standard",
  } as const;
  const eur2 = { ...usd, currency: "EUR", baseStake: 2 } as const;
  const formatEur2 = (micros: bigint) => formatPayout(micros, eur2);

  it("keeps the default multiplier band labels byte-identical", () => {
    expect(formatBandLabel(0n, 1n)).toBe("0×");
    expect(formatBandLabel(1n, 1_000_000n)).toBe("0–1×");
    expect(formatBandLabel(2_000_000n, 5_000_000n)).toBe("2–5×");
    expect(formatBandLabel(5_000_000n, null)).toBe("5×+");
    expect(formatBandLabel(500_000n, 2_500_000n)).toBe("0.5–2.5×");
  });

  it("formats band bounds as currency with the base stake", () => {
    expect(formatBandLabel(0n, 1n, formatEur2)).toBe("€0.00");
    expect(formatBandLabel(1n, 1_000_000n, formatEur2)).toBe("€0.00–€2.00");
    expect(formatBandLabel(5_000_000n, null, formatEur2)).toBe("€10.00+");
    expect(formatBandLabel(2_000_000n, 5_000_000n, formatEur2)).toBe(
      "€4.00–€10.00",
    );
  });

  it("formats session percentages with one decimal by default and four under High", () => {
    expect(formatSessionPercent(0.96, usd)).toBe("96.0%");
    expect(formatSessionPercent(0.96, usd)).toBe(formatPercent(0.96));
    expect(formatSessionPercent(0.00001, usd)).toBe(formatPercent(0.00001));
    expect(formatSessionPercent(0.35, { ...usd, precision: "high" })).toBe(
      "35.0000%",
    );
    // Rare tail probabilities keep scientific notation under High.
    expect(formatSessionPercent(1e-7, { ...usd, precision: "high" })).toBe(
      "1e-5%",
    );
  });

  it("builds payout bands from the active wager mode's targets on Buy Bonus", () => {
    const base = orchardLines;
    const buyBonusDraft = {
      ...base,
      wagerModes: [
        {
          kind: "buy-bonus" as const,
          id: "bb",
          label: "Buy Bonus 100×",
          cost: "100000000",
          enabled: true,
          featureModeId: "free-spins",
          triggerMode: "direct-entry" as const,
        },
      ],
      activeWagerModeId: "bb",
      wagerTargets: {
        bb: {
          cap: 1_000_000_000n,
          zero: base.targets.zero,
          ranges: [
            { ...base.targets.ranges[0]!, lower: 1n, upper: 50_000_000n },
            {
              ...base.targets.ranges[0]!,
              lower: 50_000_000n,
              upper: 250_000_000n,
            },
            {
              ...base.targets.ranges[0]!,
              lower: 250_000_000n,
              upper: 1_000_000_000n,
            },
          ],
        },
      },
    };
    const bands = buildPayoutBands(buyBonusDraft);
    expect(bands.map((b) => b.label)).toEqual([
      "0×",
      "0–50×",
      "50–250×",
      "250×+",
    ]);
  });
});
