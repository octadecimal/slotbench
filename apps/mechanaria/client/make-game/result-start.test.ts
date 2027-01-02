import { join } from "node:path";
import type { RecordedRound } from "mechanaria-engine-core/wire";
import { readGameFolder } from "mechanaria-game-folder";
import { describe, expect, it, vi } from "vitest";
import { scenesOf } from "../src/game-parts.ts";
import { openHeadlessGame, settleMicrotasks } from "../src/headless-game.ts";
import { scaleRound } from "../src/scale-round.ts";

vi.setConfig({ testTimeout: 90_000 });

const bet = 1000000n;

/** From the hard stop until a reel is at rest, which is the reels' default. */
const knockMs = 170;

/** The time between two pictures of the stand-in clock, in ms. */
const frame = 16;

async function start(
  name: string,
  style: "boxes" | "symbols",
  pick: (rounds: ReadonlyMap<string, RecordedRound>) => RecordedRound,
) {
  const folder = await readGameFolder(
    join(import.meta.dirname, "../../../../libs/mechanaria/games", name),
  );
  const game = structuredClone(folder.game);
  const wins = game.frontend.children["winPresentation"]!;
  if (!("settings" in wins)) throw new Error("the wins have no settings");
  wins.settings = { ...wins.settings, "highlight.style": style };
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
      betLevels: [String(bet)],
      autoplay: false,
      quickStop: false,
      turbo: false,
    },
  });
  await settleMicrotasks();
  app.engine.wait();
  app.engine.present({
    outcome: "settled",
    requestId: "r-1",
    bet: String(bet),
    balance: "100000000",
    round: pick(folder.rounds),
  });
  return app;
}

type App = Awaited<ReturnType<typeof start>>;

/**
 * What a result shows on the page: clips, and everything of the elements but the reels'
 * own parts, which hold the marks, the amounts and the dimmed symbols. Heights are left
 * out, since a knock moves those.
 */
function signs(app: App) {
  const { elements } = app.stage.snapshot().scenes["pocket-table"]!;
  return JSON.stringify(
    [app.stage.running.read("playing"), elements],
    (key, value: unknown) =>
      key === "reels" || key === "y" ? undefined : value,
  );
}

/**
 * How long after the hard stop of the last reel the first picture comes that shows a
 * result, in ms: one that differs from the last picture before the stop. Every picture
 * from the stop on is looked at. Undefined when none does in the half second after it.
 */
async function firstOfResult(app: App) {
  let stopped: number | undefined;
  let before = signs(app);
  for (let passed = 0; passed < 20_000; passed += frame) {
    await settleMicrotasks();
    const now = app.clock.system.now();
    // A reel's stop is heard at its hard stop.
    const stops = app.audio.started().filter((id) => id === "reel-stop").length;
    if (stops === 5) stopped ??= now;
    if (stopped === undefined) before = signs(app);
    else {
      if (signs(app) !== before) return now - stopped;
      if (now - stopped > 500) return undefined;
    }
    app.clock.advance(frame);
  }
  throw new Error("The reels never stop.");
}

const winOf = (times: bigint) => (rounds: ReadonlyMap<string, RecordedRound>) =>
  scaleRound(rounds.get("line-win")!, bet * times, bet);

describe("the start of a result", () => {
  it.each([
    ["a win with boxes", "sample-six", "boxes", winOf(3n)],
    ["a win with its symbols", "sample-six", "symbols", winOf(3n)],
    ["a quiet return with boxes", "sample-six", "boxes", winOf(1n)],
    ["a quiet return with symbols", "sample-six", "symbols", winOf(1n)],
    [
      "the reach for a reel that opens",
      "opening-six",
      "boxes",
      (rounds: ReadonlyMap<string, RecordedRound>) => rounds.get("one-open")!,
    ],
  ] as const)(
    "%s comes a knock's time after the last hard stop",
    async (_, name, style, pick) => {
      const after = await firstOfResult(await start(name, style, pick));
      expect(after).toBeGreaterThanOrEqual(knockMs);
      // At most two pictures later.
      expect(after).toBeLessThanOrEqual(knockMs + 2 * frame);
    },
  );

  it("changes nothing after the reels are at rest in a loss", async () => {
    const app = await start("sample-six", "boxes", (rounds) =>
      rounds.get("loss")!,
    );
    expect(await firstOfResult(app)).toBeUndefined();
  });
});
