import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  compareRotateRuns,
  isImageBlankOrBlack,
  saveFailurePictures,
  type RotateRunRecord,
} from "./rotate-check.ts";

const baseRecord = (): RotateRunRecord => ({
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

describe("compareRotateRuns", () => {
  it("passes when baseline and rotated runs match within 17 ms and pixel delta <= 2", () => {
    const rotated: RotateRunRecord = {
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
      compareRotateRuns(
        "big-win",
        { width: 844, height: 390 },
        baseRecord(),
        rotated,
        { different: 5, largest: 2, blankOrBlack: false },
      ),
    ).toBeUndefined();
  });

  it("reports console, page, and failed-request errors in either run (B6)", () => {
    expect(
      compareRotateRuns(
        "loss",
        { width: 844, height: 390 },
        { ...baseRecord(), consoleErrors: ["boom in straight"] },
        baseRecord(),
        okPicture,
      ),
    ).toContain("boom in straight");

    expect(
      compareRotateRuns(
        "loss",
        { width: 844, height: 390 },
        { ...baseRecord(), failedRequests: ["GET /api/x (ERR_FAILED)"] },
        baseRecord(),
        okPicture,
      ),
    ).toContain("GET /api/x");

    expect(
      compareRotateRuns(
        "loss",
        { width: 844, height: 390 },
        baseRecord(),
        { ...baseRecord(), pageErrors: ["uncaught after rotating"] },
        okPicture,
      ),
    ).toContain("uncaught after rotating");
  });

  it("compares all requests by method and path (B6)", () => {
    const rotated: RotateRunRecord = {
      ...baseRecord(),
      requests: ["POST /api/spin", "GET /api/extra"],
    };
    const result = compareRotateRuns(
      "win",
      { width: 844, height: 390 },
      baseRecord(),
      rotated,
      okPicture,
    );
    expect(result).toContain("round win, 844 x 390:");
    expect(result).toContain("GET /api/extra");
  });

  it("reports a missing step, a shifted step, and a shifted or extra sound with round, size, and moment (B7)", () => {
    const missingStep: RotateRunRecord = {
      ...baseRecord(),
      steps: [baseRecord().steps[1]!],
    };
    const missingMsg = compareRotateRuns(
      "win",
      { width: 390, height: 844 },
      baseRecord(),
      missingStep,
      okPicture,
    );
    expect(missingMsg).toContain("round win, 390 x 844:");
    expect(missingMsg).toContain("missing");
    expect(missingMsg).toContain("0 ms");

    const shiftedStep: RotateRunRecord = {
      ...baseRecord(),
      steps: [
        baseRecord().steps[0]!,
        { ...baseRecord().steps[1]!, atMs: 1250 },
      ],
    };
    const shiftedStepMsg = compareRotateRuns(
      "win",
      { width: 390, height: 844 },
      baseRecord(),
      shiftedStep,
      okPicture,
    );
    expect(shiftedStepMsg).toContain("round win, 390 x 844:");
    expect(shiftedStepMsg).toContain("1,250 ms");
    expect(shiftedStepMsg).toContain("1,200 ms");

    const shiftedSound: RotateRunRecord = {
      ...baseRecord(),
      sounds: [
        { sound: "reel-spin", atMs: 0 },
        { sound: "reel-stop", atMs: 540 },
      ],
    };
    const shiftedSoundMsg = compareRotateRuns(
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

    const extraSound: RotateRunRecord = {
      ...baseRecord(),
      sounds: [
        { sound: "reel-spin", atMs: 0 },
        { sound: "reel-stop", atMs: 500 },
        { sound: "reel-stop", atMs: 2300 },
      ],
    };
    expect(
      compareRotateRuns(
        "big-win",
        { width: 844, height: 390 },
        baseRecord(),
        extraSound,
        okPicture,
      ),
    ).toBe(
      "round big-win, 844 x 390: the sound reel-stop came once more after rotation at 2,300 ms",
    );
  });

  it("reports when a round never reaches idle in either run (B8)", () => {
    const stuckBase = compareRotateRuns(
      "feature",
      { width: 1280, height: 720 },
      { ...baseRecord(), reachedIdle: false, elapsedMs: 60000 },
      baseRecord(),
      okPicture,
    );
    expect(stuckBase).toContain("round feature, 1280 x 720:");
    expect(stuckBase).toContain("idle");

    const stuckRotated = compareRotateRuns(
      "feature",
      { width: 1280, height: 720 },
      baseRecord(),
      { ...baseRecord(), reachedIdle: false, elapsedMs: 60000 },
      okPicture,
    );
    expect(stuckRotated).toContain("round feature, 1280 x 720:");
    expect(stuckRotated).toContain("idle");
  });

  it("rejects resting picture delta > 2 and an all-black picture (B5, B9)", () => {
    expect(
      compareRotateRuns(
        "loss",
        { width: 768, height: 1024 },
        baseRecord(),
        baseRecord(),
        {
          different: 1,
          largest: 3,
          blankOrBlack: false,
          savedDir: "/tmp/rotate-diff/loss-768x1024",
        },
      ),
    ).toContain("pictures saved in /tmp/rotate-diff/loss-768x1024");

    expect(
      compareRotateRuns(
        "loss",
        { width: 844, height: 390 },
        baseRecord(),
        baseRecord(),
        { different: 0, largest: 0, blankOrBlack: true },
      ),
    ).toContain("empty or all black");
  });

  it("saves baseline, rotated, and highlighted diff PNGs on picture failure", async () => {
    const base = await sharp(
      Buffer.from([
        40, 80, 120, 255, 40, 80, 120, 255, 40, 80, 120, 255, 40, 80, 120, 255,
      ]),
      { raw: { width: 2, height: 2, channels: 4 } },
    )
      .png()
      .toBuffer();
    const rotated = await sharp(
      Buffer.from([
        40, 80, 120, 255, 40, 80, 130, 255, 40, 80, 120, 255, 40, 80, 120, 255,
      ]),
      { raw: { width: 2, height: 2, channels: 4 } },
    )
      .png()
      .toBuffer();
    const dir = await mkdtemp(join(tmpdir(), "mechanaria-rotate-save-test-"));
    try {
      await saveFailurePictures(dir, base, rotated);
      expect(existsSync(join(dir, "baseline.png"))).toBe(true);
      expect(existsSync(join(dir, "rotated.png"))).toBe(true);
      expect(existsSync(join(dir, "diff.png"))).toBe(true);
      const { data } = await sharp(join(dir, "diff.png"))
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      // Pixel 0 is unchanged (dimmed baseline); pixel 1 differs by 10 > 2 (bright red).
      expect(data[0]).toBe(10);
      expect(data[4]).toBe(255);
      expect(data[5]).toBe(0);
      expect(data[6]).toBe(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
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
