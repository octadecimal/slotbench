import { describe, expect, it } from "vitest";
import { compareTurnRuns, type TurnRunRecord } from "./turn-check.ts";

const baseRecord = (): TurnRunRecord => ({
  steps: [{ cursor: 1, lifecycle: "presenting", win: "0" }],
  finalModel: { "shown.win": "300", lifecycle: "idle" },
  sounds: [
    { sound: "reel-spin", atMs: 0 },
    { sound: "reel-stop", atMs: 500 },
  ],
  requests: 1,
  sameCanvas: true,
  consoleErrors: [],
  pageErrors: [],
  failedRequests: [],
  restLayout: { width: 844, height: 390 },
});

const okPicture = { different: 0, largest: 0, blankOrBlack: false };

describe("compareTurnRuns", () => {
  it("passes when baseline and turned runs match and the resting picture is valid", () => {
    expect(
      compareTurnRuns(
        "big-win",
        { width: 844, height: 390 },
        baseRecord(),
        baseRecord(),
        okPicture,
      ),
    ).toBeUndefined();
  });

  it("reports a sound difference with its name and time in plain words", () => {
    const turned: TurnRunRecord = {
      ...baseRecord(),
      sounds: [
        { sound: "reel-spin", atMs: 0 },
        { sound: "reel-stop", atMs: 500 },
        { sound: "reel-stop", atMs: 2300 },
      ],
    };
    expect(
      compareTurnRuns(
        "big-win",
        { width: 844, height: 390 },
        baseRecord(),
        turned,
        okPicture,
      ),
    ).toBe(
      "round big-win, 844 x 390: the sound reel-stop came once more after the turn at 2,300 ms",
    );
  });

  it("reports a round step/model difference", () => {
    const turned: TurnRunRecord = {
      ...baseRecord(),
      finalModel: { "shown.win": "0", lifecycle: "idle" },
    };
    expect(
      compareTurnRuns(
        "win",
        { width: 390, height: 844 },
        baseRecord(),
        turned,
        okPicture,
      ),
    ).toContain("round win, 390 x 844:");
  });

  it("reports a resting picture difference and an all-black picture", () => {
    expect(
      compareTurnRuns(
        "loss",
        { width: 768, height: 1024 },
        baseRecord(),
        baseRecord(),
        { different: 12, largest: 255, blankOrBlack: false },
      ),
    ).toContain("differs from opening in that layout");

    expect(
      compareTurnRuns(
        "loss",
        { width: 768, height: 1024 },
        baseRecord(),
        baseRecord(),
        { different: 0, largest: 0, blankOrBlack: true },
      ),
    ).toContain("empty or all black");
  });
});
