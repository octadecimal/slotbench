import { describe, expect, it } from "vitest";
import { resolveLines, resolveLinesMath } from "./resolution";
import { readSeededRound } from "./seeded";
import { requiredEventCapabilitiesForDefinition } from "../export/client";
import {
  applyRoundCounterConfig,
  disableRoundCounter,
  enableRoundCounter,
  roundCounterEligibilityIssues,
} from "../editor/grid-effects-editor";
import {
  decodeLinesDraft,
  linesAuthoringJson,
  resizeDraftDimensions,
  symbolRemovalBlocker,
  type LinesDraft,
} from "../model/lines-draft";
import { orchardLines } from "../model/lines-starter";
import { exportDefinition, previewDefinition } from "../library/imports";
import { adoptRevisionParts } from "../studio/saved-history";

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

  it("blocks incompatible drafts non-destructively, preserves optional crossing-prize opt-out across marker edits, and round-trips cleanly", () => {
    // 1. Default orchardLines has 18^5 > 1,000,000 combinations and all symbols on strips:
    //    must block with actionable guidance and NEVER silently truncate strips!
    const orchardIssues = roundCounterEligibilityIssues(orchardLines);
    expect(orchardIssues.length).toBeGreaterThan(0);
    expect(() => enableRoundCounter(orchardLines)).toThrow();

    // 2. Compatible small cyclic-strip draft with off-strip wild (seven) and no wild own line awards:
    const compatibleBase: LinesDraft = {
      ...orchardLines,
      strips: [
        ["cherry", "lemon", "bell", "star"],
        ["cherry", "lemon", "bell", "star"],
        ["cherry", "lemon", "bell"],
        ["lemon", "bell"],
        ["lemon", "bell"],
      ],
      awards: orchardLines.awards.filter((a) => a.symbolId !== "seven"),
    };
    const originalBaseCanonical = resolveLinesMath(
      linesAuthoringJson(compatibleBase),
    ).canonicalMath;
    expect(roundCounterEligibilityIssues(compatibleBase)).toEqual([]);

    const enabled = enableRoundCounter(compatibleBase);
    const rc = enabled.gridEffects?.roundCounter;
    expect(rc).toBeDefined();
    expect(rc?.threshold).toBe(7);
    // Strips must be preserved verbatim (zero truncation!).
    expect(enabled.strips).toEqual(compatibleBase.strips);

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

    // Optional crossing prize can be toggled off AND stays off when changing marker symbol!
    const noCrossing = applyRoundCounterConfig(
      enabled,
      rc!.markerSymbolId,
      rc!.wildSymbolId,
      { crossingPrizeMicros: null },
    );
    expect(
      noCrossing.winRules?.rules.some((r) => r.id === "crossing-prize"),
    ).toBe(false);
    const changedMarker = applyRoundCounterConfig(
      noCrossing,
      "lemon",
      rc!.wildSymbolId,
    );
    expect(changedMarker.gridEffects?.roundCounter?.markerSymbolId).toBe(
      "lemon",
    );
    expect(
      changedMarker.winRules?.rules.some((r) => r.id === "crossing-prize"),
    ).toBe(false);
    expect(() =>
      resolveLinesMath(linesAuthoringJson(changedMarker)),
    ).not.toThrow();

    // Safe disable removes roundCounter, added wild, optional crossing-prize rule, and empty gridEffects!
    const disabled = disableRoundCounter(enabled);
    expect(disabled.gridEffects).toBeUndefined();
    expect(disabled.winRules).toBeUndefined();
    expect(disabled.strips).toEqual(compatibleBase.strips);

    // Preserves EXACT legacy canonical math after enable -> disable round-trip!
    expect(resolveLinesMath(linesAuthoringJson(disabled)).canonicalMath).toBe(
      originalBaseCanonical,
    );

    // Enable -> disable on a compatible draft with an existing non-overlapping rule
    // AND a pre-existing rule named "crossing-prize" MUST NOT mutate overlap, replace/delete
    // the pre-existing rule, leave the added wild, or leave gridEffects behind!
    const customNonOverlapping: LinesDraft = {
      ...compatibleBase,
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
            overlap: false,
            within: "highest-per-path",
            symbols: [],
            awards: [],
          },
          {
            id: "crossing-prize",
            kind: "scatter",
            direction: "left-to-right",
            minimum: 2,
            priority: 5,
            exclusive: false,
            overlap: false,
            within: "highest",
            symbols: ["bell"],
            awards: [{ count: 2, amount: "3000000" }],
          },
        ],
      },
    };
    const customOriginalCanonical = resolveLinesMath(
      linesAuthoringJson(customNonOverlapping),
    ).canonicalMath;
    const customEnabled = enableRoundCounter(customNonOverlapping);
    expect(customEnabled.winRules?.rules[0]?.overlap).toBe(false);
    expect(customEnabled.winRules?.rules[1]?.id).toBe("crossing-prize");
    expect(customEnabled.winRules?.rules[1]?.symbols).toEqual(["bell"]);
    const customDisabled = disableRoundCounter(customEnabled);
    expect(customDisabled.gridEffects).toBeUndefined();
    expect(customDisabled.winRules?.wilds).toEqual([]);
    expect(customDisabled.winRules?.rules[0]?.overlap).toBe(false);
    expect(customDisabled.winRules?.rules[1]?.symbols).toEqual(["bell"]);
    expect(
      resolveLinesMath(linesAuthoringJson(customDisabled)).canonicalMath,
    ).toBe(customOriginalCanonical);

    // Pre-existing off-strip wild (with no strip/award/rule references) AND pre-existing
    // "crossing-prize" scatter targeting that SAME wild MUST BOTH survive enable -> disable!
    const authoredOffStripWildOnly: LinesDraft = {
      ...compatibleBase,
      winRules: {
        between: "sum",
        stack: "highest",
        wilds: [{ symbolId: "seven", excludes: ["cherry"], ownPay: true }],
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
    };
    const authoredWildCanonical = resolveLinesMath(
      linesAuthoringJson(authoredOffStripWildOnly),
    ).canonicalMath;
    const authoredWildEnabled = enableRoundCounter(authoredOffStripWildOnly);
    const authoredWildDisabled = disableRoundCounter(authoredWildEnabled);
    expect(authoredWildDisabled.gridEffects).toBeUndefined();
    expect(authoredWildDisabled.winRules?.wilds).toEqual([
      { symbolId: "seven", excludes: ["cherry"], ownPay: true },
    ]);
    expect(
      resolveLinesMath(linesAuthoringJson(authoredWildDisabled)).canonicalMath,
    ).toBe(authoredWildCanonical);

    const authoredSameSymbolCrossing: LinesDraft = {
      ...compatibleBase,
      winRules: {
        between: "sum",
        stack: "highest",
        wilds: [{ symbolId: "seven", excludes: [], ownPay: true }],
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
            priority: 7,
            exclusive: false,
            overlap: true,
            within: "highest",
            symbols: ["seven"],
            awards: [{ count: 1, amount: "5000000" }],
          },
        ],
      },
    };
    const authoredCrossingCanonical = resolveLinesMath(
      linesAuthoringJson(authoredSameSymbolCrossing),
    ).canonicalMath;
    const authoredCrossingEnabled = enableRoundCounter(
      authoredSameSymbolCrossing,
    );
    // Must not overwrite the authored 5x crossing-prize rule!
    expect(authoredCrossingEnabled.winRules?.rules[1]?.awards).toEqual([
      { count: 1, amount: "5000000" },
    ]);
    const authoredCrossingDisabled = disableRoundCounter(
      authoredCrossingEnabled,
    );
    expect(authoredCrossingDisabled.gridEffects).toBeUndefined();
    expect(authoredCrossingDisabled.winRules?.wilds).toEqual([
      { symbolId: "seven", excludes: [], ownPay: true },
    ]);
    expect(authoredCrossingDisabled.winRules?.rules[1]).toEqual(
      authoredSameSymbolCrossing.winRules!.rules[1],
    );
    expect(
      resolveLinesMath(linesAuthoringJson(authoredCrossingDisabled))
        .canonicalMath,
    ).toBe(authoredCrossingCanonical);
  });

  it("rejects secondary wild on strips and suppressed or multiplied crossing prizes identically to Rust", () => {
    const baseDraft = {
      version: 1,
      evaluatorVersion: 8,
      streamVersion: 1,
      id: "rc-parity-checks",
      modeId: "base",
      dimensions: { reels: 5, rows: 3 },
      winRules: {
        between: "sum",
        stack: "highest",
        wilds: [
          { symbolId: "W", excludes: [], ownPay: true },
          { symbolId: "A", excludes: [], ownPay: true },
        ],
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
        repeat: "none",
        limit: 0,
        actions: [],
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
          strips: [["M", "B"], ["M", "B"], ["A", "B"], ["B"], ["B"]],
          lines: [{ id: "mid", rows: [1, 1, 1, 1, 1] }],
          awards: [
            { symbolId: "A", count: 3, amount: ["10"], quantize: "exact" },
          ],
        },
      ],
      features: [],
    };
    // Secondary wild A appears on strip 2 -> must reject!
    expect(() => resolveLinesMath(JSON.stringify(baseDraft))).toThrow(
      /all wild symbols to stay off/i,
    );

    // Exclusive line rule suppressing crossing prize -> must reject!
    const exclusiveDraft = structuredClone(baseDraft);
    exclusiveDraft.winRules.wilds = [
      { symbolId: "W", excludes: [], ownPay: true },
    ];
    exclusiveDraft.winRules.rules[0]!.exclusive = true;
    expect(() => resolveLinesMath(JSON.stringify(exclusiveDraft))).toThrow(
      /exclusive/i,
    );

    // Wild multiplier scaling crossing prize -> must reject!
    const multDraft = structuredClone(baseDraft);
    multDraft.winRules.wilds = [{ symbolId: "W", excludes: [], ownPay: true }];
    multDraft.winRules.multipliers = [
      { symbolId: "W", factor: 2, scope: "match" } as never,
    ];
    expect(() => resolveLinesMath(JSON.stringify(multDraft))).toThrow(
      /multipliers/i,
    );
    // 4. Higher-priority line rule with overlap: false suppresses the 2x crossing scatter -> rejected!
    const lineNoOverlap = structuredClone(baseDraft);
    lineNoOverlap.winRules.wilds = [
      { symbolId: "W", excludes: [], ownPay: true },
    ];
    lineNoOverlap.winRules.rules[0]!.overlap = false;
    expect(() => resolveLinesMath(JSON.stringify(lineNoOverlap))).toThrow(
      /overlap/i,
    );

    // 5. Wild with ownPay: false prevents crossing scatter from paying -> rejected!
    const wildNoOwnPay = structuredClone(baseDraft);
    wildNoOwnPay.winRules.wilds = [
      { symbolId: "W", excludes: [], ownPay: false },
    ];
    expect(() => resolveLinesMath(JSON.stringify(wildNoOwnPay))).toThrow(
      /ownPay/i,
    );

    // 6. Second scatter targeting W pays crossing prize twice -> rejected!
    const dupCrossing = structuredClone(baseDraft);
    dupCrossing.winRules.wilds = [
      { symbolId: "W", excludes: [], ownPay: true },
    ];
    dupCrossing.winRules.rules.push({
      id: "crossing-prize-2",
      kind: "scatter",
      direction: "left-to-right",
      minimum: 1,
      priority: 4,
      exclusive: false,
      overlap: true,
      within: "highest",
      symbols: ["W"],
      awards: [{ count: 1, amount: "2000000" }],
    });
    expect(() => resolveLinesMath(JSON.stringify(dupCrossing))).toThrow(
      /crossing/i,
    );
  });

  it("handles autoRoundCounter ownership across revision adoption and grid resize without leaking metadata into authoring JSON", () => {
    const starter = decodeLinesDraft(orchardLines);
    const compatibleBase: LinesDraft = {
      ...starter,
      strips: [
        ["cherry", "lemon", "bell", "star"],
        ["cherry", "lemon", "bell", "star"],
        ["cherry", "lemon", "bell"],
        ["lemon", "bell"],
        ["lemon", "bell"],
      ],
      awards: starter.awards.filter((a) => a.symbolId !== "seven"),
    };

    const enabledDefault = enableRoundCounter(compatibleBase);
    expect(enabledDefault.autoRoundCounter).toEqual({
      winRules: true,
      wildSymbolId: "seven",
      crossingPrize: true,
    });
    // Editor-only metadata must never leak into authored math JSON.
    expect(linesAuthoringJson(enabledDefault)).not.toContain(
      "autoRoundCounter",
    );

    const authoredSource: LinesDraft = {
      ...compatibleBase,
      winRules: {
        between: "sum",
        stack: "highest",
        wilds: [{ symbolId: "seven", excludes: [], ownPay: true }],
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
            priority: 7,
            exclusive: false,
            overlap: true,
            within: "highest",
            symbols: ["seven"],
            awards: [{ count: 1, amount: "5000000" }],
          },
        ],
      },
    };

    // 1. Adopting payouts only: start with autogenerated wild + 2x scatter, adopt authored
    //    5x scatter + wild targeting the same symbol -> MUST NOT retain old ownership!
    const adoptedPayoutsOnly = adoptRevisionParts(
      enabledDefault,
      authoredSource,
      ["payouts"],
    );
    expect(adoptedPayoutsOnly.autoRoundCounter).toBeUndefined();
    const disabledAfterPayoutsOnly = disableRoundCounter(adoptedPayoutsOnly);
    expect(disabledAfterPayoutsOnly.gridEffects).toBeUndefined();
    expect(disabledAfterPayoutsOnly.winRules?.wilds).toEqual([
      { symbolId: "seven", excludes: [], ownPay: true },
    ]);
    expect(disabledAfterPayoutsOnly.winRules?.rules[1]?.awards).toEqual([
      { count: 1, amount: "5000000" },
    ]);

    // 2. Adopting payouts + features: transfers compatible source ownership cleanly.
    const adoptedBoth = adoptRevisionParts(compatibleBase, enabledDefault, [
      "payouts",
      "features",
    ]);
    expect(adoptedBoth.autoRoundCounter).toEqual(
      enabledDefault.autoRoundCounter,
    );
    const disabledAfterBoth = disableRoundCounter(adoptedBoth);
    expect(disabledAfterBoth.gridEffects).toBeUndefined();
    expect(disabledAfterBoth.winRules).toBeUndefined();

    // 3. Retaining current rules (adopting only presentation): keeps current ownership.
    const renamedSource: LinesDraft = {
      ...compatibleBase,
      symbols: compatibleBase.symbols.map((s, idx) =>
        idx === 0 ? { ...s, name: "Crimson Cherry" } : s,
      ),
    };
    const adoptedPresentation = adoptRevisionParts(
      enabledDefault,
      renamedSource,
      ["presentation"],
    );
    expect(adoptedPresentation.autoRoundCounter).toEqual(
      enabledDefault.autoRoundCounter,
    );
    const disabledAfterPresentation = disableRoundCounter(adoptedPresentation);
    expect(disabledAfterPresentation.gridEffects).toBeUndefined();
    expect(disabledAfterPresentation.winRules).toBeUndefined();

    // 4. Adopting features only while retaining current authored rules: clears ownership so
    //    current authored wild & 5x scatter survive disable!
    const adoptedFeaturesOnly = adoptRevisionParts(
      authoredSource,
      enabledDefault,
      ["features"],
    );
    expect(adoptedFeaturesOnly.autoRoundCounter).toBeUndefined();
    const disabledAfterFeaturesOnly = disableRoundCounter(adoptedFeaturesOnly);
    expect(disabledAfterFeaturesOnly.gridEffects).toBeUndefined();
    expect(disabledAfterFeaturesOnly.winRules?.wilds).toEqual([
      { symbolId: "seven", excludes: [], ownPay: true },
    ]);
    expect(disabledAfterFeaturesOnly.winRules?.rules[1]?.awards).toEqual([
      { count: 1, amount: "5000000" },
    ]);

    // 4b. Adopting features only from another generated revision differing only by marker on
    //     the SAME wild: current supplies final payouts with matching wild -> retains ownership
    //     and disable cleans up generated wild & 2x scatter!
    const otherMarkerGenerated = applyRoundCounterConfig(
      enabledDefault,
      "lemon",
      "seven",
    );
    const adoptedCompatibleFeaturesOnly = adoptRevisionParts(
      enabledDefault,
      otherMarkerGenerated,
      ["features"],
    );
    expect(
      adoptedCompatibleFeaturesOnly.gridEffects?.roundCounter?.markerSymbolId,
    ).toBe("lemon");
    expect(adoptedCompatibleFeaturesOnly.autoRoundCounter).toEqual(
      enabledDefault.autoRoundCounter,
    );
    const disabledAfterCompatibleFeaturesOnly = disableRoundCounter(
      adoptedCompatibleFeaturesOnly,
    );
    expect(disabledAfterCompatibleFeaturesOnly.gridEffects).toBeUndefined();
    expect(disabledAfterCompatibleFeaturesOnly.winRules).toBeUndefined();

    // 4c. Adopting payouts only from a compatible generated revision on the SAME wild:
    //     source supplies final payouts with matching wild -> transfers source ownership
    //     and disable cleans up generated wild & 2x scatter!
    const adoptedCompatiblePayoutsOnly = adoptRevisionParts(
      otherMarkerGenerated,
      enabledDefault,
      ["payouts"],
    );
    expect(
      adoptedCompatiblePayoutsOnly.gridEffects?.roundCounter?.markerSymbolId,
    ).toBe("lemon");
    expect(adoptedCompatiblePayoutsOnly.autoRoundCounter).toEqual(
      enabledDefault.autoRoundCounter,
    );
    const disabledAfterCompatiblePayoutsOnly = disableRoundCounter(
      adoptedCompatiblePayoutsOnly,
    );
    expect(disabledAfterCompatiblePayoutsOnly.gridEffects).toBeUndefined();
    expect(disabledAfterCompatiblePayoutsOnly.winRules).toBeUndefined();

    // 5. Resize from 5x3 to 5x4 preserves counter ownership -> disable cleans up generated wild & crossing prize!
    const resized = resizeDraftDimensions(enabledDefault, {
      reels: 5,
      rows: 4,
    });
    expect(resized.gridEffects?.roundCounter).toBeDefined();
    expect(resized.autoRoundCounter).toEqual(enabledDefault.autoRoundCounter);
    expect(linesAuthoringJson(resized)).not.toContain("autoRoundCounter");
    const disabledAfterResize = disableRoundCounter(resized);
    expect(disabledAfterResize.gridEffects).toBeUndefined();
    expect(disabledAfterResize.winRules).toBeUndefined();
  });
});
