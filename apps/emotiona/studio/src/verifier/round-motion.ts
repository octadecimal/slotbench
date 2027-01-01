import { isCellActive, type RoundFrame } from "@emotiona/consumer";
import {
  cellKey,
  computeCascadeTiming,
  effectStepWaitMs,
  initialDropWaitMs,
  reconstructCascadeMotion,
  reconstructGridEffectMotion,
  reconstructInitialDropMotion,
  scaledMotionMs,
  type CellMotion,
} from "../grid-motion";

type Motions = ReadonlyMap<string, CellMotion>;
const NO_WINNERS: ReadonlySet<string> = new Set();
const EFFECT_LABELS: Readonly<Partial<Record<string, string>>> = {
  mystery: "Mystery Flip",
  expand: "Reel Expand",
  collect: "Coin Collect",
  lock: "Lock",
  "carry-lock": "Carry Lock",
  hold: "Hold",
  remove: "Remove",
  refill: "Refill",
  respin: "Respin",
  "symbol-leave": "Value symbols leave",
  "symbol-fall": "Symbols fall",
  "symbol-convert": "Convert symbols",
};

export interface MotionBeat {
  readonly frame: RoundFrame;
  readonly cells?: Motions;
  readonly kind: "initial" | "highlight" | "clear" | "drop" | "effect";
  readonly label: string;
  readonly waitMs: number;
}

function barriers(frame: RoundFrame | undefined): Set<string> {
  return new Set([
    ...(frame?.spinHeld ?? []),
    ...(frame?.featureHeld ?? []),
    ...(frame?.lockedValues.keys() ?? []),
  ]);
}

function lastLanding(cells: Motions): number {
  return Math.max(
    0,
    ...Array.from(cells.values(), (cell) => cell.delayMs + cell.durationMs),
  );
}

export function frameMotion(
  frames: readonly RoundFrame[],
  index: number,
  speed: number,
  maxDurationMs?: number,
): readonly MotionBeat[] {
  const frame = frames[index];
  if (!frame) return [];
  const isReveal =
    frame.kind === "grid-revealed" || frame.kind === "cells-revealed";
  const transform = frame.transformation;
  if (!isReveal && !transform) return [];
  const { reels, rows } = frame.dimensions;
  const dense = reels >= 6 || rows >= 5;
  const inactiveKeys = new Set<string>();
  for (let col = 0; col < reels; col += 1) {
    for (let row = 0; row < rows; row += 1) {
      if (!isCellActive(frame.layout, frame.dimensions, col, row)) {
        inactiveKeys.add(cellKey(col, row));
      }
    }
  }
  const barrierKeys = barriers(frame);
  const options = { dense, barrierKeys, inactiveKeys, speed, maxDurationMs };

  if (isReveal) {
    return [
      {
        kind: "initial",
        label: "Initial Drop",
        frame,
        cells: reconstructInitialDropMotion({ ...options, reels, rows }).cells,
        waitMs: initialDropWaitMs(reels, rows, dense, speed),
      },
    ];
  }

  if (!transform) return [];
  const { operation, before, after, positions } = transform;
  const previous = frames[index - 1];
  const beforeFrame = { ...(previous ?? frame), grid: before };

  if (operation === "cascade") {
    let winningKeys: ReadonlySet<string> | undefined =
      transform.removedPositions.length > 0
        ? new Set(
            transform.removedPositions.map(([col, row]) => `${col},${row}`),
          )
        : undefined;
    let chain = 1;
    for (let i = index - 1; i >= 0; i -= 1) {
      const candidate = frames[i]!;
      if (
        candidate.kind === "spin-started" ||
        candidate.kind === "feature-entered"
      )
        break;
      if (
        candidate.kind === "win-rules-evaluated" ||
        candidate.kind === "wins-evaluated"
      ) {
        winningKeys ??= candidate.winningCellKeys;
      }
      if (candidate.transformation?.operation === "cascade") chain += 1;
    }
    const timing = computeCascadeTiming(chain, reels, dense, speed);
    const gravity = reconstructCascadeMotion({
      ...options,
      before,
      after,
      clearedKeys: winningKeys ?? NO_WINNERS,
      chainIndex: chain,
    });
    const clearMs = Math.min(timing.clearMs, maxDurationMs ?? Infinity);
    const clear = new Map<string, CellMotion>(
      Array.from(gravity.clearedKeys, (key) => [
        key,
        {
          kind: "clear",
          dropRows: 0,
          startOpacity: 1,
          durationMs: clearMs,
          delayMs: 0,
        },
      ]),
    );
    const highlight = {
      ...beforeFrame,
      winningCellKeys: winningKeys ?? NO_WINNERS,
    };
    return [
      {
        kind: "highlight",
        label: `Chain ${chain} · 1/3 Highlight`,
        frame: highlight,
        waitMs: timing.highlightMs,
      },
      {
        kind: "clear",
        label: `Chain ${chain} · 2/3 Clear`,
        frame: { ...beforeFrame, winningCellKeys: NO_WINNERS },
        cells: clear,
        waitMs: timing.clearMs,
      },
      {
        kind: "drop",
        label: `Chain ${chain} · 3/3 Gravity Drop`,
        frame,
        cells: gravity.cells,
        waitMs: Math.max(timing.dropWaitMs, lastLanding(gravity.cells)),
      },
    ];
  }

  const changedKeys = new Set(positions.map(([col, row]) => cellKey(col, row)));
  const previousBarriers = barriers(previous);
  const lockedDiffKeys = new Set(
    [...barrierKeys].filter(
      (key) =>
        !previousBarriers.has(key) ||
        frame.lockedValues.get(key) !== previous?.lockedValues.get(key),
    ),
  );
  const cells = reconstructGridEffectMotion({
    ...options,
    operation,
    before,
    after,
    changedKeys,
    lockedDiffKeys,
  }).cells;
  if (operation === "reel-shift" && transform.reelMoves) {
    return [
      {
        kind: "highlight",
        label: frame.title,
        frame: {
          ...beforeFrame,
          winningCellKeys: new Set(
            transform.reelMoves.map(([reel]) => cellKey(reel, 0)),
          ),
        },
        waitMs: scaledMotionMs(260, 1, speed),
      },
      {
        kind: "drop",
        label: frame.title,
        frame,
        cells,
        waitMs: lastLanding(cells),
      },
    ];
  }
  return [
    {
      kind: "effect",
      label: `Effect · ${EFFECT_LABELS[operation] ?? operation}`,
      frame:
        operation === "collect" ||
        operation === "remove" ||
        operation === "symbol-leave"
          ? beforeFrame
          : frame,
      cells,
      waitMs: Math.max(effectStepWaitMs(speed), lastLanding(cells)),
    },
  ];
}

export function* playtestBeats(frames: readonly RoundFrame[], speed: number) {
  for (let index = 0; index < frames.length; index += 1) {
    yield* frameMotion(frames, index, speed);
  }
}
