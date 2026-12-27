import type { BuiltScene, Element, Point } from '../../../../libs/scenaria/contracts/index.ts';
import { conceptView } from '../../../../libs/scenaria/renderer/index.ts';
import { fillArea } from '../../../../libs/scenaria/splits/fill-area.ts';
import { isFillLayer, RepairLayer } from '../../../../libs/scenaria/splits/saved.ts';
import type { Inspection } from '../scene/Canvas.tsx';
import { Strokes, type Brush } from './inspection.tsx';

/** The layer of a split concept that marks can correct, if this is one. */
export function repairLayer(element: Element | undefined): RepairLayer | undefined {
  return RepairLayer.safeParse(element?.kind).data;
}

/** What tells the marks of one layer from those of another, of the same layer after a swap, or of a fill. */
export const edgeKey = ({ grid }: BuiltScene, layer: RepairLayer, fill?: boolean) => `${layer} ${grid.maskId}${fill ? ' fill' : ''}`;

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
  return marking(scene, 'Mark the concept', view, zoom, at, brush, edgeKey(scene, layer));
}

/** Solid black wherever the scene at rest shows the layer, so that nothing can be filled there. */
export function shownArea(scene: BuiltScene, layer: RepairLayer, files: ReadonlyMap<string, Uint8Array>) {
  const { size } = scene.layouts.landscape, { maskId } = scene.grid;
  const pixels = (kind: Element['kind']) => {
    const element = scene.hierarchy.elements.find(e => e.kind === kind);
    return element && 'variantId' in element ? files.get(element.variantId) : undefined;
  };
  const foreground = pixels('foreground'), reel = maskId && files.get(maskId);
  if (!foreground || !reel || !isFillLayer(layer)) return;
  const area = fillArea(layer, { foreground, frame: pixels('frame'), panel: pixels('panel'), mask: reel.filter((_, i) => i % 4 === 0) });
  const surface = document.createElement('canvas');
  Object.assign(surface, size);
  const image = new ImageData(size.width, size.height);
  area.forEach((hidden, i) => { if (!hidden) image.data[i * 4 + 3] = 255; });
  surface.getContext('2d')!.putImageData(image, 0, 0);
  return surface.toDataURL();
}

/** The layer to mark for a fill, over the faint Background, with the part that the scene shows shaded. */
export function markFill(scene: BuiltScene, layer: RepairLayer, zoom: number, at: Point, brush: Brush, blocked: string | undefined): Inspection | undefined {
  const { size } = scene.layouts.landscape, concept = splitConcept(scene);
  const picture = (kind: Element['kind']) => {
    const element = scene.hierarchy.elements.find(e => e.kind === kind);
    return element && 'variantId' in element ? element.variantId : undefined;
  };
  const own = picture(layer), behind = picture('background');
  if (!own || !behind || !concept || !blocked) return;
  const view = conceptView(concept, size), painting = view.sprites[0]!;
  view.sprites = [...own === behind ? [] : [{ ...painting, imageId: behind, opacity: .3 }], { ...painting, imageId: own }];
  return marking(scene, 'Mark the hidden area', view, zoom, at, brush, edgeKey(scene, layer, true), blocked);
}

/** One part of the picture, enlarged, with the marks over it. */
function marking(scene: BuiltScene, label: string, view: Inspection['view'], zoom: number, at: Point, brush: Brush, key: string, blocked?: string): Inspection {
  const { size } = scene.layouts.landscape;
  const width = Math.max(1, Math.round(size.width / zoom)), height = Math.max(1, Math.round(size.height / zoom));
  const crop = { x: Math.round((size.width - width) * at.x), y: Math.round((size.height - height) * at.y), width, height };
  return { label, view, crop, overlay: <Strokes key={key} {...{ brush, crop, blocked }} matrix={view.sprites[0]!.transform} source={size} /> };
}
