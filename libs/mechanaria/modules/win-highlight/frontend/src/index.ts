import { createRunning, defineModule } from "mechanaria-engine-core/contract";
import { clock } from "mechanaria-engine-core/systems/clock";
import { audio } from "mechanaria-engine-core/systems/frontend/audio";
import {
  stage,
  type Box,
  type Shape,
} from "mechanaria-engine-core/systems/frontend/stage";
import descriptor from "./descriptor.json" with { type: "json" };

/** A reel and a row, both from 0. */
type Position = readonly [reel: number, row: number];

interface Mark {
  /** Takes it away, and never says that it finished. */
  readonly stop: () => void;
  readonly end: () => void;
}

/** The share of its time in which a mark appears, and in which it goes. */
const fading = 0.15;

export const winHighlight = defineModule(descriptor, (context, descriptor) => {
  const { references, settings } = context;
  const time = settings["time"] as number;
  const timer = context.system(clock);
  const sound = context.system(audio).sound(references["sound"]);
  const cells = context.system(stage).element(references["cells"]);
  const drawing = cells?.attachDrawing();

  let marking: Mark | undefined;
  let kept: Position[] = [];
  let held = false;
  let replayed = false;
  let leaveHeld: (() => void) | undefined;

  const draw = (positions: readonly Position[], opacity: number) => {
    // Asked each time, because the reel area may have moved since.
    const grid = cells?.grid.cells;
    if (!grid) return;
    drawing?.draw(
      positions.map(([reel, row]) => {
        const cell = grid[reel]?.[row];
        if (cell) return outline(cell, opacity);
        throw new Error(`There is no cell in row ${row} of reel ${reel}.`);
      }),
    );
  };

  const addKept = (positions: readonly Position[]) => {
    for (const [reel, row] of positions) {
      if (!kept.some(([r, c]) => r === reel && c === row)) {
        kept.push([reel, row]);
      }
    }
  };

  const showHeld = () => {
    leaveHeld?.();
    leaveHeld = undefined;
    if (!held || !kept.length) {
      drawing?.draw([]);
      return;
    }
    draw(kept, 1);
    leaveHeld = cells?.onLayout(() => draw(kept, 1));
  };

  const mark = (positions: readonly Position[]) =>
    new Promise<void>((resolve) => {
      draw(positions, 0);
      addKept(positions);
      const start = timer.now();
      let opacity = 0;
      const leave = cells?.onLayout(() => draw(positions, opacity));
      const stop = () => {
        leave?.();
        stopFrames();
        drawing?.draw([]);
        marking = undefined;
      };
      const end = () => {
        stop();
        resolve();
      };
      const stopFrames = timer.eachFrame((at) => {
        const share = (at - start) / time;
        if (share >= 1) end();
        else {
          opacity = Math.min(1, share / fading, (1 - share) / fading);
          draw(positions, opacity);
        }
      });
      marking = { stop, end };
      sound?.play();
    });

  return {
    ...createRunning(descriptor, () => ({
      triggers: {
        async mark({ positions }) {
          marking?.end();
          replayed = false;
          held = false;
          leaveHeld?.();
          leaveHeld = undefined;
          const list = positions as readonly Position[];
          if (time > 0) await mark(list);
          else {
            draw(list, 0);
            drawing?.draw([]);
            addKept(list);
          }
        },
        hold() {
          marking?.end();
          replayed = false;
          held = true;
          showHeld();
        },
        clear() {
          marking?.end();
          sound?.stop();
          replayed = false;
          kept = [];
          held = false;
          showHeld();
        },
      },
      snap() {
        marking?.stop();
        sound?.stop();
        if (replayed) {
          replayed = false;
          showHeld();
          return;
        }
        kept = [];
        held = false;
        showHeld();
      },
    })),
    replay: {
      remember() {
        const previousKept = [...kept];
        const previousHeld = held;
        return () => {
          marking?.stop();
          replayed = true;
          kept = [...previousKept];
          held = previousHeld;
          showHeld();
        };
      },
      apply(trigger, data) {
        replayed = true;
        if (trigger === "mark") {
          held = false;
          addKept(data["positions"] as readonly Position[]);
          showHeld();
        } else if (trigger === "hold") {
          held = true;
          showHeld();
        } else if (trigger === "clear") {
          kept = [];
          held = false;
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
