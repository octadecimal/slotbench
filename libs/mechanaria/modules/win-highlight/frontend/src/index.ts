import { createRunning, defineModule } from "mechanaria-engine-core/contract";
import { atLeastMultiple } from "mechanaria-engine-core/engine";
import { clock } from "mechanaria-engine-core/systems/clock";
import { audio } from "mechanaria-engine-core/systems/frontend/audio";
import {
  stage,
  type Box,
  type Shape,
} from "mechanaria-engine-core/systems/frontend/stage";
import descriptor from "./descriptor.json" with { type: "json" };
import { mergedOpenings } from "./openings.ts";
export { mergedOpenings };

/** A reel and a row, both from 0. */
type Position = readonly [reel: number, row: number];

interface Active {
  readonly stop: () => void;
  readonly end: () => void;
}

const fadeShare = 0.15;
const cellFadeMs = 160;
const sheetFadeMs = 350;
const leaveMs = 700;
const dimOpacity = 0.55;
const mediumSheet = 0.22;
const bigSheet = 0.46;

const easeInOut = (u: number) =>
  u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2;
const easeOut = (u: number) => 1 - (1 - u) * (1 - u);

export const winHighlight = defineModule(descriptor, (context, descriptor) => {
  const { model, references, settings } = context;
  const time = settings["time"] as number;
  const maxTime = settings["maxTime"] as number;
  const mediumLimit = settings["mediumLimit"] as number;
  const bigLimit = settings["bigLimit"] as number;
  const configuredStrength = settings["strength"] as number;

  const timer = context.system(clock);
  const sound = context.system(audio).sound(references["sound"]);
  const stageSystem = context.system(stage);
  const cells = stageSystem.element(references["cells"]);
  const drawing = cells?.attachDrawing();

  let marking: Active | undefined;
  let sheetTimer: (() => void) | undefined;
  let leaving: (() => void) | undefined;
  let kept: Position[] = [];
  let held = false;
  let replayed = false;
  let leaveLayout: (() => void) | undefined;

  let roundStrength = stageSystem.reducedMotion ? 0 : configuredStrength;
  let sheetStart: number | undefined;
  let sheetTarget = 0;
  type SheetOpening = {
    readonly previous: readonly Position[];
    readonly start: number;
    readonly duration: number;
  };
  // Marks run sequentially and each lasts at least as long as its opening, so a new mark never interrupts an active sheetOpening.
  let sheetOpening: SheetOpening | undefined;
  type CellFade = { from: number; to: number; start: number; duration: number };
  const cellFades = new Map<string, CellFade>();
  let holdTimer: (() => void) | undefined;

  const openingStateAt = (at: number) => {
    if (!sheetOpening || sheetOpening.duration <= 0) return undefined;
    const share = Math.min(
      1,
      Math.max(0, (at - sheetOpening.start) / sheetOpening.duration),
    );
    if (share >= 1) return undefined;
    return {
      previous: sheetOpening.previous,
      progress: easeInOut(share),
    };
  };

  const cellKey = (reel: number, row: number) => `${reel},${row}`;

  const cellOpacityAt = (key: string, at: number): number => {
    const fade = cellFades.get(key);
    if (!fade) return 0;
    if (fade.duration <= 0 || roundStrength === 0) return fade.to;
    const share = Math.min(1, Math.max(0, (at - fade.start) / fade.duration));
    return fade.from + (fade.to - fade.from) * easeOut(share);
  };

  const setCellTargets = (
    active: readonly Position[],
    activeTarget: number,
    otherTarget: number,
    at: number,
    activeDuration = cellFadeMs,
    otherDuration = cellFadeMs,
  ) => {
    const activeSet = new Set(active.map(([r, c]) => cellKey(r, c)));
    for (const [reel, row] of kept) {
      const key = cellKey(reel, row);
      const isActive = activeSet.has(key);
      const to = isActive ? activeTarget : otherTarget;
      const existing = cellFades.get(key);
      if (existing && existing.to === to) continue;
      // Only a brand-new box uses the arrival time; an existing box always eases over cellFadeMs.
      const duration =
        roundStrength === 0
          ? 0
          : isActive
            ? existing
              ? cellFadeMs
              : activeDuration
            : otherDuration;
      const from = existing
        ? cellOpacityAt(key, at)
        : isActive
          ? 0
          : otherTarget;
      cellFades.set(key, { from, to, start: at, duration });
    }
  };

  const snapCellTargets = (target: number) => {
    for (const [reel, row] of kept) {
      cellFades.set(cellKey(reel, row), {
        from: target,
        to: target,
        start: 0,
        duration: 0,
      });
    }
  };

  const anyCellFading = (at: number): boolean => {
    if (openingStateAt(at) !== undefined) return true;
    if (roundStrength === 0) return false;
    for (const fade of cellFades.values()) {
      if (fade.duration > 0 && at - fade.start < fade.duration) return true;
    }
    return false;
  };

  let lastLifecycle = model.read("lifecycle");
  model.subscribe(["lifecycle"], () => {
    const next = model.read("lifecycle");
    // Read reducedMotion at each new start (including a replay from rest), and keep it fixed within a running round.
    if (
      next !== lastLifecycle &&
      (next === "waiting" ||
        (next === "presenting" && lastLifecycle !== "waiting"))
    ) {
      roundStrength = stageSystem.reducedMotion ? 0 : configuredStrength;
    }
    lastLifecycle = next;
  });

  const targetSheetForRound = () => {
    const multiple = model.read("settled.winMultiple");
    if (atLeastMultiple(multiple, bigLimit)) return bigSheet;
    if (atLeastMultiple(multiple, mediumLimit)) return mediumSheet;
    return 0;
  };

  const acceptedLinesInRound = (): number => {
    const events = model.read("round.events");
    if (!Array.isArray(events)) return 1;
    const cursor = Number(model.read("round.cursor") ?? 0);
    for (let i = Math.max(0, cursor); i < events.length; i++) {
      const entry = events[i] as
        | {
            payload?: {
              kind?: string;
              candidates?: { disposition?: string }[];
            };
          }
        | undefined;
      if (entry?.payload?.kind === "win-rules-evaluated") {
        const count = (entry.payload.candidates ?? []).filter(
          (c) => c.disposition === "accepted",
        ).length;
        return Math.max(1, count);
      }
    }
    return 1;
  };

  const currentSheetOpacity = (at: number): number => {
    if (sheetTarget <= 0) return 0;
    if (sheetStart === undefined) return sheetTarget;
    const share = Math.min(1, Math.max(0, (at - sheetStart) / sheetFadeMs));
    return sheetTarget * easeInOut(share);
  };

  const drawFrom = (
    positions: readonly Position[],
    sheetAlpha: number,
    at: number,
  ) => {
    const grid = cells?.grid.cells;
    if (!grid) return;
    const shapes: Shape[] = [];

    if (sheetAlpha > 0 && cells) {
      shapes.push(
        ...sheetShapes(
          cells.scene,
          grid,
          positions,
          sheetAlpha,
          openingStateAt(at),
        ),
      );
    }

    for (const [reel, row] of positions) {
      const cell = grid[reel]?.[row];
      if (!cell) {
        throw new Error(`There is no cell in row ${row} of reel ${reel}.`);
      }
      const opacity = cellOpacityAt(cellKey(reel, row), at);
      if (opacity > 0) shapes.push(outline(cell, opacity));
    }
    drawing?.draw(shapes);
  };

  const addKept = (positions: readonly Position[]) => {
    for (const [reel, row] of positions) {
      if (!kept.some(([r, c]) => r === reel && c === row)) {
        kept.push([reel, row]);
      }
    }
  };

  const stopSheetTimer = () => {
    sheetTimer?.();
    sheetTimer = undefined;
  };

  const stopLeaving = () => {
    leaving?.();
    leaving = undefined;
  };

  const stopHoldTimer = () => {
    holdTimer?.();
    holdTimer = undefined;
  };

  const startSheetFade = () => {
    stopSheetTimer();
    if (sheetTarget <= 0 || sheetStart === undefined) return;
    if (timer.now() - sheetStart >= sheetFadeMs) return;
    sheetTimer = timer.eachFrame((at) => {
      if (marking || leaving) return;
      const alpha = currentSheetOpacity(at);
      drawFrom(kept, alpha, at);
      if (at - sheetStart! >= sheetFadeMs) {
        stopSheetTimer();
      }
    });
  };

  const showHeld = (immediate = false) => {
    stopHoldTimer();
    leaveLayout?.();
    leaveLayout = undefined;
    const now = timer.now();
    if (!held || !kept.length) {
      if (kept.length === 0) {
        drawing?.draw([]);
        return;
      }
      if (immediate) snapCellTargets(dimOpacity);
      else setCellTargets([], 0, dimOpacity, now);
      const drawNow = () => {
        const at = timer.now();
        drawFrom(kept, currentSheetOpacity(at), at);
      };
      drawNow();
      if (anyCellFading(now)) {
        holdTimer = timer.eachFrame((at) => {
          drawFrom(kept, currentSheetOpacity(at), at);
          if (!anyCellFading(at)) stopHoldTimer();
        });
      }
      leaveLayout = cells?.onLayout(drawNow);
      return;
    }
    if (immediate) snapCellTargets(1);
    else setCellTargets([], 0, 1, now);
    const drawNow = () => {
      const at = timer.now();
      drawFrom(kept, currentSheetOpacity(at), at);
    };
    drawNow();
    if (anyCellFading(now)) {
      holdTimer = timer.eachFrame((at) => {
        drawFrom(kept, currentSheetOpacity(at), at);
        if (!anyCellFading(at)) stopHoldTimer();
      });
    }
    leaveLayout = cells?.onLayout(drawNow);
    startSheetFade();
  };

  const mark = (positions: readonly Position[], duration: number) =>
    new Promise<void>((resolve) => {
      stopHoldTimer();
      const start = timer.now();
      setCellTargets(
        positions,
        1,
        dimOpacity,
        start,
        Math.min(cellFadeMs, duration * fadeShare),
        cellFadeMs,
      );
      const drawNow = (at: number) =>
        drawFrom(kept, currentSheetOpacity(at), at);
      drawNow(start);
      const leave = cells?.onLayout(() => drawNow(timer.now()));
      const stop = () => {
        leave?.();
        stopFrames();
        marking = undefined;
      };
      const end = () => {
        stop();
        showHeld();
        startSheetFade();
        resolve();
      };
      const stopFrames = timer.eachFrame((at) => {
        const share = (at - start) / duration;
        if (share >= 1) end();
        else drawNow(at);
      });
      marking = { stop, end };
      sound?.play();
    });

  const startLeaving = () => {
    stopLeaving();
    stopSheetTimer();
    stopHoldTimer();
    leaveLayout?.();
    leaveLayout = undefined;
    const start = timer.now();
    const leavingPositions = [...kept];
    const startSheetAlpha = currentSheetOpacity(start);
    const leavingOpening = openingStateAt(start);
    const startOpacities = new Map(
      leavingPositions.map(([r, c]) => {
        const key = cellKey(r, c);
        return [key, cellOpacityAt(key, start)] as const;
      }),
    );
    kept = [];
    held = false;
    sheetTarget = 0;
    sheetStart = undefined;
    sheetOpening = undefined;
    cellFades.clear();
    if (leavingPositions.length === 0 && startSheetAlpha <= 0) {
      drawing?.draw([]);
      return;
    }
    const drawFading = (at: number) => {
      const share = Math.min(1, (at - start) / leaveMs);
      const factor = 1 - easeOut(share);
      const grid = cells?.grid.cells;
      if (!grid) return;
      const shapes: Shape[] = [];
      const sheetAlpha = startSheetAlpha * factor;
      if (sheetAlpha > 0 && cells) {
        shapes.push(
          ...sheetShapes(
            cells.scene,
            grid,
            leavingPositions,
            sheetAlpha,
            leavingOpening,
          ),
        );
      }
      for (const [reel, row] of leavingPositions) {
        const cell = grid[reel]?.[row];
        if (!cell) continue;
        const opacity = (startOpacities.get(cellKey(reel, row)) ?? 0) * factor;
        if (opacity > 0) shapes.push(outline(cell, opacity));
      }
      drawing?.draw(shapes);
    };
    leaveLayout = cells?.onLayout(() => drawFading(timer.now()));
    const stopFrames = timer.eachFrame((at) => {
      if (at - start >= leaveMs) {
        stopLeaving();
        leaveLayout?.();
        leaveLayout = undefined;
        drawing?.draw([]);
      } else {
        drawFading(at);
      }
    });
    leaving = stopFrames;
  };

  const clearNow = () => {
    stopLeaving();
    stopSheetTimer();
    stopHoldTimer();
    marking?.stop();
    sound?.stop();
    leaveLayout?.();
    leaveLayout = undefined;
    replayed = false;
    kept = [];
    held = false;
    sheetTarget = 0;
    sheetStart = undefined;
    sheetOpening = undefined;
    cellFades.clear();
    drawing?.draw([]);
  };

  return {
    ...createRunning(descriptor, () => ({
      triggers: {
        async mark({ positions }) {
          stopLeaving();
          marking?.end();
          replayed = false;
          held = false;
          leaveLayout?.();
          leaveLayout = undefined;
          const list = positions as readonly Position[];
          // Validate cells before mutating kept state.
          const grid = cells?.grid.cells;
          if (grid) {
            for (const [reel, row] of list) {
              if (!grid[reel]?.[row]) {
                throw new Error(
                  `There is no cell in row ${row} of reel ${reel}.`,
                );
              }
            }
          }
          if (sheetStart === undefined) {
            sheetStart = timer.now();
            sheetTarget = targetSheetForRound();
          }
          const previousKept = kept.length > 0 ? [...kept] : [];
          const hasNewCell =
            previousKept.length > 0 &&
            list.some(
              ([reel, row]) =>
                !previousKept.some(([r, c]) => r === reel && c === row),
            );
          addKept(list);
          const lineCount = acceptedLinesInRound();
          const duration = Math.min(time, maxTime / lineCount);
          sheetOpening =
            hasNewCell && duration > 0
              ? {
                  previous: previousKept,
                  start: timer.now(),
                  duration: Math.min(cellFadeMs, duration),
                }
              : undefined;
          if (duration > 0) await mark(list, duration);
          else {
            snapCellTargets(dimOpacity);
            drawFrom(kept, currentSheetOpacity(timer.now()), timer.now());
          }
        },
        hold() {
          stopLeaving();
          marking?.end();
          replayed = false;
          held = true;
          showHeld();
        },
        clear({ soft } = {}) {
          if (soft) {
            marking?.end();
            sound?.stop();
            replayed = false;
            startLeaving();
            return;
          }
          marking?.end();
          clearNow();
        },
      },
      snap() {
        stopLeaving();
        stopSheetTimer();
        stopHoldTimer();
        marking?.stop();
        sound?.stop();
        sheetOpening = undefined;
        if (replayed) {
          replayed = false;
          showHeld(true);
          return;
        }
        clearNow();
      },
    })),
    replay: {
      remember() {
        const previousKept = [...kept];
        const previousHeld = held;
        const previousSheet = sheetTarget;
        return () => {
          stopLeaving();
          stopSheetTimer();
          stopHoldTimer();
          marking?.stop();
          replayed = true;
          kept = [...previousKept];
          held = previousHeld;
          sheetTarget = previousSheet;
          sheetStart = undefined;
          sheetOpening = undefined;
          cellFades.clear();
          showHeld(true);
        };
      },
      apply(trigger, data) {
        replayed = true;
        sheetOpening = undefined;
        if (trigger === "mark") {
          held = false;
          sheetTarget = targetSheetForRound();
          sheetStart = undefined;
          addKept(data["positions"] as readonly Position[]);
          showHeld(true);
        } else if (trigger === "hold") {
          held = true;
          sheetTarget = targetSheetForRound();
          sheetStart = undefined;
          showHeld(true);
        } else if (trigger === "clear") {
          kept = [];
          held = false;
          sheetTarget = 0;
          sheetStart = undefined;
          cellFades.clear();
          showHeld(true);
        }
      },
    },
  };
});

/**
 * Builds dark sheet shapes over `scene`, easing newly opened cells from full
 * darkness to open with two seam-free sheets while `opening` progresses.
 */
function sheetShapes(
  scene: Box,
  grid: readonly (readonly Box[])[],
  positions: readonly Position[],
  sheetAlpha: number,
  opening?: {
    readonly previous: readonly Position[];
    readonly progress: number;
  },
): Shape[] {
  if (sheetAlpha <= 0) return [];
  const firstCell = grid[0]?.[0];
  const corner = firstCell
    ? 2 * Math.min(firstCell.width, firstCell.height) * 0.05
    : 0;
  if (!opening || opening.progress >= 1 || opening.previous.length === 0) {
    return [
      {
        shape: "rectangle",
        ...scene,
        fill: "#000000",
        opacity: sheetAlpha,
        openings: mergedOpenings(grid, positions, corner),
      },
    ];
  }
  const p = Math.max(0, opening.progress);
  const b = sheetAlpha * (1 - p);
  const a = b >= 1 ? 0 : 1 - (1 - sheetAlpha) / (1 - b);
  const result: Shape[] = [];
  if (a > 0) {
    result.push({
      shape: "rectangle",
      ...scene,
      fill: "#000000",
      opacity: a,
      openings: mergedOpenings(grid, positions, corner),
    });
  }
  if (b > 0) {
    result.push({
      shape: "rectangle",
      ...scene,
      fill: "#000000",
      opacity: b,
      openings: mergedOpenings(grid, opening.previous, corner),
    });
  }
  return result;
}

/** A line just inside a cell. */
function outline(cell: Box, opacity: number): Shape {
  const lineWidth = Math.min(cell.width, cell.height) * 0.05;
  return {
    shape: "rectangle",
    x: cell.x + lineWidth,
    y: cell.y + lineWidth,
    width: cell.width - 2 * lineWidth,
    height: cell.height - 2 * lineWidth,
    corner: 2 * lineWidth,
    line: "#ffd34d",
    lineWidth,
    opacity,
  };
}
