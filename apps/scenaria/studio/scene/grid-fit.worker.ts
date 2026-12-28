import { Grid, type Dimensions, type Region } from '../../../../libs/scenaria/contracts/index.ts';
import { checkGridFit } from '../../../../libs/scenaria/scene/fit-grid.ts';

export type GridCheck = { gridKey: string; size: Dimensions; pixels: Uint8Array; centerStrips?: boolean | undefined };
export type GridFit = { kind: 'fits' | 'unavailable' } | { kind: 'misfit'; opening: Region | null; strips?: boolean };

function check({ gridKey, size, pixels, centerStrips }: GridCheck): GridFit {
  const grid = Grid.parse(JSON.parse(gridKey));
  const area = size.width * size.height;
  if (pixels.length !== area * 4) return { kind: 'unavailable' };
  const mask = new Uint8Array(area);
  for (let i = 0; i < area; i++) {
    const p = i * 4;
    const value = pixels[p]!;
    if (value !== pixels[p + 1] || value !== pixels[p + 2] || pixels[p + 3] !== 255) return { kind: 'unavailable' };
    mask[i] = value;
  }
  return checkGridFit(grid, size, mask, { centerStrips: !!centerStrips });
}

globalThis.addEventListener('message', ({ data }: MessageEvent<GridCheck>) => {
  globalThis.postMessage(check(data));
});
