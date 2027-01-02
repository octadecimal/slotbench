import { fileURLToPath } from "node:url";
import { readGameFolder } from "mechanaria-game-folder";
import type { RecordedRound } from "mechanaria-engine-core/wire";
import { describe, expect, it, vi } from "vitest";
import { scenesOf } from "../src/game-parts.ts";
import { openHeadlessGame, settleMicrotasks } from "../src/headless-game.ts";

vi.setConfig({ testTimeout: 90_000, hookTimeout: 90_000 });

const gameFolder = fileURLToPath(
  new URL("../../../../libs/mechanaria/games/opening-six", import.meta.url),
);

/** The same reels, but no line is paid. */
function asALoss(round: RecordedRound): RecordedRound {
  return {
    ...round,
    total: "0",
    events: round.events
      .filter(({ payload }) => payload.kind !== "award-applied")
      .map((event, sequence) => ({
        ...event,
        sequence,
        runningTotal: "0",
        ...(event.payload.kind === "win-rules-evaluated" && {
          payload: { ...event.payload, candidates: [] },
        }),
      })),
  };
}

/** The stage at every frame from the press until the open reels stand. */
async function openingOf(name: string, loss: boolean) {
  const folder = await readGameFolder(gameFolder);
  const recorded = folder.rounds.get(name)!;
  const round = loss ? asALoss(recorded) : recorded;
  // A win is not added to the balance before it is shown, so a loss gets that balance.
  const balance = String(100_000_000n - BigInt(loss ? recorded.total : "0"));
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
              rules: {
                betLevels: ["100"],
                minimumSpinMs: 0,
                autoplay: false,
                quickStop: false,
                turbo: false,
              },
            }
          : {
              outcome: "settled",
              requestId: (message as { requestId: string }).requestId,
              bet: "100",
              balance,
              round: { ...round, wager: "100" },
            },
      ),
  });
  let opened = false;
  game.stage.running.listen(() => undefined);
  const reels = game.stage.system.element({
    scene: "pocket-table",
    element: "reel-cells",
  });
  const frames: string[] = [];
  const press = async () => {
    await settleMicrotasks();
    game.clock.advance(16);
  };
  game.network.start(game.engine);
  while (game.read("lifecycle") !== "idle") await press();
  game.input.press({ scene: "pocket-table", element: "spin-button" });
  for (let frame = 0; !opened && frame < 2_000; frame += 1) {
    await press();
    const snapshot = game.stage.snapshot().scenes["pocket-table"]!;
    const tall = snapshot.elements["reel-cells"]!.reels.flatMap((reel) =>
      reel.attached.flatMap((one) => ("tall" in one && one.state ? [one] : [])),
    );
    frames.push(
      JSON.stringify({ playing: game.stage.running.read("playing"), snapshot }),
    );
    // A clip counts as open where its loop starts.
    opened =
      (reels.openReels?.().length ?? 0) > 0 &&
      tall.length > 0 &&
      tall.every(({ state }) => (state!.clip?.time ?? 0) >= 1_000);
  }
  expect(opened).toBe(true);
  expect(game.failures).toEqual([]);
  return frames;
}

describe("the opening of a reel", () => {
  it.each(["one-open", "big-win"])(
    "is the same picture by picture in a loss and in a win (%s)",
    async (name) => {
      const win = await openingOf(name, false);
      const loss = await openingOf(name, true);
      expect(win.length).toBeGreaterThan(60);
      expect(loss).toEqual(win);
    },
  );
});
