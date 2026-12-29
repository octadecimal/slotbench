import type { Dimensions, Region } from '../contracts/index.ts';

export interface ForegroundComponent {
  readonly id: number;
  readonly region: Region;
  readonly pixelCount: number;
  readonly touchesEdge: boolean;
  readonly rgba: Uint8Array;
}

/**
 * Find 8-connected foreground components in an RGBA image where alpha > alphaThreshold.
 * Interior holes (alpha <= alphaThreshold) remain transparent in each component's RGBA.
 */
export function findForegroundComponents(
  rgba: Uint8Array,
  dimensions: Dimensions,
  { alphaThreshold = 16, minPixels = 16 }: { alphaThreshold?: number; minPixels?: number } = {},
): ForegroundComponent[] {
  const { width, height } = dimensions;
  if (rgba.length !== width * height * 4) {
    throw new RangeError('Expected RGBA image matching dimensions');
  }
  const total = width * height;
  const labels = new Int32Array(total);
  const queue = new Int32Array(total);
  let nextLabel = 0;

  const rawComponents: {
    id: number;
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
    pixelCount: number;
  }[] = [];

  for (let start = 0; start < total; start++) {
    if (labels[start] !== 0 || rgba[start * 4 + 3]! <= alphaThreshold) continue;
    const label = ++nextLabel;
    labels[start] = label;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;

    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;
    let pixelCount = 0;

    while (head < tail) {
      const idx = queue[head++]!;
      const x = idx % width;
      const y = (idx - x) / width;
      pixelCount++;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;

      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          const nIdx = ny * width + nx;
          if (labels[nIdx] === 0 && rgba[nIdx * 4 + 3]! > alphaThreshold) {
            labels[nIdx] = label;
            queue[tail++] = nIdx;
          }
        }
      }
    }

    if (pixelCount >= minPixels) {
      rawComponents.push({ id: label, minX, minY, maxX, maxY, pixelCount });
    }
  }

  return rawComponents.map(comp => {
    const rw = comp.maxX - comp.minX + 1;
    const rh = comp.maxY - comp.minY + 1;
    const out = new Uint8Array(rw * rh * 4);
    for (let y = 0; y < rh; y++) {
      const srcY = comp.minY + y;
      for (let x = 0; x < rw; x++) {
        const srcX = comp.minX + x;
        const srcIdx = srcY * width + srcX;
        if (labels[srcIdx] !== comp.id) continue;
        const s = srcIdx * 4;
        const d = (y * rw + x) * 4;
        out[d] = rgba[s]!;
        out[d + 1] = rgba[s + 1]!;
        out[d + 2] = rgba[s + 2]!;
        out[d + 3] = rgba[s + 3]!;
      }
    }
    return {
      id: comp.id,
      region: { x: comp.minX, y: comp.minY, width: rw, height: rh },
      pixelCount: comp.pixelCount,
      touchesEdge: comp.minX === 0 || comp.minY === 0 || comp.maxX === width - 1 || comp.maxY === height - 1,
      rgba: out,
    };
  });
}
