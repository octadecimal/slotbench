import { describe, expect, it } from "vitest";
import { resolveLines, resolveLinesMath } from "./resolution";
import { readSeededRound } from "./seeded";
import { requiredEventCapabilitiesForDefinition } from "../export/client";
import {
  applyRoundCounterConfig,
  disableRoundCounter,
  enableRoundCounter,
} from "../editor/grid-effects-editor";
import {
  decodeLinesDraft,
  linesAuthoringJson,
  symbolRemovalBlocker,
} from "../model/lines-draft";
import { orchardLines } from "../model/lines-starter";
import { exportDefinition, previewDefinition } from "../library/imports";

function sampleCounterAuthoring(overrides?: {
  strips?: string[][];
  awards?: {
    symbolId: string;
    count: number;
    amount: string[];
    quantize: string;
  }[];
  features?: unknown[];
  repeat?: string;
  limit?: number;
  actions?: unknown[];
}) {
  return JSON.stringify({
    version: 1,
    evaluatorVersion: 8,
    streamVersion: 1,
    id: "rc-studio-parity",
    modeId: "base",
    dimensions: { reels: 5, rows: 3 },
    winRules: {
      between: "sum",
      stack: "highest",
      wilds: [{ symbolId: "W", excludes: [], ownPay: true }],
      multipliers: [],
      rules: [
        {
          id: "lines",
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
        {
          id: "crossing-prize",
          kind: "scatter",
          direction: "left-to-right",
          minimum: 1,
          priority: 5,
          exclusive: false,
          overlap: true,
          within: "highest",
          symbols: ["W"],
          awards: [{ count: 1, amount: "2000000" }],
        },
      ],
    },
    gridEffects: {
      repeat: overrides?.repeat ?? "none",
      limit: overrides?.limit ?? 0,
      actions: overrides?.actions ?? [],
      roundCounter: {
        markerSymbolId: "M",
        wildSymbolId: "W",
        threshold: 7,
      },
    },
    modes: [
      {
        id: "base",
        symbols: ["A", "B", "M", "W"],
        strips: overrides?.strips ?? [
          ["M", "B", "B", "B"],
          ["M", "B", "B", "B"],
          ["A", "B"],
          ["B"],
          ["B"],
        ],
        lines: [{ id: "mid", rows: [1, 1, 1, 1, 1] }],
        awards: overrides?.awards ?? [
          { symbolId: "A", count: 3, amount: ["10"], quantize: "exact" },
        ],
      },
    ],
    features: overrides?.features ?? [],
  });
}

describe("Studio round-contract paid-round counter parity", () => {
  it("resolves valid round-counter draft with exact Rust mathHash and requiredEventCapabilities", async () => {
    const resolved = await resolveLines(sampleCounterAuthoring());
    // Must match Rust libs/emotiona/export/src/round_counter.rs sample_snapshot math_hash!
    expect(resolved.mathHash).toBe(
      "64d89469427813fb63d23036633123c96c1666c2ae76fc8448f1b5414ffd004c",
    );
    const parsed = JSON.parse(resolved.canonicalMath) as unknown[];
    expect(requiredEventCapabilitiesForDefinition(8, parsed)).toEqual([
      "scoped-variables",
      "grid-transformations",
      "round-counter",
    ]);
  });

  it("rejects wild on strips, wild line award, unreachable 7, repeats, and preserves legacy round-counter-mystery action ID", () => {
    // Wild on strip rejected
    expect(() =>
      resolveLinesMath(
        sampleCounterAuthoring({
          strips: [["M", "W"], ["B"], ["B"], ["B"], ["B"]],
        }),
      ),
    ).toThrow(/off the strips/i);

    // Wild own line award rejected
    expect(() =>
      resolveLinesMath(
        sampleCounterAuthoring({
          awards: [
            { symbolId: "W", count: 3, amount: ["10"], quantize: "exact" },
          ],
        }),
      ),
    ).toThrow(/wild symbol's own line awards/i);

    // Unreachable 7 (no marker anywhere) rejected
    expect(() =>
      resolveLinesMath(
        sampleCounterAuthoring({
          strips: [["B"], ["B"], ["B"], ["B"], ["B"]],
        }),
      ),
    ).toThrow(/unreachable/i);

    // Repeats rejected
    expect(() =>
      resolveLinesMath(
        sampleCounterAuthoring({
          repeat: "cascade",
          limit: 2,
        }),
      ),
    ).toThrow(/excludes repeats/i);

    // Legacy v8 no-counter game using action id "round-counter-mystery" remains valid!
    const legacyNoCounter = JSON.stringify({
      version: 1,
      evaluatorVersion: 8,
      streamVersion: 1,
      id: "legacy-id-preserved",
      modeId: "base",
      dimensions: { reels: 5, rows: 3 },
      winRules: {
        between: "sum",
        stack: "highest",
        wilds: [],
        multipliers: [],
        rules: [
          {
            id: "lines",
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
      },
      gridEffects: {
        repeat: "none",
        limit: 0,
        refill: [["A", 1]],
        actions: [
          {
            id: "round-counter-mystery",
            kind: "mystery",
            select: { kind: "symbol", id: "A" },
          },
        ],
      },
      modes: [
        {
          id: "base",
          symbols: ["A", "B"],
          strips: [["A", "B"], ["A"], ["A"], ["B"], ["B"]],
          lines: [{ id: "mid", rows: [1, 1, 1, 1, 1] }],
          awards: [
            { symbolId: "A", count: 3, amount: ["5"], quantize: "exact" },
          ],
        },
      ],
      features: [],
    });
    expect(() => resolveLinesMath(legacyNoCounter)).not.toThrow();
  });

  it("validates version 2 stateful seeded rounds and rejects tampered transitions", () => {
    const grid = [
      ["M", "B", "B"],
      ["M", "B", "B"],
      ["B", "B", "B"],
      ["B", "B", "B"],
      ["B", "B", "B"],
    ];
    const convertedGrid = [
      ["W", "B", "B"],
      ["W", "B", "B"],
      ["B", "B", "B"],
      ["B", "B", "B"],
      ["B", "B", "B"],
    ];
    const validV2 = {
      version: 2,
      streamVersion: 1,
      evaluatorVersion: 8,
      dimensions: { reels: 5, rows: 3 },
      snapshotId: "a".repeat(64),
      seed: new Array<number>(32).fill(1),
      wager: "1000000",
      rules: { stepLimit: 16384, cap: "12000000" },
      total: "2000000",
      roundCounter: { entry: 5, visible: 2, exit: 0, converted: true },
      events: [
        {
          sequence: 0,
          modePath: ["base"],
          delta: "0",
          runningTotal: "0",
          payload: {
            kind: "round-started",
            dimensions: { reels: 5, rows: 3 },
            entryCounter: 5,
          },
        },
        {
          sequence: 1,
          modePath: ["base"],
          delta: "0",
          runningTotal: "0",
          payload: {
            kind: "variable-set",
            scope: "round",
            id: "round-counter",
            previous: null,
            value: { type: "counter", value: 5 },
          },
        },
        {
          sequence: 2,
          modePath: ["base"],
          delta: "0",
          runningTotal: "0",
          payload: { kind: "spin-started" },
        },
        {
          sequence: 3,
          modePath: ["base"],
          delta: "0",
          runningTotal: "0",
          payload: {
            kind: "grid-revealed",
            stops: [0, 0, 0, 0, 0],
            columns: grid,
            heldCells: [],
            lockedValues: [],
          },
        },
        {
          sequence: 4,
          modePath: ["base"],
          delta: "0",
          runningTotal: "0",
          payload: {
            kind: "grid-transformed",
            action: "round-counter-mystery",
            operation: "mystery",
            before: grid,
            after: convertedGrid,
            positions: [
              [0, 0],
              [1, 0],
            ],
            held: [],
            heldCells: [],
            drawSequences: [],
            collected: "0",
            lockedValues: [],
          },
        },
        {
          sequence: 5,
          modePath: ["base"],
          delta: "0",
          runningTotal: "0",
          payload: {
            kind: "variable-set",
            scope: "round",
            id: "round-counter",
            previous: { type: "counter", value: 5 },
            value: { type: "counter", value: 0 },
          },
        },
        {
          sequence: 6,
          modePath: ["base"],
          delta: "2000000",
          runningTotal: "2000000",
          payload: {
            kind: "award-applied",
            id: "crossing-0",
            requested: "2000000",
          },
        },
        {
          sequence: 7,
          modePath: ["base"],
          delta: "0",
          runningTotal: "2000000",
          payload: { kind: "round-completed", reason: "finished" },
        },
      ],
    };
    const parsed = readSeededRound(validV2);
    expect(parsed.roundCounter).toEqual({
      entry: 5,
      visible: 2,
      exit: 0,
      converted: true,
    });

    // Tampered exit state must throw!
    expect(() =>
      readSeededRound({
        ...validV2,
        roundCounter: { entry: 5, visible: 2, exit: 2, converted: true },
      }),
    ).toThrow(/arithmetic mismatch/i);
  });

  it("authors, protects symbol references, exports, and re-imports round-counter drafts cleanly", () => {
    const enabled = enableRoundCounter(orchardLines);
    const rc = enabled.gridEffects?.roundCounter;
    expect(rc).toBeDefined();
    expect(rc?.threshold).toBe(7);

    // Authoring JSON resolves cleanly without JSON editing.
    const json = linesAuthoringJson(enabled);
    expect(() => resolveLinesMath(json)).not.toThrow();

    // Marker and wild symbols are protected from accidental removal.
    expect(symbolRemovalBlocker(enabled, rc!.markerSymbolId)?.cause).toBe(
      "grid-effects",
    );
    expect(symbolRemovalBlocker(enabled, rc!.wildSymbolId)?.cause).toBe(
      "grid-effects",
    );

    // Export & re-import + decode round-trip preserves roundCounter!
    const exported = exportDefinition(enabled);
    const reimported = previewDefinition(exported);
    expect(reimported.gridEffects?.roundCounter).toEqual(rc);
    const decoded = decodeLinesDraft(reimported);
    expect(decoded.gridEffects?.roundCounter).toEqual(rc);

    // Optional crossing prize can be toggled off while keeping counter valid.
    const noCrossing = applyRoundCounterConfig(
      enabled,
      rc!.markerSymbolId,
      rc!.wildSymbolId,
      { crossingPrizeMicros: null },
    );
    expect(() =>
      resolveLinesMath(linesAuthoringJson(noCrossing)),
    ).not.toThrow();

    // Disabling restores ordinary gridEffects cleanly.
    const disabled = disableRoundCounter(enabled);
    expect(disabled.gridEffects?.roundCounter).toBeUndefined();
  });
});
