import { createRunning, defineModule } from "mechanaria-engine-core/contract";
import { atLeastMultiple } from "mechanaria-engine-core/engine";
import { clock } from "mechanaria-engine-core/systems/clock";
import { audio } from "mechanaria-engine-core/systems/frontend/audio";
import {
  stage,
  type Shape,
} from "mechanaria-engine-core/systems/frontend/stage";
import { boxRules, boxShapes, glowShape, type BoxKind } from "./boxes.ts";
import descriptor from "./descriptor.json" with { type: "json" };
import { mergedOpenings } from "./openings.ts";

/** A reel and a row, both from 0. */
type Position = readonly [reel: number, row: number];

interface KeptCell {
  readonly reel: number;
  readonly row: number;
  readonly startedAt: number;
  dimFrom: number;
  dimTo: number;
  dimChangedAt: number;
}

interface Active {
  readonly stop: () => void;
  readonly end: () => void;
}

const fadeShare = 0.15;
const sheetFadeMs = 350;
const dimEaseMs = 160;
const leaveMs = boxRules.leaveMs;
const dimOpacity = 0.55;
const mediumSheet = 0.22;
const bigSheet = 0.46;
const smallBoxFactor = 0.75;
const mediumBoxFactor = 0.9;
const bigBoxFactor = 1;

const easeInOut = (u: number) =>
  u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2;
const easeOut = (u: number) => 1 - (1 - u) * (1 - u);
const smooth = (u: number) => u * u * (3 - 2 * u);

function currentDim(cell: KeptCell, at: number): number {
  const share = Math.min(1, Math.max(0, (at - cell.dimChangedAt) / dimEaseMs));
  return cell.dimFrom + (cell.dimTo - cell.dimFrom) * easeInOut(share);
}

function updateAndReadDim(
  cell: KeptCell,
  targetDim: number,
  at: number,
  instant: boolean,
): number {
  if (instant) {
    cell.dimFrom = targetDim;
    cell.dimTo = targetDim;
    cell.dimChangedAt = at;
    return targetDim;
  }
  if (cell.dimTo !== targetDim) {
    cell.dimFrom = currentDim(cell, at);
    cell.dimTo = targetDim;
    cell.dimChangedAt = at;
  }
  return currentDim(cell, at);
}

export const winHighlight = defineModule(descriptor, (context, descriptor) => {
  const { model, references, settings } = context;
  const time = settings["time"] as number;
  const maxTime = settings["maxTime"] as number;
  const mediumLimit = settings["mediumLimit"] as number;
  const bigLimit = settings["bigLimit"] as number;
  const configuredStrength = settings["strength"] as number;
  const kind = (settings["kind"] as BoxKind | undefined) ?? "gilded";
  const color = (settings["color"] as string | undefined) ?? "#ffe9b0";

  const timer = context.system(clock);
  const sound = context.system(audio).sound(references["sound"]);
  const stageSystem = context.system(stage);
  const cells = stageSystem.element(references["cells"]);
  const glow = stageSystem.element(references["glow"]);
  const drawing = cells?.attachDrawing();
  const glowDrawing = glow?.attachDrawing();

  let marking: Active | undefined;
  let holdTimer: (() => void) | undefined;
  let leaving: (() => void) | undefined;
  let kept: KeptCell[] = [];
  let held = false;
  let replayed = false;
  let leaveLayout: (() => void) | undefined;

  let roundStrength = stageSystem.reducedMotion ? 0 : configuredStrength;
  let sheetStart: number | undefined;
  let winStart: number | undefined;
  let sheetTarget = 0;

  const readField = (name: string): unknown => {
    try {
      return model.read(name);
    } catch {
      return undefined;
    }
  };

  let lastLifecycle = readField("lifecycle");
  try {
    model.subscribe(["lifecycle"], () => {
      const next = readField("lifecycle");
      if (
        next !== lastLifecycle &&
        (next === "waiting" ||
          (next === "presenting" && lastLifecycle !== "waiting"))
      ) {
        roundStrength = stageSystem.reducedMotion ? 0 : configuredStrength;
      }
      lastLifecycle = next;
    });
  } catch {
    // Isolated tests may omit engineFields.
  }

  const targetSheetForRound = () => {
    const multiple = readField("settled.winMultiple");
    if (atLeastMultiple(multiple, bigLimit)) return bigSheet;
    if (atLeastMultiple(multiple, mediumLimit)) return mediumSheet;
    return 0;
  };

  const sizeFactorForRound = () => {
    const multiple = readField("settled.winMultiple");
    if (atLeastMultiple(multiple, bigLimit)) return bigBoxFactor;
    if (atLeastMultiple(multiple, mediumLimit)) return mediumBoxFactor;
    return smallBoxFactor;
  };

  const acceptedLinesInRound = (): number => {
    const events = readField("round.events");
    if (!Array.isArray(events)) return 1;
    const cursor = Number(readField("round.cursor") ?? 0);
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

  const drawState = (
    active: readonly Position[],
    activeOpacity: number,
    heldOpacity: number,
    sheetAlpha: number,
    at: number,
    out = 1,
  ) => {
    const grid = cells?.grid.cells;
    if (!grid) return;
    const activeSet = new Set(active.map(([r, c]) => `${r},${c}`));
    const shapes: Shape[] = [];
    const glowShapes: Shape[] = [];
    const glowGrid = glow?.grid;
    const sizeFactor = sizeFactorForRound();
    const roundWinStart = winStart ?? at;

    if (sheetAlpha > 0 && cells) {
      const firstCell = grid[0]?.[0];
      const corner = firstCell
        ? 2 * Math.min(firstCell.width, firstCell.height) * 0.05
        : 0;
      const openings = mergedOpenings(
        grid,
        kept.map(({ reel, row }) => [reel, row] as const),
        corner,
      );
      shapes.push({
        shape: "rectangle",
        ...cells.scene,
        fill: "#000000",
        opacity: sheetAlpha,
        openings,
      });
    }

    for (const cellEntry of kept) {
      const { reel, row, startedAt } = cellEntry;
      const cell = grid[reel]?.[row];
      if (!cell) {
        throw new Error(`There is no cell in row ${row} of reel ${reel}.`);
      }
      const isActive = activeSet.has(`${reel},${row}`);
      if (kind === "plain") {
        const opacity = isActive ? activeOpacity : heldOpacity;
        if (opacity > 0) {
          shapes.push(
            ...boxShapes({
              kind: "plain",
              color,
              cell,
              reel,
              now: at,
              startedAt,
              winStart: roundWinStart,
              strength: roundStrength,
              sizeFactor,
              out: opacity,
              lineDim: 1,
            }),
          );
        }
        continue;
      }

      const targetDim = held ? 1 : isActive ? 1 : dimOpacity;
      const lineDim = updateAndReadDim(
        cellEntry,
        targetDim,
        at,
        roundStrength === 0,
      );
      const input = {
        kind,
        color,
        cell,
        reel,
        now: at,
        startedAt,
        winStart: roundWinStart,
        strength: roundStrength,
        sizeFactor,
        out,
        lineDim,
      };
      shapes.push(...boxShapes(input));

      const glowCell = glowGrid?.cells[reel]?.[row];
      if (glowGrid && glowCell) {
        const shape = glowShape({ ...input, cell: glowCell }, glowGrid.opening);
        if (shape) glowShapes.push(shape);
      }
    }

    drawing?.draw(shapes);
    glowDrawing?.draw(glowShapes);
  };

  const addKept = (positions: readonly Position[], now: number) => {
    for (const [reel, row] of positions) {
      if (!kept.some((entry) => entry.reel === reel && entry.row === row)) {
        kept.push({
          reel,
          row,
          startedAt:
            kind === "plain" || roundStrength === 0 || now === -Infinity
              ? now
              : now + reel * boxRules.columnStaggerMs,
          dimFrom: 1,
          dimTo: 1,
          dimChangedAt: now,
        });
      }
    }
  };

  const stopHoldTimer = () => {
    holdTimer?.();
    holdTimer = undefined;
  };

  const stopLeaving = () => {
    leaving?.();
    leaving = undefined;
  };

  const startHoldAnimation = () => {
    stopHoldTimer();
    const needsSheetFade =
      sheetTarget > 0 &&
      sheetStart !== undefined &&
      timer.now() - sheetStart < sheetFadeMs;
    const needsBoxFrames = kind !== "plain" && roundStrength > 0;
    if (!needsSheetFade && !needsBoxFrames) return;

    holdTimer = timer.eachFrame((at) => {
      if (marking || leaving) return;
      const alpha = currentSheetOpacity(at);
      drawState([], 0, held ? 1 : dimOpacity, alpha, at);
      if (
        !needsBoxFrames &&
        sheetStart !== undefined &&
        at - sheetStart >= sheetFadeMs
      ) {
        stopHoldTimer();
      }
    });
  };

  const showHeld = (animate = true) => {
    leaveLayout?.();
    leaveLayout = undefined;
    if (!held || !kept.length) {
      if (kept.length === 0) {
        drawing?.draw([]);
        glowDrawing?.draw([]);
        return;
      }
      const now = animate ? timer.now() : (winStart ?? timer.now());
      const alpha = currentSheetOpacity(now);
      drawState([], 0, dimOpacity, alpha, now);
      leaveLayout = cells?.onLayout(() => {
        const at = animate ? timer.now() : (winStart ?? timer.now());
        drawState([], 0, dimOpacity, currentSheetOpacity(at), at);
      });
      return;
    }
    const drawNow = () => {
      const at = animate ? timer.now() : (winStart ?? timer.now());
      drawState([], 0, 1, currentSheetOpacity(at), at);
    };
    drawNow();
    leaveLayout = cells?.onLayout(drawNow);
    if (animate) startHoldAnimation();
  };

  const mark = (positions: readonly Position[], duration: number) =>
    new Promise<void>((resolve) => {
      const start = timer.now();
      let activeOpacity = roundStrength === 0 ? 1 : 0;
      const drawNow = (at: number) =>
        drawState(
          positions,
          activeOpacity,
          dimOpacity,
          currentSheetOpacity(at),
          at,
        );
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
        startHoldAnimation();
        resolve();
      };
      const stopFrames = timer.eachFrame((at) => {
        const share = (at - start) / duration;
        if (share >= 1) end();
        else {
          activeOpacity =
            roundStrength === 0 ? 1 : easeOut(Math.min(1, share / fadeShare));
          drawNow(at);
        }
      });
      marking = { stop, end };
      sound?.play();
    });

  const startLeaving = () => {
    stopLeaving();
    stopHoldTimer();
    leaveLayout?.();
    leaveLayout = undefined;
    const start = timer.now();
    const startBoxOpacity = held ? 1 : dimOpacity;
    const startSheetAlpha = currentSheetOpacity(start);
    if (kept.length === 0 && startSheetAlpha <= 0) {
      drawing?.draw([]);
      glowDrawing?.draw([]);
      return;
    }
    const drawFading = (at: number) => {
      const share = Math.min(1, (at - start) / leaveMs);
      const out = kind === "plain" ? 1 - easeOut(share) : 1 - smooth(share);
      drawState([], 0, startBoxOpacity * out, startSheetAlpha * out, at, out);
    };
    leaveLayout = cells?.onLayout(() => drawFading(timer.now()));
    const stopFrames = timer.eachFrame((at) => {
      if (at - start >= leaveMs) {
        stopLeaving();
        leaveLayout?.();
        leaveLayout = undefined;
        kept = [];
        held = false;
        sheetTarget = 0;
        sheetStart = undefined;
        winStart = undefined;
        drawing?.draw([]);
        glowDrawing?.draw([]);
      } else {
        drawFading(at);
      }
    });
    leaving = stopFrames;
  };

  const clearNow = () => {
    stopLeaving();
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
    winStart = undefined;
    drawing?.draw([]);
    glowDrawing?.draw([]);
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
          const now = timer.now();
          if (sheetStart === undefined) {
            sheetStart = now;
            winStart = now;
            sheetTarget = targetSheetForRound();
          }
          addKept(list, now);
          const lineCount = acceptedLinesInRound();
          const duration = Math.min(time, maxTime / lineCount);
          if (duration > 0) await mark(list, duration);
          else {
            drawState([], 0, dimOpacity, currentSheetOpacity(now), now);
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
        stopHoldTimer();
        marking?.stop();
        sound?.stop();
        if (replayed) {
          replayed = false;
          showHeld(false);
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
        const previousWinStart = winStart;
        return () => {
          stopLeaving();
          stopHoldTimer();
          marking?.stop();
          replayed = true;
          kept = [...previousKept];
          held = previousHeld;
          sheetTarget = previousSheet;
          sheetStart = undefined;
          winStart = previousWinStart;
          showHeld(false);
        };
      },
      apply(trigger, data) {
        replayed = true;
        if (trigger === "mark") {
          held = false;
          sheetTarget = targetSheetForRound();
          sheetStart = undefined;
          winStart ??= timer.now();
          addKept(data["positions"] as readonly Position[], -Infinity);
          showHeld(false);
        } else if (trigger === "hold") {
          held = true;
          sheetTarget = targetSheetForRound();
          sheetStart = undefined;
          winStart ??= timer.now();
          showHeld(false);
        } else if (trigger === "clear") {
          kept = [];
          held = false;
          sheetTarget = 0;
          sheetStart = undefined;
          winStart = undefined;
          showHeld(false);
        }
      },
    },
  };
});
