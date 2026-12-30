import type { GenerationReport } from "../runs/report";
import { resolveActiveTargets } from "../model/active-targets";
import type { LinesDraft } from "../model/lines-draft";
import type { AllocationFraction } from "../round-contract/allocation-fraction";
import type { DisplayPreferences } from "../preferences/types";
import { formatRatioPercent } from "../preferences/format";
import {
  bigWinMicros,
  formatMicrosX,
  wagerMicros,
  type PayoutFormatter,
} from "./choreography";
import {
  roundWagerMicros,
  type PlaytestRound,
  type PlaytestSource,
} from "./client";

export const bankrollChoices = [50, 100, 250, 500] as const;

export type PayoutCategory = "miss" | "partial" | "break-even" | "profit";

export interface PayoutClassification {
  readonly category: PayoutCategory;
  readonly isHit: boolean;
  readonly isProfit: boolean;
  readonly isBreakEven: boolean;
  readonly isPartial: boolean;
  readonly isDry: boolean;
  readonly isBigWin: boolean;
}

export interface PlaytestBandSpec {
  readonly id: string;
  readonly label: string;
  /** Inclusive lower bound in micro-units (1_000_000n = 1×). */
  readonly lowerMicros: bigint;
  /** Exclusive upper bound in micro-units, or null for the unbounded tail band. */
  readonly upperMicros: bigint | null;
}

export interface PlaytestConvergenceBand extends PlaytestBandSpec {
  readonly observedCount: number;
  readonly observedProbability: number;
  readonly expectedProbability: number | null;
}

export interface NaturalPayoutCount {
  readonly payout: bigint;
  readonly count: bigint;
}

export interface NaturalPlaytestReference {
  readonly method: "enumerated";
  readonly combinations: bigint;
  readonly rtp: number;
  readonly hitRate: number;
  readonly counts: readonly NaturalPayoutCount[];
}

export interface PlaytestExpectedReference {
  readonly sourceLabel: "Final Pool" | "Natural";
  readonly available: boolean;
  readonly rtp: number | null;
  readonly hitRate: number | null;
  readonly bandExpected: readonly (number | null)[];
}

export interface PlaytestSessionMetrics {
  readonly startBankrollMicros: bigint;
  readonly balanceMicros: bigint;
  readonly netMicros: bigint;
  readonly peakNetMicros: bigint;
  readonly maxDrawdownMicros: bigint;
  readonly totalPayoutMicros: bigint;
  readonly totalWageredMicros: bigint;
  readonly bestRoundMicros: bigint;
  readonly paidSpins: number;
  readonly hitCount: number;
  readonly profitCount: number;
  readonly breakEvenCount: number;
  readonly partialCount: number;
  readonly dryCount: number;
  readonly currentDrySpell: number;
  readonly maxDrySpell: number;
  readonly currentProfitRun: number;
  readonly maxProfitRun: number;
  readonly featureEntries: number;
  readonly featureRounds: number;
  readonly realizedRtp: number | null;
  readonly hitRate: number | null;
  readonly profitRate: number | null;
  readonly curvePoints: readonly bigint[];
  readonly convergence: readonly PlaytestConvergenceBand[];
  readonly expected: PlaytestExpectedReference;
}

const exactIntegerPattern = /^(0|[1-9][0-9]*)$/u;
const maxBands = 5;

export function classifyPlaytestPayout(
  payoutMicros: bigint,
  roundCost: bigint = wagerMicros,
): PayoutClassification {
  const effectiveWager = roundCost > 0n ? roundCost : wagerMicros;
  const bigThreshold =
    effectiveWager === wagerMicros ? bigWinMicros : effectiveWager * 2n;
  const isHit = payoutMicros > 0n;
  const isProfit = payoutMicros > effectiveWager;
  const isBreakEven = payoutMicros === effectiveWager;
  const isPartial = payoutMicros > 0n && payoutMicros < effectiveWager;
  const isDry = payoutMicros < effectiveWager;
  const isBigWin = payoutMicros >= bigThreshold;
  const category: PayoutCategory = !isHit
    ? "miss"
    : isPartial
      ? "partial"
      : isBreakEven
        ? "break-even"
        : "profit";
  return {
    category,
    isHit,
    isProfit,
    isBreakEven,
    isPartial,
    isDry,
    isBigWin,
  };
}

export function ratioToNumber(numerator: bigint, denominator: bigint): number {
  if (denominator <= 0n || numerator === 0n) return 0;
  // Scale to 10^-9 precision in bigint to avoid precision loss on large denominators.
  const scaled = (numerator * 1_000_000_000n) / denominator;
  return Number(scaled) / 1_000_000_000;
}

export function formatPercent(ratio: number, digits = 1): string {
  return `${(ratio * 100).toFixed(digits)}%`;
}

export function formatAllocationPercent(value: AllocationFraction): string {
  if (value.denominator <= 0n) return "0.0%";
  const pctRatio = ratioToNumber(value.numerator, value.denominator);
  const pct = pctRatio * 100;
  if (pct > 0 && pct < 0.05) {
    return `${pct.toFixed(2)}%`;
  }
  return `${pct.toFixed(1)}%`;
}

/**
 * Session percentage for presentation: one decimal under Standard precision
 * (matching `formatPercent`), four under High.
 */
export function formatSessionPercent(
  ratio: number,
  display: DisplayPreferences,
): string {
  return formatRatioPercent(ratio, display, {
    standardDigits: 1,
    standardScientific: false,
  });
}

/**
 * Label for a convergence band's `[lower, upper)` payout range. Multiplier
 * ranges drop the repeated `×` on the lower bound (`2–5×`); currency ranges
 * keep the symbol on both bounds (`€2.00–€5.00`).
 */
export function formatBandLabel(
  lower: bigint,
  upper: bigint | null,
  fmt: PayoutFormatter = formatMicrosX,
): string {
  if (lower === 0n && upper === 1n) return fmt(0n);
  if (upper === null) {
    return `${fmt(lower)}+`;
  }
  const low = lower === 1n ? fmt(0n) : fmt(lower);
  const lowText = low.endsWith("×") ? low.slice(0, -1) : low;
  return `${lowText}–${fmt(upper)}`;
}

export function matchesPlaytestBand(
  payoutMicros: bigint,
  band: PlaytestBandSpec,
): boolean {
  if (payoutMicros < band.lowerMicros) return false;
  if (band.upperMicros !== null && payoutMicros >= band.upperMicros) {
    return false;
  }
  return true;
}

export function buildPayoutBands(
  draft: Pick<
    LinesDraft,
    "targets" | "wagerModes" | "activeWagerModeId" | "wagerTargets"
  >,
): readonly PlaytestBandSpec[] {
  const zeroBand: PlaytestBandSpec = {
    id: "0",
    label: "0×",
    lowerMicros: 0n,
    upperMicros: 1n,
  };
  const positiveRanges = resolveActiveTargets(draft).mix.ranges;
  if (positiveRanges.length === 0) {
    return [
      zeroBand,
      {
        id: "1",
        label: "0–1×",
        lowerMicros: 1n,
        upperMicros: wagerMicros,
      },
      {
        id: wagerMicros.toString(),
        label: "1–2×",
        lowerMicros: wagerMicros,
        upperMicros: 2n * wagerMicros,
      },
      {
        id: (2n * wagerMicros).toString(),
        label: "2–5×",
        lowerMicros: 2n * wagerMicros,
        upperMicros: 5n * wagerMicros,
      },
      {
        id: (5n * wagerMicros).toString(),
        label: "5×+",
        lowerMicros: 5n * wagerMicros,
        upperMicros: null,
      },
    ];
  }

  const maxPositive = maxBands - 1;
  const kept = positiveRanges.slice(0, maxPositive);
  const bands: PlaytestBandSpec[] = [zeroBand];
  for (let i = 0; i < kept.length; i++) {
    const range = kept[i];
    if (!range) continue;
    const isLast = i === kept.length - 1;
    const next = kept[i + 1];
    const upperMicros = isLast ? null : (next?.lower ?? range.upper);
    bands.push({
      id: range.lower.toString(),
      label: formatBandLabel(range.lower, upperMicros),
      lowerMicros: range.lower,
      upperMicros,
    });
  }
  return bands;
}

function readExactBigInt(value: unknown): bigint | null {
  if (typeof value !== "string" || !exactIntegerPattern.test(value)) {
    return null;
  }
  try {
    return BigInt(value);
  } catch {
    return null;
  }
}

export function decodeNaturalPlaytestReference(
  raw: unknown,
  expected: {
    readonly inputDigest: string;
    readonly resultDigest: string;
    readonly snapshotHash: string;
  },
  wagerCost: bigint = wagerMicros,
): NaturalPlaytestReference | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  const wire = raw as Record<string, unknown>;
  if (
    wire.version !== 1 ||
    wire.inputDigest !== expected.inputDigest ||
    wire.resultDigest !== expected.resultDigest ||
    wire.snapshotHash !== expected.snapshotHash
  ) {
    return null;
  }
  const dist = wire.distribution;
  if (typeof dist !== "object" || dist === null || Array.isArray(dist)) {
    return null;
  }
  const distribution = dist as Record<string, unknown>;
  if (distribution.method !== "enumerated") {
    return null;
  }
  const combinations = readExactBigInt(distribution.combinations);
  if (combinations === null || combinations <= 0n || combinations > 10_000n) {
    return null;
  }
  const countsWire = distribution.counts;
  if (
    typeof countsWire !== "object" ||
    countsWire === null ||
    Array.isArray(countsWire)
  ) {
    return null;
  }

  let totalObserved = 0n;
  let totalWeightedPayout = 0n;
  let hitTotal = 0n;
  const counts: NaturalPayoutCount[] = [];

  for (const [key, value] of Object.entries(
    countsWire as Record<string, unknown>,
  )) {
    const payout = readExactBigInt(key);
    if (
      payout === null ||
      typeof value !== "number" ||
      !Number.isSafeInteger(value) ||
      value <= 0
    ) {
      return null;
    }
    const count = BigInt(value);
    totalObserved += count;
    if (totalObserved > combinations) return null;
    totalWeightedPayout += payout * count;
    if (payout > 0n) hitTotal += count;
    counts.push({ payout, count });
  }

  if (totalObserved !== combinations) return null;

  const effectiveWager = wagerCost > 0n ? wagerCost : wagerMicros;
  return {
    method: "enumerated",
    combinations,
    rtp: ratioToNumber(totalWeightedPayout, combinations * effectiveWager),
    hitRate: ratioToNumber(hitTotal, combinations),
    counts,
  };
}

export function resolveExpectedReference(options: {
  readonly source: PlaytestSource;
  readonly bands: readonly PlaytestBandSpec[];
  readonly runReport: GenerationReport | null;
  readonly naturalReference: NaturalPlaytestReference | null;
}): PlaytestExpectedReference {
  const { source, bands, runReport, naturalReference } = options;

  if (source === "final" && runReport) {
    const allBuckets = runReport.groups.flatMap((group) => group.buckets);
    const bandExpected = bands.map((band) => {
      let pctSum = 0;
      for (const bucket of allBuckets) {
        if (matchesPlaytestBand(bucket.payout, band)) {
          pctSum += bucket.probability;
        }
      }
      return Math.min(1, Math.max(0, pctSum / 100));
    });
    let hitPct = 0;
    for (const bucket of allBuckets) {
      if (bucket.payout > 0n) hitPct += bucket.probability;
    }
    return {
      sourceLabel: "Final Pool",
      available: true,
      rtp: runReport.assignedRtp / 100,
      hitRate: Math.min(1, Math.max(0, hitPct / 100)),
      bandExpected,
    };
  }

  if (source !== "final" && naturalReference) {
    const bandExpected = bands.map((band) => {
      let mass = 0n;
      for (const entry of naturalReference.counts) {
        if (matchesPlaytestBand(entry.payout, band)) {
          mass += entry.count;
        }
      }
      return ratioToNumber(mass, naturalReference.combinations);
    });
    return {
      sourceLabel: "Natural",
      available: true,
      rtp: naturalReference.rtp,
      hitRate: naturalReference.hitRate,
      bandExpected,
    };
  }

  return {
    sourceLabel: source === "final" ? "Final Pool" : "Natural",
    available: false,
    rtp: null,
    hitRate: null,
    bandExpected: bands.map(() => null),
  };
}

export function computePlaytestSessionMetrics(options: {
  readonly source: PlaytestSource;
  readonly startBankrollMicros: bigint;
  readonly history: readonly PlaytestRound[];
  readonly draft: Pick<LinesDraft, "targets">;
  readonly runReport: GenerationReport | null;
  readonly naturalReference: NaturalPlaytestReference | null;
}): PlaytestSessionMetrics {
  const {
    source,
    startBankrollMicros,
    history,
    draft,
    runReport,
    naturalReference,
  } = options;

  const bands = buildPayoutBands(draft);
  const expected = resolveExpectedReference({
    source,
    bands,
    runReport,
    naturalReference,
  });

  const bandCounts = bands.map(() => 0);
  const curvePoints: bigint[] = [0n];

  let runningNetMicros = 0n;
  let peakNetMicros = 0n;
  let maxDrawdownMicros = 0n;
  let totalPayoutMicros = 0n;
  let totalWageredMicros = 0n;
  let bestRoundMicros = 0n;

  let hitCount = 0;
  let profitCount = 0;
  let breakEvenCount = 0;
  let partialCount = 0;
  let dryCount = 0;

  let currentDrySpell = 0;
  let maxDrySpell = 0;
  let currentProfitRun = 0;
  let maxProfitRun = 0;

  let featureEntries = 0;
  let featureRounds = 0;

  for (const round of history) {
    const payout = round.payout;
    const roundCost = roundWagerMicros(round);
    totalPayoutMicros += payout;
    totalWageredMicros += roundCost;
    runningNetMicros += payout - roundCost;
    curvePoints.push(runningNetMicros);

    if (runningNetMicros > peakNetMicros) {
      peakNetMicros = runningNetMicros;
    }
    const drawdown = peakNetMicros - runningNetMicros;
    if (drawdown > maxDrawdownMicros) {
      maxDrawdownMicros = drawdown;
    }
    if (payout > bestRoundMicros) {
      bestRoundMicros = payout;
    }

    const cls = classifyPlaytestPayout(payout, roundCost);
    if (cls.isHit) hitCount += 1;
    if (cls.isProfit) profitCount += 1;
    if (cls.isBreakEven) breakEvenCount += 1;
    if (cls.isPartial) partialCount += 1;
    if (cls.isDry) {
      dryCount += 1;
      currentDrySpell += 1;
      if (currentDrySpell > maxDrySpell) maxDrySpell = currentDrySpell;
    } else {
      currentDrySpell = 0;
    }

    if (cls.isProfit) {
      currentProfitRun += 1;
      if (currentProfitRun > maxProfitRun) maxProfitRun = currentProfitRun;
    } else {
      currentProfitRun = 0;
    }

    if (round.featureEntries > 0) {
      featureRounds += 1;
      featureEntries += round.featureEntries;
    }

    for (let i = 0; i < bands.length; i++) {
      const band = bands[i];
      if (band && matchesPlaytestBand(payout, band)) {
        bandCounts[i] = (bandCounts[i] ?? 0) + 1;
        break;
      }
    }
  }

  const paidSpins = history.length;
  const balanceMicros = startBankrollMicros + runningNetMicros;
  const realizedRtp =
    totalWageredMicros > 0n
      ? ratioToNumber(totalPayoutMicros, totalWageredMicros)
      : null;
  const hitRate = paidSpins > 0 ? hitCount / paidSpins : null;
  const profitRate = paidSpins > 0 ? profitCount / paidSpins : null;

  const convergence: PlaytestConvergenceBand[] = bands.map((band, idx) => {
    const observedCount = bandCounts[idx] ?? 0;
    return {
      ...band,
      observedCount,
      observedProbability: paidSpins > 0 ? observedCount / paidSpins : 0,
      expectedProbability: expected.bandExpected[idx] ?? null,
    };
  });

  return {
    startBankrollMicros,
    balanceMicros,
    netMicros: runningNetMicros,
    peakNetMicros,
    maxDrawdownMicros,
    totalPayoutMicros,
    totalWageredMicros,
    bestRoundMicros,
    paidSpins,
    hitCount,
    profitCount,
    breakEvenCount,
    partialCount,
    dryCount,
    currentDrySpell,
    maxDrySpell,
    currentProfitRun,
    maxProfitRun,
    featureEntries,
    featureRounds,
    realizedRtp,
    hitRate,
    profitRate,
    curvePoints,
    convergence,
    expected,
  };
}
