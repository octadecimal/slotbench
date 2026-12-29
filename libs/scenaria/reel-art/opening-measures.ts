import type { Dimensions, Region } from '../contracts/index.ts';

type Point = readonly [x: number, y: number];
type Opening = { mask: Uint8Array; frame?: Uint8Array | undefined };

/** Coverage of the reel mask after the separated frame is drawn over it. */
export function visibleOpening({ mask, frame }: Opening) {
  return mask.map((value, i) => Math.round(value * (255 - (frame?.[i * 4 + 3] ?? 0)) / 255));
}

/** Measure the painted perimeter using independently supplied clockwise paths at native pixel scale. */
export function measureOpeningSides(size: Dimensions, opening: Uint8Array, sides: Readonly<Record<string, readonly Point[]>>,
  tolerance: number, divider?: Uint8Array) {
  const { width, height } = size;
  const index = (x: number, y: number) => {
    const px = Math.floor(x), py = Math.floor(y);
    return px >= 0 && px < width && py >= 0 && py < height ? py * width + px : -1;
  };
  return Object.fromEntries(Object.entries(sides).map(([name, path]) => {
    let samples = 0, overrun = 0, gap = 0;
    path.slice(1).forEach(([x1, y1], i) => {
      const [x0, y0] = path[i]!;
      const dx = x1 - x0, dy = y1 - y0, length = Math.hypot(dx, dy);
      if (!length) return;
      const steps = Math.ceil(length), nx = -dy / length, ny = dx / length;
      for (let sample = 0; sample < steps; sample++) {
        const t = (sample + .5) / steps;
        const x = x0 + t * dx, y = y0 + t * dy;
        const sampleAt = (d: number) => index(x + d * nx, y + d * ny);
        // A marked divider at the inner sample is a planned interruption in the board.
        const inner = sampleAt(tolerance + .5);
        if (divider?.[inner]) continue;
        samples++;
        if ((opening[inner] ?? 0) < 128) gap++;
        const outer = sampleAt(-tolerance - .5);
        if ((opening[outer] ?? 0) >= 128) overrun++;
      }
    });
    return [name, { samples, overrun, gap, passes: samples > 0 && overrun <= .05 * samples && gap <= .05 * samples }];
  }));
}

/** Compare a rendered solid-tile spin with the same picture before drawing the tiles. */
export function measureOpeningSpin(size: Dimensions, columns: Pick<Region, 'x' | 'width'>, opening: Opening,
  before: Uint8Array, spin: Uint8Array, foreground?: Uint8Array) {
  let outside = 0, uncovered = 0;
  opening.mask.forEach((value, i) => {
    const x = i % size.width + .5, p = i * 4;
    const frame = opening.frame?.[p + 3] ?? 0, front = foreground?.[p + 3] ?? 0;
    const changed = [0, 1, 2, 3].some(c => before[p + c] !== spin[p + c]);
    if ((!value || frame === 255 || front === 255) && changed) outside++;
    if (x >= columns.x && x < columns.x + columns.width && value === 255 && !frame && !front && !changed) uncovered++;
  });
  return { outside, uncovered, passes: outside === 0 && uncovered === 0 };
}

/** Count resting symbol boxes that extend beyond the visible opening. */
export function measureRestingSymbols(size: Dimensions, opening: Uint8Array, symbols: readonly Region[]) {
  return symbols.flatMap(({ x, y, width, height }, index) => {
    const right = Math.ceil(x + width), bottom = Math.ceil(y + height);
    if (x < 0 || y < 0 || right > size.width || bottom > size.height) return [index];
    for (let row = Math.floor(y); row < bottom; row++) for (let col = Math.floor(x); col < right; col++) {
      if (opening[row * size.width + col] !== 255) return [index];
    }
    return [];
  });
}
