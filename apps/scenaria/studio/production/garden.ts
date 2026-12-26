import type { BuiltScene, Dimensions } from '../../../../libs/scenaria/contracts/index.ts';
import { symbolImage, provisionalSymbols } from '../../../../libs/scenaria/scene/symbols.ts';
import { approval, scene, syntheticImages } from '../../../../libs/scenaria/testing/index.ts';
import type { Mark } from './brush.ts';

export type Target = 'left' | 'right';
export type Artwork = {
  id: string;
  name: string;
  source: HTMLCanvasElement;
  cutout: HTMLCanvasElement;
  issue?: string;
};
export type Request = {
  target: Target;
  base: Artwork;
} & ({ kind: 'retry' } | { kind: 'prompt'; prompt: string } | { kind: 'refine'; marks: Mark[] });

function surface({ width, height }: Dimensions, bytes?: Uint8Array) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  if (bytes) ctx.putImageData(new ImageData(new Uint8ClampedArray(bytes), width, height), 0, 0);
  return ctx;
}

export const names = { left: 'Left lantern', right: 'Right lantern' };
export const size = approval.source;
export const assets = new Map<string, HTMLCanvasElement>();
const tinted = new Map<string, HTMLCanvasElement>();
export function texture(id: string, tint: string) {
  const image = assets.get(id)!;
  if (tint === '#ffffff') return image;
  const key = id + tint;
  if (!tinted.has(key)) {
    const ctx = surface(image);
    ctx.drawImage(image, 0, 0);
    ctx.globalCompositeOperation = 'source-in';
    ctx.fillStyle = tint;
    ctx.fillRect(0, 0, image.width, image.height);
    tinted.set(key, ctx.canvas);
  }
  return tinted.get(key)!;
}
const pixels = syntheticImages();
export const concept = surface(size, pixels.get(approval.conceptId)).canvas;
for (const variant of scene().variants) {
  for (const id of [variant.id, ...Object.values(variant.effects ?? {})]) {
    assets.set(id, surface(variant.crop.output, pixels.get(id)).canvas);
  }
}
for (const id of provisionalSymbols) {
  const image = symbolImage(id);
  assets.set(id, surface(image, image.rgba).canvas);
}

const missingRows = 12;
const leftOrigin = { x: 6, y: 84 };

export function garden(): BuiltScene {
  const input = scene(true);
  const left = input.variants.find(v => v.assetId === 'left')!;
  // Simulate a too-tight extraction while keeping the base registered.
  left.crop.region.y += missingRows;
  left.crop.region.height -= missingRows;
  left.crop.output.height -= missingRows;
  left.pivot.y -= missingRows;
  return input;
}

function lantern(target: Target, clipped = false) {
  const ctx = surface(size);
  ctx.drawImage(assets.get(target + '-1')!, target === 'left' ? leftOrigin.x : 274, leftOrigin.y);
  if (clipped) ctx.clearRect(0, 0, size.width, leftOrigin.y + missingRows);
  return ctx.canvas;
}

// Only the synthetic provider knows which opaque roof pixels were lost.
function coversRoof(cutout: HTMLCanvasElement) {
  const { width } = assets.get('left-1')!;
  const source = pixels.get('left-1')!;
  const mask = cutout.getContext('2d')!.getImageData(leftOrigin.x, leftOrigin.y, width, missingRows).data;
  for (let i = 3; i < mask.length; i += 4) {
    if (source[i] && mask[i]! < 128) return false;
  }
  return true;
}

export const originals: Record<Target, Artwork> = {
  left: { id: 'left-1', name: 'Original', source: concept, cutout: lantern('left', true),
    issue: 'The left lantern roof is clipped. Keep the tip or retry the extraction.' },
  right: { id: 'right-1', name: 'Original', source: concept, cutout: lantern('right') },
};

// Work in a unit-radius coordinate system, then project the entire swept
// path (including caps) back into the source. The canvas clips at source edges.
export function paint(ctx: CanvasRenderingContext2D, mark: Mark, color: string) {
  const { axisX: x, axisY: y, points } = mark;
  const basis = new DOMMatrix([x.x, x.y, y.x, y.y, 0, 0]);
  const inverse = basis.inverse();
  ctx.save();
  ctx.transform(basis.a, basis.b, basis.c, basis.d, 0, 0);
  ctx.strokeStyle = color;
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.lineWidth = 2;
  ctx.beginPath();
  const start = inverse.transformPoint(points[0]!);
  if (points.every(p => p.x === points[0]!.x && p.y === points[0]!.y)) {
    // A tap has no line segment for the canvas to stroke.
    ctx.arc(start.x, start.y, 1, 0, 2 * Math.PI);
    ctx.fillStyle = color;
    ctx.fill();
  } else {
    ctx.moveTo(start.x, start.y);
    for (const point of points) {
      const p = inverse.transformPoint(point);
      ctx.lineTo(p.x, p.y);
    }
    ctx.stroke();
  }
  ctx.restore();
}

export function corrected(base: Artwork, marks: Mark[]) {
  const ctx = surface(size);
  ctx.drawImage(base.cutout, 0, 0);
  for (const mark of marks) {
    ctx.globalCompositeOperation = mark.mode === 'keep' ? 'source-over' : 'destination-out';
    paint(ctx, mark, '#fff');
  }
  ctx.globalCompositeOperation = 'source-in';
  ctx.drawImage(base.source, 0, 0);
  return ctx.canvas;
}

export function exampleMarks(target: Target): Mark[] {
  const x = target === 'left' ? 26 : 294;
  return [
    { mode: 'keep', axisX: { x: 2, y: 0 }, axisY: { x: 0, y: 2 },
      points: [{ x: x - 9, y: 96 }, { x, y: 87 }, { x: x + 9, y: 96 }] },
    { mode: 'keep', axisX: { x: 6, y: 0 }, axisY: { x: 0, y: 6 }, points: [{ x, y: 94 }] },
    { mode: 'remove', axisX: { x: 2, y: 0 }, axisY: { x: 0, y: 2 },
      points: [{ x: x + 3, y: 85 }, { x: x + 13, y: 95 }] },
  ];
}

// Deterministic synthetic provider. Results belong to the captured request,
// even if focus changes while waiting for a new variant.
export async function generate(request: Request, number: number): Promise<Artwork> {
  const { target, base } = request;
  const id = target + '-' + (number + 1);
  if (request.kind === 'refine') {
    const cutout = corrected(base, request.marks);
    const art: Artwork = { id, name: 'Correction ' + number, source: base.source, cutout };
    if (base.issue && !coversRoof(cutout)) art.issue = base.issue;
    return art;
  }
  await new Promise(resolve => setTimeout(resolve, 1200));
  if (request.kind === 'retry') {
    const ctx = surface(size);
    ctx.drawImage(lantern(target), 0, 0);
    ctx.globalCompositeOperation = 'source-in';
    ctx.drawImage(base.source, 0, 0);
    return { id, name: 'Retry ' + number, source: base.source, cutout: ctx.canvas };
  }
  const source = surface(size);
  source.drawImage(base.source, 0, 0);
  const x = target === 'left' ? 6 : 274;
  const glass = source.getImageData(x, 105, 40, 24);
  for (let i = 0; i < glass.data.length; i += 4) {
    if (glass.data[i] === 255) {
      glass.data[i] = 85;
      glass.data[i + 1] = 215;
      glass.data[i + 2] = 255;
    }
  }
  source.putImageData(glass, x, 105);
  const cutout = surface(size);
  cutout.drawImage(base.cutout, 0, 0);
  cutout.globalCompositeOperation = 'source-in';
  cutout.drawImage(source.canvas, 0, 0);
  return { ...base, id, name: 'Variant ' + number, source: source.canvas, cutout: cutout.canvas };
}
