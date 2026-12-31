import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { format } from "prettier";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { samplesIn, schemas } from "../document/samples.test-support.ts";
import { checkRecordedRound } from "./index.ts";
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
});
