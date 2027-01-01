import {
  cascadeStaggerMs,
  cellDropDurationMs,
  initialDropDurationMs,
  scaledMotionMs,
} from "./timing";
import {
  cellKey,
  type CellKey,
  type CellMotion,
  type GridMotionPlan,
  type MotionGrid,
  type MotionSpeed,
} from "./types";

/**
 * Rebuilds per-cell motion from playback traces. Cascades mirror Rust
 * `drop_symbols` (`libs/emotiona/contract/src/composed/engine.rs` and
 * `libs/emotiona/contract/src/grid_effects.rs`): per column, bottom-up,
 * survivors compact toward the floor and every barrier resets the floor.
 * Nothing here throws; a trace that does not fit yields a safe plan with
 * `exactMatch: false`.
 */

export interface CascadeMotionInput {
  readonly before: MotionGrid;
  readonly after: MotionGrid;
  readonly clearedKeys: ReadonlySet<CellKey>;
  /** Held / sticky cells (`heldCells`, `held`). */
  readonly barrierKeys?: ReadonlySet<CellKey> | undefined;
  /** Cells outside a staggered or masked `layout`. */
  readonly inactiveKeys?: ReadonlySet<CellKey> | undefined;
  readonly dense?: boolean | undefined;
  readonly speed: MotionSpeed;
  /** 1-based cascade counter within the spin. Defaults to 1. */
  readonly chainIndex?: number | undefined;
  readonly maxDurationMs?: number | undefined;
}

export interface InitialDropMotionInput {
  readonly reels: number;
  readonly rows: number;
  readonly barrierKeys?: ReadonlySet<CellKey> | undefined;
  readonly inactiveKeys?: ReadonlySet<CellKey> | undefined;
  readonly dense?: boolean | undefined;
  readonly speed: MotionSpeed;
  readonly maxDurationMs?: number | undefined;
}

export interface GridEffectMotionInput {
  /** `GridTransformed.operation`. */
  readonly operation: string;
  readonly before: MotionGrid;
  readonly after: MotionGrid;
  /** Trace positions. When absent or empty, cells that differ are used. */
  readonly changedKeys?: ReadonlySet<CellKey> | undefined;
  readonly barrierKeys?: ReadonlySet<CellKey> | undefined;
  readonly inactiveKeys?: ReadonlySet<CellKey> | undefined;
  /** Cells newly locked by `lock` / `carry-lock` / `hold`. */
  readonly lockedDiffKeys?: ReadonlySet<CellKey> | undefined;
  readonly dense?: boolean | undefined;
  readonly speed: MotionSpeed;
  readonly maxDurationMs?: number | undefined;
}

type Cell = string | null;
type Column = readonly Cell[];

const SUB_BARRIER_START_OPACITY = 0.25;
const EFFECT_COLUMN_STAGGER_MS = 45;
const EXPAND_ROW_STAGGER_MS = 55;
const EFFECT_DURATION_MS = {
  mystery: 320,
  expand: 280,
  collect: 300,
  lock: 240,
  clear: 180,
} as const;

const STAY: CellMotion = {
  kind: "stay",
  dropRows: 0,
  startOpacity: 1,
  durationMs: 0,
  delayMs: 0,
};
const BARRIER: CellMotion = { ...STAY, kind: "barrier" };
const EMPTY_KEYS: ReadonlySet<CellKey> = new Set();

function union(
  ...sets: readonly (ReadonlySet<CellKey> | undefined)[]
): ReadonlySet<CellKey> {
  const merged = new Set<CellKey>();
  for (const set of sets) {
    for (const key of set ?? EMPTY_KEYS) merged.add(key);
  }
  return merged;
}

function cellAt(grid: MotionGrid, col: number, row: number): Cell {
  return grid[col]?.[row] ?? null;
}

function cellAtKey(grid: MotionGrid, key: CellKey): Cell {
  const [col = -1, row = -1] = key.split(",").map(Number);
  return cellAt(grid, col, row);
}

/** Union of both grids' shapes, so mismatched traces still cover every cell. */
function forEachCell(
  before: MotionGrid,
  after: MotionGrid,
  visit: (col: number, row: number) => void,
): void {
  const reels = Math.max(before.length, after.length);
  for (let col = 0; col < reels; col += 1) {
    const rows = Math.max(before[col]?.length ?? 0, after[col]?.length ?? 0);
    for (let row = 0; row < rows; row += 1) visit(col, row);
  }
}

function sameShape(before: MotionGrid, after: MotionGrid): boolean {
  return (
    before.length === after.length &&
    before.every((column, col) => column.length === after[col]?.length)
  );
}

/** Scales delay and duration together so the cell finishes by the limit. */
function clampMotion(motion: CellMotion, maxDurationMs?: number): CellMotion {
  if (maxDurationMs === undefined || !(maxDurationMs >= 0)) {
    return motion;
  }
  const total = motion.delayMs + motion.durationMs;
  if (total <= maxDurationMs) {
    return motion;
  }
  const scale = maxDurationMs / total;
  return {
    ...motion,
    delayMs: Math.floor(motion.delayMs * scale),
    durationMs: Math.floor(motion.durationMs * scale),
  };
}

function buildPlan(
  operation: string,
  cells: Map<CellKey, CellMotion>,
  clearedKeys: ReadonlySet<CellKey>,
  exactMatch: boolean,
  maxDurationMs: number | undefined,
): GridMotionPlan {
  const fell = new Set<string>();
  for (const [key, motion] of cells) {
    cells.set(key, clampMotion(motion, maxDurationMs));
    if (
      (motion.kind === "fall" || motion.kind === "refill") &&
      motion.dropRows > 0
    ) {
      fell.add(key.slice(0, key.indexOf(",")));
    }
  }
  return {
    operation,
    cells,
    clearedKeys,
    fellColumnCount: fell.size,
    exactMatch,
  };
}

/* ------------------------------------------------------------------------ */
/* Cascades                                                                  */
/* ------------------------------------------------------------------------ */

/** For each row: the `before` row its symbol came from, or `null` if refilled. */
type Origins = readonly (number | null)[];

interface DropContext {
  readonly col: number;
  readonly isBarrier: (row: number) => boolean;
  readonly durationMs: (dropRows: number) => number;
  readonly delayMs: number;
}

/** Rust `drop_symbols` on one column after removing the cleared cells. */
function compactColumn(
  before: Column,
  isBarrier: (row: number) => boolean,
  isCleared: (row: number) => boolean,
): Origins {
  const work: (number | null)[] = before.map((symbol, row) =>
    isBarrier(row) || symbol === null || isCleared(row) ? null : row,
  );
  let bottom = work.length;
  for (let row = work.length - 1; row >= 0; row -= 1) {
    if (isBarrier(row)) {
      bottom = row;
    } else if (work[row] !== null) {
      bottom -= 1;
      const moved = work[row] ?? null;
      work[row] = work[bottom] ?? null;
      work[bottom] = moved;
    }
  }
  return work;
}

/**
 * Recovers survivors without trusting `clearedKeys`: within each segment,
 * match `after` bottom-up against the lowest unused equal `before` symbol at
 * or above it. The first unmatched slot and everything above it are refills.
 */
function matchColumn(
  before: Column,
  after: Column,
  isBarrier: (row: number) => boolean,
): Origins {
  const origins: (number | null)[] = after.map(() => null);
  forEachSegment(after.length, isBarrier, (start, end) => {
    let source = end - 1;
    for (let row = end - 1; row >= start; row -= 1) {
      const symbol = after[row] ?? null;
      if (symbol === null) return;
      let found = Math.min(source, row);
      while (found >= start && before[found] !== symbol) found -= 1;
      if (found < start) return;
      origins[row] = found;
      source = found - 1;
    }
  });
  return origins;
}

function forEachSegment(
  rows: number,
  isBarrier: (row: number) => boolean,
  visit: (start: number, end: number) => void,
): void {
  let start = 0;
  while (start < rows) {
    if (isBarrier(start)) {
      start += 1;
      continue;
    }
    let end = start;
    while (end < rows && !isBarrier(end)) end += 1;
    visit(start, end);
    start = end;
  }
}

/** Whether the reconstructed column reproduces `after` under gravity. */
function verifyColumn(
  before: Column,
  after: Column,
  origins: Origins,
  isBarrier: (row: number) => boolean,
): boolean {
  for (let row = 0; row < after.length; row += 1) {
    if (isBarrier(row)) {
      if ((before[row] ?? null) !== (after[row] ?? null)) return false;
      continue;
    }
    const origin = origins[row] ?? null;
    if (origin !== null && before[origin] !== after[row]) return false;
  }
  // Gravity never leaves an empty slot under a symbol within a segment.
  let consistent = true;
  forEachSegment(after.length, isBarrier, (start, end) => {
    let sawSymbol = false;
    for (let row = start; row < end; row += 1) {
      const filled = (after[row] ?? null) !== null;
      if (filled) sawSymbol = true;
      else if (sawSymbol) consistent = false;
    }
  });
  return consistent;
}

function dropMotions(
  after: Column,
  origins: Origins,
  context: DropContext,
  cells: Map<CellKey, CellMotion>,
): void {
  const { col, isBarrier } = context;
  const drop = (
    kind: "fall" | "refill",
    dropRows: number,
    startOpacity: number,
  ): CellMotion => ({
    kind,
    dropRows,
    startOpacity,
    durationMs: context.durationMs(dropRows),
    delayMs: context.delayMs,
    ...(kind === "refill" ? { glint: true } : {}),
  });
  for (let row = 0; row < after.length; row += 1) {
    if (isBarrier(row)) cells.set(cellKey(col, row), BARRIER);
  }
  forEachSegment(after.length, isBarrier, (start, end) => {
    let emptyCount = 0;
    for (let row = start; row < end; row += 1) {
      if (origins[row] === null) emptyCount += 1;
    }
    for (let row = start; row < end; row += 1) {
      const key = cellKey(col, row);
      const origin = origins[row] ?? null;
      if (origin !== null) {
        const dropRows = row - origin;
        cells.set(key, dropRows > 0 ? drop("fall", dropRows, 1) : STAY);
      } else if ((after[row] ?? null) === null) {
        cells.set(key, STAY);
      } else if (start === 0) {
        // Top segment: the refills enter as one stack from above the track.
        cells.set(key, drop("refill", Math.max(1, emptyCount), 1));
      } else {
        // Below a barrier: emerge from behind it.
        cells.set(
          key,
          drop(
            "refill",
            Math.max(1, row - (start - 1)),
            SUB_BARRIER_START_OPACITY,
          ),
        );
      }
    }
  });
}

export function reconstructCascadeMotion(
  input: CascadeMotionInput,
): GridMotionPlan {
  const { before, after, speed, maxDurationMs } = input;
  const chainIndex = input.chainIndex ?? 1;
  const barriers = union(input.barrierKeys, input.inactiveKeys);
  const staggerMs = cascadeStaggerMs(chainIndex, input.dense ?? false, speed);
  const durationMs = (dropRows: number): number =>
    cellDropDurationMs(dropRows, chainIndex, speed);

  const requested = new Set<CellKey>();
  for (const key of input.clearedKeys) {
    if (!barriers.has(key) && cellAtKey(before, key) !== null) {
      requested.add(key);
    }
  }

  if (sameShape(before, after)) {
    const solve = (useClearedKeys: boolean): GridMotionPlan | null => {
      const cells = new Map<CellKey, CellMotion>();
      const cleared = new Set<CellKey>();
      for (let col = 0; col < after.length; col += 1) {
        const columnBefore = before[col] ?? [];
        const columnAfter = after[col] ?? [];
        const isBarrier = (row: number): boolean =>
          barriers.has(cellKey(col, row));
        const origins = useClearedKeys
          ? compactColumn(columnBefore, isBarrier, (row) =>
              requested.has(cellKey(col, row)),
            )
          : matchColumn(columnBefore, columnAfter, isBarrier);
        if (!verifyColumn(columnBefore, columnAfter, origins, isBarrier)) {
          return null;
        }
        const used = new Set(origins);
        columnBefore.forEach((symbol, row) => {
          if (symbol !== null && !isBarrier(row) && !used.has(row)) {
            cleared.add(cellKey(col, row));
          }
        });
        dropMotions(
          columnAfter,
          origins,
          { col, isBarrier, durationMs, delayMs: col * staggerMs },
          cells,
        );
      }
      return buildPlan("cascade", cells, cleared, true, maxDurationMs);
    };
    const exact = (requested.size > 0 ? solve(true) : null) ?? solve(false);
    if (exact !== null) return exact;
  }

  // Safe fallback: changed cells re-enter one row, everything else holds.
  const cells = new Map<CellKey, CellMotion>();
  forEachCell(before, after, (col, row) => {
    const key = cellKey(col, row);
    if (cellAt(before, col, row) !== cellAt(after, col, row)) {
      cells.set(key, {
        kind: "refill",
        dropRows: 1,
        startOpacity: 1,
        durationMs: durationMs(1),
        delayMs: col * staggerMs,
        glint: true,
      });
    } else {
      cells.set(key, barriers.has(key) ? BARRIER : STAY);
    }
  });
  return buildPlan("cascade", cells, requested, false, maxDurationMs);
}

/* ------------------------------------------------------------------------ */
/* Initial and feature sub-spin reveals                                      */
/* ------------------------------------------------------------------------ */

export function reconstructInitialDropMotion(
  input: InitialDropMotionInput,
): GridMotionPlan {
  const { reels, rows, speed, maxDurationMs } = input;
  const barriers = union(input.barrierKeys, input.inactiveKeys);
  const staggerMs = cascadeStaggerMs(1, input.dense ?? false, speed);
  const durationMs = initialDropDurationMs(rows, speed);
  const cells = new Map<CellKey, CellMotion>();
  for (let col = 0; col < reels; col += 1) {
    for (let row = 0; row < rows; row += 1) {
      const key = cellKey(col, row);
      cells.set(
        key,
        barriers.has(key)
          ? BARRIER
          : {
              kind: "fall",
              dropRows: rows,
              startOpacity: 1,
              durationMs,
              delayMs: col * staggerMs,
            },
      );
    }
  }
  return buildPlan("initial", cells, EMPTY_KEYS, true, maxDurationMs);
}

/* ------------------------------------------------------------------------ */
/* Non-cascade grid effects                                                  */
/* ------------------------------------------------------------------------ */

function nearestBarrierAbove(
  col: number,
  row: number,
  barriers: ReadonlySet<CellKey>,
): number {
  for (let above = row - 1; above >= 0; above -= 1) {
    if (barriers.has(cellKey(col, above))) return above;
  }
  return -1;
}

export function reconstructGridEffectMotion(
  input: GridEffectMotionInput,
): GridMotionPlan {
  const { operation, before, after, speed, maxDurationMs } = input;
  const barriers = union(input.barrierKeys, input.inactiveKeys);
  const staggerMs = cascadeStaggerMs(1, input.dense ?? false, speed);

  const changed = new Set<CellKey>(input.changedKeys ?? EMPTY_KEYS);
  if (changed.size === 0) {
    forEachCell(before, after, (col, row) => {
      if (cellAt(before, col, row) !== cellAt(after, col, row)) {
        changed.add(cellKey(col, row));
      }
    });
  }
  const changedWhere = (
    test: (from: Cell, to: Cell) => boolean,
  ): ReadonlySet<CellKey> => {
    const matching = new Set<CellKey>();
    for (const key of changed) {
      if (test(cellAtKey(before, key), cellAtKey(after, key))) {
        matching.add(key);
      }
    }
    return matching.size > 0 ? matching : changed;
  };

  const pulse =
    (
      kind: "mystery" | "expand" | "collect" | "lock" | "clear",
    ): ((col: number, row: number) => CellMotion) =>
    (col, row) => ({
      kind,
      dropRows: 0,
      startOpacity: 1,
      durationMs: scaledMotionMs(EFFECT_DURATION_MS[kind], 1, speed),
      delayMs: scaledMotionMs(
        kind === "expand"
          ? row * EXPAND_ROW_STAGGER_MS
          : col * EFFECT_COLUMN_STAGGER_MS,
        1,
        speed,
      ),
    });
  const gravity =
    (glint: boolean): ((col: number, row: number) => CellMotion) =>
    (col, row) => {
      const above = nearestBarrierAbove(col, row, barriers);
      const dropRows = row - above;
      return {
        kind: "refill",
        dropRows,
        startOpacity: above === -1 ? 1 : SUB_BARRIER_START_OPACITY,
        durationMs: cellDropDurationMs(dropRows, 1, speed),
        delayMs: col * staggerMs,
        glint,
      };
    };

  let targets: ReadonlySet<CellKey> = changed;
  let animate: (col: number, row: number) => CellMotion;
  let cleared: ReadonlySet<CellKey> = EMPTY_KEYS;
  switch (operation) {
    case "mystery":
    case "symbol-convert":
      animate = pulse("mystery");
      break;
    case "expand":
      animate = pulse("expand");
      break;
    case "collect":
      targets = changedWhere((from, to) => from !== null && to === null);
      cleared = new Set(
        [...targets].filter((key) => cellAtKey(after, key) === null),
      );
      animate = pulse("collect");
      break;
    case "lock":
    case "carry-lock":
    case "hold":
      if (input.lockedDiffKeys !== undefined && input.lockedDiffKeys.size > 0) {
        targets = input.lockedDiffKeys;
      }
      animate = pulse("lock");
      break;
    case "symbol-leave":
    case "remove":
      targets = changedWhere((from, to) => from !== null && to === null);
      cleared = targets;
      animate = pulse("clear");
      break;
    case "refill":
      targets = changedWhere((from, to) => from === null && to !== null);
      animate = gravity(true);
      break;
    case "symbol-fall": {
      const gaps = new Set<CellKey>();
      forEachCell(before, after, (col, row) => {
        if (cellAt(before, col, row) === null) gaps.add(cellKey(col, row));
      });
      return reconstructCascadeMotion({ ...input, clearedKeys: gaps });
    }
    case "reel-shift":
      animate = () => ({
        kind: "fall",
        dropRows: 1,
        startOpacity: 1,
        durationMs: cellDropDurationMs(1, 1, speed),
        delayMs: 0,
      });
      break;
    case "respin": {
      const unblocked = new Set<CellKey>();
      forEachCell(before, after, (col, row) => {
        const key = cellKey(col, row);
        if (!barriers.has(key)) unblocked.add(key);
      });
      targets = unblocked;
      animate = gravity(false);
      break;
    }
    default:
      animate = (col) => ({
        kind: "refill",
        dropRows: 1,
        startOpacity: 1,
        durationMs: cellDropDurationMs(1, 1, speed),
        delayMs: col * staggerMs,
        glint: false,
      });
  }

  const cells = new Map<CellKey, CellMotion>();
  forEachCell(before, after, (col, row) => {
    const key = cellKey(col, row);
    if (targets.has(key)) {
      cells.set(key, animate(col, row));
    } else {
      cells.set(key, barriers.has(key) ? BARRIER : STAY);
    }
  });
  return buildPlan(operation, cells, cleared, true, maxDurationMs);
}
