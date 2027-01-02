import { describe, expect, it, vi } from "vitest";
import { answer, everything, play, rounds } from "./stage.test-support.ts";

const { frontend, options } = everything;

const start = () => {
  const stage = play(frontend, options);
  const rest = vi.spyOn(stage.graph, "rest");
  const grid = () => stage.lamp("grid").calls.map(({ to }) => to);
  /** Lets this much time pass, and everything that it brings. */
  const pass = async (ms: number) => {
    for (let passed = 0; passed < ms; passed += 1) {
      await Promise.resolve();
      stage.clock.advance(1);
    }
  };
  return { ...stage, rest, grid, pass };
};

const refused = {
  outcome: "refused",
  requestId: "request-1",
  bet: "200",
  balance: "4800",
} as const;

const delays = [0, 1, 200, 1500, 5000];

describe("a press", () => {
  it("starts what a spin starts with, before there is an answer", async () => {
    const stage = start();
    stage.engine.wait();
    const wins = stage.lamp("wins").calls.map(({ to }) => to);
    expect(wins).toEqual(["dark"]);
    await stage.pass(20);
    expect(stage.grid()).toEqual(["blurred"]);
    // Nothing of the round is known, so what reads it does not run.
    expect(stage.read("ahead")).toBeNull();
    expect(stage.read("lifecycle")).toBe("waiting");
  });

  it.each(delays)(
    "walks the round whose answer comes after %d ms, and spins once",
    async (delay) => {
      const stage = start();
      stage.engine.wait();
      await stage.pass(delay);
      stage.engine.present(answer(rounds.win));
      // The beginning of the round is answered first, with the round there to read.
      expect(stage.read("ahead")).toEqual([0, 0, 0, 1, 3]);
      await stage.untilIdle();
      expect(stage.grid()).toEqual(["blurred", "landing", "bouncing"]);
      expect(stage.all()).toMatchObject({
        "shown.win": "600",
        "shown.wins": "600",
        "shown.balance": "5000",
        paid: "600",
      });
      expect(stage.rest).not.toHaveBeenCalled();
      expect(stage.reported).toEqual([]);
    },
  );

  it("does not stop the reels on the grid before the spin is under way", async () => {
    const stage = start();
    stage.engine.wait();
    stage.engine.present(answer(rounds.win));
    await stage.pass(1);
    expect(stage.grid()).toEqual([]);
    await stage.until(() => stage.grid().length > 1);
    expect(stage.grid().slice(0, 2)).toEqual(["blurred", "landing"]);
  });

  it.each(delays)(
    "brings what rolls to rest when the spin is refused after %d ms",
    async (delay) => {
      const stage = start();
      stage.engine.wait();
      await stage.pass(delay);
      stage.engine.present(refused);
      expect(stage.read("lifecycle")).toBe("idle");
      expect(stage.rest).toHaveBeenCalled();
      await stage.pass(50);
      expect(stage.grid()).toEqual(["blurred"]);
      // Also what started only after the answer came was brought to rest.
      expect(stage.rest).toHaveBeenCalledTimes(2);
      expect(stage.all()).toMatchObject({
        "shown.win": "0",
        "shown.balance": "4800",
        "round.events": [],
      });
      expect(stage.reported).toEqual([]);
    },
  );

  it("comes to rest while the connection is lost, and plays a round that comes after all from its start", async () => {
    const stage = start();
    stage.engine.wait();
    await stage.pass(1500);
    stage.engine.rest();
    expect(stage.rest).toHaveBeenCalled();
    expect(stage.read("lifecycle")).toBe("waiting");
    await stage.pass(3000);
    stage.engine.present(answer(rounds.win));
    await stage.untilIdle();
    expect(stage.grid()).toEqual(["blurred", "blurred", "landing", "bouncing"]);
  });

  it("can jump back to what was there before the press", async () => {
    const stage = start();
    stage.engine.resumeAt(answer(rounds.loss));
    const before = stage.read("shown.wins");
    stage.engine.wait();
    stage.engine.present(answer(rounds.win));
    await stage.untilIdle();
    stage.engine.jumpTo(0);
    expect(stage.read("shown.wins")).toBe(before);
  });

  it("does nothing more for a round that is shown at once", () => {
    const stage = start();
    stage.engine.wait();
    stage.engine.resumeAt(answer(rounds.win));
    expect(stage.read("lifecycle")).toBe("idle");
    expect(stage.read("shown.wins")).toBe("600");
  });
});
