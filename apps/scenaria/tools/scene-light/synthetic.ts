import { BuiltScene, type Dimensions, type Placement, type Point } from '@slotbench/scene';

export const placement = (x: number, y: number): Placement => ({
  position: { x, y }, rotation: 0, scaleX: 1, scaleY: 1, visible: true, opacity: 1,
});

export function syntheticScene(benchmark = false): BuiltScene {
  const size = benchmark ? { width: 2304, height: 1344 } : { width: 288, height: 168 };
  const art = benchmark ? { width: 500, height: 800 } : { width: 50, height: 80 };
  const fixtureScale = benchmark ? 8 : 1;
  const lightScale = size.width / 1152;
  const at = (x: number, y: number) => placement(x * fixtureScale, y * fixtureScale);
  const layout = (size: Dimensions) => ({
    size, safeArea: { x: 0, y: 0, ...size }, placements: {} as Record<string, Placement>,
    ground: { top: 62 * fixtureScale, depth: 0.3 },
  });
  const landscape = layout(size);
  const portrait = layout({ width: 168, height: 288 });
  const variant = (id: string, size: Dimensions, pivot: Point) => ({
    id: id + '-1', assetId: id, sourceId: id + '-1', pivot,
    crop: { source: size, region: { x: 0, y: 0, ...size }, output: size },
  });
  const variants = [variant('plate', size, { x: 0, y: 0 })];
  const elements: BuiltScene['hierarchy']['elements'] = [
    { kind: 'background', id: 'plate', name: 'Courtyard', assetId: 'plate', variantId: 'plate-1' },
    { kind: 'reels', id: 'reels', name: 'Reels' },
    { kind: 'group', id: 'pieces', name: 'Pieces', children: [] },
    { kind: 'light', id: 'lamp', name: 'Lantern flame', tint: '#ffb254', reach: 260 * lightScale, height: 230 * lightScale },
  ];
  const roots = ['pieces', 'reels', 'plate'];
  landscape.placements.plate = at(0, 0);
  landscape.placements.reels = { ...at(0, 0), visible: false };
  landscape.placements.pieces = at(0, 0);
  landscape.placements.lamp = { ...(benchmark ? at(140, 66) : at(0, -54)), opacity: 0.9 };
  portrait.placements.plate = { ...at(0, 0), scaleX: 168 / 288, scaleY: 288 / 168 };
  portrait.placements.reels = { ...at(0, 0), visible: false };
  portrait.placements.pieces = at(0, 0);
  portrait.placements.lamp = { ...at(0, -54), opacity: 0.75 };

  const children: string[] = [];
  for (let i = 0; i < (benchmark ? 6 : 4); i++) {
    const id = 'piece-' + i;
    const picture = id + '-art';
    const carried = !benchmark && i === 3;
    elements.push({
      kind: 'prop', id, name: carried ? 'Lantern' : 'Piece ' + (i + 1), assetId: id, variantId: id + '-1',
      children: carried ? [picture, 'lamp'] : [picture], ...(!carried && { lit: { amount: 1 } }),
    }, { kind: 'artwork', id: picture, name: 'Artwork' });
    variants.push(variant(id, art, { x: art.width / 2, y: art.height - 8 }));
    children.unshift(id);
    landscape.placements[id] = { ...at(37 + i * (benchmark ? 42 : 69), i % 2 ? 133 : 111),
      scaleX: i === 1 ? 0.88 : 1, scaleY: i === 1 ? 1.12 : 1, rotation: i === 1 ? 0.19 : 0 };
    landscape.placements[picture] = at(0, 0);
    portrait.placements[id] = placement(42 + (i % 2) * 83, 115 + Math.floor(i / 2) * 98);
    portrait.placements[picture] = at(0, 0);
  }
  elements[2] = { kind: 'group', id: 'pieces', name: 'Pieces', children };
  if (benchmark) {
    roots.unshift('lamp');
  } else {
    const shadowSize = { width: 56, height: 20 };
    variants.push(variant('painted', shadowSize, { x: 28, y: 10 }));
    elements.push({ kind: 'shadow', id: 'painted', name: 'Painted shadow', assetId: 'painted',
      variantId: 'painted-1', tint: '#20273d', castBy: 'piece-0' });
    roots.splice(1, 0, 'painted');
    landscape.placements.painted = placement(32, 111);
    portrait.placements.painted = placement(42, 115);
  }

  return BuiltScene.parse({
    state: 'built', schemaVersion: 1, projectId: 'synthetic', sceneId: 'light', revisionId: 'first',
    hierarchy: { roots, elements }, layouts: { landscape, ...(!benchmark && { portrait }) },
    variants, grid: { opening: { x: 0, y: 0, width: 12, height: 12 }, rows: 1, columns: 1, symbols: ['sun'] },
    ...(!benchmark && { looks: [{ id: 'evening', name: 'Evening', light: { strength: 0.55, tint: '#8fa9ff' } }] }),
  });
}

const colors = [[207, 141, 86], [89, 155, 168], [187, 122, 144], [225, 171, 87], [123, 143, 196], [154, 164, 108]];

export function syntheticLightImages(scene: BuiltScene) {
  const daylight = scene.hierarchy.elements.some(e => e.kind === 'light' && 'sun' in e);
  return new Map(scene.variants.map(({ assetId, id, crop: { output: { width, height } } }) => {
    const bytes = new Uint8Array(width * height * 4);
    const [r, g, b] = colors[Number(assetId.slice(-1))] ?? colors[0]!;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const u = (x + 0.5) / width;
        const v = (y + 0.5) / height;
        const i = (y * width + x) * 4;
        if (assetId === 'plate') {
          const tile = v > 0.37 ? Math.floor(u * 12 + (Math.floor(v * 12) % 2) * 0.5) % 2 : 0;
          const contrast = daylight ? 45 : 7;
          bytes.set([49 + 39 * v + contrast * tile, 54 + 36 * v + contrast * tile, 74 + 28 * v + contrast * tile, 255], i);
        } else if (assetId === 'gate') {
          const window = u > 0.20 && u < 0.80 && v > 0.17 && v < 0.54;
          const legs = u > 0.24 && u < 0.76 && v > 0.70;
          bytes.set([177, 148, 96, window || legs ? 0 : 255], i);
        } else if (assetId === 'painted') {
          bytes.set([255, 255, 255, 115 * Math.max(0, 1 - Math.hypot((u - 0.5) / 0.46, (v - 0.5) / 0.38))], i);
        } else {
          const arch = Math.hypot((u - 0.5) / 0.4, Math.min(0, v - 0.28) / 0.2);
          const coverage = Math.max(0, Math.min(1, (1 - arch) * width / 2, (0.9 - v) * height));
          const band = Math.floor(v * 12) % 3 === 0 ? 0.77 : 1;
          const shine = (0.76 + 0.24 * Math.sin(Math.PI * u)) * band;
          bytes.set([r! * shine, g! * shine, b! * shine, 255 * coverage], i);
        }
      }
    }
    return [id, bytes] as const;
  }));
}

export function withDaylight(input: BuiltScene, amount = 1, lampOn = false): BuiltScene {
  const scene = structuredClone(input);
  const landscape = scene.layouts.landscape;
  const large = landscape.size.width > 300;
  const size = large ? { width: 1602, height: 874 } : { width: 88, height: 64 };
  const foot = { x: size.width / 2, y: size.height };
  scene.hierarchy.elements.push(
    { kind: 'light', id: 'sun', name: 'Daylight', sun: { direction: 45, rise: 45 } },
    { kind: 'frame', id: 'gate', name: 'Gate', assetId: 'gate', variantId: 'gate-1',
      lit: { amount, feet: { 'gate-1': foot } } },
  );
  scene.hierarchy.roots.unshift('sun', 'gate');
  scene.variants.push({
    id: 'gate-1', assetId: 'gate', sourceId: 'gate-1', pivot: { x: 0, y: 0 },
    crop: { source: size, region: { x: 0, y: 0, ...size }, output: size },
  });
  landscape.placements.gate = placement(large ? 350 : 100, large ? 140 : 34);
  for (const layout of [landscape, scene.layouts.portrait]) {
    if (!layout) continue;
    layout.placements.sun = placement(0, 0);
    layout.placements.lamp!.visible = lampOn;
    layout.placements.gate ??= placement(35, 84);
  }
  for (const piece of scene.hierarchy.elements) {
    if (piece.kind === 'prop' && piece.lit) piece.lit.amount = amount;
  }
  if (!large) {
    scene.looks?.push(
      { id: 'sun-only', name: 'Daylight', sun: { strength: 1 }, light: { strength: 0 } },
      { id: 'lamp-only', name: 'Lantern', sun: { strength: 0 }, light: { strength: 1 } },
    );
  }
  return BuiltScene.parse(scene);
}

export function benchmarkLightPosition(time: number): Point {
  return { x: 1152 + 800 * Math.sin(time / 1800), y: 516 + 18 * Math.cos(time / 1500) };
}
