import { fileURLToPath } from "node:url";
import { readGameFolder } from "mechanaria-game-folder";
import { describe, expect, it, vi } from "vitest";
import { openHeadlessGame, settleMicrotasks } from "../src/headless-game.ts";
import { scenesOf } from "../src/game-parts.ts";

vi.setConfig({ testTimeout: 90_000, hookTimeout: 90_000 });

const gameFolder = fileURLToPath(
  new URL("../../../../libs/mechanaria/games/opening-six", import.meta.url),
);

async function play() {
  const folder = await readGameFolder(gameFolder);
  const round = folder.rounds.get("one-open")!;
  const rules = {
    betLevels: ["100"],
    minimumSpinMs: 0,
    autoplay: false,
    quickStop: false,
    turbo: false,
  };
  const game = openHeadlessGame({
    game: folder.game,
    scenes: scenesOf({ scene: folder.scene }),
    reelsCellsByScene: new Map([["pocket-table", "reel-cells"]]),
    post: (path, message) =>
      Promise.resolve(
        path === "/api/session"
          ? {
              sessionId: "a".repeat(32),
              balance: "100000000",
              currency: "EUR",
              language: "en",
              rules,
            }
          : {
              outcome: "settled",
              requestId: (message as { requestId: string }).requestId,
              bet: "100",
              balance: "100000000",
              round: { ...round, wager: "100" },
            },
      ),
  });
  const marks: number[] = [];
  game.stage.running.listen((event) => {
    if (event === "clipMarker") marks.push(game.clock.system.now());
  });
  const reels = game.stage.system.element({
    scene: "pocket-table",
    element: "reel-cells",
  });
  const open = () => reels.openReels?.().length ?? 0;
  /** Lets one frame at a time pass until something is so. */
  const until = async (isSo: () => boolean) => {
    for (let frame = 0; frame < 2_000; frame += 1) {
      await settleMicrotasks();
      if (isSo()) return;
      game.clock.advance(16);
    }
    throw new Error("This never comes.");
  };
  game.network.start(game.engine);
  await until(() => game.read("lifecycle") === "idle");
  game.input.press({ scene: "pocket-table", element: "spin-button" });
  return { ...game, marks, open, until };
}

describe("the figure's reach to the reels", () => {
  it("starts the opening at its mark, within one frame", async () => {
    const game = await play();
    let openedAt: number | undefined;
    await game.until(() => {
      if (game.open() > 0) openedAt ??= game.clock.system.now();
      return openedAt !== undefined;
    });
    expect(game.marks).toHaveLength(1);
    expect(openedAt! - game.marks[0]!).toBeGreaterThanOrEqual(0);
    expect(openedAt! - game.marks[0]!).toBeLessThanOrEqual(16);
    expect(game.failures).toEqual([]);
  });

  it("is skipped by a press together with the opening", async () => {
    const game = await play();
    const reaching = () =>
      (game.stage.running.read("playing") as { clip: string }[]).some(
        ({ clip }) => clip === "reach out",
      );
    await game.until(reaching);
    const pressedAt = game.clock.system.now();
    game.engine.skip();
    await game.until(() => game.open() > 0);
    expect(game.clock.system.now() - pressedAt).toBeLessThanOrEqual(16);
    expect(reaching()).toBe(false);
    expect(game.marks).toEqual([]);
    expect(game.failures).toEqual([]);
  });
});
