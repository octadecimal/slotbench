import { webcrypto } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  baseWager,
  composedEvaluatorVersion,
  maxComposedSteps,
  maxWagerCost,
  readCanonicalComposedWagerMode,
  wagerModeCost,
} from "./composed";
import { resolveLines } from "./resolution";
import { readSeededRound } from "./seeded";

beforeEach(() => vi.stubGlobal("crypto", webcrypto));
afterEach(() => vi.unstubAllGlobals());

function baseWinRules() {
  return {
    between: "sum",
    stack: "highest",
    wilds: [],
    multipliers: [],
    rules: [
      {
        id: "paylines",
        kind: "line",
        direction: "left-to-right",
        minimum: 3,
        priority: 10,
        exclusive: false,
        overlap: true,
        within: "highest-per-path",
        symbols: [],
        awards: [],
      },
    ],
  };
}

function composed5x3Draft() {
  return {
    version: 1,
    evaluatorVersion: composedEvaluatorVersion,
    streamVersion: 1,
    id: "composed-demo",
    modeId: "base",
    dimensions: { reels: 5, rows: 3 },
    modes: [
      {
        id: "base",
        symbols: ["a", "b", "coin", "star"],
        strips: [
          ["a", "b", "coin", "star"],
          ["a", "b", "coin", "star"],
          ["a", "b", "coin", "star"],
          ["a", "b", "coin", "star"],
          ["a", "b", "coin", "star"],
        ],
        lines: [
          { id: "mid", rows: [1, 1, 1, 1, 1] },
          { id: "top", rows: [0, 0, 0, 0, 0] },
        ],
        awards: [
          { symbolId: "a", count: 3, amount: ["1"], quantize: "exact" },
          { symbolId: "b", count: 3, amount: ["2"], quantize: "exact" },
        ],
        winRules: baseWinRules(),
        gridEffects: {
          repeat: "cascade",
          limit: 3,
          refill: [
            ["a", 4],
            ["b", 3],
            ["coin", 2],
            ["star", 1],
          ],
          actions: [
            {
              id: "spin-hold",
              kind: "hold",
              select: { kind: "symbol", id: "star" },
              scope: "spin",
            },
          ],
        },
      },
      {
        id: "free-spins",
        parent: "base",
        strips: [
          ["a", "a", "star"],
          ["a", "a", "star"],
          ["a", "a", "star"],
          ["a", "b", "star"],
          ["a", "b", "star"],
        ],
        awards: [
          { symbolId: "a", count: 3, amount: ["2"], quantize: "exact" },
          { symbolId: "b", count: 3, amount: ["4"], quantize: "exact" },
        ],
        gridEffects: null,
      },
      {
        id: "hold-spin",
        parent: "base",
        independentWeights: [
          ["a", 7],
          ["coin", 3],
        ],
        lines: [
          { id: "mid", rows: [1, 1, 1, 1, 1] },
          { id: "top", rows: [0, 0, 0, 0, 0] },
        ],
        winRules: baseWinRules(),
        gridEffects: {
          repeat: "none",
          limit: 0,
          actions: [
            {
              id: "lock-coins",
              kind: "lock",
              select: { kind: "symbol", id: "coin" },
              values: [
                ["1000000", 3],
                ["5000000", 1],
              ],
            },
          ],
        },
      },
    ],
    features: [
      {
        modeId: "free-spins",
        priority: 100,
        trigger: {
          symbolId: "star",
          from: ["base"],
          entryThreshold: 3,
          timing: "settled",
        },
        behavior: {
          kind: "additive",
          initialSpins: 8,
          retriggerThreshold: 3,
          retriggerSpins: 4,
          multiplier: {
            initial: 1,
            increment: 1,
            stepOn: "spin",
            resetPerSpin: false,
            multiplyCoins: false,
          },
        },
      },
      {
        modeId: "hold-spin",
        priority: 50,
        trigger: {
          symbolId: "coin",
          from: ["base"],
          entryThreshold: 6,
          timing: "settled",
        },
        behavior: {
          kind: "reset",
          initialSpins: 3,
          carryTriggerHolds: true,
          fullGridBonus: "50000000",
          multiplier: {
            initial: 1,
            increment: 0,
            stepOn: "spin",
            resetPerSpin: false,
            multiplyCoins: true,
          },
        },
      },
    ],
    maximumReturnPolicy: { version: 1, kind: "capped-continuation" },
  };
}

function composed6x4WaysDraft() {
  return {
    version: 1,
    evaluatorVersion: composedEvaluatorVersion,
    streamVersion: 1,
    id: "composed-6x4",
    modeId: "base",
    dimensions: { reels: 6, rows: 4 },
    layout: {
      heights: [4, 4, 4, 4, 4, 4],
      inactive: [
        [0, 3],
        [5, 0],
      ],
    },
    modes: [
      {
        id: "base",
        symbols: ["a", "b", "sc", "w"],
        strips: [
          ["a", "b", "sc", "w"],
          ["a", "b", "sc", "w"],
          ["a", "b", "sc", "w"],
          ["a", "b", "sc", "w"],
          ["a", "b", "sc", "w"],
          ["a", "b", "sc", "w"],
        ],
        lines: [],
        awards: [],
        winRules: {
          between: "sum",
          stack: "product",
          wilds: [{ symbolId: "w", excludes: ["sc"], ownPay: false }],
          multipliers: [{ symbolId: "w", factor: 2, scope: "substitution" }],
          rules: [
            {
              id: "ways-6x4",
              kind: "ways",
              direction: "left-to-right",
              minimum: 3,
              priority: 20,
              exclusive: false,
              overlap: true,
              within: "sum",
              symbols: ["a", "b"],
              awards: [
                { count: 3, amount: "500000" },
                { count: 6, amount: "2000000" },
              ],
            },
            {
              id: "clusters",
              kind: "cluster",
              direction: "left-to-right",
              minimum: 5,
              priority: 10,
              exclusive: false,
              overlap: true,
              within: "highest-per-path",
              symbols: ["b"],
              adjacency: "orthogonal",
              awards: [{ count: 5, amount: "1500000" }],
            },
          ],
        },
      },
      {
        id: "bonus",
        parent: "base",
        independentWeights: [
          ["a", 4],
          ["b", 4],
          ["sc", 1],
          ["w", 1],
        ],
      },
    ],
    features: [
      {
        modeId: "bonus",
        priority: 10,
        trigger: {
          symbolId: "sc",
          from: ["base"],
          entryThreshold: 3,
          timing: "initial",
        },
        behavior: {
          kind: "additive",
          initialSpins: 6,
          retriggerThreshold: 3,
          retriggerSpins: 3,
          multiplier: {
            initial: 2,
            increment: 1,
            stepOn: "cascade",
            resetPerSpin: true,
            multiplyCoins: false,
          },
        },
      },
    ],
  };
}

it("matches Rust canonical bytes and mathHash for 5x3 and 6x4 v8 drafts", async () => {
  const r5 = await resolveLines(JSON.stringify(composed5x3Draft()));
  expect(r5.snapshot.evaluatorVersion).toBe(composedEvaluatorVersion);
  expect(r5.mathHash).toBe(
    "deff994b9ea37041ce88420b449ec6b6bf7d30636205cb76f8e240bf502df7fe",
  );

  // Explicit scope: "feature" on lock produces the exact same canonical mathHash.
  const withExplicitLockScope = composed5x3Draft();
  (
    withExplicitLockScope.modes[2]?.gridEffects?.actions[0] as {
      scope?: string;
    }
  ).scope = "feature";
  const r5ExplicitLock = await resolveLines(
    JSON.stringify(withExplicitLockScope),
  );
  expect(r5ExplicitLock.mathHash).toBe(r5.mathHash);

  // Omitting spin scope on hold produces the exact same canonical mathHash.
  const withoutSpinScope = composed5x3Draft();
  delete (
    withoutSpinScope.modes[0]?.gridEffects?.actions[0] as { scope?: string }
  ).scope;
  const r5NoScope = await resolveLines(JSON.stringify(withoutSpinScope));
  expect(r5NoScope.mathHash).toBe(r5.mathHash);

  const r6 = await resolveLines(JSON.stringify(composed6x4WaysDraft()));
  expect(r6.snapshot.evaluatorVersion).toBe(composedEvaluatorVersion);
  expect(r6.mathHash).toBe(
    "40dc2e7c90f8c6a0f162eab957e528afec00ff33779454304b7a84e4b0d118b0",
  );
});

it("enforces v8 validation rules and 1 MiB vs 256 KiB byte limits", async () => {
  const invalidDims = {
    ...composed5x3Draft(),
    dimensions: { reels: 9, rows: 3 },
  };
  await expect(resolveLines(JSON.stringify(invalidDims))).rejects.toThrow(
    "invalid grid dimensions",
  );

  const baseFeatureHold = composed5x3Draft();
  (
    baseFeatureHold.modes[0]!.gridEffects!.actions[0] as { scope: string }
  ).scope = "feature";
  await expect(resolveLines(JSON.stringify(baseFeatureHold))).rejects.toThrow(
    "Base mode cannot use feature-scoped holds or lock actions",
  );

  const carryAccumulated = composed5x3Draft();
  carryAccumulated.features[1]!.trigger.timing = "accumulated";
  await expect(resolveLines(JSON.stringify(carryAccumulated))).rejects.toThrow(
    "carryTriggerHolds cannot use accumulated trigger timing",
  );

  const spinReset = composed5x3Draft();
  spinReset.features[0]!.behavior.multiplier.resetPerSpin = true;
  await expect(resolveLines(JSON.stringify(spinReset))).rejects.toThrow(
    "Spin-stepped multipliers cannot reset per spin",
  );

  const lockSpinScope = composed5x3Draft();
  (
    lockSpinScope.modes[2]!.gridEffects!.actions[0] as { scope?: string }
  ).scope = "spin";
  await expect(resolveLines(JSON.stringify(lockSpinScope))).rejects.toThrow(
    "lock actions require feature scope",
  );

  const extraLock = composed5x3Draft();
  extraLock.modes[2]!.gridEffects!.actions.push({
    id: "extra-lock",
    kind: "lock",
    select: { kind: "symbol", id: "a" },
    values: [["1000000", 1]],
    scope: "feature",
  });
  await expect(resolveLines(JSON.stringify(extraLock))).rejects.toThrow(
    "exactly one lock action",
  );

  const overflow6x4 = composed6x4WaysDraft();
  overflow6x4.modes[0]!.winRules!.multipliers = [
    { symbolId: "w", factor: 16, scope: "grid" },
  ];
  await expect(resolveLines(JSON.stringify(overflow6x4))).rejects.toThrow(
    "exceed",
  );

  // > 256 KiB draft succeeds for v8 and fails for v1.
  const symbols = Array.from(
    { length: 10 },
    (_, i) => `sym_${String(i).padStart(2, "0")}_${String(i).padStart(4, "0")}`,
  );
  const strip = Array.from({ length: 4096 }, (_, i) => symbols[i % 10]!);
  const strips = [strip, strip, strip, strip, strip];
  const v8Large = JSON.stringify({
    version: 1,
    evaluatorVersion: composedEvaluatorVersion,
    streamVersion: 1,
    id: "large-v8",
    modeId: "base",
    dimensions: { reels: 5, rows: 3 },
    modes: [
      {
        id: "base",
        symbols,
        strips,
        lines: [{ id: "mid", rows: [1, 1, 1, 1, 1] }],
        awards: [
          { symbolId: symbols[0], count: 3, amount: ["1"], quantize: "exact" },
        ],
        winRules: baseWinRules(),
      },
    ],
  });
  expect(v8Large.length).toBeGreaterThan(256 * 1024);
  await expect(resolveLines(v8Large)).resolves.toMatchObject({
    snapshot: { evaluatorVersion: composedEvaluatorVersion },
  });

  const v1Large = JSON.stringify({
    version: 1,
    evaluatorVersion: 1,
    streamVersion: 1,
    id: "large-v1",
    modeId: "base",
    modes: [
      {
        id: "base",
        symbols,
        strips,
        lines: [{ id: "mid", rows: [1, 1, 1, 1, 1] }],
        awards: [
          { symbolId: symbols[0], count: 3, amount: ["1"], quantize: "exact" },
        ],
      },
    ],
  });
  expect(v1Large.length).toBeGreaterThan(256 * 1024);
  await expect(resolveLines(v1Large)).rejects.toThrow(
    "draft exceeds byte limit",
  );
});

it("validates self-contained v8 6x4 seeded rounds with carry-lock, heldCells, lockedValues, and collapsed ways", () => {
  const empty6x4 = Array.from({ length: 6 }, () => [null, null, null, null]);
  const baseGrid = Array.from({ length: 6 }, () => ["a", "a", "a", "coin"]);
  const carryAfter = Array.from({ length: 6 }, (_, c) =>
    c === 0 ? [null, null, null, "coin"] : [null, null, null, null],
  );
  const round = {
    version: 1,
    streamVersion: 1,
    evaluatorVersion: composedEvaluatorVersion,
    dimensions: { reels: 6, rows: 4 },
    snapshotId: "a".repeat(64),
    seed: Array.from({ length: 32 }, (_, i) => i),
    wager: "1000000",
    rules: { stepLimit: maxComposedSteps, cap: null },
    total: "6000000",
    events: [
      {
        sequence: 0,
        modePath: ["base"],
        delta: "0",
        runningTotal: "0",
        payload: { kind: "round-started", dimensions: { reels: 6, rows: 4 } },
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
          kind: "grid-revealed",
          stops: [0, 0, 0, 0, 0, 0],
          columns: baseGrid,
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
              id: "win-0",
              ruleId: "ways",
              lineId: null,
              symbolId: "a",
              positions: [
                [0, 0],
                [1, 0],
                [2, 0],
              ],
              base: "1000000",
              bonuses: [],
              multiplier: "5",
              amount: "5000000",
              disposition: "accepted",
              ways: 5,
            },
          ],
        },
      },
      {
        sequence: 4,
        modePath: ["base"],
        delta: "5000000",
        runningTotal: "5000000",
        payload: { kind: "award-applied", id: "win-0", requested: "5000000" },
      },
      {
        sequence: 5,
        modePath: ["base", "hold-spin"],
        delta: "0",
        runningTotal: "5000000",
        payload: { kind: "feature-entered" },
      },
      {
        sequence: 6,
        modePath: ["base", "hold-spin"],
        delta: "0",
        runningTotal: "5000000",
        payload: {
          kind: "grid-transformed",
          operation: "carry-lock",
          action: "carry-lock",
          before: empty6x4,
          after: carryAfter,
          positions: [[0, 3]],
          held: [[0, 3]],
          heldCells: [{ position: [0, 3], scope: "feature" }],
          lockedValues: [[[0, 3], "1000000"]],
          drawSequences: [],
          collected: "0",
        },
      },
      {
        sequence: 7,
        modePath: ["base", "hold-spin"],
        delta: "1000000",
        runningTotal: "6000000",
        payload: {
          kind: "award-applied",
          id: "feat-5-lock-0-3",
          requested: "1000000",
        },
      },
      {
        sequence: 8,
        modePath: ["base", "hold-spin"],
        delta: "0",
        runningTotal: "6000000",
        payload: { kind: "feature-exited" },
      },
      {
        sequence: 9,
        modePath: ["base"],
        delta: "0",
        runningTotal: "6000000",
        payload: { kind: "round-completed", reason: "finished" },
      },
    ],
  };

  const parsed = readSeededRound(round);
  expect(parsed.dimensions).toEqual({ reels: 6, rows: 4 });
  expect(parsed.events).toHaveLength(10);

  // Reject v8 round missing dimensions in envelope or mismatched in round-started.
  const missingDims = { ...round };
  delete (missingDims as { dimensions?: unknown }).dimensions;
  expect(() => readSeededRound(missingDims)).toThrow("dimensions");

  const mismatchedDims = structuredClone(round);
  (mismatchedDims.events[0]!.payload as { dimensions: unknown }).dimensions = {
    reels: 5,
    rows: 3,
  };
  expect(() => readSeededRound(mismatchedDims)).toThrow("dimensions");
});

it("validates v8 feature variable-set text counter-mode and scoped spin/feature holds", () => {
  const grid = Array.from({ length: 5 }, () => ["a", "w", null]);
  const round = {
    version: 1,
    streamVersion: 1,
    evaluatorVersion: composedEvaluatorVersion,
    dimensions: { reels: 5, rows: 3 },
    snapshotId: "b".repeat(64),
    seed: Array.from({ length: 32 }, (_, i) => i),
    wager: "1000000",
    rules: { stepLimit: maxComposedSteps, cap: "10000000" },
    total: "2000000",
    events: [
      {
        sequence: 0,
        modePath: ["base"],
        delta: "0",
        runningTotal: "0",
        payload: { kind: "round-started", dimensions: { reels: 5, rows: 3 } },
      },
      {
        sequence: 1,
        modePath: ["base", "free-spins"],
        delta: "0",
        runningTotal: "0",
        payload: { kind: "feature-entered" },
      },
      {
        sequence: 2,
        modePath: ["base", "free-spins"],
        delta: "0",
        runningTotal: "0",
        payload: {
          kind: "variable-set",
          scope: "feature",
          id: "spins-remaining",
          previous: null,
          value: { type: "counter", value: 1 },
        },
      },
      {
        sequence: 3,
        modePath: ["base", "free-spins"],
        delta: "0",
        runningTotal: "0",
        payload: {
          kind: "variable-set",
          scope: "feature",
          id: "counter-mode",
          previous: null,
          value: { type: "text", value: "additive" },
        },
      },
      {
        sequence: 4,
        modePath: ["base", "free-spins"],
        delta: "0",
        runningTotal: "0",
        payload: {
          kind: "variable-set",
          scope: "feature",
          id: "next-multiplier",
          previous: null,
          value: { type: "counter", value: 2 },
        },
      },
      {
        sequence: 5,
        modePath: ["base", "free-spins"],
        delta: "0",
        runningTotal: "0",
        payload: {
          kind: "variable-set",
          scope: "feature",
          id: "current-multiplier",
          previous: null,
          value: { type: "counter", value: 2 },
        },
      },
      {
        sequence: 6,
        modePath: ["base", "free-spins"],
        delta: "0",
        runningTotal: "0",
        payload: { kind: "spin-started" },
      },
      {
        sequence: 7,
        modePath: ["base", "free-spins"],
        delta: "0",
        runningTotal: "0",
        payload: {
          kind: "cells-revealed",
          columns: grid,
          heldCells: [{ position: [1, 1], scope: "feature" }],
        },
      },
      {
        sequence: 8,
        modePath: ["base", "free-spins"],
        delta: "2000000",
        runningTotal: "2000000",
        payload: {
          kind: "award-applied",
          id: "grid-7.win-0",
          requested: "2000000",
        },
      },
      {
        sequence: 9,
        modePath: ["base", "free-spins"],
        delta: "0",
        runningTotal: "2000000",
        payload: { kind: "feature-exited" },
      },
      {
        sequence: 10,
        modePath: ["base"],
        delta: "0",
        runningTotal: "2000000",
        payload: { kind: "round-completed", reason: "finished" },
      },
    ],
  };

  const parsed = readSeededRound(round);
  expect(parsed.dimensions).toEqual({ reels: 5, rows: 3 });
  expect(parsed.events[3]?.payload).toEqual({
    kind: "variable-set",
    scope: "feature",
    id: "counter-mode",
    previous: null,
    value: { type: "text", value: "additive" },
  });
});

it("validates real Rust-emitted v8 Hold & Spin full and hard-cap JSON rounds", () => {
  const fullRound: unknown = JSON.parse(
    '{"dimensions":{"reels":2,"rows":2},"evaluatorVersion":8,"events":[{"delta":"0","modePath":["base"],"payload":{"dimensions":{"reels":2,"rows":2},"kind":"round-started"},"runningTotal":"0","sequence":0},{"delta":"0","modePath":["base"],"payload":{"kind":"spin-started"},"runningTotal":"0","sequence":1},{"delta":"0","modePath":["base"],"payload":{"bound":1,"id":"reel-0","kind":"drawn","rejected":0,"value":0},"runningTotal":"0","sequence":2},{"delta":"0","modePath":["base"],"payload":{"bound":1,"id":"reel-1","kind":"drawn","rejected":0,"value":0},"runningTotal":"0","sequence":3},{"delta":"0","modePath":["base"],"payload":{"columns":[["coin","coin"],["a","a"]],"kind":"grid-revealed","stops":[0,0]},"runningTotal":"0","sequence":4},{"delta":"0","modePath":["base"],"payload":{"candidates":[],"kind":"win-rules-evaluated"},"runningTotal":"0","sequence":5},{"delta":"0","modePath":["base","hold-spin"],"payload":{"kind":"feature-entered"},"runningTotal":"0","sequence":6},{"delta":"0","modePath":["base","hold-spin"],"payload":{"id":"spins-remaining","kind":"variable-set","previous":null,"scope":"feature","value":{"type":"counter","value":3}},"runningTotal":"0","sequence":7},{"delta":"0","modePath":["base","hold-spin"],"payload":{"id":"counter-mode","kind":"variable-set","previous":null,"scope":"feature","value":{"type":"text","value":"reset"}},"runningTotal":"0","sequence":8},{"delta":"0","modePath":["base","hold-spin"],"payload":{"id":"next-multiplier","kind":"variable-set","previous":null,"scope":"feature","value":{"type":"counter","value":1}},"runningTotal":"0","sequence":9},{"delta":"0","modePath":["base","hold-spin"],"payload":{"id":"current-multiplier","kind":"variable-set","previous":null,"scope":"feature","value":{"type":"counter","value":1}},"runningTotal":"0","sequence":10},{"delta":"0","modePath":["base","hold-spin"],"payload":{"bound":1,"id":"carry-6-0-0","kind":"drawn","rejected":0,"value":0},"runningTotal":"0","sequence":11},{"delta":"0","modePath":["base","hold-spin"],"payload":{"bound":1,"id":"carry-6-0-1","kind":"drawn","rejected":0,"value":0},"runningTotal":"0","sequence":12},{"delta":"0","modePath":["base","hold-spin"],"payload":{"action":"carry-lock","after":[["coin","coin"],[null,null]],"before":[[null,null],[null,null]],"collected":"0","drawSequences":[11,12],"held":[[0,0],[0,1]],"heldCells":[{"position":[0,0],"scope":"feature"},{"position":[0,1],"scope":"feature"}],"kind":"grid-transformed","lockedValues":[[[0,0],"2000000"],[[0,1],"2000000"]],"operation":"carry-lock","positions":[[0,0],[0,1]]},"runningTotal":"0","sequence":13},{"delta":"0","modePath":["base","hold-spin"],"payload":{"id":"spins-remaining","kind":"variable-set","previous":{"type":"counter","value":3},"scope":"feature","value":{"type":"counter","value":2}},"runningTotal":"0","sequence":14},{"delta":"0","modePath":["base","hold-spin"],"payload":{"kind":"spin-started"},"runningTotal":"0","sequence":15},{"delta":"0","modePath":["base","hold-spin"],"payload":{"bound":1,"id":"reel-0","kind":"drawn","rejected":0,"value":0},"runningTotal":"0","sequence":16},{"delta":"0","modePath":["base","hold-spin"],"payload":{"bound":1,"id":"reel-1","kind":"drawn","rejected":0,"value":0},"runningTotal":"0","sequence":17},{"delta":"0","modePath":["base","hold-spin"],"payload":{"columns":[["coin","coin"],["coin","coin"]],"heldCells":[{"position":[0,0],"scope":"feature"},{"position":[0,1],"scope":"feature"}],"kind":"grid-revealed","lockedValues":[[[0,0],"2000000"],[[0,1],"2000000"]],"stops":[0,0]},"runningTotal":"0","sequence":18},{"delta":"0","modePath":["base","hold-spin"],"payload":{"bound":1,"id":"grid-19-1-0","kind":"drawn","rejected":0,"value":0},"runningTotal":"0","sequence":19},{"delta":"0","modePath":["base","hold-spin"],"payload":{"bound":1,"id":"grid-20-1-1","kind":"drawn","rejected":0,"value":0},"runningTotal":"0","sequence":20},{"delta":"0","modePath":["base","hold-spin"],"payload":{"action":"lock-coins","after":[["coin","coin"],["coin","coin"]],"before":[["coin","coin"],["coin","coin"]],"collected":"0","drawSequences":[19,20],"held":[[0,0],[0,1],[1,0],[1,1]],"heldCells":[{"position":[0,0],"scope":"feature"},{"position":[0,1],"scope":"feature"},{"position":[1,0],"scope":"feature"},{"position":[1,1],"scope":"feature"}],"kind":"grid-transformed","lockedValues":[[[0,0],"2000000"],[[0,1],"2000000"],[[1,0],"2000000"],[[1,1],"2000000"]],"operation":"lock","positions":[]},"runningTotal":"0","sequence":21},{"delta":"0","modePath":["base","hold-spin"],"payload":{"candidates":[],"kind":"win-rules-evaluated"},"runningTotal":"0","sequence":22},{"delta":"0","modePath":["base","hold-spin"],"payload":{"id":"spins-remaining","kind":"variable-set","previous":{"type":"counter","value":2},"scope":"feature","value":{"type":"counter","value":0}},"runningTotal":"0","sequence":23},{"delta":"5000000","modePath":["base","hold-spin"],"payload":{"id":"feat-6-full-grid","kind":"award-applied","requested":"5000000"},"runningTotal":"5000000","sequence":24},{"delta":"2000000","modePath":["base","hold-spin"],"payload":{"id":"feat-6-lock-0-0","kind":"award-applied","requested":"2000000"},"runningTotal":"7000000","sequence":25},{"delta":"2000000","modePath":["base","hold-spin"],"payload":{"id":"feat-6-lock-0-1","kind":"award-applied","requested":"2000000"},"runningTotal":"9000000","sequence":26},{"delta":"2000000","modePath":["base","hold-spin"],"payload":{"id":"feat-6-lock-1-0","kind":"award-applied","requested":"2000000"},"runningTotal":"11000000","sequence":27},{"delta":"2000000","modePath":["base","hold-spin"],"payload":{"id":"feat-6-lock-1-1","kind":"award-applied","requested":"2000000"},"runningTotal":"13000000","sequence":28},{"delta":"0","modePath":["base","hold-spin"],"payload":{"kind":"feature-exited"},"runningTotal":"13000000","sequence":29},{"delta":"0","modePath":["base"],"payload":{"kind":"round-completed","reason":"finished"},"runningTotal":"13000000","sequence":30}],"rules":{"cap":null,"stepLimit":16384},"seed":[0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],"snapshotId":"a16a09621dd29003cd72a01ce81654f74e9633d94e5c8548460f759be0cdd39b","streamVersion":1,"total":"13000000","version":1,"wager":"1000000"}',
  );
  const parsedFull = readSeededRound(fullRound);
  expect(parsedFull.dimensions).toEqual({ reels: 2, rows: 2 });
  expect(parsedFull.events).toHaveLength(31);
  expect(parsedFull.events[8]?.payload).toEqual({
    kind: "variable-set",
    scope: "feature",
    id: "counter-mode",
    previous: null,
    value: { type: "text", value: "reset" },
  });
  expect(parsedFull.events[18]?.payload).toMatchObject({
    kind: "grid-revealed",
    heldCells: [
      { position: [0, 0], scope: "feature" },
      { position: [0, 1], scope: "feature" },
    ],
    lockedValues: [
      [[0, 0], 2_000_000n],
      [[0, 1], 2_000_000n],
    ],
  });
  expect(parsedFull.events[21]?.payload).toMatchObject({
    kind: "grid-transformed",
    operation: "lock",
    action: "lock-coins",
    lockedValues: [
      [[0, 0], 2_000_000n],
      [[0, 1], 2_000_000n],
      [[1, 0], 2_000_000n],
      [[1, 1], 2_000_000n],
    ],
  });

  const capRound: unknown = JSON.parse(
    '{"dimensions":{"reels":2,"rows":2},"evaluatorVersion":8,"events":[{"delta":"0","modePath":["base"],"payload":{"dimensions":{"reels":2,"rows":2},"kind":"round-started"},"runningTotal":"0","sequence":0},{"delta":"0","modePath":["base"],"payload":{"kind":"spin-started"},"runningTotal":"0","sequence":1},{"delta":"0","modePath":["base"],"payload":{"bound":1,"id":"reel-0","kind":"drawn","rejected":0,"value":0},"runningTotal":"0","sequence":2},{"delta":"0","modePath":["base"],"payload":{"bound":1,"id":"reel-1","kind":"drawn","rejected":0,"value":0},"runningTotal":"0","sequence":3},{"delta":"0","modePath":["base"],"payload":{"columns":[["coin","coin"],["a","a"]],"kind":"grid-revealed","stops":[0,0]},"runningTotal":"0","sequence":4},{"delta":"0","modePath":["base"],"payload":{"candidates":[],"kind":"win-rules-evaluated"},"runningTotal":"0","sequence":5},{"delta":"0","modePath":["base","hold-spin"],"payload":{"kind":"feature-entered"},"runningTotal":"0","sequence":6},{"delta":"0","modePath":["base","hold-spin"],"payload":{"id":"spins-remaining","kind":"variable-set","previous":null,"scope":"feature","value":{"type":"counter","value":3}},"runningTotal":"0","sequence":7},{"delta":"0","modePath":["base","hold-spin"],"payload":{"id":"counter-mode","kind":"variable-set","previous":null,"scope":"feature","value":{"type":"text","value":"reset"}},"runningTotal":"0","sequence":8},{"delta":"0","modePath":["base","hold-spin"],"payload":{"id":"next-multiplier","kind":"variable-set","previous":null,"scope":"feature","value":{"type":"counter","value":1}},"runningTotal":"0","sequence":9},{"delta":"0","modePath":["base","hold-spin"],"payload":{"id":"current-multiplier","kind":"variable-set","previous":null,"scope":"feature","value":{"type":"counter","value":1}},"runningTotal":"0","sequence":10},{"delta":"0","modePath":["base","hold-spin"],"payload":{"bound":1,"id":"carry-6-0-0","kind":"drawn","rejected":0,"value":0},"runningTotal":"0","sequence":11},{"delta":"0","modePath":["base","hold-spin"],"payload":{"bound":1,"id":"carry-6-0-1","kind":"drawn","rejected":0,"value":0},"runningTotal":"0","sequence":12},{"delta":"0","modePath":["base","hold-spin"],"payload":{"action":"carry-lock","after":[["coin","coin"],[null,null]],"before":[[null,null],[null,null]],"collected":"0","drawSequences":[11,12],"held":[[0,0],[0,1]],"heldCells":[{"position":[0,0],"scope":"feature"},{"position":[0,1],"scope":"feature"}],"kind":"grid-transformed","lockedValues":[[[0,0],"2000000"],[[0,1],"2000000"]],"operation":"carry-lock","positions":[[0,0],[0,1]]},"runningTotal":"0","sequence":13},{"delta":"0","modePath":["base","hold-spin"],"payload":{"id":"spins-remaining","kind":"variable-set","previous":{"type":"counter","value":3},"scope":"feature","value":{"type":"counter","value":2}},"runningTotal":"0","sequence":14},{"delta":"0","modePath":["base","hold-spin"],"payload":{"kind":"spin-started"},"runningTotal":"0","sequence":15},{"delta":"0","modePath":["base","hold-spin"],"payload":{"bound":1,"id":"reel-0","kind":"drawn","rejected":0,"value":0},"runningTotal":"0","sequence":16},{"delta":"0","modePath":["base","hold-spin"],"payload":{"bound":1,"id":"reel-1","kind":"drawn","rejected":0,"value":0},"runningTotal":"0","sequence":17},{"delta":"0","modePath":["base","hold-spin"],"payload":{"columns":[["coin","coin"],["coin","coin"]],"heldCells":[{"position":[0,0],"scope":"feature"},{"position":[0,1],"scope":"feature"}],"kind":"grid-revealed","lockedValues":[[[0,0],"2000000"],[[0,1],"2000000"]],"stops":[0,0]},"runningTotal":"0","sequence":18},{"delta":"0","modePath":["base","hold-spin"],"payload":{"bound":1,"id":"grid-19-1-0","kind":"drawn","rejected":0,"value":0},"runningTotal":"0","sequence":19},{"delta":"0","modePath":["base","hold-spin"],"payload":{"bound":1,"id":"grid-20-1-1","kind":"drawn","rejected":0,"value":0},"runningTotal":"0","sequence":20},{"delta":"0","modePath":["base","hold-spin"],"payload":{"action":"lock-coins","after":[["coin","coin"],["coin","coin"]],"before":[["coin","coin"],["coin","coin"]],"collected":"0","drawSequences":[19,20],"held":[[0,0],[0,1],[1,0],[1,1]],"heldCells":[{"position":[0,0],"scope":"feature"},{"position":[0,1],"scope":"feature"},{"position":[1,0],"scope":"feature"},{"position":[1,1],"scope":"feature"}],"kind":"grid-transformed","lockedValues":[[[0,0],"2000000"],[[0,1],"2000000"],[[1,0],"2000000"],[[1,1],"2000000"]],"operation":"lock","positions":[]},"runningTotal":"0","sequence":21},{"delta":"0","modePath":["base","hold-spin"],"payload":{"candidates":[],"kind":"win-rules-evaluated"},"runningTotal":"0","sequence":22},{"delta":"0","modePath":["base","hold-spin"],"payload":{"id":"spins-remaining","kind":"variable-set","previous":{"type":"counter","value":2},"scope":"feature","value":{"type":"counter","value":0}},"runningTotal":"0","sequence":23},{"delta":"5000000","modePath":["base","hold-spin"],"payload":{"id":"feat-6-full-grid","kind":"award-applied","requested":"5000000"},"runningTotal":"5000000","sequence":24},{"delta":"2000000","modePath":["base","hold-spin"],"payload":{"id":"feat-6-lock-0-0","kind":"award-applied","requested":"2000000"},"runningTotal":"7000000","sequence":25},{"delta":"2000000","modePath":["base","hold-spin"],"payload":{"id":"feat-6-lock-0-1","kind":"award-applied","requested":"2000000"},"runningTotal":"9000000","sequence":26},{"delta":"1000000","modePath":["base","hold-spin"],"payload":{"id":"feat-6-lock-1-0","kind":"award-applied","requested":"2000000"},"runningTotal":"10000000","sequence":27},{"delta":"0","modePath":["base","hold-spin"],"payload":{"kind":"round-completed","reason":"hard-cap"},"runningTotal":"10000000","sequence":28}],"rules":{"cap":"10000000","stepLimit":16384},"seed":[0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],"snapshotId":"a16a09621dd29003cd72a01ce81654f74e9633d94e5c8548460f759be0cdd39b","streamVersion":1,"total":"10000000","version":1,"wager":"1000000"}',
  );
  const parsedCap = readSeededRound(capRound);
  expect(parsedCap.dimensions).toEqual({ reels: 2, rows: 2 });
  expect(parsedCap.events.at(-1)?.payload).toEqual({
    kind: "round-completed",
    reason: "hard-cap",
  });
});

it("matches Rust Evaluator 8 mathHash vectors for standard 1x, Ante Bet, Buy Bonus, and policy-wrapped Buy Bonus", async () => {
  const stdDraft = {
    version: 1,
    evaluatorVersion: composedEvaluatorVersion,
    streamVersion: 1,
    id: "wager-modes-demo",
    modeId: "base",
    dimensions: { reels: 5, rows: 3 },
    modes: [
      {
        id: "base",
        symbols: ["a", "b", "coin", "star"],
        strips: [
          ["a", "b", "coin", "star"],
          ["a", "b", "coin", "star"],
          ["a", "b", "coin", "star"],
          ["a", "b", "coin", "star"],
          ["a", "b", "coin", "star"],
        ],
        lines: [
          { id: "mid", rows: [1, 1, 1, 1, 1] },
          { id: "top", rows: [0, 0, 0, 0, 0] },
        ],
        awards: [
          { symbolId: "a", count: 3, amount: ["1"], quantize: "exact" },
          { symbolId: "b", count: 3, amount: ["2"], quantize: "exact" },
        ],
        winRules: baseWinRules(),
        gridEffects: {
          repeat: "cascade",
          limit: 2,
          refill: [
            ["a", 4],
            ["b", 3],
            ["coin", 2],
            ["star", 1],
          ],
          actions: [
            {
              id: "spin-hold",
              kind: "hold",
              select: { kind: "symbol", id: "star" },
              scope: "spin",
            },
          ],
        },
      },
      {
        id: "free-spins",
        parent: "base",
        strips: [
          ["a", "a", "star"],
          ["a", "a", "star"],
          ["a", "a", "star"],
          ["a", "b", "star"],
          ["a", "b", "star"],
        ],
        awards: [
          { symbolId: "a", count: 3, amount: ["2"], quantize: "exact" },
          { symbolId: "b", count: 3, amount: ["4"], quantize: "exact" },
        ],
        gridEffects: null,
      },
      {
        id: "hold-spin",
        parent: "base",
        independentWeights: [
          ["a", 7],
          ["coin", 3],
        ],
        winRules: baseWinRules(),
        gridEffects: {
          repeat: "none",
          limit: 0,
          actions: [
            {
              id: "lock-coins",
              kind: "lock",
              select: { kind: "symbol", id: "coin" },
              values: [
                ["1000000", 3],
                ["5000000", 1],
              ],
            },
          ],
        },
      },
    ],
    features: [
      {
        modeId: "free-spins",
        priority: 100,
        trigger: {
          symbolId: "star",
          from: ["base"],
          entryThreshold: 3,
          timing: "settled",
        },
        behavior: {
          kind: "additive",
          initialSpins: 5,
          retriggerThreshold: 3,
          retriggerSpins: 2,
          multiplier: {
            initial: 1,
            increment: 1,
            stepOn: "spin",
            resetPerSpin: false,
            multiplyCoins: false,
          },
        },
      },
      {
        modeId: "hold-spin",
        priority: 50,
        trigger: {
          symbolId: "coin",
          from: ["base"],
          entryThreshold: 6,
          timing: "settled",
        },
        behavior: {
          kind: "reset",
          initialSpins: 3,
          carryTriggerHolds: true,
          fullGridBonus: "50000000",
          multiplier: {
            initial: 1,
            increment: 0,
            stepOn: "spin",
            resetPerSpin: false,
            multiplyCoins: true,
          },
        },
      },
    ],
  };

  const anteDraft = {
    version: 1,
    evaluatorVersion: composedEvaluatorVersion,
    streamVersion: 1,
    id: "wager-modes-demo",
    modeId: "ante-bet",
    dimensions: { reels: 5, rows: 3 },
    wagerMode: {
      kind: "ante-bet",
      id: "ante-bet",
      cost: "1250000",
    },
    modes: [
      stdDraft.modes[0],
      {
        id: "ante-bet",
        parent: "base",
        strips: [
          ["a", "star", "coin", "star"],
          ["a", "star", "coin", "star"],
          ["a", "star", "coin", "star"],
          ["a", "b", "coin", "star"],
          ["a", "b", "coin", "star"],
        ],
      },
      stdDraft.modes[1],
    ],
    features: [
      {
        ...stdDraft.features[0],
        trigger: {
          ...stdDraft.features[0]!.trigger,
          from: ["ante-bet"],
        },
      },
    ],
  };

  const buyFsDraft = {
    version: 1,
    evaluatorVersion: composedEvaluatorVersion,
    streamVersion: 1,
    id: "wager-modes-demo",
    modeId: "base",
    dimensions: { reels: 5, rows: 3 },
    wagerMode: {
      kind: "buy-bonus",
      id: "buy-free-spins",
      cost: "100000000",
      featureModeId: "free-spins",
    },
    modes: [
      {
        id: "base",
        symbols: ["a", "b", "star"],
        strips: [
          ["a", "b", "star"],
          ["a", "b", "star"],
          ["a", "b", "star"],
          ["a", "b", "star"],
          ["a", "b", "star"],
        ],
        lines: [
          { id: "mid", rows: [1, 1, 1, 1, 1] },
          { id: "top", rows: [0, 0, 0, 0, 0] },
        ],
        awards: [
          { symbolId: "a", count: 3, amount: ["1"], quantize: "exact" },
          { symbolId: "b", count: 3, amount: ["2"], quantize: "exact" },
        ],
        winRules: baseWinRules(),
        gridEffects: {
          repeat: "cascade",
          limit: 2,
          refill: [
            ["a", 4],
            ["b", 3],
            ["star", 1],
          ],
          actions: [],
        },
      },
      {
        id: "free-spins",
        parent: "base",
        strips: [
          ["a", "a", "b", "star"],
          ["a", "a", "b", "star"],
          ["a", "a", "b", "star"],
          ["a", "b", "b", "star"],
          ["a", "b", "b", "star"],
        ],
        awards: [
          { symbolId: "a", count: 3, amount: ["2"], quantize: "exact" },
          { symbolId: "b", count: 3, amount: ["4"], quantize: "exact" },
        ],
        gridEffects: null,
      },
    ],
    features: [stdDraft.features[0]],
  };

  const buyHsDraft = {
    version: 1,
    evaluatorVersion: composedEvaluatorVersion,
    streamVersion: 1,
    id: "wager-modes-demo",
    modeId: "base",
    dimensions: { reels: 5, rows: 3 },
    wagerMode: {
      kind: "buy-bonus",
      id: "buy-hold-spin",
      cost: "80000000",
      featureModeId: "hold-spin",
    },
    modes: [
      {
        id: "base",
        symbols: ["a", "coin"],
        strips: [
          ["a", "coin"],
          ["a", "coin"],
          ["a", "coin"],
          ["a", "coin"],
          ["a", "coin"],
        ],
        lines: [{ id: "top", rows: [0, 0, 0, 0, 0] }],
        awards: [{ symbolId: "a", count: 3, amount: ["1"], quantize: "exact" }],
        winRules: baseWinRules(),
      },
      stdDraft.modes[2],
    ],
    features: [stdDraft.features[1]],
  };

  const buyPolDraft = {
    ...buyFsDraft,
    maximumReturnPolicy: { version: 1, kind: "capped-continuation" },
  };

  const stdResolved = await resolveLines(JSON.stringify(stdDraft));
  const anteResolved = await resolveLines(JSON.stringify(anteDraft));
  const buyFsResolved = await resolveLines(JSON.stringify(buyFsDraft));
  const buyHsResolved = await resolveLines(JSON.stringify(buyHsDraft));
  const buyPolResolved = await resolveLines(JSON.stringify(buyPolDraft));

  expect(stdResolved.mathHash).toBe(
    "fc15a4f65e97a967a5800efac182dab9a208c0a1c908ba326129691c717120ab",
  );
  expect(anteResolved.mathHash).toBe(
    "b321c59eb2bc2d59648ec65ea408a64e3b27c405a5e1ca3fe3dfd29f0822d314",
  );
  expect(buyFsResolved.mathHash).toBe(
    "5b07f21acb7642624968865fbb78be6ae5abb59066d62ca09d363b2628b42d26",
  );
  expect(buyHsResolved.mathHash).toBe(
    "4ddee447e5093f01a1fe78bb5d0cd3f73fa4464ccc6e894a7cb7a04c36a57089",
  );
  expect(buyPolResolved.mathHash).toBe(
    "3db4b4fa559bbece54abed9e9e3c5d9cc12e58aa25a6c6129b1a370aaa5434c4",
  );

  // 8-element vs 9-element canonical tuples and strict null-rejection on decode.
  const stdTuple: unknown = JSON.parse(stdResolved.canonicalMath);
  expect(Array.isArray(stdTuple) && stdTuple.length).toBe(8);
  expect(readCanonicalComposedWagerMode(stdTuple)).toBeUndefined();
  expect(wagerModeCost(undefined)).toBe(baseWager);

  expect(() =>
    readCanonicalComposedWagerMode([...(stdTuple as unknown[]), null]),
  ).toThrow("null wagerMode");

  const anteTuple: unknown = JSON.parse(anteResolved.canonicalMath);
  expect(Array.isArray(anteTuple) && anteTuple.length).toBe(9);
  expect(readCanonicalComposedWagerMode(anteTuple)).toEqual({
    kind: "ante-bet",
    id: "ante-bet",
    cost: "1250000",
  });
  expect(wagerModeCost(readCanonicalComposedWagerMode(anteTuple))).toBe(
    1_250_000n,
  );

  const buyPolTuple: unknown = JSON.parse(buyPolResolved.canonicalMath);
  expect(readCanonicalComposedWagerMode(buyPolTuple)).toEqual({
    kind: "buy-bonus",
    id: "buy-free-spins",
    cost: "100000000",
    featureModeId: "free-spins",
  });
});

it("enforces wagerMode validation rules on v1..=v8 drafts", async () => {
  const v1WithWager = {
    version: 1,
    evaluatorVersion: 1,
    streamVersion: 1,
    id: "v1-wager",
    modeId: "base",
    wagerMode: { kind: "ante-bet", id: "base", cost: "1250000" },
    modes: [
      {
        id: "base",
        symbols: ["a"],
        strips: [["a"], ["a"], ["a"], ["a"], ["a"]],
        lines: [{ id: "mid", rows: [1, 1, 1, 1, 1] }],
        awards: [{ symbolId: "a", count: 3, amount: ["1"], quantize: "exact" }],
      },
    ],
  };
  await expect(resolveLines(JSON.stringify(v1WithWager))).rejects.toThrow(
    "wagerMode require Evaluator 8",
  );

  const base = composed5x3Draft();
  // AnteBet id must match base modeId.
  await expect(
    resolveLines(
      JSON.stringify({
        ...base,
        wagerMode: { kind: "ante-bet", id: "other", cost: "1250000" },
      }),
    ),
  ).rejects.toThrow("Ante Bet wagerMode id must match base modeId");

  // BuyBonus rejects multiple features (canonical single-feature hygiene).
  await expect(
    resolveLines(
      JSON.stringify({
        ...base,
        wagerMode: {
          kind: "buy-bonus",
          id: "buy-free-spins",
          cost: "100000000",
          featureModeId: "free-spins",
        },
      }),
    ),
  ).rejects.toThrow("Buy Bonus requires exactly one feature");

  // Cost bounds: < 1x and > 10000x rejected; boundary values accepted.
  for (const badCost of [
    (baseWager - 1n).toString(),
    (maxWagerCost + 1n).toString(),
  ]) {
    await expect(
      resolveLines(
        JSON.stringify({
          ...base,
          wagerMode: { kind: "ante-bet", id: "base", cost: badCost },
        }),
      ),
    ).rejects.toThrow("between 1x and 10000x");
  }
  for (const okCost of [baseWager.toString(), maxWagerCost.toString()]) {
    const ok = await resolveLines(
      JSON.stringify({
        ...base,
        wagerMode: { kind: "ante-bet", id: "base", cost: okCost },
      }),
    );
    expect(ok.wagerMode?.cost).toBe(okCost);
  }
});

it("v8 payOnce and untilNoWin validation, canonical omission, and maxWays=1 budget", async () => {
  const validDraft = {
    version: 1,
    evaluatorVersion: composedEvaluatorVersion,
    streamVersion: 1,
    id: "pay-once-hand-check",
    modeId: "base",
    dimensions: { reels: 5, rows: 3 },
    layout: { heights: [3, 2, 3, 1, 1], inactive: [] },
    modes: [
      {
        id: "base",
        symbols: ["A", "B", "X"],
        independentWeights: [
          ["A", 1],
          ["B", 1],
          ["X", 1],
        ],
        lines: [],
        awards: [],
        winRules: {
          between: "sum",
          stack: "highest",
          wilds: [],
          multipliers: [],
          rules: [
            {
              id: "pay-a",
              kind: "ways",
              direction: "left-to-right",
              minimum: 3,
              priority: 20,
              exclusive: false,
              overlap: true,
              within: "sum",
              symbols: ["A"],
              awards: [
                { count: 3, amount: "7000000" },
                { count: 4, amount: "5000000" },
                { count: 5, amount: "20000000" },
              ],
              payOnce: true,
            },
            {
              id: "pay-b",
              kind: "ways",
              direction: "left-to-right",
              minimum: 3,
              priority: 10,
              exclusive: false,
              overlap: true,
              within: "sum",
              symbols: ["B"],
              awards: [
                { count: 3, amount: "4000000" },
                { count: 4, amount: "11000000" },
                { count: 5, amount: "25000000" },
              ],
              payOnce: true,
            },
          ],
        },
        gridEffects: {
          repeat: "cascade",
          limit: 32,
          untilNoWin: true,
          refill: [
            ["A", 1],
            ["B", 1],
            ["X", 2],
          ],
          actions: [],
        },
      },
    ],
  };

  const resolved = await resolveLines(JSON.stringify(validDraft));
  expect(resolved.canonicalMath).toContain('"payOnce":true');
  expect(resolved.canonicalMath).toContain('"untilNoWin":true');

  // Exact Rust <-> TypeScript masked 5x3 mathHash parity pinned to the Rust golden fixture draft.
  const rustGoldenDraft = {
    version: 1,
    evaluatorVersion: composedEvaluatorVersion,
    streamVersion: 1,
    id: "sdk-v8-pay-once-until-no-win",
    modeId: "base",
    dimensions: { reels: 5, rows: 3 },
    layout: {
      heights: [3, 2, 3, 1, 1],
      inactive: [],
    },
    modes: [
      {
        id: "base",
        symbols: ["A", "B", "X"],
        strips: [
          ["A", "A", "B"],
          ["A", "B", "X", "X"],
          ["A", "A", "B"],
          ["B", "X", "X"],
          ["A", "X", "X"],
        ],
        lines: [],
        awards: [],
        winRules: validDraft.modes[0]!.winRules,
        gridEffects: {
          repeat: "cascade",
          limit: 32,
          untilNoWin: true,
          refill: [["X", 1]],
          actions: [],
        },
      },
    ],
  };
  const resolvedGolden = await resolveLines(JSON.stringify(rustGoldenDraft));
  expect(resolvedGolden.mathHash).toBe(
    "2e36b1cf7e0016dfe66fd1fdc996934f236c0d3359e4fcc720f8d9f708d91400",
  );

  // payOnce: false and untilNoWin: false are omitted from canonical math
  const withFalse = {
    version: 1,
    evaluatorVersion: composedEvaluatorVersion,
    streamVersion: 1,
    id: "pay-once-false-omitted",
    modeId: "base",
    dimensions: { reels: 5, rows: 3 },
    modes: [
      {
        id: "base",
        symbols: ["A", "X"],
        independentWeights: [
          ["A", 1],
          ["X", 1],
        ],
        lines: [],
        awards: [],
        winRules: {
          between: "sum",
          stack: "highest",
          wilds: [],
          multipliers: [],
          rules: [
            {
              id: "ordinary-ways",
              kind: "ways",
              direction: "left-to-right",
              minimum: 3,
              priority: 10,
              exclusive: false,
              overlap: true,
              within: "sum",
              symbols: ["A"],
              awards: [{ count: 3, amount: "1000000" }],
              payOnce: false,
            },
          ],
        },
        gridEffects: {
          repeat: "cascade",
          limit: 4,
          untilNoWin: false,
          refill: [
            ["A", 1],
            ["X", 1],
          ],
          actions: [],
        },
      },
    ],
  };
  const resolvedFalse = await resolveLines(JSON.stringify(withFalse));
  expect(resolvedFalse.canonicalMath).not.toContain("payOnce");
  expect(resolvedFalse.canonicalMath).not.toContain("untilNoWin");

  // Rejects full conflict matrix: v7, non-Ways, direction, reels<3, minimum!=3, missing/non-positive spans,
  // within/between/overlap/exclusive, wilds, multipliers, overlapping symbols, mixed rules,
  // untilNoWin on v7 / respin / bad limit / non-payOnce / Hold / Lock.
  const mutateBase = (
    patch: Record<string, unknown>,
    topPatch: Record<string, unknown> = {},
  ) =>
    JSON.stringify({
      ...validDraft,
      ...topPatch,
      modes: [{ ...validDraft.modes[0], ...patch }],
    });

  const rejections: readonly [string, string, RegExp][] = [
    [
      "untilNoWin limit != 32",
      mutateBase({
        gridEffects: { ...validDraft.modes[0]!.gridEffects, limit: 8 },
      }),
      /32/i,
    ],
    [
      "untilNoWin on respin",
      mutateBase({
        gridEffects: {
          ...validDraft.modes[0]!.gridEffects,
          repeat: "respin",
        },
      }),
      /cascade|untilNoWin/i,
    ],
    [
      "untilNoWin with Hold action",
      mutateBase({
        gridEffects: {
          ...validDraft.modes[0]!.gridEffects,
          actions: [
            { id: "h", kind: "hold", select: { kind: "symbol", id: "A" } },
          ],
        },
      }),
      /hold|lock|untilNoWin/i,
    ],
    [
      "untilNoWin with Lock action",
      mutateBase({
        gridEffects: {
          ...validDraft.modes[0]!.gridEffects,
          actions: [
            {
              id: "l",
              kind: "lock",
              select: { kind: "symbol", id: "A" },
              values: [["1000000", 1]],
            },
          ],
        },
      }),
      /hold|lock|untilNoWin/i,
    ],
    [
      "untilNoWin without payOnce",
      mutateBase({
        winRules: {
          ...validDraft.modes[0]!.winRules,
          rules: [
            {
              ...validDraft.modes[0]!.winRules.rules[0],
              payOnce: false,
            },
          ],
        },
      }),
      /payOnce|pay once|untilNoWin/i,
    ],
    [
      "payOnce with wilds",
      mutateBase({
        winRules: {
          ...validDraft.modes[0]!.winRules,
          wilds: [{ symbolId: "X", excludes: [], ownPay: false }],
        },
      }),
      /wild/i,
    ],
    [
      "payOnce with symbol multipliers",
      mutateBase({
        winRules: {
          ...validDraft.modes[0]!.winRules,
          multipliers: [{ symbolId: "X", factor: 2, scope: "match" }],
        },
      }),
      /multiplier/i,
    ],
    [
      "payOnce with overlapping symbol groups",
      mutateBase({
        winRules: {
          ...validDraft.modes[0]!.winRules,
          rules: [
            { ...validDraft.modes[0]!.winRules.rules[0], symbols: ["A", "B"] },
            validDraft.modes[0]!.winRules.rules[1],
          ],
        },
      }),
      /disjoint|overlap|share|symbol/i,
    ],
    [
      "payOnce mixed with non-payOnce rule",
      mutateBase({
        winRules: {
          ...validDraft.modes[0]!.winRules,
          rules: [
            validDraft.modes[0]!.winRules.rules[0],
            { ...validDraft.modes[0]!.winRules.rules[1], payOnce: false },
          ],
        },
      }),
      /payOnce|mix|conflict|same/i,
    ],
    [
      "payOnce with between != sum",
      mutateBase({
        winRules: {
          ...validDraft.modes[0]!.winRules,
          between: "highest",
        },
      }),
      /sum|between/i,
    ],
    [
      "payOnce with within != sum",
      mutateBase({
        winRules: {
          ...validDraft.modes[0]!.winRules,
          rules: [
            { ...validDraft.modes[0]!.winRules.rules[0], within: "highest" },
          ],
        },
      }),
      /sum|within/i,
    ],
    [
      "payOnce with overlap: false",
      mutateBase({
        winRules: {
          ...validDraft.modes[0]!.winRules,
          rules: [
            { ...validDraft.modes[0]!.winRules.rules[0], overlap: false },
          ],
        },
      }),
      /overlap/i,
    ],
    [
      "payOnce with exclusive: true",
      mutateBase({
        winRules: {
          ...validDraft.modes[0]!.winRules,
          rules: [
            { ...validDraft.modes[0]!.winRules.rules[0], exclusive: true },
          ],
        },
      }),
      /exclusiv/i,
    ],
    [
      "payOnce with right-to-left direction",
      mutateBase({
        winRules: {
          ...validDraft.modes[0]!.winRules,
          rules: [
            {
              ...validDraft.modes[0]!.winRules.rules[0],
              direction: "right-to-left",
            },
          ],
        },
      }),
      /left-to-right|direction/i,
    ],
    [
      "payOnce on non-Ways rule",
      mutateBase({
        winRules: {
          ...validDraft.modes[0]!.winRules,
          rules: [
            { ...validDraft.modes[0]!.winRules.rules[0], kind: "scatter" },
          ],
        },
      }),
      /ways|payOnce|unexpected/i,
    ],
    [
      "payOnce missing span award",
      mutateBase({
        winRules: {
          ...validDraft.modes[0]!.winRules,
          rules: [
            {
              ...validDraft.modes[0]!.winRules.rules[0],
              awards: [
                { count: 3, amount: "7000000" },
                { count: 5, amount: "20000000" },
              ],
            },
          ],
        },
      }),
      /span|award|count/i,
    ],
    [
      "payOnce with fewer than 3 reels",
      mutateBase(
        {
          winRules: {
            ...validDraft.modes[0]!.winRules,
            rules: [
              {
                ...validDraft.modes[0]!.winRules.rules[0],
                minimum: 2,
                awards: [{ count: 2, amount: "7000000" }],
              },
            ],
          },
          gridEffects: undefined,
        },
        { dimensions: { reels: 2, rows: 3 }, layout: undefined },
      ),
      /3|reel|minimum/i,
    ],
  ];

  for (const [label, body, pattern] of rejections) {
    await expect(resolveLines(body), label).rejects.toThrow(pattern);
  }

  // Child mode inheritance, override, and revert:
  const childFeatures = [
    {
      modeId: "bonus",
      priority: 10,
      trigger: {
        symbolId: "X",
        from: ["base"],
        entryThreshold: 3,
        timing: "initial",
      },
      behavior: {
        kind: "additive",
        initialSpins: 3,
        retriggerThreshold: 3,
        retriggerSpins: 2,
        multiplier: {
          initial: 1,
          increment: 0,
          stepOn: "spin",
          resetPerSpin: false,
          multiplyCoins: false,
        },
      },
    },
  ];
  const inheritedDraft = {
    ...validDraft,
    modes: [...validDraft.modes, { id: "bonus", parent: "base" }],
    features: childFeatures,
  };
  const resolvedInherited = await resolveLines(JSON.stringify(inheritedDraft));
  expect(resolvedInherited.canonicalMath).toContain('"untilNoWin":true');

  // Child overriding winRules to non-payOnce while inheriting untilNoWin must fail.
  const badChildOverride = {
    ...validDraft,
    modes: [
      ...validDraft.modes,
      {
        id: "bonus",
        parent: "base",
        winRules: {
          ...validDraft.modes[0]!.winRules,
          rules: [
            {
              ...validDraft.modes[0]!.winRules.rules[0],
              payOnce: false,
            },
          ],
        },
      },
    ],
    features: childFeatures,
  };
  await expect(resolveLines(JSON.stringify(badChildOverride))).rejects.toThrow(
    /payOnce|pay once|untilNoWin/i,
  );

  // Child overriding both winRules (ordinary ways) and gridEffects (ordinary cascade limit 4) resolves.
  const validChildOverride = {
    ...badChildOverride,
    modes: [
      validDraft.modes[0],
      {
        ...badChildOverride.modes[1],
        gridEffects: {
          repeat: "cascade",
          limit: 4,
          refill: [
            ["A", 1],
            ["X", 1],
          ],
          actions: [],
        },
      },
    ],
  };
  const resolvedOverride = await resolveLines(
    JSON.stringify(validChildOverride),
  );
  expect(resolvedOverride.mathHash).not.toBe(resolvedInherited.mathHash);

  // Reverting the child overrides restores the exact inherited mathHash.
  const revertedDraft = {
    ...validDraft,
    modes: [...validDraft.modes, { id: "bonus", parent: "base" }],
    features: childFeatures,
  };
  const resolvedReverted = await resolveLines(JSON.stringify(revertedDraft));
  expect(resolvedReverted.mathHash).toBe(resolvedInherited.mathHash);
});
