import type {
  GridDimensions,
  StepOn,
  TriggerTiming,
} from "../../round-contract/composed";
import type { FreeSpinsConfig } from "../../round-contract/free-spins";
import type { GridEffectsConfigV8 } from "../../round-contract/grid-effects";
import type { MaximumReturnPolicy } from "../../round-contract/maximum-return";
import type { WinRules } from "../../round-contract/win-rules";
import type { LinesAllocationInput } from "../lines-allocation";
import type { TargetDraft } from "../live-mix-display";
import type { ModeOverride } from "../mode-overrides";
import type { PaytableSettings } from "../paytable-model";
import type { ReelConstraints } from "../reel-constraints";
import type { CellWeights, ReelSource } from "../reel-source";
import type { ReelWeighting } from "../reel-weighting";
import type { SymbolArtworkRef, VisualThemeKit } from "../theme-kit";
import type { DraftWagerMode } from "../wager-modes";

export const tiers = ["Low", "Medium", "High", "Premium"] as const;

export const fitPolicies = ["Auto", "Locked", "Bounded", "Preferred"] as const;

type FitPolicy = (typeof fitPolicies)[number];

type Tier = (typeof tiers)[number];

export interface SymbolSetting {
  readonly value: number;
  readonly policy: FitPolicy;
  readonly min: number;
  readonly max: number;
}

export interface LinesSymbol {
  readonly id: string;
  readonly name: string;
  readonly icon: string;
  readonly color: string;
  readonly tier: Tier;
  readonly groups: readonly string[];
  readonly enabled: boolean;
  readonly weight: SymbolSetting;
  readonly clustering: SymbolSetting;
  /** Presentation only: never part of the authored math. */
  readonly artwork?: SymbolArtworkRef;
}

export interface LinesAward {
  readonly symbolId: string;
  readonly count: number;
  readonly multiplier: string;
}

export interface DraftLine {
  readonly id: string;
  readonly rows: readonly number[];
  readonly enabled?: boolean;
}

export const possibleLines = 3 ** 5;

export const maxDraftLines = 2 * possibleLines;

export const holdSpinModeId = "hold-spin";

/** Free Spins that turn whole symbol types into one destination symbol. */
export interface DraftSymbolConversion {
  readonly sources: readonly string[];
  readonly destination: string;
}

export interface DraftFreeSpinsConfig extends FreeSpinsConfig {
  /** Replaces the spin counts, retrigger and multiplier rules when set. */
  readonly conversion?: DraftSymbolConversion;
  readonly priority?: number;
  readonly timing?: TriggerTiming;
  readonly stepOn?: StepOn;
  readonly resetPerSpin?: boolean;
  readonly multiplyCoins?: boolean;
}

export interface DraftHoldSpinConfig {
  readonly modeId: string;
  readonly priority: number;
  readonly symbolId: string;
  readonly entryThreshold: number;
  readonly timing?: TriggerTiming;
  readonly initialSpins: number;
  readonly carryTriggerHolds: boolean;
  readonly fullGridBonus?: string;
  readonly initialMultiplier: number;
  readonly multiplierIncrement: number;
  readonly stepOn?: StepOn;
  readonly resetPerSpin?: boolean;
  readonly multiplyCoins?: boolean;
}

export interface RoundCounterAutoOwnership {
  readonly winRules?: true;
  readonly wildSymbolId?: string;
  readonly crossingPrize?: true;
}

export interface LinesDraft extends TargetDraft {
  readonly dimensions?: GridDimensions;
  readonly maximumReturnPolicy?: MaximumReturnPolicy;
  readonly symbols: readonly LinesSymbol[];
  readonly reelConstraints?: readonly ReelConstraints[];
  readonly strips: readonly (readonly string[])[];
  readonly lines: readonly DraftLine[];
  readonly awards: readonly LinesAward[];
  readonly paytable?: PaytableSettings;
  readonly winRules?: WinRules;
  readonly freeSpins?: DraftFreeSpinsConfig;
  readonly autoFreeSpinsWinRules?: true;
  readonly holdSpin?: DraftHoldSpinConfig;
  readonly autoHoldSpinWinRules?: true;
  readonly gridEffects?: GridEffectsConfigV8;
  readonly autoGridEffectsWinRules?: true;
  readonly autoRoundCounter?: RoundCounterAutoOwnership;
  readonly lockedStops?: readonly ReelStop[];
  readonly source?: ReelSource;
  readonly cellWeights?: CellWeights;
  readonly reelWeights?: readonly ReelWeighting[];
  readonly modeOverrides?: Readonly<Record<string, ModeOverride>>;
  readonly wagerModes?: readonly DraftWagerMode[];
  readonly activeWagerModeId?: string;
  readonly wagerTargets?: Readonly<Record<string, LinesAllocationInput>>;
  /** Presentation only: never part of the authored math. */
  readonly themeKit?: VisualThemeKit;
}

export interface ReelStop {
  readonly reel: number;
  readonly stop: number;
}

export const weightRange = { min: 1, max: 60 };

export const clusteringRange = { min: 0, max: 100 };

export const allowedDraftFreeSpinsKeys = new Set([
  "conversion",
  "modeId",
  "priority",
  "symbolId",
  "entryThreshold",
  "retriggerThreshold",
  "initialSpins",
  "retriggerSpins",
  "initialMultiplier",
  "multiplierIncrement",
  "timing",
  "stepOn",
  "resetPerSpin",
  "multiplyCoins",
]);

export const allowedDraftHoldSpinKeys = new Set([
  "modeId",
  "priority",
  "symbolId",
  "entryThreshold",
  "timing",
  "initialSpins",
  "carryTriggerHolds",
  "fullGridBonus",
  "initialMultiplier",
  "multiplierIncrement",
  "stepOn",
  "resetPerSpin",
  "multiplyCoins",
]);

export const maxU32 = 0xffff_ffff;

export const maxU64 = (1n << 64n) - 1n;

export const allowedReelsOverrideKeys = new Set([
  "source",
  "strips",
  "cellWeights",
  "reelWeights",
  "lockedStops",
  "reelConstraints",
]);

export const allowedPaytableOverrideKeys = new Set(["awards", "paytable"]);

export const allowedAnteBetKeys = new Set([
  "id",
  "kind",
  "label",
  "enabled",
  "cost",
  "triggerOverrides",
]);

export const allowedBuyBonusKeys = new Set([
  "id",
  "kind",
  "label",
  "enabled",
  "cost",
  "featureModeId",
]);
