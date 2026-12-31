import {
  checkRecordedRound,
  type RecordedRound,
} from "mechanaria-engine-core/wire";
import { describe, expect, it } from "vitest";
import { makeLossFrom, scaleRound } from "./scale-round.ts";

const candidate = (id: string, amount: string) => ({
  id,
  ruleId: "r1",
  lineId: "l1",
  symbolId: "s1",
  positions: [[0, 0]] as [number, number][],
  base: amount,
  bonuses: [],
  multiplier: "1000000",
  amount,
  disposition: "accepted" as const,
});

const baseRound = (
  total: string,
  events: RecordedRound["events"],
): RecordedRound => ({
  version: 1,
  streamVersion: 1,
  evaluatorVersion: 4,
  snapshotId: "a".repeat(64),
  seed: Array.from({ length: 32 }, (_, i) => i),
  wager: "1000000",
  rules: { cap: null, stepLimit: 100 },
  total,
  events,
});

describe("scaleRound", () => {
  it("keeps single-winning-spin output identical digit for digit", () => {
    const single = baseRound("3000000", [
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
        payload: { kind: "spin-started" },
      },
      {
        sequence: 2,
        modePath: ["base"],
        delta: "0",
        runningTotal: "0",
        payload: {
          kind: "win-rules-evaluated",
          candidates: [candidate("a1", "1000000"), candidate("a2", "2000000")],
        },
      },
      {
        sequence: 3,
        modePath: ["base"],
        delta: "1000000",
        runningTotal: "1000000",
        payload: { kind: "award-applied", id: "a1", requested: "1000000" },
      },
      {
        sequence: 4,
        modePath: ["base"],
        delta: "2000000",
        runningTotal: "3000000",
        payload: { kind: "award-applied", id: "a2", requested: "2000000" },
      },
      {
        sequence: 5,
        modePath: ["base"],
        delta: "0",
        runningTotal: "3000000",
        payload: { kind: "round-completed", reason: "finished" },
      },
    ]);

    const scaled = scaleRound(single, 6_000_000n, 100n);
    expect(scaled).toEqual({
      ...single,
      total: "6000000",
      events: [
        single.events[0]!,
        single.events[1]!,
        {
          ...single.events[2]!,
          payload: {
            kind: "win-rules-evaluated",
            candidates: [
              candidate("a1", "2000000"),
              candidate("a2", "4000000"),
            ],
          },
        },
        {
          ...single.events[3]!,
          delta: "2000000",
          runningTotal: "2000000",
          payload: { kind: "award-applied", id: "a1", requested: "2000000" },
        },
        {
          ...single.events[4]!,
          delta: "4000000",
          runningTotal: "6000000",
          payload: { kind: "award-applied", id: "a2", requested: "4000000" },
        },
        {
          ...single.events[5]!,
          runningTotal: "6000000",
        },
      ],
    });
  });

  it("scales a multi-spin round whose spins win differently", () => {
    const round = baseRound("4000000", [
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
        payload: { kind: "spin-started" },
      },
      {
        sequence: 2,
        modePath: ["base"],
        delta: "0",
        runningTotal: "0",
        payload: {
          kind: "win-rules-evaluated",
          candidates: [candidate("a1", "1000000")],
        },
      },
      {
        sequence: 3,
        modePath: ["base"],
        delta: "1000000",
        runningTotal: "1000000",
        payload: { kind: "award-applied", id: "a1", requested: "1000000" },
      },
      {
        sequence: 4,
        modePath: ["base"],
        delta: "0",
        runningTotal: "1000000",
        payload: { kind: "spin-started" },
      },
      {
        sequence: 5,
        modePath: ["base"],
        delta: "0",
        runningTotal: "1000000",
        payload: {
          kind: "win-rules-evaluated",
          candidates: [candidate("a2", "3000000")],
        },
      },
      {
        sequence: 6,
        modePath: ["base"],
        delta: "3000000",
        runningTotal: "4000000",
        payload: { kind: "award-applied", id: "a2", requested: "3000000" },
      },
      {
        sequence: 7,
        modePath: ["base"],
        delta: "0",
        runningTotal: "4000000",
        payload: { kind: "round-completed", reason: "finished" },
      },
    ]);

    const scaled = scaleRound(round, 8_000_000n, 100n);
    expect(checkRecordedRound(scaled).ok).toBe(true);
    expect(scaled.total).toBe("8000000");
    expect(scaled.events.map((e) => e.runningTotal)).toEqual([
      "0",
      "0",
      "0",
      "2000000",
      "2000000",
      "2000000",
      "8000000",
      "8000000",
    ]);
  });

  it("scales a multi-spin round with a losing spin between two winning ones", () => {
    const round = baseRound("3000000", [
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
        payload: { kind: "spin-started" },
      },
      {
        sequence: 2,
        modePath: ["base"],
        delta: "0",
        runningTotal: "0",
        payload: {
          kind: "win-rules-evaluated",
          candidates: [candidate("a1", "1000000")],
        },
      },
      {
        sequence: 3,
        modePath: ["base"],
        delta: "1000000",
        runningTotal: "1000000",
        payload: { kind: "award-applied", id: "a1", requested: "1000000" },
      },
      {
        sequence: 4,
        modePath: ["base"],
        delta: "0",
        runningTotal: "1000000",
        payload: { kind: "spin-started" },
      },
      {
        sequence: 5,
        modePath: ["base"],
        delta: "0",
        runningTotal: "1000000",
        payload: { kind: "win-rules-evaluated", candidates: [] },
      },
      {
        sequence: 6,
        modePath: ["base"],
        delta: "0",
        runningTotal: "1000000",
        payload: { kind: "spin-started" },
      },
      {
        sequence: 7,
        modePath: ["base"],
        delta: "0",
        runningTotal: "1000000",
        payload: {
          kind: "win-rules-evaluated",
          candidates: [candidate("a2", "2000000")],
        },
      },
      {
        sequence: 8,
        modePath: ["base"],
        delta: "2000000",
        runningTotal: "3000000",
        payload: { kind: "award-applied", id: "a2", requested: "2000000" },
      },
      {
        sequence: 9,
        modePath: ["base"],
        delta: "0",
        runningTotal: "3000000",
        payload: { kind: "round-completed", reason: "finished" },
      },
    ]);

    const scaled = scaleRound(round, 9_000_000n, 100n);
    expect(checkRecordedRound(scaled).ok).toBe(true);
    expect(scaled.total).toBe("9000000");
    expect(scaled.events.map((e) => e.runningTotal)).toEqual([
      "0",
      "0",
      "0",
      "3000000",
      "3000000",
      "3000000",
      "3000000",
      "3000000",
      "9000000",
      "9000000",
    ]);
  });

  it("pairs awards with their wins when awards arrive in a different order, keeping event order", () => {
    const round = baseRound("3000000", [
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
        payload: { kind: "spin-started" },
      },
      {
        sequence: 2,
        modePath: ["base"],
        delta: "0",
        runningTotal: "0",
        payload: {
          kind: "win-rules-evaluated",
          candidates: [candidate("a1", "1000000"), candidate("a2", "2000000")],
        },
      },
      {
        sequence: 3,
        modePath: ["base"],
        delta: "2000000",
        runningTotal: "2000000",
        payload: { kind: "award-applied", id: "a2", requested: "2000000" },
      },
      {
        sequence: 4,
        modePath: ["base"],
        delta: "1000000",
        runningTotal: "3000000",
        payload: { kind: "award-applied", id: "a1", requested: "1000000" },
      },
      {
        sequence: 5,
        modePath: ["base"],
        delta: "0",
        runningTotal: "3000000",
        payload: { kind: "round-completed", reason: "finished" },
      },
    ]);

    const scaled = scaleRound(round, 6_000_000n, 100n);
    expect(checkRecordedRound(scaled).ok).toBe(true);
    expect(scaled.events[3]).toMatchObject({
      delta: "4000000",
      runningTotal: "4000000",
      payload: { kind: "award-applied", id: "a2", requested: "4000000" },
    });
    expect(scaled.events[4]).toMatchObject({
      delta: "2000000",
      runningTotal: "6000000",
      payload: { kind: "award-applied", id: "a1", requested: "2000000" },
    });
  });

  it("refuses a round where a cap left a win partly unpaid", () => {
    const capped: RecordedRound = {
      ...baseRound("1500000", [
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
          payload: { kind: "spin-started" },
        },
        {
          sequence: 2,
          modePath: ["base"],
          delta: "0",
          runningTotal: "0",
          payload: {
            kind: "win-rules-evaluated",
            candidates: [candidate("a1", "2000000")],
          },
        },
        {
          sequence: 3,
          modePath: ["base"],
          delta: "1500000",
          runningTotal: "1500000",
          payload: { kind: "award-applied", id: "a1", requested: "2000000" },
        },
        {
          sequence: 4,
          modePath: ["base"],
          delta: "0",
          runningTotal: "1500000",
          payload: { kind: "round-completed", reason: "hard-cap" },
        },
      ]),
      rules: { cap: "1500000", stepLimit: 100 },
    };

    expect(() => scaleRound(capped, 3_000_000n, 100n)).toThrow(
      /Cannot scale a round where a cap left a win partly or wholly unpaid/,
    );
  });

  it("refuses a round where a cap left a win wholly unpaid", () => {
    const capped: RecordedRound = {
      ...baseRound("1000000", [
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
          payload: { kind: "spin-started" },
        },
        {
          sequence: 2,
          modePath: ["base"],
          delta: "0",
          runningTotal: "0",
          payload: {
            kind: "win-rules-evaluated",
            candidates: [
              candidate("a1", "1000000"),
              candidate("a2", "1000000"),
            ],
          },
        },
        {
          sequence: 3,
          modePath: ["base"],
          delta: "1000000",
          runningTotal: "1000000",
          payload: { kind: "award-applied", id: "a1", requested: "1000000" },
        },
        {
          sequence: 4,
          modePath: ["base"],
          delta: "0",
          runningTotal: "1000000",
          payload: { kind: "round-completed", reason: "hard-cap" },
        },
      ]),
      rules: { cap: "1000000", stepLimit: 100 },
    };

    expect(() => scaleRound(capped, 3_000_000n, 100n)).toThrow(
      /Cannot scale a round where a cap left a win partly or wholly unpaid/,
    );
  });

  it("turns a cascade win into a loss with no falls", () => {
    const cascadeWin: RecordedRound = {
      ...baseRound("1000000", []),
      evaluatorVersion: 8,
      dimensions: { reels: 3, rows: 2 },
      events: [
        {
          sequence: 0,
          modePath: ["base"],
          delta: "0",
          runningTotal: "0",
          payload: { kind: "round-started", dimensions: { reels: 3, rows: 2 } },
        },
        {
          sequence: 1,
          modePath: ["base"],
          delta: "0",
          runningTotal: "0",
          payload: {
            kind: "grid-revealed",
            stops: [0, 0, 0],
            columns: [
              ["b", "a"],
              ["c", "a"],
              ["d", "a"],
            ],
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
                ...candidate("w0", "1000000"),
                positions: [
                  [0, 1],
                  [1, 1],
                  [2, 1],
                ],
              },
            ],
          },
        },
        {
          sequence: 3,
          modePath: ["base"],
          delta: "1000000",
          runningTotal: "1000000",
          payload: { kind: "award-applied", id: "w0", requested: "1000000" },
        },
        {
          sequence: 4,
          modePath: ["base"],
          delta: "0",
          runningTotal: "1000000",
          payload: { kind: "drawn", id: "r0", bound: 2, value: 0, rejected: 0 },
        },
        {
          sequence: 5,
          modePath: ["base"],
          delta: "0",
          runningTotal: "1000000",
          payload: { kind: "drawn", id: "r1", bound: 2, value: 0, rejected: 0 },
        },
        {
          sequence: 6,
          modePath: ["base"],
          delta: "0",
          runningTotal: "1000000",
          payload: { kind: "drawn", id: "r2", bound: 2, value: 0, rejected: 0 },
        },
        {
          sequence: 7,
          modePath: ["base"],
          delta: "0",
          runningTotal: "1000000",
          payload: {
            kind: "grid-transformed",
            action: "cascade",
            operation: "cascade",
            before: [
              ["b", "a"],
              ["c", "a"],
              ["d", "a"],
            ],
            after: [
              ["a", "b"],
              ["b", "c"],
              ["c", "d"],
            ],
            positions: [
              [0, 0],
              [0, 1],
              [1, 0],
              [1, 1],
              [2, 0],
              [2, 1],
            ],
            held: [],
            drawSequences: [4, 5, 6],
            collected: "0",
          },
        },
        {
          sequence: 8,
          modePath: ["base"],
          delta: "0",
          runningTotal: "1000000",
          payload: { kind: "win-rules-evaluated", candidates: [] },
        },
        {
          sequence: 9,
          modePath: ["base"],
          delta: "0",
          runningTotal: "1000000",
          payload: { kind: "round-completed", reason: "finished" },
        },
      ],
    };

    const loss = makeLossFrom(cascadeWin);
    expect(loss.total).toBe("0");
    expect(loss.events.map((e) => e.payload.kind)).toEqual([
      "round-started",
      "grid-revealed",
      "win-rules-evaluated",
      "round-completed",
    ]);
  });

  it("keeps shares non-negative when targetTotal is smaller than candidates * unit", () => {
    const round = {
      ...baseRound("2000", [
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
          payload: { kind: "spin-started" },
        },
        {
          sequence: 2,
          modePath: ["base"],
          delta: "0",
          runningTotal: "0",
          payload: {
            kind: "win-rules-evaluated",
            candidates: [candidate("a1", "1000"), candidate("a2", "1000")],
          },
        },
        {
          sequence: 3,
          modePath: ["base"],
          delta: "1000",
          runningTotal: "1000",
          payload: { kind: "award-applied", id: "a1", requested: "1000" },
        },
        {
          sequence: 4,
          modePath: ["base"],
          delta: "1000",
          runningTotal: "2000",
          payload: { kind: "award-applied", id: "a2", requested: "1000" },
        },
        {
          sequence: 5,
          modePath: ["base"],
          delta: "0",
          runningTotal: "2000",
          payload: { kind: "round-completed", reason: "finished" },
        },
      ]),
      wager: "1000",
    };

    const scaled = scaleRound(round, 5n, 100n);
    const awards = scaled.events
      .filter((e) => e.payload.kind === "award-applied")
      .map((e) => BigInt(e.delta));
    expect(awards.every((a) => a >= 0n)).toBe(true);
    expect(awards.reduce((sum, a) => sum + a, 0n)).toBe(5n);
  });
});
