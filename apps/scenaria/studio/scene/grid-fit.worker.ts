import { Grid, type Dimensions, type Region } from '../../../../libs/scenaria/contracts/index.ts';
import { centeredGridOpening, checkGridFit } from '../../../../libs/scenaria/scene/fit-grid.ts';

export type GridCheck = { gridKey: string; size: Dimensions; pixels: Uint8Array };
export type GridFit = { kind: 'fits'; centeredOpening?: Region } | { kind: 'unavailable' } | { kind: 'misfit'; opening: Region | null };

function check({ gridKey, size, pixels }: GridCheck): GridFit {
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
  const passive = checkGridFit(grid, size, mask);
  if (passive.kind === 'misfit') return checkGridFit(grid, size, mask, true);
  const centeredOpening = centeredGridOpening(grid, size, mask);
  return centeredOpening ? { kind: 'fits', centeredOpening } : passive;
}

globalThis.addEventListener('message', ({ data }: MessageEvent<GridCheck>) => {
  globalThis.postMessage(check(data));
});
