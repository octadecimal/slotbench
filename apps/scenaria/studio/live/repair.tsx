import type { BuiltScene, Element, Point } from '../../../../libs/scenaria/contracts/index.ts';
import { conceptView } from '../../../../libs/scenaria/renderer/index.ts';
import type { RepairLayer } from '../../../../libs/scenaria/splits/saved.ts';
import type { Inspection } from '../scene/Canvas.tsx';
import { Strokes, type Brush } from './inspection.tsx';

/** The layer of a split concept whose edge can be corrected with marks, if this is one. */
export function repairLayer(element: Element | undefined): RepairLayer | undefined {
  const kind = element?.kind;
  return kind === 'foreground' || kind === 'frame' || kind === 'reels' ? kind : undefined;
}

/** What tells the marks of one layer from those of another, or of the same layer after a swap. */
export const edgeKey = ({ grid }: BuiltScene, layer: RepairLayer) => `${layer} ${grid.maskId}`;

/** Every layer of a split was cut from this concept. */
export const splitConcept = ({ variants }: BuiltScene) => variants[0]?.sourceId;

/**
 * The concept to mark, faint where the layer isn't. `at` is where the enlarged part lies, from 0 to 1 on each
 * axis. The marks are on the picture, so a layer that was moved or hidden in the scene is marked all the same.
 */
export function markEdge(scene: BuiltScene, layer: RepairLayer, zoom: number, at: Point, brush: Brush): Inspection | undefined {
  const { size } = scene.layouts.landscape, { maskId } = scene.grid, concept = splitConcept(scene);
  const element = scene.hierarchy.elements.find(e => e.kind === layer);
  if (!element || !concept || !maskId) return;
  const view = conceptView(concept, size), painting = view.sprites[0]!;
  view.sprites = [{ ...painting, opacity: .3 }, layer === 'reels' || !('variantId' in element)
    ? { ...painting, clip: { transform: painting.transform, size, imageId: maskId } }
    : { ...painting, imageId: element.variantId }];
  const width = Math.max(1, Math.round(size.width / zoom)), height = Math.max(1, Math.round(size.height / zoom));
  const crop = { x: Math.round((size.width - width) * at.x), y: Math.round((size.height - height) * at.y), width, height };
  return { label: 'Mark the concept', view, crop,
    overlay: <Strokes key={edgeKey(scene, layer)} {...{ brush, crop }} matrix={painting.transform} source={size} /> };
}
