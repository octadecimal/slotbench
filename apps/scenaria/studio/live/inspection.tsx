import { useId, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import type { BuiltScene, Dimensions, Point, Region, VariantRef } from '../../../../libs/scenaria/contracts/index.ts';
import { conceptView, sceneView } from '../../../../libs/scenaria/renderer/index.ts';
import { transformPoint, type Matrix } from '../../../../libs/scenaria/scene/drawing.ts';
import { capturePointer } from '../../../../libs/scenaria/ui/index.tsx';
import { sourceMatrix } from '../production/brush.ts';
import type { Inspection } from '../scene/Canvas.tsx';
import { tour } from '../tours/controls.ts';

import type { Candidate } from './candidate.ts';
export { Candidate } from './candidate.ts';
type Comparison = Pick<Candidate, 'elementId' | 'pivot' | 'artwork'>;
export type Mark = { mode: 'keep' | 'remove'; radius: number; points: Point[] };
export type Brush = {
  marks: Mark[]; mode: Mark['mode']; radius: number;
  begin: () => void; cancel: () => void; commit: (mark: Mark) => void;
};

export function Strokes({ brush, matrix, source, crop, blocked }: {
  brush: Brush; matrix: Matrix; source: Dimensions; crop: Region;
  /** A picture that is solid black where no mark counts. Marks don't show there. */
  blocked?: string | undefined;
}) {
  const clip = useId();
  const pending = useRef<{ pointer: number; mark: Mark } | null>(null);
  // Pointers pressed here. A tour's own can't be captured, and draws all the same.
  const pressed = useRef(new Set<number>());
  const [draft, draw] = useState<Mark>();
  const group = useRef<SVGGElement>(null);
  const { a, b, c, d, tx, ty } = matrix;
  // A conflict or canvas error can remove the SVG before pointer capture is lost.
  const { cancel } = brush;
  useLayoutEffect(() => () => {
    pressed.current.clear();
    if (!pending.current) return;
    pending.current = null;
    cancel();
  }, [cancel]);

  function pointer(e: PointerEvent<SVGSVGElement>) {
    const inverse = group.current?.getScreenCTM()?.inverse();
    if (!inverse) return;
    const { x, y } = new DOMPoint(e.clientX, e.clientY).matrixTransform(inverse);
    if (e.type === 'pointerdown') {
      if (pending.current || e.button !== 0) return;
      capturePointer(e);
      pressed.current.add(e.pointerId);
    }
    if (!pressed.current.has(e.pointerId)) return;
    // Split at the source boundary and at the edge of the part that is shown. Do not join a stroke across an excursion.
    const shown = e.currentTarget.getBoundingClientRect();
    const inside = x >= 0 && y >= 0 && x < source.width && y < source.height
      && e.clientX >= shown.left && e.clientY >= shown.top && e.clientX < shown.right && e.clientY < shown.bottom;
    if (inside) {
      if (!pending.current) brush.begin();
      const stroke = pending.current ??= { pointer: e.pointerId,
        mark: { mode: brush.mode, radius: brush.radius, points: [] } };
      if (stroke.pointer !== e.pointerId) return;
      const last = stroke.mark.points.at(-1);
      if (!last || Math.hypot(x - last.x, y - last.y) >= 0.5) stroke.mark.points.push({ x, y });
      draw({ ...stroke.mark });
    }
    if ((!inside || e.type === 'pointerup') && pending.current?.pointer === e.pointerId) {
      brush.commit(pending.current.mark);
      pending.current = null;
      draw(undefined);
    }
  }
  function end({ type, pointerId }: PointerEvent) {
    pressed.current.delete(pointerId);
    // A finished stroke is already committed. Any other leaves no mark, and losing capture ends whichever one is drawn.
    if (!pending.current || (type !== 'lostpointercapture' && pending.current.pointer !== pointerId)) return;
    brush.cancel();
    pending.current = null;
    draw(undefined);
  }
  return <svg {...tour('marks')} className="live-marks" aria-label="Mark source" role="img"
    viewBox={[crop.x, crop.y, crop.width, crop.height].join(' ')} preserveAspectRatio="none"
    onPointerDown={pointer} onPointerMove={pointer} onPointerUp={event => { pointer(event); end(event); }}
    onPointerCancel={end} onLostPointerCapture={end}>
    {/* A press must not land on a line, because a stroke that it cancels takes the line away and the press with it. */}
    <g ref={group} pointerEvents="none" transform={'matrix(' + [a, b, c, d, tx, ty].join(' ') + ')'}>
      {blocked && <>
        <mask id={clip} maskUnits="userSpaceOnUse" x="0" y="0" width={source.width} height={source.height}>
          <rect width={source.width} height={source.height} fill="white" />
          <image href={blocked} width={source.width} height={source.height} />
        </mask>
        <image href={blocked} width={source.width} height={source.height} opacity=".55" />
      </>}
      <g mask={blocked && `url(#${clip})`}>{[...brush.marks, ...draft ? [draft] : []].map(({ mode, points, radius }, i) =>
        <polyline key={i} data-mark={i < brush.marks.length ? mode : undefined} fill="none" stroke={mode === 'keep' ? '#4cf7ca' : '#ff5478'}
          strokeWidth={2 * radius} strokeLinecap="round" strokeLinejoin="round" opacity=".8"
          points={[points[0]!, ...points].map(p => p.x + ',' + p.y).join(' ')} />)}</g>
    </g>
  </svg>;
}

export function replacement(scene: BuiltScene, candidate: Comparison) {
  const next = structuredClone(scene);
  const element = next.hierarchy.elements.find(e => e.id === candidate.elementId);
  const variant = candidate.artwork.variant;
  if (!element || !('variantId' in element) || variant.assetId !== element.assetId) throw new Error('Target changed');
  if (!next.variants.some(v => v.id === variant.id)) next.variants.push(variant);
  element.variantId = variant.id;
  element.pivots = { ...element.pivots, [variant.id]: candidate.pivot };
  return next;
}

// Reveal only the selected artwork path in the inspection copy. Editing
// visibility in the saved document would affect locks, history and other tabs.
function reveal(scene: BuiltScene, selected: string) {
  const elements = scene.hierarchy.elements;
  const target = elements.find(e => e.id === selected);
  const art = target?.kind === 'prop' && elements.find(e => e.kind === 'artwork' && target.children.includes(e.id));
  let id: string | undefined = art ? art.id : selected;
  let copy = scene;
  while (id) {
    const placement = scene.layouts.landscape.placements[id];
    if (!placement) break;
    if (!placement.visible || !placement.opacity) {
      if (copy === scene) copy = structuredClone(scene);
      copy.layouts.landscape.placements[id] = { ...placement, visible: true, opacity: placement.opacity || 1 };
    }
    const child: string = id;
    id = elements.find(e => 'children' in e && e.children.includes(child))?.id;
  }
  return copy;
}

export function inspect(saved: BuiltScene, selected: string, zoom: number, isolated: boolean,
  review: { kind: 'concept'; id: string; region?: Region } | { kind: 'candidate'; item: Candidate; method?: string }
    | { kind: 'mask'; variant: VariantRef; brush: Brush }): Inspection | undefined {
  const visible = review.kind === 'concept' ? saved : reveal(saved, selected);
  const revealed = visible !== saved;
  let scene = visible;
  if (review.kind === 'candidate' && review.method) {
    const originalId = review.item.variantId;
    const original = saved.variants.find(v => v.id === originalId);
    const element = saved.hierarchy.elements.find(e => e.id === selected);
    if (!original || !element || !('variantId' in element) || element.assetId !== original.assetId) return;
    if (element.variantId !== original.id) {
      scene = replacement(visible, { elementId: selected, artwork: { variant: original },
        pivot: element.pivots?.[original.id] ?? original.pivot });
    }
  }
  const focus = sceneView(scene, selected || undefined);
  const sprite = focus.sprites.find(s => s.kind === 'artwork') ?? focus.sprites[0];
  const region = review.kind === 'concept' && review.region;
  const { width, height } = focus.size;
  const center = region ? { x: region.x + region.width / 2, y: region.y + region.height / 2 }
    : sprite && selected ? transformPoint(sprite.transform, { x: sprite.size.width / 2, y: sprite.size.height / 2 })
    : { x: width / 2, y: height / 2 };
  const w = Math.max(1, Math.round(width / zoom));
  const h = Math.max(1, Math.round(height / zoom));
  const crop = { x: Math.max(0, Math.min(width - w, Math.round(center.x - w / 2))),
    y: Math.max(0, Math.min(height - h, Math.round(center.y - h / 2))), width: w, height: h };
  // Crops clamp at the scene edge. Keep both versions of an edge prop visible.
  const initialSplit = Math.max(1, Math.min(99, Math.round(100 * (center.x - crop.x) / w)));
  const view = isolated ? focus : sceneView(scene);
  if (review.kind === 'concept') return {
    label: 'Concept / Scene', view, crop, initialSplit, before: conceptView(review.id, focus.size),
  };
  if (review.kind === 'candidate') {
    const next = replacement(scene, review.item);
    return {
      label: review.method ? 'Original / ' + review.method : 'Current / Candidate',
      before: view, crop, initialSplit, revealed,
      view: sceneView(next, isolated ? selected : undefined),
      ...(review.method && !isolated && { candidateFocus: sceneView(next, selected) }),
    };
  }
  if (!sprite || sprite.kind !== 'artwork') return;
  const { variant, brush } = review;
  const matrix = sourceMatrix(sprite.transform, variant.crop);
  const source = variant.crop.source;
  view.sprites.push({ ...sprite, imageId: variant.sourceId, transform: matrix, size: source, opacity: 0.55 });
  return { label: 'Mark source', view, crop, revealed,
    overlay: <Strokes key={variant.id} {...{ brush, matrix, source, crop }} /> };
}
