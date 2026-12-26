import type { Dimensions, Region } from '../../../libs/scenaria/contracts/index.ts';
import type { FrameMarks } from './frame-scoring.ts';

type Color = readonly [number, number, number];
type Box = { left: number; top: number; right: number; bottom: number };

export interface Painting {
  rgba: Uint8Array;
  coverage: Uint8Array;
  render: Dimensions;
  crop: Region;
  opening: Region;
  marks: FrameMarks;
}

const outer: Box = { left: 40, top: 30, right: 344, bottom: 226 };
const inner: Box = { left: 72, top: 62, right: 312, bottom: 194 };
const within = (x: number, y: number, box: Box) => x >= box.left && x < box.right && y >= box.top && y < box.bottom;

/** A synthetic frame on a plain backdrop with a soft shadow below and to the left. */
export function paintFrame({ rail = [150, 104, 48], backdrop = [236, 232, 226], shadow = 0.45 }: {
  rail?: Color; backdrop?: Color; shadow?: number;
} = {}): Painting {
  const render = { width: 384, height: 256 };
  const rgba = new Uint8Array(render.width * render.height * 4);
  const coverage = new Uint8Array(render.width * render.height);
  const labels = new Uint8Array(render.width * render.height);
  for (let y = 0; y < render.height; y++) for (let x = 0; x < render.width; x++) {
    const i = y * render.width + x;
    const ring = within(x, y, outer) && !within(x, y, inner);
    labels[i] = ring ? 128 : within(x, y, inner) ? 255 : 0;
    coverage[i] = ring ? 255 : 0;
    // Rails have a lit outer lip, a groove and a repeatable grain.
    const depth = Math.min(
      Math.min(x - outer.left, outer.right - 1 - x, y - outer.top, outer.bottom - 1 - y),
      Math.max(inner.left - 1 - x, x - inner.right, inner.top - 1 - y, y - inner.bottom),
    );
    const molding = depth < 3 ? 0.8 : depth < 6 ? 1.15 : depth === 12 ? 0.75 : 1;
    const grain = ((x * 7 + y * 13) % 5 - 2) / 100;
    const near = (box: Box, reach: number) => {
      const dx = Math.max(box.left - x, x - box.right + 1, 0), dy = Math.max(box.top - y, y - box.bottom + 1, 0);
      return Math.max(0, 1 - Math.hypot(dx, dy) / reach);
    };
    const cast = within(x, y, inner)
      ? Math.max(0, 1 - Math.min(y - inner.top, x - inner.left) / 12)
      : near({ left: outer.left - 6, top: outer.top + 10, right: outer.right - 10, bottom: outer.bottom + 6 }, 14);
    const light = ring ? molding + grain : 1 - shadow * cast;
    for (let channel = 0; channel < 3; channel++) {
      rgba[i * 4 + channel] = Math.max(0, Math.min(255, Math.round((ring ? rail : backdrop)[channel]! * light)));
    }
    rgba[i * 4 + 3] = 255;
  }
  return {
    rgba, coverage, render,
    crop: { x: 10, y: 20, width: 460, height: 300 },
    opening: { x: 60, y: 66, width: 360, height: 208 },
    marks: { ...render, labels },
  };
}

/** Sets coverage inside a render-space box, as a segmenter's mistake would. */
export function cover(coverage: Uint8Array, width: number, box: Box, value: number) {
  for (let y = box.top; y < box.bottom; y++) coverage.fill(value, y * width + box.left, y * width + box.right);
}
