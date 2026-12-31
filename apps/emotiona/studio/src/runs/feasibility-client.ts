import { sendStudioRequest } from "../auth/service-transport";
import {
  sum,
  type AllocationFraction,
} from "../round-contract/allocation-fraction";
import type { LinesAllocationLedger } from "../model/lines-allocation";

function wireShare(value: AllocationFraction | null) {
  return (
    value && {
      numerator: value.numerator.toString(),
      denominator: value.denominator.toString(),
    }
  );
}

export function feasibilityPlan(ledger: LinesAllocationLedger) {
  const { cap, zero, ranges } = ledger;
  return {
    cap: cap.toString(),
    hitRate: wireShare(
      ranges
        .map(({ probability }) => probability)
        .reduce(sum, {
          numerator: 0n,
          denominator: 1n,
        }),
    ),
    rtp: wireShare(ledger.contribution),
    exacts: [
      {
        payout: "0",
        probability: wireShare(zero.probability),
        minima: zero.minima,
      },
      ...ranges.flatMap(({ exacts }) =>
        exacts.map(({ payout, probability, minima }) => ({
          payout: payout.toString(),
          probability: wireShare(probability),
          minima,
        })),
      ),
    ],
    ranges: ranges.map(({ remainder, minima }) => ({
      lower: remainder.lower.toString(),
      upper: (remainder.includesUpper
        ? remainder.upper
        : remainder.upper - 1n
      ).toString(),
      probability: wireShare(remainder.probability),
      mean: wireShare(remainder.mean),
      minima: remainder.minima,
      rangeMinima: minima,
    })),
  };
}

function invalidReport(): never {
  throw new Error("Studio received an invalid feasibility report.");
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    invalidReport();
  return value as Record<string, unknown>;
}

function unsigned(value: unknown) {
  if (typeof value !== "string" || !/^\d{1,32768}$/u.test(value))
    invalidReport();
  return BigInt(value);
}

function decimal(millionths: bigint) {
  const digits = millionths.toString().padStart(7, "0");
  const places = digits.slice(-6).replace(/0+$/u, "");
  return digits.slice(0, -6) + (places ? "." + places : "");
}

function ratioText(value: unknown, units: bigint) {
  const { numerator, denominator } = record(value);
  const divisor = unsigned(denominator);
  if (divisor === 0n) invalidReport();
  return decimal((unsigned(numerator) * units * 1_000_000n) / divisor);
}

function payout(value: unknown) {
  return decimal(unsigned(value)) + "×";
}

function coverageScope({ scope, lower, upper }: Record<string, unknown>) {
  const first = payout(lower);
  const last = payout(upper);
  const interval = first === last ? first : `${first} to ${last}`;
  switch (scope) {
    case "exact":
      return first;
    case "remainder":
      return `Remainder of ${interval}`;
    case "whole-range":
      return `Whole range ${interval}`;
    default:
      return invalidReport();
  }
}

function searchInstruction(status: unknown) {
  switch (status) {
    case "unsearched":
      return "Search for eligible payouts or assign exact returns.";
    case "exhausted":
      return "Extend discovery or assign exact returns.";
    default:
      return invalidReport();
  }
}

export function blockerText(value: unknown) {
  const blocker = record(value);
  const scope = () => `${payout(blocker.lower)} to ${payout(blocker.upper)}`;
  switch (blocker.code) {
    case "stale-evidence":
      return "The game changed. Check feasibility again.";
    case "invalid-cap":
      return "Set a positive maximum win.";
    case "too-many-buckets":
      return "Reduce the number of payout ranges or exact targets.";
    case "arithmetic-limit":
      return "The exact allocation exceeds the calculation limit. Simplify the target shares or means.";
    case "allocation-key-limit":
      return "The ranges include too many exact returns for one allocation. Narrow the ranges or assign selected exact returns.";
    case "invalid-exact":
      return `Set ${payout(blocker.payout)} once and keep it within the cap.`;
    case "invalid-range":
      return `Adjust ${scope()} so the range is within the cap and does not overlap another range.`;
    case "probability-total":
      return `The assigned chance is ${ratioText(blocker.actual, 100n)}%. Assign all 100% of round probability.`;
    case "hit-rate-conflict":
      return `The mix gives ${ratioText(blocker.actual, 100n)}% hits. Adjust the hit target or the chances in the mix.`;
    case "impossible-payout":
      return `${payout(blocker.payout)} is impossible with the current game. Change its target or the game pays.`;
    case "empty-range":
      return `${scope()} has no eligible remainder payouts. Change the range or its assigned chance.`;
    case "range-mean-outside-bounds":
      return `The range starting at ${payout(blocker.lower)} needs a mean from ${ratioText(blocker.minimum, 1n)}× to ${ratioText(blocker.maximum, 1n)}×. Adjust its contribution or the game pays.`;
    case "rtp-outside-bounds":
      return `This mix allows ${ratioText(blocker.minimum, 100n)}% to ${ratioText(blocker.maximum, 100n)}% RTP. Adjust the requested RTP, the chances or the game pays.`;
    case "range-needs-evidence":
      return `${scope()} needs proven remainder payouts. ${searchInstruction(blocker.status)}`;
    case "rtp-needs-evidence":
      return `Proven payouts currently support ${ratioText(blocker.minimum, 100n)}% to ${ratioText(blocker.maximum, 100n)}% RTP. ${searchInstruction(blocker.status)}`;
    case "impossible-diversity":
      return `${coverageScope(blocker)} cannot meet the diversity minimum with its eligible stop combinations. Adjust the minimum or the game.`;
    case "reweighting-disabled":
      return "Payout reweighting is disabled for paid-round counter games. Targets checks feasibility only.";
    default:
      return invalidReport();
  }
}

function coverageText(value: unknown) {
  const gap = record(value);
  const { replayedSeeds, requiredSeeds } = gap;
  if (
    typeof replayedSeeds !== "number" ||
    typeof requiredSeeds !== "number" ||
    !Number.isSafeInteger(replayedSeeds) ||
    !Number.isSafeInteger(requiredSeeds) ||
    replayedSeeds < 0 ||
    requiredSeeds <= replayedSeeds
  )
    invalidReport();
  const scope = coverageScope(gap);
  if (gap.status !== "exhausted" && gap.status !== "unsearched")
    invalidReport();
  const progress =
    gap.status === "exhausted"
      ? "Search budget exhausted."
      : "More discovery is needed.";
  return {
    status: gap.status,
    text: `${scope} has ${replayedSeeds.toLocaleString()} of ${requiredSeeds.toLocaleString()} required seeds. ${progress}`,
  };
}

/** Blockers that Generate's own probe can resolve, so they are not conflicts. */
function needsEvidence(value: unknown) {
  const { code } = record(value);
  return code === "range-needs-evidence" || code === "rtp-needs-evidence";
}

export interface RoundCounterAnalysisReport {
  readonly markerSymbolId: string;
  readonly wildSymbolId: string;
  readonly threshold: number;
  readonly totalCombinations: number;
  readonly maxCombinedAward: bigint;
  readonly period: number;
  readonly reachableStates: readonly number[];
  readonly stationaryRtp: {
    readonly numerator: bigint;
    readonly denominator: bigint;
  };
  readonly stationaryHitRate: {
    readonly numerator: bigint;
    readonly denominator: bigint;
  };
  readonly stationaryWeights: readonly {
    readonly numerator: bigint;
    readonly denominator: bigint;
  }[];
  readonly stateMeanReturns: readonly {
    readonly numerator: bigint;
    readonly denominator: bigint;
  }[];
  readonly stateHitRates: readonly {
    readonly numerator: bigint;
    readonly denominator: bigint;
  }[];
  readonly transitions: readonly (readonly {
    readonly numerator: bigint;
    readonly denominator: bigint;
  }[])[];
}

function readShareObject(value: unknown): {
  readonly numerator: bigint;
  readonly denominator: bigint;
} {
  const { numerator, denominator } = record(value);
  const den = unsigned(denominator);
  if (den === 0n) invalidReport();
  return { numerator: unsigned(numerator), denominator: den };
}

export function decodeRoundCounterAnalysis(
  raw: unknown,
): RoundCounterAnalysisReport {
  const obj = record(raw);
  const markerSymbolId =
    typeof obj.markerSymbolId === "string"
      ? obj.markerSymbolId
      : invalidReport();
  const wildSymbolId =
    typeof obj.wildSymbolId === "string" ? obj.wildSymbolId : invalidReport();
  const threshold =
    typeof obj.threshold === "number" ? obj.threshold : invalidReport();
  const totalCombinations =
    typeof obj.totalCombinations === "number"
      ? obj.totalCombinations
      : invalidReport();
  const maxCombinedAward = unsigned(obj.maxCombinedAward);
  const period = typeof obj.period === "number" ? obj.period : invalidReport();
  if (!Array.isArray(obj.reachableStates)) invalidReport();
  const reachableStates = obj.reachableStates.map((v: unknown) =>
    typeof v === "number" ? v : invalidReport(),
  );
  if (
    !Array.isArray(obj.stationaryWeights) ||
    !Array.isArray(obj.stateMeanReturns) ||
    !Array.isArray(obj.stateHitRates) ||
    !Array.isArray(obj.transitions)
  ) {
    invalidReport();
  }
  return {
    markerSymbolId,
    wildSymbolId,
    threshold,
    totalCombinations,
    maxCombinedAward,
    period,
    reachableStates,
    stationaryRtp: readShareObject(obj.stationaryRtp),
    stationaryHitRate: readShareObject(obj.stationaryHitRate),
    stationaryWeights: obj.stationaryWeights.map(readShareObject),
    stateMeanReturns: obj.stateMeanReturns.map(readShareObject),
    stateHitRates: obj.stateHitRates.map(readShareObject),
    transitions: obj.transitions.map((row: unknown) =>
      Array.isArray(row) ? row.map(readShareObject) : invalidReport(),
    ),
  };
}

export async function checkFeasibility(request: string, signal: AbortSignal) {
  const response = await sendStudioRequest(
    "/api/studio/lines-feasibility",
    request,
    signal,
  );
  if (response.status === 503)
    throw new Error(
      "The server is busy with other runs. Wait a moment, then try again.",
    );
  if (!response.ok)
    throw new Error("Studio could not check feasibility. Try again.");
  const result = record(await response.json());
  const { method } = record(result.support);
  if (
    method !== "enumerated" &&
    method !== "round-counter" &&
    method !== "bounded" &&
    method !== "seeded"
  )
    invalidReport();
  const assessment = record(result.assessment);
  if (
    !Array.isArray(assessment.blockers) ||
    !Array.isArray(assessment.coverageGaps)
  )
    invalidReport();
  if (
    assessment.export !== "blocked" &&
    assessment.export !== "requires-pool-verification"
  )
    invalidReport();
  const planHash = result.planHash;
  if (
    planHash !== null &&
    (typeof planHash !== "string" || !/^[a-f0-9]{64}$/u.test(planHash))
  )
    invalidReport();
  const roundCounter =
    result.roundCounter !== undefined && result.roundCounter !== null
      ? decodeRoundCounterAnalysis(result.roundCounter)
      : undefined;
  return {
    method,
    blockers: Array.from(assessment.blockers, (blocker: unknown) => ({
      text: blockerText(blocker),
      needsEvidence: needsEvidence(blocker),
    })),
    frozen: planHash !== null,
    coverage: Array.from(assessment.coverageGaps, coverageText),
    ...(roundCounter !== undefined && { roundCounter }),
  };
}

export type FeasibilityReport = Awaited<ReturnType<typeof checkFeasibility>>;

export async function checkExactPayoutEvidence(
  draft: string,
  plan: ReturnType<typeof feasibilityPlan>,
  signal: AbortSignal,
) {
  const response = await sendStudioRequest(
    "/api/studio/lines-feasibility",
    JSON.stringify({
      draft: JSON.parse(draft) as unknown,
      plan,
      checkExactPayouts: true,
    }),
    signal,
  );
  if (!response.ok) invalidReport();
  const { exactPayoutEvidence } = record(await response.json());
  if (!Array.isArray(exactPayoutEvidence)) invalidReport();
  return Array.from(exactPayoutEvidence, (row: unknown) => {
    const { method, payout, hits, trials, probability } = record(row);
    const amount = unsigned(payout);
    if (method === "impossible") return { method, amount } as const;
    if (method === "stationary") {
      return {
        method,
        amount,
        probability: readShareObject(probability),
      } as const;
    }
    if (
      (method !== "enumerated" && method !== "sampled") ||
      typeof hits !== "number" ||
      !Number.isSafeInteger(hits) ||
      hits < 0 ||
      typeof trials !== "number" ||
      !Number.isSafeInteger(trials) ||
      trials < 1 ||
      hits > trials
    )
      invalidReport();
    return { method, amount, hits, trials } as const;
  });
}
