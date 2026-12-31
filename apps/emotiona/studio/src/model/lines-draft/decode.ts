import {
  defaultDimensions,
  readDimensions,
} from "../../round-contract/composed";
import { readGridEffectsV8 } from "../../round-contract/grid-effects";
import { readMaximumReturnPolicy } from "../../round-contract/maximum-return";
import { resolveLinesMath } from "../../round-contract/resolution";
import { activeCells, readLayout } from "../../round-contract/topology";
import { classicWinRules } from "../../round-contract/win-rules";
import type { WinRules } from "../../round-contract/win-rules";
import { isDefaultDimensions } from "../grid-dimensions";
import { decodeMix } from "../live-mix-draft";
import { linesMode } from "../mode-overrides";
import { decodePaytable } from "../paytable-model";
import { decodeReelConstraints } from "../reel-constraints";
import {
  cellWeightRows,
  decodeCellWeights,
  decodeReelSource,
} from "../reel-source";
import { decodeReelWeights } from "../reel-weighting";
import { decodeThemeKit } from "../theme-kit";
import { linesAuthoringJson } from "./authoring";
import {
  decodeAwardsList,
  decodeLinesList,
  decodeLockedStops,
  decodeStrips,
  decodeSymbol,
  extractRawLayout,
  list,
  record,
  text,
} from "./decode-game";
import {
  decodeDraftFreeSpins,
  decodeDraftHoldSpin,
  decodeModeOverridesMap,
  decodeWagerModes,
  decodeWagerTargets,
  validateResolvedChildModes,
  withModeSectionError,
} from "./decode-modes";
import type { LinesDraft } from "./types";

export function decodeLinesDraft(input: unknown): LinesDraft {
  const wire = record(input);
  const dimensions =
    wire.dimensions === undefined
      ? defaultDimensions
      : readDimensions(wire.dimensions);
  const maximumReturnPolicy = readMaximumReturnPolicy(wire.maximumReturnPolicy);
  const symbols = list(wire.symbols, 128, decodeSymbol);
  if (new Set(symbols.map(({ id }) => id)).size !== symbols.length)
    throw new Error("Symbol IDs must be unique.");
  const enabled = new Set(
    symbols.filter((symbol) => symbol.enabled).map(({ id }) => id),
  );
  // Validate the stored strips even while another source supplies the odds.
  const strips = decodeStrips(wire.strips, enabled, dimensions.reels);
  const lines = decodeLinesList(wire.lines, dimensions);
  const awards = decodeAwardsList(wire.awards, dimensions.reels);
  const reelConstraints = decodeReelConstraints(wire.reelConstraints, {
    symbols,
    strips,
  });
  const rawLayout = extractRawLayout(wire.winRules);
  const parsedLayout =
    rawLayout === undefined ? undefined : readLayout(rawLayout, dimensions);
  const reelHeights = parsedLayout
    ? parsedLayout.heights
    : Array.from({ length: dimensions.reels }, () => dimensions.rows);
  const activeCellCount = parsedLayout
    ? activeCells(parsedLayout).length
    : dimensions.reels * dimensions.rows;
  const baseDraft: LinesDraft = {
    ...(!isDefaultDimensions(dimensions) && { dimensions }),
    symbols,
    strips,
    lines,
    awards,
    reelConstraints,
    source: decodeReelSource(wire.source),
    cellWeights: decodeCellWeights(wire.cellWeights, { symbols }),
    reelWeights: decodeReelWeights(
      wire.reelWeights,
      { symbols, strips },
      reelHeights,
    ),
    targets: decodeMix(wire.targets),
    ...(maximumReturnPolicy && { maximumReturnPolicy }),
  };
  if (
    baseDraft.source === "independent" &&
    !cellWeightRows(baseDraft).some(([, weight]) => weight > 0)
  )
    throw new Error("Enter at least one positive independent weight.");
  const freeSpins =
    wire.freeSpins === undefined
      ? undefined
      : decodeDraftFreeSpins(wire.freeSpins, activeCellCount);
  if (freeSpins && freeSpins.modeId !== "free-spins")
    throw new Error("Invalid Free Spins mode ID.");
  if (freeSpins) {
    if (wire.winRules === undefined)
      throw new Error(
        "Free Spins need Win Rules. Enable classic Win Rules or also adopt Paytable and win rules.",
      );
    if (!enabled.has(freeSpins.symbolId))
      throw new Error(
        "Enable the Free Spins trigger symbol in Symbols, or choose an enabled trigger in the source revision.",
      );
  }
  const holdSpin =
    wire.holdSpin === undefined
      ? undefined
      : decodeDraftHoldSpin(wire.holdSpin, activeCellCount);
  if (holdSpin) {
    if (wire.winRules === undefined)
      throw new Error(
        "Hold & Spin needs Win Rules. Enable classic Win Rules or also adopt Paytable and win rules.",
      );
    if (!enabled.has(holdSpin.symbolId))
      throw new Error(
        "Enable the Hold & Spin trigger symbol in Symbols, or choose an enabled trigger in the source revision.",
      );
  }
  if (wire.featureWeights !== undefined && !freeSpins)
    throw new Error("Enable Free Spins before overriding its distribution.");
  if (wire.gridEffects !== undefined && wire.winRules === undefined)
    throw new Error(
      "Grid Effects need Win Rules. Enable Win Rules or also adopt Paytable and win rules.",
    );

  const enabledSymbolIds = symbols
    .filter(({ enabled }) => enabled)
    .map(({ id }) => id);

  const decodedOverrides = decodeModeOverridesMap(
    wire.modeOverrides,
    baseDraft,
    enabled,
    enabledSymbolIds,
    dimensions,
    parsedLayout,
    reelHeights,
  );
  if (wire.featureWeights !== undefined && freeSpins) {
    if (decodedOverrides[freeSpins.modeId]?.reels !== undefined) {
      throw new Error(
        `[${freeSpins.modeId} · reels] Cannot specify both legacy featureWeights and modeOverrides reels.`,
      );
    }
    const featureWeights = withModeSectionError(
      freeSpins.modeId,
      "reels",
      () => {
        const decoded = decodeCellWeights(wire.featureWeights, { symbols });
        if (!decoded.some(([, weight]) => weight > 0))
          throw new Error("Enter at least one positive independent weight.");
        return decoded;
      },
    );
    decodedOverrides[freeSpins.modeId] = {
      ...decodedOverrides[freeSpins.modeId],
      reels: {
        source: "independent",
        strips,
        cellWeights: featureWeights,
        reelWeights: [],
        lockedStops: [],
        reelConstraints: [],
      },
    };
  }

  const gridEffects =
    wire.gridEffects === undefined
      ? undefined
      : withModeSectionError(linesMode.id, "gridEffects", () =>
          readGridEffectsV8(
            wire.gridEffects,
            enabledSymbolIds,
            dimensions,
            parsedLayout,
          ),
        );

  const wagerModes = decodeWagerModes(
    wire.wagerModes,
    freeSpins,
    holdSpin,
    activeCellCount,
  );
  let activeWagerModeId: string | undefined;
  if (
    wire.activeWagerModeId !== undefined &&
    wire.activeWagerModeId !== linesMode.id
  ) {
    const id = text(wire.activeWagerModeId, 64);
    const match = wagerModes?.find((mode) => mode.id === id && mode.enabled);
    if (!match) {
      throw new Error(
        `Active wager mode “${id}” must reference an enabled wager mode.`,
      );
    }
    activeWagerModeId = id;
  }
  const wagerTargets = decodeWagerTargets(wire.wagerTargets, wagerModes);

  const validatedOverrides = validateResolvedChildModes(
    {
      ...baseDraft,
      ...(freeSpins && { freeSpins }),
      ...(holdSpin && { holdSpin }),
      ...(gridEffects !== undefined && { gridEffects }),
      ...(wagerModes !== undefined && { wagerModes }),
      ...(Object.keys(decodedOverrides).length > 0 && {
        modeOverrides: decodedOverrides,
      }),
    },
    decodedOverrides,
    dimensions,
    parsedLayout,
    wire.winRules,
  );

  const hasOverrides = Object.keys(validatedOverrides).length > 0;
  const authoringDraft = {
    ...baseDraft,
    ...(freeSpins && { freeSpins }),
    ...(holdSpin && { holdSpin }),
    ...(gridEffects !== undefined && { gridEffects }),
    ...(hasOverrides && { modeOverrides: validatedOverrides }),
    ...(wagerModes !== undefined && { wagerModes }),
    ...(activeWagerModeId !== undefined && { activeWagerModeId }),
    winRules: wire.winRules,
  };
  const resolvedMath = resolveLinesMath(
    linesAuthoringJson(authoringDraft, linesMode.id),
  );
  for (const wagerMode of wagerModes ?? []) {
    if (wagerMode.enabled) {
      resolveLinesMath(linesAuthoringJson(authoringDraft, wagerMode.id));
    }
  }
  const resolvedWinRules: WinRules | undefined =
    wire.winRules === undefined
      ? undefined
      : resolvedMath.composed
        ? {
            ...resolvedMath.composed.base.winRules,
            ...(resolvedMath.composed.layout !== undefined && {
              layout: resolvedMath.composed.layout,
            }),
          }
        : resolvedMath.winRules;

  return {
    ...baseDraft,
    ...(freeSpins && { freeSpins }),
    ...(holdSpin && { holdSpin }),
    ...(gridEffects !== undefined && { gridEffects }),
    ...(hasOverrides && { modeOverrides: validatedOverrides }),
    ...(wagerModes !== undefined && { wagerModes }),
    ...(activeWagerModeId !== undefined && { activeWagerModeId }),
    ...(wagerTargets !== undefined && { wagerTargets }),
    ...(resolvedWinRules !== undefined && { winRules: resolvedWinRules }),
    ...(wire.autoFreeSpinsWinRules === true &&
      freeSpins &&
      JSON.stringify(resolvedWinRules) === JSON.stringify(classicWinRules) && {
        autoFreeSpinsWinRules: true,
      }),
    ...(wire.autoHoldSpinWinRules === true &&
      holdSpin &&
      JSON.stringify(resolvedWinRules) === JSON.stringify(classicWinRules) && {
        autoHoldSpinWinRules: true,
      }),
    ...(wire.autoGridEffectsWinRules === true &&
      gridEffects &&
      JSON.stringify(resolvedWinRules) === JSON.stringify(classicWinRules) && {
        autoGridEffectsWinRules: true,
      }),
    ...(() => {
      const raw = wire.autoRoundCounter;
      if (
        !gridEffects?.roundCounter ||
        !raw ||
        typeof raw !== "object" ||
        Array.isArray(raw)
      ) {
        return {};
      }
      const obj = raw as Record<string, unknown>;
      const decoded: {
        winRules?: true;
        wildSymbolId?: string;
        crossingPrize?: true;
      } = {};
      if (obj["winRules"] === true) decoded.winRules = true;
      if (
        typeof obj["wildSymbolId"] === "string" &&
        obj["wildSymbolId"] === gridEffects.roundCounter.wildSymbolId
      ) {
        decoded.wildSymbolId = obj["wildSymbolId"];
      }
      if (obj["crossingPrize"] === true) decoded.crossingPrize = true;
      return Object.keys(decoded).length > 0
        ? { autoRoundCounter: decoded }
        : {};
    })(),
    lockedStops: decodeLockedStops(wire.lockedStops, strips),
    ...(wire.paytable !== undefined && {
      paytable: decodePaytable(wire.paytable, baseDraft, dimensions.reels),
    }),
    ...(wire.themeKit !== undefined && {
      themeKit: decodeThemeKit(wire.themeKit),
    }),
  };
}
