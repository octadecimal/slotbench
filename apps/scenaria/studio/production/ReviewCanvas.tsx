import { useId, useLayoutEffect, useRef, type PointerEvent } from 'react';
import type { BuiltScene } from '../../../../libs/scenaria/contracts/index.ts';
import { drawScene, transformPoint, type Matrix } from '../../../../libs/scenaria/scene/drawing.ts';
import { Divider } from '../../../../libs/scenaria/ui/index.tsx';
import { brushMapping, sourceMatrix, type Mark } from './brush.ts';
import { concept, corrected, names, paint, size, texture, type Artwork, type Target } from './garden.ts';

export type Brush = {
  mode: Mark['mode'];
  diameter: number;
  marks: Mark[];
  preview: 'marks' | 'isolated' | 'scene';
};

type Props = {
  scene: BuiltScene;
  active: Record<Target, Artwork>;
  focus: Target;
  assembled: boolean;
  detail: boolean;
  zoom: number;
  brush: Brush | null;
  onMark: ((mark: Mark) => void) | null;
  comparison: Artwork | 'concept' | null;
  split: number;
  onSplit: (value: number) => void;
};

function transform(ctx: CanvasRenderingContext2D, m: Matrix) {
  ctx.transform(m.a, m.b, m.c, m.d, m.tx, m.ty);
}

export function ReviewCanvas({ scene, active, focus, assembled, detail, zoom, brush, onMark,
  comparison, split, onSplit }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const cursor = useRef<HTMLSpanElement>(null);
  const id = useId();
  const stroke = useRef<{ pointer: number; mark: Mark } | null>(null);
  const { sprites } = drawScene(scene);
  const sprite = sprites.find(s => s.elementId === focus + '-art')!;
  const crop = scene.variants.find(v => v.id === sprite.imageId)!.crop;
  const center = transformPoint(sprite.transform, { x: crop.output.width / 2, y: crop.output.height / 2 });
  const extent = 120 / zoom;
  const view = detail ? { x: center.x - extent / 2, y: center.y - extent / 2, width: extent, height: extent }
    : { x: 0, y: 0, ...size };
  const viewport = (width: number, height: number): Matrix => ({
    a: width / view.width, b: 0, c: 0, d: height / view.height,
    tx: -view.x * width / view.width, ty: -view.y * height / view.height,
  });
  const marking = brush?.preview === 'marks';
  const isolated = brush?.preview === 'isolated';
  const label = !assembled ? 'Approved concept' : isolated ? 'Isolated cutout' : marking ? 'Mark source'
    : brush ? 'Cutout in scene' : comparison ? 'Artwork comparison' : 'Assembled scene';

  function render() {
    const canvas = ref.current!;
    const ctx = canvas.getContext('2d')!;
    ctx.reset();
    ctx.imageSmoothingEnabled = false;
    transform(ctx, viewport(canvas.width, canvas.height));
    const current = active[focus];
    function layers(candidate: Artwork | null) {
      for (const layer of sprites) {
        if (isolated && layer !== sprite) continue;
        ctx.save();
        ctx.globalAlpha = layer.opacity;
        if (layer.kind === 'artwork') {
          const target = layer.elementId === 'left-art' ? 'left' : 'right';
          const variant = scene.variants.find(v => v.id === layer.imageId)!;
          transform(ctx, sourceMatrix(layer.transform, variant.crop));
          if (target === focus && marking) {
            ctx.globalAlpha = 0.55;
            ctx.drawImage(current.source, 0, 0);
            ctx.globalAlpha = layer.opacity;
          }
          const cutout = brush && target === focus && !marking ? corrected(current, brush.marks)
            : target === focus && candidate ? candidate.cutout : active[target].cutout;
          ctx.drawImage(cutout, 0, 0);
        } else {
          transform(ctx, layer.transform);
          ctx.drawImage(texture(layer.imageId, layer.tint), 0, 0, layer.size.width, layer.size.height);
        }
        ctx.restore();
      }
    }
    if (!assembled) {
      ctx.drawImage(concept, 0, 0);
      return;
    }
    layers(null);
    if (comparison) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(view.x + view.width * split / 100, view.y, view.width, view.height);
      ctx.clip();
      ctx.clearRect(view.x, view.y, view.width, view.height);
      if (comparison === 'concept') {
        if (detail) transform(ctx, sourceMatrix(sprite.transform, crop));
        ctx.drawImage(concept, 0, 0);
      } else layers(comparison);
      ctx.restore();
    } else if (brush && marking) {
      transform(ctx, sourceMatrix(sprite.transform, crop));
      ctx.beginPath();
      ctx.rect(0, 0, crop.source.width, crop.source.height);
      ctx.clip();
      ctx.globalAlpha = 0.77;
      const marks = stroke.current ? [...brush.marks, stroke.current.mark] : brush.marks;
      for (const mark of marks) paint(ctx, mark, mark.mode === 'keep' ? '#4cf7ca' : '#ff5478');
    } else if (!brush) {
      transform(ctx, sprite.transform);
      ctx.strokeStyle = 'white';
      ctx.lineWidth = 0.55;
      ctx.strokeRect(0, 0, sprite.size.width, sprite.size.height);
    }
  }

  useLayoutEffect(() => {
    if (!marking || !onMark) stroke.current = null;
    render();
  });

  function pointer(event: PointerEvent<HTMLCanvasElement>) {
    if (!brush || !marking || !onMark) return;
    const canvas = event.currentTarget;
    const rect = canvas.getBoundingClientRect();
    const screen = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    const { axisX, axisY, point } = brushMapping(sprite.transform, crop,
      viewport(rect.width, rect.height), brush.diameter / 2);
    const p = point(screen, stroke.current?.pointer === event.pointerId);
    if (cursor.current) {
      cursor.current.hidden = !p;
      cursor.current.style.left = screen.x + 'px';
      cursor.current.style.top = screen.y + 'px';
    }
    if (event.type === 'pointerdown') {
      if (!p || event.button !== 0 || stroke.current) return;
      canvas.setPointerCapture(event.pointerId);
      stroke.current = { pointer: event.pointerId, mark: { mode: brush.mode, axisX, axisY, points: [p] } };
    } else if (stroke.current?.pointer === event.pointerId) {
      if (p) stroke.current.mark.points.push(p);
      if (event.type === 'pointerup') {
        onMark(stroke.current.mark);
        stroke.current = null;
      }
    } else return;
    render();
  }

  return <div className={'artboard production-board' + (detail ? ' detail' : '')}>
    <div className="artboard-label"><strong>{detail ? names[focus] : 'Landscape'}</strong>
      <span>{label}</span></div>
    <div className="artboard-image production-stage">
      <canvas id={id} ref={ref} width={detail ? 720 : 1280} height={720} role="img" aria-label={label}
        className={marking && onMark ? 'marking' : ''} onPointerDown={pointer} onPointerMove={pointer}
        onPointerUp={pointer} onLostPointerCapture={() => { stroke.current = null; render(); }}
        onPointerLeave={() => { if (cursor.current) cursor.current.hidden = true; }} />
      {marking && onMark && brush && <span className={'brush-ring ' + brush.mode} ref={cursor} hidden
        style={{ width: brush.diameter, height: brush.diameter }} />}
      {comparison && <>
        {split > 21 && <span className="comparison-label start">Current</span>}
        {split < 79 && <span className="comparison-label end">{comparison === 'concept' ? 'Concept' : 'Candidate'}</span>}
        <div style={{ position: 'absolute', inset: 0, left: split + '%', right: 'auto' }}>
          <Divider label="Comparison divider" controls={id} axis="x" className="ember-comparison-divider"
            value={split} min={0} max={100} step={5} onChange={onSplit}
            unitsPerPixel={() => 100 / ref.current!.clientWidth} />
        </div>
      </>}
    </div>
  </div>;
}
