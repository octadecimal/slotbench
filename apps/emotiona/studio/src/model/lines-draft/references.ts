import type { GridEffectsConfigV8 } from "../../round-contract/grid-effects";
import type { WinRules } from "../../round-contract/win-rules";
import {
  cellWeightRowsForSymbols,
  linesMode,
  modeLabel,
  revertAllSections,
} from "../mode-overrides";
import type { ModeOverride, ModeWinRules } from "../mode-overrides";
import { remapPayRules } from "../paytable-model";
import type { PaytableSettings } from "../paytable-model";
import { assertSymbolRemapCounts } from "../reel-constraints";
import { cellWeightRows } from "../reel-source";
import type { CellWeights } from "../reel-source";
import { cleanupOrphanedWagerModes } from "../wager-modes";
import { withModeSectionError } from "./decode-modes";
import { holdSpinModeId, weightRange } from "./types";
import type { LinesAward, LinesDraft, SymbolSetting } from "./types";

export function withoutFreeSpins(draft: LinesDraft): LinesDraft {
  const modeId = draft.freeSpins?.modeId ?? "free-spins";
  const cleaned = revertAllSections(draft, modeId);
  const next = { ...cleaned };
  if (next.autoFreeSpinsWinRules) {
    if (next.holdSpin) {
      next.autoHoldSpinWinRules = true;
    } else if (next.gridEffects) {
      next.autoGridEffectsWinRules = true;
    } else {
      delete next.winRules;
    }
  }
  delete next.autoFreeSpinsWinRules;
  delete next.freeSpins;
  return cleanupOrphanedWagerModes(next);
}

export function withoutHoldSpin(draft: LinesDraft): LinesDraft {
  const modeId = draft.holdSpin?.modeId ?? holdSpinModeId;
  const cleaned = revertAllSections(draft, modeId);
  const next = { ...cleaned };
  if (next.autoHoldSpinWinRules) {
    if (next.freeSpins) {
      next.autoFreeSpinsWinRules = true;
    } else if (next.gridEffects) {
      next.autoGridEffectsWinRules = true;
    } else {
      delete next.winRules;
    }
  }
  delete next.autoHoldSpinWinRules;
  delete next.holdSpin;
  if (next.freeSpins?.priority !== undefined) {
    const nextFreeSpins = { ...next.freeSpins };
    delete nextFreeSpins.priority;
    next.freeSpins = nextFreeSpins;
  }
  return cleanupOrphanedWagerModes(next);
}

export function withoutGridEffects(draft: LinesDraft): LinesDraft {
  const next = { ...draft };
  if (next.autoGridEffectsWinRules) {
    if (next.freeSpins) {
      next.autoFreeSpinsWinRules = true;
    } else if (next.holdSpin) {
      next.autoHoldSpinWinRules = true;
    } else {
      delete next.winRules;
    }
  }
  delete next.autoGridEffectsWinRules;
  delete next.autoRoundCounter;
  delete next.gridEffects;
  return next;
}

function winRulesReferencesSymbol(
  winRules: WinRules | ModeWinRules | undefined,
  id: string,
): boolean {
  if (!winRules) return false;
  return (
    winRules.wilds.some(
      (wild) => wild.symbolId === id || wild.excludes.includes(id),
    ) ||
    winRules.multipliers.some((multiplier) => multiplier.symbolId === id) ||
    winRules.rules.some((rule) => rule.symbols.includes(id))
  );
}

function gridEffectsReferencesSymbol(
  gridEffects: GridEffectsConfigV8 | null | undefined,
  id: string,
): boolean {
  if (!gridEffects) return false;
  return (
    (gridEffects.refill ?? []).some(([symbol]) => symbol === id) ||
    gridEffects.roundCounter?.markerSymbolId === id ||
    gridEffects.reelShift?.marker === id ||
    gridEffects.symbolDrops?.collector === id ||
    gridEffects.symbolDrops?.values.some(([symbol]) => symbol === id) ||
    gridEffects.roundCounter?.wildSymbolId === id ||
    gridEffects.actions.some(
      ({ select, marker }) =>
        marker === id || (select.kind === "symbol" && select.id === id),
    )
  );
}

export function symbolReferences(draft: LinesDraft, id: string) {
  const stops = draft.strips.map((strip) =>
    strip.flatMap((symbolId, index) => (symbolId === id ? [index + 1] : [])),
  );
  let stopCount = stops.reduce((sum, reel) => sum + reel.length, 0);
  const awards: LinesAward[] = draft.awards.filter(
    ({ symbolId }) => symbolId === id,
  );
  if (draft.modeOverrides) {
    for (const override of Object.values(draft.modeOverrides)) {
      if (override.reels) {
        for (const strip of override.reels.strips) {
          for (const symbolId of strip) {
            if (symbolId === id) stopCount += 1;
          }
        }
      }
      if (override.paytable) {
        for (const award of override.paytable.awards) {
          if (award.symbolId === id) awards.push(award);
        }
      }
    }
  }
  return {
    stops,
    awards,
    stopCount,
  };
}

export type SymbolRemovalCause =
  | "free-spins-trigger"
  | "free-spins-conversion"
  | "hold-spin-trigger"
  | "grid-effects"
  | "win-rules"
  | "locked-stops"
  | "locked-count"
  | "last-enabled"
  | "only-cell-weight";

/** Why a symbol cannot be disabled or deleted, whatever replaces it. */
export interface SymbolRemovalBlocker {
  readonly cause: SymbolRemovalCause;
  /** The base game, or the mode whose override holds the cause. */
  readonly modeId: string;
  /** The Game section that fixes it, when one does. */
  readonly section: "Features" | "Win Rules" | "Reels" | undefined;
  readonly message: string;
}

export function symbolRemovalBlocker(
  draft: LinesDraft,
  id: string,
): SymbolRemovalBlocker | undefined {
  const symbol = draft.symbols.find((item) => item.id === id);
  if (!symbol) return;
  const { name } = symbol;
  const tail = "before you disable or delete it.";
  const texts: Record<SymbolRemovalCause, string> = {
    "free-spins-trigger": `${name} starts Free Spins. Choose another trigger symbol ${tail}`,
    "free-spins-conversion": `${name} is part of the Free Spins symbol conversion. Choose another symbol ${tail}`,
    "hold-spin-trigger": `${name} starts Hold & Spin. Choose another trigger symbol ${tail}`,
    "grid-effects": `Grid effects uses ${name}. Remove it there ${tail}`,
    "win-rules": `A win rule uses ${name}. Remove it there ${tail}`,
    "locked-stops": `${name} is on locked reel stops. Unlock them ${tail}`,
    "locked-count": `${name} has a locked count on a reel. Unlock it ${tail}`,
    "last-enabled": `${name} is the only enabled symbol. Enable another symbol ${tail}`,
    "only-cell-weight": `${name} is the only symbol with a cell weight above 0. Give another symbol a weight ${tail}`,
  };
  const sections: Record<SymbolRemovalCause, SymbolRemovalBlocker["section"]> =
    {
      "free-spins-trigger": "Features",
      "free-spins-conversion": "Features",
      "hold-spin-trigger": "Features",
      "grid-effects": "Features",
      "win-rules": "Win Rules",
      "locked-stops": "Reels",
      "locked-count": "Reels",
      "last-enabled": undefined,
      "only-cell-weight": "Reels",
    };
  const blocker = (
    cause: SymbolRemovalCause,
    modeId: string = linesMode.id,
  ): SymbolRemovalBlocker => {
    let message = texts[cause];
    if (modeId !== linesMode.id) {
      if (cause === "win-rules")
        message = message.replace(/^A win rule/u, "a win rule");
      message = `In ${modeLabel(draft, modeId)}, ${message}`;
    }
    return { cause, modeId, section: sections[cause], message };
  };
  const locksStops = (
    stops: LinesDraft["lockedStops"],
    strips: LinesDraft["strips"],
  ) => stops?.some(({ reel, stop }) => strips[reel]?.[stop] === id);
  const locksCount = (constraints: LinesDraft["reelConstraints"]) =>
    constraints?.some(({ counts }) =>
      counts.some(({ symbolId }) => symbolId === id),
    );
  const overrides = Object.entries(draft.modeOverrides ?? {});

  if (draft.freeSpins?.symbolId === id) return blocker("free-spins-trigger");
  const conversion = draft.freeSpins?.conversion;
  if (conversion?.destination === id || conversion?.sources.includes(id))
    return blocker("free-spins-conversion");
  if (draft.holdSpin?.symbolId === id) return blocker("hold-spin-trigger");
  if (gridEffectsReferencesSymbol(draft.gridEffects, id))
    return blocker("grid-effects");
  if (winRulesReferencesSymbol(draft.winRules, id)) return blocker("win-rules");
  for (const [modeId, override] of overrides) {
    if (gridEffectsReferencesSymbol(override.gridEffects, id))
      return blocker("grid-effects", modeId);
    if (winRulesReferencesSymbol(override.winRules, id))
      return blocker("win-rules", modeId);
    if (!override.reels) continue;
    if (locksStops(override.reels.lockedStops, override.reels.strips))
      return blocker("locked-stops", modeId);
    if (locksCount(override.reels.reelConstraints))
      return blocker("locked-count", modeId);
  }
  if (locksStops(draft.lockedStops, draft.strips))
    return blocker("locked-stops");
  if (locksCount(draft.reelConstraints)) return blocker("locked-count");

  if (!symbol.enabled) return;
  if (!draft.symbols.some((item) => item.enabled && item.id !== id))
    return blocker("last-enabled");
  const onlyWeighted = (rows: CellWeights) => {
    const weighted = rows.filter(([, weight]) => weight > 0);
    return weighted.length === 1 && weighted[0]?.[0] === id;
  };
  if (draft.source === "independent" && onlyWeighted(cellWeightRows(draft)))
    return blocker("only-cell-weight");
  for (const [modeId, { reels }] of overrides) {
    if (
      reels?.source === "independent" &&
      onlyWeighted(cellWeightRowsForSymbols(draft.symbols, reels.cellWeights))
    )
      return blocker("only-cell-weight", modeId);
  }
  return;
}

export function changeSymbolParticipation(
  draft: LinesDraft,
  id: string,
  action: "disable" | "delete",
  replacement: string,
): LinesDraft {
  const blocker = symbolRemovalBlocker(draft, id);
  if (blocker) throw new Error(blocker.message);
  // The blocker has ruled out locks on this symbol. These are the replacement's.
  for (const [modeId, override] of Object.entries(draft.modeOverrides ?? {})) {
    const { reels } = override;
    if (!reels) continue;
    withModeSectionError(modeId, "reels", () =>
      assertSymbolRemapCounts(
        {
          symbols: draft.symbols,
          strips: reels.strips,
          ...(reels.reelConstraints !== undefined && {
            reelConstraints: reels.reelConstraints,
          }),
        },
        id,
        replacement,
      ),
    );
  }

  const { stopCount, awards } = symbolReferences(draft, id);
  assertSymbolRemapCounts(draft, id, replacement);

  const hasReplacement =
    replacement !== id &&
    draft.symbols.some((item) => item.id === replacement && item.enabled);
  if ((stopCount > 0 || awards.length > 0) && !hasReplacement)
    throw new Error(
      "Choose an enabled replacement for the reel stops and awards.",
    );

  const symbols = draft.symbols.flatMap((item) => {
    if (item.id !== id) return [item];
    return action === "disable" ? [{ ...item, enabled: false }] : [];
  });
  const sources = {
    cellWeights:
      draft.cellWeights?.filter(([symbolId]) => symbolId !== id) ?? [],
    reelWeights:
      draft.reelWeights?.map(({ reel, rows }) => ({
        reel,
        rows: rows.filter(({ symbolId }) => symbolId !== id),
      })) ?? [],
  };

  function remapAwardsAndPaytable(
    modeAwards: readonly LinesAward[],
    modePaytable: PaytableSettings | undefined,
  ) {
    const modeHits = modeAwards.filter(({ symbolId }) => symbolId === id);
    if (modeHits.length === 0) {
      return {
        awards: modeAwards,
        ...(modePaytable !== undefined && {
          paytable: remapPayRules(
            modePaytable,
            id,
            replacement,
            new Set(),
            action,
          ),
        }),
      };
    }
    const occupied = new Set(
      modeAwards
        .filter(({ symbolId }) => symbolId === replacement)
        .map(({ count }) => count),
    );
    const moved = new Set(
      modeHits
        .filter(({ count }) => !occupied.has(count))
        .map(({ count }) => count),
    );
    return {
      awards: modeAwards.flatMap((award) => {
        if (award.symbolId !== id) return [award];
        return occupied.has(award.count)
          ? []
          : [{ ...award, symbolId: replacement }];
      }),
      ...(modePaytable !== undefined && {
        paytable: remapPayRules(modePaytable, id, replacement, moved, action),
      }),
    };
  }

  let nextOverrides: Record<string, ModeOverride> | undefined;
  if (draft.modeOverrides) {
    nextOverrides = {};
    for (const [modeId, override] of Object.entries(draft.modeOverrides)) {
      const updatedOverride: {
        -readonly [K in keyof ModeOverride]?: ModeOverride[K];
      } = { ...override };
      if (override.reels) {
        updatedOverride.reels = {
          ...override.reels,
          strips: override.reels.strips.map((strip) =>
            strip.map((value) => (value === id ? replacement : value)),
          ),
          cellWeights:
            override.reels.cellWeights?.filter(
              ([symbolId]) => symbolId !== id,
            ) ?? [],
          reelWeights:
            override.reels.reelWeights?.map(({ reel, rows }) => ({
              reel,
              rows: rows.filter(({ symbolId }) => symbolId !== id),
            })) ?? [],
        };
      }
      if (override.paytable) {
        updatedOverride.paytable = remapAwardsAndPaytable(
          override.paytable.awards,
          override.paytable.paytable,
        );
      }
      nextOverrides[modeId] = updatedOverride;
    }
  }

  const basePay = remapAwardsAndPaytable(draft.awards, draft.paytable);
  return {
    ...draft,
    ...sources,
    symbols,
    strips: draft.strips.map((strip) =>
      strip.map((value) => (value === id ? replacement : value)),
    ),
    awards: basePay.awards,
    ...(basePay.paytable !== undefined && { paytable: basePay.paytable }),
    ...(nextOverrides !== undefined && { modeOverrides: nextOverrides }),
  };
}

export function autoSetting(
  value: number,
  range: typeof weightRange,
): SymbolSetting {
  return { ...range, value, policy: "Auto" };
}
