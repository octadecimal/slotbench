import { join } from "node:path";
import { toMinorUnits } from "mechanaria-engine-core/wire";
import { readGameFolder } from "mechanaria-game-folder";
import { describe, expect, it } from "vitest";
import { scenesOf } from "../src/game-parts.ts";
import { openHeadlessGame, settleMicrotasks } from "../src/headless-game.ts";
import { createPageResult, pageMoney } from "../src/page-readout.ts";

/** Falling Six on a bet of 1.00, whose server answers each spin at once with this round. */
async function playing(name = "two-wins") {
  const { game, scene, rounds } = await readGameFolder(
    join(import.meta.dirname, "../../../../libs/mechanaria/games/falling-six"),
  );
  const round = rounds.get(name)!;
  const session = {
    sessionId: "a".repeat(32),
    balance: "100000",
    currency: "EUR",
    language: "en",
    rules: {
      betLevels: ["100"],
      minimumSpinMs: 0,
      autoplay: false,
      quickStop: false,
      turbo: false,
    },
  };
  const opened = openHeadlessGame({
    game,
    scenes: scenesOf({ scene }),
    post: (path, message) => {
      if (path === "/api/session") return Promise.resolve(session);
      const { requestId } = message as Record<string, string>;
      return Promise.resolve({
        outcome: "settled",
        requestId,
        bet: "100",
        balance: String(
          100_000 - 100 + Number(toMinorUnits(round.total, "100", round.wager)),
        ),
        round,
      });
    },
  });
  const { network, engine, clock, input, model, graph } = opened;
  const until = async (done: () => boolean) => {
    for (let i = 0; i < 1_000; i++) {
      await settleMicrotasks();
      if (done()) return;
      clock.advance(16);
    }
    throw new Error("It did not come.");
  };
  network.start(engine);
  await until(() => model.read("lifecycle") === "idle");
  const result = createPageResult(model, graph.scope.targets);
  const read = () => {
    const { shownWin, word } = result();
    return { word, amount: pageMoney(model)(shownWin) };
  };
  input.pressSpace();
  await until(() => model.read("lifecycle") === "presenting");
  return { ...opened, until, read, events: round.events.length };
}

describe.each([
  ["half the bet", "one-win", "€0.50", "Returned"],
  ["just the bet", "just-the-bet", "€1.00", "Returned"],
  ["more than the bet", "big-win", "€8.00", "Win"],
])("the word as the amount leaves, after %s", (_case, name, paid, word) => {
  it("stays, with its word, until the next round has an amount of its own", async () => {
    const { model, input, clock, until, read } = await playing(name);
    await until(() => model.read("lifecycle") === "idle");
    expect(read()).toEqual({ amount: paid, word });
    input.pressSpace();
    const seen: ReturnType<typeof read>[] = [];
    let presented = false;
    await until(() => {
      seen.push(read());
      presented ||= model.read("lifecycle") === "presenting";
      return presented && model.read("lifecycle") === "idle";
    });
    // The last round's words while the reels roll, and never an empty place.
    expect(seen.slice(0, 2)).toEqual([
      { amount: paid, word },
      { amount: paid, word },
    ]);
    expect(seen.map((one) => one.amount)).not.toContain("€0.00");
    expect(read()).toEqual({ amount: paid, word });
  });
});

describe("the word beside the amount, in a round that pays in steps", () => {
  it('says no "Win" beside an amount up to the bet, after a jump to every step', async () => {
    const { engine, until, read, model, events } = await playing();
    // The first step is counted before the jumps, so the page has read its word.
    await until(() => read().amount === "€0.50");
    expect(read().word).toBe("Returned");
    const back = Array.from({ length: events + 1 }, (_, step) => events - step);
    for (const step of [...back.toReversed(), ...back]) {
      engine.jumpTo(step);
      await settleMicrotasks();
      const { amount, word } = read();
      const value = Number(amount.slice(1));
      const above = value > 1 || value === 0;
      expect([step, amount, word]).toEqual([
        step,
        amount,
        above ? "Win" : "Returned",
      ]);
    }
    expect(model.read("settled.win")).toBeDefined();
  });
});
