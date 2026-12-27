import type { Dimensions, Grid } from '../contracts/index.ts';
import { composite } from './composite.ts';
import { gridSprites, type Sprite } from './drawing.ts';
import { provisionalSymbols, symbolSize } from './symbols.ts';

export type ReelEdge = { reel: number; side: 'above' | 'below' | 'left' | 'right' };

export type ReelCell = { reel: number; row: number };

/**
 * Whether only the reel mask cuts the symbols, measured on the pixels the worker
 * would draw. `mask` holds one coverage value for each pixel of the picture. Pass
 * `sprites` to check another drawing of the same reels at the same offset.
 */
export function checkReels({ grid, size, mask, offset = 0, sprites }: {
  grid: Grid; size: Dimensions; mask: Uint8Array; offset?: number; sprites?: readonly Sprite[];
}) {
  const { width, height } = size;
  if (mask.length !== width * height) throw new RangeError('Expected one mask value for each pixel');
  const { opening, columns, rows } = grid;
  const maskId = grid.maskId ?? 'reel-mask';
  const picture = new Uint8Array(mask.length * 4).fill(255);
  for (const [i, value] of mask.entries()) picture.fill(value, i * 4, i * 4 + 3);
  const tile = ':tile';
  const solid = new Uint8Array(symbolSize.width * symbolSize.height * 4).fill(255);
  const images = new Map([[tile, solid], [maskId, picture]]);
  const uncut = (sprite: Sprite) => {
    const whole = { ...sprite };
    delete whole.clip;
    return whole;
  };
  const provisional = (symbol: string) => (provisionalSymbols.includes(symbol) ? symbol : provisionalSymbols[0]!);
  const strip = gridSprites({ ...grid, maskId, symbols: grid.symbols.map(provisional) }, size, 'reels', offset);
  const normalize = (s: Sprite): Sprite => {
    if (!s.stored) return s;
    const copy: Sprite = {
      ...s,
      imageId: provisionalSymbols[0]!,
      size: symbolSize,
      transform: {
        ...s.transform,
        a: (s.transform.a * s.size.width) / symbolSize.width,
        b: (s.transform.b * s.size.width) / symbolSize.width,
        c: (s.transform.c * s.size.height) / symbolSize.height,
        d: (s.transform.d * s.size.height) / symbolSize.height,
      },
    };
    delete copy.stored;
    return copy;
  };
  const checked = sprites?.filter(s => s.kind === 'reels').map(normalize) ?? strip;
  // Solid tiles show how far a reel's strip reaches. A symbol's own artwork has gaps.
  const tiles = composite(size, checked.map((sprite): Sprite => ({ ...sprite, kind: 'frame', imageId: tile, opacity: 1 })), images);
  const drawn = composite(size, checked, images);
  // The same symbols with nothing cut away, and the ones the strip should hold.
  const whole = composite(size, checked.map(uncut), images);
  const expected = sprites ? composite(size, strip.map(uncut), images) : whole;

  let uncovered = 0;
  let outside = 0;
  const cell = opening.height / rows;
  const bottom = opening.y + opening.height;
  const right = opening.x + opening.width;
  // How far the mask reaches past each side of the grid.
  const past = { left: 0, right: 0 };
  // How far each reel's mask reaches past its cells, and whether the strip has a symbol there and it shows.
  const edges = Array.from({ length: columns }, (_, reel) => (['above', 'below'] as const)
    .map(side => ({ reel, side, reach: 0, symbol: false, shown: false }))).flat();
  const cells = Array.from({ length: rows * columns }, () => ({ pixels: 0, coverage: 0 }));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const wanted = mask[i]!;
      const symbol = drawn[i * 4 + 3]!;
      // One level apart is rounding at a soft edge.
      if (symbol && (!wanted || symbol > whole[i * 4 + 3]! * wanted / 255 + 1)) outside++;
      if (wanted >= 128) {
        past.left = Math.max(past.left, opening.x - x);
        past.right = Math.max(past.right, x + 1 - right);
      }
      const reel = Math.floor((x + 0.5 - opening.x) * columns / opening.width);
      if (reel < 0 || reel >= columns) continue;
      if (tiles[i * 4 + 3]! < wanted - 1) uncovered++;
      if (y >= opening.y && y < bottom) {
        const place = cells[Math.floor((y + 0.5 - opening.y) * rows / opening.height) * columns + reel]!;
        place.pixels++;
        place.coverage += wanted / 255;
        continue;
      }
      if (wanted < 128) continue;
      const above = y < opening.y;
      const edge = edges[reel * 2 + (above ? 0 : 1)]!;
      edge.reach = Math.max(edge.reach, above ? opening.y - y : y + 1 - bottom);
      if (expected[i * 4 + 3]) edge.symbol = true;
      if (symbol) edge.shown = true;
    }
  }
  const pick = (test: (edge: typeof edges[number]) => boolean): ReelEdge[] =>
    edges.filter(test).map(({ reel, side }) => ({ reel, side }));
  // Where the strip has a symbol inside the mask past the cells, but none shows.
  const missing = pick(edge => edge.symbol && !edge.shown);
  // Where only the space between two symbols falls there. Look at these, but they don't fail.
  const empty = pick(edge => edge.reach > 0 && !edge.symbol);
  // Where the mask reaches so far that an extra whole symbol would show, or a whole reel beside the grid.
  const beyond = pick(edge => edge.reach >= cell);
  const column = opening.width / columns;
  if (past.left >= column) beyond.push({ reel: 0, side: 'left' });
  if (past.right >= column) beyond.push({ reel: columns - 1, side: 'right' });
  // Cells with less than half of their area inside the mask at rest.
  const hidden = cells.flatMap(({ pixels, coverage }, i): ReelCell[] =>
    coverage < pixels / 2 ? [{ reel: i % columns, row: Math.floor(i / columns) }] : []);
  return { uncovered, outside, missing, empty, beyond, hidden,
    passes: !uncovered && !outside && !missing.length, fits: !beyond.length && !hidden.length };
}
