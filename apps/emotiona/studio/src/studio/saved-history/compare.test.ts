import { describe, expect, it } from "vitest";
import {
  decodeLinesDraft,
  defaultHoldSpinGridEffects,
  holdSpinModeId,
} from "../../model/lines-draft";
import { orchardLines } from "../../model/lines-starter";
import { orchardFreeSpins } from "../../model/orchard-free-spins";
import {
  defaultAnteBetMode,
  defaultBuyBonusMode,
} from "../../model/wager-modes";
import { classicWinRules } from "../../round-contract/win-rules";
import { adopt } from "./compare";

describe("saved-history compare adopt", () => {
  it("rejects adopting payouts when source.awards reference a symbol disabled in current", () => {
    const current = decodeLinesDraft({
      ...orchardLines,
      symbols: orchardLines.symbols.map((symbol) =>
        symbol.id === "cherry" ? { ...symbol, enabled: false } : symbol,
      ),
      strips: orchardLines.strips.map((strip) =>
        strip.map((id) => (id === "cherry" ? "lemon" : id)),
      ),
      awards: orchardLines.awards.filter(
        (award) => award.symbolId !== "cherry",
      ),
    });
    const source = decodeLinesDraft(orchardLines);

    expect(() => adopt(current, source, ["payouts"])).toThrow(
      "Enable the symbols used by these awards before adopting the paytable.",
    );
  });

  it("rejects adopting payouts without features when source has no winRules while current has freeSpins, holdSpin, or gridEffects", () => {
    const sourceWithoutWinRules = decodeLinesDraft(orchardLines);

    const withFreeSpins = decodeLinesDraft(orchardFreeSpins);
    expect(() =>
      adopt(withFreeSpins, sourceWithoutWinRules, ["payouts"]),
    ).toThrow(
      "This revision has no Win Rules. Also adopt Free Spins to remove the feature, or keep the current Paytable and win rules.",
    );

    const withHoldSpin = decodeLinesDraft({
      ...orchardLines,
      winRules: classicWinRules,
      holdSpin: {
        modeId: holdSpinModeId,
        priority: 0,
        symbolId: "bell",
        entryThreshold: 3,
        initialSpins: 3,
        carryTriggerHolds: true,
        initialMultiplier: 1,
        multiplierIncrement: 0,
      },
      modeOverrides: {
        [holdSpinModeId]: {
          gridEffects: defaultHoldSpinGridEffects("bell"),
        },
      },
    });
    expect(() =>
      adopt(withHoldSpin, sourceWithoutWinRules, ["payouts"]),
    ).toThrow(
      "This revision has no Win Rules. Also adopt Features to remove Hold & Spin, or keep the current Paytable and win rules.",
    );

    const withGridEffects = decodeLinesDraft({
      ...orchardLines,
      winRules: classicWinRules,
      gridEffects: {
        repeat: "cascade",
        limit: 2,
        refill: [["bell", 1]],
        actions: [],
      },
    });
    expect(() =>
      adopt(withGridEffects, sourceWithoutWinRules, ["payouts"]),
    ).toThrow(
      "This revision has no Win Rules. Also adopt Grid Effects to remove the feature, or keep the current Paytable and win rules.",
    );
  });

  it("cleans up orphaned Buy Bonus wagerModes when adopting features without freeSpins or holdSpin", () => {
    const ante = defaultAnteBetMode();
    const buyFs = defaultBuyBonusMode("free-spins");
    const buyHs = defaultBuyBonusMode(holdSpinModeId);

    const currentWithFs = decodeLinesDraft({
      ...orchardFreeSpins,
      wagerModes: [ante, buyFs],
      activeWagerModeId: buyFs.id,
      wagerTargets: {
        [buyFs.id]: orchardFreeSpins.targets,
      },
    });
    const sourceWithoutFs = {
      ...decodeLinesDraft(orchardLines),
      wagerModes: [ante, buyFs],
      activeWagerModeId: buyFs.id,
      wagerTargets: {
        [buyFs.id]: orchardLines.targets,
      },
    };

    const adoptedWithoutFs = adopt(currentWithFs, sourceWithoutFs, [
      "features",
    ]);
    expect(adoptedWithoutFs.freeSpins).toBeUndefined();
    expect(adoptedWithoutFs.wagerModes).toEqual([ante]);
    expect(adoptedWithoutFs.activeWagerModeId).toBeUndefined();
    expect(adoptedWithoutFs.wagerTargets).toBeUndefined();

    const currentWithHs = decodeLinesDraft({
      ...orchardLines,
      winRules: classicWinRules,
      holdSpin: {
        modeId: holdSpinModeId,
        priority: 0,
        symbolId: "bell",
        entryThreshold: 3,
        initialSpins: 3,
        carryTriggerHolds: true,
        initialMultiplier: 1,
        multiplierIncrement: 0,
      },
      modeOverrides: {
        [holdSpinModeId]: {
          gridEffects: defaultHoldSpinGridEffects("bell"),
        },
      },
      wagerModes: [ante, buyHs],
      activeWagerModeId: buyHs.id,
    });
    const sourceWithoutHs = {
      ...decodeLinesDraft(orchardLines),
      wagerModes: [ante, buyHs],
      activeWagerModeId: buyHs.id,
    };

    const adoptedWithoutHs = adopt(currentWithHs, sourceWithoutHs, [
      "features",
    ]);
    expect(adoptedWithoutHs.holdSpin).toBeUndefined();
    expect(adoptedWithoutHs.wagerModes).toEqual([ante]);
    expect(adoptedWithoutHs.activeWagerModeId).toBeUndefined();
  });
});
