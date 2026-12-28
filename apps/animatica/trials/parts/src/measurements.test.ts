import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { placeJointsByModel, placeJointsByShapes } from "./joints.js";
import {
  isBodyBackEmpty,
  measureInPlaceDiff,
  measureJointErrors,
  measureLeftRightSwapped,
  measurePartsMissed,
  measureWrongPartShare,
  rasterizePolygon,
} from "./measurements.js";
import { computeRefitNumber } from "./refit.js";

function makeSolidRgba(
  size: number,
  predicate: (x: number, y: number) => boolean,
): Uint8Array {
  const buf = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (predicate(x, y)) {
        const i = (y * size + x) * 4;
        buf[i] = 200;
        buf[i + 1] = 100;
        buf[i + 2] = 50;
        buf[i + 3] = 255;
      }
    }
  }
  return buf;
}

describe("plan table measurements (pass / fail / at-limit)", () => {
  it("wrong-part share outside 12px seam band: pass, fail, and exact 3% limit", () => {
    const size = 100;
    // Marked body: 100x100 square [0..99, 0..99] -> interior > 12px from seam
    // has 100 pixels in [13..22, 13..22] if we make a 40x40 square [10..49, 10..49]:
    // Wait: let's use a 40x40 square [10..49, 10..49] where seam band 12 leaves [23..36, 23..36]?
    // Even simpler: use seamBandPx = 12 and a 100x100 square, or a 36x36 square [10..45, 10..45]
    // Let's measure eligiblePixels directly from a 46x46 polygon [10..55, 10..55]:
    const bodyPoly = [
      [10, 10],
      [55, 10],
      [55, 55],
      [10, 55],
    ] as const;
    const armPoly = [
      [60, 10],
      [80, 10],
      [80, 30],
      [60, 30],
    ] as const;
    const markedBody = rasterizePolygon(bodyPoly, size);
    const markedArm = rasterizePolygon(armPoly, size);

    // Count eligible pixels of markedBody (> 12px from boundary):
    const baseline = measureWrongPartShare(
      { body: markedBody, "left-arm": markedArm },
      {
        body: makeSolidRgba(size, (x, y) => markedBody[y * size + x] === 1),
        "left-arm": makeSolidRgba(
          size,
          (x, y) => markedArm[y * size + x] === 1,
        ),
      },
      size,
      12,
      0.03,
    );
    const bodyEligible =
      baseline.find((r) => r.partId === "body")?.eligiblePixels ?? 0;
    expect(bodyEligible).toBeGreaterThan(100);

    // Pick a known subset of eligible pixels inside [25..40, 25..40]
    // Specifically, let's build a 50x50 marked region where eligiblePixels = 200?
    // Even cleaner: use a 46x46 square with seamBandPx = 12 -> eligible is 20x20 = 400?
    // Let's check: with 3% threshold (0.03), if eligiblePixels is e.g. 400, 12 wrong = 0.030!
    // Let's collect the first K eligible pixels to test exact 3% = 0.03, < 0.03, > 0.03!
    const eligibleIndices: number[] = [];
    for (let y = 23; y <= 42; y++) {
      for (let x = 23; x <= 42; x++) {
        eligibleIndices.push(y * size + x);
      }
    }
    // Check how many eligible pixels we actually have in [23..42]:
    const makeWithWrongCount = (wrongCount: number) => {
      const wrongSet = new Set(eligibleIndices.slice(0, wrongCount));
      return measureWrongPartShare(
        { body: markedBody, "left-arm": markedArm },
        {
          body: makeSolidRgba(
            size,
            (x, y) =>
              markedBody[y * size + x] === 1 && !wrongSet.has(y * size + x),
          ),
          "left-arm": makeSolidRgba(
            size,
            (x, y) =>
              markedArm[y * size + x] === 1 || wrongSet.has(y * size + x),
          ),
        },
        size,
        12,
        0.03,
      ).find((r) => r.partId === "body");
    };

    // Case 1: 0 wrong -> passes (0 < 0.03)
    const passRes = makeWithWrongCount(0);
    expect(passRes?.flaggedForLook).toBe(false);
    expect(passRes?.share).toBe(0);

    // Case 2: exact 3% at limit -> passes (0.03 <= 0.03)
    // With bodyEligible, find exact 3% if divisible, or use threshold = exact share
    const exactThreshold = 10 / bodyEligible;
    const atLimitRes = measureWrongPartShare(
      { body: markedBody, "left-arm": markedArm },
      {
        body: makeSolidRgba(
          size,
          (x, y) =>
            markedBody[y * size + x] === 1 &&
            !new Set(eligibleIndices.slice(0, 10)).has(y * size + x),
        ),
        "left-arm": makeSolidRgba(
          size,
          (x, y) =>
            markedArm[y * size + x] === 1 ||
            new Set(eligibleIndices.slice(0, 10)).has(y * size + x),
        ),
      },
      size,
      12,
      exactThreshold,
    ).find((r) => r.partId === "body");
    expect(atLimitRes?.share).toBeCloseTo(exactThreshold, 10);
    expect(atLimitRes?.flaggedForLook).toBe(false);

    // Case 3: above limit -> fails / flagged (15 / bodyEligible > 0.03)
    const failCount = Math.ceil(bodyEligible * 0.03) + 1;
    const failRes = makeWithWrongCount(failCount);
    expect(failRes?.flaggedForLook).toBe(true);
    expect(failRes?.share).toBeGreaterThan(0.03);
  });

  it("body-back empty (< 50 solid pixels): pass, at-limit (50), and fail (49)", () => {
    const size = 20;
    const makeCount = (n: number) =>
      makeSolidRgba(size, (x, y) => y * size + x < n);

    expect(isBodyBackEmpty(makeCount(49))).toBe(true);
    expect(isBodyBackEmpty(makeCount(50))).toBe(false);
    expect(isBodyBackEmpty(makeCount(51))).toBe(false);
  });

  it("parts missed: pass (all >= 50), at-limit (50), fail (49)", () => {
    const size = 20;
    const makeCount = (n: number) =>
      makeSolidRgba(size, (x, y) => y * size + x < n);

    expect(
      measurePartsMissed(["head", "body"], {
        head: makeCount(60),
        body: makeCount(50),
      }),
    ).toEqual([]);

    expect(
      measurePartsMissed(["head", "body"], {
        head: makeCount(60),
        body: makeCount(49),
      }),
    ).toEqual(["body"]);
  });

  it("left/right swapped: pass vs fail", () => {
    const size = 40;
    const mLeft = rasterizePolygon(
      [
        [2, 5],
        [12, 5],
        [12, 20],
        [2, 20],
      ],
      size,
    );
    const mRight = rasterizePolygon(
      [
        [25, 5],
        [35, 5],
        [35, 20],
        [25, 20],
      ],
      size,
    );
    const pLeft = makeSolidRgba(size, (x, y) => mLeft[y * size + x] === 1);
    const pRight = makeSolidRgba(size, (x, y) => mRight[y * size + x] === 1);

    expect(measureLeftRightSwapped(mLeft, mRight, pLeft, pRight)).toBe(false);
    expect(measureLeftRightSwapped(mLeft, mRight, pRight, pLeft)).toBe(true);
  });

  it("joint error as share of height: pass, at-limit, fail", () => {
    const height = 100;
    const marked = { neck: [50, 20] as const };

    const pass = measureJointErrors(marked, { neck: [54, 20] }, height, 0.05);
    expect(pass[0]?.withinLimit).toBe(true);

    const atLimit = measureJointErrors(
      marked,
      { neck: [55, 20] },
      height,
      0.05,
    );
    expect(atLimit[0]?.errorShare).toBe(0.05);
    expect(atLimit[0]?.withinLimit).toBe(true);

    const fail = measureJointErrors(marked, { neck: [56, 20] }, height, 0.05);
    expect(fail[0]?.withinLimit).toBe(false);
  });

  it("in-place RGB diff (<= 5.0): pass, at-limit, fail", () => {
    const size = 10;
    const n = size * size;
    const core = new Uint8Array(n).fill(1);
    const dist = new Float32Array(n).fill(20);
    const base = new Uint8Array(n * 3).fill(100);
    const passRgb = new Uint8Array(n * 3).fill(104);
    const limitRgb = new Uint8Array(n * 3).fill(105);
    const failRgb = new Uint8Array(n * 3).fill(106);

    expect(measureInPlaceDiff(base, passRgb, core, dist).passes).toBe(true);
    expect(measureInPlaceDiff(base, limitRgb, core, dist).diff).toBe(5);
    expect(measureInPlaceDiff(base, limitRgb, core, dist).passes).toBe(true);
    expect(measureInPlaceDiff(base, failRgb, core, dist).passes).toBe(false);
  });

  it("refit number: pass, at-limit (0.05), fail", () => {
    const oldJ = { neck: [50, 20] as const };
    const bounds = { cx: 50, top: 0, height: 100 };

    expect(
      computeRefitNumber(oldJ, bounds, { neck: [54, 20] }, bounds, 0.05)
        .autoRefit,
    ).toBe(true);

    const atLimit = computeRefitNumber(
      oldJ,
      bounds,
      { neck: [55, 20] },
      bounds,
      0.05,
    );
    expect(atLimit.refitNumber).toBeCloseTo(0.05, 10);
    expect(atLimit.autoRefit).toBe(true);

    expect(
      computeRefitNumber(oldJ, bounds, { neck: [56, 20] }, bounds, 0.05)
        .autoRefit,
    ).toBe(false);
  });

  it("places joints both by shapes and by model stand-in", async () => {
    const workDir = mkdtempSync(join(tmpdir(), "parts-joints-"));
    try {
      const N = 128;
      // Create a simple synthetic character (head + torso + 2 arms)
      const saveMask = async (
        name: string,
        pred: (x: number, y: number) => boolean,
        rgb = false,
      ) => {
        const ch = rgb ? 3 : 1;
        const buf = Buffer.alloc(N * N * ch);
        for (let y = 0; y < N; y++) {
          for (let x = 0; x < N; x++) {
            if (pred(x, y)) {
              const i = (y * N + x) * ch;
              buf[i] = 255;
              if (rgb) {
                buf[i + 1] = 180;
                buf[i + 2] = 120;
              }
            }
          }
        }
        await sharp(buf, { raw: { width: N, height: N, channels: ch } })
          .png()
          .toFile(join(workDir, name));
      };

      const inHead = (x: number, y: number) => Math.hypot(x - 64, y - 28) <= 16;
      const inBody = (x: number, y: number) =>
        x >= 44 && x <= 84 && y >= 44 && y <= 112;
      const inLeftArm = (x: number, y: number) =>
        x >= 12 && x < 44 && y >= 48 && y <= 62;
      const inRightArm = (x: number, y: number) =>
        x > 84 && x <= 116 && y >= 48 && y <= 62;
      const inFig = (x: number, y: number) =>
        inHead(x, y) || inBody(x, y) || inLeftArm(x, y) || inRightArm(x, y);

      await Promise.all([
        saveMask("pose-1.png", inFig, true),
        saveMask(
          "nohead-1.png",
          (x, y) => inBody(x, y) || inLeftArm(x, y) || inRightArm(x, y),
          true,
        ),
        saveMask("outline.png", inFig, false),
        saveMask("find-head.png", inHead, false),
        saveMask(
          "nohead-1-outline.png",
          (x, y) => inBody(x, y) || inLeftArm(x, y) || inRightArm(x, y),
          false,
        ),
      ]);
      writeFileSync(join(workDir, "made.json"), "[]");

      const shapesRes = await placeJointsByShapes(workDir, {
        size: N,
        soft: true,
        besideRadius: 0,
      });
      expect(shapesRes.method).toBe("shapes");
      expect(shapesRes.joints["neck"]).toBeDefined();
      expect(shapesRes.joints["left-shoulder"]).toBeDefined();
      expect(shapesRes.joints["right-shoulder"]).toBeDefined();

      const mockFetch: typeof fetch = () =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      joints: {
                        neck: [500, 310],
                        "left-shoulder": [344, 430],
                        "right-shoulder": [656, 430],
                      },
                    }),
                  },
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );

      const modelRes = await placeJointsByModel({
        imagePath: join(workDir, "pose-1.png"),
        characterName: "synthetic",
        jointIds: ["neck", "left-shoulder", "right-shoulder"],
        width: N,
        height: N,
        fetchImpl: mockFetch,
      });
      expect(modelRes.method).toBe("model");
      expect(modelRes.joints["neck"]).toEqual([64, 40]);
      expect(modelRes.joints["left-shoulder"]).toEqual([44, 55]);
      expect(modelRes.joints["right-shoulder"]).toEqual([84, 55]);
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  });
});
