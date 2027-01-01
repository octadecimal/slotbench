import { describe, expect, it } from "vitest";
import type { ChoreographyStep } from "./choreography";
import { stepMotion } from "./motion";

const before = [["cherry", "lemon"]];
const after = [["cherry", null]];
const cells = {
  heldCells: new Set<string>(),
  featureHeldCells: new Set<string>(),
  lockedValues: new Map<string, bigint>(),
};

function step(operation: string): ChoreographyStep {
  return {
    ...cells,
    kind: "grid-effect",
    inFeature: false,
    isReveal: false,
    motion: { operation, beforeGrid: before, newlyLockedCells: new Set() },
    grid: after,
    winCells: new Set(),
    winLines: [],
    changedCells: new Set(["0,1"]),
    hudBadge: "",
    hudText: "",
    hudMetaLabel: "",
    hudMetaValue: "",
    amountText: "",
    amountTone: "none",
    outcomeSub: "",
    chips: [],
    isWin: false,
  };
}

function beats(operation: string, nextOperation?: string) {
  return stepMotion(step(operation), cells, undefined, 1, nextOperation).map(
    (beat) => beat.frame.motionBeat,
  );
}

describe("collect and remove beats", () => {
  it.each(["collect", "remove"])(
    "settles %s unless the next step animates its post-effect grid",
    (operation) => {
      expect(beats(operation)).toEqual(["effect", "settle"]);
      expect(beats(operation, "hold")).toEqual(["effect", "settle"]);
      expect(beats(operation, "cascade")).toEqual(["effect"]);
      expect(beats(operation, "refill")).toEqual(["effect"]);
    },
  );

  it("leaves other effects at one beat", () => {
    expect(beats("mystery")).toEqual(["effect"]);
  });
});

it("cues exactly the moved reels before shifting them together and settling", () => {
  const grid = [["M"], ["M"], ["M"], ["M"]];
  const shifted: ChoreographyStep = {
    ...step("reel-shift"),
    grid,
    motion: {
      operation: "reel-shift",
      beforeGrid: grid,
      newlyLockedCells: new Set(),
      reelShift: { reels: [1, 3], runningTotal: 4_000_000n },
    },
    changedCells: new Set(["1,0", "3,0"]),
  };
  const motion = stepMotion(shifted, cells, undefined, 1, undefined);
  expect(motion.map(({ frame }) => frame.motionBeat)).toEqual([
    "highlight",
    "drop",
    "settle",
  ]);
  expect(motion[0]?.frame.changedCells).toEqual(new Set(["1,0", "3,0"]));
  expect(motion[0]?.frame.grid).toBe(grid);
  const moving = motion[1]?.frame.cellMotions;
  expect(moving?.get("0,0")?.durationMs).toBe(0);
  expect(moving?.get("1,0")).toMatchObject({
    kind: "fall",
    delayMs: 0,
    dropRows: 1,
  });
  expect(moving?.get("3,0")).toEqual(moving?.get("1,0"));
});
