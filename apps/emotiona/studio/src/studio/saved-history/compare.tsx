import {
  activeLines,
  decodeLinesDraft,
  draftDimensions,
  sameDimensions,
  withoutFreeSpins,
  withoutGridEffects,
  withoutHoldSpin,
} from "../../model/lines-draft";
import type { LinesDraft } from "../../model/lines-draft";
import { cleanupOrphanedWagerModes } from "../../model/wager-modes";
import { activeCells, isActive } from "../../round-contract/topology";

export const groups = [
  { label: "Symbol labels and icons", key: "presentation" },
  { label: "Paths", key: "lines" },
  { label: "Paytable and win rules", key: "payouts" },
  { label: "Free Spins", key: "features" },
  { label: "Target mix", key: "targets" },
] as const;
export type Group = (typeof groups)[number]["key"];

export function parts(draft: LinesDraft) {
  return {
    presentation: {
      symbols: draft.symbols.map(({ id, name, icon, color, artwork }) => ({
        id,
        name,
        icon,
        color,
        artwork,
      })),
      themeKit: draft.themeKit,
    },
    lines: draft.lines,
    payouts: {
      awards: draft.awards,
      paytable: draft.paytable,
      winRules: draft.winRules,
      autoFreeSpinsWinRules: draft.autoFreeSpinsWinRules,
      autoHoldSpinWinRules: draft.autoHoldSpinWinRules,
      autoGridEffectsWinRules: draft.autoGridEffectsWinRules,
    },
    features: {
      freeSpins: draft.freeSpins,
      holdSpin: draft.holdSpin,
      gridEffects: draft.gridEffects,
      modeOverrides: draft.modeOverrides,
      wagerModes: draft.wagerModes,
      activeWagerModeId: draft.activeWagerModeId,
    },
    targets: {
      targets: draft.targets,
      wagerTargets: draft.wagerTargets,
    },
  };
}

export function adoptRevisionParts(
  current: LinesDraft,
  source: LinesDraft,
  choices: readonly Group[],
) {
  return adopt(current, source, choices);
}

export function adopt(
  current: LinesDraft,
  source: LinesDraft,
  choices: readonly Group[],
) {
  const adopted = parts(source);
  if (
    choices.includes("presentation") &&
    (current.symbols.length !== source.symbols.length ||
      current.symbols.some(
        (symbol) => !source.symbols.some(({ id }) => id === symbol.id),
      ))
  )
    throw new Error(
      "The symbol IDs differ. Fork the revision to keep its symbols.",
    );
  const adoptLines = choices.includes("lines");
  const adoptPayouts = choices.includes("payouts");
  const adoptFeatures = choices.includes("features");
  const currentDims = draftDimensions(current);
  const sourceDims = draftDimensions(source);
  if (
    (adoptLines || adoptPayouts || adoptFeatures) &&
    !sameDimensions(currentDims, sourceDims)
  )
    throw new Error(
      `This revision uses a ${sourceDims.reels}×${sourceDims.rows} grid, while the current draft is ${currentDims.reels}×${currentDims.rows}. Resize the current draft to ${sourceDims.reels}×${sourceDims.rows} first or fork the revision.`,
    );
  const effectiveLayout = adoptPayouts
    ? source.winRules?.layout
    : current.winRules?.layout;
  if (effectiveLayout && (adoptLines || adoptPayouts || adoptFeatures)) {
    const effectiveLines = adoptLines ? source.lines : current.lines;
    if (
      activeLines(effectiveLines).some(({ rows }) =>
        rows.some((row, reel) => !isActive(effectiveLayout, [reel, row])),
      )
    )
      throw new Error(
        "The selected revision parts conflict with this draft’s active-cell layout. Adjust the layout first or fork the revision.",
      );
    const effectiveActiveCells = activeCells(effectiveLayout).length;
    const effectiveFreeSpins = adoptFeatures
      ? source.freeSpins
      : current.freeSpins;
    const effectiveHoldSpin = adoptFeatures
      ? source.holdSpin
      : current.holdSpin;
    const effectiveWagerModes = adoptFeatures
      ? source.wagerModes
      : current.wagerModes;
    const anteOverrideTooHigh = (effectiveWagerModes ?? []).some(
      (mode) =>
        mode.kind === "ante-bet" &&
        Object.values(mode.triggerOverrides ?? {}).some(
          (threshold) => threshold > effectiveActiveCells,
        ),
    );
    if (
      (effectiveFreeSpins &&
        (effectiveFreeSpins.entryThreshold > effectiveActiveCells ||
          effectiveFreeSpins.retriggerThreshold > effectiveActiveCells)) ||
      (effectiveHoldSpin &&
        effectiveHoldSpin.entryThreshold > effectiveActiveCells) ||
      anteOverrideTooHigh
    )
      throw new Error(
        "The selected revision’s feature thresholds exceed the active-cell count of this layout. Adjust the layout first or fork the revision.",
      );
    const effectiveGridEffects = adoptFeatures
      ? source.gridEffects
      : current.gridEffects;
    if (
      effectiveGridEffects?.actions.some(
        (action) =>
          action.select.kind === "position" &&
          !isActive(effectiveLayout, [action.select.column, action.select.row]),
      )
    )
      throw new Error(
        "The selected revision’s Grid Effects target cells that are inactive in this layout. Adjust the layout first or fork the revision.",
      );
    if (
      current.reelWeights?.some(({ reel, rows }) =>
        rows.some(
          (row) =>
            row.maxVisible >
            (effectiveLayout.heights[reel] ?? currentDims.rows),
        ),
      )
    )
      throw new Error(
        "The selected revision’s layout conflicts with this draft’s per-reel arrangement limits. Adjust the layout first or fork the revision.",
      );
  }
  if (adoptPayouts && !adoptFeatures && current.freeSpins && !source.winRules)
    throw new Error(
      "This revision has no Win Rules. Also adopt Free Spins to remove the feature, or keep the current Paytable and win rules.",
    );
  if (adoptPayouts && !adoptFeatures && current.holdSpin && !source.winRules)
    throw new Error(
      "This revision has no Win Rules. Also adopt Features to remove Hold & Spin, or keep the current Paytable and win rules.",
    );
  if (adoptPayouts && !adoptFeatures && current.gridEffects && !source.winRules)
    throw new Error(
      "This revision has no Win Rules. Also adopt Grid Effects to remove the feature, or keep the current Paytable and win rules.",
    );
  if (
    adoptPayouts &&
    source.awards.some(
      (award) =>
        !current.symbols.some(
          (symbol) => symbol.enabled && symbol.id === award.symbolId,
        ),
    )
  )
    throw new Error(
      "Enable the symbols used by these awards before adopting the paytable.",
    );
  const freeSpinsBase =
    adoptFeatures && !source.freeSpins ? withoutFreeSpins(current) : current;
  const holdSpinBase =
    adoptFeatures && !source.holdSpin
      ? withoutHoldSpin(freeSpinsBase)
      : freeSpinsBase;
  const base =
    adoptFeatures && !source.gridEffects
      ? withoutGridEffects(holdSpinBase)
      : holdSpinBase;
  const payoutOwner = adoptPayouts ? source : current;
  const finalWildId = (adoptFeatures ? source.gridEffects : base.gridEffects)
    ?.roundCounter?.wildSymbolId;
  const autoRoundCounter =
    finalWildId !== undefined &&
    payoutOwner.autoRoundCounter !== undefined &&
    payoutOwner.gridEffects?.roundCounter?.wildSymbolId === finalWildId
      ? payoutOwner.autoRoundCounter
      : undefined;
  const candidate: Record<string, unknown> = {
    ...base,
    ...(adoptPayouts && {
      ...adopted.payouts,
      autoFreeSpinsWinRules: adoptFeatures
        ? source.autoFreeSpinsWinRules
        : undefined,
      autoHoldSpinWinRules: adoptFeatures
        ? source.autoHoldSpinWinRules
        : undefined,
      autoGridEffectsWinRules: adoptFeatures
        ? source.autoGridEffectsWinRules
        : undefined,
    }),
    ...(adoptFeatures && adopted.features),
    autoRoundCounter,
    ...(choices.includes("presentation") && {
      symbols: current.symbols.map((symbol) => ({
        ...symbol,
        ...adopted.presentation.symbols.find(({ id }) => id === symbol.id),
      })),
      themeKit: adopted.presentation.themeKit,
    }),
    ...(choices.includes("lines") && { lines: adopted.lines }),
    ...(choices.includes("targets") && {
      targets: adopted.targets.targets,
      wagerTargets: adopted.targets.wagerTargets,
    }),
  };
  return decodeLinesDraft(
    cleanupOrphanedWagerModes(candidate as unknown as LinesDraft),
  );
}
