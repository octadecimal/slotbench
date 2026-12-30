import { describe, expect, it } from "vitest";
import { baseWager } from "../round-contract/composed";
import {
  decodeLinesDraft,
  defaultHoldSpinGridEffects,
  holdSpinModeId,
} from "./lines-draft";
import { orchardLines } from "./lines-starter";
import { orchardFreeSpins } from "./orchard-free-spins";
import { countStops } from "./reel-constraints";
import { cellWeightRows } from "./reel-source";
import {
  WAGER_MODES_UI_ENABLED,
  activeWagerMicros,
  activeWagerMode,
  boostAnteTriggerReels,
  cleanupOrphanedWagerModes,
  defaultAnteBetMode,
  defaultBuyBonusMode,
  enabledWagerModes,
  formatWagerMultiple,
  maxPossibleRtpRatio,
  parseWagerMultipleToMicros,
  readSnapshotWagerCost,
  sharedFeatureNoticeModes,
} from "./wager-modes";

describe("wager-modes helpers and UI gate", () => {
  it("enables WAGER_MODES_UI_ENABLED in Slice 6", () => {
    expect(WAGER_MODES_UI_ENABLED).toBe(true);
  });

  it("returns referentially stable enabledWagerModes and resolves active wager mode & micros", () => {
    const base = decodeLinesDraft(orchardFreeSpins);
    expect(enabledWagerModes(base)).toEqual([]);
    expect(activeWagerMode(base)).toBeUndefined();
    expect(activeWagerMicros(base)).toBe(baseWager);

    const ante = defaultAnteBetMode();
    const buyFs = defaultBuyBonusMode("free-spins");
    const disabledBuy = { ...buyFs, id: "buy-fs-off", enabled: false };
    const withModes = decodeLinesDraft({
      ...base,
      wagerModes: [ante, buyFs, disabledBuy],
      activeWagerModeId: buyFs.id,
    });

    const firstList = enabledWagerModes(withModes);
    const secondList = enabledWagerModes(withModes);
    expect(firstList).toBe(secondList);
    expect(firstList.map((m) => m.id)).toEqual([ante.id, buyFs.id]);
    expect(activeWagerMode(withModes)?.id).toBe(buyFs.id);
    expect(activeWagerMicros(withModes)).toBe(100_000_000n);
    expect(activeWagerMode(withModes, "base")).toBeUndefined();
    expect(activeWagerMicros(withModes, "base")).toBe(baseWager);
    expect(activeWagerMode(withModes, ante.id)?.id).toBe(ante.id);
    expect(activeWagerMicros(withModes, ante.id)).toBe(1_250_000n);
  });

  it("formats and parses exact wager multipliers and computes maxPossibleRtpRatio", () => {
    expect(formatWagerMultiple("1000000")).toBe("1×");
    expect(formatWagerMultiple("1250000")).toBe("1.25×");
    expect(formatWagerMultiple("100000000")).toBe("100×");
    expect(formatWagerMultiple(80_000_000n)).toBe("80×");

    expect(parseWagerMultipleToMicros("1.25")).toBe("1250000");
    expect(parseWagerMultipleToMicros("100×")).toBe("100000000");
    expect(parseWagerMultipleToMicros("10000")).toBe("10000000000");
    expect(parseWagerMultipleToMicros("0.5")).toBeNull();
    expect(parseWagerMultipleToMicros("10001")).toBeNull();
    expect(parseWagerMultipleToMicros("abc")).toBeNull();

    expect(maxPossibleRtpRatio(50_000_000n, 100_000_000n)).toBeCloseTo(0.5, 6);
    expect(maxPossibleRtpRatio(500_000_000n, 100_000_000n)).toBeCloseTo(5.0, 6);
    expect(maxPossibleRtpRatio(50_000_000n, 0n)).toBe(0);
  });

  it("boostAnteTriggerReels boosts trigger symbol on cyclic strips without touching Base", () => {
    const ante = defaultAnteBetMode();
    const draft = decodeLinesDraft({
      ...orchardFreeSpins,
      wagerModes: [ante],
    });
    const baseStarCounts = draft.strips.map((strip) =>
      countStops(strip, "star"),
    );

    const boosted = decodeLinesDraft(boostAnteTriggerReels(draft, ante.id));

    // Base strips are 100% untouched
    expect(boosted.strips).toEqual(draft.strips);
    // Ante Bet reels override is detached and has strictly more trigger stops per reel
    const anteStrips = boosted.modeOverrides?.[ante.id]?.reels?.strips;
    expect(anteStrips).toBeDefined();
    for (let r = 0; r < draft.strips.length; r += 1) {
      expect(countStops(anteStrips![r]!, "star")).toBeGreaterThan(
        baseStarCounts[r]!,
      );
    }
  });

  it("boostAnteTriggerReels boosts trigger weight on independent cell weights without touching Base", () => {
    const ante = defaultAnteBetMode();
    const base = decodeLinesDraft(orchardFreeSpins);
    const weights = cellWeightRows(base).map(
      ([id, w]) => [id, id === "star" ? 4 : w] as const,
    );
    const draft = decodeLinesDraft({
      ...base,
      source: "independent",
      cellWeights: weights,
      wagerModes: [ante],
    });

    const boosted = decodeLinesDraft(boostAnteTriggerReels(draft, ante.id));
    expect(cellWeightRows(boosted).find(([id]) => id === "star")?.[1]).toBe(4);
    const anteStarWeight = boosted.modeOverrides?.[
      ante.id
    ]?.reels?.cellWeights?.find(([id]) => id === "star")?.[1];
    expect(anteStarWeight).toBeGreaterThan(4);
  });

  it("boostAnteTriggerReels throws a clear error when no features are enabled", () => {
    const ante = defaultAnteBetMode();
    const draft = decodeLinesDraft({
      ...orchardLines,
      wagerModes: [ante],
    });
    expect(() => boostAnteTriggerReels(draft, ante.id)).toThrow(
      /Enable Free Spins or Hold & Spin/u,
    );
  });

  it("cleanupOrphanedWagerModes prunes orphaned Buy Bonus, triggerOverrides, wagerTargets, and activeWagerModeId", () => {
    const ante = {
      ...defaultAnteBetMode(),
      triggerOverrides: { "free-spins": 2, [holdSpinModeId]: 2 },
    };
    const buyFs = defaultBuyBonusMode("free-spins");
    const buyHs = defaultBuyBonusMode(holdSpinModeId);

    const draft = decodeLinesDraft({
      ...orchardFreeSpins,
      holdSpin: {
        modeId: holdSpinModeId,
        priority: 50,
        symbolId: "bell",
        entryThreshold: 3,
        initialSpins: 3,
        carryTriggerHolds: true,
        initialMultiplier: 1,
        multiplierIncrement: 0,
      },
      modeOverrides: {
        ...orchardFreeSpins.modeOverrides,
        [holdSpinModeId]: {
          gridEffects: defaultHoldSpinGridEffects("bell"),
        },
      },
      wagerModes: [ante, buyFs, buyHs],
      activeWagerModeId: buyHs.id,
      wagerTargets: {
        [buyFs.id]: orchardFreeSpins.targets,
        [buyHs.id]: orchardFreeSpins.targets,
      },
    });

    // Simulate removing Hold & Spin
    const withoutHsRaw = { ...draft };
    delete (withoutHsRaw as { holdSpin?: unknown }).holdSpin;
    const cleaned = cleanupOrphanedWagerModes(withoutHsRaw);

    expect(cleaned.wagerModes?.map((m) => m.id)).toEqual([ante.id, buyFs.id]);
    const cleanedAnte = cleaned.wagerModes?.find((m) => m.id === ante.id);
    expect(
      cleanedAnte?.kind === "ante-bet"
        ? cleanedAnte.triggerOverrides
        : undefined,
    ).toEqual({ "free-spins": 2 });
    expect(Object.keys(cleaned.wagerTargets ?? {})).toEqual([buyFs.id]);
    expect(cleaned.activeWagerModeId).toBeUndefined();

    // Shared feature notice lists Base + enabled Ante Bet
    expect(sharedFeatureNoticeModes(cleaned, buyFs)).toEqual([
      "Base (1×)",
      "Ante Bet (1.25×)",
    ]);
  });

  it("accepts canonical legacy base snapshots and rejects truncated or unknown ones", () => {
    const validLegacy: readonly unknown[][] = [
      ["emotiona-lines-math", 1, 2, 3, 4, "base", [], [], [], []],
      ["emotiona-win-rules-math", 4, [], {}],
      ["emotiona-free-spins-math", 1, 2, 3, 4],
      ["emotiona-grid-effects-math", 1, 2, 3],
    ];
    for (const tuple of validLegacy) {
      expect(readSnapshotWagerCost({ snapshot: tuple })).toBe(baseWager);
      expect(
        readSnapshotWagerCost({
          snapshot: ["emotiona-maximum-return-math", tuple, {}],
        }),
      ).toBe(baseWager);
    }

    const malformed: unknown[] = [
      null,
      {},
      { snapshot: null },
      { snapshot: [] },
      { snapshot: ["emotiona-lines-math"] },
      { snapshot: ["emotiona-win-rules-math", 4, []] },
      { snapshot: ["emotiona-free-spins-math", 1, 2] },
      { snapshot: ["emotiona-grid-effects-math", 1, 2] },
      { snapshot: ["emotiona-unknown-math", 1, 2] },
    ];
    for (const input of malformed) {
      expect(() => readSnapshotWagerCost(input)).toThrow();
    }
  });
});
