import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { format } from "prettier";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { samplesIn, schemas } from "../document/samples.test-support.ts";
import {
  checkRecordedRound,
  recordedRoundSchema,
  roundProblemsBase,
} from "./index.ts";
import { wire } from "./wire.test-support.ts";

const kinds = Object.entries(wire);

describe.each(kinds)("%s", (kind, { schema, problems }) => {
  const file = new URL(`${kind}.schema.json`, schemas);
  const valid = samplesIn(`valid/wire/${kind}`);

  it.each(valid)("passes the sample $name", ({ json }) => {
    expect(problems(json)).toEqual([]);
    // It is plain JSON: nothing is lost or added on the way.
    expect(schema.parse(json)).toEqual(json);
  });

  // To write the files again: corepack pnpm exec vitest run --update
  it("has a JSON Schema that matches the TypeScript", async () => {
    const json = z.toJSONSchema(schema, { io: "input" });
    await expect(
      await format(JSON.stringify(json), { parser: "json" }),
    ).toMatchFileSnapshot(fileURLToPath(file));
  });

  it("has a JSON Schema that refuses the samples that break it, and only those", () => {
    const committed = z.fromJSONSchema(
      JSON.parse(readFileSync(file, "utf8")) as z.core.JSONSchema.JSONSchema,
    );
    for (const { name, json } of valid) {
      expect([name, committed.safeParse(json).success]).toEqual([name, true]);
    }
    for (const { name, json } of samplesIn(`invalid/${kind}`)) {
      const { document, fails } = json as {
        document: unknown;
        fails: { rule: unknown };
      };
      expect([name, committed.safeParse(document).success]).toEqual([
        name,
        fails.rule !== "schema",
      ]);
    }
  });
});

it("says which kinds of event it carries when it refuses one", () => {
  const [sample] = samplesIn("valid/wire/recorded-round");
  const round = sample?.json as { events: { payload: unknown }[] };
  const checked = checkRecordedRound({
    ...round,
    events: [{ ...round.events[0], payload: { kind: "cells-revealed" } }],
  });

  expect(checked.ok ? "" : checked.problems[0]?.message).toBe(
    'The event kind "cells-revealed" is not carried. A round holds round-started, spin-started, drawn, grid-revealed, win-rules-evaluated, grid-transformed, award-applied and round-completed.',
  );
});

const [cascadeSample] = samplesIn("valid/wire/recorded-round").filter(
  ({ name }) => name === "cascade",
);
const cascadeRound = () =>
  structuredClone(cascadeSample?.json) as Record<string, unknown> & {
    events: Array<{
      sequence: number;
      modePath: string[];
      delta: string;
      runningTotal: string;
      payload: Record<string, unknown>;
    }>;
  };

describe("evaluator 8 and grid-transformed", () => {
  it("accepts a cascade where a winning cell gets the same symbol again and is absent from positions", () => {
    const round = cascadeRound();
    const revealed = round.events[1]!;
    (revealed.payload["columns"] as string[][])[1] = ["a", "a"];
    const gt = round.events[7]!;
    gt.payload = {
      ...gt.payload,
      before: [
        ["b", "a"],
        ["a", "a"],
        ["d", "a"],
      ],
      after: [
        ["a", "b"],
        ["a", "a"],
        ["c", "d"],
      ],
      positions: [
        [0, 0],
        [0, 1],
        [2, 0],
        [2, 1],
      ],
    };
    expect(checkRecordedRound(round)).toEqual({ ok: true, value: round });
  });

  it("accepts shared cells across multiple accepted wins, removing each shared cell once", () => {
    const round = cascadeRound();
    const evalEvent = round.events[2]!;
    evalEvent.payload = {
      kind: "win-rules-evaluated",
      candidates: [
        {
          id: "win-0",
          ruleId: "line",
          lineId: "bottom",
          symbolId: "a",
          positions: [
            [0, 1],
            [1, 1],
            [2, 1],
          ],
          base: "500000",
          bonuses: [],
          multiplier: "1",
          amount: "500000",
          disposition: "accepted",
        },
        {
          id: "win-1",
          ruleId: "line",
          lineId: "v",
          symbolId: "a",
          positions: [
            [0, 0],
            [1, 1],
            [2, 0],
          ],
          base: "500000",
          bonuses: [],
          multiplier: "1",
          amount: "500000",
          disposition: "accepted",
        },
      ],
    };
    round.events.splice(
      3,
      1,
      {
        sequence: 3,
        modePath: ["base"],
        delta: "500000",
        runningTotal: "500000",
        payload: { kind: "award-applied", id: "win-0", requested: "500000" },
      },
      {
        sequence: 4,
        modePath: ["base"],
        delta: "500000",
        runningTotal: "1000000",
        payload: { kind: "award-applied", id: "win-1", requested: "500000" },
      },
    );
    round.events.splice(
      5,
      0,
      {
        sequence: 5,
        modePath: ["base"],
        delta: "0",
        runningTotal: "1000000",
        payload: {
          kind: "drawn",
          id: "refill-3",
          bound: 4,
          value: 0,
          rejected: 0,
        },
      },
      {
        sequence: 6,
        modePath: ["base"],
        delta: "0",
        runningTotal: "1000000",
        payload: {
          kind: "drawn",
          id: "refill-4",
          bound: 4,
          value: 0,
          rejected: 0,
        },
      },
    );
    round.events.forEach((e, idx) => {
      e.sequence = idx;
    });
    const gt = round.events[10]!;
    gt.payload = {
      ...gt.payload,
      after: [
        ["x", "y"],
        ["b", "c"],
        ["x", "y"],
      ],
      positions: [
        [0, 0],
        [0, 1],
        [1, 0],
        [1, 1],
        [2, 0],
        [2, 1],
      ],
      drawSequences: [5, 6, 7, 8, 9],
    };
    expect(checkRecordedRound(round)).toEqual({ ok: true, value: round });
  });

  it("accepts a round ending after a win without a fall", () => {
    const round = cascadeRound();
    round.events = [...round.events.slice(0, 4), round.events[9]!];
    round.events.forEach((e, idx) => {
      e.sequence = idx;
    });
    expect(checkRecordedRound(round)).toEqual({ ok: true, value: round });
  });

  it("refuses a changed cell in before or wrong positions", () => {
    const badBefore = cascadeRound();
    (badBefore.events[7]!.payload["before"] as string[][])[0]![0] = "z";
    const r1 = checkRecordedRound(badBefore);
    expect(r1.ok ? "" : r1.problems[0]?.message).toContain(
      "Before the fall, cell [0, 0]",
    );

    const badPos = cascadeRound();
    badPos.events[7]!.payload["positions"] = [[0, 0]];
    const r2 = checkRecordedRound(badPos);
    expect(r2.ok ? "" : r2.problems[0]?.message).toContain("changed positions");
  });

  it("refuses symbols falling in the wrong order or a win not taken away", () => {
    const wrongOrder = cascadeRound();
    wrongOrder.events[7]!.payload["after"] = [
      ["b", "a"],
      ["b", "c"],
      ["c", "d"],
    ];
    wrongOrder.events[7]!.payload["positions"] = [
      [1, 0],
      [1, 1],
      [2, 0],
      [2, 1],
    ];
    const r1 = checkRecordedRound(wrongOrder);
    expect(r1.ok ? "" : r1.problems[0]?.message).toContain("In reel 0");
  });

  it("refuses a missing award before grid-transformed", () => {
    const missingAward = cascadeRound();
    missingAward.events.splice(3, 1);
    missingAward.events.forEach((e, idx) => {
      e.sequence = idx;
      e.delta = "0";
      e.runningTotal = "0";
    });
    missingAward["total"] = "0";
    const r = checkRecordedRound(missingAward);
    expect(r.ok ? "" : r.problems[0]?.message).toContain("must be paid");
  });

  it("refuses a missing win-rules-evaluated after grid-transformed", () => {
    const noEvalAfter = cascadeRound();
    noEvalAfter.events.splice(8, 1);
    noEvalAfter.events.forEach((e, idx) => {
      e.sequence = idx;
    });
    const r = checkRecordedRound(noEvalAfter);
    expect(r.ok ? "" : r.problems[0]?.message).toContain("win-rules-evaluated");
  });

  it.each([
    "cells-revealed",
    "variable-set",
    "feature-entered",
    "feature-exited",
  ])("refuses uncarried event kind %s by name", (kind) => {
    const round = cascadeRound();
    round.events[1]!.payload = { kind };
    const r = checkRecordedRound(round);
    expect(r.ok ? "" : r.problems[0]?.message).toContain(kind);
  });

  it.each([
    "mystery",
    "expand",
    "hold",
    "collect",
    "lock",
    "remove",
    "refill",
    "respin",
    "carry-lock",
  ])("refuses uncarried operation %s by name", (operation) => {
    const round = cascadeRound();
    round.events[7]!.payload["operation"] = operation;
    const r = checkRecordedRound(round);
    expect(r.ok ? "" : r.problems[0]?.message).toContain(operation);
  });

  it("refuses held cells, locked values, collected amount, and wagerMode by name", () => {
    const withHeld = cascadeRound();
    withHeld.events[7]!.payload["held"] = [[0, 0]];
    const rHeld = checkRecordedRound(withHeld);
    expect(rHeld.ok ? "" : rHeld.problems[0]?.message).toContain("Held");

    const withHeldCells = cascadeRound();
    withHeldCells.events[7]!.payload["heldCells"] = [];
    const rHeldCells = checkRecordedRound(withHeldCells);
    expect(rHeldCells.ok ? "" : rHeldCells.problems[0]?.message).toContain(
      "heldCells",
    );

    const withLocked = cascadeRound();
    withLocked.events[7]!.payload["lockedValues"] = [];
    const rLocked = checkRecordedRound(withLocked);
    expect(rLocked.ok ? "" : rLocked.problems[0]?.message).toContain(
      "lockedValues",
    );

    const withCollected = cascadeRound();
    withCollected.events[7]!.payload["collected"] = "1000000";
    const rCollected = checkRecordedRound(withCollected);
    expect(rCollected.ok ? "" : rCollected.problems[0]?.message).toContain(
      "1000000",
    );

    const withWagerMode = cascadeRound();
    withWagerMode.events[0]!.payload["wagerMode"] = {
      kind: "ante-bet",
      id: "ante",
      cost: "1250000",
    };
    const rWager = checkRecordedRound(withWagerMode);
    expect(rWager.ok ? "" : rWager.problems[0]?.message).toContain("wagerMode");
  });

  it("refuses mismatched dimensions naming the differing numbers", () => {
    const mismatchStart = cascadeRound();
    mismatchStart.events[0]!.payload["dimensions"] = { reels: 5, rows: 3 };
    const r1 = checkRecordedRound(mismatchStart);
    expect(r1.ok ? "" : r1.problems[0]?.message).toContain("5 by 3");
    expect(r1.ok ? "" : r1.problems[0]?.message).toContain("3 by 2");

    const mismatchGrid = cascadeRound();
    (mismatchGrid.events[1]!.payload["columns"] as string[][]).push(["a", "b"]);
    const r2 = checkRecordedRound(mismatchGrid);
    expect(r2.ok ? "" : r2.problems[0]?.message).toContain("3 reels");
    expect(r2.ok ? "" : r2.problems[0]?.message).toContain("4");
  });

  it("refuses drawSequences that name draws from an earlier grid", () => {
    const round = cascadeRound();
    // Insert three reel-stop draws before grid-revealed (sequences 1, 2, 3).
    round.events.splice(
      1,
      0,
      {
        sequence: 1,
        modePath: ["base"],
        delta: "0",
        runningTotal: "0",
        payload: {
          kind: "drawn",
          id: "reel-0",
          bound: 4,
          value: 0,
          rejected: 0,
        },
      },
      {
        sequence: 2,
        modePath: ["base"],
        delta: "0",
        runningTotal: "0",
        payload: {
          kind: "drawn",
          id: "reel-1",
          bound: 4,
          value: 0,
          rejected: 0,
        },
      },
      {
        sequence: 3,
        modePath: ["base"],
        delta: "0",
        runningTotal: "0",
        payload: {
          kind: "drawn",
          id: "reel-2",
          bound: 4,
          value: 0,
          rejected: 0,
        },
      },
    );
    round.events.forEach((e, idx) => {
      e.sequence = idx;
    });
    const gt = round.events.find(
      (e) => e.payload["kind"] === "grid-transformed",
    )!;
    gt.payload["drawSequences"] = [1, 2, 3];
    const r = checkRecordedRound(round);
    expect(r.ok).toBe(false);
    expect(r.ok ? "" : r.problems[0]?.message).toMatch(
      /after the last `win-rules-evaluated`|for this fall/i,
    );

    const wrongCount = cascadeRound();
    wrongCount.events[7]!.payload["drawSequences"] = [4, 5];
    const rCount = checkRecordedRound(wrongCount);
    expect(rCount.ok).toBe(false);
    expect(rCount.ok ? "" : rCount.problems[0]?.message).toMatch(
      /Expected 3 draw sequences/i,
    );

    const dupSeq = cascadeRound();
    dupSeq.events[7]!.payload["drawSequences"] = [4, 4, 5];
    const rDup = checkRecordedRound(dupSeq);
    expect(rDup.ok).toBe(false);
    expect(rDup.ok ? "" : rDup.problems[0]?.message).toMatch(
      /Draw sequence 4/i,
    );

    const nonDraw = cascadeRound();
    nonDraw.events[7]!.payload["drawSequences"] = [0, 5, 6];
    const rNonDraw = checkRecordedRound(nonDraw);
    expect(rNonDraw.ok).toBe(false);
    expect(rNonDraw.ok ? "" : rNonDraw.problems[0]?.message).toMatch(
      /Draw sequence 0/i,
    );
  });

  it("refuses a refilled cell that is empty (null)", () => {
    const round = cascadeRound();
    const gt = round.events[7]!;
    gt.payload["after"] = [
      [null, "b"],
      ["b", "c"],
      ["c", "d"],
    ];
    gt.payload["positions"] = [
      [0, 0],
      [0, 1],
      [1, 0],
      [1, 1],
      [2, 0],
      [2, 1],
    ];
    const r = checkRecordedRound(round);
    expect(r.ok).toBe(false);
    expect(r.ok ? "" : r.problems[0]?.message).toMatch(/refilled|empty|null/i);
  });

  it("refuses a fall whose accepted wins remove no cells", () => {
    const round = cascadeRound();
    const evalEvent = round.events[2]!;
    (
      evalEvent.payload["candidates"] as { positions: unknown[] }[]
    )[0]!.positions = [];
    const gt = round.events[7]!;
    gt.payload["after"] = structuredClone(gt.payload["before"]);
    gt.payload["positions"] = [];
    gt.payload["drawSequences"] = [];
    const r = checkRecordedRound(round);
    expect(r.ok).toBe(false);
    expect(r.ok ? "" : r.problems[0]?.message).toMatch(
      /at least one cell|no cells|removes nothing/i,
    );
  });

  it("refuses a fall after the cap was reached", () => {
    const round = cascadeRound();
    (round["rules"] as { cap: string | null }).cap = "1000000";
    const r = checkRecordedRound(round);
    expect(r.ok).toBe(false);
    expect(r.ok ? "" : r.problems[0]?.message).toMatch(/cap/i);
  });

  it("refuses the same candidate twice with the same id even if paid once", () => {
    const round = cascadeRound();
    const evalEvent = round.events[2]!;
    const candidates = evalEvent.payload["candidates"] as Record<
      string,
      unknown
    >[];
    candidates.push(structuredClone(candidates[0]!));
    const r = checkRecordedRound(round);
    expect(r.ok).toBe(false);
    expect(r.ok ? "" : r.problems[0]?.message).toMatch(
      /duplicate candidate id/i,
    );
  });

  it("refuses an unpaid accepted win on the last evaluation, but allows omitting awards once the cap is reached", () => {
    // Unpaid win with no cap -> refused
    const unpaidLast = cascadeRound();
    unpaidLast.events = [
      ...unpaidLast.events.slice(0, 3),
      unpaidLast.events[9]!,
    ];
    unpaidLast.events.forEach((e, idx) => {
      e.sequence = idx;
      e.delta = "0";
      e.runningTotal = "0";
    });
    unpaidLast["total"] = "0";
    const r1 = checkRecordedRound(unpaidLast);
    expect(r1.ok).toBe(false);
    expect(r1.ok ? "" : r1.problems[0]?.message).toMatch(
      /never paid|unpaid|must be paid/i,
    );

    // Second accepted win omitted ONLY because first award reached the immediate cap -> accepted
    const cappedRound = cascadeRound();
    const evalEvent = cappedRound.events[2]!;
    const candidates = evalEvent.payload["candidates"] as Record<
      string,
      unknown
    >[];
    candidates.push({
      ...structuredClone(candidates[0]!),
      id: "win-1",
      positions: [
        [0, 0],
        [1, 0],
        [2, 0],
      ],
    });
    (cappedRound["rules"] as { cap: string | null }).cap = "1000000";
    cappedRound.events = [
      ...cappedRound.events.slice(0, 4),
      {
        ...cappedRound.events[9]!,
        payload: { kind: "round-completed", reason: "hard-cap" },
      },
    ];
    cappedRound.events.forEach((e, idx) => {
      e.sequence = idx;
    });
    expect(checkRecordedRound(cappedRound)).toEqual({
      ok: true,
      value: cappedRound,
    });
  });

  it("refuses an earlier unpaid accepted win even when a later accepted win reaches the cap (both roundProblems and roundProblemsBase)", () => {
    // Cascade round shaped like two-wins: first eval pays 0.50 (500000), falls, second eval has
    // two accepted wins (3.00 and 2.00) with cap 2.50 (2500000). Omitting the first award and
    // paying only the second reaches the cap (0.50 + 2.00 = 2.50), which must still be refused.
    const cascadeSkippedFirst = cascadeRound();
    (cascadeSkippedFirst["rules"] as { cap: string | null }).cap = "2500000";
    // First eval pays 500000.
    const firstEvalCandidates = cascadeSkippedFirst.events[2]!.payload[
      "candidates"
    ] as Record<string, unknown>[];
    firstEvalCandidates[0]!["base"] = "500000";
    firstEvalCandidates[0]!["amount"] = "500000";
    cascadeSkippedFirst.events[3]!.delta = "500000";
    cascadeSkippedFirst.events[3]!.runningTotal = "500000";
    cascadeSkippedFirst.events[3]!.payload["requested"] = "500000";
    for (let i = 4; i <= 8; i += 1) {
      cascadeSkippedFirst.events[i]!.runningTotal = "500000";
    }
    // Second eval (index 8) has two accepted wins: win-a (3.00) and win-b (2.00).
    cascadeSkippedFirst.events[8]!.payload["candidates"] = [
      {
        id: "grid-8.win-0",
        ruleId: "line",
        lineId: "top",
        symbolId: "a",
        positions: [
          [0, 0],
          [1, 0],
          [2, 0],
        ],
        base: "3000000",
        bonuses: [],
        multiplier: "1",
        amount: "3000000",
        disposition: "accepted",
      },
      {
        id: "grid-8.win-1",
        ruleId: "line",
        lineId: "middle",
        symbolId: "b",
        positions: [
          [0, 1],
          [1, 1],
          [2, 1],
        ],
        base: "2000000",
        bonuses: [],
        multiplier: "1",
        amount: "2000000",
        disposition: "accepted",
      },
    ];
    // Omit grid-8.win-0, pay ONLY grid-8.win-1 to hit cap 2500000, then hard-cap complete.
    cascadeSkippedFirst.events = [
      ...cascadeSkippedFirst.events.slice(0, 9),
      {
        sequence: 9,
        modePath: ["base"],
        delta: "2000000",
        runningTotal: "2500000",
        payload: {
          kind: "award-applied",
          id: "grid-8.win-1",
          requested: "2000000",
        },
      },
      {
        sequence: 10,
        modePath: ["base"],
        delta: "0",
        runningTotal: "2500000",
        payload: { kind: "round-completed", reason: "hard-cap" },
      },
    ];
    cascadeSkippedFirst["total"] = "2500000";

    const cascadeResult = checkRecordedRound(cascadeSkippedFirst);
    expect(cascadeResult.ok).toBe(false);
    expect(cascadeResult.ok ? "" : cascadeResult.problems[0]?.message).toMatch(
      /grid-8\.win-0.*never paid/i,
    );

    // Same bug in non-cascade roundProblemsBase: single eval with win-0 (3.00) unpaid and win-1 (2.00) hitting cap 2.00.
    const baseSkippedFirst = cascadeRound();
    (baseSkippedFirst["rules"] as { cap: string | null }).cap = "2000000";
    baseSkippedFirst.events[2]!.payload["candidates"] = [
      {
        ...structuredClone(
          (
            baseSkippedFirst.events[2]!.payload["candidates"] as Record<
              string,
              unknown
            >[]
          )[0]!,
        ),
        id: "win-0",
        base: "3000000",
        amount: "3000000",
      },
      {
        ...structuredClone(
          (
            baseSkippedFirst.events[2]!.payload["candidates"] as Record<
              string,
              unknown
            >[]
          )[0]!,
        ),
        id: "win-1",
        base: "2000000",
        amount: "2000000",
      },
    ];
    baseSkippedFirst.events = [
      ...baseSkippedFirst.events.slice(0, 3),
      {
        sequence: 3,
        modePath: ["base"],
        delta: "2000000",
        runningTotal: "2000000",
        payload: {
          kind: "award-applied",
          id: "win-1",
          requested: "2000000",
        },
      },
      {
        sequence: 4,
        modePath: ["base"],
        delta: "0",
        runningTotal: "2000000",
        payload: { kind: "round-completed", reason: "hard-cap" },
      },
    ];
    baseSkippedFirst["total"] = "2000000";
    const baseProblems = roundProblemsBase(
      recordedRoundSchema.parse(baseSkippedFirst),
    );
    expect(baseProblems.length).toBeGreaterThan(0);
    expect(baseProblems[0]?.message).toMatch(/win-0.*never paid/i);
  });

  it("refuses grid-transformed or dimensions in an evaluator 4 round", () => {
    const v4WithTransform = cascadeRound();
    v4WithTransform["evaluatorVersion"] = 4;
    delete v4WithTransform["dimensions"];
    delete v4WithTransform.events[0]!.payload["dimensions"];
    // Adjust to 5x3 so grid size doesn't mask the evaluator 4 error
    const col5 = [
      ["b", "a", "c"],
      ["c", "a", "b"],
      ["d", "a", "c"],
      ["b", "c", "d"],
      ["c", "d", "b"],
    ];
    const after5 = [
      ["x", "b", "c"],
      ["y", "c", "b"],
      ["z", "d", "c"],
      ["b", "c", "d"],
      ["c", "d", "b"],
    ];
    v4WithTransform.events[1]!.payload["stops"] = [0, 0, 0, 0, 0];
    v4WithTransform.events[1]!.payload["columns"] = col5;
    v4WithTransform.events[7]!.payload["before"] = col5;
    v4WithTransform.events[7]!.payload["after"] = after5;
    v4WithTransform.events[7]!.payload["positions"] = [
      [0, 0],
      [0, 1],
      [1, 0],
      [1, 1],
      [2, 0],
      [2, 1],
    ];
    const r1 = checkRecordedRound(v4WithTransform);
    expect(r1.ok).toBe(false);
    expect(r1.ok ? "" : r1.problems[0]?.message).toMatch(
      /evaluator 4.*grid-transformed/i,
    );

    const v4WithDimensions = cascadeRound();
    v4WithDimensions["evaluatorVersion"] = 4;
    const r2 = checkRecordedRound(v4WithDimensions);
    expect(r2.ok).toBe(false);
    expect(r2.ok ? "" : r2.problems[0]?.message).toMatch(
      /evaluator 4.*dimensions/i,
    );
  });

  it("accepts a fall in which nothing looks changed (positions empty)", () => {
    const round = cascadeRound();
    const allA = [
      ["a", "a"],
      ["a", "a"],
      ["a", "a"],
    ];
    round.events[1]!.payload["columns"] = allA;
    round.events[7]!.payload["before"] = allA;
    round.events[7]!.payload["after"] = allA;
    round.events[7]!.payload["positions"] = [];
    expect(checkRecordedRound(round)).toEqual({ ok: true, value: round });
  });
});
