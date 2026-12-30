import {
  baseWager,
  composedMathTag,
  maxWagerCost,
  readCanonicalComposedWagerMode,
  wagerModeCost,
  type WagerMode,
} from "../round-contract/composed";
export { wagerModeCost };
import { maxCellWeight } from "../round-contract/independent";
import { awardUnits } from "../round-contract/resolution-exact";
import type { LinesDraft } from "./lines-draft";
import {
  editModeSection,
  enabledFeatureModeIds,
  linesMode,
  overrideSection,
  revertAllSections,
} from "./mode-overrides";
import { countStops, maxReelLength, reelConstraints } from "./reel-constraints";
import { cellWeightRows } from "./reel-source";
import { stripSatisfiesReelWeight } from "./reel-weighting";
import { reelHeightFor } from "./grid-dimensions";

/**
 * UI visibility gate for Buy Bonus & Ante Bet authoring and mode switching.
 * Enabled in Slice 6 once Targets, Generate, Analyze, Playtest, RoundPlayer,
 * and Export are all wager-aware.
 */
const legacyBaseMathLengths: Readonly<Record<string, number>> = {
  "emotiona-lines-math": 10,
  "emotiona-win-rules-math": 4,
  "emotiona-free-spins-math": 5,
  "emotiona-grid-effects-math": 4,
};

export function extractSnapshotWagerMode(data: unknown): WagerMode | undefined {
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    throw new Error("Invalid generation snapshot");
  }
  const snapshot = (data as Record<string, unknown>).snapshot;
  let tuple: unknown = snapshot;
  if (Array.isArray(tuple) && tuple[0] === "emotiona-maximum-return-math") {
    if (tuple.length !== 3) {
      throw new Error("Invalid maximum return math snapshot");
    }
    tuple = tuple[1];
  }
  if (!Array.isArray(tuple) || typeof tuple[0] !== "string") {
    throw new Error("Invalid math snapshot");
  }
  if (tuple[0] === composedMathTag) {
    return readCanonicalComposedWagerMode(snapshot);
  }
  const expectedLength = legacyBaseMathLengths[tuple[0]];
  if (expectedLength !== undefined && tuple.length === expectedLength) {
    return undefined;
  }
  throw new Error(`Unrecognized math snapshot tag: ${tuple[0]}`);
}

export function readSnapshotWagerCost(data: unknown): bigint {
  const mode = extractSnapshotWagerMode(data);
  return mode ? wagerModeCost(mode) : baseWager;
}

export const WAGER_MODES_UI_ENABLED = true;

export const DEFAULT_ANTE_BET_ID = "ante-bet";

export const anteBetCostPresets = ["1250000", "1500000", "2000000"] as const;

export const buyBonusCostPresets = [
  "50000000",
  "80000000",
  "100000000",
  "150000000",
  "200000000",
] as const;

export interface DraftAnteBetMode {
  readonly id: string;
  readonly kind: "ante-bet";
  readonly label: string;
  readonly enabled: boolean;
  readonly cost: string;
  readonly triggerOverrides?: Readonly<Record<string, number>>;
}

export interface DraftBuyBonusMode {
  readonly id: string;
  readonly kind: "buy-bonus";
  readonly label: string;
  readonly enabled: boolean;
  readonly cost: string;
  readonly featureModeId: string;
}

export type DraftWagerMode = DraftAnteBetMode | DraftBuyBonusMode;

const emptyEnabledWagerModes: readonly DraftWagerMode[] = Object.freeze([]);
const enabledWagerModesCache = new WeakMap<
  readonly DraftWagerMode[],
  readonly DraftWagerMode[]
>();

/**
 * Referentially stable list of enabled alternate wager modes for
 * `useStudioSelector` subscriptions.
 */
export function enabledWagerModes(
  draft: Pick<LinesDraft, "wagerModes">,
): readonly DraftWagerMode[] {
  const list = draft.wagerModes;
  if (!list || list.length === 0) return emptyEnabledWagerModes;
  const cached = enabledWagerModesCache.get(list);
  if (cached) return cached;
  const enabled = list.filter((mode) => mode.enabled);
  const frozen =
    enabled.length === 0 ? emptyEnabledWagerModes : Object.freeze(enabled);
  enabledWagerModesCache.set(list, frozen);
  return frozen;
}

/**
 * Resolves the active alternate wager mode, returning `undefined` for the
 * standard `1×` Base mode.
 *
 * When `requestedModeId` is provided:
 * - `""` or `"base"` explicitly selects standard `1×` (`undefined`).
 * - Any other ID looks up an enabled alternate wager mode by ID.
 * When `requestedModeId` is omitted, uses `draft.activeWagerModeId`.
 */
export function activeWagerMode(
  draft: Pick<LinesDraft, "wagerModes" | "activeWagerModeId">,
  requestedModeId?: string,
): DraftWagerMode | undefined {
  const id =
    requestedModeId !== undefined ? requestedModeId : draft.activeWagerModeId;
  if (!id || id === linesMode.id) return undefined;
  return enabledWagerModes(draft).find((mode) => mode.id === id);
}

/**
 * Returns the exact wager cost in base-wager millionths (`1_000_000n` for
 * standard `1×` Base, or `BigInt(active.cost)` for an alternate wager mode).
 */
export function activeWagerMicros(
  draft: Pick<LinesDraft, "wagerModes" | "activeWagerModeId">,
  requestedModeId?: string,
): bigint {
  const active = activeWagerMode(draft, requestedModeId);
  return active ? BigInt(active.cost) : baseWager;
}

export function defaultAnteBetMode(): DraftAnteBetMode {
  return {
    id: DEFAULT_ANTE_BET_ID,
    kind: "ante-bet",
    label: "Ante Bet",
    enabled: true,
    cost: "1250000",
  };
}

export function defaultBuyBonusMode(
  featureModeId: string,
  label?: string,
): DraftBuyBonusMode {
  const resolvedLabel =
    label ??
    (featureModeId === "free-spins"
      ? "Buy Free Spins"
      : featureModeId === "hold-spin"
        ? "Buy Hold & Spin"
        : `Buy ${featureModeId}`);
  const defaultCost = featureModeId === "hold-spin" ? "80000000" : "100000000";
  return {
    id: `buy-${featureModeId}`,
    kind: "buy-bonus",
    label: resolvedLabel,
    enabled: true,
    cost: defaultCost,
    featureModeId,
  };
}

/**
 * Formats an exact base-wager millionths amount as a clean multiplier string
 * (e.g., `1250000` → `"1.25×"`, `100000000` → `"100×"`).
 */
export function formatWagerMultiple(costMicros: bigint | string): string {
  const micros =
    typeof costMicros === "string" ? BigInt(costMicros) : costMicros;
  const whole = micros / baseWager;
  const frac = micros % baseWager;
  if (frac === 0n) return `${whole.toString()}×`;
  const decimals = frac.toString().padStart(6, "0").replace(/0+$/u, "");
  return `${whole.toString()}.${decimals}×`;
}

function formatModeIdentifier(modeId: string): string {
  if (modeId === "free-spins") return "Free Spins";
  if (modeId === "hold-spin") return "Hold & Spin";
  if (modeId === DEFAULT_ANTE_BET_ID) return "Ante Bet";
  return modeId
    .split(/[-_]+/u)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

/**
 * Formats a canonical `WagerMode` into a human-readable name (e.g., `"Ante Bet"`,
 * `"Buy Free Spins"`, `"Buy Hold & Spin"`).
 */
export function formatWagerModeName(mode: WagerMode): string {
  if (mode.kind === "ante-bet") {
    return formatModeIdentifier(mode.id);
  }
  return `Buy ${formatModeIdentifier(mode.featureModeId)}`;
}

/**
 * Formats a canonical `WagerMode` with its exact cost multiple (e.g.,
 * `"1.25× Ante Bet"`, `"100× Buy Free Spins"`).
 */
export function formatWagerModeBadge(mode: WagerMode): string {
  return `${formatWagerMultiple(mode.cost)} ${formatWagerModeName(mode)}`;
}

/**
 * Formats a canonical `WagerMode` as `"<Name> · <Cost>"` (e.g.,
 * `"Buy Free Spins · 100×"`, `"Ante Bet · 1.25×"`).
 */
export function formatWagerModeTitle(mode: WagerMode): string {
  return `${formatWagerModeName(mode)} · ${formatWagerMultiple(mode.cost)}`;
}

/**
 * Parses a decimal multiplier input (e.g. `"1.25"`, `"100"`, `"1.5×"`) into an
 * exact base-wager millionths string within `[1×, 10000×]`, or returns `null`
 * if invalid.
 */
export function parseWagerMultipleToMicros(input: string): string | null {
  const trimmed = input.trim().replace(/[×x]$/iu, "").trim();
  if (!trimmed || !/^(?:\d+(?:\.\d{1,6})?|\.\d{1,6})$/u.test(trimmed)) {
    return null;
  }
  try {
    const micros = BigInt(awardUnits([trimmed], "exact"));
    if (micros < baseWager || micros > maxWagerCost) return null;
    return micros.toString();
  } catch {
    return null;
  }
}

/**
 * Returns the maximum achievable RTP ratio (`cap / cost`) for a given cap and
 * wager cost (both in millionths of base wager). For example, a `50×` cap on a
 * `100×` Buy Bonus yields `0.5` (`50%` max RTP).
 */
export function maxPossibleRtpRatio(
  capMicros: bigint,
  costMicros: bigint,
): number {
  if (costMicros <= 0n || capMicros <= 0n) return 0;
  return Number(capMicros) / Number(costMicros);
}

/**
 * Removes orphaned Buy Bonus modes and Ante Bet trigger overrides that
 * reference disabled/removed features, prunes stale `wagerTargets`, and falls
 * back `activeWagerModeId` to standard `1×` (`undefined`) when the active mode
 * is removed or disabled.
 */
export function cleanupOrphanedWagerModes(draft: LinesDraft): LinesDraft {
  const activeFeatureIds = new Set(enabledFeatureModeIds(draft));
  const rawModes = draft.wagerModes;
  let cleanedModes: DraftWagerMode[] | undefined;
  const removedAnteIds: string[] = [];

  if (rawModes !== undefined) {
    cleanedModes = [];
    for (const mode of rawModes) {
      if (mode.kind === "buy-bonus") {
        if (!activeFeatureIds.has(mode.featureModeId)) continue;
        cleanedModes.push(mode);
      } else {
        if (mode.triggerOverrides) {
          const keptEntries = Object.entries(mode.triggerOverrides).filter(
            ([featId]) => activeFeatureIds.has(featId),
          );
          if (keptEntries.length === 0) {
            cleanedModes.push({
              id: mode.id,
              kind: "ante-bet",
              label: mode.label,
              enabled: mode.enabled,
              cost: mode.cost,
            });
          } else if (
            keptEntries.length !== Object.keys(mode.triggerOverrides).length
          ) {
            cleanedModes.push({
              ...mode,
              triggerOverrides: Object.fromEntries(keptEntries),
            });
          } else {
            cleanedModes.push(mode);
          }
        } else {
          cleanedModes.push(mode);
        }
      }
    }
    const keptIds = new Set(cleanedModes.map((m) => m.id));
    for (const prev of rawModes) {
      if (prev.kind === "ante-bet" && !keptIds.has(prev.id)) {
        removedAnteIds.push(prev.id);
      }
    }
  }

  let nextDraft = draft;
  for (const anteId of removedAnteIds) {
    nextDraft = revertAllSections(nextDraft, anteId);
  }

  const remainingModes =
    cleanedModes && cleanedModes.length > 0 ? cleanedModes : undefined;
  const validModeIds = new Set((remainingModes ?? []).map((m) => m.id));
  const enabledIds = new Set(
    (remainingModes ?? []).filter((m) => m.enabled).map((m) => m.id),
  );

  let nextTargets = nextDraft.wagerTargets;
  if (nextTargets) {
    const keptTargets = Object.entries(nextTargets).filter(([id]) =>
      validModeIds.has(id),
    );
    nextTargets =
      keptTargets.length > 0 ? Object.fromEntries(keptTargets) : undefined;
  }

  const nextActiveId =
    nextDraft.activeWagerModeId && enabledIds.has(nextDraft.activeWagerModeId)
      ? nextDraft.activeWagerModeId
      : undefined;

  const result: { -readonly [K in keyof LinesDraft]?: LinesDraft[K] } = {
    ...nextDraft,
  };
  if (remainingModes) {
    result.wagerModes = remainingModes;
  } else {
    delete result.wagerModes;
  }
  if (nextTargets) {
    result.wagerTargets = nextTargets;
  } else {
    delete result.wagerTargets;
  }
  if (nextActiveId) {
    result.activeWagerModeId = nextActiveId;
  } else {
    delete result.activeWagerModeId;
  }
  return result as LinesDraft;
}

/**
 * One-click single-undoable helper that detaches Ante Bet's reels override (if
 * still inherited) and boosts feature trigger symbol frequency on every reel
 * (for cyclic strips) or in independent `cellWeights` without mutating Base.
 */
export function boostAnteTriggerReels(
  draft: LinesDraft,
  anteModeId: string,
): LinesDraft {
  const anteMode = draft.wagerModes?.find(
    (mode) => mode.id === anteModeId && mode.kind === "ante-bet",
  );
  if (!anteMode) {
    throw new Error(`Unknown Ante Bet mode “${anteModeId}”.`);
  }

  const enabledSymbolSet = new Set(
    draft.symbols.filter(({ enabled }) => enabled).map(({ id }) => id),
  );
  const triggerIds: string[] = [];
  if (draft.freeSpins && enabledSymbolSet.has(draft.freeSpins.symbolId)) {
    triggerIds.push(draft.freeSpins.symbolId);
  }
  if (
    draft.holdSpin &&
    enabledSymbolSet.has(draft.holdSpin.symbolId) &&
    !triggerIds.includes(draft.holdSpin.symbolId)
  ) {
    triggerIds.push(draft.holdSpin.symbolId);
  }
  if (triggerIds.length === 0) {
    throw new Error(
      "Enable Free Spins or Hold & Spin first to boost its trigger symbol.",
    );
  }

  const detached = overrideSection(draft, anteModeId, "reels");
  return editModeSection(detached, anteModeId, "reels", (modeDraft) => {
    if (modeDraft.source === "independent") {
      const triggerSet = new Set(triggerIds);
      const nextWeights = cellWeightRows(modeDraft).map(([id, weight]) => {
        if (!triggerSet.has(id)) return [id, weight] as const;
        const boosted = Math.min(
          maxCellWeight,
          Math.max(weight + 2, weight * 2),
        );
        return [id, boosted] as const;
      });
      return { ...modeDraft, cellWeights: nextWeights };
    }

    const triggerSet = new Set(triggerIds);
    const nextStrips = modeDraft.strips.map((originalStrip, reel) => {
      const strip = [...originalStrip];
      const constraint = reelConstraints(modeDraft, reel);
      const lockedSet = new Set(
        (modeDraft.lockedStops ?? [])
          .filter((lock) => lock.reel === reel)
          .map((lock) => lock.stop),
      );
      const countLockedSet = new Set(
        constraint.counts.map((lock) => lock.symbolId),
      );
      const maxLen = constraint.fixed ?? constraint.max ?? maxReelLength;
      const weightRows =
        modeDraft.reelWeights?.find((entry) => entry.reel === reel)?.rows ?? [];
      const reelHeight = reelHeightFor(modeDraft, reel);

      const stripValidForWeights = (candidate: readonly string[]) =>
        weightRows.every((row) =>
          stripSatisfiesReelWeight(candidate, row, reelHeight),
        );

      for (const triggerId of triggerIds) {
        if (countLockedSet.has(triggerId)) continue;
        let boosted = false;

        if (strip.length < maxLen) {
          // Prefer appending when lockedStops exist (preserves indices); otherwise
          // try an insertion spot away from existing trigger stops if needed.
          const appended = [...strip, triggerId];
          if (stripValidForWeights(appended)) {
            strip.push(triggerId);
            boosted = true;
          } else if (lockedSet.size === 0) {
            for (let idx = 0; idx <= strip.length; idx += 1) {
              const candidate = [
                ...strip.slice(0, idx),
                triggerId,
                ...strip.slice(idx),
              ];
              if (stripValidForWeights(candidate)) {
                strip.splice(idx, 0, triggerId);
                boosted = true;
                break;
              }
            }
          }
        }

        if (!boosted) {
          // Fixed length or weight-constrained append: replace an unlocked
          // non-trigger stop whose symbol still appears elsewhere on the reel.
          for (let idx = strip.length - 1; idx >= 0; idx -= 1) {
            if (lockedSet.has(idx)) continue;
            const currentId = strip[idx];
            if (
              !currentId ||
              triggerSet.has(currentId) ||
              countLockedSet.has(currentId) ||
              countStops(strip, currentId) <= 1
            ) {
              continue;
            }
            const candidate = [...strip];
            candidate[idx] = triggerId;
            if (stripValidForWeights(candidate)) {
              strip[idx] = triggerId;
              break;
            }
          }
        }
      }
      return strip;
    });

    return { ...modeDraft, strips: nextStrips };
  });
}

/**
 * Lists the names of other game modes sharing a feature when a Buy Bonus
 * optimization candidate edits shared feature-mode mechanics.
 */
export function sharedFeatureNoticeModes(
  draft: LinesDraft,
  buyMode: DraftBuyBonusMode,
): readonly string[] {
  const modes: string[] = ["Base (1×)"];
  for (const mode of enabledWagerModes(draft)) {
    if (mode.kind === "ante-bet") {
      modes.push(`${mode.label} (${formatWagerMultiple(mode.cost)})`);
    } else if (
      mode.kind === "buy-bonus" &&
      mode.id !== buyMode.id &&
      mode.featureModeId === buyMode.featureModeId
    ) {
      modes.push(`${mode.label} (${formatWagerMultiple(mode.cost)})`);
    }
  }
  return modes;
}
