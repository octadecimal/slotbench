import { join } from "node:path";
import type { RecordedRound } from "mechanaria-engine-core/wire";
import { readGameFolder } from "mechanaria-game-folder";
import { describe, expect, it, vi } from "vitest";
import { scenesOf } from "../src/game-parts.ts";
import { openHeadlessGame, settleMicrotasks } from "../src/headless-game.ts";

vi.setConfig({ testTimeout: 90_000 });

/** The symbols at rest are the ones that roll away: a press swaps none. */
async function start(name: string, startStagger: number) {
  const folder = await readGameFolder(
    join(import.meta.dirname, "../../../../libs/mechanaria/games", name),
  );
  const game = structuredClone(folder.game);
  const reelSet = game.frontend.children["reelSet"]!;
  if (!("settings" in reelSet)) throw new Error("the reels have no settings");
  reelSet.settings = { ...reelSet.settings, startStagger };
  const app = openHeadlessGame({
    game,
    scenes: scenesOf(folder),
    post: () => Promise.resolve({ status: 200, body: {} }),
  });
  app.engine.start({
    balance: "100000000",
    currency: "EUR",
    language: "en",
    rules: {
      minimumSpinMs: 0,
      betLevels: ["1000000"],
      autoplay: false,
      quickStop: false,
      turbo: false,
    },
  });
  await settleMicrotasks();

  let rounds = 0;
  const answer = (round: RecordedRound) =>
    app.engine.present({
      outcome: "settled",
      requestId: `r-${++rounds}`,
      bet: "1000000",
      balance: "100000000",
      round,
    });
  /** Plays one recorded round to its end. */
  const play = async (id: string) => {
    app.engine.wait();
    answer(folder.rounds.get(id)!);
    await app.until(() => app.read("lifecycle") === "idle");
    // What still moves after it, such as an opening's loop, has come to rest.
    for (let passed = 0; passed < 3000; passed += 16) {
      await settleMicrotasks();
      app.clock.advance(16);
    }
  };
  return { app, play, answer, round: (id: string) => folder.rounds.get(id)! };
}

interface Reel {
  readonly pose: { readonly y: number };
  readonly attached: readonly object[];
}

const reelsOf = (app: Awaited<ReturnType<typeof start>>["app"]) =>
  app.stage.snapshot().scenes["pocket-table"]!.elements["reel-cells"]!
    .reels as readonly Reel[];

const isSymbol = (
  one: object,
): one is { symbol: string; center: { x: number; y: number } } =>
  "symbol" in one && "center" in one;

const tallOf = (reel: Reel) =>
  reel.attached.find(
    (one): one is { tall: string; state: { rolled: number } } =>
      "tall" in one && "state" in one && one.state !== undefined,
  );

describe.each([0, 80])("a press, with a start %i ms apart", (startStagger) => {
  it.each([
    ["the answer later", "sample-six", "loss", false],
    ["the answer at the press", "sample-six", "loss", true],
    [
      "the answer at the press, after a reel had opened",
      "opening-six",
      "one-open",
      true,
    ],
  ] as const)(
    "with %s, rolls away the symbols that stood there",
    async (_, name, first, answered) => {
      const game = await start(name, startStagger);
      await game.play(first);
      const resting = reelsOf(game.app);
      // The middle of each row: the reels of both games are three rows high.
      const cells = game.app.stage.system
        .element({ scene: "pocket-table", element: "reel-cells" })
        .grid.cells.map((column) =>
          column.map((cell) => ({
            y: cell.y + cell.height / 2,
            row: cell.height,
          })),
        );
      /** What stands at each row of a reel, and how far from its place in rows. */
      const standing = (reel: Reel, column: number) =>
        cells[column]!.map(({ y, row }) => {
          const near = reel.attached
            .filter(isSymbol)
            .map((one) => ({
              symbol: one.symbol,
              off: (one.center.y + reel.pose.y - y) / row,
            }))
            .filter(({ off }) => Math.abs(off) < 0.5);
          expect(near).toHaveLength(1);
          return near[0]!;
        });
      const before = resting.map((reel, column) =>
        tallOf(reel) ? undefined : standing(reel, column),
      );
      const open = resting.filter(tallOf).length;
      expect(open).toBe(name === "opening-six" ? 1 : 0);

      game.app.engine.wait();
      if (answered) game.answer(game.round("loss"));
      let now = 0;
      for (const ms of [0, 17, 33, 50]) {
        await settleMicrotasks();
        game.app.clock.advance(ms - now);
        await settleMicrotasks();
        now = ms;
        for (const [column, reel] of reelsOf(game.app).entries()) {
          const was = before[column];
          const { row } = cells[column]![0]!;
          if (!was) {
            // The picture of an open reel is what stands there, and what leaves.
            // Whole rows are counted by it, and the rest by where the reel is.
            const off = tallOf(reel)!.state.rolled + reel.pose.y / row;
            expect(Math.abs(off)).toBeLessThan(0.1);
            continue;
          }
          for (const [row, now] of standing(reel, column).entries()) {
            const where = `reel ${column}, row ${row}, at ${ms} ms`;
            expect(now.symbol, where).toBe(was[row]!.symbol);
            expect(Math.abs(now.off), where).toBeLessThan(0.1);
          }
        }
      }
    },
  );
});
