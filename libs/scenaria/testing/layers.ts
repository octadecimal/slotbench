import type { ApprovedBreakdown, BuiltScene, Element, Placement, VariantRef } from '../contracts/index.ts';
import { provisionalSymbols, symbolImage } from '../scene/symbols.ts';

// A small three-layer scene whose picture can be worked out one pixel at a time.
type Color = readonly [number, number, number, number];
const clear: Color = [0, 0, 0, 0];
const size = { width: 320, height: 180 };
const whole = { x: 0, y: 0, ...size };
// Cells of 32 px draw each symbol pixel once.
const cell = 32;
const grid = {
  opening: { x: 80, y: 42, width: 5 * cell, height: 3 * cell }, columns: 5, rows: 3,
  symbols: ['sun', 'moon', 'star', 'sun', 'star', 'moon', 'sun', 'moon', 'star', 'moon', 'star', 'moon', 'sun', 'moon', 'sun'],
};
export const layerMaskId = 'reel-mask';

/** The reel area: an arch that reaches past the grid on every side. */
const open = (x: number, y: number) => Math.abs(x - 159.5) < 86 && y < 150 && y > 20 + (x - 159.5) ** 2 / 500;

const paint = {
  scenery: (x: number, y: number): Color => y > 140 ? [38, 60 + x % 7, 52, 255] : [40 + (y >> 1), 60 + (x >> 2), 120 - (y >> 2), 255],
  // Wider than the reel area, so it also lies behind the frame.
  panel: (x: number, y: number): Color => x >= 68 && x < 252 && y >= 14 && y < 156 ? [44, 20 + (y >> 3), 78, 255] : clear,
  frame: (x: number, y: number): Color => x < 58 || x >= 262 || y < 8 || y >= 164 || open(x, y) ? clear
    : (x + y) % 9 < 3 ? [255, 211, 122, 255] : [155, 75, 43, 255],
  // Two pots in front of the frame, with a soft rim.
  foreground: (x: number, y: number): Color => {
    const distance = Math.min(Math.hypot(x - 62, y - 150), Math.hypot(x - 258, y - 146));
    return distance < 25 ? [30, 140 + (x & 15), 90, 255] : distance < 27 ? [30, 140, 90, 128] : clear;
  },
};
type Layer = keyof typeof paint;

function raster(pixel: (x: number, y: number) => Color) {
  const bytes = new Uint8Array(size.width * size.height * 4);
  for (let y = 0; y < size.height; y++) {
    for (let x = 0; x < size.width; x++) bytes.set(pixel(x, y), (y * size.width + x) * 4);
  }
  return bytes;
}
const solid = (value: number): Color => [value, value, value, 255];

/** Every picture of the scene, at the concept's size like the split's layers. */
export function layerImages() {
  const images = new Map([[layerMaskId, raster((x, y) => solid(open(x, y) ? 255 : 0))]]);
  for (const [id, pixel] of Object.entries(paint)) {
    images.set(id + '-1', raster(pixel));
    if (id !== 'scenery') images.set(id + '-coverage', raster((x, y) => solid(pixel(x, y)[3])));
  }
  return images;
}

/** What concept review approves: no frame, no panel and no props. */
export const layerApproval: ApprovedBreakdown = {
  projectId: 'demo', sceneId: 'layers', approvalId: 'layers-1', planRevision: 1, conceptId: 'concept', source: size, grid,
  roots: ['foreground', 'machine', 'scenery'],
  elements: [
    { id: 'foreground', name: 'Foreground', kind: 'foreground', region: whole },
    { id: 'machine', name: 'Reels', kind: 'group', children: ['reels'] },
    { id: 'reels', name: 'Runtime reels', kind: 'reels' },
    { id: 'scenery', name: 'Background', kind: 'background', region: whole },
  ],
};

/** The built scene. Leave out what a split could not separate. */
export function layerScene({ frame = true, panel = true } = {}): BuiltScene {
  const placement = (x = 0, y = 0): Placement =>
    ({ position: { x, y }, scaleX: 1, scaleY: 1, rotation: 0, visible: true, opacity: 1 });
  const placements: Record<string, Placement> = { machine: placement(), reels: placement() };
  const variants: VariantRef[] = [];
  const pivot = { x: size.width / 2, y: size.height / 2 };
  function layer(id: Layer, name: string, kind: 'background' | 'panel' | 'frame' | 'foreground'): Element {
    placements[id] = placement(pivot.x, pivot.y);
    variants.push({ id: id + '-1', assetId: id, sourceId: 'concept', pivot, crop: { source: size, region: whole, output: size },
      ...(kind !== 'background' && { maskId: id + '-coverage' }) });
    return { id, name, kind, assetId: id, variantId: id + '-1' };
  }
  const elements: Element[] = [
    layer('foreground', 'Foreground', 'foreground'),
    { id: 'machine', name: 'Reels', kind: 'group', children: [...frame ? ['frame'] : [], 'reels', ...panel ? ['panel'] : []] },
    ...frame ? [layer('frame', 'Frame', 'frame')] : [],
    { id: 'reels', name: 'Runtime reels', kind: 'reels' },
    ...panel ? [layer('panel', 'Panel', 'panel')] : [],
    layer('scenery', 'Background', 'background'),
  ];
  return structuredClone({
    projectId: 'demo', sceneId: 'layers', state: 'built', schemaVersion: 1, revisionId: 'v1', variants,
    grid: { ...grid, maskId: layerMaskId }, hierarchy: { roots: layerApproval.roots, elements },
    layouts: { landscape: { size, safeArea: whole, placements } },
  });
}

// The reel's own symbols, then the provisional set in order, as a loop.
function symbolAt(column: number, row: number) {
  const own = [0, 1, 2].map(at => grid.symbols[at * 5 + column]!);
  const last = provisionalSymbols.indexOf(own[2]!);
  const loop = [...own, ...Array.from({ length: 6 }, (_, i) => provisionalSymbols[(last + 1 + i) % 3]!)];
  return loop.at(row % loop.length)!;
}

/**
 * The picture this scene must give, worked out from the layers without the drawing code.
 * `reels` moves and enlarges the whole Reels group and `offset` moves the symbols by cells.
 */
export function layerPicture({ hidden = [], reels = { x: 0, y: 0, scale: 1 }, front = { x: 0, y: 0 }, offset = 0 }: {
  hidden?: readonly (Layer | 'reels')[]; reels?: { x: number; y: number; scale: number }; front?: { x: number; y: number }; offset?: number;
} = {}) {
  const symbols = new Map(provisionalSymbols.map(id => [id, symbolImage(id).rgba]));
  const shows = (layer: Layer | 'reels') => !hidden.includes(layer);
  return raster((x, y) => {
    let color = [0, 0, 0];
    const over = ([r, g, b, a]: Color) => { color = [r, g, b].map((value, i) => value * a / 255 + color[i]! * (1 - a / 255)); };
    if (shows('scenery')) over(paint.scenery(x, y));
    const u = Math.floor((x + 0.5 - reels.x) / reels.scale);
    const v = Math.floor((y + 0.5 - reels.y) / reels.scale);
    if (shows('panel')) over(paint.panel(u, v));
    const column = Math.floor((u - grid.opening.x) / cell);
    if (shows('reels') && open(u, v) && column >= 0 && column < 5) {
      const down = v - grid.opening.y - offset * cell;
      const row = Math.floor(down / cell);
      const at = ((down - row * cell) * cell + (u - grid.opening.x) % cell) * 4;
      const [r, g, b, a] = symbols.get(symbolAt(column, row))!.subarray(at, at + 4);
      over([r!, g!, b!, a!]);
    }
    if (shows('frame')) over(paint.frame(u, v));
    if (shows('foreground')) over(paint.foreground(x - front.x, y - front.y));
    return [Math.round(color[0]!), Math.round(color[1]!), Math.round(color[2]!), 255];
  });
}
