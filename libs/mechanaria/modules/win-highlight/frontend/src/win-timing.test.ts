import { engineFields } from "mechanaria-engine-core/engine";
import { createModel } from "mechanaria-engine-core/model";
import { createStandInAudio } from "mechanaria-engine-core/systems/frontend/audio";
import { createStandInStage } from "mechanaria-engine-core/systems/frontend/stage";
import { describe, expect, it } from "vitest";
import { winHighlight } from "./index.ts";

// The look of a win, written out on its own: what the module shows is held against it.
const grow = 0.13;
const breathe = 0.008;
const breatheMs = 900;
const dim = 0.45;
const light = 0.22;
const easeMs = 180;

const clamp = (u: number) => Math.min(1, Math.max(0, u));
const easeOut = (u: number) => 1 - (1 - clamp(u)) ** 3;
const comesPast = (u: number) => {
  const past = clamp(u) - 1;
  return 1 + 2.7 * past ** 3 + 1.7 * past ** 2;
};

/** Each line as the numbers of its cells, and when each part of the win begins. */
function plan(lines: readonly (readonly number[])[]) {
  const several = lines.length > 1;
  const slot = several ? Math.min(600, 3000 / lines.length) : 0;
  const duration = several ? 900 + slot * lines.length + easeMs : 1250;
  return { lines, slot, duration, cells: [...new Set(lines.flat())] };
}

/** How much a cell is among the winners, `0..1`, this long after the win came. */
function among(
  { lines, slot }: ReturnType<typeof plan>,
  cell: number,
  ms: number,
) {
  if (lines.length < 2 || ms < 900) return 1;
  const into = ms - 900;
  const shown = Math.min(lines.length - 1, Math.floor(into / slot));
  const mix = easeOut((into - shown * slot) / easeMs);
  const before = shown === 0 ? true : lines[shown - 1]!.includes(cell);
  return (before ? 1 - mix : 0) + (lines[shown]!.includes(cell) ? mix : 0);
}

function expected(win: ReturnType<typeof plan>, cell: number, ms: number) {
  const level = Math.min(
    easeOut(ms / easeMs),
    easeOut((win.duration - ms) / easeMs),
  );
  const size =
    ms < easeMs
      ? grow * comesPast(ms / easeMs)
      : level *
        (grow + breathe * Math.sin(((ms - easeMs) / breatheMs) * Math.PI * 2));
  const up = among(win, cell, ms);
  return {
    scale: 1 + size * up,
    brightness: 1 - dim * level * (1 - up),
    light: light * level * up,
  };
}

const position = (cell: number) => [cell % 5, Math.floor(cell / 5)] as const;

const outlines = { scene: "table", element: "outlines" };
const reels = { scene: "table", element: "reels" };
const step = 10;

/** A game whose frames come every 10 ms. */
function open(lines: readonly (readonly number[])[]) {
  let now = 0;
  const frames = new Set<(at: number) => void>();
  const clock = {
    now: () => now,
    after: () => () => {},
    eachFrame: (run: (at: number) => void) => {
      frames.add(run);
      return () => void frames.delete(run);
    },
  };
  const box = { x: 0, y: 0, width: 500, height: 300 };
  const stage = createStandInStage(clock, {
    table: {
      size: { x: -400, y: -250, width: 800, height: 500 },
      elements: { outlines: box, reels: box },
      reels: { element: "reels", opening: box, columns: 5, rows: 3 },
    },
  });
  const audio = createStandInAudio(clock, {
    chime: { kind: "effect", loops: false, volume: 1 },
  });
  const model = createModel(engineFields);
  model.write("settled.winMultiple", { numerator: "2", denominator: "1" });
  model.write("settled.celebrates", true);
  const systems: Record<string, unknown> = {
    clock,
    audio: audio.system,
    stage: stage.system,
  };
  const running = winHighlight.create({
    // Every other setting is the module's default.
    settings: {
      time: 600,
      maxTime: 3000,
      mediumLimit: 3,
      bigLimit: 8,
      strength: 1,
    },
    references: { root: reels, cells: outlines, sound: { sound: "chime" } },
    model: model.reader,
    word: (key) => key,
    system: ({ descriptor: { name } }) => systems[name] as never,
  });
  for (const line of lines) {
    void running.call("mark", { positions: line.map(position) });
  }
  void running.call("lines");
  const state = () =>
    stage.snapshot().scenes["table"]?.elements["reels"]?.symbolWin;
  return {
    running,
    at: () => now,
    frame: () => {
      now += step;
      for (const run of [...frames]) run(now);
    },
    /** Each winning cell as it is drawn now. */
    look: (cell: number) => {
      const [reel, row] = position(cell);
      const one = state()?.winners.find(
        (winner) => winner.reel === reel && winner.row === row,
      );
      return {
        scale: one?.scale ?? 1,
        brightness: one?.brightness ?? 1,
        light: one?.light ?? 0,
      };
    },
    losing: () => state()?.othersBrightness ?? 1,
  };
}

const wins = {
  "one win": [[0, 1, 2]],
  "three lines": [
    [0, 1, 2],
    [5, 6, 2],
    [10, 11, 12],
  ],
  // Fifteen winners, each line sharing a cell with the next.
  "ten lines": Array.from({ length: 10 }, (_, line) => [
    line,
    line + 1,
    (line + 11) % 15,
  ]),
};

describe.each(Object.entries(wins))("the look of %s", (_, lines) => {
  const win = plan(lines);

  it("has the size, the darkness and the light of each moment until it has left", () => {
    const game = open(lines);
    for (let ms = step; ms <= win.duration; ms += step) {
      game.frame();
      const level = Math.min(
        easeOut(ms / easeMs),
        easeOut((win.duration - ms) / easeMs),
      );
      expect(game.losing(), `${ms} ms`).toBeCloseTo(1 - dim * level, 6);
      for (const cell of win.cells) {
        const now = game.look(cell);
        const then = expected(win, cell, ms);
        // A symbol that has no size, darkness or light left is not drawn apart.
        if (level === 0) continue;
        for (const name of ["scale", "brightness", "light"] as const) {
          expect(now[name], `${name} of ${cell} at ${ms} ms`).toBeCloseTo(
            then[name],
            6,
          );
        }
      }
    }
  });

  it("goes back from where it is within 180 ms, whenever it is taken away", async () => {
    // Before its time is up, which it then leaves in by itself.
    for (let released = 50; released < win.duration - easeMs; released += 130) {
      const game = open(lines);
      while (game.at() < released) game.frame();
      const from = game.at();
      const held = new Map(
        win.cells.map((cell) => [cell, expected(win, cell, from)]),
      );
      const darkness = 1 - game.losing();
      await game.running.call("clear", { soft: true });
      for (let since = 0; since <= easeMs; since += step) {
        const left = 1 - easeOut(since / easeMs);
        // Less than a thousandth of darkness is not drawn apart.
        if (darkness * left <= 0.001) break;
        expect(1 - game.losing()).toBeCloseTo(darkness * left, 6);
        for (const cell of win.cells) {
          const now = game.look(cell);
          const then = held.get(cell)!;
          const where = `${cell}, ${since} ms after ${from} ms`;
          expect(now.scale, where).toBeCloseTo(1 + (then.scale - 1) * left, 6);
          expect(now.brightness, where).toBeCloseTo(
            1 - (1 - then.brightness) * left,
            6,
          );
          expect(now.light, where).toBeCloseTo(then.light * left, 6);
        }
        game.frame();
      }
    }
  });
});
