import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  isFreeSpinsAuthoring,
  maxRoundEvidenceSteps,
  readTargetRound,
} from "./round-evidence";
import { verifyArchive } from "@emotiona/consumer";
import goldenBase64 from "../../../../../libs/emotiona/export/tests/fixtures/run-v8-symbol-drops.tar?base64";

const digest = "b".repeat(64);
const seed = Array.from({ length: 32 }, (_, index) => index);

describe("Targets round evidence for Evaluator 8", () => {
  it("detects v8 feature authoring and aligns step limits to 16,384", () => {
    expect(
      isFreeSpinsAuthoring(
        JSON.stringify({ evaluatorVersion: 8, features: [{ modeId: "fs" }] }),
      ),
    ).toBe(true);
    expect(
      isFreeSpinsAuthoring(
        JSON.stringify({ evaluatorVersion: 8, features: [] }),
      ),
    ).toBe(false);
    expect(maxRoundEvidenceSteps(JSON.stringify({ evaluatorVersion: 8 }))).toBe(
      16_384,
    );
    expect(maxRoundEvidenceSteps(JSON.stringify({ evaluatorVersion: 5 }))).toBe(
      4096,
    );
  });

  it("classifies all v8 award kinds and distinguishes Hold & Spin resets from Free Spins retriggers", async () => {
    const empty = [
      [null, null],
      [null, null],
      [null, null],
      [null, null],
    ];
    const baseGrid = [
      ["A", "C"],
      ["A", "COIN"],
      ["A", "COIN"],
      ["B", "COIN"],
    ];
    const afterCollect = [
      ["A", null],
      ["A", "COIN"],
      ["A", "COIN"],
      ["B", "COIN"],
    ];
    const carried = [
      [null, null],
      [null, "COIN"],
      [null, "COIN"],
      [null, "COIN"],
    ];

    const round = {
      version: 1,
      streamVersion: 1,
      evaluatorVersion: 8,
      dimensions: { reels: 4, rows: 2 },
      snapshotId: digest,
      seed,
      wager: "1000000",
      rules: { stepLimit: 16_384, cap: null },
      total: "22500000",
      events: [
        {
          sequence: 0,
          modePath: ["base"],
          delta: "0",
          runningTotal: "0",
          payload: { kind: "round-started", dimensions: { reels: 4, rows: 2 } },
        },
        {
          sequence: 1,
          modePath: ["base"],
          delta: "0",
          runningTotal: "0",
          payload: { kind: "spin-started" },
        },
        {
          sequence: 2,
          modePath: ["base"],
          delta: "0",
          runningTotal: "0",
          payload: { kind: "cells-revealed", columns: baseGrid },
        },
        // Immediate collect award on [0, 1]
        {
          sequence: 3,
          modePath: ["base"],
          delta: "0",
          runningTotal: "0",
          payload: {
            kind: "grid-transformed",
            action: "coin-collect",
            operation: "collect",
            before: baseGrid,
            after: afterCollect,
            positions: [[0, 1]],
            held: [],
            drawSequences: [],
            collected: "500000",
          },
        },
        {
          sequence: 4,
          modePath: ["base"],
          delta: "500000",
          runningTotal: "500000",
          payload: {
            kind: "award-applied",
            id: "grid-3.collection",
            requested: "500000",
          },
        },
        // Collapsed Ways candidate award
        {
          sequence: 5,
          modePath: ["base"],
          delta: "0",
          runningTotal: "500000",
          payload: {
            kind: "win-rules-evaluated",
            candidates: [
              {
                id: "grid-5.ways-A",
                ruleId: "ways",
                lineId: null,
                symbolId: "A",
                positions: [
                  [0, 0],
                  [1, 0],
                  [2, 0],
                ],
                base: "1000000",
                bonuses: [],
                multiplier: "4",
                amount: "4000000",
                disposition: "accepted",
                ways: 4,
              },
            ],
          },
        },
        {
          sequence: 6,
          modePath: ["base"],
          delta: "4000000",
          runningTotal: "4500000",
          payload: {
            kind: "award-applied",
            id: "grid-5.ways-A",
            requested: "4000000",
          },
        },
        // Sibling 1: Additive Free Spins with 1 retrigger
        {
          sequence: 7,
          modePath: ["base", "free-spins"],
          delta: "0",
          runningTotal: "4500000",
          payload: { kind: "feature-entered" },
        },
        {
          sequence: 8,
          modePath: ["base", "free-spins"],
          delta: "0",
          runningTotal: "4500000",
          payload: {
            kind: "variable-set",
            scope: "feature",
            id: "counter-mode",
            previous: null,
            value: { type: "text", value: "additive" },
          },
        },
        {
          sequence: 9,
          modePath: ["base", "free-spins"],
          delta: "0",
          runningTotal: "4500000",
          payload: {
            kind: "variable-set",
            scope: "feature",
            id: "spins-remaining",
            previous: null,
            value: { type: "counter", value: 1 },
          },
        },
        {
          sequence: 10,
          modePath: ["base", "free-spins"],
          delta: "0",
          runningTotal: "4500000",
          payload: {
            kind: "variable-set",
            scope: "feature",
            id: "spins-remaining",
            previous: { type: "counter", value: 1 },
            value: { type: "counter", value: 3 },
          },
        },
        {
          sequence: 11,
          modePath: ["base", "free-spins"],
          delta: "0",
          runningTotal: "4500000",
          payload: { kind: "feature-exited" },
        },
        // Sibling 2: Reset Hold & Spin with counter reset + fullGridBonus + deferred lock coins
        {
          sequence: 12,
          modePath: ["base", "hold-spin"],
          delta: "0",
          runningTotal: "4500000",
          payload: { kind: "feature-entered" },
        },
        {
          sequence: 13,
          modePath: ["base", "hold-spin"],
          delta: "0",
          runningTotal: "4500000",
          payload: {
            kind: "variable-set",
            scope: "feature",
            id: "counter-mode",
            previous: null,
            value: { type: "text", value: "reset" },
          },
        },
        {
          sequence: 14,
          modePath: ["base", "hold-spin"],
          delta: "0",
          runningTotal: "4500000",
          payload: {
            kind: "variable-set",
            scope: "feature",
            id: "spins-remaining",
            previous: null,
            value: { type: "counter", value: 1 },
          },
        },
        // Hold & Spin counter reset (1 -> 3): MUST NOT count as extension!
        {
          sequence: 15,
          modePath: ["base", "hold-spin"],
          delta: "0",
          runningTotal: "4500000",
          payload: {
            kind: "variable-set",
            scope: "feature",
            id: "spins-remaining",
            previous: { type: "counter", value: 1 },
            value: { type: "counter", value: 3 },
          },
        },
        {
          sequence: 16,
          modePath: ["base", "hold-spin"],
          delta: "0",
          runningTotal: "4500000",
          payload: {
            kind: "grid-transformed",
            action: "carry-lock",
            operation: "carry-lock",
            before: empty,
            after: carried,
            positions: [
              [1, 1],
              [2, 1],
              [3, 1],
            ],
            held: [
              [1, 1],
              [2, 1],
              [3, 1],
            ],
            heldCells: [
              { position: [1, 1], scope: "feature" },
              { position: [2, 1], scope: "feature" },
              { position: [3, 1], scope: "feature" },
            ],
            lockedValues: [
              [[1, 1], "2000000"],
              [[2, 1], "3000000"],
              [[3, 1], "3000000"],
            ],
            drawSequences: [],
            collected: "0",
          },
        },
        {
          sequence: 17,
          modePath: ["base", "hold-spin"],
          delta: "10000000",
          runningTotal: "14500000",
          payload: {
            kind: "award-applied",
            id: "feat-12-full-grid",
            requested: "10000000",
          },
        },
        {
          sequence: 18,
          modePath: ["base", "hold-spin"],
          delta: "2000000",
          runningTotal: "16500000",
          payload: {
            kind: "award-applied",
            id: "feat-12-lock-1-1",
            requested: "2000000",
          },
        },
        {
          sequence: 19,
          modePath: ["base", "hold-spin"],
          delta: "3000000",
          runningTotal: "19500000",
          payload: {
            kind: "award-applied",
            id: "feat-12-lock-2-1",
            requested: "3000000",
          },
        },
        {
          sequence: 20,
          modePath: ["base", "hold-spin"],
          delta: "3000000",
          runningTotal: "22500000",
          payload: {
            kind: "award-applied",
            id: "feat-12-lock-3-1",
            requested: "3000000",
          },
        },
        {
          sequence: 21,
          modePath: ["base", "hold-spin"],
          delta: "0",
          runningTotal: "22500000",
          payload: { kind: "feature-exited" },
        },
        {
          sequence: 22,
          modePath: ["base"],
          delta: "0",
          runningTotal: "22500000",
          payload: { kind: "round-completed", reason: "finished" },
        },
      ],
    };

    const { round: target } = await readTargetRound(round, {
      cap: null,
      stepLimit: 16_384,
      policy: undefined,
    });
    expect(target.base).toBe(4_500_000n);
    expect(target.bonus).toBe(18_000_000n);
    expect(target.visits).toBe(2);
    // Only the additive Free Spins increment counts; Hold & Spin reset is excluded!
    expect(target.extensions).toBe(1);
    expect(target.tags).toEqual([
      "Rule · carry-lock",
      "Rule · coin-collect",
      "Rule · full-grid-bonus",
      "Rule · ways",
      "Symbol · A",
      "Symbol · COIN",
    ]);
    expect(target.patternLabel).toContain("×4");
    expect(target.patternLabel).toContain("full-grid-bonus");
  });
});

/** The retained rounds of a Rust-written package. */
function packagedRounds(name: string): { total: string }[] {
  const tar = readFileSync(
    resolve(
      import.meta.dirname,
      "../../../../../libs/emotiona/export/tests/fixtures",
      name,
    ),
  );
  for (let offset = 0; offset < tar.length;) {
    const path = tar.toString("utf8", offset, offset + 100).split("\0")[0];
    const size = parseInt(tar.toString("utf8", offset + 124, offset + 135), 8);
    if (path === "events.ndjson") {
      return tar
        .toString("utf8", offset + 512, offset + 512 + size)
        .trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line) as { total: string });
    }
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  throw new Error(`${name} holds no events`);
}

describe("Targets round evidence for cascade multipliers", () => {
  it.each([
    ["run-v8-cascade-multipliers.tar", 160_000_000n],
    ["run-v8-cascade-multipliers-hard-cap.tar", 45_000_000n],
  ])("attributes the credited amounts of %s", async (name, total) => {
    const winning = packagedRounds(name).find(
      (round) => round.total === total.toString(),
    );
    const { round } = await readTargetRound(winning);
    expect(round.base).toBe(total);
    expect(round.bonus).toBe(0n);
    expect(round.tags).toContain("Rule · pay-a");
  });
});

it("labels symbol drop awards by part and board", async () => {
  const bytes = Uint8Array.from(atob(goldenBase64), (char) =>
    char.charCodeAt(0),
  );
  const verified = verifyArchive(bytes);
  if (!verified.ok || verified.archive.kind !== "run-package")
    throw new Error("expected a run package");
  const golden = verified.archive.rounds.find(
    (round) => round["total"] === "14000000",
  );
  const { round } = await readTargetRound(golden);
  expect(round.tags).toEqual(
    expect.arrayContaining([
      "First line pay",
      "Longer-run difference",
      "Symbol collection",
      "Opening board",
      "Later boards",
    ]),
  );
  expect(round.patternLabel).toMatch(
    /^Opening board .*Later boards .*longer-run difference/u,
  );
  expect(round.base).toBe(14_000_000n);
});
