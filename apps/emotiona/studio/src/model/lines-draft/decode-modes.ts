import {
  baseWager,
  maxComposedSteps,
  conversionStages,
  featureMultiplierConfig,
  maxFeatureMultiplier,
  maxWagerCost,
  stepOns,
  triggerTimings,
} from "../../round-contract/composed";
import type { GridDimensions } from "../../round-contract/composed";
import {
  gridCascadeLimit,
  hasFeatureScopedHold,
  hasLockActions,
  readGridEffectsV8,
  hasMarkerCollect,
} from "../../round-contract/grid-effects";
import type { GridEffectsConfigV8 } from "../../round-contract/grid-effects";
import { awardUnits } from "../../round-contract/resolution-exact";
import { isActive } from "../../round-contract/topology";
import type { Layout } from "../../round-contract/topology";
import {
  isPayOnceWinRules,
  readWinRulesV8,
} from "../../round-contract/win-rules";
import type { LinesAllocationInput } from "../lines-allocation";
import { decodeMix } from "../live-mix-draft";
import {
  linesMode,
  modeOverrideSections,
  resolveModeDraft,
} from "../mode-overrides";
import type {
  ModeOverride,
  ModeOverrideSection,
  ModePaytableOverride,
  ModeReelsOverride,
  ModeWinRules,
} from "../mode-overrides";
import { decodePaytable } from "../paytable-model";
import { decodeReelConstraints } from "../reel-constraints";
import { decodeCellWeights, decodeReelSource } from "../reel-source";
import { decodeReelWeights } from "../reel-weighting";
import type {
  DraftAnteBetMode,
  DraftBuyBonusMode,
  DraftWagerMode,
} from "../wager-modes";
import { freeSpinsFeatureConfig, holdSpinFeatureConfig } from "./authoring";
import {
  activeLines,
  choice,
  decodeAwardsList,
  decodeLinesList,
  decodeLockedStops,
  decodeStrips,
  integer,
  list,
  record,
  splitWinRulesLayout,
  text,
} from "./decode-game";
import {
  allowedAnteBetKeys,
  allowedBuyBonusKeys,
  allowedDraftFreeSpinsKeys,
  allowedDraftHoldSpinKeys,
  allowedPaytableOverrideKeys,
  allowedReelsOverrideKeys,
  holdSpinModeId,
  maxU32,
  maxU64,
} from "./types";
import type {
  DraftFreeSpinsConfig,
  DraftHoldSpinConfig,
  DraftSymbolConversion,
  LinesDraft,
  LinesSymbol,
} from "./types";

export function defaultHoldSpinGridEffects(
  triggerSymbolId: string,
): GridEffectsConfigV8 {
  return {
    repeat: "none",
    limit: 0,
    actions: [
      {
        id: "lock-coins",
        kind: "lock",
        select: { kind: "symbol", id: triggerSymbolId },
        values: [
          ["1000000", 3],
          ["2000000", 2],
          ["5000000", 1],
        ],
        scope: "feature",
      },
    ],
  };
}

export function withModeSectionError<T>(
  modeId: string,
  section: ModeOverrideSection,
  fn: () => T,
): T {
  try {
    return fn();
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Invalid mode override.";
    const prefix = `[${modeId} · ${section}] `;
    throw new Error(
      message.startsWith(prefix) ? message : `${prefix}${message}`,
      { cause: error },
    );
  }
}

function decodeConversion(input: unknown): DraftSymbolConversion {
  const wire = record(input);
  if (
    Object.keys(wire).some((key) => key !== "sources" && key !== "destination")
  )
    throw new Error("Unsupported symbol conversion setting.");
  const { sources } = wire;
  if (!Array.isArray(sources) || sources.length !== conversionStages)
    throw new Error("Choose four symbols to convert.");
  return {
    sources: sources.map((source: unknown) => text(source, 64)),
    destination: text(wire.destination, 64),
  };
}

export function decodeDraftFreeSpins(
  input: unknown,
  maxThreshold: number,
): DraftFreeSpinsConfig {
  const wire = record(input);
  for (const key of Object.keys(wire)) {
    if (!allowedDraftFreeSpinsKeys.has(key)) {
      throw new Error(`Unsupported Free Spins setting “${key}”.`);
    }
  }
  const modeId = text(wire.modeId, 64);
  if (!/^[A-Za-z0-9_.-]{1,64}$/u.test(modeId)) {
    throw new Error("Invalid Free Spins mode ID.");
  }
  const symbolId = text(wire.symbolId, 64);
  if (!/^[A-Za-z0-9_.-]{1,64}$/u.test(symbolId)) {
    throw new Error("Invalid Free Spins ID.");
  }
  const entryThreshold = integer(wire.entryThreshold, 1, maxThreshold);
  const retriggerThreshold = integer(wire.retriggerThreshold, 1, maxThreshold);
  const initialSpins = integer(wire.initialSpins, 1, maxComposedSteps);
  const retriggerSpins = integer(wire.retriggerSpins, 1, maxComposedSteps);
  const initialMultiplier = integer(wire.initialMultiplier, 1, maxU32);
  const multiplierIncrement = integer(wire.multiplierIncrement, 0, maxU32);
  const priority =
    wire.priority === undefined ? undefined : integer(wire.priority, 0, 65_535);
  const timing =
    wire.timing === undefined ? undefined : choice(wire.timing, triggerTimings);
  const stepOn =
    wire.stepOn === undefined ? undefined : choice(wire.stepOn, stepOns);
  if (
    wire.resetPerSpin !== undefined &&
    typeof wire.resetPerSpin !== "boolean"
  ) {
    throw new Error("Invalid Free Spins reset-per-spin flag.");
  }
  if (
    wire.multiplyCoins !== undefined &&
    typeof wire.multiplyCoins !== "boolean"
  ) {
    throw new Error("Invalid Free Spins coin-multiplier flag.");
  }
  const effectiveStepOn = stepOn ?? "spin";
  const resetPerSpin = wire.resetPerSpin === true;
  if (effectiveStepOn === "spin" && resetPerSpin) {
    throw new Error("Spin-stepped multipliers cannot reset per spin.");
  }
  maxFeatureMultiplier(
    {
      initial: initialMultiplier,
      increment: multiplierIncrement,
      stepOn: effectiveStepOn,
      resetPerSpin,
      multiplyCoins: wire.multiplyCoins === true,
    },
    0,
  );
  const conversion =
    wire.conversion === undefined
      ? undefined
      : decodeConversion(wire.conversion);
  return {
    ...(conversion && { conversion }),
    modeId,
    symbolId,
    entryThreshold,
    retriggerThreshold,
    initialSpins,
    retriggerSpins,
    initialMultiplier,
    multiplierIncrement,
    ...(priority !== undefined && { priority }),
    ...(timing !== undefined && timing !== "initial" && { timing }),
    ...(stepOn !== undefined && stepOn !== "spin" && { stepOn }),
    ...(resetPerSpin && { resetPerSpin: true }),
    ...(wire.multiplyCoins === true && { multiplyCoins: true }),
  };
}

export function decodeDraftHoldSpin(
  input: unknown,
  maxThreshold: number,
): DraftHoldSpinConfig {
  const wire = record(input);
  for (const key of Object.keys(wire)) {
    if (!allowedDraftHoldSpinKeys.has(key)) {
      throw new Error(`Unsupported Hold & Spin setting “${key}”.`);
    }
  }
  const modeId = text(wire.modeId, 64);
  if (modeId !== holdSpinModeId) {
    throw new Error("Invalid Hold & Spin mode ID.");
  }
  const priority =
    wire.priority === undefined ? 50 : integer(wire.priority, 0, 65_535);
  const symbolId = text(wire.symbolId, 64);
  if (!/^[A-Za-z0-9_.-]+$/u.test(symbolId)) {
    throw new Error("Invalid Hold & Spin trigger symbol ID.");
  }
  const entryThreshold = integer(wire.entryThreshold, 1, maxThreshold);
  const timing =
    wire.timing === undefined ? undefined : choice(wire.timing, triggerTimings);
  const initialSpins = integer(wire.initialSpins, 1, maxComposedSteps);
  if (typeof wire.carryTriggerHolds !== "boolean") {
    throw new Error("Invalid Hold & Spin carry-trigger-holds flag.");
  }
  const carryTriggerHolds = wire.carryTriggerHolds;
  if (carryTriggerHolds && timing === "accumulated") {
    throw new Error(
      "Hold & Spin cannot carry trigger holds under accumulated trigger timing.",
    );
  }
  let fullGridBonus: string | undefined;
  if (wire.fullGridBonus !== undefined) {
    if (
      typeof wire.fullGridBonus !== "string" ||
      !/^[1-9][0-9]*$/u.test(wire.fullGridBonus)
    ) {
      throw new Error("Full-grid bonus must be a positive payout amount.");
    }
    const parsed = BigInt(wire.fullGridBonus);
    if (parsed <= 0n || parsed > maxU64) {
      throw new Error("Full-grid bonus exceeds exact payout limit.");
    }
    fullGridBonus = parsed.toString();
  }
  const initialMultiplier = integer(wire.initialMultiplier, 1, maxU32);
  const multiplierIncrement = integer(wire.multiplierIncrement, 0, maxU32);
  const stepOn =
    wire.stepOn === undefined ? undefined : choice(wire.stepOn, stepOns);
  if (
    wire.resetPerSpin !== undefined &&
    typeof wire.resetPerSpin !== "boolean"
  ) {
    throw new Error("Invalid Hold & Spin reset-per-spin flag.");
  }
  if (
    wire.multiplyCoins !== undefined &&
    typeof wire.multiplyCoins !== "boolean"
  ) {
    throw new Error("Invalid Hold & Spin coin-multiplier flag.");
  }
  const effectiveStepOn = stepOn ?? "spin";
  const resetPerSpin = wire.resetPerSpin === true;
  if (effectiveStepOn === "spin" && resetPerSpin) {
    throw new Error("Spin-stepped multipliers cannot reset per spin.");
  }
  return {
    modeId,
    priority,
    symbolId,
    entryThreshold,
    ...(timing !== undefined && timing !== "initial" && { timing }),
    initialSpins,
    carryTriggerHolds,
    ...(fullGridBonus !== undefined && { fullGridBonus }),
    initialMultiplier,
    multiplierIncrement,
    ...(stepOn !== undefined && stepOn !== "spin" && { stepOn }),
    ...(resetPerSpin && { resetPerSpin: true }),
    ...(wire.multiplyCoins === true && { multiplyCoins: true }),
  };
}

function decodeModeReelsOverride(
  input: unknown,
  symbols: readonly LinesSymbol[],
  enabled: ReadonlySet<string>,
  dimensions: GridDimensions,
  reelHeights: readonly number[],
): ModeReelsOverride {
  const wire = record(input);
  for (const key of Object.keys(wire)) {
    if (!allowedReelsOverrideKeys.has(key))
      throw new Error(`Unsupported reels override setting “${key}”.`);
  }
  const source = decodeReelSource(wire.source);
  const strips = decodeStrips(wire.strips, enabled, dimensions.reels);
  const cellWeights = decodeCellWeights(wire.cellWeights, { symbols });
  const reelWeights = decodeReelWeights(
    wire.reelWeights,
    { symbols, strips },
    reelHeights,
  );
  const reelConstraints = decodeReelConstraints(wire.reelConstraints, {
    symbols,
    strips,
  });
  const lockedStops = decodeLockedStops(wire.lockedStops, strips);
  if (source === "independent" && !cellWeights.some(([, weight]) => weight > 0))
    throw new Error("Enter at least one positive independent weight.");
  return {
    source,
    strips,
    cellWeights,
    reelWeights,
    lockedStops,
    reelConstraints,
  };
}

function decodeModePaytableOverride(
  input: unknown,
  baseDraft: LinesDraft,
  reels: number,
): ModePaytableOverride {
  const wire = record(input);
  for (const key of Object.keys(wire)) {
    if (!allowedPaytableOverrideKeys.has(key))
      throw new Error(`Unsupported paytable override setting “${key}”.`);
  }
  const awards = decodeAwardsList(wire.awards, reels);
  const paytable =
    wire.paytable === undefined
      ? undefined
      : decodePaytable(wire.paytable, { ...baseDraft, awards }, reels);
  return {
    awards,
    ...(paytable !== undefined && { paytable }),
  };
}

export function decodeModeOverridesMap(
  input: unknown,
  baseDraft: LinesDraft,
  enabled: ReadonlySet<string>,
  enabledSymbolIds: readonly string[],
  dimensions: GridDimensions,
  layout: Layout | undefined,
  reelHeights: readonly number[],
): Record<string, ModeOverride> {
  if (input === undefined) return {};
  const wire = record(input);
  const keys = Object.keys(wire);
  if (keys.length > 8) throw new Error("Too many mode overrides.");
  const allowedOverrideSectionKeys = new Set<string>(modeOverrideSections);
  const result: Record<string, ModeOverride> = {};
  for (const modeId of keys) {
    if (!/^[A-Za-z0-9_.-]{1,64}$/u.test(modeId) || modeId === linesMode.id)
      throw new Error(`Invalid override mode ID “${modeId}”.`);
    const entry = record(wire[modeId]);
    for (const key of Object.keys(entry)) {
      if (!allowedOverrideSectionKeys.has(key))
        throw new Error(
          `[${modeId}] Unsupported mode override section “${key}”.`,
        );
    }
    const decoded: { -readonly [K in keyof ModeOverride]?: ModeOverride[K] } =
      {};
    if (entry.reels !== undefined) {
      decoded.reels = withModeSectionError(modeId, "reels", () =>
        decodeModeReelsOverride(
          entry.reels,
          baseDraft.symbols,
          enabled,
          dimensions,
          reelHeights,
        ),
      );
    }
    if (entry.paytable !== undefined) {
      decoded.paytable = withModeSectionError(modeId, "paytable", () =>
        decodeModePaytableOverride(entry.paytable, baseDraft, dimensions.reels),
      );
    }
    if (entry.lines !== undefined) {
      decoded.lines = withModeSectionError(modeId, "lines", () =>
        decodeLinesList(entry.lines, dimensions),
      );
    }
    if (entry.winRules !== undefined) {
      withModeSectionError(modeId, "winRules", () => {
        const raw = record(entry.winRules);
        if ("layout" in raw && raw.layout !== undefined)
          throw new Error(
            "Layout is game-wide and cannot be overridden per mode.",
          );
        decoded.winRules = raw as unknown as ModeWinRules;
      });
    }
    if (entry.gridEffects !== undefined) {
      decoded.gridEffects = withModeSectionError(modeId, "gridEffects", () => {
        if (entry.gridEffects === null) return null;
        const settings = readGridEffectsV8(
          entry.gridEffects,
          enabledSymbolIds,
          dimensions,
          layout,
        );
        if (settings.cascadeMultipliers !== undefined) {
          throw new Error(
            "Cascade multipliers are allowed only in the base mode.",
          );
        }
        if (hasMarkerCollect(settings)) {
          throw new Error("A collect marker is allowed only in the base mode.");
        }
        if (settings.reelShift !== undefined) {
          throw new Error("Reel shift is allowed only in the base mode.");
        }
        if (settings.symbolDrops !== undefined) {
          throw new Error("Symbol drops is allowed only in the base mode.");
        }
        return settings;
      });
    }
    if (Object.keys(decoded).length > 0) {
      result[modeId] = decoded;
    }
  }
  return result;
}

function decodeWagerCostString(input: unknown): string {
  if (typeof input !== "string" || !/^[1-9][0-9]*$/u.test(input)) {
    throw new Error("Wager mode cost must be a positive amount in millionths.");
  }
  const cost = BigInt(input);
  if (cost < baseWager || cost > maxWagerCost) {
    throw new Error(
      "Wager mode cost must be between 1× and 10,000× base wager.",
    );
  }
  return cost.toString();
}

export function decodeWagerModes(
  input: unknown,
  freeSpins: DraftFreeSpinsConfig | undefined,
  holdSpin: DraftHoldSpinConfig | undefined,
  activeCellCount: number,
): readonly DraftWagerMode[] | undefined {
  if (input === undefined) return undefined;
  const enabledFeatureIds = new Set<string>();
  if (freeSpins) enabledFeatureIds.add(freeSpins.modeId);
  if (holdSpin) enabledFeatureIds.add(holdSpin.modeId);

  const seenIds = new Set<string>();
  const modes = list(input, 16, (entry): DraftWagerMode => {
    const wire = record(entry);
    const kind = wire.kind;
    if (kind !== "ante-bet" && kind !== "buy-bonus") {
      throw new Error("Unsupported wager mode kind.");
    }
    const allowedKeys =
      kind === "ante-bet" ? allowedAnteBetKeys : allowedBuyBonusKeys;
    for (const key of Object.keys(wire)) {
      if (!allowedKeys.has(key)) {
        throw new Error(`Unsupported wager mode setting “${key}”.`);
      }
    }
    const id = text(wire.id, 64);
    if (!/^[A-Za-z0-9_.-]{1,64}$/u.test(id)) {
      throw new Error("Invalid wager mode ID.");
    }
    if (id === linesMode.id || enabledFeatureIds.has(id)) {
      throw new Error(
        `Wager mode ID “${id}” must differ from “base” and feature mode IDs.`,
      );
    }
    if (seenIds.has(id)) {
      throw new Error(`Duplicate wager mode ID “${id}”.`);
    }
    seenIds.add(id);

    const label = text(wire.label, 48);
    if (typeof wire.enabled !== "boolean") {
      throw new Error("Invalid wager mode enabled flag.");
    }
    const cost = decodeWagerCostString(wire.cost);

    if (kind === "ante-bet") {
      let triggerOverrides: Record<string, number> | undefined;
      if (wire.triggerOverrides !== undefined) {
        const rawOverrides = record(wire.triggerOverrides);
        const entries = Object.entries(rawOverrides);
        if (entries.length > 8) {
          throw new Error("Too many Ante Bet trigger overrides.");
        }
        if (entries.length > 0) {
          triggerOverrides = {};
          for (const [featId, threshold] of entries) {
            if (!enabledFeatureIds.has(featId)) {
              throw new Error(
                `Ante Bet trigger override references disabled feature “${featId}”.`,
              );
            }
            triggerOverrides[featId] = integer(threshold, 1, activeCellCount);
          }
        }
      }
      const mode: DraftAnteBetMode = {
        id,
        kind: "ante-bet",
        label,
        enabled: wire.enabled,
        cost,
        ...(triggerOverrides !== undefined && { triggerOverrides }),
      };
      return mode;
    }

    const featureModeId = text(wire.featureModeId, 64);
    if (!enabledFeatureIds.has(featureModeId)) {
      throw new Error(
        `Buy Bonus “${id}” references disabled feature mode “${featureModeId}”.`,
      );
    }
    const mode: DraftBuyBonusMode = {
      id,
      kind: "buy-bonus",
      label,
      enabled: wire.enabled,
      cost,
      featureModeId,
    };
    return mode;
  });

  return modes.length > 0 ? modes : undefined;
}

export function decodeWagerTargets(
  input: unknown,
  wagerModes: readonly DraftWagerMode[] | undefined,
): Readonly<Record<string, LinesAllocationInput>> | undefined {
  if (input === undefined) return undefined;
  const wire = record(input);
  const modesById = new Map((wagerModes ?? []).map((mode) => [mode.id, mode]));
  const entries = Object.entries(wire);
  if (entries.length === 0) return undefined;
  if (entries.length > 16) throw new Error("Too many wager target entries.");
  const result: Record<string, LinesAllocationInput> = {};
  for (const [modeId, rawMix] of entries) {
    const mode = modesById.get(modeId);
    if (!mode) {
      throw new Error(
        `Wager target mix references unknown wager mode “${modeId}”.`,
      );
    }
    result[modeId] = decodeMix(rawMix, BigInt(mode.cost));
  }
  return result;
}

export function validateResolvedChildModes(
  draft: LinesDraft,
  modeOverrides: Record<string, ModeOverride>,
  dimensions: GridDimensions,
  layout: Layout | undefined,
  baseWinRulesRaw: unknown,
): Record<string, ModeOverride> {
  const modeIds = new Set<string>(Object.keys(modeOverrides));
  if (draft.freeSpins) modeIds.add(draft.freeSpins.modeId);
  if (draft.holdSpin) modeIds.add(draft.holdSpin.modeId);
  const anteModeIds = new Set<string>();
  for (const wagerMode of draft.wagerModes ?? []) {
    if (wagerMode.kind === "ante-bet" && wagerMode.enabled) {
      anteModeIds.add(wagerMode.id);
      modeIds.add(wagerMode.id);
    }
  }
  if (modeIds.size === 0) return modeOverrides;

  const enabledSymbolIds = draft.symbols
    .filter(({ enabled }) => enabled)
    .map(({ id }) => id);
  const normalized: Record<string, ModeOverride> = { ...modeOverrides };

  for (const modeId of modeIds) {
    const resolved = resolveModeDraft(draft, modeId);
    const ov = normalized[modeId];

    // Validate resolved awards (positive exact amounts, unique keys, enabled symbols).
    const resolvedAwards = withModeSectionError(modeId, "paytable", () => {
      const seen = new Set<string>();
      return resolved.draft.awards.map(({ symbolId, count, multiplier }) => {
        const key = `${symbolId}:${count}`;
        if (seen.has(key)) throw new Error("Duplicate paytable award.");
        seen.add(key);
        if (!enabledSymbolIds.includes(symbolId))
          throw new Error("Remove references to disabled symbols in Paytable.");
        const amount = awardUnits([multiplier], "exact");
        if (BigInt(amount) <= 0n) throw new Error("Enter a positive award.");
        return { symbolId, count, amount };
      });
    });

    const resolvedLines = activeLines(resolved.draft.lines).map(
      ({ id, rows }) => ({ id, rows }),
    );

    const rawModeWinRules =
      ov?.winRules !== undefined
        ? ov.winRules
        : splitWinRulesLayout(baseWinRulesRaw).winRules;

    let validatedModeWinRules: ReturnType<typeof readWinRulesV8> | undefined;
    if (rawModeWinRules !== undefined) {
      const isFreeSpins = draft.freeSpins?.modeId === modeId;
      const isHoldSpin = draft.holdSpin?.modeId === modeId;
      const cascadeLimit = resolved.draft.gridEffects
        ? gridCascadeLimit(resolved.draft.gridEffects)
        : 0;
      const maxMult =
        isFreeSpins && draft.freeSpins
          ? maxFeatureMultiplier(
              featureMultiplierConfig(
                freeSpinsFeatureConfig(draft.freeSpins).behavior,
              ),
              cascadeLimit,
            )
          : isHoldSpin && draft.holdSpin
            ? maxFeatureMultiplier(
                featureMultiplierConfig(
                  holdSpinFeatureConfig(draft.holdSpin).behavior,
                ),
                cascadeLimit,
              )
            : 1;
      try {
        const validatedRules = readWinRulesV8(
          rawModeWinRules,
          {
            symbols: enabledSymbolIds,
            lines: resolvedLines,
            awards: resolvedAwards,
          },
          dimensions,
          layout,
          maxMult,
        );
        validatedModeWinRules = validatedRules;
        if (ov?.winRules !== undefined) {
          normalized[modeId] = { ...ov, winRules: validatedRules };
        }
      } catch (error) {
        const msg =
          error instanceof Error ? error.message : "Invalid Win Rules.";
        let section: ModeOverrideSection = "winRules";
        if (resolved.overridden.lines && /payline|active cell/iu.test(msg)) {
          section = "lines";
        } else if (
          resolved.overridden.paytable &&
          /payout limit|award/iu.test(msg)
        ) {
          section = "paytable";
        }
        throw new Error(`[${modeId} · ${section}] ${msg}`, { cause: error });
      }
    } else if (layout && resolved.overridden.lines) {
      withModeSectionError(modeId, "lines", () => {
        if (
          !resolvedLines.every(({ rows }) =>
            rows.every((row, reel) => isActive(layout, [reel, row])),
          )
        ) {
          throw new Error("Enabled paylines must use active cells.");
        }
      });
    }

    if (resolved.draft.gridEffects !== undefined) {
      withModeSectionError(modeId, "gridEffects", () => {
        const ge = readGridEffectsV8(
          resolved.draft.gridEffects,
          enabledSymbolIds,
          dimensions,
          layout,
        );
        if (ge.untilNoWin && !isPayOnceWinRules(validatedModeWinRules)) {
          throw new Error(
            "Until no win cascades require Pay once per symbol Win Rules.",
          );
        }
        if (
          anteModeIds.has(modeId) &&
          resolved.draft.gridEffects &&
          (hasLockActions(resolved.draft.gridEffects) ||
            hasFeatureScopedHold(resolved.draft.gridEffects))
        ) {
          throw new Error(
            "Ante Bet mode cannot use feature-scoped holds or lock actions.",
          );
        }
      });
    }
    if (draft.holdSpin?.modeId === modeId) {
      const triggerId = draft.holdSpin.symbolId;
      withModeSectionError(modeId, "gridEffects", () => {
        const ge = resolved.draft.gridEffects;
        if (!ge) {
          throw new Error(
            "Hold & Spin requires Grid Effects with one lock action targeting its trigger symbol.",
          );
        }
        const totalLocks = ge.actions.filter(
          (action) => action.kind === "lock",
        ).length;
        const triggerLocks = ge.actions.filter(
          (action) =>
            action.kind === "lock" &&
            action.select.kind === "symbol" &&
            action.select.id === triggerId,
        ).length;
        if (totalLocks !== 1 || triggerLocks !== 1) {
          throw new Error(
            `Hold & Spin requires exactly one Lock action targeting its trigger symbol “${triggerId}”.`,
          );
        }
      });
    }
  }

  return normalized;
}
