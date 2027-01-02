import { verifyArchive } from "@emotiona/consumer";
import { describe, expect, it } from "vitest";
import conversionGoldenBase64 from "../../../../../libs/emotiona/export/tests/fixtures/run-v8-symbol-conversion.tar?base64";
import markerGoldenBase64 from "../../../../../libs/emotiona/export/tests/fixtures/run-v8-marker-collect.tar?base64";
import { readPlayback } from "../round-player/source";
import { decodeLinesDraft } from "../model/lines-draft";
import { orchardLines } from "../model/lines-starter";
import { orchardFreeSpins } from "../model/orchard-free-spins";
import { buildPlaytestChoreography } from "./choreography";
import type { PlaytestRound } from "./client";

const SNAPSHOT_ID = "a".repeat(64);
const SEED_BYTES = Array.from({ length: 32 }, (_, idx) => (idx + 7) & 0xff);
const SEED_TAG = SEED_BYTES.slice(0, 4)
  .map((b) => b.toString(16).padStart(2, "0"))
  .join("");

function makeComposedRound(
  wager: bigint,
  total: bigint,
  events: readonly Record<string, unknown>[],
  featureEntries: number,
  cap = 5_000_000_000n,
): PlaytestRound {
  const playback = readPlayback({
    kind: "natural",
    protocol: "seeded-v1",
    round: {
      version: 1,
      streamVersion: 1,
      evaluatorVersion: 8,
      dimensions: { reels: 5, rows: 3 },
      snapshotId: SNAPSHOT_ID,
      seed: SEED_BYTES,
      wager: wager.toString(),
      rules: { cap: cap.toString(), stepLimit: 16384 },
      total: total.toString(),
      events,
    },
  });
  return {
    index: 0,
    seedTag: SEED_TAG,
    payout: total,
    wagerMicros: playback.wager,
    ...(playback.wagerMode !== undefined
      ? { wagerMode: playback.wagerMode }
      : {}),
    featureEntries,
    snapshotId: SNAPSHOT_ID,
    seed: SEED_BYTES,
    playback,
  };
}

describe("buildPlaytestChoreography alternate wager modes", () => {
  const draft = decodeLinesDraft(orchardFreeSpins);

  it("builds direct-entry Free Spins choreography for BuyBonus without invented scatter triggers", () => {
    const buyWager = 100_000_000n;
    const total = 145_000_000n;
    const grid = [
      ["cherry", "lemon", "plum"],
      ["cherry", "bell", "plum"],
      ["cherry", "lemon", "star"],
      ["lemon", "plum", "bell"],
      ["bell", "cherry", "lemon"],
    ];
    const round = makeComposedRound(
      buyWager,
      total,
      [
        {
          sequence: 0,
          modePath: ["base"],
          delta: "0",
          runningTotal: "0",
          payload: {
            kind: "round-started",
            dimensions: { reels: 5, rows: 3 },
            wagerMode: {
              kind: "buy-bonus",
              id: "buy-free-spins",
              cost: buyWager.toString(),
              featureModeId: "free-spins",
            },
          },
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
          payload: { kind: "spin-started" },
        },
        {
          sequence: 4,
          modePath: ["base", "free-spins"],
          delta: "0",
          runningTotal: "0",
          payload: {
            kind: "grid-revealed",
            stops: [0, 1, 2, 3, 4],
            columns: grid,
          },
        },
        {
          sequence: 5,
          modePath: ["base", "free-spins"],
          delta: total.toString(),
          runningTotal: total.toString(),
          payload: {
            kind: "award-applied",
            id: "middle",
            requested: total.toString(),
          },
        },
        {
          sequence: 6,
          modePath: ["base", "free-spins"],
          delta: "0",
          runningTotal: total.toString(),
          payload: { kind: "feature-exited" },
        },
        {
          sequence: 7,
          modePath: ["base"],
          delta: "0",
          runningTotal: total.toString(),
          payload: { kind: "round-completed", reason: "finished" },
        },
      ],
      1,
    );

    const choreo = buildPlaytestChoreography(round, draft);
    expect(choreo.isDirectBuyBonus).toBe(true);
    expect(choreo.baseIsTrigger).toBe(false);
    expect(choreo.nearMiss).toBe(false);
    expect(choreo.steps.length).toBe(1);
    expect(choreo.steps[0]?.featureEntryBanner?.badge).toContain(
      "Buy Free Spins · 100×",
    );
    expect(choreo.steps[0]?.featureEntryBanner?.title).toContain(
      "Direct entry",
    );
    expect(choreo.settledSub).toContain("Buy Free Spins · 100×");
    expect(choreo.settledSub).toContain("1.45× cost");
    expect(choreo.settledChips.some((c) => /Scatter/u.test(c.text))).toBe(
      false,
    );
  });

  it("handles zero-reveal carry-lock ResetEarlyExit BuyBonus Hold & Spin rounds by rendering the carry-lock grid", () => {
    const buyWager = 80_000_000n;
    const coinVal = 20_000_000n;
    const fullGridBonus = 50_000_000n;
    const total = coinVal * 4n + fullGridBonus; // 130× base
    const carryGrid = [
      ["star", "star"],
      ["star", "star"],
    ];
    const empty2x2 = [
      [null, null],
      [null, null],
    ];
    const lockedValues: [[number, number], string][] = [
      [[0, 0], coinVal.toString()],
      [[0, 1], coinVal.toString()],
      [[1, 0], coinVal.toString()],
      [[1, 1], coinVal.toString()],
    ];
    const playback = readPlayback({
      kind: "natural",
      protocol: "seeded-v1",
      round: {
        version: 1,
        streamVersion: 1,
        evaluatorVersion: 8,
        dimensions: { reels: 2, rows: 2 },
        snapshotId: SNAPSHOT_ID,
        seed: SEED_BYTES,
        wager: buyWager.toString(),
        rules: { cap: "5000000000", stepLimit: 16384 },
        total: total.toString(),
        events: [
          {
            sequence: 0,
            modePath: ["base"],
            delta: "0",
            runningTotal: "0",
            payload: {
              kind: "round-started",
              dimensions: { reels: 2, rows: 2 },
              wagerMode: {
                kind: "buy-bonus",
                id: "buy-hold-spin",
                cost: buyWager.toString(),
                featureModeId: "hold-spin",
              },
            },
          },
          {
            sequence: 1,
            modePath: ["base", "hold-spin"],
            delta: "0",
            runningTotal: "0",
            payload: { kind: "feature-entered" },
          },
          {
            sequence: 2,
            modePath: ["base", "hold-spin"],
            delta: "0",
            runningTotal: "0",
            payload: {
              kind: "variable-set",
              scope: "feature",
              id: "counter-mode",
              previous: null,
              value: { type: "text", value: "reset" },
            },
          },
          {
            sequence: 3,
            modePath: ["base", "hold-spin"],
            delta: "0",
            runningTotal: "0",
            payload: {
              kind: "variable-set",
              scope: "feature",
              id: "spins-remaining",
              previous: null,
              value: { type: "counter", value: 3 },
            },
          },
          {
            sequence: 4,
            modePath: ["base", "hold-spin"],
            delta: "0",
            runningTotal: "0",
            payload: {
              kind: "grid-transformed",
              action: "carry-lock",
              operation: "carry-lock",
              positions: [
                [0, 0],
                [0, 1],
                [1, 0],
                [1, 1],
              ],
              before: empty2x2,
              after: carryGrid,
              held: [
                [0, 0],
                [0, 1],
                [1, 0],
                [1, 1],
              ],
              heldCells: [
                { position: [0, 0], scope: "feature" },
                { position: [0, 1], scope: "feature" },
                { position: [1, 0], scope: "feature" },
                { position: [1, 1], scope: "feature" },
              ],
              lockedValues,
              collected: "0",
              drawSequences: [],
            },
          },
          {
            sequence: 5,
            modePath: ["base", "hold-spin"],
            delta: fullGridBonus.toString(),
            runningTotal: fullGridBonus.toString(),
            payload: {
              kind: "award-applied",
              id: "feat-1-full-grid",
              requested: fullGridBonus.toString(),
            },
          },
          {
            sequence: 6,
            modePath: ["base", "hold-spin"],
            delta: coinVal.toString(),
            runningTotal: (fullGridBonus + coinVal).toString(),
            payload: {
              kind: "award-applied",
              id: "feat-1-lock-0-0",
              requested: coinVal.toString(),
            },
          },
          {
            sequence: 7,
            modePath: ["base", "hold-spin"],
            delta: coinVal.toString(),
            runningTotal: (fullGridBonus + coinVal * 2n).toString(),
            payload: {
              kind: "award-applied",
              id: "feat-1-lock-0-1",
              requested: coinVal.toString(),
            },
          },
          {
            sequence: 8,
            modePath: ["base", "hold-spin"],
            delta: coinVal.toString(),
            runningTotal: (fullGridBonus + coinVal * 3n).toString(),
            payload: {
              kind: "award-applied",
              id: "feat-1-lock-1-0",
              requested: coinVal.toString(),
            },
          },
          {
            sequence: 9,
            modePath: ["base", "hold-spin"],
            delta: coinVal.toString(),
            runningTotal: total.toString(),
            payload: {
              kind: "award-applied",
              id: "feat-1-lock-1-1",
              requested: coinVal.toString(),
            },
          },
          {
            sequence: 10,
            modePath: ["base", "hold-spin"],
            delta: "0",
            runningTotal: total.toString(),
            payload: { kind: "feature-exited" },
          },
          {
            sequence: 11,
            modePath: ["base"],
            delta: "0",
            runningTotal: total.toString(),
            payload: { kind: "round-completed", reason: "finished" },
          },
        ],
      },
    });
    const round: PlaytestRound = {
      index: 0,
      seedTag: SEED_TAG,
      payout: total,
      wagerMicros: playback.wager,
      ...(playback.wagerMode !== undefined
        ? { wagerMode: playback.wagerMode }
        : {}),
      featureEntries: 1,
      snapshotId: SNAPSHOT_ID,
      seed: SEED_BYTES,
      playback,
    };

    const choreo = buildPlaytestChoreography(round, draft);
    expect(choreo.isDirectBuyBonus).toBe(true);
    expect(choreo.hasHoldSpin).toBe(true);
    expect(choreo.holdSpinCount).toBe(0);
    // Must render the carry-lock grid, NOT the 5×3 preview grid!
    expect(choreo.baseGrid).toEqual(carryGrid);
    expect(choreo.settledGrid).toEqual(carryGrid);
    expect(choreo.steps.length).toBe(2); // carry-lock step + settlement step
    expect(choreo.steps[0]?.featureEntryBanner?.badge).toContain(
      "Buy Hold & Spin · 80×",
    );
    expect(choreo.fullGridBonusAmount).toBe(fullGridBonus);
    expect(choreo.deferredCoinsCount).toBe(4);
    expect(choreo.settledSub).toContain("Buy Hold & Spin · 80×");
    expect(choreo.settledSub).toContain("Full-grid bonus!");
    expect(
      choreo.settledChips.some((c) => /Full-grid instant settle/u.test(c.text)),
    ).toBe(true);
  });

  it("classifies Ante Bet base-spin payouts against the 1.25× wager cost", () => {
    const anteWager = 1_250_000n;
    const partialPayout = 1_000_000n; // 1× payout on 1.25× Ante Bet => partial return!
    const grid = [
      ["cherry", "lemon", "plum"],
      ["cherry", "bell", "plum"],
      ["cherry", "lemon", "bell"],
      ["lemon", "plum", "bell"],
      ["bell", "cherry", "lemon"],
    ];
    const round = makeComposedRound(
      anteWager,
      partialPayout,
      [
        {
          sequence: 0,
          modePath: ["ante-bet"],
          delta: "0",
          runningTotal: "0",
          payload: {
            kind: "round-started",
            dimensions: { reels: 5, rows: 3 },
            wagerMode: {
              kind: "ante-bet",
              id: "ante-bet",
              cost: anteWager.toString(),
            },
          },
        },
        {
          sequence: 1,
          modePath: ["ante-bet"],
          delta: "0",
          runningTotal: "0",
          payload: { kind: "spin-started" },
        },
        {
          sequence: 2,
          modePath: ["ante-bet"],
          delta: "0",
          runningTotal: "0",
          payload: {
            kind: "grid-revealed",
            stops: [0, 0, 0, 0, 0],
            columns: grid,
          },
        },
        {
          sequence: 3,
          modePath: ["ante-bet"],
          delta: partialPayout.toString(),
          runningTotal: partialPayout.toString(),
          payload: {
            kind: "award-applied",
            id: "middle",
            requested: partialPayout.toString(),
          },
        },
        {
          sequence: 4,
          modePath: ["ante-bet"],
          delta: "0",
          runningTotal: partialPayout.toString(),
          payload: { kind: "round-completed", reason: "finished" },
        },
      ],
      0,
    );

    const choreo = buildPlaytestChoreography(round, draft);
    expect(choreo.isDirectBuyBonus).toBe(false);
    expect(choreo.settledSub).toBe("Partial return · 0.8× cost");
    expect(choreo.settledChips.some((c) => c.text === "Ante Bet · 1.25×")).toBe(
      true,
    );
  });
});

describe("buildPlaytestChoreography at the hard cap", () => {
  it("shows only the credits applied, keeping every accepted win highlighted", () => {
    const candidate = (
      id: string,
      symbolId: string,
      row: number,
      amount: string,
    ) => ({
      id,
      ruleId: id,
      lineId: null,
      symbolId,
      positions: [
        [0, row],
        [1, row],
        [2, row],
      ],
      base: amount,
      bonuses: [],
      multiplier: "1",
      amount,
      disposition: "accepted",
    });
    const event = (
      sequence: number,
      runningTotal: bigint,
      payload: Record<string, unknown>,
      delta = 0n,
    ) => ({
      sequence,
      modePath: ["base"],
      delta: delta.toString(),
      runningTotal: runningTotal.toString(),
      payload,
    });
    const applied = 7_000_000n;
    const round = makeComposedRound(
      1_000_000n,
      applied,
      [
        event(0, 0n, {
          kind: "round-started",
          dimensions: { reels: 5, rows: 3 },
        }),
        event(1, 0n, { kind: "spin-started" }),
        event(2, 0n, {
          kind: "grid-revealed",
          stops: [0, 0, 0, 0, 0],
          columns: Array.from({ length: 5 }, () => ["cherry", "bell", "plum"]),
        }),
        event(3, 0n, {
          kind: "win-rules-evaluated",
          candidates: [
            candidate("a", "cherry", 0, "7000000"),
            candidate("b", "bell", 1, "11000000"),
          ],
        }),
        event(
          4,
          applied,
          { kind: "award-applied", id: "a", requested: "7000000" },
          applied,
        ),
        event(5, applied, { kind: "round-completed", reason: "hard-cap" }),
      ],
      0,
      applied,
    );

    const choreo = buildPlaytestChoreography(
      round,
      decodeLinesDraft(orchardFreeSpins),
    );
    const text = JSON.stringify(choreo, (_, value: unknown) =>
      value instanceof Set
        ? [...value]
        : typeof value === "bigint"
          ? value.toString()
          : value,
    );
    expect(text).toContain("+7");
    expect(text).not.toContain("+11");
    // The unpaid candidate is still evidence of what was accepted.
    expect(text).toContain('"0,1"');
    expect(text).toContain('"2,1"');
  });
});

describe("buildPlaytestChoreography cascade multipliers", () => {
  const draft = decodeLinesDraft(orchardFreeSpins);
  const grid = [
    ["cherry", "lemon", "bell"],
    ["cherry", "bell", "lemon"],
    ["cherry", "lemon", "star"],
    ["lemon", "bell", "seven"],
    ["bell", "cherry", "lemon"],
  ];
  const win = (id: string) => ({
    kind: "win-rules-evaluated",
    candidates: [
      {
        amount: "10000000",
        base: "10000000",
        bonuses: [],
        disposition: "accepted",
        id,
        lineId: null,
        multiplier: "1",
        positions: [
          [0, 0],
          [1, 0],
          [2, 0],
        ],
        ruleId: "pay-cherry",
        symbolId: "cherry",
        ways: 1,
      },
    ],
  });
  const step = (previous: number | null, value: number) => ({
    kind: "variable-set",
    scope: "spin",
    id: "cascade-multiplier",
    previous: previous === null ? null : { type: "counter", value: previous },
    value: { type: "counter", value },
  });

  it("names the step that multiplies each winning grid", () => {
    const events = [
      [0n, { kind: "round-started", dimensions: { reels: 5, rows: 3 } }],
      [0n, { kind: "spin-started" }],
      [0n, { kind: "grid-revealed", stops: [0, 0, 0, 0, 0], columns: grid }],
      [0n, win("first")],
      [0n, step(null, 1)],
      [
        10_000_000n,
        { kind: "award-applied", id: "first", requested: "10000000" },
      ],
      [
        0n,
        {
          kind: "grid-transformed",
          action: "cascade",
          operation: "cascade",
          before: grid,
          after: grid,
          positions: [],
          held: [],
          collected: "0",
          drawSequences: [],
        },
      ],
      [0n, win("second")],
      [0n, step(1, 2)],
      [
        20_000_000n,
        { kind: "award-applied", id: "second", requested: "20000000" },
      ],
      [0n, { kind: "round-completed", reason: "finished" }],
    ] as const;
    let total = 0n;
    const round = makeComposedRound(
      1_000_000n,
      30_000_000n,
      events.map(([delta, payload], sequence) => {
        total += delta;
        return {
          sequence,
          modePath: ["base"],
          delta: delta.toString(),
          runningTotal: total.toString(),
          payload,
        };
      }),
      0,
    );

    const choreo = buildPlaytestChoreography(round, draft);
    expect(choreo.settledChips.map(({ text }) => text)).toContain(
      "Cascade multiplier ×2",
    );
    expect(choreo.steps[0]?.motion?.cascade?.wins.cascadeMultiplier).toBe(1);
    expect(choreo.steps[0]?.chips[0]?.text).toBe("Cascade multiplier ×2");
    expect(choreo.steps[0]?.chips[1]?.text).toContain("+20");
  });
});

describe("marker collect playback", () => {
  it("names each scaled collection of the Rust round with its marker count", () => {
    const bytes = Uint8Array.from(atob(markerGoldenBase64), (c) =>
      c.charCodeAt(0),
    );
    const result = verifyArchive(bytes);
    if (!result.ok || result.archive.kind !== "run-package")
      throw new Error("expected a verified package");
    const source = result.archive.rounds.find(
      (entry) => entry["total"] === "20000000",
    );
    const playback = readPlayback({
      kind: "natural",
      protocol: "seeded-v1",
      round: source,
    });
    const choreography = buildPlaytestChoreography(
      {
        index: 0,
        seedTag: SEED_TAG,
        payout: 20_000_000n,
        wagerMicros: 1_000_000n,
        snapshotId: SNAPSHOT_ID,
        seed: SEED_BYTES,
        playback,
        featureEntries: 0,
      },
      decodeLinesDraft(orchardLines),
      (amount) => amount.toString(),
    );
    const chips = choreography.steps.flatMap((step) =>
      step.chips.map((chip) => chip.text),
    );
    expect(chips).toEqual(
      expect.arrayContaining([
        "Collect ×2 markers · +4000000",
        "Collect ×2 markers · +6000000",
        "Collect ×2 markers · +10000000",
      ]),
    );
  });
});

describe("symbol conversion playback", () => {
  const draft = decodeLinesDraft({
    ...orchardFreeSpins,
    freeSpins: {
      ...orchardFreeSpins.freeSpins!,
      entryThreshold: 5,
      conversion: {
        sources: orchardFreeSpins.symbols
          .filter(({ id }) => id !== orchardFreeSpins.freeSpins!.symbolId)
          .slice(0, 4)
          .map(({ id }) => id),
        destination: orchardFreeSpins.symbols
          .filter(({ id }) => id !== orchardFreeSpins.freeSpins!.symbolId)
          .at(4)!.id,
      },
    },
  });

  function goldenRound(): PlaytestRound {
    const bytes = Uint8Array.from(atob(conversionGoldenBase64), (c) =>
      c.charCodeAt(0),
    );
    const result = verifyArchive(bytes);
    if (!result.ok || result.archive.kind !== "run-package")
      throw new Error("expected a verified package");
    const playback = readPlayback({
      kind: "natural",
      protocol: "seeded-v1",
      round: result.archive.rounds[0],
    });
    return {
      index: 0,
      seedTag: SEED_TAG,
      payout: 10_000_000n,
      wagerMicros: 1_000_000n,
      snapshotId: SNAPSHOT_ID,
      seed: SEED_BYTES,
      playback,
      featureEntries: 1,
    };
  }

  it("keeps the conversion kind on its Free Spins", () => {
    const { steps } = buildPlaytestChoreography(goldenRound(), draft);
    expect(steps.map(({ featureKind }) => featureKind)).toContain(
      "symbol-conversion",
    );
  });

  it("calls two markers a near miss whatever the additive threshold was", () => {
    const marker = draft.freeSpins!.symbolId;
    const other = draft.freeSpins!.conversion!.destination;
    const columns = [marker, marker, other, other, other].map((symbol) => [
      symbol,
      other,
      other,
    ]);
    const event = (sequence: number, payload: Record<string, unknown>) => ({
      sequence,
      modePath: ["base"],
      delta: "0",
      runningTotal: "0",
      payload,
    });
    const round = makeComposedRound(
      1_000_000n,
      0n,
      [
        event(0, {
          kind: "round-started",
          dimensions: { reels: 5, rows: 3 },
        }),
        event(1, { kind: "spin-started" }),
        event(2, { kind: "grid-revealed", stops: [0, 0, 0, 0, 0], columns }),
        event(3, { kind: "round-completed", reason: "finished" }),
      ],
      0,
    );
    const choreography = buildPlaytestChoreography(round, draft);
    expect(choreography.nearMiss).toBe(true);
  });
});
