import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  RoundPlayerController,
  WAGER_UNITS,
  getArchiveDimensions,
  getArchiveLayout,
  getArchiveSymbols,
  isCellActive,
  projectRawRoundTimeline,
  projectRoundFrame,
  projectRoundTimeline,
  verifyArchive,
  type GridLayout,
  type JsonObject,
  type PlayerScheduler,
  type RoundPlayerState,
  type VerifiedArchive,
  type VerifiedRunArchive,
} from "./index.js";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const V1_FIXTURE = resolve(
  REPO_ROOT,
  "libs/emotiona/export/examples/fixtures/lines-v1.tar",
);
const RUN_FIXTURES_DIR = resolve(
  REPO_ROOT,
  "libs/emotiona/export/tests/fixtures",
);

function loadVerified(path: string): VerifiedArchive {
  const result = verifyArchive(new Uint8Array(readFileSync(path)));
  if (!result.ok) {
    throw new Error(
      `Fixture ${path} failed verification at ${result.error.stage}: ${result.error.message}`,
    );
  }
  return result.archive;
}

function loadRunFixture(name: string): VerifiedRunArchive {
  const archive = loadVerified(resolve(RUN_FIXTURES_DIR, name));
  if (archive.kind !== "run-package") {
    throw new Error(`Expected run-package for ${name}`);
  }
  return archive;
}

interface FakeTimer {
  readonly id: number;
  readonly delayMs: number;
  readonly callback: () => void;
  cleared: boolean;
}

function createFakeScheduler(): {
  readonly scheduler: PlayerScheduler;
  readonly activeTimers: () => readonly FakeTimer[];
  readonly fireNext: () => number | undefined;
} {
  let nextId = 1;
  const timers: FakeTimer[] = [];
  const scheduler: PlayerScheduler = {
    setTimeout(callback, delayMs) {
      const timer: FakeTimer = {
        id: nextId++,
        delayMs,
        callback,
        cleared: false,
      };
      timers.push(timer);
      return timer;
    },
    clearTimeout(handle) {
      const timer = handle as FakeTimer;
      timer.cleared = true;
    },
  };
  return {
    scheduler,
    activeTimers: () => timers.filter((t) => !t.cleared),
    fireNext: () => {
      const next = timers.find((t) => !t.cleared);
      if (next === undefined) {
        return undefined;
      }
      next.cleared = true;
      next.callback();
      return next.delayMs;
    },
  };
}

describe("projectRoundTimeline & projectRoundFrame on real Rust golden fixtures", () => {
  it("projects v1 illustrative lines-v1.tar including wins-evaluated and award-applied line positions", () => {
    const v1 = loadVerified(V1_FIXTURE);
    expect(getArchiveDimensions(v1)).toEqual({ reels: 5, rows: 3 });
    expect(getArchiveLayout(v1)).toBeUndefined();
    expect(getArchiveSymbols(v1).length).toBeGreaterThan(0);

    // Inspect both winning and losing rounds in lines-v1.tar
    let foundWinningAward = false;
    for (let i = 0; i < v1.rounds.length; i += 1) {
      const timeline = projectRoundTimeline(v1, i);
      expect(timeline.length).toBeGreaterThanOrEqual(4);
      expect(timeline[0]!.kind).toBe("round-started");
      expect(timeline[0]!.grid).toBeUndefined();
      expect(timeline[1]!.kind).toBe("grid-revealed");
      expect(timeline[1]!.grid).toHaveLength(5);
      expect(timeline[timeline.length - 1]!.kind).toBe("round-completed");

      const winsFrame = timeline[2]!;
      expect(winsFrame.kind).toBe("wins-evaluated");
      if (winsFrame.v1Wins.length > 0) {
        expect(winsFrame.winningPositions.length).toBeGreaterThan(0);
        const awardFrame = timeline[3]!;
        expect(awardFrame.kind).toBe("award-applied");
        expect(awardFrame.delta).toBeGreaterThan(0n);
        expect(awardFrame.winningPositions.length).toBeGreaterThan(0);
        foundWinningAward = true;
      }

      // Direct round object overload and single-frame helper match
      const directTimeline = projectRoundTimeline(v1, v1.rounds[i]!);
      expect(directTimeline).toHaveLength(timeline.length);
      expect(projectRoundFrame(v1, i, 1).grid).toEqual(timeline[1]!.grid);
    }
    expect(foundWinningAward).toBe(true);

    expect(() => projectRoundTimeline(v1, -1)).toThrow(RangeError);
    expect(() => projectRoundTimeline(v1, v1.rounds.length)).toThrow(
      RangeError,
    );
    expect(() => projectRoundFrame(v1, 0, 999)).toThrow(RangeError);
  });

  it("projects v2 classic lines, v4 maximum-return, v7 free-spins, and v8 composed-per-bucket", () => {
    // v2 core: classic Evaluator 1 award-applied resolves line positions from definition.json
    const v2 = loadRunFixture("run-v2-core.tar");
    expect(getArchiveDimensions(v2)).toEqual({ reels: 5, rows: 3 });
    expect(getArchiveSymbols(v2).length).toBeGreaterThan(0);
    let v2HighlightedAward = false;
    for (let i = 0; i < v2.rounds.length; i += 1) {
      const timeline = projectRoundTimeline(v2, i);
      for (const frame of timeline) {
        if (frame.kind === "spin-started") {
          expect(frame.grid).toBeUndefined();
        }
        if (
          frame.kind === "award-applied" &&
          frame.winningPositions.length > 0
        ) {
          v2HighlightedAward = true;
        }
      }
      expect(timeline[timeline.length - 1]!.runningTotal).toBe(
        v2.pool[i]!.payout,
      );
    }
    expect(v2HighlightedAward).toBe(true);

    // v4 maximum-return: settlement carries policy, cap, rawAward, creditedAward
    const v4 = loadRunFixture("run-v4-max-return.tar");
    for (let i = 0; i < v4.rounds.length; i += 1) {
      const timeline = projectRoundTimeline(v4, i);
      const last = timeline[timeline.length - 1]!;
      expect(last.settlement.maximumReturn).toBeDefined();
      expect(last.settlement.maximumReturn?.policy.kind).toBe(
        v4.maximumReturn?.policy.kind,
      );
      expect(last.settlement.cap).toBe(v4.allocation.identity.cap);
      expect(last.runningTotal).toBe(v4.pool[i]!.payout);
    }

    // v7 free-spins: feature-entered / feature-exited / variable-set / modePath
    const v7 = loadRunFixture("run-v7-free-spins.tar");
    let sawFeatureTransition = false;
    let sawVariableSet = false;
    for (let i = 0; i < v7.rounds.length; i += 1) {
      const timeline = projectRoundTimeline(v7, i);
      for (let f = 0; f < timeline.length; f += 1) {
        const frame = timeline[f]!;
        if (frame.kind === "feature-entered") {
          sawFeatureTransition = true;
          expect(frame.modePath.length).toBeGreaterThan(1);
          expect(frame.grid).toBeUndefined();
          expect(frame.variables.feature).toBeDefined();
        }
        if (frame.kind === "variable-set") {
          sawVariableSet = true;
        }
        if (frame.kind === "feature-exited") {
          expect(frame.grid).toBeUndefined();
          // Departing feature scope stays visible on the exit frame itself...
          expect(frame.variables.feature).toBeDefined();
          // ...and is popped on the next frame (when exiting top-level feature).
          const next = timeline[f + 1];
          if (next !== undefined && frame.modePath.length === 2) {
            expect(next.variables.feature).toBeUndefined();
          }
        }
      }
    }
    expect(sawFeatureTransition).toBe(true);
    expect(sawVariableSet).toBe(true);

    // v8 composed per-bucket: grid dimensions, capabilities, transforms, locked coins
    const v8 = loadRunFixture("run-v8-composed-per-bucket.tar");
    expect(getArchiveDimensions(v8)).toEqual(v8.math.dimensions);
    for (let i = 0; i < v8.rounds.length; i += 1) {
      const timeline = projectRoundTimeline(v8, i);
      expect(timeline[0]!.dimensions).toEqual(v8.math.dimensions);
      expect(timeline[timeline.length - 1]!.runningTotal).toBe(
        v8.pool[i]!.payout,
      );
    }
  });
});

describe("Synthetic topology, grid-transformed, 7x7 Locked Coins, and hard-cap frames", () => {
  it("projects v6 topology staggered layout with active/inactive mask and win-rules-evaluated candidates", () => {
    const layout: GridLayout = {
      heights: [3, 4, 5, 4, 3],
      inactive: [[2, 0]],
    };
    const dimensions = { reels: 5, rows: 5 };
    expect(isCellActive(layout, dimensions, 0, 2)).toBe(true);
    expect(isCellActive(layout, dimensions, 0, 3)).toBe(false);
    expect(isCellActive(layout, dimensions, 2, 0)).toBe(false);
    expect(isCellActive(layout, dimensions, 2, 4)).toBe(true);
    expect(isCellActive(layout, dimensions, -1, 0)).toBe(false);

    const round: JsonObject = {
      events: [
        {
          sequence: 0,
          modePath: ["base"],
          delta: "0",
          runningTotal: "0",
          payload: { kind: "round-started", dimensions },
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
          payload: {
            kind: "cells-revealed",
            columns: [
              ["a", "b", "c", null, null],
              ["a", "b", "c", "d", null],
              [null, "a", "b", "c", "d"],
              ["a", "b", "c", "d", null],
              ["a", "b", "c", null, null],
            ],
          },
        },
        {
          sequence: 3,
          modePath: ["base"],
          delta: "0",
          runningTotal: "0",
          payload: {
            kind: "win-rules-evaluated",
            candidates: [
              {
                id: "rule-ways-0",
                ruleId: "ways-rule",
                lineId: null,
                symbolId: "a",
                positions: [
                  [0, 0],
                  [1, 0],
                  [2, 1],
                ],
                base: "1000000",
                bonuses: [{ position: [1, 0], factor: 2 }],
                multiplier: "2",
                amount: "2000000",
                disposition: "accepted",
                ways: 4,
              },
              {
                id: "rule-ways-1",
                ruleId: "ways-rule",
                lineId: null,
                symbolId: "b",
                positions: [
                  [0, 1],
                  [1, 1],
                ],
                base: "500000",
                bonuses: [],
                multiplier: "1",
                amount: "500000",
                disposition: "lower-award",
              },
            ],
          },
        },
        {
          sequence: 4,
          modePath: ["base"],
          delta: "2000000",
          runningTotal: "2000000",
          payload: {
            kind: "award-applied",
            id: "rule-ways-0",
            requested: "2000000",
          },
        },
        {
          sequence: 5,
          modePath: ["base"],
          delta: "0",
          runningTotal: "2000000",
          payload: { kind: "round-completed", reason: "finished" },
        },
      ],
    };

    const timeline = projectRawRoundTimeline(round, { dimensions, layout });
    expect(timeline[2]!.layout).toEqual(layout);
    expect(timeline[2]!.grid?.[2]?.[0]).toBeNull();

    const evalFrame = timeline[3]!;
    expect(evalFrame.winCandidates).toHaveLength(2);
    expect(evalFrame.acceptedWinCandidates).toHaveLength(1);
    expect(evalFrame.acceptedWinCandidates[0]!.ways).toBe(4);
    expect(evalFrame.acceptedWinCandidates[0]!.bonuses).toEqual([
      { position: [1, 0], factor: 2 },
    ]);
    expect(evalFrame.winningCellKeys).toEqual(new Set(["0,0", "1,0", "2,1"]));

    const awardFrame = timeline[4]!;
    expect(awardFrame.winningCellKeys).toEqual(new Set(["0,0", "1,0", "2,1"]));
    expect(awardFrame.runningTotal).toBe(2_000_000n);
  });

  it("projects v7 grid-transformed before/after diffs, held cells, and collection award highlights", () => {
    const before = [
      ["mystery", "low", "low"],
      ["low", "coin", "low"],
      ["low", "low", "low"],
    ];
    const after = [
      ["high", "low", "low"],
      ["low", "coin", "low"],
      ["low", "low", "low"],
    ];
    const afterCollect = [
      ["high", "low", "low"],
      ["low", null, "low"],
      ["low", "low", "low"],
    ];

    const round: JsonObject = {
      rules: { stepLimit: 64, cap: "10000000" },
      events: [
        {
          sequence: 0,
          modePath: ["base"],
          delta: "0",
          runningTotal: "0",
          payload: {
            kind: "round-started",
            dimensions: { reels: 3, rows: 3 },
          },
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
          payload: { kind: "cells-revealed", columns: before },
        },
        {
          sequence: 3,
          modePath: ["base"],
          delta: "0",
          runningTotal: "0",
          payload: {
            kind: "grid-transformed",
            action: "reveal-mystery",
            operation: "mystery",
            before,
            after,
            positions: [[0, 0]],
            held: [[0, 0]],
            drawSequences: [],
            collected: "0",
          },
        },
        {
          sequence: 4,
          modePath: ["base"],
          delta: "0",
          runningTotal: "0",
          payload: {
            kind: "grid-transformed",
            action: "collect-coins",
            operation: "collect",
            before: after,
            after: afterCollect,
            positions: [[1, 1]],
            held: [[0, 0]],
            drawSequences: [],
            collected: "1500000",
          },
        },
        {
          sequence: 5,
          modePath: ["base"],
          delta: "1500000",
          runningTotal: "1500000",
          payload: {
            kind: "award-applied",
            id: "grid-4.collection",
            requested: "1500000",
          },
        },
        {
          sequence: 6,
          modePath: ["base"],
          delta: "0",
          runningTotal: "1500000",
          payload: { kind: "round-completed", reason: "finished" },
        },
      ],
    };

    const timeline = projectRawRoundTimeline(round);
    expect(timeline[2]!.grid?.[0]?.[0]).toBe("mystery");
    expect(timeline[3]!.transformation?.operation).toBe("mystery");
    expect(timeline[3]!.transformation?.before[0]?.[0]).toBe("mystery");
    expect(timeline[3]!.transformation?.after[0]?.[0]).toBe("high");
    expect(timeline[3]!.spinHeld).toEqual(new Set(["0,0"]));
    expect(timeline[3]!.held).toEqual([[0, 0]]);
    // Earlier frame grid remains immutable after later transformation
    expect(timeline[2]!.grid?.[0]?.[0]).toBe("mystery");

    expect(timeline[4]!.collected).toBe(1_500_000n);
    expect(timeline[4]!.grid?.[1]?.[1]).toBeNull();
    expect(timeline[5]!.winningCellKeys).toEqual(new Set(["1,1"]));
  });

  it("projects v8 7x7 Locked Coins (heldCells, lockedValues, feature settlement, and hard-cap)", () => {
    const empty7x7 = (): (string | null)[][] =>
      Array.from({ length: 7 }, () => Array.from({ length: 7 }, () => "blank"));
    const gridA = empty7x7();
    gridA[3]![4] = "coin";
    const gridB = empty7x7();
    gridB[3]![4] = "coin";
    gridB[6]![6] = "coin";

    const round: JsonObject = {
      dimensions: { reels: 7, rows: 7 },
      rules: { stepLimit: 256, cap: (10n * WAGER_UNITS).toString() },
      events: [
        {
          sequence: 0,
          modePath: ["base"],
          delta: "0",
          runningTotal: "0",
          payload: {
            kind: "round-started",
            dimensions: { reels: 7, rows: 7 },
          },
        },
        {
          sequence: 1,
          modePath: ["base", "hold-and-spin"],
          delta: "0",
          runningTotal: "0",
          payload: { kind: "feature-entered" },
        },
        {
          sequence: 2,
          modePath: ["base", "hold-and-spin"],
          delta: "0",
          runningTotal: "0",
          payload: {
            kind: "variable-set",
            scope: "feature",
            id: "respins",
            previous: null,
            value: { type: "counter", value: 3 },
          },
        },
        {
          sequence: 3,
          modePath: ["base", "hold-and-spin"],
          delta: "0",
          runningTotal: "0",
          payload: { kind: "spin-started" },
        },
        {
          sequence: 4,
          modePath: ["base", "hold-and-spin"],
          delta: "0",
          runningTotal: "0",
          payload: {
            kind: "cells-revealed",
            columns: gridA,
            heldCells: [{ position: [3, 4], scope: "feature" }],
            lockedValues: [[[3, 4], "4000000"]],
          },
        },
        {
          sequence: 5,
          modePath: ["base", "hold-and-spin"],
          delta: "0",
          runningTotal: "0",
          payload: {
            kind: "grid-transformed",
            action: "lock-coins",
            operation: "lock",
            before: gridA,
            after: gridB,
            positions: [[6, 6]],
            held: [
              [3, 4],
              [6, 6],
            ],
            heldCells: [
              { position: [3, 4], scope: "feature" },
              { position: [6, 6], scope: "feature" },
            ],
            lockedValues: [
              [[3, 4], "4000000"],
              [[6, 6], "8000000"],
            ],
            drawSequences: [],
            collected: "0",
          },
        },
        {
          sequence: 6,
          modePath: ["base", "hold-and-spin"],
          delta: "4000000",
          runningTotal: "4000000",
          payload: {
            kind: "award-applied",
            id: "feat-1-lock-3-4",
            requested: "4000000",
          },
        },
        {
          sequence: 7,
          modePath: ["base", "hold-and-spin"],
          delta: "6000000",
          runningTotal: "10000000",
          payload: {
            kind: "award-applied",
            id: "feat-1-full-grid",
            requested: "8000000",
          },
        },
        {
          sequence: 8,
          modePath: ["base", "hold-and-spin"],
          delta: "0",
          runningTotal: "10000000",
          payload: { kind: "round-completed", reason: "hard-cap" },
        },
      ],
    };

    const timeline = projectRawRoundTimeline(round);
    expect(timeline[0]!.dimensions).toEqual({ reels: 7, rows: 7 });
    expect(timeline[2]!.variables.feature?.get("respins")).toEqual({
      type: "counter",
      value: 3,
    });
    expect(timeline[4]!.featureHeld).toEqual(new Set(["3,4"]));
    expect(timeline[4]!.lockedValues.get("3,4")).toBe(4_000_000n);
    expect(timeline[5]!.featureHeld).toEqual(new Set(["3,4", "6,6"]));
    expect(timeline[5]!.lockedValues.get("6,6")).toBe(8_000_000n);

    // Individual coin lock settlement highlights [3, 4]
    expect(timeline[6]!.winningCellKeys).toEqual(new Set(["3,4"]));
    // Full-grid settlement highlights all lockedValues keys and records clipping
    expect(timeline[7]!.winningCellKeys).toEqual(new Set(["3,4", "6,6"]));
    expect(timeline[7]!.settlement.clippedAmount).toBe(2_000_000n);
    expect(timeline[7]!.settlement.isCapped).toBe(true);

    const end = timeline[8]!;
    expect(end.settlement.completionReason).toBe("hard-cap");
    expect(end.title).toContain("Hard cap");
  });

  it("keeps settlement.isCapped false on natural-limit rounds above cap and exact-limit pool-exclusion rounds", () => {
    const cap = 10n * WAGER_UNITS;
    const aboveCap = 15n * WAGER_UNITS;

    const naturalLimitRound: JsonObject = {
      rules: { stepLimit: 64, cap: cap.toString() },
      maximumReturn: {
        policy: { version: 1, kind: "natural-limit" },
        rawAward: aboveCap.toString(),
        creditedAward: aboveCap.toString(),
        poolEligible: true,
      },
      events: [
        {
          sequence: 0,
          modePath: ["base"],
          delta: "0",
          runningTotal: "0",
          payload: { kind: "round-started" },
        },
        {
          sequence: 1,
          modePath: ["base"],
          delta: aboveCap.toString(),
          runningTotal: aboveCap.toString(),
          payload: {
            kind: "award-applied",
            id: "line-1",
            requested: aboveCap.toString(),
          },
        },
        {
          sequence: 2,
          modePath: ["base"],
          delta: "0",
          runningTotal: aboveCap.toString(),
          payload: { kind: "round-completed", reason: "finished" },
        },
      ],
    };

    const naturalTimeline = projectRawRoundTimeline(naturalLimitRound);
    for (const frame of naturalTimeline) {
      expect(frame.settlement.isCapped).toBe(false);
      expect(frame.settlement.clippedAmount).toBe(0n);
    }
    expect(naturalTimeline[2]!.runningTotal).toBe(aboveCap);

    const poolExclusionRound: JsonObject = {
      rules: { stepLimit: 64, cap: cap.toString() },
      maximumReturn: {
        policy: { version: 1, kind: "pool-exclusion" },
        rawAward: cap.toString(),
        creditedAward: cap.toString(),
        poolEligible: true,
      },
      events: [
        {
          sequence: 0,
          modePath: ["base"],
          delta: "0",
          runningTotal: "0",
          payload: { kind: "round-started" },
        },
        {
          sequence: 1,
          modePath: ["base"],
          delta: cap.toString(),
          runningTotal: cap.toString(),
          payload: {
            kind: "award-applied",
            id: "line-1",
            requested: cap.toString(),
          },
        },
        {
          sequence: 2,
          modePath: ["base"],
          delta: "0",
          runningTotal: cap.toString(),
          payload: { kind: "round-completed", reason: "finished" },
        },
      ],
    };

    const poolExclusionTimeline = projectRawRoundTimeline(poolExclusionRound);
    for (const frame of poolExclusionTimeline) {
      expect(frame.settlement.isCapped).toBe(false);
      expect(frame.settlement.clippedAmount).toBe(0n);
    }
    expect(poolExclusionTimeline[2]!.runningTotal).toBe(cap);
  });

  it("resets gridRevealSequence to -1 whenever the grid is cleared on spin-started, feature-entered, and feature-exited", () => {
    const grid = [
      ["a", "b"],
      ["c", "d"],
    ];
    const round: JsonObject = {
      dimensions: { reels: 2, rows: 2 },
      events: [
        {
          sequence: 0,
          modePath: ["base"],
          delta: "0",
          runningTotal: "0",
          payload: { kind: "round-started", dimensions: { reels: 2, rows: 2 } },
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
          payload: { kind: "grid-revealed", columns: grid },
        },
        {
          sequence: 3,
          modePath: ["base"],
          delta: "0",
          runningTotal: "0",
          payload: { kind: "spin-started" },
        },
        {
          sequence: 4,
          modePath: ["base"],
          delta: "0",
          runningTotal: "0",
          payload: { kind: "cells-revealed", columns: grid },
        },
        {
          sequence: 5,
          modePath: ["base", "bonus"],
          delta: "0",
          runningTotal: "0",
          payload: { kind: "feature-entered" },
        },
        {
          sequence: 6,
          modePath: ["base", "bonus"],
          delta: "0",
          runningTotal: "0",
          payload: { kind: "cells-revealed", columns: grid },
        },
        {
          sequence: 7,
          modePath: ["base", "bonus"],
          delta: "0",
          runningTotal: "0",
          payload: { kind: "feature-exited" },
        },
        {
          sequence: 8,
          modePath: ["base"],
          delta: "0",
          runningTotal: "0",
          payload: { kind: "round-completed", reason: "finished" },
        },
      ],
    };

    const timeline = projectRawRoundTimeline(round);
    expect(timeline[2]!.gridRevealSequence).toBe(2);
    expect(timeline[3]!.grid).toBeUndefined();
    expect(timeline[3]!.gridRevealSequence).toBe(-1);
    expect(timeline[4]!.gridRevealSequence).toBe(4);
    expect(timeline[5]!.grid).toBeUndefined();
    expect(timeline[5]!.gridRevealSequence).toBe(-1);
    expect(timeline[6]!.gridRevealSequence).toBe(6);
    expect(timeline[7]!.grid).toBeUndefined();
    expect(timeline[7]!.gridRevealSequence).toBe(-1);
  });

  it("rejects unknown event kind, variable-set scope, and win-rules candidate disposition at the trust boundary", () => {
    const unknownKindRound: JsonObject = {
      events: [
        {
          sequence: 0,
          modePath: ["base"],
          delta: "0",
          runningTotal: "0",
          payload: { kind: "bogus-event" },
        },
      ],
    };
    expect(() => projectRawRoundTimeline(unknownKindRound)).toThrow(
      /Unknown round event kind/,
    );

    const invalidScopeRound: JsonObject = {
      events: [
        {
          sequence: 0,
          modePath: ["base"],
          delta: "0",
          runningTotal: "0",
          payload: { kind: "round-started" },
        },
        {
          sequence: 1,
          modePath: ["base"],
          delta: "0",
          runningTotal: "0",
          payload: {
            kind: "variable-set",
            scope: "global",
            id: "x",
            previous: null,
            value: { type: "counter", value: 1 },
          },
        },
      ],
    };
    expect(() => projectRawRoundTimeline(invalidScopeRound)).toThrow(
      /Unknown variable scope/,
    );

    const invalidDispositionRound: JsonObject = {
      events: [
        {
          sequence: 0,
          modePath: ["base"],
          delta: "0",
          runningTotal: "0",
          payload: { kind: "round-started" },
        },
        {
          sequence: 1,
          modePath: ["base"],
          delta: "0",
          runningTotal: "0",
          payload: {
            kind: "win-rules-evaluated",
            candidates: [
              {
                id: "rule-0",
                ruleId: "rule",
                lineId: null,
                symbolId: "a",
                positions: [[0, 0]],
                base: "1000000",
                bonuses: [],
                multiplier: "1",
                amount: "1000000",
                disposition: "invented-disposition",
              },
            ],
          },
        },
      ],
    };
    expect(() => projectRawRoundTimeline(invalidDispositionRound)).toThrow(
      /Unknown win disposition/,
    );
  });
});

describe("RoundPlayerController lifecycle with deterministic fake scheduler", () => {
  it("supports play, pause, seek, stepForward, stepBackward, setSpeed, loop, and leak-free dispose", () => {
    const v1 = loadVerified(V1_FIXTURE);
    const fake = createFakeScheduler();
    const controller = RoundPlayerController.fromArchive(v1, 0, {
      baseStepMs: 400,
      scheduler: fake.scheduler,
    });

    const states: RoundPlayerState[] = [];
    const unsubscribe = controller.subscribe((state) => {
      states.push(state);
    });

    expect(controller.getState().index).toBe(0);
    expect(controller.getState().playing).toBe(false);
    expect(controller.getState().atStart).toBe(true);
    expect(controller.stepBackward()).toBe(false);

    // Play advances using baseStepMs / speed
    controller.play();
    expect(controller.getState().playing).toBe(true);
    expect(fake.activeTimers()).toHaveLength(1);
    expect(fake.activeTimers()[0]!.delayMs).toBe(400);

    // Change speed mid-playback reschedules immediately with zero extra timers
    controller.setSpeed(2);
    expect(controller.getState().speed).toBe(2);
    expect(fake.activeTimers()).toHaveLength(1);
    expect(fake.activeTimers()[0]!.delayMs).toBe(200);

    // Fire timer -> advances to frame 1
    expect(fake.fireNext()).toBe(200);
    expect(controller.getState().index).toBe(1);
    expect(controller.getState().playing).toBe(true);

    // Pause clears pending timer
    controller.pause();
    expect(controller.getState().playing).toBe(false);
    expect(fake.activeTimers()).toHaveLength(0);

    // Manual stepping and seek clamping
    expect(controller.stepForward()).toBe(true);
    expect(controller.getState().index).toBe(2);
    expect(controller.stepBackward()).toBe(true);
    expect(controller.getState().index).toBe(1);

    const total = controller.getState().totalFrames;
    controller.seek(999);
    expect(controller.getState().index).toBe(total - 1);
    expect(controller.getState().atEnd).toBe(true);
    expect(controller.stepForward()).toBe(false);

    // Calling play() at the end restarts from frame 0 and runs to completion
    controller.play();
    expect(controller.getState().index).toBe(0);
    expect(controller.getState().playing).toBe(true);
    while (controller.getState().playing) {
      expect(fake.fireNext()).toBe(200);
    }
    expect(controller.getState().atEnd).toBe(true);
    expect(controller.getState().playing).toBe(false);
    expect(fake.activeTimers()).toHaveLength(0);

    // Unsubscribe stops further notifications
    const beforeUnsubCount = states.length;
    unsubscribe();
    controller.seek(0);
    expect(states.length).toBe(beforeUnsubCount);

    // Dispose cancels any active timer and prevents future play()
    controller.play();
    expect(fake.activeTimers()).toHaveLength(1);
    controller.dispose();
    expect(controller.getState().disposed).toBe(true);
    expect(controller.getState().playing).toBe(false);
    expect(fake.activeTimers()).toHaveLength(0);
    controller.play();
    expect(fake.activeTimers()).toHaveLength(0);

    // Validation checks on invalid speed / seek / empty frames
    expect(() => new RoundPlayerController([])).toThrow(RangeError);
    const loopFake = createFakeScheduler();
    const looping = RoundPlayerController.fromArchive(v1, 0, {
      baseStepMs: 100,
      loop: true,
      initialIndex: total - 1,
      scheduler: loopFake.scheduler,
    });
    expect(() => looping.setSpeed(0)).toThrow(RangeError);
    expect(() => looping.seek(Number.NaN)).toThrow(RangeError);
    looping.play();
    expect(looping.getState().index).toBe(0);
    for (let step = 0; step < total; step += 1) {
      loopFake.fireNext();
    }
    // Looped cleanly back to frame 0 and stayed playing
    expect(looping.getState().index).toBe(0);
    expect(looping.getState().playing).toBe(true);
    looping.dispose();
    expect(loopFake.activeTimers()).toHaveLength(0);
  });

  it("never leaks or double-fires timers when subscribers re-entrantly call setSpeed, seek, or pause", () => {
    const v1 = loadVerified(V1_FIXTURE);
    const fake = createFakeScheduler();
    const controller = RoundPlayerController.fromArchive(v1, 0, {
      baseStepMs: 400,
      scheduler: fake.scheduler,
    });

    let maxObservedTimers = 0;
    let reentrantTriggered = false;
    controller.subscribe((state) => {
      maxObservedTimers = Math.max(
        maxObservedTimers,
        fake.activeTimers().length,
      );
      if (state.playing && !reentrantTriggered) {
        reentrantTriggered = true;
        controller.setSpeed(2);
        maxObservedTimers = Math.max(
          maxObservedTimers,
          fake.activeTimers().length,
        );
        controller.seek(1);
        maxObservedTimers = Math.max(
          maxObservedTimers,
          fake.activeTimers().length,
        );
      }
    });

    controller.play();
    expect(reentrantTriggered).toBe(true);
    expect(controller.getState().speed).toBe(2);
    expect(controller.getState().index).toBe(1);
    expect(fake.activeTimers()).toHaveLength(1);
    expect(fake.activeTimers()[0]!.delayMs).toBe(200);
    expect(maxObservedTimers).toBeLessThanOrEqual(1);

    // Advance one frame, ensure no extra timer leaked
    expect(fake.fireNext()).toBe(200);
    expect(controller.getState().index).toBe(2);
    expect(fake.activeTimers().length).toBeLessThanOrEqual(1);
    expect(maxObservedTimers).toBeLessThanOrEqual(1);

    // Pause drops active timers to 0
    controller.pause();
    expect(fake.activeTimers()).toHaveLength(0);

    // Re-entrant pause inside subscriber during play() leaves 0 active timers
    const pauseFake = createFakeScheduler();
    const pauseController = RoundPlayerController.fromArchive(v1, 0, {
      baseStepMs: 400,
      scheduler: pauseFake.scheduler,
    });
    pauseController.subscribe((state) => {
      if (state.playing) {
        pauseController.pause();
      }
    });
    pauseController.play();
    expect(pauseController.getState().playing).toBe(false);
    expect(pauseFake.activeTimers()).toHaveLength(0);
    pauseController.dispose();
    expect(pauseFake.activeTimers()).toHaveLength(0);

    // Dispose after resuming drops active timers to 0
    controller.play();
    expect(fake.activeTimers().length).toBeLessThanOrEqual(1);
    controller.dispose();
    expect(fake.activeTimers()).toHaveLength(0);
  });

  it("rejects non-finite stepDelayMs values cleanly without leaking timers", () => {
    const v1 = loadVerified(V1_FIXTURE);
    for (const badDelay of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ]) {
      const fake = createFakeScheduler();
      const controller = RoundPlayerController.fromArchive(v1, 0, {
        stepDelayMs: () => badDelay,
        scheduler: fake.scheduler,
      });
      expect(() => controller.play()).toThrow(RangeError);
      expect(controller.getState().playing).toBe(false);
      expect(fake.activeTimers()).toHaveLength(0);
      controller.dispose();
    }
  });

  it("derives cascade removedPositions from preceding accepted win positions even on identical refills", () => {
    const identicalGrid = [
      ["A", "A", "B"],
      ["A", "B", "C"],
      ["A", "A", "B"],
      ["B", "C", "C"],
      ["A", "C", "C"],
    ];
    const timeline = projectRawRoundTimeline({
      roundId: "pay-once-identical-refill",
      ordinal: 0,
      seed: Array.from({ length: 32 }, () => 0),
      payout: "18000000",
      rawAward: "18000000",
      wager: WAGER_UNITS.toString(),
      weight: { numerator: "1", denominator: "1" },
      dimensions: { reels: 5, rows: 3 },
      events: [
        {
          sequence: 0,
          modePath: ["base"],
          delta: "0",
          runningTotal: "0",
          payload: {
            kind: "round-started",
            dimensions: { reels: 5, rows: 3 },
          },
        },
        {
          sequence: 1,
          modePath: ["base"],
          delta: "0",
          runningTotal: "0",
          payload: {
            kind: "grid-revealed",
            stops: [],
            columns: identicalGrid,
          },
        },
        {
          sequence: 2,
          modePath: ["base"],
          delta: "0",
          runningTotal: "0",
          payload: {
            kind: "win-rules-evaluated",
            candidates: [
              {
                id: "grid-2.win-0",
                ruleId: "pay-b",
                lineId: null,
                symbolId: "B",
                positions: [
                  [0, 2],
                  [1, 1],
                  [2, 2],
                  [3, 0],
                ],
                base: "11000000",
                bonuses: [],
                multiplier: "1",
                amount: "11000000",
                disposition: "accepted",
              },
              {
                id: "grid-2.win-1",
                ruleId: "pay-a",
                lineId: null,
                symbolId: "A",
                positions: [
                  [0, 0],
                  [0, 1],
                  [1, 0],
                  [2, 0],
                  [2, 1],
                ],
                base: "7000000",
                bonuses: [],
                multiplier: "1",
                amount: "7000000",
                disposition: "accepted",
              },
            ],
          },
        },
        {
          sequence: 3,
          modePath: ["base"],
          delta: "0",
          runningTotal: "18000000",
          payload: {
            kind: "grid-transformed",
            action: "cascade",
            operation: "cascade",
            before: identicalGrid,
            after: identicalGrid,
            // Identical refill leaves changed positions empty.
            positions: [],
            held: [],
            drawSequences: [],
            collected: "0",
          },
        },
        {
          sequence: 4,
          modePath: ["base"],
          delta: "0",
          runningTotal: "18000000",
          payload: {
            kind: "round-completed",
            reason: "finished",
          },
        },
      ],
    });

    const cascadeFrame = timeline.find(
      (frame) => frame.transformation?.operation === "cascade",
    );
    expect(cascadeFrame?.transformation?.positions).toEqual([]);
    expect(cascadeFrame?.transformation?.removedPositions).toEqual([
      [0, 0],
      [0, 1],
      [0, 2],
      [1, 0],
      [1, 1],
      [2, 0],
      [2, 1],
      [2, 2],
      [3, 0],
    ]);
  });
});
