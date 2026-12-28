import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  checkHandMarks,
  readAndVerifyMarksFile,
  renderGridPicture,
  renderMarksOverlay,
  sealHandMarks,
  type HandMarksPayload,
} from "./marks.js";

function makePolygonPoints(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  count = 12,
): Array<[number, number]> {
  const pts: Array<[number, number]> = [];
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2;
    pts.push([
      Math.round(cx + Math.cos(a) * rx),
      Math.round(cy + Math.sin(a) * ry),
    ]);
  }
  return pts;
}

function makeRectPolygon(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): Array<[number, number]> {
  const xm1 = Math.round(x0 + (x1 - x0) / 3);
  const xm2 = Math.round(x0 + ((x1 - x0) * 2) / 3);
  const ym1 = Math.round(y0 + (y1 - y0) / 3);
  const ym2 = Math.round(y0 + ((y1 - y0) * 2) / 3);
  return [
    [x0, y0],
    [xm1, y0],
    [xm2, y0],
    [x1, y0],
    [x1, ym1],
    [x1, ym2],
    [x1, y1],
    [xm2, y1],
    [xm1, y1],
    [x0, y1],
    [x0, ym2],
    [x0, ym1],
  ];
}

describe("unified marks reader, overlap depth, kind checks, and overlays", () => {
  it("validates sealed full and joints-only marks and rejects bad JSON, seal, pose, time, kind, and degenerate polygons", async () => {
    const dir = mkdtempSync(join(tmpdir(), "parts-marks-chk-"));
    try {
      const basePath = join(dir, "base.png");
      await sharp({
        create: {
          width: 256,
          height: 256,
          channels: 4,
          background: { r: 40, g: 45, b: 55, alpha: 255 },
        },
      })
        .png()
        .toFile(basePath);
      const imageSha256 = createHash("sha256")
        .update(readFileSync(basePath))
        .digest("hex");

      const payload: HandMarksPayload = {
        characterId: "04-rabbit-cook",
        mode: "full",
        imageRelPath: "base.png",
        imageSha256,
        width: 256,
        height: 256,
        orderIndex: 0,
        markedAt: "2026-12-28T22:00:00Z",
        correctedOnce: true,
        parts: {
          head: makePolygonPoints(128, 40, 20, 20, 12),
          body: makePolygonPoints(128, 140, 25, 45, 14),
          "left-arm": makePolygonPoints(70, 120, 18, 10, 12),
          "right-arm": makePolygonPoints(186, 120, 18, 10, 12),
        },
        joints: {
          neck: [128, 65],
          "left-shoulder": [95, 115],
          "right-shoulder": [161, 115],
        },
      };

      const sealed = sealHandMarks(payload);
      const marksPath = join(dir, "marks.json");
      writeFileSync(marksPath, JSON.stringify(sealed, null, 2));

      const ok = await readAndVerifyMarksFile({
        baseDir: dir,
        marksRelPath: "marks.json",
        expectedCharacterId: "04-rabbit-cook",
        expectedKind: "upright",
        expectedMode: "full",
        expectedImageRelPath: "base.png",
        requireTail: false,
        requireProp: false,
        expectedNotBeforeIso: "2026-12-28T21:59:00Z",
      });
      expect(ok.valid).toBe(true);

      // Missing marks file
      const missingRes = await readAndVerifyMarksFile({
        baseDir: dir,
        marksRelPath: "missing-marks.json",
        expectedCharacterId: "04-rabbit-cook",
        expectedKind: "upright",
        expectedMode: "full",
        expectedImageRelPath: "base.png",
        requireTail: false,
        requireProp: false,
      });
      expect(missingRes.valid).toBe(false);
      expect(missingRes.errors[0]).toContain("missing marks file");

      // Non-JSON marks file ("not json")
      writeFileSync(join(dir, "bad.json"), "not json");
      const badJsonRes = await readAndVerifyMarksFile({
        baseDir: dir,
        marksRelPath: "bad.json",
        expectedCharacterId: "04-rabbit-cook",
        expectedKind: "upright",
        expectedMode: "full",
        expectedImageRelPath: "base.png",
        requireTail: false,
        requireProp: false,
      });
      expect(badJsonRes.valid).toBe(false);
      expect(badJsonRes.errors[0]).toContain("invalid JSON");

      // Marked before pose creation time
      const tooEarly = await readAndVerifyMarksFile({
        baseDir: dir,
        marksRelPath: "marks.json",
        expectedCharacterId: "04-rabbit-cook",
        expectedKind: "upright",
        expectedMode: "full",
        expectedImageRelPath: "base.png",
        requireTail: false,
        requireProp: false,
        expectedNotBeforeIso: "2026-12-28T22:01:00Z",
      });
      expect(tooEarly.valid).toBe(false);
      expect(tooEarly.errors.join(" ")).toContain(
        "precedes pose creation time",
      );

      // Wrong expected pose / character / mode
      const wrongPose = await readAndVerifyMarksFile({
        baseDir: dir,
        marksRelPath: "marks.json",
        expectedCharacterId: "05-short-viking",
        expectedKind: "upright",
        expectedMode: "joints-only",
        expectedImageRelPath: "other.png",
        requireTail: false,
        requireProp: false,
      });
      expect(wrongPose.valid).toBe(false);
      expect(wrongPose.errors.join(" ")).toContain("characterId mismatch");
      expect(wrongPose.errors.join(" ")).toContain("mode mismatch");
      expect(wrongPose.errors.join(" ")).toContain("imageRelPath mismatch");

      // Tampered checksum fails
      expect(
        (await checkHandMarks({ ...sealed, marksSha256: "b".repeat(64) }))
          .valid,
      ).toBe(false);

      // Invalid timestamps fail
      expect(
        (
          await checkHandMarks(
            sealHandMarks({ ...payload, markedAt: "not-a-date" }),
          )
        ).valid,
      ).toBe(false);
      expect(
        (await checkHandMarks(sealHandMarks({ ...payload, markedAt: "2026" })))
          .valid,
      ).toBe(false);

      // 12 copies of one point fails (degenerate polygon)
      const degen = sealHandMarks({
        ...payload,
        parts: {
          ...payload.parts,
          head: Array.from({ length: 12 }, () => [50, 50] as [number, number]),
        },
      });
      expect((await checkHandMarks(degen)).valid).toBe(false);

      // Nonexistent image fails when baseDir is provided
      const missingImg = sealHandMarks({
        ...payload,
        imageRelPath: "missing.png",
      });
      expect((await checkHandMarks(missingImg, { baseDir: dir })).valid).toBe(
        false,
      );

      // requireTail checks both tail-root joint and tail part; requireProp checks prop
      expect((await checkHandMarks(sealed, { requireTail: true })).valid).toBe(
        false,
      );
      expect((await checkHandMarks(sealed, { requireProp: true })).valid).toBe(
        false,
      );

      // Bird & four-legs kinds enforce wings and front legs from the single kind table
      const birdMarks = sealHandMarks({
        ...payload,
        characterId: "03-pirate-parrot",
        parts: {
          head: makePolygonPoints(128, 40, 20, 20, 12),
          body: makePolygonPoints(128, 140, 25, 45, 14),
          "left-wing": makePolygonPoints(70, 120, 18, 10, 12),
          "right-wing": makePolygonPoints(186, 120, 18, 10, 12),
        },
      });
      expect((await checkHandMarks(birdMarks, { kind: "bird" })).valid).toBe(
        true,
      );
      // Four-legs marks missing front legs fail
      const missingFrontLegs = sealHandMarks({
        ...payload,
        characterId: "06-tabby-cat",
        parts: {
          head: makePolygonPoints(128, 40, 20, 20, 12),
          body: makePolygonPoints(128, 140, 25, 45, 14),
        },
      });
      expect(
        (await checkHandMarks(missingFrontLegs, { kind: "four-legs" })).valid,
      ).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects identical polygons and overlaps > 12 px while allowing <= 12 px overlap (Finding 7)", async () => {
    const basePayload: Omit<HandMarksPayload, "parts"> = {
      characterId: "05-short-viking",
      mode: "full",
      imageRelPath: "pose-1.png",
      imageSha256: "a".repeat(64),
      width: 256,
      height: 256,
      orderIndex: 0,
      markedAt: "2026-12-28T22:00:00Z",
      correctedOnce: true,
      joints: {
        neck: [128, 60],
        "left-shoulder": [90, 110],
        "right-shoulder": [166, 110],
      },
    };

    // Four identical valid polygons MUST fail
    const samePoly = makePolygonPoints(128, 128, 30, 30, 12);
    const identical = sealHandMarks({
      ...basePayload,
      parts: {
        head: samePoly,
        body: samePoly,
        "left-arm": samePoly,
        "right-arm": samePoly,
      },
    });
    const identicalRes = await checkHandMarks(identical);
    expect(identicalRes.valid).toBe(false);

    // Two 50x100 rectangles overlapping by 20 pixels MUST fail
    const overlap20 = sealHandMarks({
      ...basePayload,
      parts: {
        head: makeRectPolygon(20, 20, 70, 120),
        body: makeRectPolygon(50, 20, 100, 120),
        "left-arm": makeRectPolygon(130, 20, 170, 60),
        "right-arm": makeRectPolygon(180, 20, 220, 60),
      },
    });
    const res20 = await checkHandMarks(overlap20);
    expect(res20.valid).toBe(false);
    expect(res20.errors.join(" ")).toContain("overlaps neighboring");

    // 12-pixel overlap (exact limit) MUST pass
    const overlap12 = sealHandMarks({
      ...basePayload,
      parts: {
        head: makeRectPolygon(20, 20, 70, 120),
        body: makeRectPolygon(58, 20, 108, 120),
        "left-arm": makeRectPolygon(130, 20, 170, 60),
        "right-arm": makeRectPolygon(180, 20, 220, 60),
      },
    });
    expect((await checkHandMarks(overlap12)).valid).toBe(true);

    // 13-pixel overlap (just outside limit) MUST fail
    const overlap13 = sealHandMarks({
      ...basePayload,
      parts: {
        head: makeRectPolygon(20, 20, 70, 120),
        body: makeRectPolygon(57, 20, 107, 120),
        "left-arm": makeRectPolygon(130, 20, 170, 60),
        "right-arm": makeRectPolygon(180, 20, 220, 60),
      },
    });
    expect((await checkHandMarks(overlap13)).valid).toBe(false);
  });

  it("renders a 64px grid picture and an overlay PNG", async () => {
    const dir = mkdtempSync(join(tmpdir(), "parts-marks-"));
    try {
      const basePath = join(dir, "base.png");
      const gridPath = join(dir, "grid.png");
      const overlayPath = join(dir, "overlay.png");

      await sharp({
        create: {
          width: 256,
          height: 256,
          channels: 4,
          background: { r: 40, g: 45, b: 55, alpha: 255 },
        },
      })
        .png()
        .toFile(basePath);

      const gridBuf = await renderGridPicture(basePath, gridPath, 64);
      expect((await sharp(gridBuf).metadata()).width).toBe(256);

      const sealed = sealHandMarks({
        characterId: "04-rabbit-cook",
        mode: "full",
        imageRelPath: "base.png",
        imageSha256: "c".repeat(64),
        width: 256,
        height: 256,
        orderIndex: 0,
        markedAt: "2026-12-28T22:00:00Z",
        correctedOnce: false,
        parts: {
          head: makePolygonPoints(128, 50, 24, 24, 12),
          body: makePolygonPoints(128, 140, 30, 50, 12),
          "left-arm": makePolygonPoints(70, 120, 18, 10, 12),
          "right-arm": makePolygonPoints(186, 120, 18, 10, 12),
        },
        joints: {
          neck: [128, 76],
          "left-shoulder": [98, 115],
          "right-shoulder": [158, 115],
        },
      });

      const overlayBuf = await renderMarksOverlay(
        basePath,
        sealed,
        overlayPath,
      );
      expect((await sharp(overlayBuf).metadata()).height).toBe(256);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
