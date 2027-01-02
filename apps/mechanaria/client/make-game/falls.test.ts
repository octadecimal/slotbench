import { join } from "node:path";
import { readGameFolder } from "mechanaria-game-folder";
import type { RecordedRound } from "mechanaria-engine-core/wire";
import { beforeAll, describe, expect, it } from "vitest";
import { scenesOf } from "../src/game-parts.ts";
import { openHeadlessGame, settleMicrotasks } from "../src/headless-game.ts";
import { registry } from "../src/registry.ts";

// Every recorded round of Falling Six, played with the real modules and looked at in
// every frame of its falls.

const table = { scene: "pocket-table", element: "reel-cells" } as const;

let folder: Awaited<ReturnType<typeof readGameFolder>>;

beforeAll(async () => {
  folder = await readGameFolder(
    join(import.meta.dirname, "../../../../libs/mechanaria/games/falling-six"),
  );
});

const falls = (round: RecordedRound) =>
  round.events.flatMap((event, index) =>
    event.payload.kind === "grid-transformed"
      ? [{ index, before: event.payload.before, after: event.payload.after }]
      : [],
  );

async function open(round: RecordedRound) {
  const game = openHeadlessGame({
    game: folder.game,
    scenes: scenesOf({ scene: folder.scene }),
    libraries: registry,
    reelsCellsByScene: new Map([[table.scene, table.element]]),
    post: (path, message) => {
      if (path === "/api/session") {
        return Promise.resolve({
          sessionId: "f".repeat(32),
          balance: "100000",
          currency: "EUR",
          language: "en",
          rules: {
            betLevels: ["100"],
            minimumSpinMs: 0,
            autoplay: false,
            turbo: false,
          },
        });
      }
      const { requestId, bet } = message as {
        requestId: string;
        bet: string;
      };
      const won = (BigInt(round.total) * BigInt(bet)) / BigInt(round.wager);
      return Promise.resolve({
        outcome: "settled",
        requestId,
        bet,
        balance: String(100_000n - BigInt(bet) + won),
        round,
      });
    },
  });
  game.network.start(game.engine);
  await game.until(() => game.read("lifecycle") === "idle");
  const area = game.stage.system.element(table);
  /** What each row of each reel shows, how much of it, and how far it is moved. */
  const look = () => {
    // Where the cells are depends on the layout, which a turn changes.
    const { cells, rows, opening } = area.grid;
    const drawn =
      game.stage.snapshot().scenes[table.scene]!.elements[table.element]!.reels;
    return cells.map((column, reel) =>
      Array.from({ length: rows }, (_, row) => {
        const box = column[row]!;
        const symbol = drawn[reel]!.attached.find(
          (one) =>
            "symbol" in one &&
            Math.abs(one.center.y - (box.y + opening.height / rows / 2)) < 0.5,
        );
        const part = area.reel(reel);
        return {
          symbol: symbol && "symbol" in symbol ? (symbol.symbol ?? null) : null,
          opacity: game.stage.slotOpacity(part, row),
          ...game.stage.slotMove(part, row),
        };
      }),
    );
  };
  const spin = () => game.input.press({ ...table, element: "spin-button" });
  return { ...game, look, spin };
}

type Look = ReturnType<Awaited<ReturnType<typeof open>>["look"]>;

const symbols = (look: Look) =>
  look.map((reel) => reel.map(({ symbol }) => symbol));

/** Lets a fall run until its symbols are this far into it. */
async function into(
  game: Awaited<ReturnType<typeof open>>,
  index: number,
  ms: number,
) {
  await game.until(() => Number(game.read("round.cursor")) === index);
  for (let passed = 0; passed < ms; passed += 16) {
    game.clock.advance(16);
    await settleMicrotasks();
  }
}

const atRest = (look: Look) =>
  look.every((reel) =>
    reel.every(({ down, opacity }) => down === 0 && opacity === 1),
  );

describe("a fall of a recorded round", () => {
  it.each(
    ["one-win", "two-wins", "just-the-bet", "feature", "big-win"].flatMap(
      (name) => [
        { name, layout: "landscape" },
        { name, layout: "portrait" },
      ],
    ),
  )(
    "ends in the recorded grid, with one symbol in each place: $name in $layout",
    async ({ name, layout }) => {
      const round = folder.rounds.get(name)!;
      const game = await open(round);
      game.stage.turn(layout === "portrait");
      game.spin();
      await game.until(() => game.read("lifecycle") === "presenting");
      const cursor = () => Number(game.read("round.cursor"));
      for (const { index, before, after } of falls(round)) {
        await game.until(() => cursor() === index);
        /** The symbol of each row that has begun to move. */
        const moving = new Map<string, string | null>();
        let moved = 0;
        await game.until(() => {
          const look = game.look();
          for (const [reel, column] of look.entries()) {
            let above = -Infinity;
            for (const [row, { symbol, opacity, down }] of column.entries()) {
              const key = `${reel},${row}`;
              if (down !== 0 && !moving.has(key)) moving.set(key, symbol);
              if (down < 0) moved += 1;
              // No picture changes on its way, also not as it lands.
              if (moving.has(key)) expect(symbol).toBe(moving.get(key));
              if (opacity < 1) continue;
              // Each symbol stays below the one above it, by a row less what a knock takes.
              expect(row + down - above).toBeGreaterThan(0.9);
              above = row + down;
              // Where it is, it is the one from before or the one it brings.
              if (down === 0) {
                expect([before[reel]![row], after[reel]![row]]).toContain(
                  symbol,
                );
              }
            }
          }
          return cursor() > index;
        });
        expect(moved).toBeGreaterThan(0);
        const end = game.look();
        expect(atRest(end)).toBe(true);
        expect(symbols(end)).toEqual(after);
      }
      await game.until(() => game.read("lifecycle") === "idle");
      expect(game.failures).toEqual([]);
    },
  );

  it.each([16, 120, 200, 280, 420, 560, 700])(
    "lands in the last grid with nothing left over after a press %i ms into it",
    async (ms) => {
      const round = folder.rounds.get("big-win")!;
      const game = await open(round);
      game.spin();
      await into(game, falls(round)[0]!.index, ms);
      game.engine.skip();
      await game.until(() => game.read("lifecycle") === "idle");
      const grids = falls(round);
      expect(atRest(game.look())).toBe(true);
      expect(symbols(game.look())).toEqual(grids.at(-1)!.after);
      expect(game.failures).toEqual([]);
    },
  );

  it("can be turned while it falls", async () => {
    const round = folder.rounds.get("two-wins")!;
    const game = await open(round);
    game.spin();
    const grids = falls(round);
    await into(game, grids[0]!.index, 320);
    expect(atRest(game.look())).toBe(false);
    game.stage.turn(true);
    await game.until(() => game.read("lifecycle") === "idle");
    expect(atRest(game.look())).toBe(true);
    expect(symbols(game.look())).toEqual(grids.at(-1)!.after);
    expect(game.failures).toEqual([]);
  });

  it("is left by a jump back into it, and plays again from there", async () => {
    const round = folder.rounds.get("two-wins")!;
    const game = await open(round);
    game.spin();
    const grids = falls(round);
    const [first] = grids;
    await into(game, first!.index, 320);
    expect(atRest(game.look())).toBe(false);
    game.engine.jumpTo(first!.index);
    await settleMicrotasks();
    expect(atRest(game.look())).toBe(true);
    expect(symbols(game.look())).toEqual(first!.before);
    game.engine.walkOn();
    await game.until(() => game.read("lifecycle") === "idle");
    expect(atRest(game.look())).toBe(true);
    expect(symbols(game.look())).toEqual(grids.at(-1)!.after);
    expect(game.failures).toEqual([]);
  });
});
