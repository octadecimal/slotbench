import { describe, expect, it } from "vitest";
import { openStandIn, standInGame, standInRound } from "../stand-in/index.ts";
import {
  allShown,
  eventWords,
  modelValues,
  readRound,
  stepName,
  type PlayedRound,
} from "./index.ts";

const event = (
  kind: string,
  more: Readonly<Record<string, string | number | readonly string[]>> = {},
  modePath: readonly string[] = ["base"],
) => ({
  modePath,
  delta: "0",
  runningTotal: "1000000",
  payload: { kind, ...more },
});

/** Two awards that one orchestration claims, and a kind nobody knows. */
const made: PlayedRound = {
  session: { currency: "USD", language: "en" },
  answer: {
    bet: "100",
    round: {
      wager: "1000000",
      events: [
        event("round-started"),
        event("award-applied", { id: "a", requested: "500000" }),
        event("award-applied", { id: "b", requested: "500000" }),
        event("meteor-strike", { size: 3 }, ["base", "free-spins"]),
        event("round-completed", { reason: "finished" }),
      ],
    },
  },
};

async function graph(claims: boolean) {
  const { frontend } = standInGame;
  const { studio } = await openStandIn({
    document: {
      ...standInGame,
      frontend: {
        ...frontend,
        orchestrations: {
          ...frontend.orchestrations,
          ...(claims && {
            pay: {
              title: "Show wins",
              on: { round: "round-started", claims: ["award-applied"] },
              do: [{ block: "wait-for-time", ms: 1 }],
            },
          }),
        },
      },
    },
  });
  return studio.document.read().reading.graph;
}

describe("the steps of a round", () => {
  it("has a step for each event of a sample round, with its mode", async () => {
    const read = readRound(standInRound, await graph(false));
    expect(read.stops).toEqual([0, 1, 2]);
    expect(read.events.map(({ name, short }) => [name, short])).toEqual([
      ["round started", "begin"],
      ["round completed", "end"],
    ]);
    expect(read.bands).toEqual([{ mode: "Base game", from: 0, to: 1 }]);
    expect(read.events[0]?.answers.map(({ title }) => title)).toEqual([
      "Round started",
    ]);
    expect(stepName(0, read)).toBe("Step 0");
    expect(stepName(2, read)).toBe("Step 2 · Base game · round completed");
  });

  it("passes claimed events in one go, and names who claims them", async () => {
    const read = readRound(made, await graph(true));
    expect(read.stops).toEqual([0, 3, 4, 5]);
    expect(read.events[0]?.answers.map(({ title }) => title)).toEqual([
      "Round started",
      "Show wins",
    ]);
    expect(read.events[1]?.claimedBy.map(({ title }) => title)).toEqual([
      "Show wins",
    ]);
    expect(read.events[2]?.claimedBy).toHaveLength(1);
    expect(read.events[3]?.claimedBy).toEqual([]);
  });

  it("shows a kind it does not know by its own name, and what it recorded", async () => {
    const read = readRound(made, await graph(false));
    expect(read.events[3]).toMatchObject({
      name: "meteor-strike",
      short: "meteor-strike",
      mode: "Free spins",
      detail: "size = 3",
      answers: [],
    });
    expect(read.bands.map(({ mode }) => mode)).toEqual([
      "Base game",
      "Free spins",
      "Base game",
    ]);
  });

  it("writes amounts in the session's money", async () => {
    const read = readRound(made, await graph(false));
    expect(read.events[4]?.detail).toBe("The round pays $1.00");
  });
});

describe("the values of the model", () => {
  const fields = {
    "shown.win": { type: "money", start: "0" },
    "settled.win": { type: "money", start: "0" },
  } as const;
  const session = { currency: "USD", language: "en" };

  it("writes money, and says when the player is behind", () => {
    expect(
      modelValues({ win: { settled: "300", shown: "100" } }, fields, session),
    ).toEqual([
      {
        name: "win",
        settled: "$3.00",
        shown: "$1.00",
        isShown: true,
        behind: true,
      },
    ]);
  });

  it("leaves a value that is not there missing, not zero", () => {
    expect(
      modelValues({ win: { settled: "300", shown: null } }, fields, session),
    ).toEqual([
      {
        name: "win",
        settled: "$3.00",
        shown: undefined,
        isShown: true,
        behind: false,
      },
    ]);
  });
});

const winless = (lineId: string | null, amount = "1000000"): PlayedRound => ({
  ...made,
  answer: {
    ...made.answer,
    round: {
      ...made.answer.round,
      events: [
        {
          modePath: ["base"],
          delta: "0",
          runningTotal: "0",
          payload: {
            kind: "win-rules-evaluated",
            ...{
              candidates: [
                {
                  id: "a",
                  ruleId: "pairs",
                  lineId,
                  symbolId: "cherry",
                  positions: [[0, 0]],
                  base: amount,
                  bonuses: [],
                  multiplier: "1",
                  amount,
                  disposition: "accepted",
                },
              ],
            },
          },
        },
      ],
    },
  },
});

describe("what an event recorded", () => {
  it("names a win that has no line", async () => {
    const read = readRound(winless(null), await graph(false));
    expect(read.events[0]?.detail).toBe("cherry pays $1.00");
  });

  it('writes "?" for an amount that cannot be read or written', async () => {
    const all = await graph(false);
    const detail = (round: PlayedRound) =>
      readRound(round, all).events[0]?.detail;
    expect(detail({ ...winless("top"), session: made.session })).toContain(
      "$1.00",
    );
    for (const session of [
      { currency: "", language: "en" },
      { currency: "dollars", language: "en" },
      { currency: "USD", language: "" },
    ]) {
      expect(detail({ ...winless("top"), session })).toBe(
        "cherry on line top pays ?",
      );
    }
    for (const answer of [
      { bet: "much", wager: "1000000" },
      { bet: "100", wager: "0" },
    ]) {
      const round = winless("top");
      expect(
        detail({
          ...round,
          answer: {
            bet: answer.bet,
            round: { ...round.answer.round, wager: answer.wager },
          },
        }),
      ).toBe("cherry on line top pays ?");
    }
  });

  it("starts a new band when any part of the mode path changes", async () => {
    const read = readRound(
      {
        ...made,
        answer: {
          ...made.answer,
          round: {
            ...made.answer.round,
            events: [
              event("round-started", {}, ["base", "spins"]),
              event("spin-started", {}, ["bonus", "spins"]),
              event("round-completed", { reason: "finished" }, [
                "bonus",
                "spins",
              ]),
            ],
          },
        },
      },
      await graph(false),
    );
    expect(read.bands).toEqual([
      { mode: "Spins", from: 0, to: 0 },
      { mode: "Spins", from: 1, to: 2 },
    ]);
  });

  it("has the words for each kind of event", () => {
    expect(eventWords("drawn")).toEqual({ name: "stop drawn", short: "draw" });
    expect(eventWords("constructor")).toEqual({
      name: "constructor",
      short: "constructor",
    });
  });
});

describe("comparing the model", () => {
  const data = { type: "data", start: null } as const;
  const money = { type: "money", start: "0" } as const;
  const session = { currency: "USD", language: "en" };
  const of = (
    settled: Parameters<typeof modelValues>[0][string]["settled"],
    shown: Parameters<typeof modelValues>[0][string]["shown"],
  ) =>
    modelValues(
      { grid: { settled, shown } },
      { "settled.grid": data, "shown.grid": data },
      session,
    )[0];

  it("compares the values, not how they are written", () => {
    expect(of(1, "1")?.behind).toBe(true);
    expect(of({ a: 1, b: 2 }, { b: 2, a: 1 })?.behind).toBe(false);
  });

  it('writes "?" for money that is not an amount', () => {
    const [row] = modelValues(
      { win: { settled: 3, shown: "much" } },
      { "settled.win": money, "shown.win": money },
      session,
    );
    expect(row).toMatchObject({ settled: "?", shown: "?" });
  });

  it("reads only fields that the model has of its own", () => {
    const [row] = modelValues(
      { constructor: { settled: "a", shown: "a" } },
      {},
      session,
    );
    expect(row?.isShown).toBe(false);
  });

  it("is not all shown while a value that should be shown is missing", () => {
    const fields = { "settled.win": money, "shown.win": money };
    const rows = (shown: string | null) =>
      modelValues(
        {
          win: { settled: "1", shown },
          seed: { settled: "a", shown: null },
        },
        { ...fields, "settled.seed": data },
        session,
      );
    expect(allShown(rows("1"))).toBe(true);
    expect(allShown(rows(null))).toBe(false);
  });

  it("describes a grid-transformed event with its name, mark, and detail", async () => {
    const transformed: PlayedRound = {
      ...made,
      answer: {
        ...made.answer,
        round: {
          ...made.answer.round,
          events: [
            {
              modePath: ["base"],
              delta: "0",
              runningTotal: "0",
              payload: {
                kind: "grid-transformed",
                ...{
                  action: "cascade",
                  operation: "cascade",
                  before: [["a", "b"]],
                  after: [["b", "c"]],
                  positions: [
                    [0, 0],
                    [0, 1],
                  ],
                  held: [],
                  drawSequences: [0],
                  collected: "0",
                },
              },
            },
          ],
        },
      },
    };
    const read = readRound(transformed, await graph(false));
    expect(read.events[0]).toMatchObject({
      kind: "grid-transformed",
      name: "grid transformed",
      short: "fall",
      detail: "2 cells change by cascade",
    });
  });

  it.each([
    [[[0, 1]], "1 cell changes as the reels open"],
    [
      [
        [0, 1],
        [1, 1],
      ],
      "2 cells change as the reels open",
    ],
    [[], "The reels open, and no cell changes"],
  ])("calls an opening by what it does", async (positions, detail) => {
    const opening = {
      modePath: ["base"],
      delta: "0",
      runningTotal: "0",
      payload: {
        kind: "grid-transformed",
        ...{
          action: "open",
          operation: "expand",
          before: [["w", "a"]],
          after: [["w", "w"]],
          positions,
          held: [],
          drawSequences: [],
          collected: "0",
        },
      },
    };
    const read = readRound(
      {
        ...made,
        answer: {
          ...made.answer,
          round: { ...made.answer.round, events: [opening] },
        },
      },
      await graph(false),
    );
    expect(read.events[0]).toMatchObject({
      name: "reels opened",
      short: "open",
      detail,
    });
  });

  it("lists every stop and fall label across a 4-win cascading round", async () => {
    const events: PlayedRound["answer"]["round"]["events"][number][] = [
      event("round-started"),
      event("spin-started"),
      event("grid-revealed"),
    ];
    for (let w = 0; w < 4; w += 1) {
      events.push(
        event("win-rules-evaluated"),
        event("award-applied", { id: `win-${w}`, requested: "2000000" }),
        {
          modePath: ["base"],
          delta: "0",
          runningTotal: String((w + 1) * 2_000_000),
          payload: {
            kind: "grid-transformed",
            ...{
              action: "cascade",
              operation: "cascade",
              before: [["a", "b"]],
              after: [["b", "c"]],
              positions: [
                [0, 0],
                [0, 1],
              ],
              held: [],
              drawSequences: [0],
              collected: "0",
            },
          },
        },
      );
    }
    events.push(
      event("win-rules-evaluated"),
      event("round-completed", { reason: "finished" }),
    );
    const read = readRound(
      {
        ...made,
        answer: {
          ...made.answer,
          round: { ...made.answer.round, events },
        },
      },
      await graph(false),
    );
    expect(read.stops).toEqual(
      Array.from({ length: events.length + 1 }, (_, i) => i),
    );
    expect(
      read.events
        .filter((e) => e.kind === "grid-transformed")
        .map((e) => e.short),
    ).toEqual(["fall", "fall", "fall", "fall"]);
  });
});
