import { baseWager, maxWagerCost } from "../round-contract/composed";
import { awardUnits } from "../round-contract/resolution-exact";
import type { resolveLinesMath } from "../round-contract/resolution";
import type { AllocationFraction } from "../round-contract/allocation-fraction";
import { resolveActiveTargets } from "../model/active-targets";
import { buildAllocationLedger } from "../model/lines-allocation";
import { mixHitRate } from "../model/live-mix";
import {
  draftDimensions,
  isDefaultDimensions,
  reelHeightFor,
} from "../model/grid-dimensions";
import { activeLines, tiers } from "../model/lines-draft";
import type { LinesDraft } from "../model/lines-draft";
import {
  enabledFeatureModeIds,
  featureIndependentWeights,
  inheritedFromBaseForDraft,
  resolveModeDraft,
} from "../model/mode-overrides";
import { activeWagerMode } from "../model/wager-modes";
import {
  fitVariants,
  stripArrangementSpec,
  weightGeneSpec,
} from "./fit-variants";
import type { VariantScope } from "./fit-variants";
import type { FitWeights } from "./fit-ranking";
import { readPayCell } from "../model/paytable-model";
import { countStops, reelConstraints } from "../model/reel-constraints";
import { hasArrangementLimits } from "../model/reel-weighting";

export type FitScope =
  | { kind: "all"; awards: boolean; reels: boolean; reel?: number }
  | { kind: "paytable"; symbolId: string }
  | { kind: "reel"; reel: number }
  | VariantScope;

const units = (value: string) => BigInt(awardUnits([value], "exact"));
const maxUnits = (1n << 64n) - 1n;
const min = (a: bigint, b: bigint) => (a < b ? a : b);
const max = (a: bigint, b: bigint) => (a > b ? a : b);
const budget = 64;
const maxSeconds = 20;
const parameterLimit = 32;

const fitSourceHelp =
  "In Reels, switch Draw source to Cyclic reel strips to use fitting.";
const fitWinRulesHelp =
  "Fitting requires classic line wins. In Win Rules, choose Restore classic line wins.";
export const fitArrangementHelp =
  "Use Clear arrangement limits in Reels to fit those counts.";

export function fitCountScope(draft: LinesDraft, scope: FitScope) {
  const included: number[] = [];
  const excluded: number[] = [];
  if (
    (scope.kind !== "all" && scope.kind !== "reel") ||
    (scope.kind === "all" && !scope.reels)
  )
    return { included, excluded };

  for (const reel of draft.strips.keys()) {
    if (scope.reel !== undefined && scope.reel !== reel) continue;
    const rows = draft.reelWeights?.find((entry) => entry.reel === reel)?.rows;
    const reelHeight = reelHeightFor(draft, reel);
    (rows?.some((row) => hasArrangementLimits(row, reelHeight))
      ? excluded
      : included
    ).push(reel);
  }
  return { included, excluded };
}

function goal(value: AllocationFraction) {
  const numerator = value.numerator * 1_000_000n;
  return (numerator * 2n + value.denominator) / (2n * value.denominator);
}

type AwardKey = { symbolId: string; count: number };

function awardSettings(draft: LinesDraft, scope: FitScope) {
  const rows = new Map(
    draft.symbols.map((symbol) => [symbol.id, tiers.indexOf(symbol.tier)]),
  );
  const exemptScatterId = draft.freeSpins?.symbolId;
  const cells = draft.awards.map(({ symbolId, count, multiplier }) => {
    const key = { symbolId, count };
    const { rule, increment, policy } = readPayCell(draft, key);
    const amount = units(multiplier);
    const step = units(increment);
    const allowed =
      policy !== "Locked" &&
      ((scope.kind === "all" && scope.awards) ||
        (scope.kind === "paytable" && scope.symbolId === symbolId));
    return {
      key,
      amount,
      step,
      min: allowed ? (rule?.min ? units(rule.min) : step) : amount,
      max: allowed
        ? rule?.max
          ? units(rule.max)
          : max(amount, min(draft.targets.cap, maxUnits))
        : amount,
      independent: rule?.independent === true,
    };
  });
  const adjustable = (cell: (typeof cells)[number]) =>
    cell.min < cell.amount || cell.max > cell.amount;
  const order: [AwardKey, AwardKey][] = [];
  const pairs: [(typeof cells)[number], (typeof cells)[number]][] = [];
  const groups: (typeof cells)[] = [];
  for (const [index, cell] of cells.entries()) {
    const tied = cell.independent
      ? []
      : groups.filter((group) =>
          group.some(
            (peer) =>
              peer.amount === cell.amount &&
              (peer.key.symbolId === cell.key.symbolId ||
                peer.key.count === cell.key.count),
          ),
        );
    if (!cell.independent) {
      groups.push([cell, ...tied.flat()]);
      for (const group of tied) groups.splice(groups.indexOf(group), 1);
    }
    for (const peer of cells.slice(index + 1)) {
      if (
        cell.key.symbolId === peer.key.symbolId ||
        cell.key.count !== peer.key.count ||
        cell.key.symbolId === exemptScatterId ||
        peer.key.symbolId === exemptScatterId
      )
        continue;
      const a = rows.get(cell.key.symbolId) ?? 0;
      const b = rows.get(peer.key.symbolId) ?? 0;
      if (a !== b) pairs.push(a < b ? [cell, peer] : [peer, cell]);
    }
  }
  for (const group of groups) {
    if (group.some((cell) => !adjustable(cell))) {
      for (const cell of group) cell.min = cell.max = cell.amount;
    }
  }
  for (const [low, high] of pairs) {
    if (!adjustable(low) && !adjustable(high)) continue;
    if (low.amount > high.amount)
      throw new Error(
        "Correct paytable tier order before fitting these awards.",
      );
    if (!adjustable(low)) high.min = max(high.min, low.amount);
    else if (!adjustable(high)) low.max = min(low.max, high.amount);
    else order.push([low.key, high.key]);
  }
  const awards = cells.filter(adjustable).map((cell) => ({
    ...cell.key,
    min: cell.min.toString(),
    max: cell.max.toString(),
    increment: cell.step.toString(),
  }));
  const ties = groups
    .filter((group) => group.length > 1 && group.some(adjustable))
    .map((group) => group.map(({ key }) => key));
  return { awards, ties, awardOrder: order };
}

export function fitTargets(draft: LinesDraft) {
  const activeTargets = resolveActiveTargets(draft);
  const ledgerWager =
    activeTargets.capWarning !== undefined ? baseWager : activeTargets.wager;
  const ledger = buildAllocationLedger(activeTargets.mix, ledgerWager);
  return {
    cap: ledger.cap,
    rtp: ledger.contribution,
    hit: mixHitRate(ledger),
    wager: activeTargets.wager,
  };
}

export function plannedExactPayouts(draft: LinesDraft) {
  const activeTargets = resolveActiveTargets(draft);
  const ledgerWager =
    activeTargets.capWarning !== undefined ? baseWager : activeTargets.wager;
  const { zero, ranges } = buildAllocationLedger(
    activeTargets.mix,
    ledgerWager,
  );
  const positive = ranges.flatMap(({ exacts }) =>
    exacts
      .filter(({ probability }) => probability.numerator > 0n)
      .map(({ payout }) => payout.toString()),
  );
  return zero.probability.numerator > 0n ? ["0", ...positive] : positive;
}

export function fitSettings(
  draft: LinesDraft,
  scope: FitScope,
  sampleSeed: number[],
) {
  const target = fitTargets(draft);
  const stopLocks = draft.lockedStops ?? [];
  const countLocks = (draft.reelConstraints ?? []).flatMap(({ reel, counts }) =>
    counts.map((lock) => ({ reel, ...lock })),
  );
  const variantScope =
    scope.kind === "arrangement" || scope.kind === "distribution"
      ? scope
      : undefined;
  const variants = variantScope && fitVariants(draft, variantScope, sampleSeed);
  if (variants?.kind === "strip") {
    const { reel } = variants;
    for (const { id, enabled, weight } of draft.symbols) {
      if (
        enabled &&
        weight.policy === "Locked" &&
        !countLocks.some((lock) => lock.reel === reel && lock.symbolId === id)
      )
        countLocks.push({
          reel,
          symbolId: id,
          count: countStops(draft.strips[reel] ?? [], id),
        });
    }
  }
  const requiredPayout = variantScope?.requiredPayout;
  if (requiredPayout && !plannedExactPayouts(draft).includes(requiredPayout))
    throw new Error("Choose an exact payout from the current planned mix.");
  const requiredPayouts = requiredPayout ? [requiredPayout] : [];
  const { included, excluded } = fitCountScope(draft, scope);
  const counts = draft.strips.flatMap((strip, reel) => {
    if (!included.includes(reel)) return [];
    const locks = stopLocks.filter((lock) => lock.reel === reel);
    const fixedCounts = reelConstraints(draft, reel).counts;
    const adjustable = draft.symbols.filter(
      ({ id, enabled, weight }) =>
        enabled &&
        weight.policy !== "Locked" &&
        !fixedCounts.some(({ symbolId }) => symbolId === id),
    );
    const movable = adjustable.reduce(
      (total, { id }) =>
        total +
        countStops(strip, id) -
        locks.filter(({ stop }) => strip[stop] === id).length,
      0,
    );
    if (!movable || adjustable.length < 2) return [];
    return adjustable.map(({ id: symbolId }) => {
      const min = locks.filter(({ stop }) => strip[stop] === symbolId).length;
      return { reel, symbolId, min, max: min + movable };
    });
  });
  const pay = awardSettings(draft, scope);
  if (
    pay.awards.length + counts.length > parameterLimit ||
    pay.awardOrder.length > 64
  )
    throw new Error(
      "Narrow the search to an award row or one reel to fit within the optimizer’s limits.",
    );
  if (!variants && !pay.awards.length && !counts.length)
    throw new Error(
      excluded.length
        ? `There are no adjustable awards or reel counts in this scope. ${fitArrangementHelp}`
        : "There are no adjustable awards or reel counts in this scope.",
    );
  return {
    iterations: budget,
    maxSeconds,
    samples: Math.min(
      128,
      Math.floor(16_384 / Math.max(1, activeLines(draft.lines).length)),
    ),
    sampleSeed,
    cap: target.cap.toString(),
    targetRtp: target.rtp === null ? null : goal(target.rtp).toString(),
    targetHitPpm: Number(goal(target.hit)),
    ...pay,
    counts,
    stopLocks,
    countLocks,
    ...(variants && { variants, constraints: { requiredPayouts } }),
  };
}

export type FitSettings = ReturnType<typeof fitSettings>;

// The optimizer accepts only cyclic strips with the classic v1 evaluator.
export function fitBlockReason(draft: LinesDraft, scope?: FitScope) {
  if (activeWagerMode(draft) !== undefined)
    return "Lattice fitting supports standard 1× games only. Use Genetic optimization (lines-optimizer-v2) for Ante Bet and Buy Bonus modes.";
  if (!isDefaultDimensions(draftDimensions(draft)))
    return "Lattice fitting supports 5×3 grids only. Use Genetic optimization (lines-optimizer-v2) for custom grid dimensions.";
  if (draft.maximumReturnPolicy)
    return "Fit requires the Hard stop maximum return policy.";
  if (scope?.kind === "distribution") {
    if (scope.feature)
      return !draft.freeSpins || !featureIndependentWeights(draft)
        ? "Enable Free Spins and override its source with cell weights in Features to fit a feature distribution."
        : undefined;
    if (draft.freeSpins || draft.holdSpin || draft.winRules)
      return "Lattice distribution fitting requires classic line wins without features. Use Genetic optimization to tune Base, Free Spins, or Hold & Spin weights.";
    return draft.source !== "independent"
      ? "Choose Independent cell weights in Reels to fit the base distribution."
      : undefined;
  }
  if (draft.freeSpins)
    return "Optimization is unavailable with Free Spins. Use generation to evaluate settled rounds.";
  if (draft.holdSpin)
    return "Optimization is unavailable with Hold & Spin. Use Genetic optimization or generation to evaluate settled rounds.";
  if (draft.winRules !== undefined)
    return draft.source === "independent"
      ? `${fitWinRulesHelp} ${fitSourceHelp}`
      : fitWinRulesHelp;
  if (draft.source === "independent") return fitSourceHelp;
  return undefined;
}

export type GeneticPresetKey =
  "quick" | "standard" | "deep" | "until-target" | "custom";

export const DEFAULT_RTP_TOLERANCE_PPM = 2_000; // ±0.20pp
export const DEFAULT_HIT_TOLERANCE_PPM = 5_000; // ±0.50pp
export const DEFAULT_CONFIRM_ROUNDS = 256_000;
export const DEFAULT_UNTIL_TARGET_GENERATIONS = 5_000;
export const DEFAULT_UNTIL_TARGET_MAX_SECONDS = 900;

export interface TargetStopConfigInput {
  readonly rtpTolerancePpm?: number;
  readonly hitTolerancePpm?: number;
  readonly confirmRounds?: number;
}

export interface GeneticConfigInput {
  readonly preset: GeneticPresetKey;
  readonly generations: number;
  readonly populationSize: number;
  readonly trainingRounds: number;
  readonly holdoutRounds: number;
  readonly holdoutTopK: number;
  readonly maxSeconds?: number;
  readonly elitismCount?: number;
  readonly tournamentSize?: number;
  readonly crossoverRatePpm?: number;
  readonly mutationRatePpm?: number;
  readonly targetStop?: TargetStopConfigInput;
}

export const geneticPresets: Readonly<
  Record<Exclude<GeneticPresetKey, "custom">, GeneticConfigInput>
> = {
  quick: {
    preset: "quick",
    generations: 16,
    populationSize: 16,
    trainingRounds: 256,
    holdoutRounds: 8_192,
    holdoutTopK: 8,
  },
  standard: {
    preset: "standard",
    generations: 24,
    populationSize: 24,
    trainingRounds: 512,
    holdoutRounds: 16_384,
    holdoutTopK: 8,
  },
  deep: {
    preset: "deep",
    generations: 40,
    populationSize: 32,
    trainingRounds: 1_024,
    holdoutRounds: 16_384,
    holdoutTopK: 8,
  },
  "until-target": {
    preset: "until-target",
    generations: DEFAULT_UNTIL_TARGET_GENERATIONS,
    populationSize: 24,
    trainingRounds: 512,
    holdoutRounds: 16_384,
    holdoutTopK: 8,
    maxSeconds: DEFAULT_UNTIL_TARGET_MAX_SECONDS,
    targetStop: {
      rtpTolerancePpm: DEFAULT_RTP_TOLERANCE_PPM,
      hitTolerancePpm: DEFAULT_HIT_TOLERANCE_PPM,
      confirmRounds: DEFAULT_CONFIRM_ROUNDS,
    },
  },
};

export function scopeCanChangeHitRate(
  draft: LinesDraft,
  scope: GeneticScope,
): boolean {
  const support = geneticGeneSupport(draft);
  const modeChangesHit = Object.entries(support.modes).some(
    ([modeId, modeSupport]) => {
      const ms = scope.modeScopes?.[modeId];
      if (!ms) return false;
      return (
        (Boolean(ms.reelCounts) && modeSupport.reelCounts) ||
        (Boolean(ms.weights) && modeSupport.weights) ||
        (Boolean(ms.stripArrangement) && modeSupport.stripArrangement) ||
        (Boolean(ms.gridRefillWeights) && modeSupport.gridRefillWeights) ||
        (Boolean(ms.freeSpinsRules) && modeSupport.freeSpinsRules) ||
        (Boolean(ms.holdSpinRules) && modeSupport.holdSpinRules)
      );
    },
  );
  return (
    (scope.reelCounts && support.reelCounts) ||
    (scope.baseWeights && support.baseWeights) ||
    (scope.featureWeights && support.featureWeights) ||
    (scope.stripArrangement && support.stripArrangement) ||
    (Boolean(scope.gridRefillWeights) && support.gridRefillWeights) ||
    (Boolean(scope.freeSpinsRules) && support.freeSpinsRules) ||
    modeChangesHit
  );
}

export function defaultTargetStopFor(
  draft: LinesDraft,
  scope: GeneticScope,
  priority: FitWeights,
): TargetStopConfigInput {
  const target = fitTargets(draft);
  const canMoveHit = scopeCanChangeHitRate(draft, scope);
  const enableRtp = target.rtp !== null && priority.rtp > 0;
  const enableHit = priority.hit > 0 && canMoveHit;
  if (!enableRtp && !enableHit) {
    return target.rtp !== null
      ? {
          rtpTolerancePpm: DEFAULT_RTP_TOLERANCE_PPM,
          confirmRounds: DEFAULT_CONFIRM_ROUNDS,
        }
      : {
          hitTolerancePpm: DEFAULT_HIT_TOLERANCE_PPM,
          confirmRounds: DEFAULT_CONFIRM_ROUNDS,
        };
  }
  return {
    ...(enableRtp && { rtpTolerancePpm: DEFAULT_RTP_TOLERANCE_PPM }),
    ...(enableHit && { hitTolerancePpm: DEFAULT_HIT_TOLERANCE_PPM }),
    confirmRounds: DEFAULT_CONFIRM_ROUNDS,
  };
}

export interface ModeInheritanceFlags {
  readonly source?: boolean;
  readonly awards?: boolean;
  readonly lines?: boolean;
  readonly winRules?: boolean;
  readonly gridEffects?: boolean;
}

export function gridEffectsUsesRefill(
  gridEffects:
    | {
        readonly repeat: string;
        readonly refill?: readonly (readonly [string, number])[];
        readonly actions: readonly { readonly kind: string }[];
      }
    | undefined
    | null,
): boolean {
  if (!gridEffects) return false;
  const needsRefill =
    gridEffects.repeat !== "none" ||
    gridEffects.actions.some(
      (action) => action.kind === "mystery" || action.kind === "refill",
    );
  return (
    needsRefill &&
    gridEffects.refill !== undefined &&
    gridEffects.refill.length > 0
  );
}

export function gridEffectsHasCoinActions(
  gridEffects:
    | {
        readonly actions: readonly {
          readonly kind: string;
          readonly values?: readonly (readonly [string, number])[];
        }[];
      }
    | undefined
    | null,
  kinds: readonly ("collect" | "lock")[] = ["collect", "lock"],
): boolean {
  if (!gridEffects) return false;
  return gridEffects.actions.some(
    (action) =>
      (kinds as readonly string[]).includes(action.kind) &&
      action.values !== undefined &&
      action.values.length > 0,
  );
}

export interface ModeGeneSupport {
  readonly awards: boolean;
  readonly reelCounts: boolean;
  readonly weights: boolean;
  readonly stripArrangement: boolean;
  readonly gridRefillWeights: boolean;
  readonly gridCoinWeights: boolean;
  readonly freeSpinsRules: boolean;
  readonly holdSpinRules: boolean;
}

export interface WagerCostBoundsInput {
  readonly min: string;
  readonly max: string;
  readonly increment: string;
}

export interface GeneticGeneSupport {
  readonly awards: boolean;
  readonly reelCounts: boolean;
  readonly baseWeights: boolean;
  readonly featureWeights: boolean;
  readonly stripArrangement: boolean;
  readonly ruleAwards: boolean;
  readonly gridRefillWeights: boolean;
  readonly gridCollectWeights: boolean;
  readonly freeSpinsRules: boolean;
  readonly wagerCost?: boolean;
  readonly modes: Readonly<Record<string, ModeGeneSupport>>;
  readonly blockedReason?: string;
  readonly winRulesNonLineDisclosure: boolean;
  readonly gridEffectsDisclosure: boolean;
}

export function defaultWagerCostBounds(
  draft: LinesDraft,
): WagerCostBoundsInput | undefined {
  const active = activeWagerMode(draft);
  if (!active) return undefined;
  const current = BigInt(active.cost);
  const preferredStep = active.kind === "ante-bet" ? 50_000n : 1_000_000n;
  const step =
    current % preferredStep === 0n
      ? preferredStep
      : gcdBigInt(current, preferredStep) || 1n;

  const rawMin =
    active.kind === "ante-bet" ? baseWager : max(baseWager, current / 4n);
  const flooredMin = rawMin - (rawMin % step);
  const alignedMin =
    flooredMin >= baseWager
      ? flooredMin
      : baseWager % step === 0n
        ? baseWager
        : baseWager + (step - (baseWager % step));
  const minBound = alignedMin <= current ? alignedMin : current;

  const targetMax =
    active.kind === "ante-bet"
      ? max(3_000_000n, current * 2n)
      : max(200_000_000n, current * 2n);
  const rawMax = min(maxWagerCost, targetMax);
  const ceiledMax =
    rawMax % step === 0n ? rawMax : rawMax + (step - (rawMax % step));
  const clampedMax = min(maxWagerCost, ceiledMax);
  const alignedMax = clampedMax - (clampedMax % step);
  let maxBound = alignedMax >= current ? alignedMax : current;
  if (maxBound <= minBound && current + step <= maxWagerCost) {
    maxBound = current + step;
  }

  return {
    min: minBound.toString(),
    max: maxBound.toString(),
    increment: step.toString(),
  };
}

/** Reel shift and symbol drops read stops in order, so their strips stay put. */
function hasFixedStrips(
  settings:
    | { readonly reelShift?: unknown; readonly symbolDrops?: unknown }
    | null
    | undefined,
) {
  return Boolean(settings?.reelShift || settings?.symbolDrops);
}

export function geneticGeneSupport(draft: LinesDraft): GeneticGeneSupport {
  const activeWager = activeWagerMode(draft);
  const baseDraft =
    activeWager?.kind === "ante-bet"
      ? resolveModeDraft(draft, activeWager.id).draft
      : draft;
  const isIndependent = baseDraft.source === "independent";
  const hasFeatureWeights = Boolean(
    draft.freeSpins && featureIndependentWeights(draft),
  );
  const hasLineRule =
    baseDraft.winRules === undefined ||
    baseDraft.winRules.rules.some((rule) => rule.kind === "line");
  const hasRuleAwards = Boolean(
    baseDraft.winRules?.rules.some(
      (rule) => rule.kind !== "line" && rule.awards.length > 0,
    ),
  );
  const hasGridRefill = gridEffectsUsesRefill(baseDraft.gridEffects);
  const hasGridCollect = gridEffectsHasCoinActions(baseDraft.gridEffects, [
    "collect",
  ]);

  const featureIds =
    activeWager?.kind === "buy-bonus"
      ? enabledFeatureModeIds(draft).filter(
          (id) => id === activeWager.featureModeId,
        )
      : enabledFeatureModeIds(draft);

  const modes: Record<string, ModeGeneSupport> = {};
  for (const modeId of featureIds) {
    const resolved = resolveModeDraft(draft, modeId);
    const modeDraft = resolved.draft;
    const modeIndependent = modeDraft.source === "independent";
    const modeHasLineRule =
      modeDraft.winRules === undefined ||
      modeDraft.winRules.rules.some((rule) => rule.kind === "line");
    modes[modeId] = {
      awards:
        resolved.overridden.paytable &&
        modeDraft.awards.length > 0 &&
        modeHasLineRule,
      reelCounts: resolved.overridden.reels && !modeIndependent,
      weights: resolved.overridden.reels && modeIndependent,
      stripArrangement: resolved.overridden.reels && !modeIndependent,
      gridRefillWeights:
        resolved.overridden.gridEffects &&
        gridEffectsUsesRefill(modeDraft.gridEffects),
      gridCoinWeights:
        resolved.overridden.gridEffects &&
        gridEffectsHasCoinActions(modeDraft.gridEffects, ["collect", "lock"]),
      freeSpinsRules:
        draft.freeSpins?.modeId === modeId && !draft.freeSpins.conversion,
      holdSpinRules: draft.holdSpin?.modeId === modeId,
    };
  }

  let awards = baseDraft.awards.length > 0 && hasLineRule;
  let reelCounts = !isIndependent && !hasFixedStrips(baseDraft.gridEffects);
  let baseWeights = isIndependent;
  let stripArrangement = reelCounts;
  let ruleAwards = hasRuleAwards;
  let gridRefillWeights = hasGridRefill;
  let gridCollectWeights = hasGridCollect;
  let featureWeights = hasFeatureWeights;
  let freeSpinsRules =
    draft.freeSpins !== undefined && !draft.freeSpins.conversion;

  if (activeWager?.kind === "buy-bonus") {
    const buyResolved = resolveModeDraft(draft, activeWager.featureModeId);
    if (!buyResolved.inherited.paytable) awards = false;
    if (!buyResolved.inherited.reels) {
      reelCounts = false;
      baseWeights = false;
      stripArrangement = false;
    }
    if (!buyResolved.inherited.winRules) ruleAwards = false;
    if (!buyResolved.inherited.gridEffects) {
      gridRefillWeights = false;
      gridCollectWeights = false;
    }
    if (draft.freeSpins?.modeId !== activeWager.featureModeId) {
      featureWeights = false;
      freeSpinsRules = false;
    }
  }

  return {
    awards,
    reelCounts,
    baseWeights,
    featureWeights,
    stripArrangement,
    ruleAwards,
    gridRefillWeights,
    gridCollectWeights,
    freeSpinsRules,
    ...(activeWager !== undefined && { wagerCost: true }),
    modes,
    winRulesNonLineDisclosure: false,
    gridEffectsDisclosure: false,
  };
}

function legacyFeatureHasIndependentWeights(canonicalMath: string): boolean {
  let parsed: unknown = JSON.parse(canonicalMath);
  if (
    Array.isArray(parsed) &&
    parsed[0] === "emotiona-maximum-return-math" &&
    parsed.length === 3
  ) {
    parsed = parsed[1];
  }
  if (
    Array.isArray(parsed) &&
    parsed[0] === "emotiona-free-spins-math" &&
    Array.isArray(parsed[3])
  ) {
    const source: unknown = parsed[3][7];
    return (
      typeof source === "object" &&
      source !== null &&
      !Array.isArray(source) &&
      "independentWeights" in source
    );
  }
  return false;
}

export function geneticGeneSupportForResolved(
  resolved: ReturnType<typeof resolveLinesMath>,
): GeneticGeneSupport {
  if (resolved.composed) {
    const { base, featureModes, features } = resolved.composed;
    const isIndependent = base.independentWeights !== undefined;
    // Feature weights are fitted for any Free Spins. Rule genes need additive.
    const freeFeature = features.find((feat) => feat.behavior.kind !== "reset");
    const freeMode = featureModes.find(
      (mode) => mode.modeId === freeFeature?.modeId,
    );
    const hasLineRule = base.winRules.rules.some(
      (rule) => rule.kind === "line",
    );
    const hasRuleAwards = base.winRules.rules.some(
      (rule) => rule.kind !== "line" && rule.awards.length > 0,
    );
    const hasGridRefill = gridEffectsUsesRefill(base.gridEffects);
    const hasGridCollect = gridEffectsHasCoinActions(base.gridEffects, [
      "collect",
    ]);
    const modes: Record<string, ModeGeneSupport> = {};
    for (const feat of features) {
      const mode = featureModes.find((entry) => entry.modeId === feat.modeId);
      if (!mode) continue;
      const modeIndependent = mode.independentWeights !== undefined;
      const modeHasLineRule = mode.winRules.rules.some(
        (rule) => rule.kind === "line",
      );
      modes[feat.modeId] = {
        awards: mode.awards.length > 0 && modeHasLineRule,
        reelCounts: !modeIndependent,
        weights: modeIndependent,
        stripArrangement: !modeIndependent,
        gridRefillWeights: gridEffectsUsesRefill(mode.gridEffects),
        gridCoinWeights: gridEffectsHasCoinActions(mode.gridEffects, [
          "collect",
          "lock",
        ]),
        freeSpinsRules: feat.behavior.kind === "additive",
        holdSpinRules: feat.behavior.kind === "reset",
      };
    }
    return {
      awards: base.awards.length > 0 && hasLineRule,
      reelCounts: !isIndependent && !hasFixedStrips(base.gridEffects),
      baseWeights: isIndependent,
      featureWeights: freeMode?.independentWeights !== undefined,
      stripArrangement: !isIndependent && !hasFixedStrips(base.gridEffects),
      ruleAwards: hasRuleAwards,
      gridRefillWeights: hasGridRefill,
      gridCollectWeights: hasGridCollect,
      freeSpinsRules: freeFeature?.behavior.kind === "additive",
      ...(resolved.composed.wagerMode !== undefined && { wagerCost: true }),
      modes,
      winRulesNonLineDisclosure: false,
      gridEffectsDisclosure: false,
    };
  }
  const isIndependent = resolved.definition.independentWeights !== undefined;
  const hasLineRule =
    resolved.winRules === undefined ||
    resolved.winRules.rules.some((rule) => rule.kind === "line");
  const hasRuleAwards = Boolean(
    resolved.winRules?.rules.some(
      (rule) => rule.kind !== "line" && rule.awards.length > 0,
    ),
  );
  const hasGridRefill = gridEffectsUsesRefill(resolved.gridEffects);
  const hasGridCollect = gridEffectsHasCoinActions(resolved.gridEffects, [
    "collect",
  ]);
  return {
    awards: resolved.definition.awards.length > 0 && hasLineRule,
    reelCounts: !isIndependent,
    baseWeights: isIndependent,
    featureWeights:
      resolved.freeSpins !== undefined &&
      legacyFeatureHasIndependentWeights(resolved.canonicalMath),
    stripArrangement: !isIndependent,
    ruleAwards: hasRuleAwards,
    gridRefillWeights: hasGridRefill,
    gridCollectWeights: hasGridCollect,
    freeSpinsRules: resolved.freeSpins !== undefined,
    modes: {},
    winRulesNonLineDisclosure: false,
    gridEffectsDisclosure: false,
  };
}

export interface ModeGeneticScope {
  readonly awards?: boolean;
  readonly reelCounts?: boolean;
  readonly weights?: boolean;
  readonly stripArrangement?: boolean;
  readonly gridRefillWeights?: boolean;
  readonly gridCoinWeights?: boolean;
  readonly freeSpinsRules?: boolean;
  readonly holdSpinRules?: boolean;
}

export interface GeneticScope {
  readonly awards: boolean;
  readonly reelCounts: boolean;
  readonly baseWeights: boolean;
  readonly featureWeights: boolean;
  readonly stripArrangement: boolean;
  readonly ruleAwards?: boolean;
  readonly gridRefillWeights?: boolean;
  readonly gridCollectWeights?: boolean;
  readonly freeSpinsRules?: boolean;
  readonly wagerCost?: boolean;
  readonly wagerCostBounds?: WagerCostBoundsInput;
  readonly modeScopes?: Readonly<Record<string, ModeGeneticScope>>;
  readonly reel?: number;
  readonly paytableSymbolId?: string;
  readonly requiredPayout?: string;
}

export function priceDiscoveryGeneticScope(
  draft: LinesDraft,
  bounds?: WagerCostBoundsInput,
): GeneticScope {
  const costBounds = bounds ?? defaultWagerCostBounds(draft);
  return {
    awards: false,
    reelCounts: false,
    baseWeights: false,
    featureWeights: false,
    stripArrangement: false,
    ruleAwards: false,
    gridRefillWeights: false,
    gridCollectWeights: false,
    freeSpinsRules: false,
    wagerCost: true,
    ...(costBounds !== undefined && { wagerCostBounds: costBounds }),
  };
}

export function defaultGeneticScope(draft: LinesDraft): GeneticScope {
  const support = geneticGeneSupport(draft);
  const fsModeId = draft.freeSpins?.modeId;
  const modeScopes: Record<string, ModeGeneticScope> = {};
  for (const [modeId, ms] of Object.entries(support.modes)) {
    const isTopLevelFs = fsModeId === modeId;
    const entry: ModeGeneticScope = {
      ...(ms.awards && { awards: true }),
      ...(ms.reelCounts && { reelCounts: true }),
      ...(ms.weights && !isTopLevelFs && { weights: true }),
      ...(ms.stripArrangement && { stripArrangement: false }),
      ...(ms.gridRefillWeights && { gridRefillWeights: true }),
      ...(ms.gridCoinWeights && {
        gridCoinWeights: ms.holdSpinRules,
      }),
      ...(ms.holdSpinRules && { holdSpinRules: false }),
    };
    if (Object.keys(entry).length > 0) {
      modeScopes[modeId] = entry;
    }
  }
  const hasMechanicGene =
    support.awards ||
    support.reelCounts ||
    support.baseWeights ||
    support.featureWeights ||
    support.ruleAwards ||
    support.gridRefillWeights ||
    Object.values(modeScopes).some((entry) =>
      Object.values(entry).some(Boolean),
    );
  const defaultCostBounds = support.wagerCost
    ? defaultWagerCostBounds(draft)
    : undefined;
  return {
    awards: support.awards,
    reelCounts: support.reelCounts,
    baseWeights: support.baseWeights,
    featureWeights: support.featureWeights,
    stripArrangement: false,
    ruleAwards: support.ruleAwards,
    gridRefillWeights: support.gridRefillWeights,
    gridCollectWeights: false,
    freeSpinsRules: false,
    ...(support.wagerCost && {
      wagerCost: !hasMechanicGene,
      ...(defaultCostBounds !== undefined && {
        wagerCostBounds: defaultCostBounds,
      }),
    }),
    ...(Object.keys(modeScopes).length > 0 && { modeScopes }),
  };
}

export function geneticBlockReason(
  draft: LinesDraft,
  scope?: GeneticScope,
): string | undefined {
  const support = geneticGeneSupport(draft);
  if (support.blockedReason) return support.blockedReason;
  if (!scope) return undefined;
  const activeWager = activeWagerMode(draft);
  const baseDraft =
    activeWager?.kind === "ante-bet"
      ? resolveModeDraft(draft, activeWager.id).draft
      : draft;
  const awardsEnabled =
    scope.awards &&
    support.awards &&
    (!scope.paytableSymbolId ||
      baseDraft.awards.some((a) => a.symbolId === scope.paytableSymbolId));
  const anyModeEnabled = Object.entries(support.modes).some(
    ([modeId, modeSupport]) => {
      const ms = scope.modeScopes?.[modeId];
      if (!ms) return false;
      return (
        (Boolean(ms.awards) && modeSupport.awards) ||
        (Boolean(ms.reelCounts) && modeSupport.reelCounts) ||
        (Boolean(ms.weights) && modeSupport.weights) ||
        (Boolean(ms.stripArrangement) && modeSupport.stripArrangement) ||
        (Boolean(ms.gridRefillWeights) && modeSupport.gridRefillWeights) ||
        (Boolean(ms.gridCoinWeights) && modeSupport.gridCoinWeights) ||
        (Boolean(ms.freeSpinsRules) && modeSupport.freeSpinsRules) ||
        (Boolean(ms.holdSpinRules) && modeSupport.holdSpinRules)
      );
    },
  );
  const anyEnabled =
    awardsEnabled ||
    (scope.reelCounts && support.reelCounts) ||
    (scope.baseWeights && support.baseWeights) ||
    (scope.featureWeights && support.featureWeights) ||
    (scope.stripArrangement && support.stripArrangement) ||
    (Boolean(scope.ruleAwards) && support.ruleAwards) ||
    (Boolean(scope.gridRefillWeights) && support.gridRefillWeights) ||
    (Boolean(scope.gridCollectWeights) && support.gridCollectWeights) ||
    (Boolean(scope.freeSpinsRules) && support.freeSpinsRules) ||
    (Boolean(scope.wagerCost) && Boolean(support.wagerCost)) ||
    anyModeEnabled;
  if (!anyEnabled) {
    return "Select at least one supported parameter group to optimize.";
  }
  return undefined;
}

function gcdBigInt(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) [x, y] = [y, x % y];
  return x;
}

function buildRuleAwardBounds(draft: LinesDraft, cap: bigint) {
  const rules = draft.winRules?.rules ?? [];
  const defaultInc = BigInt(
    awardUnits([draft.paytable?.increment ?? "0.1"], "exact"),
  );
  const allowUncapped = draft.maximumReturnPolicy?.kind === "natural-limit";
  const result: {
    ruleId: string;
    count: number;
    min: string;
    max: string;
    increment: string;
  }[] = [];

  for (const rule of rules) {
    if (rule.kind === "line" || rule.awards.length === 0) continue;
    for (const award of rule.awards) {
      const current = BigInt(award.amount);
      if (current <= 0n) continue;
      let inc =
        defaultInc > 0n && current % defaultInc === 0n ? defaultInc : 0n;
      if (inc === 0n) {
        const g = gcdBigInt(current, 100_000n);
        inc = g > 0n ? g : current;
      }
      const rawMin = current / 4n;
      const flooredMin = rawMin - (rawMin % inc);
      const minBound = flooredMin >= inc ? flooredMin : inc;
      const clampedMin = minBound <= current ? minBound : current;
      const rawMax = current * 4n;
      const ceiledMax = min(
        maxUnits,
        rawMax % inc === 0n ? rawMax : rawMax + (inc - (rawMax % inc)),
      );
      const upperCap = min(maxUnits, allowUncapped ? max(ceiledMax, cap) : cap);
      const flooredCap = upperCap - (upperCap % inc);
      const maxCandidate = ceiledMax <= flooredCap ? ceiledMax : flooredCap;
      const maxBound = maxCandidate >= current ? maxCandidate : current;
      if (maxBound > clampedMin) {
        result.push({
          ruleId: rule.id,
          count: award.count,
          min: clampedMin.toString(),
          max: maxBound.toString(),
          increment: inc.toString(),
        });
      }
    }
  }
  return result;
}

function buildGridRefillWeightsSpec(draft: LinesDraft) {
  if (!gridEffectsUsesRefill(draft.gridEffects)) return undefined;
  const refill = draft.gridEffects?.refill;
  if (!refill || refill.length === 0) return undefined;
  const baseline = [...refill]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([id, weight]) => [id, weight] as const);
  const bounds: { symbolId: string; min: number; max: number }[] = [];
  for (const [symbolId, weight] of baseline) {
    const sym = draft.symbols.find((s) => s.id === symbolId);
    if (sym?.weight.policy === "Locked") continue;
    const min =
      sym?.weight.policy === "Bounded"
        ? Math.max(1, Math.min(weight, sym.weight.min))
        : 1;
    const max =
      sym?.weight.policy === "Bounded"
        ? Math.min(10_000, Math.max(weight, sym.weight.max))
        : Math.min(10_000, Math.max(60, weight * 3));
    if (min < max) bounds.push({ symbolId, min, max });
  }
  if (bounds.length === 0) return undefined;
  return { baseline, bounds };
}

function buildGridCoinWeightsSpecs(
  draft: LinesDraft,
  kinds: readonly ("collect" | "lock")[] = ["collect"],
) {
  const actions = draft.gridEffects?.actions ?? [];
  const specs: {
    actionId: string;
    baseline: readonly (readonly [string, number])[];
    bounds: readonly { amount: string; min: number; max: number }[];
  }[] = [];
  for (const action of actions) {
    if (
      !(kinds as readonly string[]).includes(action.kind) ||
      !action.values?.length
    )
      continue;
    const baseline = [...action.values]
      .sort(([a], [b]) => {
        const ba = BigInt(a);
        const bb = BigInt(b);
        return ba < bb ? -1 : ba > bb ? 1 : 0;
      })
      .map(([amount, weight]) => [amount, weight] as const);
    const bounds = baseline
      .map(([amount, weight]) => ({
        amount,
        min: 1,
        max: Math.min(10_000, Math.max(20, weight * 3)),
      }))
      .filter((b) => b.min < b.max);
    if (bounds.length > 0) {
      specs.push({ actionId: action.id, baseline, bounds });
    }
  }
  return specs;
}

function buildFreeSpinsRuleBounds(draft: LinesDraft) {
  const fs = draft.freeSpins;
  if (!fs) return undefined;
  return {
    initialSpins: {
      min: Math.max(
        1,
        Math.min(fs.initialSpins, Math.floor(fs.initialSpins / 2)),
      ),
      max: Math.min(
        4096,
        Math.max(fs.initialSpins, fs.initialSpins + 6, fs.initialSpins * 2),
      ),
    },
    retriggerSpins: {
      min: Math.max(
        1,
        Math.min(fs.retriggerSpins, Math.floor(fs.retriggerSpins / 2)),
      ),
      max: Math.min(
        4096,
        Math.max(
          fs.retriggerSpins,
          fs.retriggerSpins + 4,
          fs.retriggerSpins * 2,
        ),
      ),
    },
    initialMultiplier: {
      min: 1,
      max: Math.max(
        fs.initialMultiplier,
        Math.min(
          16,
          Math.max(fs.initialMultiplier + 3, fs.initialMultiplier * 2),
        ),
      ),
    },
    multiplierIncrement: {
      min: 0,
      max: Math.max(
        fs.multiplierIncrement,
        Math.min(
          8,
          Math.max(fs.multiplierIncrement + 2, fs.multiplierIncrement * 2),
        ),
      ),
    },
  };
}

export interface HoldSpinRuleBounds {
  readonly initialSpins?: { readonly min: number; readonly max: number };
  readonly fullGridBonus?: {
    readonly min: string;
    readonly max: string;
    readonly increment: string;
  };
  readonly initialMultiplier?: { readonly min: number; readonly max: number };
  readonly multiplierIncrement?: { readonly min: number; readonly max: number };
}

export interface ModeGeneSettings {
  readonly awards?: readonly {
    readonly symbolId: string;
    readonly count: number;
    readonly min: string;
    readonly max: string;
    readonly increment: string;
  }[];
  readonly ties?: readonly (readonly AwardKey[])[];
  readonly awardOrder?: readonly (readonly [AwardKey, AwardKey])[];
  readonly counts?: readonly {
    readonly reel: number;
    readonly symbolId: string;
    readonly min: number;
    readonly max: number;
  }[];
  readonly stopLocks?: readonly {
    readonly reel: number;
    readonly stop: number;
  }[];
  readonly countLocks?: readonly {
    readonly reel: number;
    readonly symbolId: string;
    readonly count: number;
  }[];
  readonly stripArrangements?: readonly ReturnType<
    typeof stripArrangementSpec
  >[];
  readonly weights?: NonNullable<ReturnType<typeof weightGeneSpec>>;
  readonly gridRefillWeights?: NonNullable<
    ReturnType<typeof buildGridRefillWeightsSpec>
  >;
  readonly gridCoinWeights?: ReturnType<typeof buildGridCoinWeightsSpecs>;
  readonly freeSpinsRules?: NonNullable<
    ReturnType<typeof buildFreeSpinsRuleBounds>
  >;
  readonly holdSpinRules?: HoldSpinRuleBounds;
}

function buildHoldSpinRuleBounds(
  draft: LinesDraft,
  modeDraft: LinesDraft,
  cap: bigint,
): HoldSpinRuleBounds | undefined {
  const hs = draft.holdSpin;
  if (!hs) return undefined;
  const allowUncapped = draft.maximumReturnPolicy?.kind === "natural-limit";
  const initialSpins = {
    min: Math.max(1, Math.min(hs.initialSpins, hs.initialSpins - 1)),
    max: Math.max(hs.initialSpins, Math.min(16, hs.initialSpins + 3)),
  };

  let fullGridBonus: HoldSpinRuleBounds["fullGridBonus"];
  if (hs.fullGridBonus !== undefined) {
    const current = BigInt(hs.fullGridBonus);
    if (current > 0n) {
      let inc = current % 1_000_000n === 0n ? 1_000_000n : 0n;
      if (inc === 0n) {
        const g = gcdBigInt(current, 100_000n);
        inc = g > 0n ? g : current;
      }
      const rawMin = current / 4n;
      const flooredMin = rawMin - (rawMin % inc);
      const minBound = flooredMin >= inc ? flooredMin : inc;
      const clampedMin = minBound <= current ? minBound : current;
      const safeBonusMax = maxUnits / 4096n;
      const rawMax = current * 4n;
      const ceiledMax = min(
        safeBonusMax,
        rawMax % inc === 0n ? rawMax : rawMax + (inc - (rawMax % inc)),
      );
      const upperCap = min(
        safeBonusMax,
        allowUncapped ? max(ceiledMax, cap) : cap,
      );
      const flooredCap = upperCap - (upperCap % inc);
      const maxCandidate = ceiledMax <= flooredCap ? ceiledMax : flooredCap;
      const maxBound = maxCandidate >= current ? maxCandidate : current;
      if (maxBound > clampedMin) {
        fullGridBonus = {
          min: clampedMin.toString(),
          max: maxBound.toString(),
          increment: inc.toString(),
        };
      }
    }
  }

  const multiplierMatters =
    hs.multiplyCoins === true ||
    hs.initialMultiplier > 1 ||
    hs.multiplierIncrement > 0 ||
    modeDraft.awards.length > 0;
  const initialMultiplier = multiplierMatters
    ? {
        min: 1,
        max: Math.max(
          hs.initialMultiplier,
          Math.min(
            16,
            Math.max(hs.initialMultiplier + 3, hs.initialMultiplier * 2),
          ),
        ),
      }
    : undefined;
  const multiplierIncrement = multiplierMatters
    ? {
        min: 0,
        max: Math.max(
          hs.multiplierIncrement,
          Math.min(
            8,
            Math.max(hs.multiplierIncrement + 2, hs.multiplierIncrement * 2),
          ),
        ),
      }
    : undefined;

  return {
    initialSpins,
    ...(fullGridBonus !== undefined && { fullGridBonus }),
    ...(initialMultiplier !== undefined && { initialMultiplier }),
    ...(multiplierIncrement !== undefined && { multiplierIncrement }),
  };
}

function buildCyclicStripControls(
  draft: LinesDraft,
  enableCounts: boolean,
  enableArrangement: boolean,
  singleReel?: number,
) {
  const stopLocks =
    draft.source === "independent" ? [] : [...(draft.lockedStops ?? [])];
  const countLocks =
    draft.source === "independent"
      ? []
      : (draft.reelConstraints ?? []).flatMap(({ reel, counts }) =>
          counts.map((lock) => ({ reel, ...lock })),
        );

  const stripArrangements = enableArrangement
    ? (singleReel !== undefined
        ? [singleReel]
        : draft.strips.map((_, idx) => idx)
      ).map((reel) => {
        for (const { id, enabled, weight } of draft.symbols) {
          if (
            enabled &&
            weight.policy === "Locked" &&
            !countLocks.some(
              (lock) => lock.reel === reel && lock.symbolId === id,
            )
          ) {
            countLocks.push({
              reel,
              symbolId: id,
              count: countStops(draft.strips[reel] ?? [], id),
            });
          }
        }
        return stripArrangementSpec(draft, reel);
      })
    : [];
  const arrangedReels = new Set(stripArrangements.map((entry) => entry.reel));

  const countScope: FitScope = enableCounts
    ? singleReel !== undefined
      ? { kind: "reel", reel: singleReel }
      : { kind: "all", awards: false, reels: true }
    : { kind: "all", awards: false, reels: false };
  const { included, excluded } = fitCountScope(draft, countScope);
  const counts = draft.strips.flatMap((strip, reel) => {
    if (!included.includes(reel) || arrangedReels.has(reel)) return [];
    const locks = stopLocks.filter((lock) => lock.reel === reel);
    const fixedCounts = reelConstraints(draft, reel).counts;
    const adjustable = draft.symbols.filter(
      ({ id, enabled, weight }) =>
        enabled &&
        weight.policy !== "Locked" &&
        !fixedCounts.some(({ symbolId }) => symbolId === id),
    );
    const movable = adjustable.reduce(
      (total, { id }) =>
        total +
        countStops(strip, id) -
        locks.filter(({ stop }) => strip[stop] === id).length,
      0,
    );
    if (!movable || adjustable.length < 2) return [];
    return adjustable.map(({ id: symbolId }) => {
      const minCount = locks.filter(
        ({ stop }) => strip[stop] === symbolId,
      ).length;
      return { reel, symbolId, min: minCount, max: minCount + movable };
    });
  });

  return { stopLocks, countLocks, stripArrangements, counts, excluded };
}

function resolveWagerCostBounds(
  draft: LinesDraft,
  input: WagerCostBoundsInput | undefined,
): WagerCostBoundsInput {
  const active = activeWagerMode(draft);
  if (!active) {
    throw new Error(
      "Wager cost optimization requires an active Ante Bet or Buy Bonus mode.",
    );
  }
  const bounds = input ?? defaultWagerCostBounds(draft);
  if (!bounds) {
    throw new Error("Configure Wager cost bounds before optimizing.");
  }
  const current = BigInt(active.cost);
  const minVal = BigInt(bounds.min);
  const maxVal = BigInt(bounds.max);
  const step = BigInt(bounds.increment);
  if (
    minVal < baseWager ||
    maxVal > maxWagerCost ||
    minVal > maxVal ||
    step <= 0n
  ) {
    throw new Error(
      "Wager cost bounds must stay between 1× and 10,000× with a positive step.",
    );
  }
  if (current < minVal || current > maxVal) {
    throw new Error("Wager cost bounds must include the mode’s current cost.");
  }
  if (current % step !== 0n) {
    throw new Error(
      "Wager cost step must evenly divide the mode’s current cost.",
    );
  }
  const firstGrid =
    minVal % step === 0n ? minVal : minVal + (step - (minVal % step));
  const lastGrid = maxVal - (maxVal % step);
  if (lastGrid <= firstGrid) {
    throw new Error("Wager cost bounds need at least two valid price steps.");
  }
  return {
    min: minVal.toString(),
    max: maxVal.toString(),
    increment: step.toString(),
  };
}

const geneticMaxSeconds = 120;

export function fitGeneticSettings(
  draft: LinesDraft,
  scope: GeneticScope,
  config: GeneticConfigInput,
  priority: FitWeights,
  sampleSeed: number[],
  options?: {
    readonly inheritedFromBase?: Readonly<Record<string, ModeInheritanceFlags>>;
  },
) {
  const support = geneticGeneSupport(draft);
  if (support.blockedReason) throw new Error(support.blockedReason);
  const activeWager = activeWagerMode(draft);
  const baseDraft =
    activeWager?.kind === "ante-bet"
      ? resolveModeDraft(draft, activeWager.id).draft
      : draft;
  const target = fitTargets(draft);

  const requiredPayout = scope.requiredPayout;
  if (requiredPayout && !plannedExactPayouts(draft).includes(requiredPayout))
    throw new Error("Choose an exact payout from the current planned mix.");
  const requiredPayouts = requiredPayout ? [requiredPayout] : [];

  // 1. Awards
  const awardScope: FitScope =
    scope.awards && support.awards
      ? scope.paytableSymbolId
        ? { kind: "paytable", symbolId: scope.paytableSymbolId }
        : { kind: "all", awards: true, reels: false }
      : { kind: "all", awards: false, reels: false };
  const pay = support.awards
    ? awardSettings(baseDraft, awardScope)
    : { awards: [], ties: [], awardOrder: [] };

  // 2 & 3. Base cyclic strip arrangements and reel counts (mutually exclusive per reel)
  const cyclicControls = support.reelCounts
    ? buildCyclicStripControls(
        baseDraft,
        scope.reelCounts && support.reelCounts,
        scope.stripArrangement && support.stripArrangement,
        scope.reel,
      )
    : {
        stopLocks: [],
        countLocks: [],
        stripArrangements: [],
        counts: [],
        excluded: [],
      };
  const { stopLocks, countLocks, stripArrangements, counts, excluded } =
    cyclicControls;

  // 4. Base independent weights & Free Spins feature weights
  const baseWeights =
    scope.baseWeights && support.baseWeights
      ? weightGeneSpec(baseDraft, false)
      : undefined;
  const featureWeights =
    scope.featureWeights && support.featureWeights
      ? weightGeneSpec(draft, true)
      : undefined;

  // 5. Non-line Win Rules awards, Grid Effects refill/collect weights, Free Spins rules
  const ruleAwards =
    scope.ruleAwards && support.ruleAwards
      ? buildRuleAwardBounds(baseDraft, target.cap)
      : [];
  const gridRefillWeights =
    scope.gridRefillWeights && support.gridRefillWeights
      ? buildGridRefillWeightsSpec(baseDraft)
      : undefined;
  const gridCollectWeights =
    scope.gridCollectWeights && support.gridCollectWeights
      ? buildGridCoinWeightsSpecs(baseDraft, ["collect"])
      : [];
  const freeSpinsRules =
    scope.freeSpinsRules && support.freeSpinsRules
      ? buildFreeSpinsRuleBounds(draft)
      : undefined;

  // 5b. Optional Wager cost gene (Evaluator 8 Ante Bet / Buy Bonus)
  const wagerCost =
    scope.wagerCost && support.wagerCost
      ? resolveWagerCostBounds(draft, scope.wagerCostBounds)
      : undefined;

  // 6. Per-mode feature genes keyed by modeId (for overridden sections & Hold & Spin rules)
  const modeGenes: Record<string, ModeGeneSettings> = {};
  let modeAdjustableTotal = 0;
  const fsModeId = draft.freeSpins?.modeId;
  for (const modeId of Object.keys(support.modes).sort()) {
    const modeSupport = support.modes[modeId];
    const modeScope = scope.modeScopes?.[modeId];
    if (!modeSupport || !modeScope) continue;
    const resolved = resolveModeDraft(draft, modeId);
    const modeDraft = resolved.draft;
    const isTopLevelFs = fsModeId === modeId;

    const modePay =
      modeScope.awards && modeSupport.awards
        ? awardSettings(modeDraft, { kind: "all", awards: true, reels: false })
        : { awards: [], ties: [], awardOrder: [] };
    const modeCyclic = buildCyclicStripControls(
      modeDraft,
      Boolean(modeScope.reelCounts) &&
        modeSupport.reelCounts &&
        !modeScope.stripArrangement,
      Boolean(modeScope.stripArrangement) && modeSupport.stripArrangement,
    );
    const modeWeights =
      modeScope.weights &&
      modeSupport.weights &&
      !(isTopLevelFs && featureWeights !== undefined)
        ? weightGeneSpec(modeDraft, false)
        : undefined;
    const modeRefill =
      modeScope.gridRefillWeights && modeSupport.gridRefillWeights
        ? buildGridRefillWeightsSpec(modeDraft)
        : undefined;
    const modeCoins =
      modeScope.gridCoinWeights && modeSupport.gridCoinWeights
        ? buildGridCoinWeightsSpecs(modeDraft, ["collect", "lock"])
        : [];
    // Per-mode `freeSpinsRules` supports secondary Free Spins modes when present;
    // the primary Free Spins mode uses top-level `freeSpinsRules` to avoid conflicts.
    const modeFsRules =
      modeScope.freeSpinsRules &&
      modeSupport.freeSpinsRules &&
      !(isTopLevelFs && freeSpinsRules !== undefined)
        ? buildFreeSpinsRuleBounds(draft)
        : undefined;
    const modeHsRules =
      modeScope.holdSpinRules && modeSupport.holdSpinRules
        ? buildHoldSpinRuleBounds(draft, modeDraft, target.cap)
        : undefined;

    const hsFieldCount = modeHsRules
      ? Number(modeHsRules.initialSpins !== undefined) +
        Number(modeHsRules.fullGridBonus !== undefined) +
        Number(modeHsRules.initialMultiplier !== undefined) +
        Number(modeHsRules.multiplierIncrement !== undefined)
      : 0;
    const countForMode =
      modePay.awards.length +
      modeCyclic.counts.length +
      modeCyclic.stripArrangements.length +
      (modeWeights?.bounds.length ?? 0) +
      (modeRefill?.bounds.length ?? 0) +
      modeCoins.reduce((sum, spec) => sum + spec.bounds.length, 0) +
      (modeFsRules ? 4 : 0) +
      hsFieldCount;
    if (countForMode === 0) continue;

    modeAdjustableTotal += countForMode;
    modeGenes[modeId] = {
      ...(modePay.awards.length > 0 && { awards: modePay.awards }),
      ...(modePay.ties.length > 0 && { ties: modePay.ties }),
      ...(modePay.awardOrder.length > 0 && { awardOrder: modePay.awardOrder }),
      ...(modeCyclic.counts.length > 0 && { counts: modeCyclic.counts }),
      ...((modeCyclic.counts.length > 0 ||
        modeCyclic.stripArrangements.length > 0) &&
        modeCyclic.stopLocks.length > 0 && { stopLocks: modeCyclic.stopLocks }),
      ...((modeCyclic.counts.length > 0 ||
        modeCyclic.stripArrangements.length > 0) &&
        modeCyclic.countLocks.length > 0 && {
          countLocks: modeCyclic.countLocks,
        }),
      ...(modeCyclic.stripArrangements.length > 0 && {
        stripArrangements: modeCyclic.stripArrangements,
      }),
      ...(modeWeights && { weights: modeWeights }),
      ...(modeRefill && { gridRefillWeights: modeRefill }),
      ...(modeCoins.length > 0 && { gridCoinWeights: modeCoins }),
      ...(modeFsRules && { freeSpinsRules: modeFsRules }),
      ...(modeHsRules && { holdSpinRules: modeHsRules }),
    };
  }

  const adjustableTotal =
    pay.awards.length +
    counts.length +
    (baseWeights?.bounds.length ?? 0) +
    (featureWeights?.bounds.length ?? 0) +
    stripArrangements.length +
    ruleAwards.length +
    (gridRefillWeights?.bounds.length ?? 0) +
    gridCollectWeights.reduce((sum, spec) => sum + spec.bounds.length, 0) +
    (freeSpinsRules ? 4 : 0) +
    (wagerCost !== undefined ? 1 : 0) +
    modeAdjustableTotal;

  if (adjustableTotal === 0) {
    throw new Error(
      excluded.length
        ? `There are no adjustable parameters in this scope. ${fitArrangementHelp}`
        : "There are no adjustable parameters in this scope.",
    );
  }

  const targetStop = config.targetStop
    ? {
        ...(config.targetStop.rtpTolerancePpm !== undefined &&
          target.rtp !== null && {
            rtpTolerancePpm: config.targetStop.rtpTolerancePpm,
          }),
        ...(config.targetStop.hitTolerancePpm !== undefined && {
          hitTolerancePpm: config.targetStop.hitTolerancePpm,
        }),
        ...(config.targetStop.confirmRounds !== undefined && {
          confirmRounds: config.targetStop.confirmRounds,
        }),
      }
    : undefined;
  if (
    targetStop !== undefined &&
    targetStop.rtpTolerancePpm === undefined &&
    targetStop.hitTolerancePpm === undefined
  ) {
    throw new Error(
      "Enable at least one target tolerance (RTP or Hit rate) for Until target mode.",
    );
  }

  let inheritedFromBase:
    Readonly<Record<string, ModeInheritanceFlags>> | undefined;
  if (
    options?.inheritedFromBase &&
    Object.keys(options.inheritedFromBase).length > 0
  ) {
    inheritedFromBase = options.inheritedFromBase;
  } else if (activeWager?.kind === "ante-bet") {
    // On Ante Bet snapshots, features inherit from `"base"`, NOT from the
    // Ante Bet base mode. Always send explicit `false` for every feature section
    // so GeneSpace::new never refuses boosted Ante reels and never mutates
    // feature modes alongside Ante Bet.
    const activeFeatureIds = enabledFeatureModeIds(draft);
    if (activeFeatureIds.length > 0) {
      inheritedFromBase = Object.fromEntries(
        activeFeatureIds.map((modeId): [string, ModeInheritanceFlags] => [
          modeId,
          {
            source: false,
            awards: false,
            lines: false,
            winRules: false,
            gridEffects: false,
          },
        ]),
      );
    }
  } else if (activeWager?.kind === "buy-bonus") {
    const baseInheritance = inheritedFromBaseForDraft(draft);
    const boughtFlags = baseInheritance?.[activeWager.featureModeId];
    if (boughtFlags) {
      inheritedFromBase = { [activeWager.featureModeId]: boughtFlags };
    }
  } else {
    inheritedFromBase = inheritedFromBaseForDraft(draft);
  }

  const includeMirrorFeatureSource =
    draft.freeSpins !== undefined &&
    (activeWager?.kind !== "buy-bonus" ||
      activeWager.featureModeId === draft.freeSpins.modeId);
  const mirrorFeatureSourceValue =
    activeWager?.kind === "ante-bet"
      ? false
      : draft.freeSpins !== undefined &&
        draft.modeOverrides?.[draft.freeSpins.modeId]?.reels === undefined;

  return {
    config: {
      preset: config.preset,
      generations: config.generations,
      populationSize: config.populationSize,
      trainingRounds: config.trainingRounds,
      holdoutRounds: config.holdoutRounds,
      holdoutTopK: config.holdoutTopK,
      ...(config.elitismCount !== undefined && {
        elitismCount: config.elitismCount,
      }),
      ...(config.tournamentSize !== undefined && {
        tournamentSize: config.tournamentSize,
      }),
      ...(config.crossoverRatePpm !== undefined && {
        crossoverRatePpm: config.crossoverRatePpm,
      }),
      ...(config.mutationRatePpm !== undefined && {
        mutationRatePpm: config.mutationRatePpm,
      }),
      ...(targetStop !== undefined && { targetStop }),
    },
    maxSeconds:
      config.maxSeconds ??
      (targetStop !== undefined
        ? DEFAULT_UNTIL_TARGET_MAX_SECONDS
        : geneticMaxSeconds),
    sampleSeed,
    cap: target.cap.toString(),
    targetRtp: target.rtp === null ? null : goal(target.rtp).toString(),
    targetHitPpm: Number(goal(target.hit)),
    priority: {
      rtp: priority.rtp,
      hit: priority.hit,
      edits: priority.edits,
      diversity: priority.diversity,
    },
    ...pay,
    counts,
    stopLocks,
    countLocks,
    ...(baseWeights && { baseWeights }),
    ...(featureWeights && { featureWeights }),
    stripArrangements,
    ...(ruleAwards.length > 0 && { ruleAwards }),
    ...(gridRefillWeights && { gridRefillWeights }),
    ...(gridCollectWeights.length > 0 && { gridCollectWeights }),
    ...(freeSpinsRules && { freeSpinsRules }),
    ...(wagerCost !== undefined && { wagerCost }),
    ...(Object.keys(modeGenes).length > 0 && { modeGenes }),
    ...(includeMirrorFeatureSource && {
      mirrorFeatureSource: mirrorFeatureSourceValue,
    }),
    ...(inheritedFromBase && { inheritedFromBase }),
    constraints: {
      requiredPayouts,
    },
  };
}

export type GeneticFitSettings = ReturnType<typeof fitGeneticSettings>;
