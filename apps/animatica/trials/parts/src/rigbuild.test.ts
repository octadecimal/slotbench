import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { FIXED_RIGBUILD_OPTIONS, tryBuildRigFromDir } from "./rigbuild.js";

async function saveSyntheticMask(
  dir: string,
  name: string,
  N: number,
  pred: (x: number, y: number) => boolean,
  rgb = false,
): Promise<void> {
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
    .toFile(join(dir, name));
}

describe("rigbuild TypeScript port (in-code fixtures)", () => {
  it("freezes FIXED_RIGBUILD_OPTIONS with soft=true and besideRadius=0", () => {
    expect(Object.isFrozen(FIXED_RIGBUILD_OPTIONS)).toBe(true);
    expect(FIXED_RIGBUILD_OPTIONS.soft).toBe(true);
    expect(FIXED_RIGBUILD_OPTIONS.besideRadius).toBe(0);
    expect(FIXED_RIGBUILD_OPTIONS.bodyCap).toBe(0);
  });

  it("builds parts, retainedParts, and intentionalOverlap masks, omitting empty body-back (< 50 px)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rigbuild-ok-"));
    try {
      const N = 128;
      const inHead = (x: number, y: number) => Math.hypot(x - 64, y - 28) <= 16;
      const inBody = (x: number, y: number) =>
        x >= 44 && x <= 84 && y >= 44 && y <= 112;
      const inLeft = (x: number, y: number) =>
        x >= 12 && x < 44 && y >= 48 && y <= 62;
      const inRight = (x: number, y: number) =>
        x > 84 && x <= 116 && y >= 48 && y <= 62;
      const inFig = (x: number, y: number) =>
        inHead(x, y) || inBody(x, y) || inLeft(x, y) || inRight(x, y);

      await Promise.all([
        saveSyntheticMask(dir, "pose-1.png", N, inFig, true),
        saveSyntheticMask(
          dir,
          "nohead-1.png",
          N,
          (x, y) => inBody(x, y) || inLeft(x, y) || inRight(x, y),
          true,
        ),
        saveSyntheticMask(dir, "outline.png", N, inFig),
        saveSyntheticMask(dir, "find-head.png", N, inHead),
        saveSyntheticMask(
          dir,
          "nohead-1-outline.png",
          N,
          (x, y) => inBody(x, y) || inLeft(x, y) || inRight(x, y),
        ),
      ]);
      writeFileSync(join(dir, "made.json"), "[]");

      const res = await tryBuildRigFromDir(dir, {
        ...FIXED_RIGBUILD_OPTIONS,
        size: N,
      });
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.outputs.stats.backEmpty).toBe(true);
        expect(Object.keys(res.outputs.retainedParts)).toEqual([
          "head",
          "body",
          "left-arm",
          "right-arm",
        ]);
        expect(
          res.outputs.intentionalOverlap.armCapMasks["left-arm"],
        ).toBeDefined();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("guards empty head mask, empty headonly edit, detached arms, and 1-arm partial results", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rigbuild-edge-"));
    try {
      const N = 128;
      const inBody = (x: number, y: number) =>
        x >= 44 && x <= 84 && y >= 44 && y <= 112;
      // Only 1 arm (left) + detached right arm (1px gap) + empty head mask + empty headonly
      const inLeft = (x: number, y: number) =>
        x >= 12 && x < 44 && y >= 48 && y <= 62;
      const inFig = (x: number, y: number) => inBody(x, y) || inLeft(x, y);

      await Promise.all([
        saveSyntheticMask(dir, "pose-1.png", N, inFig, true),
        saveSyntheticMask(dir, "nohead-1.png", N, inFig, true),
        saveSyntheticMask(dir, "outline.png", N, inFig),
        saveSyntheticMask(dir, "find-head.png", N, () => false),
        saveSyntheticMask(dir, "headonly-1.png", N, () => false, true),
        saveSyntheticMask(dir, "nohead-1-outline.png", N, inFig),
      ]);

      const res = await tryBuildRigFromDir(dir, {
        ...FIXED_RIGBUILD_OPTIONS,
        size: N,
      });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.reason).toBe("missing-arms");
        expect(res.foundArms).toBe(1);
        expect(res.parts["left-arm"]).toBeDefined();
        expect(Number.isFinite(res.neck[0])).toBe(true);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("returns partial failure with reason empty-head when head mask is empty while keeping body and both arms measurable (Finding 13)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rigbuild-empty-head-"));
    try {
      const N = 128;
      const inBody = (x: number, y: number) =>
        x >= 44 && x <= 84 && y >= 44 && y <= 112;
      const inLeft = (x: number, y: number) =>
        x >= 12 && x < 44 && y >= 48 && y <= 62;
      const inRight = (x: number, y: number) =>
        x > 84 && x <= 116 && y >= 48 && y <= 62;
      const inFig = (x: number, y: number) =>
        inBody(x, y) || inLeft(x, y) || inRight(x, y);

      await Promise.all([
        saveSyntheticMask(dir, "pose-1.png", N, inFig, true),
        saveSyntheticMask(dir, "nohead-1.png", N, inFig, true),
        saveSyntheticMask(dir, "outline.png", N, inFig),
        saveSyntheticMask(dir, "find-head.png", N, () => false),
        saveSyntheticMask(dir, "nohead-1-outline.png", N, inFig),
      ]);

      const res = await tryBuildRigFromDir(dir, {
        ...FIXED_RIGBUILD_OPTIONS,
        size: N,
      });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.reason).toBe("empty-head");
        expect(res.foundArms).toBe(2);
        expect(res.parts["body"]).toBeDefined();
        expect(res.parts["left-arm"]).toBeDefined();
        expect(res.parts["right-arm"]).toBeDefined();
        expect(res.original).toBeDefined();
        expect(res.intentionalOverlap?.armCapMasks["left-arm"]).toBeDefined();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
