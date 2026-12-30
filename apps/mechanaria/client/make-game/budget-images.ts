import { join } from "node:path";
import type { AssetManifest } from "mechanaria-engine-core/systems/frontend/assets";
import sharp from "sharp";
import type { ImagePixelInfo } from "../src/check-budget.ts";

/**
 * Reads pixel dimensions, opaque pixel counts, and non-empty content bounds for every
 * image declared in a game folder's manifest. Used by budget checks and `make-game`.
 */
export async function readGameImageInfo(
  folder: string,
  manifest: AssetManifest,
): Promise<Map<string, ImagePixelInfo>> {
  const byFile = new Map<string, ImagePixelInfo>();
  const result = new Map<string, ImagePixelInfo>();

  for (const [id, entry] of Object.entries(manifest.images)) {
    const file = entry.levels[0]?.file;
    if (!file) continue;
    let info = byFile.get(file);
    if (!info) {
      const { data, info: meta } = await sharp(join(folder, "assets", file))
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      const { width, height } = meta;
      let opaquePixels = 0;
      let minX = width;
      let minY = height;
      let maxX = -1;
      let maxY = -1;
      let maskMinX = width;
      let maskMinY = height;
      let maskMaxX = -1;
      let maskMaxY = -1;
      for (let y = 0; y < height; y++) {
        const row = y * width * 4;
        for (let x = 0; x < width; x++) {
          const o = row + x * 4;
          const a = data[o + 3]!;
          if (a > 0) {
            opaquePixels++;
            if (x < minX) minX = x;
            if (y < minY) minY = y;
            if (x > maxX) maxX = x;
            if (y > maxY) maxY = y;
            if (data[o]! > 0) {
              if (x < maskMinX) maskMinX = x;
              if (y < maskMinY) maskMinY = y;
              if (x > maskMaxX) maskMaxX = x;
              if (y > maskMaxY) maskMaxY = y;
            }
          }
        }
      }
      info = {
        width,
        height,
        opaquePixels,
        ...(maxX >= minX &&
          maxY >= minY && {
            contentBox: {
              x: minX,
              y: minY,
              width: maxX - minX + 1,
              height: maxY - minY + 1,
            },
          }),
        ...(maskMaxX >= maskMinX &&
          maskMaxY >= maskMinY && {
            maskBox: {
              x: maskMinX,
              y: maskMinY,
              width: maskMaxX - maskMinX + 1,
              height: maskMaxY - maskMinY + 1,
            },
          }),
      };
      byFile.set(file, info);
    }
    result.set(id, info);
  }
  return result;
}
