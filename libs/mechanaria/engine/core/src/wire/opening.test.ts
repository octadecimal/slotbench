import { describe, expect, it } from "vitest";
import { samplesIn } from "../document/samples.test-support.ts";
import {
  checkRecordedRound,
  recordedRoundSchema,
  roundProblemsBase,
} from "./index.ts";

type Grid = (string | null)[][];
interface Round {
  total: string;
  events: {
    sequence: number;
    modePath: string[];
    delta: string;
    runningTotal: string;
    payload: Record<string, unknown>;
  }[];
}

const sample = samplesIn("valid/wire/recorded-round").find(
  ({ name }) => name === "opening",
);
const openingRound = () => structuredClone(sample?.json) as Round;

/** The sample, with the landed grid and the grid after the opening replaced. */
function withGrids(before: Grid, after: Grid): Round {
  const round = openingRound();
  round.events[1]!.payload["columns"] = before;
  Object.assign(round.events[2]!.payload, {
    before,
    after,
    positions: before.flatMap((column, reel) =>
      column.flatMap((cell, row) =>
        cell === after[reel]![row] ? [] : [[reel, row]],
      ),
    ),
  });
  return round;
}

const renumbered = (round: Round) => {
  for (const [sequence, event] of round.events.entries()) {
    event.sequence = sequence;
  }
  return round;
};

const messages = (round: Round) => {
  const checked = checkRecordedRound(round);
  return checked.ok ? [] : checked.problems.map(({ message }) => message);
};

describe("an opening", () => {
  it("passes with a reel that was already full, beside one that opens", () => {
    expect(messages(openingRound())).toEqual([]);
  });

  it("passes when every reel with the symbol was full already", () => {
    const full = [
      ["w", "w"],
      ["b", "a"],
      ["c", "a"],
    ];
    const round = withGrids(full, structuredClone(full));
    round.events.splice(3, 2, {
      ...round.events[3]!,
      payload: { kind: "win-rules-evaluated", candidates: [] },
    });
    round.events.at(-1)!.runningTotal = "0";
    round.total = "0";
    expect(messages(renumbered(round))).toEqual([]);
  });

  const before = [
    ["w", "a"],
    ["b", "w"],
    ["c", "a"],
  ];

  it.each<[string, Grid, Grid, string]>([
    [
      "a reel that is filled only in part",
      [
        ["w", "a", "b"],
        ["c", "d", "a"],
        ["c", "a", "b"],
      ],
      [
        ["w", "w", "b"],
        ["c", "d", "a"],
        ["c", "a", "b"],
      ],
      "Reel 0 is filled only in part.",
    ],
    [
      "a reel that opened without the symbol",
      before,
      [
        ["w", "w"],
        ["w", "w"],
        ["w", "w"],
      ],
      'Reel 2 opened without the symbol "w".',
    ],
    [
      "a reel that has the symbol and stayed closed",
      before,
      [
        ["w", "w"],
        ["b", "w"],
        ["c", "a"],
      ],
      'Reel 1 has the symbol "w" and stayed closed.',
    ],
    [
      "two symbols that open",
      before,
      [
        ["w", "w"],
        ["b", "b"],
        ["c", "a"],
      ],
      'Two symbols open, "w" and "b". Only one opens.',
    ],
    [
      "a changed cell on another reel",
      before,
      [
        ["w", "w"],
        ["w", "w"],
        ["c", "b"],
      ],
      "Reel 2 is filled only in part.",
    ],
    [
      "no change where nothing was full",
      [
        ["w", "a"],
        ["b", "a"],
        ["c", "b"],
      ],
      [
        ["w", "a"],
        ["b", "a"],
        ["c", "b"],
      ],
      "Nothing changed, and no symbol fills every reel that has it, so none opened.",
    ],
  ])("refuses %s", (_name, landed, after, message) => {
    const round = withGrids(landed, after);
    const rows = landed[0]!.length;
    if (rows !== 2) {
      Object.assign(round, { dimensions: { reels: 3, rows } });
      round.events[0]!.payload["dimensions"] = { reels: 3, rows };
    }
    expect(messages(round)).toContain(message);
  });

  it("refuses positions that list the whole reel", () => {
    const round = openingRound();
    round.events[2]!.payload["positions"] = [
      [0, 0],
      [0, 1],
    ];
    expect(messages(round)).toEqual([
      "The changed positions must equal the cells that differ before and after.",
    ]);
  });

  it("refuses a grid that did not stand, and a draw", () => {
    const stood = openingRound();
    (stood.events[1]!.payload["columns"] as Grid)[2]![0] = "b";
    expect(messages(stood)).toContain(
      'Before the opening, cell [2, 0] is "b", not "c".',
    );

    const drew = openingRound();
    drew.events[2]!.payload["drawSequences"] = [1];
    expect(messages(drew)).toEqual(["An opening draws nothing."]);
  });

  it("refuses an opening after the count", () => {
    const round = openingRound();
    const [opening, count, award] = round.events.splice(2, 3);
    round.events.splice(2, 0, count!, award!, opening!);
    opening!.runningTotal = award!.runningTotal;
    expect(messages(renumbered(round))).toContain(
      "An opening comes before the wins are counted, not after.",
    );
  });

  it.each(["a paid win", "a count of nothing"])(
    "refuses an opening after %s, also when the reels landed again",
    (earlier) => {
      const round = openingRound();
      const [, landed, , count, award] = round.events;
      const paid = earlier === "a paid win";
      const first = structuredClone(count!);
      const candidates = first.payload["candidates"] as { id: string }[];
      first.payload["candidates"] = paid
        ? candidates.map((win) => ({ ...win, id: "earlier" }))
        : [];
      const pay = structuredClone(award!);
      pay.payload["id"] = "earlier";
      round.events.splice(
        2,
        0,
        first,
        ...(paid ? [pay] : []),
        structuredClone(landed!),
      );
      if (paid) {
        // What the earlier win paid stays in the total from then on.
        for (const event of round.events.slice(4)) {
          event.runningTotal = String(1_000_000 + Number(event.runningTotal));
        }
        round.total = "2000000";
      }
      expect(messages(renumbered(round))).toEqual([
        "An opening comes before the wins are counted, not after.",
      ]);
    },
  );

  it("refuses an opening before the reels have landed", () => {
    const round = openingRound();
    const [landed, opening] = round.events.splice(1, 2);
    round.events.splice(1, 0, opening!, landed!);
    expect(messages(renumbered(round))).toContain(
      "An opening comes after the reels have landed.",
    );
  });

  it("refuses two openings", () => {
    const round = openingRound();
    round.events.splice(3, 0, structuredClone(round.events[2]!));
    round.events[3]!.payload["before"] = round.events[3]!.payload["after"];
    round.events[3]!.payload["positions"] = [];
    expect(messages(renumbered(round))).toContain(
      "A round opens at most once.",
    );
  });

  it("refuses an opening without a count after it, or with two", () => {
    const none = openingRound();
    none.events.splice(3, 2);
    none.events.at(-1)!.runningTotal = "0";
    none.total = "0";
    expect(messages(renumbered(none))).toEqual([
      "A `win-rules-evaluated` event must follow `grid-transformed`.",
    ]);

    const two = openingRound();
    two.events.splice(5, 0, {
      ...structuredClone(two.events[3]!),
      runningTotal: "1000000",
      payload: { kind: "win-rules-evaluated", candidates: [] },
    });
    expect(messages(renumbered(two))).toEqual([
      "Only one `win-rules-evaluated` follows an opening.",
    ]);
  });

  it.each(["before", "after"])(
    "refuses an opening together with a fall %s it",
    (order) => {
      const round = openingRound();
      const opening = round.events[2]!;
      const fall = structuredClone(opening);
      fall.payload["operation"] = "cascade";
      if (order === "after") {
        fall.runningTotal = "1000000";
        round.events.splice(5, 0, fall);
      } else {
        round.events.splice(2, 0, fall);
      }
      expect(messages(renumbered(round))).toContain(
        "A round cannot hold both an opening and a fall.",
      );
    },
  );

  it("is refused by a game whose math says nothing of it", () => {
    const [first] = roundProblemsBase(
      recordedRoundSchema.parse(openingRound()),
    );
    expect(first?.message).toBe("This game does not carry `grid-transformed`.");
  });
});
