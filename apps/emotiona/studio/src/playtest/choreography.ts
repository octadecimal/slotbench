import {
  conversionStageMarkers,
  conversionTriggerMarkers,
} from "../round-contract/composed";
import { defaultDimensions } from "../round-contract/composed";
import type { GridDimensions, WagerMode } from "../round-contract/composed";
import { isActive } from "../round-contract/topology";
import { DEFAULT_STUDIO_PREFERENCES } from "../preferences/types";
import { formatPayout } from "../preferences/format";
import { formatReturnOnCost } from "../round-player/frame";
import type { PlaybackEvent } from "../round-player/source";
import { pluralizeSymbol } from "../model/symbol-label";
import { draftDimensions, draftLayout } from "../model/grid-dimensions";
import { activeLines } from "../model/lines-draft";
import type { LinesDraft, LinesSymbol } from "../model/lines-draft";
import { cellWeightRows } from "../model/reel-source";
import { formatWagerModeName } from "../model/wager-modes";
import { roundWagerMicros, roundWagerMode, type PlaytestRound } from "./client";

export type CabinetGrid = readonly (readonly (string | null)[])[];

export interface CabinetPayline {
  readonly id: string;
  readonly points: readonly (readonly [number, number])[];
  readonly symbolId: string;
  readonly count: number;
  readonly amount: bigint;
}

export interface OutcomeChip {
  readonly compactHidden?: boolean;
  readonly text: string;
  readonly tone: "win" | "feature" | "hold-spin" | "nearmiss" | "muted";
}

export type AmountTone = "none" | "hit" | "big" | "feature";

export function payoutTone(
  payout: bigint,
  bigWinThreshold: bigint,
): AmountTone {
  return payout >= bigWinThreshold ? "big" : payout > 0n ? "hit" : "none";
}

export interface FeatureEntryBanner {
  readonly grid: CabinetGrid;
  readonly winCells: ReadonlySet<string>;
  readonly winLines: readonly CabinetPayline[];
  readonly isTrigger: boolean;
  readonly badge: string;
  readonly tone: "feature" | "hold-spin";
  readonly title: string;
  readonly amountText: string;
  readonly chip: string;
}

interface GridTransformMotion {
  readonly operation: string;
  readonly beforeGrid: CabinetGrid;
  readonly newlyLockedCells: ReadonlySet<string>;
  readonly reelShift?: {
    readonly reels: readonly number[];
    readonly runningTotal: bigint;
  };
  /** The wins of a board, shown before its value symbols leave. */
  readonly symbolLeave?: {
    readonly wins: ExtractedWins;
    readonly runningTotal: bigint;
  };
  readonly cascade?: {
    readonly chainIndex: number;
    readonly wins: ExtractedWins;
    readonly clearedCells: ReadonlySet<string>;
    readonly runningTotal: bigint;
  };
}

export interface ChoreographyStep {
  readonly kind: "free-spin" | "hold-spin" | "grid-effect";
  readonly inFeature: boolean;
  readonly featureKind?: "additive" | "reset" | "symbol-conversion";
  readonly featureEntryBanner?: FeatureEntryBanner;
  readonly isReveal: boolean;
  readonly motion?: GridTransformMotion;
  readonly grid: CabinetGrid;
  readonly winCells: ReadonlySet<string>;
  readonly winLines: readonly CabinetPayline[];
  readonly heldCells: ReadonlySet<string>;
  readonly featureHeldCells: ReadonlySet<string>;
  readonly lockedValues: ReadonlyMap<string, bigint>;
  readonly changedCells: ReadonlySet<string>;
  readonly hudBadge: string;
  readonly hudText: string;
  readonly hudMetaLabel: string;
  readonly hudMetaValue: string;
  readonly amountText: string;
  readonly amountTone: AmountTone;
  readonly outcomeSub: string;
  readonly chips: readonly OutcomeChip[];
  readonly isRetrigger?: boolean;
  readonly isReset?: boolean;
  readonly isFullGridBonus?: boolean;
  readonly isHardCap?: boolean;
  readonly isWin: boolean;
}

export interface PlaytestChoreography {
  readonly isDirectBuyBonus: boolean;
  readonly wagerMicros: bigint;
  readonly wagerMode?: WagerMode;
  readonly baseGrid: CabinetGrid;
  readonly baseWinCells: ReadonlySet<string>;
  readonly baseWinLines: readonly CabinetPayline[];
  readonly baseHeldCells: ReadonlySet<string>;
  readonly baseFeatureHeldCells: ReadonlySet<string>;
  readonly baseLockedValues: ReadonlyMap<string, bigint>;
  readonly baseIsTrigger: boolean;
  readonly nearMiss: boolean;
  readonly nearMissCols: readonly number[];
  readonly nearMissCount: number;
  readonly hasFreeSpins: boolean;
  readonly hasHoldSpin: boolean;
  readonly hasAnyFeature: boolean;
  readonly hasGridEffects: boolean;
  readonly freeSpinCount: number;
  readonly holdSpinCount: number;
  readonly holdSpinResetCount: number;
  readonly fullGridBonusAmount: bigint;
  readonly deferredCoinsCount: number;
  readonly deferredCoinsTotal: bigint;
  readonly gridEffectStepCount: number;
  readonly featureEntryTitle: string;
  readonly featureEntryChip: string;
  readonly steps: readonly ChoreographyStep[];
  readonly settledGrid: CabinetGrid;
  readonly settledWinCells: ReadonlySet<string>;
  readonly settledWinLines: readonly CabinetPayline[];
  readonly settledHeldCells: ReadonlySet<string>;
  readonly settledFeatureHeldCells: ReadonlySet<string>;
  readonly settledLockedValues: ReadonlyMap<string, bigint>;
  readonly settledChangedCells: ReadonlySet<string>;
  readonly settledIsTrigger: boolean;
  readonly hardCapReached: boolean;
  readonly settledSub: string;
  readonly settledChips: readonly OutcomeChip[];
}

export const wagerMicros = 1_000_000n;
export const bigWinMicros = 2_000_000n;

export type PayoutFormatter = (
  micros: bigint,
  options?: { readonly signed?: boolean },
) => string;

/** Exact `1×` payout text, identical to the default display preferences. */
export const formatMicrosX: PayoutFormatter = (micros, options) =>
  formatPayout(micros, DEFAULT_STUDIO_PREFERENCES.display, options);

/** `"<Name> · <Cost>"` with the cost formatted for the active display. */
export function formatWagerModeTitleWith(
  mode: WagerMode,
  fmt: PayoutFormatter,
): string {
  return `${formatWagerModeName(mode)} · ${fmt(BigInt(mode.cost))}`;
}

function emptyGrid(
  dimensions: GridDimensions = defaultDimensions,
): CabinetGrid {
  return Array.from({ length: dimensions.reels }, () =>
    Array.from({ length: dimensions.rows }, () => null),
  );
}

export function initialPreviewGrid(draft: LinesDraft): CabinetGrid {
  const dimensions = draftDimensions(draft);
  const layout = draftLayout(draft);
  const enabled = draft.symbols.filter((symbol) => symbol.enabled);
  const fallbackId = enabled[0]?.id ?? draft.symbols[0]?.id ?? null;
  if (draft.source === "independent") {
    const weighted = cellWeightRows(draft)
      .filter(([, weight]) => weight > 0)
      .map(([id]) => id);
    const pool =
      weighted.length > 0 ? weighted : enabled.map((symbol) => symbol.id);
    if (pool.length === 0) return emptyGrid(dimensions);
    return Array.from({ length: dimensions.reels }, (_, col) =>
      Array.from({ length: dimensions.rows }, (_, row) => {
        if (!isActive(layout, [col, row])) return null;
        const pick = (col * 2 + row * 3 + 1) % pool.length;
        return pool[pick] ?? fallbackId;
      }),
    );
  }
  return Array.from({ length: dimensions.reels }, (_, col) => {
    const strip = draft.strips[col];
    return Array.from({ length: dimensions.rows }, (_, row) => {
      if (!isActive(layout, [col, row])) return null;
      if (!strip || strip.length === 0) return fallbackId;
      return strip[(col + row) % strip.length] ?? fallbackId;
    });
  });
}

function symbolNameMap(draft: LinesDraft): ReadonlyMap<string, LinesSymbol> {
  return new Map(draft.symbols.map((symbol) => [symbol.id, symbol]));
}

function displaySymbolName(
  symbolId: string,
  symbols: ReadonlyMap<string, LinesSymbol>,
): string {
  return symbols.get(symbolId)?.name ?? symbolId;
}

/** Markers collected, the types unlocked and the type the next stage adds. */
function conversionStatus(
  sources: readonly string[],
  progress: number,
  symbols: ReadonlyMap<string, LinesSymbol>,
): string {
  const names = sources.map((id) => displaySymbolName(id, symbols));
  const stage = Math.floor(progress / conversionStageMarkers);
  const parts = [
    `${progress} of ${sources.length * conversionStageMarkers} markers`,
  ];
  if (stage > 0) parts.push(`Unlocked ${names.slice(0, stage).join(", ")}`);
  const next = names[stage];
  if (next !== undefined) parts.push(`Next ${next}`);
  return parts.join(" · ");
}

function addedSpinsText(spins: number, conversion: boolean): string {
  const count = `+${spins} ${spins === 1 ? "spin" : "spins"}`;
  return conversion ? `New stage · ${count}` : `Retrigger · ${count}`;
}

function addedSpinsNote(spins: number, conversion: boolean): string {
  const count = `+${spins} ${spins === 1 ? "spin" : "spins"}`;
  return conversion ? `New stage ${count}!` : `Retrigger ${count}!`;
}

function countTriggerPositions(
  grid: CabinetGrid,
  triggerSymbolId: string,
): {
  readonly positions: readonly (readonly [number, number])[];
  readonly cols: readonly number[];
} {
  const positions: [number, number][] = [];
  const cols: number[] = [];
  for (let col = 0; col < grid.length; col++) {
    const column = grid[col];
    if (!column) continue;
    for (let row = 0; row < column.length; row++) {
      if (column[row] === triggerSymbolId) {
        positions.push([col, row]);
        if (!cols.includes(col)) cols.push(col);
      }
    }
  }
  return { positions, cols };
}

function extractLockedValues(
  payload: Extract<
    PlaybackEvent["payload"],
    { kind: "grid-revealed" | "cells-revealed" | "grid-transformed" }
  >,
): Map<string, bigint> {
  const locked = new Map<string, bigint>();
  if ("lockedValues" in payload && payload.lockedValues !== undefined) {
    for (const [[col, row], amount] of payload.lockedValues) {
      locked.set(`${col},${row}`, amount);
    }
  }
  return locked;
}

function sumLockedValues(locked: ReadonlyMap<string, bigint>): bigint {
  let total = 0n;
  for (const amount of locked.values()) total += amount;
  return total;
}

function isFeatureSettlementAwardId(id: string, entrySeq: number): boolean {
  return (
    id === `feat-${entrySeq}-full-grid` ||
    id.startsWith(`feat-${entrySeq}-lock-`)
  );
}

function splitHeldFromReveal(
  payload: Extract<
    PlaybackEvent["payload"],
    { kind: "grid-revealed" | "cells-revealed" }
  >,
): {
  readonly heldCells: Set<string>;
  readonly featureHeldCells: Set<string>;
} {
  const heldCells = new Set<string>();
  const featureHeldCells = new Set<string>();
  if ("heldCells" in payload && payload.heldCells !== undefined) {
    for (const cell of payload.heldCells) {
      const key = `${cell.position[0]},${cell.position[1]}`;
      heldCells.add(key);
      if (cell.scope === "feature") featureHeldCells.add(key);
    }
  }
  return { heldCells, featureHeldCells };
}

function splitHeldFromTransform(
  payload: Extract<PlaybackEvent["payload"], { kind: "grid-transformed" }>,
): {
  readonly heldCells: Set<string>;
  readonly featureHeldCells: Set<string>;
} {
  const heldCells = new Set<string>();
  const featureHeldCells = new Set<string>();
  if (payload.heldCells !== undefined) {
    for (const cell of payload.heldCells) {
      const key = `${cell.position[0]},${cell.position[1]}`;
      heldCells.add(key);
      if (cell.scope === "feature") featureHeldCells.add(key);
    }
  } else {
    for (const [col, row] of payload.held) {
      heldCells.add(`${col},${row}`);
    }
  }
  return { heldCells, featureHeldCells };
}

interface ExtractedWins {
  readonly winCells: ReadonlySet<string>;
  readonly winLines: readonly CabinetPayline[];
  readonly chips: readonly OutcomeChip[];
  readonly totalAward: bigint;
  /** The cascade multiplier step that paid these wins, when one is set. */
  readonly cascadeMultiplier?: number;
}

function extractWinsFromEvents(
  events: readonly PlaybackEvent[],
  grid: CabinetGrid,
  draft: LinesDraft,
  symbols: ReadonlyMap<string, LinesSymbol>,
  fmt: PayoutFormatter,
): ExtractedWins {
  const winCells = new Set<string>();
  const winLines: CabinetPayline[] = [];
  const chips: OutcomeChip[] = [];
  let totalAward = 0n;

  const creditedById = new Map<string, bigint>();
  const consumedIds = new Set<string>();
  for (const event of events) {
    if (event.payload.kind === "award-applied") {
      totalAward += event.delta;
      const key =
        "id" in event.payload ? event.payload.id : event.payload.lineId;
      creditedById.set(key, event.delta);
    }
  }

  let cascadeMultiplier: number | undefined;
  for (const { payload } of events) {
    if (
      payload.kind === "variable-set" &&
      payload.scope === "spin" &&
      payload.id === "cascade-multiplier" &&
      payload.value.type === "counter"
    ) {
      cascadeMultiplier = payload.value.value;
      chips.push({
        text: `Cascade multiplier ×${cascadeMultiplier}`,
        tone: "muted",
      });
    }
  }

  let usedCandidates = false;
  for (const event of events) {
    if (event.payload.kind !== "win-rules-evaluated") continue;
    usedCandidates = true;
    for (const candidate of event.payload.candidates) {
      if (candidate.disposition !== "accepted") continue;
      consumedIds.add(candidate.id);
      // Symbol drops pays a run once, so only lines that receive a credit light up.
      if (draft.gridEffects?.symbolDrops && !creditedById.has(candidate.id))
        continue;
      for (const [reel, row] of candidate.positions) {
        winCells.add(`${reel},${row}`);
      }
      // A hard cap ends the round before later wins are credited. They stay
      // highlighted and removed, but no amount is claimed for them.
      const credited = creditedById.get(candidate.id);
      if (credited === undefined) continue;
      if (candidate.lineId) {
        const sorted = [...candidate.positions].sort(([a], [b]) => a - b);
        if (sorted.length >= 2) {
          winLines.push({
            id: candidate.lineId,
            points: sorted,
            symbolId: candidate.symbolId,
            count: sorted.length,
            amount: credited,
          });
        }
      }
      const symName = displaySymbolName(candidate.symbolId, symbols);
      const label = candidate.lineId ?? candidate.ruleId;
      const countText =
        "ways" in candidate && candidate.ways && candidate.ways > 1
          ? `${candidate.ways} ways ${symName}`
          : `${candidate.positions.length}× ${symName}`;
      chips.push({
        text: `${label} · ${countText} · +${fmt(credited)}`,
        tone: "win",
      });
    }
  }

  if (!usedCandidates) {
    const enabledLines = activeLines(draft.lines);
    const lineById = new Map(enabledLines.map((line) => [line.id, line]));
    for (const event of events) {
      if (event.payload.kind !== "award-applied") continue;
      const lineId =
        "id" in event.payload ? event.payload.id : event.payload.lineId;
      if (lineId.endsWith(".collection")) continue;
      const line = lineById.get(lineId);
      if (!line) {
        chips.push({
          text: `${lineId} · +${fmt(event.delta)}`,
          tone: "win",
        });
        continue;
      }
      const firstRow = line.rows[0];
      const firstSym =
        firstRow !== undefined ? (grid[0]?.[firstRow] ?? null) : null;
      const points: [number, number][] = [];
      if (firstSym !== null) {
        for (let col = 0; col < line.rows.length; col++) {
          const row = line.rows[col];
          if (row === undefined || grid[col]?.[row] !== firstSym) break;
          points.push([col, row]);
          winCells.add(`${col},${row}`);
        }
      }
      if (points.length >= 2 && firstSym !== null) {
        winLines.push({
          id: line.id,
          points,
          symbolId: firstSym,
          count: points.length,
          amount: event.delta,
        });
      }
      const symName = firstSym
        ? displaySymbolName(firstSym, symbols)
        : "Symbol";
      chips.push({
        text: `${line.id} · ${points.length || 3}× ${symName} · +${fmt(event.delta)}`,
        tone: "win",
      });
    }
  }

  return {
    ...(cascadeMultiplier !== undefined && { cascadeMultiplier }),
    winCells,
    winLines,
    chips,
    totalAward,
  };
}

function operationLabel(operation: string, stepIndex: number): string {
  switch (operation) {
    case "cascade":
      return `⚡ Grid Effects · Cascade ${stepIndex}`;
    case "reel-shift":
      return "Reel shift";
    case "symbol-leave":
      return "Value symbols leave";
    case "symbol-fall":
      return "Symbols fall";
    case "respin":
      return `⚡ Grid Effects · Respin ${stepIndex}`;
    case "mystery":
      return "⚡ Grid Effects · Mystery Reveal";
    case "expand":
      return "⚡ Grid Effects · Expand";
    case "hold":
      return "⚡ Grid Effects · Hold";
    case "collect":
      return "⚡ Grid Effects · Collect";
    case "remove":
      return "⚡ Grid Effects · Remove";
    case "refill":
      return "⚡ Grid Effects · Refill";
    default:
      return `⚡ Grid Effects · Step ${stepIndex}`;
  }
}

function featureOperationShort(
  operation: string,
  cascadeIndex: number,
): string {
  switch (operation) {
    case "cascade":
      return `Cascade ${cascadeIndex}`;
    case "respin":
      return `Respin ${cascadeIndex}`;
    case "mystery":
      return "Mystery";
    case "expand":
      return "Expand";
    case "hold":
      return "Sticky Hold";
    case "lock":
      return "Lock Coins";
    case "carry-lock":
      return "Carry Coins";
    case "collect":
      return "Collect";
    case "remove":
      return "Remove";
    case "refill":
      return "Refill";
    case "symbol-convert":
      return "Convert";
    default:
      return operation;
  }
}

function buildGridTransformStep(options: {
  readonly transformEvent: PlaybackEvent;
  readonly transform: Extract<
    PlaybackEvent["payload"],
    { kind: "grid-transformed" }
  >;
  readonly stepEvents: readonly PlaybackEvent[];
  readonly draft: LinesDraft;
  readonly symbols: ReadonlyMap<string, LinesSymbol>;
  readonly fmt: PayoutFormatter;
  readonly inFeature: boolean;
  readonly featureKind?: "additive" | "reset" | "symbol-conversion";
  readonly previousLockedValues?: ReadonlyMap<string, bigint>;
  readonly previousHeldCells: ReadonlySet<string>;
  readonly precedingEvents: readonly PlaybackEvent[];
  readonly chainIndex: number;
  readonly stepIndex: number;
  readonly totalBaseSteps?: number;
  readonly subSpinNumber?: number;
  readonly totalAwardedSpins?: number;
  readonly remainingAfterConsume?: number;
  readonly spinCascadeIndex?: number;
  readonly activeMultiplier: number;
  readonly multiplierBeforeStep: number;
  readonly retriggeredSpins?: number;
  /** Set in a symbol conversion feature, where spins come from stages. */
  readonly conversion?: string;
  readonly resetToSpins?: number;
  readonly bigWinThreshold?: bigint;
}): ChoreographyStep {
  const {
    transformEvent,
    transform,
    stepEvents,
    draft,
    symbols,
    fmt,
    inFeature,
    featureKind = "additive",
    previousLockedValues = new Map<string, bigint>(),
    previousHeldCells,
    precedingEvents,
    chainIndex,
    stepIndex,
    totalBaseSteps,
    subSpinNumber = 0,
    totalAwardedSpins = 0,
    remainingAfterConsume = 0,
    spinCascadeIndex = 1,
    activeMultiplier,
    multiplierBeforeStep,
    retriggeredSpins = 0,
    conversion,
    resetToSpins = 0,
    bigWinThreshold = bigWinMicros,
  } = options;

  const isResetFeature = inFeature && featureKind === "reset";
  const stepGrid = transform.after;
  const { heldCells: heldSet, featureHeldCells: featureHeldSet } =
    splitHeldFromTransform(transform);
  const lockedMap = extractLockedValues(transform);
  // On atomic `lock`, `before === after` leaves `positions` empty; detect newly locked cells via lockedValues diff.
  const newlyLockedKeys: string[] = [];
  let newlyLockedSum = 0n;
  if (transform.operation === "lock" || transform.operation === "carry-lock") {
    for (const [key, amount] of lockedMap) {
      if (!previousLockedValues.has(key)) {
        newlyLockedKeys.push(key);
        newlyLockedSum += amount;
      }
    }
  }
  const changedSet = new Set(
    newlyLockedKeys.length > 0
      ? newlyLockedKeys
      : transform.positions.map(([col, row]) => `${col},${row}`),
  );
  const preCascadeWins =
    transform.operation === "cascade"
      ? extractWinsFromEvents(
          precedingEvents,
          transform.before,
          draft,
          symbols,
          fmt,
        )
      : undefined;
  const motion: GridTransformMotion = {
    operation: transform.operation,
    beforeGrid: transform.before,
    ...(transform.operation === "symbol-leave" && {
      symbolLeave: {
        wins: extractWinsFromEvents(
          precedingEvents,
          transform.before,
          draft,
          symbols,
          fmt,
        ),
        runningTotal: transformEvent.runningTotal,
      },
    }),
    ...(transform.operation === "reel-shift" &&
      transform.reelMoves && {
        reelShift: {
          reels: transform.reelMoves.map(([reel]) => reel),
          runningTotal: transformEvent.runningTotal,
        },
      }),
    newlyLockedCells: new Set([
      ...newlyLockedKeys,
      ...[...heldSet].filter((key) => !previousHeldCells.has(key)),
    ]),
    ...(preCascadeWins
      ? {
          cascade: {
            chainIndex,
            wins: preCascadeWins,
            clearedCells: new Set(
              [...preCascadeWins.winCells].filter(
                (key) => !heldSet.has(key) && !lockedMap.has(key),
              ),
            ),
            runningTotal: transformEvent.runningTotal,
          },
        }
      : {}),
  };
  const stepWins = extractWinsFromEvents(
    stepEvents,
    stepGrid,
    draft,
    symbols,
    fmt,
  );
  const stepEndEvent = stepEvents.at(-1) ?? transformEvent;
  const stepRunningTotal = stepEndEvent.runningTotal;
  const stepHardCap =
    stepEndEvent.payload.kind === "round-completed" &&
    "reason" in stepEndEvent.payload &&
    stepEndEvent.payload.reason === "hard-cap";

  const collectionCreditEvent = stepEvents.find(
    (e) =>
      e.payload.kind === "award-applied" &&
      "id" in e.payload &&
      e.payload.id.endsWith(".collection"),
  );
  const collectedDisplay = collectionCreditEvent
    ? collectionCreditEvent.delta
    : transform.collected;

  const markerNoun =
    transform.operation === "symbol-leave" ? "collector" : "marker";
  const markerText =
    transform.markerCount === undefined
      ? ""
      : ` ×${transform.markerCount} ${markerNoun}${transform.markerCount === 1 ? "" : "s"}`;
  const stepChips: OutcomeChip[] = [...stepWins.chips];
  if (collectedDisplay > 0n) {
    stepChips.push({
      text: `Collect${markerText} · +${fmt(collectedDisplay)}`,
      tone: "win",
    });
  }
  if (transform.operation === "lock" && newlyLockedKeys.length > 0) {
    stepChips.push({
      text: `+${newlyLockedKeys.length} locked ${newlyLockedKeys.length === 1 ? "coin" : "coins"} (+${fmt(newlyLockedSum)})`,
      tone: "hold-spin",
    });
  }
  if (isResetFeature && resetToSpins > 0) {
    stepChips.push({
      text: `Reset → ${resetToSpins} ${resetToSpins === 1 ? "respin" : "respins"}`,
      tone: "hold-spin",
    });
  }
  if (inFeature && activeMultiplier > multiplierBeforeStep) {
    stepChips.push({
      text: `Multiplier → ${activeMultiplier}×`,
      tone: isResetFeature ? "hold-spin" : "feature",
    });
  }
  if (retriggeredSpins > 0) {
    stepChips.push({
      text: addedSpinsText(retriggeredSpins, conversion !== undefined),
      tone: "feature",
    });
  }
  if (conversion !== undefined) {
    stepChips.push({ text: conversion, tone: "feature" });
  }
  if (
    transform.operation !== "lock" &&
    (featureHeldSet.size > 0 || heldSet.size > 0 || changedSet.size > 0)
  ) {
    const counts: string[] = [];
    if (featureHeldSet.size > 0) {
      counts.push(
        lockedMap.size > 0
          ? `${lockedMap.size} locked`
          : `${featureHeldSet.size} sticky`,
      );
    }
    const spinOnlyHeld = heldSet.size - featureHeldSet.size;
    if (spinOnlyHeld > 0) {
      counts.push(`${spinOnlyHeld} held`);
    }
    if (changedSet.size > 0) {
      counts.push(
        `${changedSet.size} ${transform.operation === "symbol-leave" ? "left" : "dropped"}`,
      );
    }
    stepChips.push({
      text: counts.join(" · "),
      tone:
        featureHeldSet.size > 0 && inFeature
          ? isResetFeature
            ? "hold-spin"
            : "feature"
          : "muted",
    });
  }
  if (stepHardCap) {
    stepChips.push({
      text: `Hard cap · ${fmt(stepRunningTotal)}`,
      tone: "win",
    });
  }

  if (inFeature) {
    const totalKnown = Math.max(totalAwardedSpins, subSpinNumber);
    const opShort = featureOperationShort(
      transform.operation,
      spinCascadeIndex,
    );
    const notes: string[] = [];
    if (transform.operation === "lock" && newlyLockedKeys.length > 0) {
      notes.push(
        `Locked ${newlyLockedKeys.length} ${newlyLockedKeys.length === 1 ? "coin" : "coins"} (+${fmt(newlyLockedSum)})`,
      );
    } else if (stepWins.totalAward > 0n) {
      notes.push(`${opShort} +${fmt(stepWins.totalAward)}`);
    } else if (featureHeldSet.size > 0 && transform.operation === "hold") {
      notes.push(
        `${featureHeldSet.size} sticky ${featureHeldSet.size === 1 ? "cell locked" : "cells locked"} for ${isResetFeature ? "Hold & Spin" : "Free Spins"}`,
      );
    } else {
      notes.push(opShort);
    }
    if (isResetFeature && resetToSpins > 0) {
      notes.push(`Counter reset to ${resetToSpins}`);
    }
    if (activeMultiplier > multiplierBeforeStep) {
      notes.push(`Multiplier escalated to ${activeMultiplier}×`);
    }
    if (retriggeredSpins > 0) {
      notes.push(addedSpinsNote(retriggeredSpins, conversion !== undefined));
    }
    if (stepHardCap) {
      notes.push(`Hard cap reached at ${fmt(stepRunningTotal)}`);
    }

    const displayRemaining =
      isResetFeature && resetToSpins > 0 ? resetToSpins : remainingAfterConsume;
    const lockedSum = sumLockedValues(lockedMap);

    return {
      kind: isResetFeature ? "hold-spin" : "grid-effect",
      inFeature: true,
      featureKind,
      isReveal: false,
      motion,
      grid: stepGrid,
      winCells: stepWins.winCells,
      winLines: stepWins.winLines,
      heldCells: heldSet,
      featureHeldCells: featureHeldSet,
      lockedValues: lockedMap,
      changedCells: changedSet,
      hudBadge: isResetFeature
        ? `🔒 Hold & Spin · ${opShort}`
        : `★ Free Spins · ${opShort}`,
      hudText: isResetFeature
        ? `Respin #${subSpinNumber} · ${resetToSpins > 0 ? `Reset → ${displayRemaining}` : displayRemaining} ${displayRemaining === 1 ? "respin" : "respins"} left · ${lockedMap.size} locked${activeMultiplier > 1 ? ` · ${activeMultiplier}×` : ""}`
        : `Free Spin ${subSpinNumber} of ${totalKnown} · ${conversion ?? `${activeMultiplier}× mult`} · ${remainingAfterConsume} left`,
      hudMetaLabel: isResetFeature ? "Locked" : "Running",
      hudMetaValue: isResetFeature
        ? `${fmt(lockedSum)}`
        : `+${fmt(stepRunningTotal)}`,
      amountText: stepRunningTotal > 0n ? `+${fmt(stepRunningTotal)}` : fmt(0n),
      amountTone: "feature",
      outcomeSub: notes.join(" · "),
      chips:
        stepChips.length > 0
          ? stepChips
          : [{ text: "No accepted wins", tone: "muted" }],
      ...(retriggeredSpins > 0 && conversion === undefined
        ? { isRetrigger: true }
        : {}),
      ...(resetToSpins > 0 ? { isReset: true } : {}),
      ...(stepHardCap ? { isHardCap: true } : {}),
      isWin:
        stepWins.totalAward > 0n ||
        collectedDisplay > 0n ||
        retriggeredSpins > 0 ||
        newlyLockedKeys.length > 0,
    };
  }

  const detailParts: string[] = [];
  if (heldSet.size > 0) {
    detailParts.push(
      `${heldSet.size} held ${heldSet.size === 1 ? "cell stays" : "cells stay"} fixed`,
    );
  }
  if (motion.reelShift) {
    detailParts.push(
      `Reels ${motion.reelShift.reels.map((reel) => reel + 1).join(", ")} shifted down`,
    );
  } else if (changedSet.size > 0) {
    const verb = {
      mystery: "revealed",
      "symbol-leave": "left",
      "symbol-fall": "changed",
      "symbol-convert": "converted",
    }[transform.operation as string];
    detailParts.push(`${changedSet.size} ${verb ?? "refilled"}`);
  }
  if (collectedDisplay > 0n) {
    detailParts.push(`+${fmt(collectedDisplay)} collected${markerText}`);
  }
  const hudText =
    detailParts.join(" · ") || `Action ${transform.action} applied`;

  const stepOf = totalBaseSteps ? ` of ${totalBaseSteps}` : "";
  const stepLabel =
    transform.operation === "reel-shift"
      ? "Shifted grid"
      : transform.operation === "symbol-leave" ||
          transform.operation === "symbol-fall"
        ? operationLabel(transform.operation, stepIndex)
        : transform.operation === "cascade"
          ? `Cascade step ${stepIndex}${stepOf}`
          : transform.operation === "respin"
            ? `Respin step ${stepIndex}${stepOf}`
            : `${transform.operation[0]?.toUpperCase() ?? ""}${transform.operation.slice(1)} step ${stepIndex}${stepOf}`;

  return {
    kind: "grid-effect",
    inFeature: false,
    isReveal: false,
    motion,
    grid: stepGrid,
    winCells: stepWins.winCells,
    winLines: stepWins.winLines,
    heldCells: heldSet,
    featureHeldCells: featureHeldSet,
    lockedValues: lockedMap,
    changedCells: changedSet,
    hudBadge: operationLabel(transform.operation, stepIndex),
    hudText,
    hudMetaLabel: "Round total",
    hudMetaValue: stepRunningTotal > 0n ? `+${fmt(stepRunningTotal)}` : fmt(0n),
    amountText: stepRunningTotal > 0n ? `+${fmt(stepRunningTotal)}` : fmt(0n),
    amountTone: payoutTone(stepRunningTotal, bigWinThreshold),
    outcomeSub:
      heldSet.size > 0 ? `${stepLabel} · Sticky cells preserved` : stepLabel,
    chips: stepChips,
    ...(stepHardCap ? { isHardCap: true } : {}),
    isWin: stepWins.totalAward > 0n || collectedDisplay > 0n,
  };
}

/** Symbol conversion always starts on three markers. */
function triggerThreshold(
  freeSpins: NonNullable<LinesDraft["freeSpins"]>,
): number {
  return freeSpins.conversion
    ? conversionTriggerMarkers
    : freeSpins.entryThreshold;
}

export function buildPlaytestChoreography(
  round: PlaytestRound,
  draft: LinesDraft,
  fmt: PayoutFormatter = formatMicrosX,
): PlaytestChoreography {
  const symbols = symbolNameMap(draft);
  const events = round.playback.events;
  const roundCost = roundWagerMicros(round);
  const wagerMode = roundWagerMode(round);
  const isDirectBuyBonus = wagerMode?.kind === "buy-bonus";
  const bigWinThreshold = roundCost * 2n;
  const lastEvent = events.at(-1);
  const hardCapReached =
    lastEvent?.payload.kind === "round-completed" &&
    "reason" in lastEvent.payload &&
    lastEvent.payload.reason === "hard-cap";

  const featureEnteredIndex = events.findIndex(
    (event) => event.payload.kind === "feature-entered",
  );
  const hasAnyFeature = featureEnteredIndex >= 0;
  const hasGridEffects = events.some(
    (event) => event.payload.kind === "grid-transformed",
  );

  const firstRevealIndex = events.findIndex(
    (event) =>
      event.payload.kind === "grid-revealed" ||
      event.payload.kind === "cells-revealed",
  );
  const firstRevealPayload =
    firstRevealIndex >= 0 ? events[firstRevealIndex]?.payload : undefined;
  const firstCarryLockEvent = events.find(
    (event) =>
      event.payload.kind === "grid-transformed" &&
      event.payload.operation === "carry-lock",
  );
  const baseGrid: CabinetGrid =
    isDirectBuyBonus && firstCarryLockEvent?.payload.kind === "grid-transformed"
      ? firstCarryLockEvent.payload.after
      : firstRevealPayload &&
          (firstRevealPayload.kind === "grid-revealed" ||
            firstRevealPayload.kind === "cells-revealed")
        ? firstRevealPayload.columns
        : initialPreviewGrid(draft);
  const baseReveal =
    !isDirectBuyBonus &&
    (firstRevealPayload?.kind === "grid-revealed" ||
      firstRevealPayload?.kind === "cells-revealed")
      ? firstRevealPayload
      : undefined;
  const { heldCells: baseHeldCells, featureHeldCells: baseFeatureHeldCells } =
    baseReveal
      ? splitHeldFromReveal(baseReveal)
      : { heldCells: new Set<string>(), featureHeldCells: new Set<string>() };
  const baseLockedValues = baseReveal
    ? extractLockedValues(baseReveal)
    : new Map<string, bigint>();

  // 1. Base reveal events (skipped completely for direct-entry Buy Bonus rounds)
  const baseLimitIndex = hasAnyFeature ? featureEnteredIndex : events.length;
  const baseTransformIndices: number[] = [];
  if (!isDirectBuyBonus) {
    for (let i = Math.max(0, firstRevealIndex + 1); i < baseLimitIndex; i++) {
      if (events[i]?.payload.kind === "grid-transformed") {
        baseTransformIndices.push(i);
      }
    }
  }
  const firstBaseTransform = baseTransformIndices[0];
  const baseSliceEnd =
    firstBaseTransform !== undefined ? firstBaseTransform : baseLimitIndex;
  const baseSlice =
    !isDirectBuyBonus &&
    firstRevealIndex >= 0 &&
    firstRevealIndex < baseLimitIndex
      ? events.slice(firstRevealIndex + 1, baseSliceEnd)
      : [];
  const baseWins: ExtractedWins = isDirectBuyBonus
    ? { winCells: new Set<string>(), winLines: [], chips: [], totalAward: 0n }
    : extractWinsFromEvents(baseSlice, baseGrid, draft, symbols, fmt);

  // Determine the final base grid for trigger count display (initial or settled)
  const lastBaseTransformIdx = baseTransformIndices.at(-1);
  const lastBaseTransformEvent =
    lastBaseTransformIdx !== undefined
      ? events[lastBaseTransformIdx]
      : undefined;
  const baseTriggerGrid =
    lastBaseTransformEvent?.payload.kind === "grid-transformed" &&
    draft.freeSpins?.timing === "settled"
      ? lastBaseTransformEvent.payload.after
      : baseGrid;
  const holdSpinTriggerGrid =
    lastBaseTransformEvent?.payload.kind === "grid-transformed" &&
    draft.holdSpin?.timing === "settled"
      ? lastBaseTransformEvent.payload.after
      : baseGrid;

  const baseWinCells = new Set<string>(baseWins.winCells);
  let baseIsTrigger = false;
  let nearMiss = false;
  let nearMissCols: number[] = [];
  let nearMissCount = 0;
  let nearMissFeatureName = "Free Spins";
  let nearMissSymbolId = draft.freeSpins?.symbolId ?? "";
  let featureEntryTitle =
    isDirectBuyBonus && wagerMode
      ? `${formatWagerModeTitleWith(wagerMode, fmt)} · Direct entry`
      : "Feature triggered";
  let featureEntryChip =
    isDirectBuyBonus && wagerMode
      ? `Direct bonus entry · ${fmt(BigInt(wagerMode.cost))} cost`
      : "Entering bonus · Playing sub-spins…";

  if (!isDirectBuyBonus && draft.freeSpins) {
    const triggerId = draft.freeSpins.symbolId;
    const triggerName = displaySymbolName(triggerId, symbols);
    const { positions, cols } = countTriggerPositions(
      baseTriggerGrid,
      triggerId,
    );
    if (
      hasAnyFeature &&
      events.some(
        (e) =>
          e.payload.kind === "feature-entered" &&
          e.modePath.at(-1) === draft.freeSpins?.modeId,
      )
    ) {
      baseIsTrigger = true;
      for (const [col, row] of positions) {
        baseWinCells.add(`${col},${row}`);
      }
      const triggerCount =
        positions.length || triggerThreshold(draft.freeSpins);
      featureEntryTitle = `${triggerCount} ${pluralizeSymbol(triggerName, triggerCount)} · Entering bonus`;
      featureEntryChip = `${triggerCount}× ${triggerName} trigger · Playing sub-spins…`;
    } else if (
      !hasAnyFeature &&
      triggerThreshold(draft.freeSpins) >= 3 &&
      positions.length === triggerThreshold(draft.freeSpins) - 1
    ) {
      nearMiss = true;
      nearMissCount = positions.length;
      nearMissFeatureName = "Free Spins";
      nearMissSymbolId = triggerId;
      const reelCount = baseTriggerGrid.length || draftDimensions(draft).reels;
      const lastTriggerCol = cols.at(-1) ?? 1;
      nearMissCols = [];
      for (let c = lastTriggerCol + 1; c < reelCount; c++) {
        nearMissCols.push(c);
      }
    }
  }
  if (!isDirectBuyBonus && draft.holdSpin) {
    const triggerId = draft.holdSpin.symbolId;
    const triggerName = displaySymbolName(triggerId, symbols);
    const { positions, cols } = countTriggerPositions(
      holdSpinTriggerGrid,
      triggerId,
    );
    if (
      hasAnyFeature &&
      events.some(
        (e) =>
          e.payload.kind === "feature-entered" &&
          e.modePath.at(-1) === draft.holdSpin?.modeId,
      )
    ) {
      baseIsTrigger = true;
      for (const [col, row] of positions) {
        baseWinCells.add(`${col},${row}`);
      }
      if (!draft.freeSpins) {
        const triggerCount = positions.length || draft.holdSpin.entryThreshold;
        featureEntryTitle = `${triggerCount} ${pluralizeSymbol(triggerName, triggerCount)} · Entering Hold & Spin`;
        featureEntryChip = `${triggerCount}× ${triggerName} trigger · Locking coins…`;
      }
    } else if (
      !hasAnyFeature &&
      !nearMiss &&
      draft.holdSpin.entryThreshold >= 3 &&
      positions.length === draft.holdSpin.entryThreshold - 1
    ) {
      nearMiss = true;
      nearMissCount = positions.length;
      nearMissFeatureName = "Hold & Spin";
      nearMissSymbolId = triggerId;
      const reelCount =
        holdSpinTriggerGrid.length || draftDimensions(draft).reels;
      const lastTriggerCol = cols.at(-1) ?? 1;
      nearMissCols = [];
      for (let c = lastTriggerCol + 1; c < reelCount; c++) {
        nearMissCols.push(c);
      }
    }
  }

  // 2. Build unified Base Grid Effects + all Feature blocks (Free Spins and/or Hold & Spin)
  const steps: ChoreographyStep[] = [];
  let settledGrid: CabinetGrid = baseGrid;
  let settledWinCells: ReadonlySet<string> = baseWinCells;
  let settledWinLines: readonly CabinetPayline[] = baseWins.winLines;
  let settledHeldCells: ReadonlySet<string> = baseHeldCells;
  let settledFeatureHeldCells: ReadonlySet<string> = baseFeatureHeldCells;
  let settledLockedValues: ReadonlyMap<string, bigint> = baseLockedValues;
  let settledChangedCells: ReadonlySet<string> = new Set();
  let settledIsTrigger = baseIsTrigger;
  let hasFreeSpins = false;
  let hasHoldSpin = false;
  let freeSpinCount = 0;
  let holdSpinCount = 0;
  let holdSpinResetCount = 0;
  let fullGridBonusAmount = 0n;
  let deferredCoinsCount = 0;
  let deferredCoinsTotal = 0n;
  let gridEffectStepCount = 0;

  // 2a. Base Grid Effects steps (before first feature entry or standalone)
  const totalBaseTransforms = baseTransformIndices.length;
  let baseChain = 0;
  let precedingBaseEvents = baseSlice;
  for (let idx = 0; idx < baseTransformIndices.length; idx++) {
    const eventIndex = baseTransformIndices[idx];
    if (eventIndex === undefined) continue;
    const transformEvent = events[eventIndex];
    if (!transformEvent || transformEvent.payload.kind !== "grid-transformed") {
      continue;
    }
    const nextEnd = baseTransformIndices[idx + 1] ?? baseLimitIndex;
    const stepEvents = events.slice(eventIndex + 1, nextEnd);
    if (transformEvent.payload.operation === "cascade") baseChain += 1;
    const step = buildGridTransformStep({
      transformEvent,
      transform: transformEvent.payload,
      stepEvents,
      draft,
      symbols,
      fmt,
      inFeature: false,
      previousHeldCells: settledHeldCells,
      previousLockedValues: settledLockedValues,
      precedingEvents: precedingBaseEvents,
      chainIndex: baseChain,
      stepIndex: idx + 1,
      totalBaseSteps: totalBaseTransforms,
      activeMultiplier: 1,
      multiplierBeforeStep: 1,
      bigWinThreshold,
    });
    precedingBaseEvents = stepEvents;
    steps.push(step);
    gridEffectStepCount += 1;
    settledGrid = step.grid;
    settledWinCells = step.winCells;
    settledWinLines = step.winLines;
    settledHeldCells = step.heldCells;
    settledFeatureHeldCells = step.featureHeldCells;
    settledLockedValues = step.lockedValues;
    settledChangedCells = step.changedCells;
    settledIsTrigger = false;
  }

  // 2b. Process every feature block sequentially (handles Free Spins, Hold & Spin, and simultaneous siblings)
  if (hasAnyFeature) {
    const settledBaseWins = {
      winCells: settledWinCells,
      winLines: settledWinLines,
    };
    let cursor = featureEnteredIndex;
    while (cursor < events.length) {
      const entryEvent = events[cursor];
      if (!entryEvent) break;
      if (entryEvent.payload.kind !== "feature-entered") {
        cursor++;
        continue;
      }

      const entrySeq = entryEvent.sequence;
      const enteredModeId = entryEvent.modePath.at(-1) ?? "";
      let counterMode: "additive" | "reset" | "symbol-conversion" =
        enteredModeId === draft.holdSpin?.modeId ? "reset" : "additive";
      let initialSpins = 0;
      let totalAwardedSpins = 0;
      let remainingAfterConsume = 0;
      let nextMultiplier = 1;
      let subSpinNumber = 0;
      let conversionProgress = 0;
      let featureExited = false;
      let currentLocked = new Map<string, bigint>();
      let featureBannerPending = true;

      // Peek ahead for counter-mode before emitting steps in this feature block.
      for (let peek = cursor + 1; peek < events.length; peek++) {
        const pe = events[peek];
        if (!pe) break;
        if (
          pe.payload.kind === "spin-started" ||
          pe.payload.kind === "feature-exited" ||
          pe.payload.kind === "round-completed"
        ) {
          break;
        }
        if (
          pe.payload.kind === "variable-set" &&
          pe.payload.scope === "feature" &&
          pe.payload.id === "counter-mode" &&
          pe.payload.value.type === "text"
        ) {
          const mode = pe.payload.value.value;
          counterMode =
            mode === "reset" || mode === "symbol-conversion"
              ? mode
              : "additive";
          break;
        }
      }

      const isResetFeature = counterMode === "reset";
      const conversionSources = isResetFeature
        ? undefined
        : draft.freeSpins?.conversion?.sources;
      if (isResetFeature) hasHoldSpin = true;
      else hasFreeSpins = true;

      const blockBanner: Omit<
        FeatureEntryBanner,
        "grid" | "winCells" | "winLines" | "isTrigger"
      > =
        isDirectBuyBonus && wagerMode
          ? isResetFeature
            ? {
                badge: `🔒 ${formatWagerModeTitleWith(wagerMode, fmt)}`,
                tone: "hold-spin",
                title: `${formatWagerModeTitleWith(wagerMode, fmt)} · Direct entry`,
                amountText: "BUY BONUS!",
                chip: `Direct Hold & Spin entry · ${fmt(BigInt(wagerMode.cost))} cost`,
              }
            : {
                badge: `★ ${formatWagerModeTitleWith(wagerMode, fmt)}`,
                tone: "feature",
                title: `${formatWagerModeTitleWith(wagerMode, fmt)} · Direct entry`,
                amountText: "BUY BONUS!",
                chip: `Direct Free Spins entry · ${fmt(BigInt(wagerMode.cost))} cost`,
              }
          : isResetFeature
            ? {
                badge: "🔒 Hold & Spin",
                tone: "hold-spin",
                title: draft.holdSpin
                  ? `${countTriggerPositions(holdSpinTriggerGrid, draft.holdSpin.symbolId).positions.length || draft.holdSpin.entryThreshold} ${pluralizeSymbol(displaySymbolName(draft.holdSpin.symbolId, symbols), draft.holdSpin.entryThreshold)} · Entering Hold & Spin`
                  : "Hold & Spin triggered",
                amountText: "HOLD & SPIN!",
                chip: draft.holdSpin
                  ? `Resetting ${draft.holdSpin.initialSpins}-respin bonus · Locking coins…`
                  : "Resetting respin bonus · Locking coins…",
              }
            : {
                badge: "★ Free Spins",
                tone: "feature",
                title: featureEntryTitle,
                amountText: "FREE SPINS!",
                chip: featureEntryChip,
              };

      const trigger = isResetFeature ? draft.holdSpin : draft.freeSpins;
      const triggerGrid = isResetFeature
        ? holdSpinTriggerGrid
        : baseTriggerGrid;
      const triggerPositions =
        !isDirectBuyBonus && trigger
          ? countTriggerPositions(triggerGrid, trigger.symbolId).positions
          : [];
      const entryWins =
        trigger?.timing === "settled" ? settledBaseWins : baseWins;
      const entryBanner: FeatureEntryBanner = {
        ...blockBanner,
        grid: triggerGrid,
        winCells: new Set([
          ...entryWins.winCells,
          ...triggerPositions.map(([col, row]) => `${col},${row}`),
        ]),
        winLines: entryWins.winLines,
        isTrigger: !isDirectBuyBonus && baseIsTrigger,
      };
      const attachBanner = (step: ChoreographyStep): ChoreographyStep => {
        if (!featureBannerPending) return step;
        featureBannerPending = false;
        return { ...step, featureEntryBanner: entryBanner };
      };

      // Settlement accumulators for this feature block
      let blockFullGridBonus = 0n;
      let blockDeferredCoinsCount = 0;
      let blockDeferredCoinsTotal = 0n;
      const blockSettledCoinCells = new Set<string>();
      let blockSettlementRunningTotal = entryEvent.runningTotal;
      let blockSettlementHardCap = false;

      cursor++;
      while (cursor < events.length) {
        const event = events[cursor];
        if (!event) break;
        const { payload } = event;
        if (payload.kind === "feature-exited") {
          featureExited = true;
          cursor++;
          break;
        }
        if (payload.kind === "round-completed") {
          if ("reason" in payload && payload.reason === "hard-cap") {
            blockSettlementHardCap = true;
            blockSettlementRunningTotal = event.runningTotal;
          }
          cursor++;
          break;
        }
        if (payload.kind === "variable-set" && payload.scope === "feature") {
          if (
            payload.id === "spins-remaining" &&
            payload.value.type === "counter"
          ) {
            if (initialSpins === 0) {
              initialSpins = payload.value.value;
              totalAwardedSpins = payload.value.value;
            }
            remainingAfterConsume = payload.value.value;
          } else if (
            payload.id === "next-multiplier" &&
            payload.value.type === "counter"
          ) {
            nextMultiplier = payload.value.value;
          }
          cursor++;
          continue;
        }
        // Entry carry-lock transform (Hold & Spin carryTriggerHolds: true)
        if (
          payload.kind === "grid-transformed" &&
          payload.operation === "carry-lock"
        ) {
          const { heldCells: carryHeld, featureHeldCells: carryFeatureHeld } =
            splitHeldFromTransform(payload);
          const carryLocked = extractLockedValues(payload);
          currentLocked = carryLocked;
          const carrySum = sumLockedValues(carryLocked);
          const carryKeys = new Set(carryLocked.keys());
          const carryStep = attachBanner({
            kind: "hold-spin",
            inFeature: true,
            featureKind: "reset",
            isReveal: false,
            grid: payload.after,
            motion: {
              operation: payload.operation,
              beforeGrid: payload.before,
              newlyLockedCells: carryKeys,
            },
            winCells: new Set(),
            winLines: [],
            heldCells: carryHeld,
            featureHeldCells: carryFeatureHeld,
            lockedValues: carryLocked,
            changedCells: carryKeys,
            hudBadge: "🔒 Hold & Spin · Carry",
            hudText: `${carryLocked.size} trigger ${carryLocked.size === 1 ? "coin" : "coins"} carried · ${remainingAfterConsume} ${remainingAfterConsume === 1 ? "respin" : "respins"} left`,
            hudMetaLabel: "Locked",
            hudMetaValue: fmt(carrySum),
            amountText:
              event.runningTotal > 0n ? `+${fmt(event.runningTotal)}` : fmt(0n),
            amountTone: "feature",
            outcomeSub: `Carried ${carryLocked.size} locked ${carryLocked.size === 1 ? "coin" : "coins"} (${fmt(carrySum)})`,
            chips: [
              {
                text: `Carry-lock · ${carryLocked.size} ${carryLocked.size === 1 ? "coin" : "coins"} (${fmt(carrySum)})`,
                tone: "hold-spin",
              },
            ],
            isWin: true,
          });
          steps.push(carryStep);
          settledGrid = carryStep.grid;
          settledWinCells = carryStep.winCells;
          settledWinLines = carryStep.winLines;
          settledHeldCells = carryStep.heldCells;
          settledFeatureHeldCells = carryStep.featureHeldCells;
          settledLockedValues = carryStep.lockedValues;
          settledChangedCells = carryStep.changedCells;
          settledIsTrigger = false;
          cursor++;
          continue;
        }
        // Deferred Hold & Spin settlement credits (full-grid bonus and locked coins)
        if (
          payload.kind === "award-applied" &&
          "id" in payload &&
          isFeatureSettlementAwardId(payload.id, entrySeq)
        ) {
          blockSettlementRunningTotal = event.runningTotal;
          if (payload.id === `feat-${entrySeq}-full-grid`) {
            blockFullGridBonus += event.delta;
            fullGridBonusAmount += event.delta;
          } else {
            const prefix = `feat-${entrySeq}-lock-`;
            const coords = payload.id.slice(prefix.length).split("-");
            if (coords.length === 2) {
              blockSettledCoinCells.add(`${coords[0]},${coords[1]}`);
            }
            blockDeferredCoinsCount += 1;
            blockDeferredCoinsTotal += event.delta;
            deferredCoinsCount += 1;
            deferredCoinsTotal += event.delta;
          }
          cursor++;
          continue;
        }
        if (payload.kind === "spin-started") {
          subSpinNumber += 1;
          if (isResetFeature) holdSpinCount += 1;
          else freeSpinCount += 1;
          let activeMultiplier = nextMultiplier;
          const remainingAtSpinStart = remainingAfterConsume;
          const spinEvents: PlaybackEvent[] = [];
          let subGrid: CabinetGrid = settledGrid;
          let revealHeld: Set<string> = new Set();
          let revealFeatureHeld: Set<string> = new Set();
          let revealLocked: Map<string, bigint> = new Map(currentLocked);
          let spinRunningTotal = event.runningTotal;
          let retriggeredSpins = 0;
          let resetToSpins = 0;
          let updatedNextMult = activeMultiplier;
          let subHardCap = false;

          cursor++;
          while (cursor < events.length) {
            const inner = events[cursor];
            if (!inner) break;
            const innerPayload = inner.payload;
            if (
              innerPayload.kind === "spin-started" ||
              innerPayload.kind === "feature-exited"
            ) {
              break;
            }
            // Stop before deferred Hold & Spin settlement credits so they get their own settlement step.
            if (
              innerPayload.kind === "award-applied" &&
              "id" in innerPayload &&
              isFeatureSettlementAwardId(innerPayload.id, entrySeq)
            ) {
              break;
            }
            if (innerPayload.kind === "round-completed") {
              subHardCap =
                "reason" in innerPayload && innerPayload.reason === "hard-cap";
              spinRunningTotal = inner.runningTotal;
              spinEvents.push(inner);
              break;
            }
            if (
              innerPayload.kind === "variable-set" &&
              innerPayload.id === "conversion-progress" &&
              innerPayload.value.type === "counter"
            ) {
              conversionProgress = innerPayload.value.value;
            }
            if (
              innerPayload.kind === "variable-set" &&
              innerPayload.scope === "feature" &&
              innerPayload.id === "spins-remaining" &&
              innerPayload.value.type === "counter"
            ) {
              if (innerPayload.value.value > remainingAfterConsume) {
                if (isResetFeature) {
                  resetToSpins = innerPayload.value.value;
                  holdSpinResetCount += 1;
                } else {
                  retriggeredSpins =
                    innerPayload.value.value - remainingAfterConsume;
                  totalAwardedSpins += retriggeredSpins;
                }
                remainingAfterConsume = innerPayload.value.value;
                cursor++;
                continue;
              }
              // Decreasing spins-remaining belongs to the NEXT sub-spin consumption or full-grid early zeroing.
              break;
            }
            if (
              innerPayload.kind === "variable-set" &&
              (innerPayload.scope === "spin" ||
                innerPayload.scope === "feature") &&
              innerPayload.id === "current-multiplier" &&
              innerPayload.value.type === "counter"
            ) {
              if (
                !spinEvents.some((e) => e.payload.kind === "grid-transformed")
              ) {
                activeMultiplier = innerPayload.value.value;
              }
            } else if (
              innerPayload.kind === "variable-set" &&
              innerPayload.scope === "feature" &&
              innerPayload.id === "next-multiplier" &&
              innerPayload.value.type === "counter"
            ) {
              updatedNextMult = innerPayload.value.value;
              nextMultiplier = updatedNextMult;
            } else if (
              innerPayload.kind === "grid-revealed" ||
              innerPayload.kind === "cells-revealed"
            ) {
              subGrid = innerPayload.columns;
              const split = splitHeldFromReveal(innerPayload);
              revealHeld = split.heldCells;
              revealFeatureHeld = split.featureHeldCells;
              revealLocked = extractLockedValues(innerPayload);
              currentLocked = new Map(revealLocked);
            }
            spinEvents.push(inner);
            spinRunningTotal = inner.runningTotal;
            cursor++;
          }

          // Partition spinEvents into initial reveal segment + zero or more inner grid-transformed steps.
          const innerTransformIndices: number[] = [];
          for (let i = 0; i < spinEvents.length; i++) {
            if (spinEvents[i]?.payload.kind === "grid-transformed") {
              innerTransformIndices.push(i);
            }
          }
          const firstInnerTransform = innerTransformIndices[0];
          const revealSlice =
            firstInnerTransform !== undefined
              ? spinEvents.slice(0, firstInnerTransform)
              : spinEvents;
          const revealEndEvent = revealSlice.at(-1) ?? event;
          const revealRunningTotal = revealEndEvent.runningTotal;
          const hasInnerTransforms = innerTransformIndices.length > 0;
          const revealWins = extractWinsFromEvents(
            revealSlice,
            subGrid,
            draft,
            symbols,
            fmt,
          );
          const totalKnown = Math.max(totalAwardedSpins, subSpinNumber);
          const conversion =
            conversionSources &&
            conversionStatus(conversionSources, conversionProgress, symbols);
          const notes: string[] = [];
          if (revealWins.totalAward > 0n) {
            notes.push(`Spin win +${fmt(revealWins.totalAward)}`);
          } else if (isResetFeature) {
            notes.push(
              `${revealLocked.size} locked ${revealLocked.size === 1 ? "coin" : "coins"} (${fmt(sumLockedValues(revealLocked))})`,
            );
          } else if (revealFeatureHeld.size > 0) {
            notes.push(
              `${revealFeatureHeld.size} sticky ${revealFeatureHeld.size === 1 ? "cell" : "cells"} carried`,
            );
          } else {
            notes.push("No win on this free spin");
          }
          if (!hasInnerTransforms && retriggeredSpins > 0) {
            notes.push(
              addedSpinsNote(retriggeredSpins, conversion !== undefined),
            );
          }
          if (!hasInnerTransforms && resetToSpins > 0) {
            notes.push(`Counter reset to ${resetToSpins}`);
          }
          if (!hasInnerTransforms && subHardCap) {
            notes.push(`Hard cap reached at ${fmt(spinRunningTotal)}`);
          } else if (
            !hasInnerTransforms &&
            updatedNextMult > activeMultiplier &&
            remainingAfterConsume > 0
          ) {
            notes.push(`Next mult ${updatedNextMult}×`);
          }

          const revealChips: OutcomeChip[] = [...revealWins.chips];
          if (isResetFeature && revealLocked.size > 0) {
            revealChips.push({
              text: `${revealLocked.size} locked · ${fmt(sumLockedValues(revealLocked))}`,
              tone: "hold-spin",
            });
          } else if (revealFeatureHeld.size > 0) {
            revealChips.push({
              text: `${revealFeatureHeld.size} sticky`,
              tone: "feature",
            });
          }
          if (!hasInnerTransforms && retriggeredSpins > 0) {
            revealChips.push({
              text: addedSpinsText(retriggeredSpins, conversion !== undefined),
              tone: "feature",
            });
          }
          if (!hasInnerTransforms && conversion !== undefined) {
            revealChips.push({ text: conversion, tone: "feature" });
          }
          if (!hasInnerTransforms && resetToSpins > 0) {
            revealChips.push({
              text: `Reset → ${resetToSpins} ${resetToSpins === 1 ? "respin" : "respins"}`,
              tone: "hold-spin",
            });
          }
          if (!hasInnerTransforms && subHardCap) {
            revealChips.push({
              text: `Hard cap · ${fmt(spinRunningTotal)}`,
              tone: "win",
            });
          }
          if (revealChips.length === 0) {
            revealChips.push({ text: "No accepted wins", tone: "muted" });
          }

          const revealRemaining =
            isResetFeature && !hasInnerTransforms && resetToSpins > 0
              ? resetToSpins
              : remainingAtSpinStart;

          const revealStep = attachBanner({
            kind: isResetFeature ? "hold-spin" : "free-spin",
            inFeature: true,
            featureKind: counterMode,
            isReveal: true,
            grid: subGrid,
            winCells: revealWins.winCells,
            winLines: revealWins.winLines,
            heldCells: revealHeld,
            featureHeldCells: revealFeatureHeld,
            lockedValues: revealLocked,
            changedCells: new Set(),
            hudBadge: isResetFeature ? "🔒 Hold & Spin" : "★ Free Spins",
            hudText: isResetFeature
              ? `Respin #${subSpinNumber} · ${revealRemaining} ${revealRemaining === 1 ? "respin" : "respins"} left · ${revealLocked.size} locked${activeMultiplier > 1 ? ` · ${activeMultiplier}×` : ""}`
              : `Free Spin ${subSpinNumber} of ${totalKnown} · ${conversion ?? `${activeMultiplier}× mult`}`,
            hudMetaLabel: isResetFeature ? "Locked" : "Running",
            hudMetaValue: isResetFeature
              ? fmt(sumLockedValues(revealLocked))
              : `+${fmt(revealRunningTotal)}`,
            amountText:
              revealRunningTotal > 0n ? `+${fmt(revealRunningTotal)}` : fmt(0n),
            amountTone: "feature",
            outcomeSub: notes.join(" · "),
            chips: revealChips,
            ...(!hasInnerTransforms &&
            retriggeredSpins > 0 &&
            conversion === undefined
              ? { isRetrigger: true }
              : {}),
            ...(!hasInnerTransforms && resetToSpins > 0
              ? { isReset: true }
              : {}),
            ...(!hasInnerTransforms && subHardCap ? { isHardCap: true } : {}),
            isWin:
              revealWins.totalAward > 0n ||
              (!hasInnerTransforms && retriggeredSpins > 0) ||
              (!hasInnerTransforms && resetToSpins > 0),
          });
          steps.push(revealStep);
          settledGrid = revealStep.grid;
          settledWinCells = revealStep.winCells;
          settledWinLines = revealStep.winLines;
          settledHeldCells = revealStep.heldCells;
          settledFeatureHeldCells = revealStep.featureHeldCells;
          settledLockedValues = revealStep.lockedValues;
          settledChangedCells = revealStep.changedCells;
          settledIsTrigger = false;

          // Emit inner Grid Effects steps inside this feature spin (lock, cascades, sticky holds, collects, etc.)
          let stepMult = activeMultiplier;
          let cascadeCounter = 0;
          let chainIndex = 0;
          let prevLocked = new Map(revealLocked);
          let previousHeld: ReadonlySet<string> = revealHeld;
          let precedingInnerEvents = revealSlice;
          for (let t = 0; t < innerTransformIndices.length; t++) {
            const tIdx = innerTransformIndices[t];
            if (tIdx === undefined) continue;
            const tEvent = spinEvents[tIdx];
            if (!tEvent || tEvent.payload.kind !== "grid-transformed") continue;
            const nextIdx = innerTransformIndices[t + 1] ?? spinEvents.length;
            const tStepEvents = spinEvents.slice(tIdx + 1, nextIdx);
            const multBefore = stepMult;
            for (const se of tStepEvents) {
              if (
                se.payload.kind === "variable-set" &&
                (se.payload.scope === "feature" ||
                  se.payload.scope === "spin") &&
                se.payload.id === "current-multiplier" &&
                se.payload.value.type === "counter"
              ) {
                stepMult = se.payload.value.value;
              }
            }
            if (
              tEvent.payload.operation === "cascade" ||
              tEvent.payload.operation === "respin"
            ) {
              cascadeCounter += 1;
            }
            if (tEvent.payload.operation === "cascade") chainIndex += 1;
            const isLastInner = t === innerTransformIndices.length - 1;
            const innerStep = buildGridTransformStep({
              transformEvent: tEvent,
              transform: tEvent.payload,
              stepEvents: tStepEvents,
              draft,
              symbols,
              fmt,
              inFeature: true,
              featureKind: counterMode,
              previousLockedValues: prevLocked,
              previousHeldCells: previousHeld,
              precedingEvents: precedingInnerEvents,
              chainIndex,
              stepIndex: t + 1,
              subSpinNumber,
              totalAwardedSpins: totalKnown,
              remainingAfterConsume,
              spinCascadeIndex: Math.max(1, cascadeCounter),
              activeMultiplier: stepMult,
              multiplierBeforeStep: multBefore,
              retriggeredSpins: isLastInner ? retriggeredSpins : 0,
              ...(conversion !== undefined && { conversion }),
              resetToSpins: isLastInner ? resetToSpins : 0,
              bigWinThreshold,
            });
            steps.push(innerStep);
            if (!isResetFeature || tEvent.payload.operation !== "lock") {
              gridEffectStepCount += 1;
            }
            prevLocked = new Map(innerStep.lockedValues);
            previousHeld = innerStep.heldCells;
            precedingInnerEvents = tStepEvents;
            currentLocked = new Map(innerStep.lockedValues);
            settledGrid = innerStep.grid;
            settledWinCells = innerStep.winCells;
            settledWinLines = innerStep.winLines;
            settledHeldCells = innerStep.heldCells;
            settledFeatureHeldCells = innerStep.featureHeldCells;
            settledLockedValues = innerStep.lockedValues;
            settledChangedCells = innerStep.changedCells;
          }
          continue;
        }
        cursor++;
      }

      // Emit Hold & Spin Settlement step (fullGridBonus + deferred locked coin credits)
      if (
        isResetFeature &&
        (blockFullGridBonus > 0n || blockDeferredCoinsCount > 0)
      ) {
        const settleChips: OutcomeChip[] = [];
        const settleParts: string[] = [];
        if (blockFullGridBonus > 0n) {
          settleChips.push({
            text: `Full-grid bonus · +${fmt(blockFullGridBonus)}`,
            tone: "win",
          });
          settleParts.push(`Full-grid bonus +${fmt(blockFullGridBonus)}`);
        }
        if (blockDeferredCoinsCount > 0) {
          settleChips.push({
            text: `${blockDeferredCoinsCount} locked ${blockDeferredCoinsCount === 1 ? "coin" : "coins"} · +${fmt(blockDeferredCoinsTotal)}`,
            tone: "hold-spin",
          });
          settleParts.push(
            `${blockDeferredCoinsCount} coins settled (+${fmt(blockDeferredCoinsTotal)})`,
          );
        }
        if (blockSettlementHardCap) {
          settleChips.push({
            text: `Hard cap · ${fmt(blockSettlementRunningTotal)}`,
            tone: "win",
          });
          settleParts.push("Hard cap reached");
        }
        const settleWinCells = new Set<string>([
          ...blockSettledCoinCells,
          ...currentLocked.keys(),
        ]);
        const settleStep = attachBanner({
          kind: "hold-spin",
          inFeature: true,
          featureKind: "reset",
          isReveal: false,
          grid: settledGrid,
          winCells: settleWinCells,
          winLines: [],
          heldCells: settledHeldCells,
          featureHeldCells: settledFeatureHeldCells,
          lockedValues: new Map(currentLocked),
          changedCells: new Set(),
          hudBadge:
            blockFullGridBonus > 0n
              ? "🏆 Hold & Spin · Full Grid!"
              : "🔒 Hold & Spin · Settle",
          hudText: settleParts.join(" · "),
          hudMetaLabel: "Running",
          hudMetaValue: `+${fmt(blockSettlementRunningTotal)}`,
          amountText:
            blockSettlementRunningTotal > 0n
              ? `+${fmt(blockSettlementRunningTotal)}`
              : fmt(0n),
          amountTone: blockFullGridBonus > 0n ? "big" : "feature",
          outcomeSub: settleParts.join(" · "),
          chips: settleChips,
          ...(blockFullGridBonus > 0n ? { isFullGridBonus: true } : {}),
          ...(blockSettlementHardCap ? { isHardCap: true } : {}),
          isWin: true,
        });
        steps.push(settleStep);
        settledWinCells = settleWinCells;
      }

      // Feature-scoped sticky holds and locked coin values clear on feature-exited.
      if (featureExited) {
        settledHeldCells = new Set();
        settledFeatureHeldCells = new Set();
        settledLockedValues = new Map();
        settledChangedCells = new Set();
      }
    }
  }

  // 3. Settled summary & chips
  const settledChips: OutcomeChip[] = [];
  if (wagerMode?.kind === "ante-bet") {
    settledChips.push({
      text: formatWagerModeTitleWith(wagerMode, fmt),
      tone: "muted",
    });
  }
  if (hasFreeSpins) {
    if (isDirectBuyBonus && wagerMode) {
      settledChips.push({
        text: `${formatWagerModeTitleWith(wagerMode, fmt)} · ${freeSpinCount} ${freeSpinCount === 1 ? "spin" : "spins"}`,
        tone: "feature",
      });
    } else {
      const triggerName = draft.freeSpins
        ? displaySymbolName(draft.freeSpins.symbolId, symbols)
        : "Scatter";
      const triggerCount = draft.freeSpins
        ? countTriggerPositions(baseTriggerGrid, draft.freeSpins.symbolId)
            .positions.length || triggerThreshold(draft.freeSpins)
        : 3;
      settledChips.push({
        text: `${triggerCount} ${pluralizeSymbol(triggerName, triggerCount)} · ${freeSpinCount} ${freeSpinCount === 1 ? "spin" : "spins"}`,
        tone: "feature",
      });
    }
    const retriggerSteps = steps.filter((s) => s.isRetrigger).length;
    if (retriggerSteps > 0) {
      settledChips.push({
        text: `${retriggerSteps} ${retriggerSteps === 1 ? "retrigger" : "retriggers"}`,
        tone: "feature",
      });
    }
  }
  if (hasHoldSpin) {
    const holdSpinLabel =
      isDirectBuyBonus && wagerMode
        ? holdSpinCount === 0
          ? `${formatWagerModeTitleWith(wagerMode, fmt)} · Full-grid instant settle`
          : `${formatWagerModeTitleWith(wagerMode, fmt)} (${holdSpinCount} ${holdSpinCount === 1 ? "respin" : "respins"}${holdSpinResetCount > 0 ? ` · ${holdSpinResetCount} ${holdSpinResetCount === 1 ? "reset" : "resets"}` : ""})`
        : `Hold & Spin (${holdSpinCount} ${holdSpinCount === 1 ? "respin" : "respins"}${holdSpinResetCount > 0 ? ` · ${holdSpinResetCount} ${holdSpinResetCount === 1 ? "reset" : "resets"}` : ""})`;
    settledChips.push({
      text: holdSpinLabel,
      tone: "hold-spin",
    });
    if (fullGridBonusAmount > 0n) {
      settledChips.push({
        text: `Full-grid bonus · +${fmt(fullGridBonusAmount)}`,
        tone: "win",
      });
    }
    if (deferredCoinsCount > 0) {
      settledChips.push({
        text: `${deferredCoinsCount} locked ${deferredCoinsCount === 1 ? "coin" : "coins"} · +${fmt(deferredCoinsTotal)}`,
        tone: "hold-spin",
      });
    }
  }
  if (hasAnyFeature && gridEffectStepCount > 0) {
    settledChips.push({
      text: `${gridEffectStepCount} grid ${gridEffectStepCount === 1 ? "effect" : "effects"}`,
      tone: "feature",
    });
  } else if (!hasAnyFeature && hasGridEffects) {
    const lastStep = steps.at(-1);
    if (lastStep) {
      settledChips.push(...lastStep.chips.slice(0, 3));
    }
  } else if (!hasAnyFeature) {
    settledChips.push(...baseWins.chips.slice(0, 3));
  }

  if (hardCapReached) {
    settledChips.push({
      text: hasFreeSpins
        ? `hard stop at ${fmt(round.payout)}`
        : `Hard cap · ${fmt(round.payout)}`,
      compactHidden: hasFreeSpins,
      tone: "win",
    });
  } else if (round.playback.maximumReturn) {
    const { policy, rawAward, creditedAward } = round.playback.maximumReturn;
    if (creditedAward < rawAward) {
      settledChips.push({
        text: `Capped (${policy.kind}) · ${fmt(creditedAward)}`,
        tone: "win",
      });
    }
  }

  if (settledChips.length === 0) {
    if (nearMiss && nearMissSymbolId) {
      const triggerName = displaySymbolName(nearMissSymbolId, symbols);
      settledChips.push({
        text: `${nearMissCount} ${pluralizeSymbol(triggerName, nearMissCount)} · 1 short of ${nearMissFeatureName}`,
        tone: "nearmiss",
      });
    } else {
      settledChips.push({ text: "No accepted wins", tone: "muted" });
    }
  }

  const returnNote =
    wagerMode !== undefined
      ? ` · ${formatReturnOnCost(round.payout, roundCost)}`
      : "";
  const settledSub =
    isDirectBuyBonus && wagerMode
      ? hardCapReached
        ? `${formatWagerModeTitleWith(wagerMode, fmt)} complete · Hard cap${returnNote}`
        : fullGridBonusAmount > 0n
          ? `${formatWagerModeTitleWith(wagerMode, fmt)} · Full-grid bonus!${returnNote}`
          : `${formatWagerModeTitleWith(wagerMode, fmt)} complete${returnNote}`
      : hasFreeSpins && hasHoldSpin
        ? hardCapReached
          ? "Free Spins + Hold & Spin complete · Hard cap"
          : "Free Spins + Hold & Spin complete"
        : hasHoldSpin
          ? hardCapReached
            ? "Hold & Spin complete · Hard cap"
            : fullGridBonusAmount > 0n
              ? "Hold & Spin · Full-grid bonus!"
              : "Hold & Spin complete"
          : hasFreeSpins
            ? gridEffectStepCount > 0
              ? "Free Spins + Grid Effects complete"
              : "Free Spins complete"
            : hasGridEffects
              ? hardCapReached
                ? "Grid Effects complete · Hard cap"
                : `Grid Effects complete (${steps.length} ${steps.length === 1 ? "step" : "steps"})`
              : round.payout > roundCost
                ? `Profitable round${returnNote}`
                : round.payout === roundCost
                  ? `Break-even${returnNote}`
                  : round.payout > 0n
                    ? `Partial return${returnNote}`
                    : "No win";

  return {
    isDirectBuyBonus,
    wagerMicros: roundCost,
    ...(wagerMode !== undefined ? { wagerMode } : {}),
    baseGrid,
    baseWinCells,
    baseWinLines: baseWins.winLines,
    baseHeldCells,
    baseFeatureHeldCells,
    baseLockedValues,
    baseIsTrigger,
    nearMiss,
    nearMissCols,
    nearMissCount,
    hasFreeSpins,
    hasHoldSpin,
    hasAnyFeature,
    hasGridEffects,
    freeSpinCount,
    holdSpinCount,
    holdSpinResetCount,
    fullGridBonusAmount,
    deferredCoinsCount,
    deferredCoinsTotal,
    gridEffectStepCount,
    featureEntryTitle,
    featureEntryChip,
    steps,
    settledGrid,
    settledWinCells,
    settledWinLines,
    settledHeldCells,
    settledFeatureHeldCells,
    settledLockedValues,
    settledChangedCells,
    settledIsTrigger,
    hardCapReached,
    settledSub,
    settledChips,
  };
}
