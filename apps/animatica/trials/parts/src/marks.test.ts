import { existsSync, mkdtempSync, rmSync } from "node:fs";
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
  it("validates sealed marks, rejects tampered checksum and bad point counts", () => {
    const payload: HandMarksPayload = {
      characterId: "04-rabbit-cook",
      mode: "full",
      imageRelPath: "stage-b/04-rabbit-cook/redraw-1/pose-1.png",
      imageSha256: "a".repeat(64),
      width: 256,
      height: 256,
      orderIndex: 0,
      markedAt: "2026-12-28T22:00:00Z",
      correctedOnce: true,
      parts: {
        head: makePolygonPoints(128, 50, 24, 24, 12),
        body: makePolygonPoints(128, 140, 30, 50, 14),
        "left-arm": makePolygonPoints(80, 120, 20, 10, 12),
        "right-arm": makePolygonPoints(176, 120, 20, 10, 12),
      },
      joints: {
        neck: [128, 76],
        "left-shoulder": [98, 115],
        "right-shoulder": [158, 115],
      },
    };

    const sealed = sealHandMarks(payload);
    expect(checkHandMarks(sealed).valid).toBe(true);

    // Tampered checksum fails
    const tampered = { ...sealed, marksSha256: "b".repeat(64) };
    expect(checkHandMarks(tampered).valid).toBe(false);

    // Fewer than 12 points fails
    const tooFew = {
      ...payload,
      parts: {
        ...payload.parts,
        head: makePolygonPoints(128, 50, 24, 24, 8),
      },
    };
    expect(
      checkHandMarks({ ...tooFew, marksSha256: "a".repeat(64) }).valid,
    ).toBe(false);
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
      expect(existsSync(gridPath)).toBe(true);
      const gridMeta = await sharp(gridBuf).metadata();
      expect(gridMeta.width).toBe(256);
      expect(gridMeta.height).toBe(256);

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
          "left-arm": makePolygonPoints(80, 120, 20, 10, 12),
          "right-arm": makePolygonPoints(176, 120, 20, 10, 12),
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
      expect(existsSync(overlayPath)).toBe(true);
      const overlayMeta = await sharp(overlayBuf).metadata();
      expect(overlayMeta.width).toBe(256);
      expect(overlayMeta.height).toBe(256);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
