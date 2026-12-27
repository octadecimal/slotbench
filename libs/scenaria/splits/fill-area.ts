// Where a layer of a split can be painted again without changing the scene at rest. Browser and server both use it.
import type { Dimensions } from '../contracts/geometry.ts';
import type { FillLayer } from './saved.ts';

/** The layers in front of each one that can hide it. Symbols move, so they hide nothing. */
const inFront = { background: ['panel', 'frame', 'foreground'], panel: ['frame', 'foreground'], frame: ['foreground'] } as const;

/** The RGBA pixels of a split's layers and its reel mask, at the concept's size. */
export type SplitPixels = { panel?: Uint8Array | undefined; frame?: Uint8Array | undefined; foreground: Uint8Array; mask: Uint8Array };

/**
 * 1 where the scene at rest doesn't show the layer. Behind a soft edge it counts as hidden too, because the edge
 * takes a new color there. In the reel area an edge keeps its color, so only solid layers hide what is behind them.
 */
export function fillArea(layer: FillLayer, pixels: SplitPixels) {
  const { mask } = pixels, fronts = inFront[layer].flatMap(name => pixels[name] ?? []);
  return mask.map((reel, i) => {
    // No Frame shows in the reel area, and nothing outside the Panel belongs to it.
    if ((layer === 'frame' && reel >= 254) || (layer === 'panel' && !pixels.panel?.[i * 4 + 3])) return 0;
    return fronts.some(front => front[i * 4 + 3]! > (reel ? 254 : 0)) ? 1 : 0;
  });
}

/** At most `limit` rectangles that together cover the area, in steps that an image model can see. */
export function fillRegions(area: Uint8Array, { width, height }: Dimensions, limit = 64) {
  for (let step = 8; ; step *= 2) {
    const regions: { x: number; y: number; width: number; height: number }[] = [];
    for (let y = 0; y < height; y += step) {
      const bottom = Math.min(height, y + step);
      const marked = (x: number) => {
        for (let v = y; v < bottom; v++) if (area.subarray(v * width + x, v * width + Math.min(width, x + step)).includes(1)) return true;
        return false;
      };
      for (let x = 0; x < width; x += step) {
        if (!marked(x)) continue;
        const left = x;
        while (x < width && marked(x)) x += step;
        const run = { x: left, y, width: Math.min(width, x) - left, height: bottom - y };
        const above = regions.find(other => other.x === run.x && other.width === run.width && other.y + other.height === y);
        if (above) above.height += run.height;
        else regions.push(run);
      }
    }
    if (regions.length <= limit) return regions;
  }
}
