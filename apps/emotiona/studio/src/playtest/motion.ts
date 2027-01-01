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
  type GridMotionPlan,
} from "../grid-motion";
import { isActive, type Layout } from "../round-contract/topology";
import {
  playPlaytestCascadeClearCue,
  playPlaytestCascadeWinCue,
  playPlaytestGridEffectCue,
  playPlaytestLandTicksCue,
} from "./audio";
import type { CabinetFrameState } from "./cabinet";
import type { CabinetGrid, ChoreographyStep } from "./choreography";

export type MotionBeatKind =
  "idle" | "initial" | "highlight" | "clear" | "drop" | "effect" | "settle";

type CellState = Pick<
  CabinetFrameState,
  "heldCells" | "featureHeldCells" | "lockedValues"
>;
type MotionFrame = Partial<
  Pick<
    CabinetFrameState,
    | "grid"
    | "heldCells"
    | "featureHeldCells"
    | "lockedValues"
    | "winCells"
    | "winLines"
    | "changedCells"
    | "cellMotions"
    | "motionBeat"
    | "motionLabel"
  >
>;

interface MotionBeat {
  readonly frame: MotionFrame;
  readonly waitMs: number;
  readonly cue?: (signal: AbortSignal) => void;
}

// A beat with no cue of its own plays the step chime for a winning step, so a
// beat that must stay quiet after an earlier cue takes this one.
const silent = () => {};
const NO_CELLS: ReadonlySet<string> = new Set();
const NO_WINS = { winCells: NO_CELLS, winLines: [] };

const effectLabels: Readonly<Partial<Record<string, string>>> = {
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

export function cabinetGeometry(grid: CabinetGrid, layout: Layout | undefined) {
  const reels = Math.max(1, grid.length);
  const rows = Math.max(1, ...grid.map((column) => column.length));
  const dense = reels >= 6 || rows >= 5;
  const applicableLayout =
    layout?.heights.length === reels &&
    layout.heights.every((height) => height >= 1 && height <= rows)
      ? layout
      : undefined;
  return { reels, rows, dense, layout: applicableLayout };
}

function motionOptions(
  grid: CabinetGrid,
  layout: Layout | undefined,
  state: CellState,
  speed: number,
) {
  const {
    reels,
    rows,
    dense,
    layout: applicableLayout,
  } = cabinetGeometry(grid, layout);
  const barrierKeys = new Set([
    ...state.heldCells,
    ...state.featureHeldCells,
    ...state.lockedValues.keys(),
  ]);
  const inactiveKeys = new Set<string>();
  if (applicableLayout) {
    for (let col = 0; col < reels; col += 1) {
      for (let row = 0; row < rows; row += 1) {
        if (grid[col]?.[row] == null && !isActive(applicableLayout, [col, row]))
          inactiveKeys.add(cellKey(col, row));
      }
    }
  }
  return { reels, rows, dense, speed, barrierKeys, inactiveKeys };
}

function lastLanding(plan: GridMotionPlan): number {
  return Math.max(
    0,
    ...Array.from(
      plan.cells.values(),
      (cell) => cell.delayMs + cell.durationMs,
    ),
  );
}

export function initialDrop(
  grid: CabinetGrid,
  layout: Layout | undefined,
  state: CellState,
  speed: number,
): MotionBeat {
  const options = motionOptions(grid, layout, state, speed);
  const { reels, rows, dense } = options;
  const drop = reconstructInitialDropMotion(options);
  const { staggerMs } = computeCascadeTiming(1, reels, dense, speed);
  return {
    frame: {
      cellMotions: drop.cells,
      motionBeat: "initial",
      motionLabel: "Initial Drop",
    },
    waitMs: initialDropWaitMs(reels, rows, dense, speed),
    cue: (signal) =>
      playPlaytestLandTicksCue(drop.fellColumnCount, staggerMs, signal),
  };
}

export function stepMotion(
  step: ChoreographyStep,
  previous: CellState,
  layout: Layout | undefined,
  speed: number,
  nextOperation: string | undefined,
): readonly MotionBeat[] {
  const followedByCascade = nextOperation === "cascade";
  if (step.isReveal) {
    const drop = initialDrop(step.grid, layout, step, speed);
    return [
      {
        ...drop,
        frame: { ...drop.frame, ...(followedByCascade ? NO_WINS : {}) },
        waitMs: followedByCascade
          ? drop.waitMs
          : Math.max(drop.waitMs, scaledMotionMs(620, 1, speed)),
      },
    ];
  }

  const motion = step.motion;
  if (!motion) return [{ frame: {}, waitMs: scaledMotionMs(620, 1, speed) }];

  const { operation, beforeGrid: before, cascade } = motion;
  const after = step.grid;
  const options = motionOptions(after, layout, step, speed);
  if (motion.reelShift) {
    const { reels } = motion.reelShift;
    const headline = `Shift reels ${reels.map((reel) => reel + 1).join(", ")} down`;
    const shifted = reconstructGridEffectMotion({
      ...options,
      operation,
      before,
      after,
      changedKeys: step.changedCells,
    });
    return [
      {
        frame: {
          grid: before,
          ...NO_WINS,
          changedCells: new Set(reels.map((reel) => cellKey(reel, 0))),
          motionBeat: "highlight",
          motionLabel: headline,
        },
        waitMs: scaledMotionMs(260, 1, speed),
        cue: silent,
      },
      {
        frame: {
          ...NO_WINS,
          cellMotions: shifted.cells,
          motionBeat: "drop",
          motionLabel: headline,
        },
        waitMs: lastLanding(shifted),
        cue: (signal) => playPlaytestLandTicksCue(reels.length, 0, signal),
      },
      {
        frame: { motionBeat: "settle", motionLabel: "Score shifted grid" },
        waitMs: scaledMotionMs(620, 1, speed),
      },
    ];
  }
  if (cascade) {
    const { chainIndex, clearedCells, wins } = cascade;
    const timing = computeCascadeTiming(
      chainIndex,
      options.reels,
      options.dense,
      speed,
    );
    const gravity = reconstructCascadeMotion({
      ...options,
      before,
      after,
      clearedKeys: clearedCells,
      chainIndex,
    });
    const clear = new Map<string, CellMotion>();
    for (const key of gravity.clearedKeys) {
      clear.set(key, {
        kind: "clear",
        dropRows: 0,
        startOpacity: 1,
        durationMs: timing.clearMs,
        delayMs: 0,
      });
    }
    return [
      {
        frame: {
          grid: before,
          winCells: wins.winCells,
          winLines: wins.winLines,
          changedCells: NO_CELLS,
          motionBeat: "highlight",
          motionLabel: `Chain ${chainIndex} · 1/3 Highlight${
            wins.cascadeMultiplier === undefined
              ? ""
              : ` · ×${wins.cascadeMultiplier}`
          }`,
        },
        waitMs: timing.highlightMs,
        cue: (signal) => playPlaytestCascadeWinCue(chainIndex, signal),
      },
      {
        frame: {
          grid: before,
          ...NO_WINS,
          changedCells: NO_CELLS,
          cellMotions: clear,
          motionBeat: "clear",
          motionLabel: `Chain ${chainIndex} · 2/3 Clear`,
        },
        waitMs: timing.clearMs,
        cue: (signal) => playPlaytestCascadeClearCue(chainIndex, signal),
      },
      {
        frame: {
          ...NO_WINS,
          cellMotions: gravity.cells,
          motionBeat: "drop",
          motionLabel: `Chain ${chainIndex} · 3/3 Gravity Drop`,
        },
        waitMs: Math.max(timing.dropWaitMs, lastLanding(gravity)),
        cue: (signal) =>
          playPlaytestLandTicksCue(
            gravity.fellColumnCount,
            timing.staggerMs,
            signal,
          ),
      },
    ];
  }

  const animateBefore =
    operation === "collect" ||
    operation === "remove" ||
    operation === "symbol-leave";
  const effect = reconstructGridEffectMotion({
    ...(animateBefore
      ? motionOptions(before, layout, previous, speed)
      : options),
    operation,
    before,
    after,
    changedKeys: step.changedCells,
    lockedDiffKeys: motion.newlyLockedCells,
  });
  const effectBeat: MotionBeat = {
    frame: {
      ...(animateBefore
        ? {
            grid: before,
            heldCells: previous.heldCells,
            featureHeldCells: previous.featureHeldCells,
            lockedValues: previous.lockedValues,
            ...NO_WINS,
          }
        : {}),
      cellMotions: effect.cells,
      motionBeat: "effect",
      motionLabel: `Effect · ${effectLabels[operation] ?? operation}`,
    },
    waitMs: Math.max(effectStepWaitMs(speed), lastLanding(effect)),
    cue: (signal) => playPlaytestGridEffectCue(operation, signal),
  };
  const paid = motion.symbolLeave?.wins;
  if (paid && paid.winCells.size > 0) {
    return [
      {
        frame: {
          grid: before,
          winCells: paid.winCells,
          winLines: paid.winLines,
          changedCells: NO_CELLS,
          motionBeat: "highlight",
          motionLabel: "Highlight paid lines",
        },
        waitMs: scaledMotionMs(620, 1, speed),
        cue: silent,
      },
      effectBeat,
    ];
  }
  // `collect` and `remove` animate the grid they clear, so they settle on the
  // result and its wins. A cascade or refill shows that grid itself.
  if (
    !animateBefore ||
    followedByCascade ||
    nextOperation === "refill" ||
    nextOperation === "symbol-fall"
  )
    return [effectBeat];
  return [
    effectBeat,
    {
      frame: {
        motionBeat: "settle",
        motionLabel: effectBeat.frame.motionLabel,
      },
      waitMs: scaledMotionMs(620, 1, speed),
      cue: silent,
    },
  ];
}
