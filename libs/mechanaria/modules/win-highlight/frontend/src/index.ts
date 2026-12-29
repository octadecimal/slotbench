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

/** A reel and a row, both from 0. */
type Position = readonly [reel: number, row: number];

interface Active {
  readonly stop: () => void;
  readonly end: () => void;
}

const fadeShare = 0.15;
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
  ) => {
    const grid = cells?.grid.cells;
    if (!grid) return;
    const activeSet = new Set(active.map(([r, c]) => `${r},${c}`));
    const shapes: Shape[] = [];

    if (sheetAlpha > 0 && cells) {
      const firstCell = grid[0]?.[0];
      const corner = firstCell
        ? 2 * Math.min(firstCell.width, firstCell.height) * 0.05
        : 0;
      const openings = mergedOpenings(grid, kept, corner);
      shapes.push({
        shape: "rectangle",
        ...cells.scene,
        fill: "#000000",
        opacity: sheetAlpha,
        openings,
      });
    }

    for (const [reel, row] of kept) {
      const cell = grid[reel]?.[row];
      if (!cell) {
        throw new Error(`There is no cell in row ${row} of reel ${reel}.`);
      }
      const opacity = activeSet.has(`${reel},${row}`)
        ? activeOpacity
        : heldOpacity;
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

  const startSheetFade = () => {
    stopSheetTimer();
    if (sheetTarget <= 0 || sheetStart === undefined) return;
    if (timer.now() - sheetStart >= sheetFadeMs) return;
    sheetTimer = timer.eachFrame((at) => {
      if (marking || leaving) return;
      const alpha = currentSheetOpacity(at);
      drawState([], 0, held ? 1 : dimOpacity, alpha);
      if (at - sheetStart! >= sheetFadeMs) {
        stopSheetTimer();
      }
    });
  };

  const showHeld = () => {
    leaveLayout?.();
    leaveLayout = undefined;
    if (!held || !kept.length) {
      if (kept.length === 0) {
        drawing?.draw([]);
        return;
      }
      const alpha = currentSheetOpacity(timer.now());
      drawState([], 0, dimOpacity, alpha);
      leaveLayout = cells?.onLayout(() =>
        drawState([], 0, dimOpacity, currentSheetOpacity(timer.now())),
      );
      return;
    }
    const drawNow = () => drawState([], 0, 1, currentSheetOpacity(timer.now()));
    drawNow();
    leaveLayout = cells?.onLayout(drawNow);
    startSheetFade();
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
        startSheetFade();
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
    stopSheetTimer();
    leaveLayout?.();
    leaveLayout = undefined;
    const start = timer.now();
    const startBoxOpacity = held ? 1 : dimOpacity;
    const startSheetAlpha = currentSheetOpacity(start);
    if (kept.length === 0 && startSheetAlpha <= 0) {
      drawing?.draw([]);
      return;
    }
    const drawFading = (at: number) => {
      const share = Math.min(1, (at - start) / leaveMs);
      const factor = 1 - easeOut(share);
      drawState([], 0, startBoxOpacity * factor, startSheetAlpha * factor);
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
    marking?.stop();
    sound?.stop();
    leaveLayout?.();
    leaveLayout = undefined;
    replayed = false;
    kept = [];
    held = false;
    sheetTarget = 0;
    sheetStart = undefined;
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
          addKept(list);
          const lineCount = acceptedLinesInRound();
          const duration = Math.min(time, maxTime / lineCount);
          if (duration > 0) await mark(list, duration);
          else {
            drawState([], 0, dimOpacity, currentSheetOpacity(timer.now()));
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
        marking?.stop();
        sound?.stop();
        if (replayed) {
          replayed = false;
          showHeld();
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
          marking?.stop();
          replayed = true;
          kept = [...previousKept];
          held = previousHeld;
          sheetTarget = previousSheet;
          sheetStart = undefined;
          showHeld();
        };
      },
      apply(trigger, data) {
        replayed = true;
        if (trigger === "mark") {
          held = false;
          sheetTarget = targetSheetForRound();
          sheetStart = undefined;
          addKept(data["positions"] as readonly Position[]);
          showHeld();
        } else if (trigger === "hold") {
          held = true;
          sheetTarget = targetSheetForRound();
          sheetStart = undefined;
          showHeld();
        } else if (trigger === "clear") {
          kept = [];
          held = false;
          sheetTarget = 0;
          sheetStart = undefined;
          showHeld();
        }
      },
    },
  };
});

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
