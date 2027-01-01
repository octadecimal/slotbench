import {
  conversionSpins,
  conversionStageMarkers,
  conversionStageSpins,
  conversionTriggerMarkers,
} from "../../round-contract/composed";
import type { StepOn, TriggerTiming } from "../../round-contract/composed";
import { freeSpinsFields } from "../../round-contract/free-spins";
import type { GridEffectsConfigV8 } from "../../round-contract/grid-effects";
import { formatAmount } from "../../round-player/frame";
import { pluralizeSymbol } from "../../model/symbol-label";
import type {
  DraftFreeSpinsConfig,
  DraftHoldSpinConfig,
  LinesDraft,
} from "../../model/lines-draft";

export const views = ["Flow", "Rules", "Test"] as const;
export type FeatureView = (typeof views)[number];
export type FeaturePart =
  | "entry"
  | "feature"
  | "credit"
  | "retrigger"
  | "exit"
  | "base"
  | "hs-entry"
  | "hs-feature"
  | "hs-credit"
  | "hs-exit";
export type NumericField = keyof typeof freeSpinsFields;
export type Edit = (
  label: string,
  change: (current: LinesDraft) => unknown,
) => void;

export const entryThresholdPresets = [3, 4, 5] as const;
export const initialSpinsPresets = [2, 5, 10, 15] as const;
export const retriggerThresholdPresets = [3, 4, 5] as const;
export const retriggerSpinsPresets = [1, 3, 5, 10] as const;
export const multiplierIncrementPresets = [1, 2, 3] as const;
export const initialMultiplierPresets = [1, 2, 3, 5] as const;
export const holdSpinThresholdPresets = [3, 4, 5, 6] as const;
export const holdSpinSpinsPresets = [2, 3, 5] as const;
export const fullGridBonusPresets: readonly (string | undefined)[] = [
  undefined,
  "25000000",
  "50000000",
  "100000000",
  "250000000",
];

export const flowConnectorPath =
  "M200 78V157 M200 217V332 M88 187H38Q21 187 21 204V243 M21 274V286H200 M312 187H365Q380 187 380 204V240 M380 272V286H200";

export const partLabels: Record<FeaturePart, string> = {
  entry: "Entry trigger",
  feature: "Free Spins",
  credit: "Win multiplier",
  retrigger: "Retrigger",
  exit: "Round end",
  base: "Base game",
  "hs-entry": "Hold & Spin entry",
  "hs-feature": "Hold & Spin",
  "hs-credit": "Bonus & multiplier",
  "hs-exit": "Hold & Spin settlement",
};

export const ruleSequence: readonly (
  "entry" | "feature" | "credit" | "retrigger" | "exit"
)[] = ["entry", "feature", "credit", "retrigger", "exit"];

export const holdSpinRuleSequence: readonly (
  "hs-entry" | "hs-feature" | "hs-credit" | "hs-exit"
)[] = ["hs-entry", "hs-feature", "hs-credit", "hs-exit"];

export function orderedSiblingKinds(
  freeSpins: DraftFreeSpinsConfig,
  holdSpin: DraftHoldSpinConfig,
): readonly ("free-spins" | "hold-spin")[] {
  const fsPriority = freeSpins.priority ?? 0;
  const hsPriority = holdSpin.priority;
  if (hsPriority > fsPriority) return ["hold-spin", "free-spins"];
  if (fsPriority > hsPriority) return ["free-spins", "hold-spin"];
  return freeSpins.modeId < holdSpin.modeId
    ? ["free-spins", "hold-spin"]
    : ["hold-spin", "free-spins"];
}

export const timingOptions: readonly {
  readonly value: TriggerTiming;
  readonly label: string;
}[] = [
  { value: "initial", label: "Initial" },
  { value: "settled", label: "Settled" },
  { value: "accumulated", label: "Accumulated" },
];

export const stepOnOptions: readonly {
  readonly value: StepOn;
  readonly label: string;
}[] = [
  { value: "spin", label: "Each spin" },
  { value: "cascade", label: "Each cascade" },
];

export function summarizeGridEffects(
  config: GridEffectsConfigV8 | undefined,
): string {
  if (!config) return "Off";
  const repeatText =
    config.repeat === "cascade"
      ? config.untilNoWin
        ? `Cascade until no win · max ${config.limit}`
        : `Cascade · up to ${config.limit}`
      : config.repeat === "respin"
        ? `Respin · up to ${config.limit}`
        : "Actions only";
  const actionCount = config.actions.length;
  const lockCount = config.actions.filter((a) => a.kind === "lock").length;
  const stickyCount = config.actions.filter(
    (a) => a.kind === "hold" && a.scope === "feature",
  ).length;
  const parts = [repeatText];
  if (config.cascadeMultipliers) {
    parts.push(
      config.cascadeMultipliers.map((step) => `×${String(step)}`).join(" "),
    );
  }
  if (config.actions.some((action) => action.marker !== undefined)) {
    parts.push("Marker collect");
  }
  if (lockCount > 0) {
    parts.push("Lock coins");
  } else if (stickyCount > 0) {
    parts.push("Sticky holds");
  } else if (actionCount > 0) {
    parts.push(`${actionCount} ${actionCount === 1 ? "action" : "actions"}`);
  }
  return parts.join(" · ");
}

export function holdSpinRuleDescription(
  part: "hs-entry" | "hs-feature" | "hs-credit" | "hs-exit",
  config: DraftHoldSpinConfig,
  symbolName: string,
): string {
  const plural = pluralizeSymbol(symbolName, config.entryThreshold);
  const spinWord = config.initialSpins === 1 ? "respin" : "respins";
  const timing = config.timing ?? "initial";
  const stepOn = config.stepOn ?? "spin";
  switch (part) {
    case "hs-entry": {
      const when =
        timing === "settled"
          ? "On the settled paid grid"
          : timing === "accumulated"
            ? "Accumulated across the paid spin"
            : "After the paid spin";
      return `${when}, ${config.entryThreshold} or more ${plural} enter Hold & Spin with ${config.initialSpins} resetting ${spinWord}.`;
    }
    case "hs-feature":
      return `${
        config.carryTriggerHolds
          ? `Carry triggering ${plural} onto the board as locked coins.`
          : "Start on a fresh Hold & Spin board."
      } Every newly locked ${symbolName} resets spins remaining to ${config.initialSpins}.`;
    case "hs-credit": {
      const bonusPart = config.fullGridBonus
        ? `Full-grid bonus +${formatAmount(BigInt(config.fullGridBonus))}.`
        : "No full-grid bonus.";
      const multPart =
        config.multiplierIncrement > 0
          ? `Multiplier starts at ${config.initialMultiplier}× (+${config.multiplierIncrement}×/${stepOn})${config.multiplyCoins ? ", applied to locked coins" : ""}.`
          : config.initialMultiplier > 1
            ? `Fixed ${config.initialMultiplier}× multiplier${config.multiplyCoins ? " on wins and coins" : ""}.`
            : "1× multiplier.";
      return `${bonusPart} ${multPart}`;
    }
    case "hs-exit":
      return "Finish when respins reach 0 or every active cell is locked, then credit final spin wins, optional full-grid bonus, and all locked coins in column-row order.";
  }
}

export function ruleDescription(
  part: "entry" | "feature" | "credit" | "retrigger" | "exit",
  config: DraftFreeSpinsConfig,
  symbolName: string,
  hasFeatureWeights: boolean,
): string {
  const entryPlural = pluralizeSymbol(symbolName, config.entryThreshold);
  const retriggerPlural = pluralizeSymbol(
    symbolName,
    config.retriggerThreshold,
  );
  const initialSpinWord = config.initialSpins === 1 ? "spin" : "spins";
  const extraSpinWord = config.retriggerSpins === 1 ? "spin" : "spins";
  const timing = config.timing ?? "initial";
  const stepOn = config.stepOn ?? "spin";
  if (config.conversion) {
    switch (part) {
      case "entry":
        return `After the paid spin, ${conversionTriggerMarkers} or more ${pluralizeSymbol(symbolName, 2)} enter Free Spins with ${conversionSpins} spins.`;
      case "feature":
        return hasFeatureWeights
          ? "Play each free spin with Feature cell weights."
          : "Play each free spin with its own reels and paytable.";
      case "credit":
        return "Turn every unlocked source into the destination, then pay the converted grid at 1×.";
      case "retrigger":
        return `Every ${conversionStageMarkers} ${pluralizeSymbol(symbolName, conversionStageMarkers)} unlock the next of four symbols and add ${conversionStageSpins} spins.`;
      case "exit":
        return "Finish when no spins remain. Marker progress starts again with the next round.";
    }
  }
  switch (part) {
    case "entry": {
      const when =
        timing === "settled"
          ? "On the settled paid grid"
          : timing === "accumulated"
            ? "Accumulated across the paid spin"
            : "After the paid spin";
      return `${when}, ${config.entryThreshold} or more ${entryPlural} award ${config.initialSpins} free ${initialSpinWord}.`;
    }
    case "feature":
      return `Start at ${config.initialMultiplier}×. ${
        hasFeatureWeights
          ? "Use feature cell weights with the base line set and paytable."
          : "Use the base reels, line set and paytable."
      } Each free spin uses one remaining spin.`;
    case "credit":
      return config.multiplierIncrement > 0
        ? stepOn === "cascade"
          ? `After each cascade, increase the multiplier by +${config.multiplierIncrement}×${config.resetPerSpin ? " (resets each spin)" : ""}.`
          : `After each free spin, increase the next multiplier by +${config.multiplierIncrement}×.`
        : `All free spin awards pay at ${config.initialMultiplier}×.`;
    case "retrigger":
      return `On ${config.retriggerThreshold}+ ${retriggerPlural}, add ${config.retriggerSpins} ${extraSpinWord} to the remaining counter.`;
    case "exit":
      return "After checking for extra spins, finish when the counter reaches zero.";
  }
}
