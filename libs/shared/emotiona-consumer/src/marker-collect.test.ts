import { describe, expect, it } from "vitest";
import type { JsonObject } from "./canonical-json.js";
import { MarkerRoundAudit, parseMarkerGrid } from "./marker-collect.js";
import type { MarkerGrid, MarkerGridAction } from "./types.js";

const action = (
  id: string,
  extra: Partial<MarkerGridAction> = {},
): MarkerGridAction => ({
  id,
  kind: "remove",
  select: { kind: "symbol", id: "P" },
  values: undefined,
  marker: undefined,
  ...extra,
});

const guarded = action("coins", {
  kind: "collect",
  values: [[2n, 1]],
  marker: "M",
});

/** Two reels and two rows; the bottom cell of the second reel is inactive. */
function audit(actions: readonly MarkerGridAction[]) {
  const rules: MarkerGrid = { actions, refill: [] };
  return new MarkerRoundAudit(
    rules,
    { reels: 2, rows: 2 },
    { heights: [2, 2], inactive: [[1, 1]] },
  );
}

const clear = action("clear", { select: { kind: "symbol", id: "X" } });
const cleared = {
  action: "clear",
  operation: "remove",
  before: [
    ["P", "X"],
    ["M", null],
  ],
  after: [
    ["P", null],
    ["M", null],
  ],
  positions: [[0, 1]],
  held: [],
  drawSequences: [],
  collected: "0",
};

describe("MarkerRoundAudit", () => {
  it.each([
    [
      "a null active cell",
      [
        ["P", null],
        ["M", null],
      ],
    ],
    [
      "a symbol on an inactive cell",
      [
        ["P", "X"],
        ["M", "M"],
      ],
    ],
  ])("rejects a reveal with %s", (_name, columns) => {
    expect(() => {
      audit([guarded]).reveal({ columns });
    }).toThrow(/marker collect/u);
  });

  it("rejects a collection skipped at the end of the actions", () => {
    const round = audit([guarded]);
    round.reveal({
      columns: [
        ["P", "X"],
        ["M", null],
      ],
    });
    expect(() => {
      round.event("win-rules-evaluated", false);
    }).toThrow(/left out/u);
  });

  it("rejects a collection skipped before a later action", () => {
    const round = audit([guarded, clear]);
    round.reveal({ columns: cleared.before });
    expect(() => {
      round.transform(1, cleared);
    }).toThrow(/left out/u);
  });

  // A win award, unlike a collection credit, ends the actions, so one that
  // reaches the hard cap cannot excuse a collection still due.
  it("rejects a win award before the collections", () => {
    const round = audit([guarded]);
    round.reveal({
      columns: [
        ["P", "X"],
        ["M", null],
      ],
    });
    expect(() => {
      round.event("award-applied", false);
    }).toThrow(/left out/u);
  });

  it("rejects a win award before the reveal", () => {
    expect(() => {
      audit([guarded]).event("award-applied", false);
    }).toThrow(/marker collect/u);
  });

  it("rejects a round that ends without revealing its grid", () => {
    expect(() => {
      audit([guarded]).event("round-completed", false);
    }).toThrow(/marker collect/u);
  });

  it.each([
    [
      "no marker shows",
      [
        ["P", "X"],
        ["X", null],
      ],
      false,
    ],
    [
      "nothing is eligible",
      [
        ["X", "X"],
        ["M", null],
      ],
      false,
    ],
    [
      "the hard cap ended the round",
      [
        ["P", "X"],
        ["M", null],
      ],
      true,
    ],
  ])("accepts no collection when %s", (_name, columns, capped) => {
    const round = audit([guarded]);
    round.reveal({ columns });
    expect(() => {
      round.event(capped ? "round-completed" : "win-rules-evaluated", capped);
    }).not.toThrow();
  });
});

/** A 3x3 whose middle reel is one cell short, so (1, 2) does not exist. */
const staggered = { heights: [2, 3, 2], inactive: [] };
const tall = { reels: 3, rows: 3 };

describe("staggered marker grid", () => {
  const build = (actions: readonly MarkerGridAction[]) =>
    new MarkerRoundAudit(
      { actions, refill: [["P", 1]] },
      tall,
      // Short reels are the first and last.
      staggered,
    );
  const reveal = [
    ["M", "P", null],
    ["X", "X", "M"],
    ["P", "M", null],
  ];
  const all = { kind: "all" } as const;

  it("collects, counts and refills only the cells that exist", () => {
    const round = build([
      action("clear", { select: all }),
      action("fill", { kind: "refill", select: all }),
      action("coins", {
        kind: "collect",
        select: all,
        values: [[2n, 1]],
        marker: "M",
      }),
    ]);
    const empty = [
      [null, null, null],
      [null, null, null],
      [null, null, null],
    ];
    const full = [
      ["P", "P", null],
      ["P", "P", "P"],
      ["P", "P", null],
    ];
    const cells = [
      [0, 0],
      [0, 1],
      [1, 0],
      [1, 1],
      [1, 2],
      [2, 0],
      [2, 1],
    ];
    const plain = { held: [], collected: "0" };
    round.reveal({ columns: reveal });
    round.transform(1, {
      ...plain,
      action: "clear",
      operation: "remove",
      before: reveal,
      after: empty,
      positions: cells,
      drawSequences: [],
    });
    const fills = cells.map(([reel, row], at) => {
      round.draw(2 + at, `grid-${2 + at}-${reel}-${row}`, 1, 0);
      return 2 + at;
    });
    round.transform(9, {
      ...plain,
      action: "fill",
      operation: "refill",
      before: empty,
      after: full,
      positions: cells,
      drawSequences: fills,
    });
    const coins = cells.map(([reel, row], at) => {
      round.draw(10 + at, `grid-${10 + at}-${reel}-${row}`, 1, 0);
      return 10 + at;
    });
    expect(() => {
      round.transform(17, {
        action: "coins",
        operation: "collect",
        before: full,
        after: empty,
        positions: cells,
        held: [],
        drawSequences: coins,
        // Three markers showed at the start, seven coins pay 2 each.
        markerCount: 3,
        subtotal: "14",
        collected: "42",
      });
    }).not.toThrow();
  });

  it("expands a symbol down only the cells that exist", () => {
    const round = build([
      action("grow", {
        kind: "expand",
        select: { kind: "symbol", id: "M" },
      }),
    ]);
    round.reveal({ columns: reveal });
    expect(() => {
      round.transform(1, {
        action: "grow",
        operation: "expand",
        before: reveal,
        after: [
          ["M", "M", null],
          ["M", "M", "M"],
          ["M", "M", null],
        ],
        positions: [
          [0, 1],
          [1, 0],
          [1, 1],
          [2, 0],
        ],
        held: [],
        drawSequences: [],
        collected: "0",
      });
    }).not.toThrow();
  });

  it.each([0, 2])("rejects a symbol above reel %i", (reel) => {
    const columns = reveal.map((column) => [...column]);
    columns[reel]![2] = "M";
    expect(() => {
      build([guarded]).reveal({ columns });
    }).toThrow(/marker collect/u);
  });
});

describe("parseMarkerGrid", () => {
  const symbols = ["M", "P"];
  const coins = {
    id: "coins",
    kind: "collect",
    select: { kind: "all" },
    values: [
      ["1", 1],
      ["2", 2],
    ],
    marker: "M",
  };
  const fill = { id: "fill", kind: "refill", select: { kind: "all" } };
  const settings = (extra: JsonObject = {}): JsonObject => ({
    repeat: "none",
    limit: 0,
    actions: [coins],
    ...extra,
  });
  const parse = (raw: JsonObject) =>
    parseMarkerGrid(raw, symbols, tall, {
      heights: [2, 3, 2],
      inactive: [[1, 0]],
    });
  const position = (column: number, row: number) =>
    settings({
      actions: [{ ...coins, select: { kind: "position", column, row } }],
    });

  it("accepts canonical settings", () => {
    expect(parse(position(1, 2))).toBeDefined();
    expect(
      parse(
        settings({
          actions: [coins, fill],
          refill: [
            ["M", 1],
            ["P", 3],
          ],
        }),
      ),
    ).toBeDefined();
  });

  it.each([
    ["a position above a short reel", position(0, 2)],
    ["an inactive position", position(1, 0)],
    [
      "a refill that selects a symbol",
      settings({
        actions: [coins, { ...fill, select: { kind: "symbol", id: "P" } }],
        refill: [["P", 1]],
      }),
    ],
    ["a threshold", settings({ threshold: 2 })],
    ["untilNoWin", settings({ untilNoWin: false })],
    ["an extra action field", settings({ actions: [{ ...coins, extra: 1 }] })],
    [
      "an extra selection field",
      settings({ actions: [{ ...coins, select: { kind: "all", id: "P" } }] }),
    ],
    ["unused refill weights", settings({ refill: [["P", 1]] })],
    ["empty refill weights", settings({ refill: [] })],
    [
      "coin weights with a common factor",
      settings({
        actions: [
          {
            ...coins,
            values: [
              ["1", 2],
              ["2", 4],
            ],
          },
        ],
      }),
    ],
    [
      "refill weights with a common factor",
      settings({ actions: [coins, fill], refill: [["P", 5]] }),
    ],
  ])("rejects %s", (_name, raw) => {
    expect(() => parse(raw)).toThrow(/marker collect/u);
  });
});
