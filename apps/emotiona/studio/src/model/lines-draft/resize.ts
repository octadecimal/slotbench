import {
  maxComposedAwards,
  maxComposedLines,
  readDimensions,
} from "../../round-contract/composed";
import type { GridDimensions } from "../../round-contract/composed";
import type { GridEffectsConfigV8 } from "../../round-contract/grid-effects";
import { awardUnits } from "../../round-contract/resolution-exact";
import { resolveLinesMath } from "../../round-contract/resolution";
import {
  activeCells,
  byCell,
  fullLayoutFor,
  isActive,
  isFullLayout,
} from "../../round-contract/topology";
import type { Cell, Layout } from "../../round-contract/topology";
import { classicWinRules } from "../../round-contract/win-rules";
import type { WinRules } from "../../round-contract/win-rules";
import {
  draftDimensions,
  draftReelHeights,
  isDefaultDimensions,
} from "../grid-dimensions";
import type { ModeOverride, ModeWinRules } from "../mode-overrides";
import type { PaytableSettings } from "../paytable-model";
import { stripSatisfiesReelWeight } from "../reel-weighting";
import type { ReelWeight, ReelWeighting } from "../reel-weighting";
import type { DraftWagerMode } from "../wager-modes";
import { linesAuthoringJson } from "./authoring";
import { activeLines } from "./decode-game";
import { decodeLinesDraft } from "./decode";
import type {
  DraftFreeSpinsConfig,
  DraftHoldSpinConfig,
  DraftLine,
  LinesAward,
  LinesDraft,
} from "./types";

function normalizeLayoutForDimensions(
  sourceLayout: Layout | undefined,
  dimensions: GridDimensions,
): Layout | undefined {
  if (sourceLayout === undefined) return undefined;
  const heights = Array.from({ length: dimensions.reels }, (_, reel) => {
    const raw = sourceLayout.heights[reel] ?? dimensions.rows;
    return Math.max(1, Math.min(dimensions.rows, Math.trunc(raw)));
  });
  const seen = new Set<string>();
  const inactive: Cell[] = [];
  for (const [reel, row] of sourceLayout.inactive) {
    const height = heights[reel];
    if (
      reel < 0 ||
      reel >= dimensions.reels ||
      height === undefined ||
      row < 0 ||
      row >= height
    ) {
      continue;
    }
    const key = `${reel},${row}`;
    if (seen.has(key)) continue;
    seen.add(key);
    inactive.push([reel, row]);
  }
  inactive.sort(byCell);
  // Guarantee at least one active cell on every reel.
  for (let reel = 0; reel < dimensions.reels; reel++) {
    const height = heights[reel] ?? 1;
    let hasActive = false;
    for (let row = 0; row < height; row++) {
      if (!seen.has(`${reel},${row}`)) {
        hasActive = true;
        break;
      }
    }
    if (!hasActive) {
      const idx = inactive.findIndex(([col, row]) => col === reel && row === 0);
      if (idx >= 0) inactive.splice(idx, 1);
    }
  }
  const candidate: Layout = { heights, inactive };
  return isFullLayout(candidate, dimensions) ? undefined : candidate;
}

function defaultFallbackRuleAwardAmount(): string {
  return awardUnits(["5"], "exact");
}

function migrateWinRulesBody(
  winRules: ModeWinRules,
  dimensions: GridDimensions,
  effectiveLayout: Layout,
  activePositions: readonly Cell[],
  modeId: string,
): ModeWinRules {
  const activeCount = activePositions.length;
  const rules = winRules.rules.map((rule) => {
    if (rule.kind === "ways" && rule.payOnce === true) {
      if (dimensions.reels < 3) {
        throw new Error(
          `[${modeId} · winRules] Pay once per symbol requires at least 3 reels; cannot resize to ${dimensions.reels} reels.`,
        );
      }
      const sortedCounts = rule.awards
        .map((award) => award.count)
        .sort((a, b) => a - b);
      const exactSpans =
        sortedCounts.length === dimensions.reels - 2 &&
        sortedCounts.every((count, index) => count === index + 3);
      if (!exactSpans) {
        throw new Error(
          `[${modeId} · winRules] Resizing to ${dimensions.reels} reels invalidates the Pay once per symbol award table for rule “${rule.id}”. Update span awards first.`,
        );
      }
      return {
        ...rule,
        awards: rule.awards.map((award) => ({ ...award })),
      };
    }
    const limit =
      rule.kind === "line" || rule.kind === "ways"
        ? dimensions.reels
        : activeCount;
    const minimum = Math.max(1, Math.min(rule.minimum, limit));
    if (rule.kind === "line") {
      return {
        ...rule,
        minimum,
        awards: [],
      };
    }
    let awards = rule.awards.filter(
      (award) => award.count >= minimum && award.count <= limit,
    );
    if (awards.length === 0) {
      let lowest = defaultFallbackRuleAwardAmount();
      if (rule.awards.length > 0) {
        lowest = rule.awards.reduce(
          (minAmount, entry) =>
            BigInt(entry.amount) < BigInt(minAmount) ? entry.amount : minAmount,
          rule.awards[0]!.amount,
        );
      }
      awards = [{ count: minimum, amount: lowest }];
    }
    if (rule.kind === "pattern") {
      const awardCounts = new Set(awards.map((award) => award.count));
      const seenGeom = new Set<string>();
      const patterns: Cell[][] = [];
      for (const cells of rule.patterns ?? []) {
        const filtered = cells
          .filter(
            ([reel, row]) =>
              reel >= 0 &&
              reel < dimensions.reels &&
              row >= 0 &&
              row < (effectiveLayout.heights[reel] ?? 0) &&
              isActive(effectiveLayout, [reel, row]),
          )
          .sort(byCell);
        if (!awardCounts.has(filtered.length)) continue;
        const key = filtered.map((cell) => cell.join(",")).join(";");
        if (seenGeom.has(key)) continue;
        seenGeom.add(key);
        patterns.push(filtered);
      }
      if (patterns.length === 0) {
        const seedCount = awards[0]!.count;
        patterns.push(
          activePositions.slice(0, seedCount).map((cell) => [...cell]),
        );
      }
      return {
        ...rule,
        minimum,
        awards,
        patterns,
      };
    }
    return {
      ...rule,
      minimum,
      awards,
    };
  });
  return {
    between: winRules.between,
    stack: winRules.stack,
    wilds: structuredClone(winRules.wilds),
    multipliers: structuredClone(winRules.multipliers),
    rules,
  };
}

function migrateGridEffectsConfig(
  gridEffects: GridEffectsConfigV8,
  dimensions: GridDimensions,
  effectiveLayout: Layout,
  nearestActiveRow: (reel: number, targetRow: number) => number,
  firstActiveCell: Cell,
): GridEffectsConfigV8 {
  const actions = gridEffects.actions.map((action) => {
    if (action.select.kind !== "position") {
      return structuredClone(action);
    }
    const { column, row } = action.select;
    if (
      column >= 0 &&
      column < dimensions.reels &&
      row >= 0 &&
      row < (effectiveLayout.heights[column] ?? 0) &&
      isActive(effectiveLayout, [column, row])
    ) {
      return structuredClone(action);
    }
    const nextCol = Math.max(0, Math.min(dimensions.reels - 1, column));
    const nextRow = nearestActiveRow(nextCol, row);
    const snapped: Cell = isActive(effectiveLayout, [nextCol, nextRow])
      ? [nextCol, nextRow]
      : firstActiveCell;
    return {
      ...structuredClone(action),
      select: {
        kind: "position" as const,
        column: snapped[0],
        row: snapped[1],
      },
    };
  });
  const needsRefill =
    gridEffects.repeat !== "none" ||
    actions.some(
      (action) => action.kind === "mystery" || action.kind === "refill",
    );
  return {
    repeat: gridEffects.repeat,
    limit: gridEffects.limit,
    ...(gridEffects.untilNoWin === true && { untilNoWin: true }),
    ...(gridEffects.cascadeMultipliers !== undefined && {
      cascadeMultipliers: [...gridEffects.cascadeMultipliers],
    }),
    ...(needsRefill &&
      gridEffects.refill !== undefined && {
        refill: gridEffects.refill.map(
          ([id, weight]) => [id, weight] as [string, number],
        ),
      }),
    actions,
    ...(gridEffects.roundCounter !== undefined && {
      roundCounter: structuredClone(gridEffects.roundCounter),
    }),
    ...(gridEffects.symbolDrops !== undefined && {
      symbolDrops: structuredClone(gridEffects.symbolDrops),
    }),
    ...(gridEffects.reelShift !== undefined && {
      reelShift: {
        marker: gridEffects.reelShift.marker,
        reels: [
          ...new Set(
            gridEffects.reelShift.reels.map((reel) =>
              Math.min(reel, dimensions.reels - 1),
            ),
          ),
        ],
      },
    }),
  };
}

function migrateReelWeights(
  prevWeights: readonly ReelWeighting[] | undefined,
  nextStrips: readonly (readonly string[])[],
  prevHeights: readonly number[],
  nextHeights: readonly number[],
  prevDefaultRows: number,
  nextDefaultRows: number,
): ReelWeighting[] | undefined {
  if (prevWeights === undefined) return undefined;
  return prevWeights
    .filter(({ reel }) => reel >= 0 && reel < nextStrips.length)
    .map(({ reel, rows }) => {
      const prevH = prevHeights[reel] ?? prevDefaultRows;
      const nextH = nextHeights[reel] ?? nextDefaultRows;
      const strip = nextStrips[reel] ?? [];
      return {
        reel,
        rows: rows.map((row): ReelWeight => {
          let maxVisible = Math.min(row.maxVisible, nextH);
          if (nextH > prevH) {
            if (row.maxVisible >= prevH) {
              maxVisible = nextH;
            } else {
              maxVisible = row.maxVisible;
              while (
                maxVisible < nextH &&
                !stripSatisfiesReelWeight(strip, { ...row, maxVisible }, nextH)
              ) {
                maxVisible += 1;
              }
            }
          }
          return { ...row, maxVisible };
        }),
      };
    });
}

function migrateLinesList(
  prevLines: readonly DraftLine[],
  dimensions: GridDimensions,
  nearestActiveRow: (reel: number, targetRow: number) => number,
  needsActiveLine: boolean,
): DraftLine[] {
  const seenEnabled = new Set<string>();
  const migrated: DraftLine[] = [];
  for (const line of prevLines) {
    if (migrated.length >= maxComposedLines) break;
    const lastRow = line.rows[line.rows.length - 1] ?? 0;
    const rows = Array.from({ length: dimensions.reels }, (_, reel) => {
      const raw =
        reel < line.rows.length ? (line.rows[reel] ?? lastRow) : lastRow;
      return nearestActiveRow(reel, raw);
    });
    if (line.enabled !== false) {
      const key = rows.join(",");
      if (seenEnabled.has(key)) continue;
      seenEnabled.add(key);
    }
    migrated.push({
      id: line.id,
      rows,
      ...(line.enabled !== undefined && { enabled: line.enabled }),
    });
  }
  if (needsActiveLine && activeLines(migrated).length === 0) {
    const usedIds = new Set(migrated.map(({ id }) => id));
    const seededKeys = new Set<string>();
    let seq = 1;
    for (let row = 0; row < dimensions.rows; row++) {
      if (migrated.length >= maxComposedLines) break;
      const rows = Array.from({ length: dimensions.reels }, (_, reel) =>
        nearestActiveRow(reel, row),
      );
      const key = rows.join(",");
      if (seededKeys.has(key)) continue;
      seededKeys.add(key);
      while (usedIds.has(`line-${seq}`)) seq += 1;
      const id = `line-${seq++}`;
      usedIds.add(id);
      migrated.push({ id, rows });
    }
  }
  return migrated;
}

function migrateStrips(
  prevStrips: readonly (readonly string[])[],
  reels: number,
  fallbackSymbol: string,
): string[][] {
  const last = prevStrips[prevStrips.length - 1] ?? [fallbackSymbol];
  return Array.from({ length: reels }, (_, reel) => [
    ...(prevStrips[reel] ?? last),
  ]);
}

function migrateAwardsAndPaytable(
  awards: readonly LinesAward[],
  paytable: PaytableSettings | undefined,
  reels: number,
): {
  readonly awards: LinesAward[];
  readonly paytable?: PaytableSettings;
} {
  const nextAwards = awards
    .filter((award) => award.count >= 1 && award.count <= reels)
    .slice(0, maxComposedAwards)
    .map((award) => ({ ...award }));
  if (paytable === undefined) {
    return { awards: nextAwards };
  }
  return {
    awards: nextAwards,
    paytable: {
      increment: paytable.increment,
      rules: paytable.rules
        .filter((rule) => rule.count >= 1 && rule.count <= reels)
        .slice(0, maxComposedAwards)
        .map((rule) => ({ ...rule })),
    },
  };
}

/**
 * Atomically resizes a draft's grid dimensions and/or game-wide active layout
 * across base and every overridden entry in `modeOverrides`, validating the
 * result through `decodeLinesDraft` and `resolveLinesMath`.
 */
export function resizeDraftDimensions(
  draft: LinesDraft,
  nextDimensions: GridDimensions,
  nextLayout?: Layout,
): LinesDraft {
  const dimensions = readDimensions(nextDimensions);
  const prevDimensions = draftDimensions(draft);
  const prevHeights = draftReelHeights(draft);
  const sourceLayout =
    nextLayout !== undefined ? nextLayout : draft.winRules?.layout;
  const normalizedLayout = normalizeLayoutForDimensions(
    sourceLayout,
    dimensions,
  );
  const effectiveLayout = normalizedLayout ?? fullLayoutFor(dimensions);
  const activePositions = activeCells(effectiveLayout);
  const activeCount = activePositions.length;
  const firstActiveCell: Cell = activePositions[0] ?? [0, 0];
  const nextHeights = effectiveLayout.heights;

  const activeRowsByReel = Array.from(
    { length: dimensions.reels },
    (_, reel) => {
      const height = nextHeights[reel] ?? 1;
      const rows: number[] = [];
      for (let row = 0; row < height; row++) {
        if (isActive(effectiveLayout, [reel, row])) rows.push(row);
      }
      return rows.length > 0 ? rows : [0];
    },
  );

  function nearestActiveRow(reel: number, targetRow: number): number {
    const candidates = activeRowsByReel[reel] ?? [0];
    let best = candidates[0] ?? 0;
    let bestDist = Math.abs(best - targetRow);
    for (const candidate of candidates) {
      const dist = Math.abs(candidate - targetRow);
      if (dist < bestDist) {
        best = candidate;
        bestDist = dist;
      }
    }
    return best;
  }

  const fallbackSymbol =
    draft.symbols.find(({ enabled }) => enabled)?.id ??
    draft.symbols[0]?.id ??
    "A";

  // 1. Base strips, locks, constraints, and reel weights
  const strips = migrateStrips(draft.strips, dimensions.reels, fallbackSymbol);
  const lockedStops = draft.lockedStops?.filter(
    ({ reel, stop }) =>
      reel >= 0 &&
      reel < dimensions.reels &&
      stop >= 0 &&
      stop < (strips[reel]?.length ?? 0),
  );
  const reelConstraints = draft.reelConstraints
    ?.filter(({ reel }) => reel >= 0 && reel < dimensions.reels)
    .map((entry) => structuredClone(entry));
  const reelWeights = migrateReelWeights(
    draft.reelWeights,
    strips,
    prevHeights,
    nextHeights,
    prevDimensions.rows,
    dimensions.rows,
  );

  // 2. Base win rules and game-wide layout
  let winRules: WinRules | undefined;
  if (draft.winRules !== undefined) {
    const body = migrateWinRulesBody(
      draft.winRules,
      dimensions,
      effectiveLayout,
      activePositions,
      "base",
    );
    winRules =
      normalizedLayout !== undefined
        ? { ...body, layout: normalizedLayout }
        : body;
  } else if (normalizedLayout !== undefined) {
    winRules = { ...classicWinRules, layout: normalizedLayout };
  }

  // 3. Base paylines and paytable
  const baseHasLineRule =
    winRules === undefined ||
    winRules.rules.some((rule) => rule.kind === "line");
  const lines = migrateLinesList(
    draft.lines,
    dimensions,
    nearestActiveRow,
    baseHasLineRule,
  );
  const basePay = migrateAwardsAndPaytable(
    draft.awards,
    draft.paytable,
    dimensions.reels,
  );

  // 4. Base grid effects and features
  const gridEffects =
    draft.gridEffects === undefined
      ? undefined
      : migrateGridEffectsConfig(
          draft.gridEffects,
          dimensions,
          effectiveLayout,
          nearestActiveRow,
          firstActiveCell,
        );
  const freeSpins: DraftFreeSpinsConfig | undefined =
    draft.freeSpins === undefined
      ? undefined
      : {
          ...draft.freeSpins,
          entryThreshold: Math.max(
            1,
            Math.min(draft.freeSpins.entryThreshold, activeCount),
          ),
          retriggerThreshold: Math.max(
            1,
            Math.min(draft.freeSpins.retriggerThreshold, activeCount),
          ),
        };
  const holdSpin: DraftHoldSpinConfig | undefined =
    draft.holdSpin === undefined
      ? undefined
      : {
          ...draft.holdSpin,
          entryThreshold: Math.max(
            1,
            Math.min(draft.holdSpin.entryThreshold, activeCount),
          ),
        };

  // 5. Overridden child modes
  let modeOverrides: Record<string, ModeOverride> | undefined;
  if (draft.modeOverrides !== undefined) {
    modeOverrides = {};
    for (const [modeId, override] of Object.entries(draft.modeOverrides)) {
      const nextOverride: {
        -readonly [K in keyof ModeOverride]?: ModeOverride[K];
      } = {};
      if (override.reels !== undefined) {
        const modeStrips = migrateStrips(
          override.reels.strips,
          dimensions.reels,
          fallbackSymbol,
        );
        const modeLockedStops = override.reels.lockedStops?.filter(
          ({ reel, stop }) =>
            reel >= 0 &&
            reel < dimensions.reels &&
            stop >= 0 &&
            stop < (modeStrips[reel]?.length ?? 0),
        );
        const modeConstraints = override.reels.reelConstraints
          ?.filter(({ reel }) => reel >= 0 && reel < dimensions.reels)
          .map((entry) => structuredClone(entry));
        const modeReelWeights = migrateReelWeights(
          override.reels.reelWeights,
          modeStrips,
          prevHeights,
          nextHeights,
          prevDimensions.rows,
          dimensions.rows,
        );
        nextOverride.reels = {
          source: override.reels.source,
          strips: modeStrips,
          ...(override.reels.cellWeights !== undefined && {
            cellWeights: override.reels.cellWeights.map(([id, w]) => [id, w]),
          }),
          ...(modeReelWeights !== undefined && {
            reelWeights: modeReelWeights,
          }),
          ...(modeLockedStops !== undefined && {
            lockedStops: modeLockedStops,
          }),
          ...(modeConstraints !== undefined && {
            reelConstraints: modeConstraints,
          }),
        };
      }
      if (override.paytable !== undefined) {
        nextOverride.paytable = migrateAwardsAndPaytable(
          override.paytable.awards,
          override.paytable.paytable,
          dimensions.reels,
        );
      }
      if (override.winRules !== undefined) {
        nextOverride.winRules = migrateWinRulesBody(
          override.winRules,
          dimensions,
          effectiveLayout,
          activePositions,
          modeId,
        );
      }
      if (override.lines !== undefined) {
        const effectiveModeRules = nextOverride.winRules ?? winRules;
        const modeHasLineRule =
          effectiveModeRules === undefined ||
          effectiveModeRules.rules.some((rule) => rule.kind === "line");
        nextOverride.lines = migrateLinesList(
          override.lines,
          dimensions,
          nearestActiveRow,
          modeHasLineRule,
        );
      }
      if (override.gridEffects !== undefined) {
        nextOverride.gridEffects =
          override.gridEffects === null
            ? null
            : migrateGridEffectsConfig(
                override.gridEffects,
                dimensions,
                effectiveLayout,
                nearestActiveRow,
                firstActiveCell,
              );
      }
      if (Object.keys(nextOverride).length > 0) {
        modeOverrides[modeId] = nextOverride;
      }
    }
  }

  const wagerModes: readonly DraftWagerMode[] | undefined =
    draft.wagerModes === undefined
      ? undefined
      : draft.wagerModes.map((mode) => {
          if (mode.kind !== "ante-bet" || !mode.triggerOverrides) return mode;
          const clamped: Record<string, number> = {};
          for (const [featId, threshold] of Object.entries(
            mode.triggerOverrides,
          )) {
            clamped[featId] = Math.max(1, Math.min(threshold, activeCount));
          }
          return { ...mode, triggerOverrides: clamped };
        });

  const migrated: LinesDraft = {
    ...(!isDefaultDimensions(dimensions) && { dimensions }),
    ...(draft.maximumReturnPolicy !== undefined && {
      maximumReturnPolicy: draft.maximumReturnPolicy,
    }),
    symbols: draft.symbols,
    ...(reelConstraints !== undefined && { reelConstraints }),
    strips,
    lines,
    awards: basePay.awards,
    ...(basePay.paytable !== undefined && { paytable: basePay.paytable }),
    ...(winRules !== undefined && { winRules }),
    ...(freeSpins !== undefined && { freeSpins }),
    ...(draft.autoFreeSpinsWinRules !== undefined && {
      autoFreeSpinsWinRules: draft.autoFreeSpinsWinRules,
    }),
    ...(holdSpin !== undefined && { holdSpin }),
    ...(draft.autoHoldSpinWinRules !== undefined && {
      autoHoldSpinWinRules: draft.autoHoldSpinWinRules,
    }),
    ...(gridEffects !== undefined && { gridEffects }),
    ...(draft.autoGridEffectsWinRules !== undefined && {
      autoGridEffectsWinRules: draft.autoGridEffectsWinRules,
    }),
    ...(gridEffects?.roundCounter !== undefined &&
      draft.autoRoundCounter !== undefined && {
        autoRoundCounter: draft.autoRoundCounter,
      }),
    ...(lockedStops !== undefined && { lockedStops }),
    ...(draft.source !== undefined && { source: draft.source }),
    ...(draft.cellWeights !== undefined && { cellWeights: draft.cellWeights }),
    ...(reelWeights !== undefined && { reelWeights }),
    ...(modeOverrides !== undefined &&
      Object.keys(modeOverrides).length > 0 && { modeOverrides }),
    ...(wagerModes !== undefined && { wagerModes }),
    ...(draft.activeWagerModeId !== undefined && {
      activeWagerModeId: draft.activeWagerModeId,
    }),
    ...(draft.wagerTargets !== undefined && {
      wagerTargets: draft.wagerTargets,
    }),
    ...(draft.themeKit !== undefined && { themeKit: draft.themeKit }),
    targets: draft.targets,
  };

  const validated = decodeLinesDraft(migrated);
  resolveLinesMath(linesAuthoringJson(validated));
  return validated;
}
