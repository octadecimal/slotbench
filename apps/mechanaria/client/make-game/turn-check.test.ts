import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  compareTurnRuns,
  isImageBlankOrBlack,
  type TurnRunRecord,
} from "./turn-check.ts";

const baseRecord = (): TurnRunRecord => ({
  steps: [
    {
      atMs: 0,
      cursor: 0,
      lifecycle: "presenting",
      win: "0",
      balance: "99900",
      grid: [],
    },
    {
      atMs: 1200,
      cursor: 1,
      lifecycle: "presenting",
      win: "300",
      balance: "100200",
      grid: [],
    },
  ],
  finalModel: { "shown.win": "300", lifecycle: "idle" },
  sounds: [
    { sound: "reel-spin", atMs: 0 },
    { sound: "reel-stop", atMs: 500 },
  ],
  requests: ["POST /api/spin"],
  sameCanvas: true,
  reachedIdle: true,
  elapsedMs: 2000,
  consoleErrors: [],
  pageErrors: [],
  failedRequests: [],
  restLayout: { width: 844, height: 390 },
});

const okPicture = { different: 0, largest: 0, blankOrBlack: false };

describe("compareTurnRuns", () => {
  it("passes when baseline and turned runs match within 17 ms and pixel delta <= 2", () => {
    const turned: TurnRunRecord = {
      ...baseRecord(),
      steps: [
        { ...baseRecord().steps[0]!, atMs: 16 },
        { ...baseRecord().steps[1]!, atMs: 1217 },
      ],
      sounds: [
        { sound: "reel-spin", atMs: 0 },
        { sound: "reel-stop", atMs: 517 },
      ],
    };
    expect(
      compareTurnRuns(
        "big-win",
        { width: 844, height: 390 },
        baseRecord(),
        turned,
        { different: 5, largest: 2, blankOrBlack: false },
      ),
    ).toBeUndefined();
  });

  it("reports console, page, and failed-request errors in either run (B6)", () => {
    expect(
      compareTurnRuns(
        "loss",
        { width: 844, height: 390 },
        { ...baseRecord(), consoleErrors: ["boom in straight"] },
        baseRecord(),
        okPicture,
      ),
    ).toContain("boom in straight");

    expect(
      compareTurnRuns(
        "loss",
        { width: 844, height: 390 },
        { ...baseRecord(), failedRequests: ["GET /api/x (ERR_FAILED)"] },
        baseRecord(),
        okPicture,
      ),
    ).toContain("GET /api/x");

    expect(
      compareTurnRuns(
        "loss",
        { width: 844, height: 390 },
        baseRecord(),
        { ...baseRecord(), pageErrors: ["uncaught after turn"] },
        okPicture,
      ),
    ).toContain("uncaught after turn");
  });

  it("compares all requests by method and path (B6)", () => {
    const turned: TurnRunRecord = {
      ...baseRecord(),
      requests: ["POST /api/spin", "GET /api/extra"],
    };
    const result = compareTurnRuns(
      "win",
      { width: 844, height: 390 },
      baseRecord(),
      turned,
      okPicture,
    );
    expect(result).toContain("round win, 844 x 390:");
    expect(result).toContain("GET /api/extra");
  });

  it("reports a missing step, a shifted step, and a shifted or extra sound with round, size, and moment (B7)", () => {
    const missingStep: TurnRunRecord = {
      ...baseRecord(),
      steps: [baseRecord().steps[1]!],
    };
    const missingMsg = compareTurnRuns(
      "win",
      { width: 390, height: 844 },
      baseRecord(),
      missingStep,
      okPicture,
    );
    expect(missingMsg).toContain("round win, 390 x 844:");
    expect(missingMsg).toContain("missing");
    expect(missingMsg).toContain("0 ms");

    const shiftedStep: TurnRunRecord = {
      ...baseRecord(),
      steps: [
        baseRecord().steps[0]!,
        { ...baseRecord().steps[1]!, atMs: 1250 },
      ],
    };
    const shiftedStepMsg = compareTurnRuns(
      "win",
      { width: 390, height: 844 },
      baseRecord(),
      shiftedStep,
      okPicture,
    );
    expect(shiftedStepMsg).toContain("round win, 390 x 844:");
    expect(shiftedStepMsg).toContain("1,250 ms");
    expect(shiftedStepMsg).toContain("1,200 ms");

    const shiftedSound: TurnRunRecord = {
      ...baseRecord(),
      sounds: [
        { sound: "reel-spin", atMs: 0 },
        { sound: "reel-stop", atMs: 540 },
      ],
    };
    const shiftedSoundMsg = compareTurnRuns(
      "big-win",
      { width: 844, height: 390 },
      baseRecord(),
      shiftedSound,
      okPicture,
    );
    expect(shiftedSoundMsg).toContain("round big-win, 844 x 390:");
    expect(shiftedSoundMsg).toContain("reel-stop");
    expect(shiftedSoundMsg).toContain("540 ms");
    expect(shiftedSoundMsg).toContain("500 ms");

    const extraSound: TurnRunRecord = {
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
        extraSound,
        okPicture,
      ),
    ).toBe(
      "round big-win, 844 x 390: the sound reel-stop came once more after the turn at 2,300 ms",
    );
  });

  it("reports when a round never reaches idle in either run (B8)", () => {
    const stuckBase = compareTurnRuns(
      "feature",
      { width: 1280, height: 720 },
      { ...baseRecord(), reachedIdle: false, elapsedMs: 60000 },
      baseRecord(),
      okPicture,
    );
    expect(stuckBase).toContain("round feature, 1280 x 720:");
    expect(stuckBase).toContain("idle");

    const stuckTurned = compareTurnRuns(
      "feature",
      { width: 1280, height: 720 },
      baseRecord(),
      { ...baseRecord(), reachedIdle: false, elapsedMs: 60000 },
      okPicture,
    );
    expect(stuckTurned).toContain("round feature, 1280 x 720:");
    expect(stuckTurned).toContain("idle");
  });

  it("rejects resting picture delta > 2 and an all-black picture (B5, B9)", () => {
    expect(
      compareTurnRuns(
        "loss",
        { width: 768, height: 1024 },
        baseRecord(),
        baseRecord(),
        { different: 1, largest: 3, blankOrBlack: false },
      ),
    ).toContain("differs from opening in that layout");

    expect(
      compareTurnRuns(
        "loss",
        { width: 844, height: 390 },
        baseRecord(),
        baseRecord(),
        { different: 0, largest: 0, blankOrBlack: true },
      ),
    ).toContain("empty or all black");
  });

  it("treats both all-black and uniform page-background pictures as empty", async () => {
    const black = await sharp({
      create: {
        width: 8,
        height: 8,
        channels: 4,
        background: { r: 0, g: 0, b: 0, alpha: 1 },
      },
    })
      .png()
      .toBuffer();
    const blankBg = await sharp({
      create: {
        width: 8,
        height: 8,
        channels: 4,
        background: { r: 11, g: 20, b: 22, alpha: 1 },
      },
    })
      .png()
      .toBuffer();
    const drawn = await sharp(
      Buffer.from([
        11, 20, 22, 255, 255, 200, 50, 255, 11, 20, 22, 255, 11, 20, 22, 255,
      ]),
      { raw: { width: 2, height: 2, channels: 4 } },
    )
      .png()
      .toBuffer();
    expect(await isImageBlankOrBlack(black)).toBe(true);
    expect(await isImageBlankOrBlack(blankBg)).toBe(true);
    expect(await isImageBlankOrBlack(drawn)).toBe(false);
  });
});
