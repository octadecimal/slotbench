import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  checkHandMarks,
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

describe("hand-marking grid, file check, and overlay", () => {
  it("validates sealed marks and rejects tampered checksum, bad timestamps, degenerate polygons, and missing files", async () => {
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
      expect((await checkHandMarks(sealed, { baseDir: dir })).valid).toBe(true);

      // Tampered checksum fails
      expect(
        (await checkHandMarks({ ...sealed, marksSha256: "b".repeat(64) }))
          .valid,
      ).toBe(false);

      // Invalid timestamp fails
      const badTime = sealHandMarks({ ...payload, markedAt: "not-a-date" });
      expect((await checkHandMarks(badTime)).valid).toBe(false);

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

      // requireTail checks both tail-root joint and tail part
      expect((await checkHandMarks(sealed, { requireTail: true })).valid).toBe(
        false,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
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
