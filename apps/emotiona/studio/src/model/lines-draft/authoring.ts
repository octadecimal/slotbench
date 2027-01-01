import {
  composedEvaluatorVersion,
  conversionTriggerMarkers,
  sortFeatures,
} from "../../round-contract/composed";
import type { FeatureConfig, WagerMode } from "../../round-contract/composed";
import { independentEvaluatorVersion } from "../../round-contract/independent";
import {
  topologyEvaluatorVersion,
  usesTopology,
} from "../../round-contract/topology";
import {
  classicWinRules,
  hasPayOnceWinRules,
  winRulesVersion,
} from "../../round-contract/win-rules";
import { draftDimensions, isDefaultDimensions } from "../grid-dimensions";
import { cellWeightRowsForSymbols, linesMode } from "../mode-overrides";
import type { ModeOverride } from "../mode-overrides";
import { cellWeightRows } from "../reel-source";
import { activeWagerMode } from "../wager-modes";
import type { DraftWagerMode } from "../wager-modes";
import {
  activeLines,
  hasTopologyRuleKinds,
  splitWinRulesLayout,
} from "./decode-game";
import type {
  DraftFreeSpinsConfig,
  DraftHoldSpinConfig,
  LinesDraft,
  LinesSymbol,
} from "./types";

export function freeSpinsFeatureConfig(
  freeSpins: DraftFreeSpinsConfig,
  fromModeId: string = linesMode.id,
  entryThresholdOverride?: number,
): FeatureConfig {
  if (freeSpins.conversion) {
    return {
      modeId: freeSpins.modeId,
      priority: freeSpins.priority ?? 0,
      trigger: {
        symbolId: freeSpins.symbolId,
        from: [fromModeId],
        entryThreshold: conversionTriggerMarkers,
        timing: "initial",
      },
      behavior: { kind: "symbol-conversion", ...freeSpins.conversion },
    };
  }
  const stepOn = freeSpins.stepOn ?? "spin";
  const resetPerSpin =
    stepOn === "cascade" ? Boolean(freeSpins.resetPerSpin) : false;
  return {
    modeId: freeSpins.modeId,
    priority: freeSpins.priority ?? 0,
    trigger: {
      symbolId: freeSpins.symbolId,
      from: [fromModeId],
      entryThreshold: entryThresholdOverride ?? freeSpins.entryThreshold,
      timing: freeSpins.timing ?? "initial",
    },
    behavior: {
      kind: "additive",
      initialSpins: freeSpins.initialSpins,
      retriggerThreshold: freeSpins.retriggerThreshold,
      retriggerSpins: freeSpins.retriggerSpins,
      multiplier: {
        initial: freeSpins.initialMultiplier,
        increment: freeSpins.multiplierIncrement,
        stepOn,
        resetPerSpin,
        multiplyCoins: Boolean(freeSpins.multiplyCoins),
      },
    },
  };
}

export function holdSpinFeatureConfig(
  holdSpin: DraftHoldSpinConfig,
  fromModeId: string = linesMode.id,
  entryThresholdOverride?: number,
): FeatureConfig {
  const stepOn = holdSpin.stepOn ?? "spin";
  const resetPerSpin =
    stepOn === "cascade" ? Boolean(holdSpin.resetPerSpin) : false;
  return {
    modeId: holdSpin.modeId,
    priority: holdSpin.priority,
    trigger: {
      symbolId: holdSpin.symbolId,
      from: [fromModeId],
      entryThreshold: entryThresholdOverride ?? holdSpin.entryThreshold,
      timing: holdSpin.timing ?? "initial",
    },
    behavior: {
      kind: "reset",
      initialSpins: holdSpin.initialSpins,
      carryTriggerHolds: holdSpin.carryTriggerHolds,
      ...(holdSpin.fullGridBonus !== undefined && {
        fullGridBonus: holdSpin.fullGridBonus,
      }),
      multiplier: {
        initial: holdSpin.initialMultiplier,
        increment: holdSpin.multiplierIncrement,
        stepOn,
        resetPerSpin,
        multiplyCoins: Boolean(holdSpin.multiplyCoins),
      },
    },
  };
}

function serializeFeatureMode(
  modeId: string,
  symbols: readonly LinesSymbol[],
  override: ModeOverride | undefined,
) {
  const mode: Record<string, unknown> = {
    id: modeId,
    parent: linesMode.id,
  };
  if (override?.reels) {
    if (override.reels.source === "independent") {
      mode.independentWeights = cellWeightRowsForSymbols(
        symbols,
        override.reels.cellWeights,
      ).filter(([, weight]) => weight > 0);
    } else {
      mode.strips = override.reels.strips;
    }
  }
  if (override?.lines !== undefined) {
    mode.lines = activeLines(override.lines).map(({ id, rows }) => ({
      id,
      rows,
    }));
  }
  if (override?.paytable !== undefined) {
    mode.awards = override.paytable.awards.map(
      ({ symbolId, count, multiplier }) => ({
        symbolId,
        count,
        amount: [multiplier],
        quantize: "exact",
      }),
    );
  }
  if (override?.winRules !== undefined) {
    mode.winRules = override.winRules;
  }
  if (override?.gridEffects !== undefined) {
    mode.gridEffects = override.gridEffects;
  }
  return mode;
}

export function linesAuthoringJson(
  {
    winRules,
    ...draft
  }: Omit<LinesDraft, "winRules"> & { readonly winRules?: unknown },
  wagerModeId?: string,
) {
  const { freeSpins, holdSpin, gridEffects, modeOverrides } = draft;
  const independent = draft.source === "independent";
  if (
    gridEffects?.reelShift &&
    (independent ||
      freeSpins ||
      holdSpin ||
      draft.wagerModes?.some(({ enabled }) => enabled))
  ) {
    throw new Error(
      "Reel shift requires ordinary-stake cyclic base play without features.",
    );
  }
  if (
    gridEffects?.symbolDrops &&
    (independent ||
      freeSpins ||
      holdSpin ||
      draft.wagerModes?.some(({ enabled }) => enabled))
  ) {
    throw new Error(
      "Symbol drops requires ordinary-stake cyclic base play without features.",
    );
  }
  const enabledSymbolIds = draft.symbols
    .filter(({ enabled }) => enabled)
    .map(({ id }) => id);
  const baseMode = {
    id: linesMode.id,
    symbols: enabledSymbolIds,
    ...(independent
      ? {
          independentWeights: cellWeightRows(draft).filter(
            ([, weight]) => weight > 0,
          ),
        }
      : { strips: draft.strips }),
    lines: activeLines(draft.lines).map(({ id, rows }) => ({ id, rows })),
    awards: draft.awards.map(({ symbolId, count, multiplier }) => ({
      symbolId,
      count,
      amount: [multiplier],
      quantize: "exact",
    })),
  };

  let selectedWager: DraftWagerMode | undefined;
  if (wagerModeId !== undefined) {
    if (wagerModeId !== "" && wagerModeId !== linesMode.id) {
      selectedWager = activeWagerMode(draft, wagerModeId);
      if (!selectedWager) {
        throw new Error(`Unknown or disabled wager mode “${wagerModeId}”.`);
      }
    }
  } else {
    selectedWager = activeWagerMode(draft);
  }

  const dimensions = draftDimensions(draft);
  const nonDefaultDimensions = !isDefaultDimensions(dimensions);

  // Cut over to Evaluator 8 for alternate wager modes, non-5×3 grids, active
  // features or gridEffects, or base-only 5×3 topology rules (ways/pattern/cluster)
  // with layout omitted. Untouched 5×3 classics and existing 5×3 v6 fixtures
  // with explicit layout stay on fast single-spin evaluators (1, 3, 4, 6).
  const useComposed =
    selectedWager !== undefined ||
    nonDefaultDimensions ||
    freeSpins !== undefined ||
    holdSpin !== undefined ||
    gridEffects !== undefined ||
    hasPayOnceWinRules(winRules) ||
    (hasTopologyRuleKinds(winRules) && !usesTopology(winRules));
  if (useComposed) {
    const split = splitWinRulesLayout(winRules, dimensions);
    if (selectedWager?.kind === "buy-bonus") {
      const targetFeatureId = selectedWager.featureModeId;
      const boughtFeature: FeatureConfig | undefined =
        freeSpins?.modeId === targetFeatureId
          ? freeSpinsFeatureConfig(freeSpins)
          : holdSpin?.modeId === targetFeatureId
            ? holdSpinFeatureConfig(holdSpin)
            : undefined;
      if (!boughtFeature) {
        throw new Error(
          `Buy Bonus references disabled feature mode “${targetFeatureId}”.`,
        );
      }
      const wagerModeWire: WagerMode = {
        kind: "buy-bonus",
        id: selectedWager.id,
        cost: selectedWager.cost,
        featureModeId: selectedWager.featureModeId,
      };
      return JSON.stringify({
        version: 1,
        evaluatorVersion: composedEvaluatorVersion,
        streamVersion: 1,
        id: "orchard-lines",
        modeId: linesMode.id,
        dimensions,
        ...(split.layout !== undefined && { layout: split.layout }),
        winRules: split.winRules ?? classicWinRules,
        ...(gridEffects !== undefined && { gridEffects }),
        features: [boughtFeature],
        wagerMode: wagerModeWire,
        ...(draft.maximumReturnPolicy !== undefined && {
          maximumReturnPolicy: draft.maximumReturnPolicy,
        }),
        modes: [
          baseMode,
          serializeFeatureMode(
            targetFeatureId,
            draft.symbols,
            modeOverrides?.[targetFeatureId],
          ),
        ],
      });
    }

    if (selectedWager?.kind === "ante-bet") {
      const triggerFrom = selectedWager.id;
      const overrides = selectedWager.triggerOverrides;
      const rawFeatures: FeatureConfig[] = [];
      if (freeSpins) {
        rawFeatures.push(
          freeSpinsFeatureConfig(
            freeSpins,
            triggerFrom,
            overrides?.[freeSpins.modeId],
          ),
        );
      }
      if (holdSpin) {
        rawFeatures.push(
          holdSpinFeatureConfig(
            holdSpin,
            triggerFrom,
            overrides?.[holdSpin.modeId],
          ),
        );
      }
      const features = sortFeatures(rawFeatures);
      const modes: Record<string, unknown>[] = [
        baseMode,
        serializeFeatureMode(
          selectedWager.id,
          draft.symbols,
          modeOverrides?.[selectedWager.id],
        ),
      ];
      if (freeSpins) {
        modes.push(
          serializeFeatureMode(
            freeSpins.modeId,
            draft.symbols,
            modeOverrides?.[freeSpins.modeId],
          ),
        );
      }
      if (holdSpin) {
        modes.push(
          serializeFeatureMode(
            holdSpin.modeId,
            draft.symbols,
            modeOverrides?.[holdSpin.modeId],
          ),
        );
      }
      const wagerModeWire: WagerMode = {
        kind: "ante-bet",
        id: selectedWager.id,
        cost: selectedWager.cost,
      };
      return JSON.stringify({
        version: 1,
        evaluatorVersion: composedEvaluatorVersion,
        streamVersion: 1,
        id: "orchard-lines",
        modeId: selectedWager.id,
        dimensions,
        ...(split.layout !== undefined && { layout: split.layout }),
        winRules: split.winRules ?? classicWinRules,
        ...(gridEffects !== undefined && { gridEffects }),
        features,
        wagerMode: wagerModeWire,
        ...(draft.maximumReturnPolicy !== undefined && {
          maximumReturnPolicy: draft.maximumReturnPolicy,
        }),
        modes,
      });
    }

    const rawFeatures: FeatureConfig[] = [];
    if (freeSpins) rawFeatures.push(freeSpinsFeatureConfig(freeSpins));
    if (holdSpin) rawFeatures.push(holdSpinFeatureConfig(holdSpin));
    const features = sortFeatures(rawFeatures);
    const modes: Record<string, unknown>[] = [baseMode];
    if (freeSpins) {
      modes.push(
        serializeFeatureMode(
          freeSpins.modeId,
          draft.symbols,
          modeOverrides?.[freeSpins.modeId],
        ),
      );
    }
    if (holdSpin) {
      modes.push(
        serializeFeatureMode(
          holdSpin.modeId,
          draft.symbols,
          modeOverrides?.[holdSpin.modeId],
        ),
      );
    }
    return JSON.stringify({
      version: 1,
      evaluatorVersion: composedEvaluatorVersion,
      streamVersion: 1,
      id: "orchard-lines",
      modeId: linesMode.id,
      dimensions,
      ...(split.layout !== undefined && { layout: split.layout }),
      winRules: split.winRules ?? classicWinRules,
      ...(gridEffects !== undefined && { gridEffects }),
      features,
      ...(draft.maximumReturnPolicy !== undefined && {
        maximumReturnPolicy: draft.maximumReturnPolicy,
      }),
      modes,
    });
  }

  const sourceVersion = independent ? independentEvaluatorVersion : 1;
  return JSON.stringify({
    version: 1,
    evaluatorVersion:
      winRules === undefined
        ? sourceVersion
        : usesTopology(winRules)
          ? topologyEvaluatorVersion
          : winRulesVersion,
    winRules,
    maximumReturnPolicy: draft.maximumReturnPolicy,
    streamVersion: 1,
    id: "orchard-lines",
    modeId: linesMode.id,
    modes: [baseMode],
  });
}
