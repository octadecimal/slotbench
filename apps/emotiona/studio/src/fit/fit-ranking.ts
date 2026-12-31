import { baseWager } from "../round-contract/composed";
import {
  fraction,
  lessThan,
  product,
  quotient,
  sum,
} from "../round-contract/allocation-fraction";
import type { AllocationFraction } from "../round-contract/allocation-fraction";
import type {
  FitCandidate,
  FitMetrics,
  FitReport,
  GeneticCandidate,
  GeneticReport,
} from "./fit-service";
import { fitTargets } from "./fit-settings";
import type { FitSettings } from "./fit-settings";
import type { LinesDraft } from "../model/lines-draft";

export const fitGoals = [
  { key: "rtp", label: "RTP accuracy", short: "RTP" },
  { key: "hit", label: "Hit rate accuracy", short: "Hit rate" },
  { key: "edits", label: "Fewer edits", short: "Edits" },
  { key: "diversity", label: "Outcome diversity", short: "Diversity" },
] as const;

export type FitGoal = (typeof fitGoals)[number]["key"];
export type FitWeights = Readonly<Record<FitGoal, number>>;

export const fitPresets = {
  rtp: {
    label: "Prioritize RTP",
    weights: { rtp: 85, hit: 25, edits: 10, diversity: 10 },
  },
  edits: {
    label: "Prioritize fewer edits",
    weights: { rtp: 10, hit: 5, edits: 90, diversity: 5 },
  },
  hit: {
    label: "Prioritize hit rate",
    weights: { rtp: 10, hit: 90, edits: 5, diversity: 5 },
  },
  diversity: {
    label: "Prioritize diversity",
    weights: { rtp: 5, hit: 10, edits: 5, diversity: 95 },
  },
} satisfies Record<string, { label: string; weights: FitWeights }>;

export type FitPreset = keyof typeof fitPresets | "custom";

/**
 * Priority weights for `"Price discovery only"` mode: zeroes edit-count,
 * hit-rate, and diversity penalties so the optimizer never biases against
 * moving away from the initial Buy Bonus / Ante Bet price.
 */
export const priceDiscoveryWeights: FitWeights = {
  rtp: 100,
  hit: 0,
  edits: 0,
  diversity: 0,
};

export function fitScoring(draft: LinesDraft, settings: FitSettings) {
  const { rtp, hit } = fitTargets(draft);
  return {
    rtp,
    hit,
    oddsGapScale: fraction(5n, 100n),
    eligibleEdits: settings.variants
      ? 1
      : settings.awards.length + settings.counts.length,
    usesVariants: settings.variants !== undefined,
    diversityGoal: 16,
  };
}

type FitScoring = ReturnType<typeof fitScoring>;
export type FitLosses = Record<FitGoal, AllocationFraction | null>;

export function fitWeightTotal(weights: FitWeights, hasRtp: boolean) {
  return (
    (hasRtp ? weights.rtp : 0) + weights.hit + weights.edits + weights.diversity
  );
}

export const fitRtp = ({
  totalUnits,
  rounds,
  eligibleRounds,
  wager,
  exactRtp,
}: FitMetrics) => {
  if (exactRtp !== undefined) {
    return fraction(BigInt(exactRtp.numerator), BigInt(exactRtp.denominator));
  }
  const scored = eligibleRounds ?? rounds;
  const wagerMicros = wager !== undefined ? BigInt(wager) : baseWager;
  return scored <= 0
    ? fraction(0n)
    : fraction(BigInt(totalUnits), BigInt(scored) * wagerMicros);
};
export const fitHit = ({
  hits,
  rounds,
  eligibleRounds,
  exactHitRate,
}: FitMetrics) => {
  if (exactHitRate !== undefined) {
    return fraction(
      BigInt(exactHitRate.numerator),
      BigInt(exactHitRate.denominator),
    );
  }
  const scored = eligibleRounds ?? rounds;
  return scored <= 0 ? fraction(0n) : fraction(BigInt(hits), BigInt(scored));
};
export const fitEditCount = (
  { edits, iteration }: FitCandidate,
  usesVariants = false,
) =>
  usesVariants
    ? Number(iteration > 0)
    : edits.awards.length + edits.counts.length;

function gap(value: AllocationFraction, target: AllocationFraction) {
  const difference =
    value.numerator * target.denominator - target.numerator * value.denominator;
  return fraction(
    difference < 0n ? -difference : difference,
    value.denominator * target.denominator,
  );
}

export function fitLosses(
  metrics: FitMetrics,
  edits: number,
  scoring: FitScoring,
): FitLosses {
  const { rtp, hit, oddsGapScale, eligibleEdits, diversityGoal } = scoring;
  return {
    rtp:
      rtp === null ? null : quotient(gap(fitRtp(metrics), rtp), oddsGapScale),
    hit: quotient(gap(fitHit(metrics), hit), oddsGapScale),
    edits: fraction(BigInt(edits), BigInt(eligibleEdits)),
    diversity: fraction(
      BigInt(Math.max(0, diversityGoal - metrics.distinctPayouts)),
      BigInt(diversityGoal),
    ),
  };
}

export function weightedFitLoss(losses: FitLosses, weights: FitWeights) {
  const total = fitWeightTotal(weights, losses.rtp !== null);
  if (!total) return null;
  const weighted = fitGoals.reduce((value, { key }) => {
    const loss = losses[key];
    return loss === null || !weights[key]
      ? value
      : sum(value, product(loss, fraction(BigInt(weights[key]))));
  }, fraction(0n));
  return quotient(weighted, fraction(BigInt(total)));
}

export function fitEvidence(
  report: FitReport,
  sourceHash: string,
  scoring: FitScoring,
) {
  if (scoring.usesVariants && !report.baseline) return [];
  const seen = new Set([sourceHash]);
  return report.ranked.flatMap((candidate) => {
    if (seen.has(candidate.snapshotHash)) return [];
    seen.add(candidate.snapshotHash);
    return [
      {
        candidate,
        losses: fitLosses(
          candidate.metrics,
          fitEditCount(candidate, scoring.usesVariants),
          scoring,
        ),
      },
    ];
  });
}

export function rankFits(
  evidence: ReturnType<typeof fitEvidence>,
  weights: FitWeights,
) {
  return evidence
    .flatMap((entry) => {
      const loss = weightedFitLoss(entry.losses, weights);
      return loss === null ? [] : [{ ...entry, loss }];
    })
    .sort((a, b) => {
      if (lessThan(a.loss, b.loss)) return -1;
      if (lessThan(b.loss, a.loss)) return 1;
      return a.candidate.snapshotHash.localeCompare(b.candidate.snapshotHash);
    });
}

export function priorityLossBar(
  loss: AllocationFraction,
  losses: FitLosses,
  weights: FitWeights,
) {
  const numericLoss = Math.max(
    0,
    Number(loss.numerator) / Number(loss.denominator),
  );
  // Strictly decreasing in the ranked weighted loss so bar length always matches rank order.
  const totalPercent = 100 / (1 + numericLoss);
  const shares = fitGoals.map(({ key }) => {
    const value = losses[key];
    const weight = weights[key];
    if (value === null || weight <= 0) return { key, share: 0 };
    const goalLoss = Math.max(
      0,
      Number(value.numerator) / Number(value.denominator),
    );
    return { key, share: weight / (1 + goalLoss) };
  });
  const shareTotal = shares.reduce((acc, item) => acc + item.share, 0);
  const segments = shares.map(({ key, share }) => ({
    key,
    percent: shareTotal > 0 ? (share / shareTotal) * totalPercent : 0,
  }));
  return { totalPercent, segments };
}

export function geneticScoring(draft: LinesDraft, report: GeneticReport) {
  const { rtp, hit } = fitTargets(draft);
  return {
    rtp,
    hit,
    oddsGapScale: fraction(5n, 100n),
    eligibleEdits: Math.max(1, report.eligibleEdits),
    usesVariants: false,
    diversityGoal: 16,
  };
}

export function geneticCandidateMetrics(
  candidate: GeneticCandidate,
): FitMetrics {
  return candidate.holdoutMetrics ?? candidate.trainingMetrics;
}

export function geneticEvidence(
  report: GeneticReport,
  sourceHash: string,
  scoring: FitScoring,
) {
  const seen = new Set([sourceHash]);
  return report.ranked.flatMap((candidate) => {
    if (seen.has(candidate.snapshotHash)) return [];
    seen.add(candidate.snapshotHash);
    const metrics = geneticCandidateMetrics(candidate);
    return [
      {
        candidate,
        losses: fitLosses(metrics, candidate.editCount, scoring),
      },
    ];
  });
}

export function rankGeneticFits(
  evidence: ReturnType<typeof geneticEvidence>,
  weights: FitWeights,
) {
  return evidence
    .flatMap((entry) => {
      const loss = weightedFitLoss(entry.losses, weights);
      return loss === null ? [] : [{ ...entry, loss }];
    })
    .sort((a, b) => {
      if (lessThan(a.loss, b.loss)) return -1;
      if (lessThan(b.loss, a.loss)) return 1;
      return a.candidate.snapshotHash.localeCompare(b.candidate.snapshotHash);
    });
}

export function priorityDivergedFromEvolution(
  activeWeights: FitWeights,
  evolvedWeights: FitWeights,
) {
  return (
    activeWeights.rtp !== evolvedWeights.rtp ||
    activeWeights.hit !== evolvedWeights.hit ||
    activeWeights.edits !== evolvedWeights.edits ||
    activeWeights.diversity !== evolvedWeights.diversity
  );
}
