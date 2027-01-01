import { describe, expect, it } from "vitest";
import { orchardLines } from "../model/lines-starter";
import { orchardFreeSpins } from "../model/orchard-free-spins";
import { defaultAnteBetMode, defaultBuyBonusMode } from "../model/wager-modes";
import { decodeEditorJson, encodeEditor } from "../games/revision-client";
import { classicWinRules } from "../round-contract/win-rules";
import { resolveLines } from "../round-contract/resolution";
import {
  decodeLinesDraft,
  draftDimensions,
  linesAuthoringJson,
  resizeDraftDimensions,
} from "../model/lines-draft";
import { featureIndependentWeights } from "../model/mode-overrides";
import {
  adoptLibraryParts,
  exportDefinition,
  previewDefinition,
  previewTable,
} from "./imports";

describe("Studio library imports", () => {
  it("keeps a collect marker through export and import", () => {
    const draft = decodeLinesDraft({
      ...orchardLines,
      winRules: classicWinRules,
      gridEffects: {
        repeat: "none",
        limit: 0,
        actions: [
          {
            id: "coins",
            kind: "collect",
            select: { kind: "symbol", id: "cherry" },
            values: [["1000000", 1]],
            marker: "lemon",
          },
        ],
      },
    });
    expect(
      previewDefinition(exportDefinition(draft)).gridEffects?.actions,
    ).toEqual([expect.objectContaining({ marker: "lemon" })]);
  });

  const source = decodeLinesDraft({
    ...orchardLines,
    strips: [["cherry"], ["lemon", "cherry"], ["bell"], ["star"], ["seven"]],
    reelConstraints: [
      { reel: 0, fixed: 1, counts: [{ symbolId: "cherry", count: 1 }] },
    ],
  });

  it("round-trips mixed reel lengths and authoring dependencies", () => {
    expect(previewDefinition(exportDefinition(source))).toEqual(source);
    expect(() =>
      previewDefinition(
        exportDefinition(source).replace(
          '"version":1',
          '"version":1,"version":1',
        ),
      ),
    ).toThrow(/duplicate/i);
    expect(() =>
      previewDefinition(
        exportDefinition(source).replace(
          '"draft":{',
          '"draft":{"freeSpins":{"modeId":"free-spins"},',
        ),
      ),
    ).toThrow();
  });

  it("imports a versioned base definition with exact total-wager payouts", () => {
    const value = previewDefinition(linesAuthoringJson(source));
    expect(value.strips).toEqual(source.strips);
    expect(value.awards).toContainEqual({
      symbolId: "cherry",
      count: 3,
      multiplier: "0.1",
    });
    expect(() =>
      previewDefinition(
        linesAuthoringJson(source).replace('"base"', '"external"'),
      ),
    ).toThrow(/mode/i);
  });

  it("preserves an explicit maximum return policy in editor and authoring imports", () => {
    const maximumReturnPolicy = { version: 1, kind: "pool-exclusion" } as const;
    const optedIn = decodeLinesDraft({ ...source, maximumReturnPolicy });
    expect(previewDefinition(exportDefinition(optedIn))).toEqual(optedIn);
    expect(
      previewDefinition(linesAuthoringJson(optedIn)).maximumReturnPolicy,
    ).toEqual(maximumReturnPolicy);
    const newThreshold = optedIn.targets.cap + 1_000_000n;
    const imported = {
      ...optedIn,
      targets: {
        ...optedIn.targets,
        cap: newThreshold,
        ranges: optedIn.targets.ranges.map((range) =>
          range.upper === optedIn.targets.cap
            ? { ...range, upper: newThreshold }
            : range,
        ),
      },
    };
    const destination = {
      ...source,
      maximumReturnPolicy: { version: 1, kind: "natural-limit" } as const,
    };
    expect(adoptLibraryParts(destination, imported, ["mix"], {})).toMatchObject(
      {
        maximumReturnPolicy: destination.maximumReturnPolicy,
        targets: { cap: newThreshold },
      },
    );
  });

  it("refuses unsupported or invalid round constraints before importing", () => {
    const file = exportDefinition(source).replace(
      '"targets":{',
      '"targets":{"roundTargets":[{"condition":"feature-entry"}],',
    );
    expect(() => previewDefinition(file)).toThrow();
  });

  it("checks table imports against the active entry and retrigger sources", () => {
    const cyclic = decodeLinesDraft({
      ...source,
      reelConstraints: [],
      strips: [["seven"], ["seven"], ["seven"], ["seven"], ["seven"]],
      winRules: classicWinRules,
      autoFreeSpinsWinRules: true,
      targets: {
        ...source.targets,
        roundTargets: [
          {
            label: "Free Spins entry chance",
            constraints: [
              {
                metric: "visits",
                relation: "=",
                value: { numerator: 1n, denominator: 150n },
              },
            ],
          },
        ],
      },
      freeSpins: {
        modeId: "free-spins",
        symbolId: "seven",
        entryThreshold: 1,
        retriggerThreshold: 6,
        initialSpins: 2,
        retriggerSpins: 3,
        initialMultiplier: 1,
        multiplierIncrement: 1,
      },
    });
    const table =
      "reel (1-based),stop (1-based),symbol ID\n1,1,seven\n1,2,cherry\n1,3,bell\n2,1,cherry\n3,1,bell\n4,1,star\n5,1,lemon";
    const dormant = table.replace("seven", "lemon");
    expect(() => previewTable(dormant, cyclic, "strips")).toThrow(
      /Free Spins entry/u,
    );
    expect(() => previewTable(table, cyclic, "strips")).toThrow(
      /Free Spins retrigger/u,
    );

    const override = decodeLinesDraft({
      ...cyclic,
      featureWeights: [["seven", 9]],
    });
    const applied = previewTable(table, override, "strips");
    expect(applied.strips[0]).toEqual(["seven", "cherry", "bell"]);
    expect(featureIndependentWeights(applied)).toEqual(
      featureIndependentWeights(override),
    );
    expect(applied.freeSpins).toEqual(override.freeSpins);
    expect(applied.autoFreeSpinsWinRules).toBe(true);
    expect(
      previewDefinition(exportDefinition(applied)).targets.roundTargets,
    ).toEqual(override.targets.roundTargets);

    const independent = decodeLinesDraft({
      ...override,
      source: "independent",
    });
    const updated = previewTable(dormant, independent, "strips");
    expect(updated.strips.flat()).not.toContain("seven");
    expect(updated.cellWeights).toEqual(independent.cellWeights);
    expect(featureIndependentWeights(updated)).toEqual(
      featureIndependentWeights(independent),
    );
  });

  it("maps symbol IDs for selected dependencies without modifying either draft", () => {
    const destination = decodeLinesDraft({
      ...orchardLines,
      symbols: [
        ...orchardLines.symbols,
        { ...orchardLines.symbols[0], id: "berry" },
        { ...orchardLines.symbols[0], id: "disabled", enabled: false },
      ],
    });
    const mapped = adoptLibraryParts(destination, source, ["reels"], {
      cherry: "berry",
    });
    expect(mapped.strips[1]).toEqual(["lemon", "berry"]);
    expect(mapped.reelConstraints?.[0]?.counts).toEqual([
      { symbolId: "berry", count: 1 },
    ]);
    expect(destination.strips).toEqual(orchardLines.strips);
    expect(source.strips[1]).toEqual(["lemon", "cherry"]);
    expect(() =>
      adoptLibraryParts(destination, source, ["reels"], { cherry: "lemon" }),
    ).toThrow(/distinct/i);
    expect(() =>
      adoptLibraryParts(destination, source, ["reels"], { cherry: "disabled" }),
    ).toThrow(/enabled symbol/i);
  });

  it("allows settings-only mappings to disabled symbols in mixed imports", () => {
    const plum = {
      ...source.symbols[0],
      id: "plum",
      name: "Plum",
      enabled: false,
    };
    const current = decodeLinesDraft({
      ...source,
      symbols: [...source.symbols, plum],
    });
    const template = decodeLinesDraft({
      ...source,
      symbols: [...source.symbols, { ...plum, name: "Purple plum" }],
      paytable: {
        increment: "0.1",
        rules: [{ symbolId: "plum", count: 3, policy: "Disabled" }],
      },
    });

    const settings = adoptLibraryParts(current, template, ["symbols"], {});
    expect(settings.symbols.at(-1)).toMatchObject({
      id: "plum",
      name: "Purple plum",
      enabled: false,
    });
    const mixed = adoptLibraryParts(
      current,
      template,
      ["symbols", "reels", "pays"],
      {},
    );
    expect(mixed.symbols.at(-1)).toMatchObject({
      id: "plum",
      name: "Purple plum",
      enabled: false,
    });
    expect(mixed.paytable?.rules).toEqual([
      { symbolId: "plum", count: 3, policy: "Disabled" },
    ]);
    expect(() =>
      adoptLibraryParts(current, template, ["symbols", "reels"], {
        cherry: "plum",
        plum: "cherry",
      }),
    ).toThrow(/enabled symbol/i);
    expect(() =>
      adoptLibraryParts(current, template, ["symbols", "pays"], {
        lemon: "plum",
        plum: "lemon",
      }),
    ).toThrow(/enabled symbol/i);
    expect(
      adoptLibraryParts(current, template, ["symbols"], {
        lemon: "plum",
        plum: "lemon",
      }).symbols.at(-1),
    ).toMatchObject({ id: "plum", name: "Lemon", enabled: false });
  });

  it("requires explicit units and refuses formula cells, missing symbols and duplicate stops", () => {
    const header = "reel (1-based)\tstop (1-based)\tsymbol ID\n";
    const rows =
      "1\t1\tcherry\n2\t1\tlemon\n2\t2\tcherry\n3\t1\tbell\n4\t1\tstar\n5\t1\tseven";
    expect(previewTable(header + rows, orchardLines, "strips").strips).toEqual(
      source.strips,
    );
    expect(() =>
      previewTable(
        header + rows.replace("lemon", "unknown"),
        orchardLines,
        "strips",
      ),
    ).toThrow(/unknown symbol/i);
    expect(() =>
      previewTable(
        header + rows.replace("lemon", '" =SUM(1)"'),
        orchardLines,
        "strips",
      ),
    ).toThrow(/formula/i);
    expect(() =>
      previewTable(header + rows + "\n2\t1\tlemon", orchardLines, "strips"),
    ).toThrow(/duplicate/i);
    expect(() =>
      previewTable("symbol ID,count,pay\ncherry,3,1", orchardLines, "paytable"),
    ).toThrow(/header/i);
    expect(
      previewTable(
        "symbol ID,match count,total wager multiplier\ncherry,3,1.25",
        orchardLines,
        "paytable",
      ).awards,
    ).toEqual([{ symbolId: "cherry", count: 3, multiplier: "1.25" }]);
  });

  it("imports explicit default dimensions, single-mode v8 authoring JSON, and variable-reel tables", () => {
    // Editor JSON with explicit default { reels: 5, rows: 3 } imports cleanly
    const withDefaultDims = exportDefinition(source).replace(
      '"draft":{',
      '"draft":{"dimensions":{"reels":5,"rows":3},',
    );
    expect(previewDefinition(withDefaultDims)).toEqual(source);

    // Single-mode cyclic v8 authoring JSON with non-5x3 dimensions and staggered layout
    const staggered = resizeDraftDimensions(
      source,
      { reels: 6, rows: 4 },
      { heights: [3, 4, 4, 4, 4, 3], inactive: [[1, 3]] },
    );
    const importedV8 = previewDefinition(linesAuthoringJson(staggered));
    expect(draftDimensions(importedV8)).toEqual({ reels: 6, rows: 4 });
    expect(importedV8.winRules?.layout).toEqual({
      heights: [3, 4, 4, 4, 4, 3],
      inactive: [[1, 3]],
    });
    expect(importedV8.strips).toHaveLength(6);

    // Multi-reel table imports use draftDimensions(draft).reels
    const sixReelTable = [
      "reel (1-based),stop (1-based),symbol ID",
      "1,1,cherry",
      "2,1,lemon",
      "3,1,bell",
      "4,1,star",
      "5,1,seven",
      "6,1,diamond",
    ].join("\n");
    const sixDraft = resizeDraftDimensions(orchardLines, { reels: 6, rows: 4 });
    expect(previewTable(sixReelTable, sixDraft, "strips").strips).toHaveLength(
      6,
    );
    expect(
      previewTable(
        "symbol ID,match count,total wager multiplier\ndiamond,6,50",
        sixDraft,
        "paytable",
      ).awards,
    ).toEqual([{ symbolId: "diamond", count: 6, multiplier: "50" }]);
    expect(() =>
      previewTable(
        "symbol ID,match count,total wager multiplier\ndiamond,7,50",
        sixDraft,
        "paytable",
      ),
    ).toThrow(/1 to 6/iu);
  });

  it("enforces cross-dimension and layout compatibility in adoptLibraryParts while allowing single-mode v8 sources", () => {
    const grid6x4A = resizeDraftDimensions(orchardLines, { reels: 6, rows: 4 });
    const grid6x4B = decodeLinesDraft({
      ...grid6x4A,
      symbols: grid6x4A.symbols.map((sym) =>
        sym.id === "cherry" ? { ...sym, name: "Wild Cherry" } : sym,
      ),
      strips: grid6x4A.strips.map(() => ["cherry", "bell"]),
    });
    const grid3x3 = resizeDraftDimensions(orchardLines, { reels: 3, rows: 3 });

    // Single-mode v8 source without features/gridEffects adopts cleanly on matching 6x4
    const adoptedReels = adoptLibraryParts(grid6x4A, grid6x4B, ["reels"], {});
    expect(adoptedReels.strips[5]).toEqual(["cherry", "bell"]);

    // Dimension-independent symbols and mix adopt across mismatched dimensions (6x4 -> 3x3)
    const adoptedSymbols = adoptLibraryParts(
      grid3x3,
      grid6x4B,
      ["symbols", "mix"],
      {},
    );
    expect(adoptedSymbols.symbols[0]?.name).toBe("Wild Cherry");
    expect(draftDimensions(adoptedSymbols)).toEqual({ reels: 3, rows: 3 });

    // Dimension-dependent parts reject mismatched dimensions with resize/fork guidance
    for (const part of ["reels", "lines", "pays"] as const) {
      expect(() => adoptLibraryParts(grid3x3, grid6x4B, [part], {})).toThrow(
        /resize.*fork/iu,
      );
    }

    // Incompatible layout rejects lines hitting inactive cells
    const masked6x4 = resizeDraftDimensions(
      grid6x4A,
      { reels: 6, rows: 4 },
      { heights: [1, 4, 4, 4, 4, 4], inactive: [] },
    );
    const highLineSource = decodeLinesDraft({
      ...grid6x4B,
      lines: [{ id: "row-3", rows: [3, 3, 3, 3, 3, 3] }],
    });
    expect(() =>
      adoptLibraryParts(masked6x4, highLineSource, ["lines"], {}),
    ).toThrow(/inactive|layout/iu);
  });

  it("omits full-rectangular layout when decoding single-mode Evaluator 8 imports while preserving non-full layouts", () => {
    const allSymbolIds = source.symbols.map(({ id }) => id);
    const collapsedWaysDraft = decodeLinesDraft({
      ...source,
      winRules: {
        between: "sum",
        stack: "highest",
        wilds: [],
        multipliers: [],
        rules: [
          {
            id: "ways-both",
            kind: "ways",
            direction: "both",
            minimum: 3,
            priority: 10,
            exclusive: false,
            overlap: true,
            within: "sum",
            symbols: allSymbolIds,
            awards: [
              { count: 3, amount: "1000000" },
              { count: 4, amount: "2000000" },
              { count: 5, amount: "5000000" },
            ],
          },
        ],
      },
    });
    const baseV8Payload = JSON.parse(
      linesAuthoringJson(collapsedWaysDraft),
    ) as Record<string, unknown>;
    expect(baseV8Payload.evaluatorVersion).toBe(8);
    expect(baseV8Payload.layout).toBeUndefined();

    // Inject an explicit full-rectangular 5×3 layout into the v8 JSON:
    // under v6 uncollapsed ways this has 351 * 2 * 6 = 4,212 candidates (> 4,000 limit).
    const v8CollapsedWaysWithFullLayout = JSON.stringify({
      ...baseV8Payload,
      layout: { heights: [3, 3, 3, 3, 3], inactive: [] },
    });
    const decodedCollapsedWays = previewDefinition(
      v8CollapsedWaysWithFullLayout,
    );
    expect(draftDimensions(decodedCollapsedWays)).toEqual({
      reels: 5,
      rows: 3,
    });
    expect(decodedCollapsedWays.winRules?.layout).toBeUndefined();
    const reserializedCollapsedWays = JSON.parse(
      linesAuthoringJson(decodedCollapsedWays),
    ) as Record<string, unknown>;
    expect(reserializedCollapsedWays.evaluatorVersion).toBe(8);
    expect(reserializedCollapsedWays.layout).toBeUndefined();

    // Smaller 5×3 v8 ways JSON (under the v6 candidate limit) must also omit full layout
    // rather than silently downgrading to Evaluator 6 on re-serialization.
    const smallWaysWinRules = {
      between: "sum",
      stack: "highest",
      wilds: [],
      multipliers: [],
      rules: [
        {
          id: "ways-single",
          kind: "ways",
          direction: "left-to-right",
          minimum: 3,
          priority: 10,
          exclusive: false,
          overlap: false,
          within: "sum",
          symbols: ["cherry"],
          awards: [{ count: 3, amount: "1000000" }],
        },
      ],
    } as const;
    const smallWaysDraft = decodeLinesDraft({
      ...source,
      winRules: smallWaysWinRules,
    });
    const smallWaysV8Payload = JSON.parse(
      linesAuthoringJson(smallWaysDraft),
    ) as Record<string, unknown>;
    const decodedSmallWays = previewDefinition(
      JSON.stringify({
        ...smallWaysV8Payload,
        layout: { heights: [3, 3, 3, 3, 3], inactive: [] },
      }),
    );
    expect(decodedSmallWays.winRules?.layout).toBeUndefined();
    const reserializedSmallWays = JSON.parse(
      linesAuthoringJson(decodedSmallWays),
    ) as Record<string, unknown>;
    expect(reserializedSmallWays.evaluatorVersion).toBe(8);
    expect(reserializedSmallWays.layout).toBeUndefined();

    // Non-5×3 v8 JSON with an explicit full-rectangular layout also omits layout on decode.
    const grid6x4 = resizeDraftDimensions(source, { reels: 6, rows: 4 });
    const grid6x4Payload = JSON.parse(linesAuthoringJson(grid6x4)) as Record<
      string,
      unknown
    >;
    const decoded6x4Full = previewDefinition(
      JSON.stringify({
        ...grid6x4Payload,
        layout: { heights: [4, 4, 4, 4, 4, 4], inactive: [] },
      }),
    );
    expect(draftDimensions(decoded6x4Full)).toEqual({ reels: 6, rows: 4 });
    expect(decoded6x4Full.winRules?.layout).toBeUndefined();

    // Non-full v8 layouts (staggered heights or inactive cells) are preserved on decode.
    const staggeredLayout = { heights: [3, 3, 3, 3, 2], inactive: [] };
    const decodedStaggered = previewDefinition(
      JSON.stringify({
        ...smallWaysV8Payload,
        layout: staggeredLayout,
      }),
    );
    expect(decodedStaggered.winRules?.layout).toEqual(staggeredLayout);

    const inactiveLayout = {
      heights: [3, 3, 3, 3, 3],
      inactive: [[2, 2]],
    };
    const decodedInactive = previewDefinition(
      JSON.stringify({
        ...smallWaysV8Payload,
        layout: inactiveLayout,
      }),
    );
    expect(decodedInactive.winRules?.layout).toEqual(inactiveLayout);

    // Explicit-layout 5×3 base-only Evaluator 6 imports remain on v6.
    const v6ExplicitFullLayoutDraft = decodeLinesDraft({
      ...smallWaysDraft,
      winRules: {
        ...smallWaysWinRules,
        layout: { heights: [3, 3, 3, 3, 3], inactive: [] },
      },
    });
    const v6Json = linesAuthoringJson(v6ExplicitFullLayoutDraft);
    expect(
      (JSON.parse(v6Json) as Record<string, unknown>).evaluatorVersion,
    ).toBe(6);
    const decodedV6 = previewDefinition(v6Json);
    expect(decodedV6.winRules?.layout).toEqual({
      heights: [3, 3, 3, 3, 3],
      inactive: [],
    });
    expect(
      (JSON.parse(linesAuthoringJson(decodedV6)) as Record<string, unknown>)
        .evaluatorVersion,
    ).toBe(6);
  });

  it("round-trips wagerModes, activeWagerModeId, and wagerTargets in editor exports and imports v8 authoring JSON with wagerMode", () => {
    const base = decodeLinesDraft(orchardFreeSpins);
    const ante = {
      ...defaultAnteBetMode(),
      triggerOverrides: { "free-spins": 2 },
    };
    const buyFs = defaultBuyBonusMode("free-spins");
    const withWager = decodeLinesDraft({
      ...base,
      wagerModes: [ante, buyFs],
      activeWagerModeId: buyFs.id,
      wagerTargets: {
        [ante.id]: base.targets,
        [buyFs.id]: base.targets,
      },
    });

    const exported = exportDefinition(withWager);
    const imported = previewDefinition(exported);
    expect(imported.wagerModes).toEqual(withWager.wagerModes);
    expect(imported.activeWagerModeId).toBe(buyFs.id);
    expect(imported.wagerTargets).toEqual(withWager.wagerTargets);

    // Import raw v8 Buy Bonus authoring JSON
    const buyAuthoring = linesAuthoringJson(withWager, buyFs.id);
    const importedBuy = previewDefinition(buyAuthoring);
    expect(importedBuy.activeWagerModeId).toBe(buyFs.id);
    expect(importedBuy.wagerModes?.[0]).toMatchObject({
      kind: "buy-bonus",
      id: buyFs.id,
      cost: buyFs.cost,
      featureModeId: "free-spins",
    });

    // Import raw v8 Ante Bet authoring JSON
    const anteAuthoring = linesAuthoringJson(withWager, ante.id);
    const importedAnte = previewDefinition(anteAuthoring);
    expect(importedAnte.activeWagerModeId).toBe(ante.id);
    expect(importedAnte.wagerModes?.[0]).toMatchObject({
      kind: "ante-bet",
      id: ante.id,
      cost: ante.cost,
    });
  });

  it("refuses to overwrite a locked stop in previewTable('strips') while allowing unchanged locked stops", () => {
    const locked = decodeLinesDraft({
      ...source,
      reelConstraints: [],
      lockedStops: [{ reel: 0, stop: 0 }],
    });
    const header = "reel (1-based),stop (1-based),symbol ID\n";
    const overwriteTable =
      header +
      "1,1,lemon\n2,1,lemon\n2,2,cherry\n3,1,bell\n4,1,star\n5,1,seven";
    expect(() => previewTable(overwriteTable, locked, "strips")).toThrow(
      "Unlock stop 1 on reel 1 to change it.",
    );

    const preserveTable =
      header +
      "1,1,cherry\n2,1,bell\n2,2,cherry\n3,1,bell\n4,1,star\n5,1,seven";
    const updated = previewTable(preserveTable, locked, "strips");
    expect(updated.strips[0]).toEqual(["cherry"]);
    expect(updated.strips[1]).toEqual(["bell", "cherry"]);
  });

  it("refuses pays adoption in adoptLibraryParts when source.winRules is present", () => {
    const withWinRules = decodeLinesDraft({
      ...source,
      winRules: classicWinRules,
    });
    expect(() =>
      adoptLibraryParts(orchardLines, withWinRules, ["pays"], {}),
    ).toThrow(
      "Fork the full template to carry its Win Rules with the paytable.",
    );
  });

  it("round-trips a masked payOnce + untilNoWin Studio editor definition through export, import, save, and reopen with identical mathHash", async () => {
    const payOnceDraft = decodeLinesDraft({
      ...orchardLines,
      source: "independent",
      cellWeights: orchardLines.symbols.map((s) => [s.id, 1]),
      winRules: {
        between: "sum",
        stack: "highest",
        wilds: [],
        multipliers: [],
        rules: [
          {
            id: "pay-cherry",
            kind: "ways",
            direction: "left-to-right",
            minimum: 3,
            priority: 10,
            exclusive: false,
            overlap: true,
            within: "sum",
            symbols: ["cherry"],
            awards: [
              { count: 3, amount: "7000000" },
              { count: 4, amount: "5000000" },
              { count: 5, amount: "20000000" },
            ],
            payOnce: true,
          },
        ],
        layout: { heights: [3, 2, 3, 1, 1], inactive: [] },
      },
      gridEffects: {
        repeat: "cascade",
        limit: 32,
        untilNoWin: true,
        refill: orchardLines.symbols.map((s) => [s.id, 1]),
        actions: [],
      },
    });
    const originalResolved = await resolveLines(
      linesAuthoringJson(payOnceDraft),
    );

    const exported = exportDefinition(payOnceDraft);
    const imported = previewDefinition(exported);
    expect(imported.winRules?.rules[0]?.payOnce).toBe(true);
    expect(imported.winRules?.layout).toEqual({
      heights: [3, 2, 3, 1, 1],
      inactive: [],
    });
    expect(imported.gridEffects?.untilNoWin).toBe(true);
    expect(imported.gridEffects?.limit).toBe(32);

    const importedResolved = await resolveLines(linesAuthoringJson(imported));
    expect(importedResolved.mathHash).toBe(originalResolved.mathHash);

    // Simulate Studio revision save/reopen via encodeEditor + decodeEditorJson + decodeLinesDraft.
    const reopened = decodeLinesDraft(decodeEditorJson(encodeEditor(imported)));
    const reopenedResolved = await resolveLines(linesAuthoringJson(reopened));
    expect(reopenedResolved.mathHash).toBe(originalResolved.mathHash);
  });
});
