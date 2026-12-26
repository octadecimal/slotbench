import type { Json } from "mechanaria-engine-core/contract";
import { describe, expect, it } from "vitest";
import {
  openStandIn,
  standInGame,
  standInMath,
  standInRound,
} from "../stand-in/index.ts";
import { eventWords } from "../round/index.ts";
import { currentEvent, readModeMap } from "./index.ts";

const runs = [{ block: "wait-for-time", ms: 1 }];

/** A round event of each sort: answered, ignored, missing, claimed and in all phases. */
const events: typeof standInMath.events = [
  "round-started",
  "spin-started",
  "grid-revealed",
  "award-applied",
  "round-completed",
];

const orchestrations = {
  late: {
    title: "Tidy up",
    on: { round: "round-started" },
    phase: "after",
    do: runs,
  },
  plain: { title: "Begin", on: { round: "round-started" }, do: runs },
  early: {
    title: "Clear",
    on: { round: "round-started" },
    phase: "before",
    do: runs,
  },
  completed: {
    title: "Round completed",
    on: { round: "round-completed" },
    nothing: true,
  },
  spin: {
    title: "Show the spin",
    on: { round: "spin-started", claims: ["award-applied"] },
    do: runs,
  },
} satisfies Json;

const document = {
  ...standInGame,
  frontend: { ...standInGame.frontend, orchestrations },
};

async function read(
  modes: typeof standInMath.modes = ["base"],
  game: Json = document,
) {
  const { studio } = await openStandIn({ document: game });
  const state = studio.document.read();
  return readModeMap({
    game: state.game,
    reading: {
      ...state.reading,
      math: { ...standInMath, modes, events },
    },
  });
}

describe("the mode map", () => {
  it("has the four states of the lifecycle", async () => {
    expect((await read()).states).toEqual([
      "loading",
      "idle",
      "waiting",
      "presenting",
    ]);
  });

  it("names each event as the Round view does", async () => {
    const { modes } = await read();
    expect(modes[0]?.rows.map(({ name }) => name)).toEqual([
      "round started",
      "spin started",
      "grid revealed",
      "award applied",
      "round completed",
    ]);
    // A kind that is also a name of every object.
    expect(eventWords("constructor").name).toBe("constructor");
  });

  it("works the map out once for each reading", async () => {
    const { studio } = await openStandIn();
    const state = studio.document.read();
    expect(readModeMap(state)).toBe(readModeMap(state));
  });

  it("works the map out again for another game with the same reading", async () => {
    const { studio } = await openStandIn({ document });
    const state = studio.document.read();
    const first = readModeMap(state);
    const { frontend } = state.game;
    const other = readModeMap({
      game: { ...state.game, frontend: { ...frontend, orchestrations: {} } },
      reading: state.reading,
    });
    expect(other).not.toBe(first);
    expect(
      other.modes[0]?.rows.every(({ answered }) => answered === "missing"),
    ).toBe(true);
  });

  it("lists several answers by phase", async () => {
    const { modes } = await read();
    expect(modes[0]?.rows[0]).toMatchObject({
      answered: "answered",
      by: [
        {
          title: "Clear",
          phase: "before",
          at: "frontend/orchestrations/early",
        },
        { title: "Begin", phase: "main" },
        { title: "Tidy up", phase: "after" },
      ],
    });
  });

  it("tells answered with nothing from a missing answer and a claim", async () => {
    const map = await read();
    const [, spin, grid, award, completed] = map.modes[0]?.rows ?? [];
    expect(spin?.answered).toBe("answered");
    expect(completed).toMatchObject({ answered: "nothing", by: [] });
    expect(grid).toMatchObject({ answered: "missing", by: [], claimedBy: [] });
    expect(award).toMatchObject({
      answered: "missing",
      claimedBy: [{ title: "Show the spin" }],
    });
    expect(map.missing).toBe(true);
  });

  it("has a part for each mode and says what a later one shares", async () => {
    const { modes } = await read(["base", "free-spins"]);
    expect(modes.map(({ mode, name }) => [mode, name])).toEqual([
      ["base", "Base game"],
      ["free-spins", "Free spins"],
    ]);
    expect(modes[0]?.rows.map(({ sharedWith }) => sharedWith)).toEqual(
      events.map(() => undefined),
    );
    expect(modes[1]?.rows.map(({ sharedWith }) => sharedWith)).toEqual([
      "Base game",
      "Base game",
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("puts what asks for a round in Idle, and the rest at any time", async () => {
    const ask = {
      block: "call",
      target: "network",
      trigger: "requestRound",
      with: { bet: { from: "shown.bet" } },
    };
    const map = await read(["base"], {
      ...standInGame,
      frontend: {
        ...standInGame.frontend,
        orchestrations: {
          key: {
            title: "Spin with Space",
            on: { target: "input", event: "spinPressed" },
            do: [{ block: "run", orchestration: "ask" }],
          },
          ask: { title: "Ask for a round", do: [ask] },
          gone: {
            title: "Hold",
            on: { target: "network", event: "disconnected" },
            do: runs,
          },
        },
      },
    });
    expect(map.idle.map(({ source, title }) => [source, title])).toEqual([
      ["input.spinPressed", "Spin with Space"],
    ]);
    expect(map.anytime.map(({ source, title }) => [source, title])).toEqual([
      ["network.disconnected", "Hold"],
    ]);
  });
});

describe("the current event", () => {
  const rounds = [standInRound];
  const at = (step: number, lifecycle: "idle" | "presenting", round = "win") =>
    currentEvent(rounds, { round, step, lifecycle });

  it("is the last one shown while the round is presented", () => {
    expect(at(1, "presenting")).toEqual({
      mode: "base",
      kind: "round-started",
    });
  });

  it("is missing before the round starts and after it ends", () => {
    expect(at(0, "presenting")).toBeUndefined();
    expect(at(2, "idle")).toBeUndefined();
    expect(at(1, "presenting", "other")).toBeUndefined();
    expect(
      currentEvent(rounds, { step: 1, lifecycle: "presenting" }),
    ).toBeUndefined();
  });
});
