import { amount, array, ensure, index, object } from "./wire";
import { activeCells, isActive } from "./topology";
import type { Layout } from "./topology";
import { maxSymbolDrops, symbolDropCount } from "./symbol-drops";
import {
  canGridRemoveTriggerSymbol,
  checkGridCoinOverflow,
  gridCascadeLimit,
  hasFeatureScopedHold,
  hasLockActions,
  maxRoundCounterCombinations,
  maxRoundCounterPathChecks,
} from "./grid-effects";
import type { GridEffectsConfigV8 } from "./grid-effects";
import { winRulesWorkFor } from "./win-rules";
import type { WinRulesV8 } from "./win-rules";

export const composedEvaluatorVersion = 8;
export const maxComposedBytes = 1024 * 1024;
export const maxComposedSteps = 16_384;
export const maxComposedReels = 8;
export const maxComposedRows = 8;
export const maxComposedCells = 64;
export const maxComposedFeatures = 8;
export const maxComposedLines = 1024;
export const maxComposedAwards = 128 * maxComposedReels;
export const composedMathTag = "emotiona-composed-math";
export const baseWager = 1_000_000n;
export const maxWagerCost = 10_000_000_000n;

export type WagerMode =
  | {
      readonly kind: "ante-bet";
      readonly id: string;
      readonly cost: string;
    }
  | {
      readonly kind: "buy-bonus";
      readonly id: string;
      readonly cost: string;
      readonly featureModeId: string;
    };

export interface GridDimensions {
  readonly reels: number;
  readonly rows: number;
}

export const defaultDimensions: GridDimensions = { reels: 5, rows: 3 };

export const holdScopes = ["spin", "feature"] as const;
export type HoldScope = (typeof holdScopes)[number];

export const triggerTimings = ["initial", "settled", "accumulated"] as const;
export type TriggerTiming = (typeof triggerTimings)[number];

export const stepOns = ["spin", "cascade"] as const;
export type StepOn = (typeof stepOns)[number];

const maxU32 = 0xffff_ffff;
const maxU64 = (1n << 64n) - 1n;

function id(input: unknown): string {
  ensure(
    typeof input === "string" && /^[A-Za-z0-9_.-]{1,64}$/u.test(input),
    "Invalid composed feature ID.",
  );
  return input;
}

function choice<const T extends readonly string[]>(
  input: unknown,
  options: T,
  message: string,
): T[number] {
  const match = options.find((option) => option === input);
  ensure(match !== undefined, message);
  return match;
}

function bool(input: unknown, message: string): boolean {
  ensure(typeof input === "boolean", message);
  return input;
}

function u32(
  input: unknown,
  min: number,
  max: number,
  message: string,
): number {
  const value = index(input);
  ensure(value >= min && value <= max, message);
  return value;
}

function byId(left: string, right: string): number {
  return left < right ? -1 : Number(left > right);
}

export function readDimensions(input: unknown): GridDimensions {
  const wire = object(input, "reels rows");
  const reels = u32(wire.reels, 1, maxComposedReels, "invalid grid dimensions");
  const rows = u32(wire.rows, 1, maxComposedRows, "invalid grid dimensions");
  ensure(reels * rows <= maxComposedCells, "invalid grid dimensions");
  return { reels, rows };
}

export interface MultiplierConfig {
  readonly initial: number;
  readonly increment: number;
  readonly stepOn: StepOn;
  readonly resetPerSpin: boolean;
  readonly multiplyCoins: boolean;
}

export function readMultiplierConfig(input: unknown): MultiplierConfig {
  const wire = object(
    input,
    "initial increment stepOn resetPerSpin multiplyCoins",
  );
  const initial = u32(
    wire.initial,
    1,
    maxU32,
    "Invalid feature starting multiplier",
  );
  const increment = u32(
    wire.increment,
    0,
    maxU32,
    "Invalid feature multiplier increment",
  );
  const stepOn = choice(
    wire.stepOn,
    stepOns,
    "Invalid feature multiplier stepOn",
  );
  const resetPerSpin = bool(
    wire.resetPerSpin,
    "Invalid feature resetPerSpin flag",
  );
  const multiplyCoins = bool(
    wire.multiplyCoins,
    "Invalid feature multiplyCoins flag",
  );
  ensure(
    !(stepOn === "spin" && resetPerSpin),
    "Spin-stepped multipliers cannot reset per spin",
  );
  return { initial, increment, stepOn, resetPerSpin, multiplyCoins };
}

export function maxFeatureMultiplier(
  config: MultiplierConfig,
  cascadeLimit: number,
): number {
  const steps =
    config.stepOn === "cascade" && config.resetPerSpin
      ? BigInt(cascadeLimit)
      : BigInt(maxComposedSteps);
  const max = BigInt(config.initial) + BigInt(config.increment) * steps;
  ensure(
    max <= BigInt(maxU32),
    "Feature multiplier can exceed the counter limit",
  );
  return Number(max);
}

export function maxCoinMultiplier(
  config: MultiplierConfig,
  cascadeLimit: number,
): number {
  const maxFeature = maxFeatureMultiplier(config, cascadeLimit);
  return config.multiplyCoins ? maxFeature : 1;
}

export interface FeatureTrigger {
  readonly symbolId: string;
  readonly from: readonly string[];
  readonly entryThreshold: number;
  readonly timing: TriggerTiming;
}

/** Fixed rules of a symbol conversion feature. */
export const conversionSpins = 8;
export const conversionStageMarkers = 3;
export const conversionStages = 4;
export const conversionStageSpins = 2;
export const conversionTriggerMarkers = 3;

const neutralMultiplier: MultiplierConfig = {
  initial: 1,
  increment: 0,
  stepOn: "spin",
  resetPerSpin: false,
  multiplyCoins: false,
};

export function featureInitialSpins(behavior: FeatureBehavior): number {
  return behavior.kind === "symbol-conversion"
    ? conversionSpins
    : behavior.initialSpins;
}

export function featureMultiplierConfig(
  behavior: FeatureBehavior,
): MultiplierConfig {
  return behavior.kind === "symbol-conversion"
    ? neutralMultiplier
    : behavior.multiplier;
}

export type FeatureBehavior =
  | {
      readonly kind: "additive";
      readonly initialSpins: number;
      readonly retriggerThreshold: number;
      readonly retriggerSpins: number;
      readonly multiplier: MultiplierConfig;
    }
  | {
      readonly kind: "reset";
      readonly initialSpins: number;
      readonly carryTriggerHolds: boolean;
      readonly fullGridBonus?: string;
      readonly multiplier: MultiplierConfig;
    }
  | {
      readonly kind: "symbol-conversion";
      /** Unlocked in this order, one for each stage. */
      readonly sources: readonly string[];
      readonly destination: string;
    };

export interface FeatureConfig {
  readonly modeId: string;
  readonly priority: number;
  readonly trigger: FeatureTrigger;
  readonly behavior: FeatureBehavior;
}

export function readFeatureConfig(input: unknown): FeatureConfig {
  const wire = object(input, "modeId priority trigger behavior");
  const modeId = id(wire.modeId);
  const priority = u32(wire.priority, 0, 65535, "Invalid feature priority");
  const triggerWire = object(
    wire.trigger,
    "symbolId from entryThreshold timing",
  );
  const from = array(triggerWire.from, id).sort(byId);
  ensure(
    new Set(from).size === from.length,
    "Duplicate feature trigger source mode",
  );
  const trigger: FeatureTrigger = {
    symbolId: id(triggerWire.symbolId),
    from,
    entryThreshold: u32(
      triggerWire.entryThreshold,
      1,
      maxComposedCells,
      "Invalid feature entry threshold",
    ),
    timing: choice(
      triggerWire.timing,
      triggerTimings,
      "Invalid feature trigger timing",
    ),
  };

  ensure(
    typeof wire.behavior === "object" &&
      wire.behavior !== null &&
      "kind" in wire.behavior,
    "Missing feature behavior kind",
  );
  let behavior: FeatureBehavior;
  if (wire.behavior.kind === "additive") {
    const bw = object(
      wire.behavior,
      "kind initialSpins retriggerThreshold retriggerSpins multiplier",
    );
    behavior = {
      kind: "additive",
      initialSpins: u32(
        bw.initialSpins,
        1,
        maxComposedSteps,
        "Invalid additive feature spin counts or retrigger threshold",
      ),
      retriggerThreshold: u32(
        bw.retriggerThreshold,
        1,
        maxComposedCells,
        "Invalid additive feature spin counts or retrigger threshold",
      ),
      retriggerSpins: u32(
        bw.retriggerSpins,
        1,
        maxComposedSteps,
        "Invalid additive feature spin counts or retrigger threshold",
      ),
      multiplier: readMultiplierConfig(bw.multiplier),
    };
  } else if (wire.behavior.kind === "reset") {
    const hasBonus =
      "fullGridBonus" in wire.behavior &&
      wire.behavior.fullGridBonus !== undefined;
    const bw = object(
      wire.behavior,
      hasBonus
        ? "kind initialSpins carryTriggerHolds fullGridBonus multiplier"
        : "kind initialSpins carryTriggerHolds multiplier",
    );
    const bonus = hasBonus ? amount(bw.fullGridBonus) : undefined;
    if (bonus !== undefined) {
      ensure(bonus > 0n, "Full-grid bonus must be positive");
    }
    behavior = {
      kind: "reset",
      initialSpins: u32(
        bw.initialSpins,
        1,
        maxComposedSteps,
        "Invalid Reset feature spin count",
      ),
      carryTriggerHolds: bool(
        bw.carryTriggerHolds,
        "Invalid carryTriggerHolds flag",
      ),
      ...(bonus !== undefined && { fullGridBonus: bonus.toString() }),
      multiplier: readMultiplierConfig(bw.multiplier),
    };
  } else if (wire.behavior.kind === "symbol-conversion") {
    const bw = object(wire.behavior, "kind sources destination");
    behavior = {
      kind: "symbol-conversion",
      sources: array(bw.sources, id),
      destination: id(bw.destination),
    };
  } else {
    throw new Error("Unknown feature behavior kind");
  }

  return { modeId, priority, trigger, behavior };
}

export function sortFeatures(
  features: readonly FeatureConfig[],
): FeatureConfig[] {
  return [...features].sort(
    (a, b) => b.priority - a.priority || byId(a.modeId, b.modeId),
  );
}

export interface ComposedModeSummary {
  readonly modeId: string;
  readonly symbols: readonly string[];
  readonly gridEffects: GridEffectsConfigV8 | null;
}

export function validateComposedFeatures(
  features: readonly FeatureConfig[],
  base: ComposedModeSummary,
  featureModes: ReadonlyMap<string, ComposedModeSummary>,
  dimensions: GridDimensions,
  layout: Layout | undefined,
  validateFeatureWinRules: (modeId: string, maxMult: number) => void,
) {
  ensure(features.length <= maxComposedFeatures, "too many features");
  const activeCount = layout
    ? activeCells(layout).length
    : dimensions.reels * dimensions.rows;

  if (base.gridEffects) {
    ensure(
      !hasLockActions(base.gridEffects) &&
        !hasFeatureScopedHold(base.gridEffects),
      "Base mode cannot use feature-scoped holds or lock actions",
    );
    checkGridCoinOverflow(base.gridEffects, activeCount, 1);
  }

  const seenModes = new Set<string>();
  for (const feature of features) {
    ensure(
      feature.modeId !== base.modeId && !seenModes.has(feature.modeId),
      "Features require unique mode IDs distinct from the base mode",
    );
    seenModes.add(feature.modeId);
    ensure(
      feature.trigger.from.length === 1 &&
        feature.trigger.from[0] === base.modeId,
      "Features must trigger from the base mode in v8",
    );
    const mode = featureModes.get(feature.modeId);
    ensure(mode !== undefined, "Unknown feature mode reference");
    ensure(
      base.symbols.includes(feature.trigger.symbolId) &&
        mode.symbols.includes(feature.trigger.symbolId),
      "Feature trigger symbol must be enabled in both base and feature modes",
    );
    ensure(
      feature.trigger.entryThreshold >= 1 &&
        feature.trigger.entryThreshold <= activeCount,
      "Invalid feature entry threshold",
    );

    if (feature.trigger.timing === "settled" && base.gridEffects) {
      ensure(
        !canGridRemoveTriggerSymbol(
          base.gridEffects,
          feature.trigger.symbolId,
          layout,
        ),
        "Settled trigger timing conflicts with a base collect or remove action",
      );
    }

    const cascadeLimit = mode.gridEffects
      ? gridCascadeLimit(mode.gridEffects)
      : 0;
    const multiplier = featureMultiplierConfig(feature.behavior);
    const maxFeatMult = maxFeatureMultiplier(multiplier, cascadeLimit);
    const maxCoinMult = maxCoinMultiplier(multiplier, cascadeLimit);

    if (feature.behavior.kind === "symbol-conversion") {
      ensure(
        features.length === 1 &&
          base.gridEffects === null &&
          mode.gridEffects === null,
        "Symbol conversion requires one feature and no Grid Effects.",
      );
      ensure(
        feature.trigger.entryThreshold === conversionTriggerMarkers &&
          feature.trigger.timing === "initial",
        "Symbol conversion starts from three markers on the paid grid.",
      );
      const { sources, destination } = feature.behavior;
      const chosen = [...sources, destination, feature.trigger.symbolId];
      ensure(
        sources.length === conversionStages &&
          new Set(chosen).size === chosen.length &&
          chosen.every((symbol) => mode.symbols.includes(symbol)),
        "Symbol conversion needs four sources, a destination and a marker, all different and enabled in Free Spins.",
      );
    } else if (feature.behavior.kind === "additive") {
      ensure(
        feature.behavior.retriggerThreshold >= 1 &&
          feature.behavior.retriggerThreshold <= activeCount,
        "Invalid additive feature spin counts or retrigger threshold",
      );
      if (mode.gridEffects) {
        ensure(
          !hasLockActions(mode.gridEffects),
          "Lock actions are allowed only in Reset features",
        );
        if (feature.trigger.timing === "settled") {
          ensure(
            !canGridRemoveTriggerSymbol(
              mode.gridEffects,
              feature.trigger.symbolId,
              layout,
            ),
            "Settled retrigger timing conflicts with a feature collect or remove action",
          );
        }
      }
    } else {
      ensure(
        !(
          feature.behavior.carryTriggerHolds &&
          feature.trigger.timing === "accumulated"
        ),
        "carryTriggerHolds cannot use accumulated trigger timing",
      );
      if (feature.behavior.fullGridBonus !== undefined) {
        const scaled =
          BigInt(feature.behavior.fullGridBonus) * BigInt(maxCoinMult);
        ensure(scaled <= maxU64, "Full-grid bonus exceeds exact payout limit");
      }
      ensure(
        mode.gridEffects !== null,
        "Reset feature requires Grid Effects with a lock action",
      );
      const totalLocks = mode.gridEffects.actions.filter(
        (action) => action.kind === "lock",
      ).length;
      const triggerLocks = mode.gridEffects.actions.filter(
        (action) =>
          action.kind === "lock" &&
          action.select.kind === "symbol" &&
          action.select.id === feature.trigger.symbolId,
      ).length;
      ensure(
        totalLocks === 1 && triggerLocks === 1,
        "Reset feature requires exactly one lock action targeting its trigger symbol",
      );
    }

    validateFeatureWinRules(feature.modeId, maxFeatMult);
    if (mode.gridEffects) {
      checkGridCoinOverflow(mode.gridEffects, activeCount, maxCoinMult);
    }
  }

  ensure(
    featureModes.size === features.length,
    "Unused or missing feature mode definition",
  );
}

export function readWagerMode(input: unknown): WagerMode {
  ensure(
    typeof input === "object" &&
      input !== null &&
      !Array.isArray(input) &&
      "kind" in input,
    "Missing wager mode kind",
  );
  const { kind } = input;
  if (kind === "ante-bet") {
    const wire = object(input, "kind id cost");
    const wagerId = id(wire.id);
    const cost = amount(wire.cost);
    ensure(
      cost >= baseWager && cost <= maxWagerCost,
      "wager mode cost must be between 1x and 10000x base wager",
    );
    return { kind: "ante-bet", id: wagerId, cost: cost.toString() };
  }
  if (kind === "buy-bonus") {
    const wire = object(input, "kind id cost featureModeId");
    const wagerId = id(wire.id);
    const cost = amount(wire.cost);
    ensure(
      cost >= baseWager && cost <= maxWagerCost,
      "wager mode cost must be between 1x and 10000x base wager",
    );
    const featureModeId = id(wire.featureModeId);
    return {
      kind: "buy-bonus",
      id: wagerId,
      cost: cost.toString(),
      featureModeId,
    };
  }
  throw new Error("Unknown wager mode kind");
}

export function wagerModeCost(wagerMode: WagerMode | undefined): bigint {
  return wagerMode ? BigInt(wagerMode.cost) : baseWager;
}

export function validateWagerMode(
  wagerMode: WagerMode | undefined,
  baseModeId: string,
  features: readonly FeatureConfig[],
  featureModeIds: readonly string[],
): void {
  if (wagerMode === undefined) return;
  if (wagerMode.kind === "ante-bet") {
    ensure(
      wagerMode.id === baseModeId,
      "Ante Bet wagerMode id must match base modeId",
    );
    return;
  }
  ensure(
    features.length === 1 &&
      features[0]?.modeId === wagerMode.featureModeId &&
      featureModeIds.length === 1 &&
      featureModeIds[0] === wagerMode.featureModeId,
    "Buy Bonus requires exactly one feature matching featureModeId",
  );
}

export function readCanonicalComposedWagerMode(
  snapshot: unknown,
): WagerMode | undefined {
  let tuple: unknown = snapshot;
  if (Array.isArray(tuple) && tuple[0] === "emotiona-maximum-return-math") {
    ensure(tuple.length === 3, "invalid maximum return math");
    tuple = tuple[1];
  }
  ensure(
    Array.isArray(tuple) &&
      tuple[0] === composedMathTag &&
      (tuple.length === 8 || tuple.length === 9),
    "invalid composed canonical math tuple",
  );
  if (tuple.length === 8) return undefined;
  ensure(
    tuple[8] !== null && tuple[8] !== undefined,
    "canonical composed math cannot contain null wagerMode",
  );
  return readWagerMode(tuple[8]);
}

export function activePositions(
  dimensions: GridDimensions,
  layout: Layout | undefined,
): readonly (readonly [number, number])[] {
  const out: [number, number][] = [];
  for (let reel = 0; reel < dimensions.reels; reel++) {
    for (let row = 0; row < dimensions.rows; row++) {
      if (!layout || isActive(layout, [reel, row])) {
        out.push([reel, row]);
      }
    }
  }
  return out;
}

export function validateReelShift(
  base: {
    readonly gridEffects: GridEffectsConfigV8 | null;
    readonly strips: readonly (readonly string[])[] | undefined;
  },
  featureModes: readonly ComposedModeSummary[],
  wagerMode: WagerMode | undefined,
) {
  if (
    base.gridEffects?.reelShift ||
    featureModes.some((mode) => mode.gridEffects?.reelShift)
  ) {
    ensure(
      base.strips !== undefined &&
        featureModes.length === 0 &&
        wagerMode === undefined,
      "Reel shift requires ordinary-stake cyclic base play without features.",
    );
  }
}

export function validateSymbolDrops(
  base: {
    readonly gridEffects: GridEffectsConfigV8 | null;
    readonly strips: readonly (readonly string[])[] | undefined;
    readonly lines: readonly { readonly rows: readonly number[] }[];
    readonly awards: readonly {
      readonly symbolId: string;
      readonly count: number;
      readonly amount: string;
    }[];
    readonly winRules: WinRulesV8;
  },
  featureModes: readonly ComposedModeSummary[],
  wagerMode: WagerMode | undefined,
  dimensions: GridDimensions,
  layout: Layout | undefined,
) {
  const drops = base.gridEffects?.symbolDrops;
  if (!drops && !featureModes.some((mode) => mode.gridEffects?.symbolDrops))
    return;
  const { strips } = base;
  ensure(
    drops !== undefined &&
      strips !== undefined &&
      featureModes.length === 0 &&
      wagerMode === undefined,
    "Symbol drops requires ordinary-stake cyclic base play without features.",
  );
  ensure(dimensions.reels >= 3, "Symbol drops needs at least three reels.");
  ensure(
    !layout ||
      activeCells(layout).length === dimensions.reels * dimensions.rows,
    "Symbol drops needs every cell active.",
  );
  const [rule, ...others] = base.winRules.rules;
  ensure(
    others.length === 0 &&
      rule?.kind === "line" &&
      rule.direction === "left-to-right" &&
      rule.minimum === 3 &&
      rule.within === "highest-per-path" &&
      rule.overlap &&
      !rule.exclusive,
    "Symbol drops needs one left-to-right Line rule with minimum 3, the highest award per line, overlap and no exclusivity.",
  );
  ensure(
    base.winRules.wilds.length === 0 && base.winRules.multipliers.length === 0,
    "Symbol drops excludes wilds and symbol multipliers.",
  );
  ensure(
    base.lines.every(({ rows }) => rows.every((row) => row === rows[0])),
    "Symbol drops needs paylines that stay on one row.",
  );
  ensure(
    base.awards.every(({ count }) => count >= 3),
    "Symbol drops excludes awards for one or two matches.",
  );
  ensure(
    base.awards.every((award) =>
      base.awards.every(
        (other) =>
          other.symbolId !== award.symbolId ||
          other.count <= award.count ||
          BigInt(other.amount) >= BigInt(award.amount),
      ),
    ),
    "Symbol drops excludes awards that fall as a run grows.",
  );
  const isValue = (symbol: string) =>
    drops.values.some(([value]) => value === symbol);
  ensure(
    base.awards.every(({ symbolId }) => !isValue(symbolId)),
    "Symbol drop value symbols cannot have line awards.",
  );
  for (const [reel, strip] of strips.entries()) {
    ensure(
      strip.filter((symbol) => !isValue(symbol)).length >= dimensions.rows,
      `Symbol drops needs at least ${dimensions.rows} staying stops on reel ${reel + 1}.`,
    );
    for (let stop = 0; stop < strip.length; stop += 1) {
      const count = symbolDropCount(strip, isValue, stop, dimensions.rows);
      ensure(
        count <= maxSymbolDrops,
        `Symbol drops allows ${maxSymbolDrops} drops, but reel ${reel + 1} from stop ${stop} needs ${count}.`,
      );
    }
  }
}

export function validateRoundCounter(
  base: {
    readonly symbols: readonly string[];
    readonly strips: readonly (readonly string[])[] | null | undefined;
    readonly independentWeights:
      readonly (readonly [string, number])[] | null | undefined;
    readonly lines: readonly {
      readonly id: string;
      readonly rows: readonly number[];
    }[];
    readonly awards: readonly {
      readonly symbolId: string;
      readonly count: number;
      readonly amount: string;
    }[];
    readonly winRules: WinRulesV8;
    readonly gridEffects: GridEffectsConfigV8 | null;
  },
  features: readonly FeatureConfig[],
  wagerMode: WagerMode | undefined,
  dimensions: GridDimensions,
  layout: Layout | undefined,
): void {
  const rc = base.gridEffects?.roundCounter;
  if (!rc) return;
  ensure(features.length === 0, "Paid-round counter excludes features.");
  ensure(
    wagerMode === undefined,
    "Paid-round counter excludes alternate wager modes.",
  );
  ensure(
    base.strips !== null &&
      base.strips !== undefined &&
      (base.independentWeights === null ||
        base.independentWeights === undefined),
    "Paid-round counter requires small cyclic strips.",
  );
  ensure(
    base.gridEffects !== null &&
      base.gridEffects.repeat === "none" &&
      base.gridEffects.limit === 0 &&
      base.gridEffects.actions.length === 0,
    "Paid-round counter excludes repeats and other grid actions.",
  );
  ensure(
    base.strips.every(
      (strip) =>
        !strip.includes(rc.wildSymbolId) &&
        base.winRules.wilds.every((wild) => !strip.includes(wild.symbolId)),
    ),
    "Paid-round counter requires all wild symbols to stay off the strips.",
  );
  ensure(
    base.winRules.wilds.some((w) => w.symbolId === rc.wildSymbolId),
    "Paid-round counter wild symbol must be configured in Win Rules wilds.",
  );
  ensure(
    base.awards.every((award) => award.symbolId !== rc.wildSymbolId),
    "Exclude the wild symbol's own line awards for a paid-round counter.",
  );
  const wildTargetRules = base.winRules.rules.filter(
    (rule) => rule.kind !== "line" && rule.symbols.includes(rc.wildSymbolId),
  );
  ensure(
    wildTargetRules.length <= 1,
    "Paid-round counter allows at most one optional crossing-prize scatter rule targeting wildSymbolId.",
  );
  const crossingRule = wildTargetRules[0];
  if (crossingRule !== undefined) {
    ensure(
      crossingRule.kind === "scatter" && crossingRule.within !== "sum",
      "Paid-round counter crossing prize must be a single non-summing scatter rule.",
    );
    ensure(
      base.winRules.wilds.some(
        (w) => w.symbolId === rc.wildSymbolId && w.ownPay,
      ),
      "Paid-round counter crossing prize requires wild ownPay = true.",
    );
    ensure(
      base.winRules.between === "sum",
      "Paid-round counter crossing prize requires Win Rules between = sum.",
    );
    ensure(
      base.winRules.rules.every((rule) => !rule.exclusive && rule.overlap),
      "Paid-round counter crossing prize requires all rules to allow overlap and not be exclusive.",
    );
    ensure(
      base.winRules.multipliers.every(
        (m) => m.symbolId !== rc.wildSymbolId && m.scope !== "grid",
      ),
      "Paid-round counter crossing prize cannot be scaled by wild or grid multipliers.",
    );
  }

  let totalCombinations = 1n;
  for (const strip of base.strips) {
    ensure(strip.length > 0, "Empty strip.");
    totalCombinations *= BigInt(strip.length);
    ensure(
      totalCombinations <= BigInt(maxRoundCounterCombinations),
      "Paid-round counter exceeds the 1,000,000 combination enumeration limit.",
    );
  }
  const work = winRulesWorkFor(
    base.winRules,
    { symbols: base.symbols, lines: base.lines, awards: base.awards },
    dimensions,
    layout,
  );
  ensure(
    2n * totalCombinations * BigInt(work) <= BigInt(maxRoundCounterPathChecks),
    "Paid-round counter exceeds the 10,000,000 path-check enumeration limit across both branches.",
  );

  let canShowMarker = false;
  for (let reel = 0; reel < dimensions.reels && !canShowMarker; reel += 1) {
    const strip = base.strips[reel]!;
    for (let stop = 0; stop < strip.length && !canShowMarker; stop += 1) {
      for (let row = 0; row < dimensions.rows; row += 1) {
        if (layout && !isActive(layout, [reel, row])) continue;
        if (strip[(stop + row) % strip.length] === rc.markerSymbolId) {
          canShowMarker = true;
          break;
        }
      }
    }
  }
  ensure(
    canShowMarker,
    "Threshold 7 is unreachable from 0 because no active cell can reveal the marker symbol.",
  );
}
