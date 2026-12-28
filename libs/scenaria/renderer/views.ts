import { prepareSceneDrawing } from '@slotbench/scene';
import { contains, Dimensions, Grid, Id, type BuiltScene, type Point, type Region } from '../contracts/index.ts';
import { drawScene, gridSprites, type DrawSceneOptions, type DrawnCell, type Sprite } from '../scene/index.ts';

export type View = {
  size: Dimensions;
  sprites: Sprite[];
  parents: ReadonlyMap<string, string>;
  reelName?: string;
  cover?: Region;
  cells?: DrawnCell[];
  smooth?: boolean;
};

// Keep registration in scene pixels, including when showing just one subtree.
// `offset` moves the reels down by that many cells.
export function sceneView(scene: BuiltScene, isolate?: string, offset = 0, options?: DrawSceneOptions): View {
  return editorView(scene, drawScene(scene, offset, drawOptions(isolate, options)), isolate, options);
}

export function prepareSceneView(scene: BuiltScene) {
  const draw = prepareSceneDrawing(scene);
  return (isolate?: string, offset = 0, options?: DrawSceneOptions, positions?: ReadonlyMap<string, Point>) =>
    editorView(scene, draw(offset, drawOptions(isolate, options), positions), isolate, options);
}

function drawOptions(isolate: string | undefined, options?: DrawSceneOptions): DrawSceneOptions | undefined {
  return isolate === undefined ? options : { ...options, lighting: false };
}

function editorView(scene: BuiltScene, { nodes, sprites, cells, smooth }: ReturnType<typeof drawScene>,
  isolate?: string, options?: DrawSceneOptions): View {
  if (isolate !== undefined && !nodes.has(isolate)) throw new RangeError('Unknown layer ' + isolate);
  const parents = new Map<string, string>();
  for (const node of scene.hierarchy.elements) {
    if ('children' in node) for (const child of node.children) parents.set(child, node.id);
  }
  const layoutName = options?.layout ?? 'landscape';
  const size = layoutName === 'portrait' ? scene.layouts.portrait!.size : scene.layouts.landscape.size;
  const view: View = {
    size, sprites, parents, cells, smooth,
    reelName: scene.hierarchy.elements.find(node => node.kind === 'reels')!.name,
  };
  if (isolate !== undefined) {
    view.sprites = sprites.filter(sprite => sprite.kind !== 'lightEffect' && layerPath(view, sprite.elementId).includes(isolate));
  }
  return view;
}

export function layerPath(view: View, id: string): string[] {
  const path = [id];
  let parent = view.parents.get(id);
  while (parent !== undefined) {
    path.push(parent);
    parent = view.parents.get(parent);
  }
  return path.reverse();
}

// A review can precede approval. Only the original painting and optional draft grid are needed.
export function conceptView(conceptId: string, source: Dimensions, grid?: Grid): View {
  const size = Dimensions.parse(source);
  const imageId = Id.parse(conceptId);
  const painting: Sprite = {
    kind: 'background', elementId: imageId, imageId, size, opacity: 1, tint: '#ffffff',
    transform: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
  };
  const view: View = { size, sprites: [painting], parents: new Map() };
  if (!grid) return view;
  const { opening } = Grid.parse(grid);
  if (!contains(size, opening)) throw new RangeError('Opening exceeds painting');
  // Cover the painted symbols wherever the runtime symbols can show.
  view.cover = grid.maskId ? { x: 0, y: 0, ...size } : opening;
  view.reelName = 'Runtime reels';
  view.sprites.push(...gridSprites(grid, size, 'reels'));
  return view;
}
