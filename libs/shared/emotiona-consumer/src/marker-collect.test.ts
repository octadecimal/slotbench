import { describe, expect, it } from "vitest";
import { MarkerRoundAudit } from "./marker-collect.js";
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
      audit([guarded]).reveal(columns);
    }).toThrow(/marker collect/u);
  });

  it("rejects a collection skipped at the end of the actions", () => {
    const round = audit([guarded]);
    round.reveal([
      ["P", "X"],
      ["M", null],
    ]);
    expect(() => {
      round.event("win-rules-evaluated", false);
    }).toThrow(/left out/u);
  });

  it("rejects a collection skipped before a later action", () => {
    const round = audit([guarded, clear]);
    round.reveal(cleared.before);
    expect(() => {
      round.transform(1, cleared);
    }).toThrow(/left out/u);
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
    round.reveal(columns);
    expect(() => {
      round.event(capped ? "round-completed" : "win-rules-evaluated", capped);
    }).not.toThrow();
  });
});
