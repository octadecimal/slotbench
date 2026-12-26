import type { Dimensions } from '../contracts/index.ts';
import { approval, scene } from './scenes.ts';

type Color = [number, number, number, number];
const clear: Color = [0, 0, 0, 0];

function raster(size: Dimensions, pixel: (x: number, y: number) => Color) {
  const bytes = new Uint8Array(size.width * size.height * 4);
  for (let y = 0; y < size.height; y++) {
    for (let x = 0; x < size.width; x++) bytes.set(pixel(x, y), (y * size.width + x) * 4);
  }
  return bytes;
}

function garden(x: number, y: number): Color {
  if (y >= 154) return [53, 42, 62, 255];
  if (y > 108 + 18 * Math.cos(x / 24)) return [29, 42, 65, 255];
  if ((x - 270) ** 2 + (y - 32) ** 2 < 16 ** 2) return [255, 228, 158, 255];
  if ((x * 53 + y * 79) % 401 === 0) return [255, 255, 240, 255];
  return [30 + y, 35 + y / 3, 74 + y / 3, 255];
}

function frame(x: number, y: number): Color {
  const edge = Math.min(x, 215 - x, y, 135 - y);
  if (edge >= 8) return clear;
  return edge % 5 < 2 ? [255, 211, 122, 255] : [155, 75, 43, 255];
}

function lantern(x: number, y: number): Color {
  const dx = Math.abs(x - 20);
  const bronze: Color = [116, 62, 40, 255];
  if (y > 44 && y < 76 && dx <= 3) return bronze;
  if (y >= 74 && dx <= 11) return bronze;
  if (dx <= 14 && (Math.abs(y - 20) < 3 || Math.abs(y - 47) < 3)) return bronze;
  if (dx <= 13 && y > 20 && y < 47) return [255, 202 - 7 * dx, 70, 255];
  if (dx < y && y <= 18) return [55, 26, 47, 255];
  return clear;
}

// Independent full image and layer bytes for tests of extraction and registration.
export function syntheticImages() {
  const images = new Map<string, Uint8Array<ArrayBuffer>>();
  const variants = scene().variants;
  for (const { id, maskId, crop: { output }, effects } of variants) {
    images.set(id, raster(output, id === 'plate-1' ? garden : id === 'frame-1' ? frame : lantern));
    if (maskId) images.set(maskId, raster(output, (x, y) => [255, 255, 255, lantern(x, y)[3]]));
    if (effects) {
      images.set(effects.glow, raster(output, (x, y) =>
        [255, 255, 255, Math.max(0, 255 - 12 * Math.hypot(x - 20, y - 34))]));
      images.set(effects.shadow, raster(output, (x, y) =>
        [255, 255, 255, Math.max(0, 255 - 14 * Math.hypot(x - 20, (y - 76) * 5))]));
    }
  }
  images.set(approval.conceptId, raster(approval.source, (x, y) => {
    const prop = lantern(x - (x < 160 ? 6 : 274), y - 84);
    if (y >= 84 && y < 164 && prop[3]) return prop;
    if (x >= 52 && x < 268 && y >= 22 && y < 158) {
      const rim = frame(x - 52, y - 22);
      if (rim[3]) return rim;
      const d = Math.hypot((x - 60) % 40 - 20, (y - 30) % 40 - 20);
      return d < 10 ? [244, 169, 76, 255] : [34, 23, 54, 255];
    }
    return garden(x, y);
  }));
  return images;
}
