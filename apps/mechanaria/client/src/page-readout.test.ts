import { describe, expect, it } from "vitest";
import { standsFromLastRound } from "./check-celebration.ts";
import { createPageResult } from "./page-readout.ts";

/** A model, a counter and reels that the test moves by hand. */
function page() {
  const model: Record<string, string | boolean | number> = {
    lifecycle: "idle",
    "settled.win": "0",
    "settled.aboveBet": false,
    "settled.bet": "100",
    "round.cursor": 0,
  };
  const counter = {
    shownAmount: "0",
    isCounting: false,
    isLeaving: false,
    landsIn: -1,
  };
  const running = {
    read: (field: string) => counter[field as keyof typeof counter],
  };
  const targets = {
    counter: { offer: { reads: { shownAmount: 1 } }, running },
    reels: { offer: { reads: { landsIn: 1 } }, running },
  };
  const read = createPageResult(
    { read: (field: string) => model[field] ?? "" },
    targets,
  );
  return {
    /** What stands after the model and the parts have become this. */
    at(
      lifecycle: "idle" | "waiting" | "presenting",
      parts: Partial<typeof counter> = {},
      win?: number,
    ) {
      model["lifecycle"] = lifecycle;
      Object.assign(counter, parts);
      if (win !== undefined) {
        model["settled.win"] = String(win);
        model["settled.aboveBet"] = win > 100;
      }
      const { shownWin, word, counting } = read();
      return shownWin === 0 ? "" : `${word} ${shownWin}${counting ? "…" : ""}`;
    },
  };
}

/** A page where a win of 500 stands. */
function afterAWin() {
  const one = page();
  one.at("presenting", { shownAmount: "500" }, 500);
  expect(one.at("idle")).toBe("Win 500");
  return one;
}

describe("the last win while the next spin rolls", () => {
  it("stands until the last reel has landed, then leaves without a win", () => {
    const one = afterAWin();
    // The counter lets the old amount go as the next round is asked for.
    expect(one.at("waiting", { shownAmount: "500", isLeaving: true })).toBe(
      "Win 500",
    );
    expect(one.at("waiting", { shownAmount: "0", isLeaving: false })).toBe(
      "Win 500",
    );
    expect(one.at("presenting", { landsIn: 900 }, 0)).toBe("Win 500");
    expect(one.at("presenting", { landsIn: 0 })).toBe("Win 500");
    expect(one.at("presenting", { landsIn: -1 })).toBe("");
    expect(one.at("idle")).toBe("");
  });

  it("keeps its word and amount until the new one is there", () => {
    const one = afterAWin();
    one.at("waiting", { shownAmount: "0", landsIn: 900 });
    expect(one.at("presenting", {}, 80)).toBe("Win 500");
    // Landed, and the round pays, but has no amount yet.
    expect(one.at("presenting", { landsIn: -1 })).toBe("Win 500");
    expect(one.at("presenting", { shownAmount: "20", isCounting: true })).toBe(
      "Returned 20…",
    );
    expect(one.at("idle", { shownAmount: "80", isCounting: false })).toBe(
      "Returned 80",
    );
  });

  it("does not take the amount that still leaves for a new one", () => {
    const one = afterAWin();
    one.at("waiting", { shownAmount: "500", isLeaving: true, landsIn: 900 });
    expect(one.at("presenting", { landsIn: -1 }, 0)).toBe("");
  });

  it("stays when the spin is refused, also into the next one", () => {
    const one = afterAWin();
    // The reels may have rolled for a round that then never came.
    one.at("waiting", { shownAmount: "0", landsIn: 900 });
    expect(one.at("idle", { landsIn: -1 })).toBe("Win 500");
    expect(one.at("idle")).toBe("Win 500");
    expect(one.at("waiting", { landsIn: 900 })).toBe("Win 500");
    expect(one.at("presenting", { landsIn: -1 }, 0)).toBe("");
  });

  it("is gone when the demo starts over", () => {
    const one = afterAWin();
    one.at("waiting", { shownAmount: "0", landsIn: 900 });
    one.at("idle", { landsIn: -1 });
    // A session that starts forgets the last payout.
    expect(one.at("idle", {}, 0)).toBe("");
  });

  it("leaves the place empty after a round without a win", () => {
    const one = page();
    one.at("presenting", {}, 0);
    one.at("idle");
    expect(one.at("waiting", { landsIn: 900 })).toBe("");
  });
});

describe("what the celebration check lets stand of the last round", () => {
  const last = { word: "Win", amount: "$5.00", counting: false };
  const rolling = { landed: false, mayWait: false };

  it("is its exact words, while the reels roll", () => {
    expect(standsFromLastRound(last, last, rolling)).toBe(true);
  });

  it.each([
    ["another amount", { ...last, amount: "$5.01" }, rolling],
    ["another word", { ...last, word: "Returned" }, rolling],
    ["an amount that moves", { ...last, counting: true }, rolling],
    ["an amount after the landing", last, { ...rolling, landed: true }],
  ])("is not %s", (_case, shown, when) => {
    expect(standsFromLastRound(shown, last, when)).toBe(false);
  });
});
