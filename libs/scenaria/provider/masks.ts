import sharp from 'sharp';
import { contains, Region, type Dimensions, type OperationInput } from '../contracts/index.ts';
import { propContact } from '../scene/contact.ts';
import { ProviderError, type CutoutProcessing as Processing } from './workflows.ts';
import { propSupport } from './prop-support.ts';

type Refine = Extract<OperationInput['operation'], { kind: 'refine' }>;
export interface PriorMask {
  maskId: string;
  sourceId: string;
  region: Region;
  bounds?: Region;
  alpha: Uint8Array;
}

export function expandCrop(op: Refine, prior?: PriorMask): Region {
  if (!prior || prior.maskId !== op.maskId || prior.sourceId !== op.sourceId
    || !Region.safeParse(prior.region).success || !contains(op.dimensions, prior.region)
    || !(prior.alpha instanceof Uint8Array) || prior.alpha.length !== prior.region.width * prior.region.height) {
    throw new ProviderError('failed', 'Missing or mismatched source mask');
  }
  const { bounds, region } = prior;
  if (bounds && (!Region.safeParse(bounds).success || !contains(op.dimensions, bounds)
    || !contains(bounds, { ...region, x: region.x - bounds.x, y: region.y - bounds.y }))) {
    throw new ProviderError('failed', 'Wrong brush source bounds');
  }
  return expandedRegion(op, region, bounds);
}

function expandedRegion(op: Refine, region: Region, bounds: Region = { x: 0, y: 0, ...op.dimensions }): Region {
  let { x, y } = region;
  let right = x + region.width, bottom = y + region.height;
  for (const { mode, points, radius } of op.marks) {
    if (mode !== 'keep') continue;
    for (const p of points) {
      x = Math.max(bounds.x, Math.min(x, Math.floor(p.x - radius)));
      y = Math.max(bounds.y, Math.min(y, Math.floor(p.y - radius)));
      right = Math.min(bounds.x + bounds.width, Math.max(right, Math.floor(p.x + radius) + 1));
      bottom = Math.min(bounds.y + bounds.height, Math.max(bottom, Math.floor(p.y + radius) + 1));
    }
  }
  return { x, y, width: right - x, height: bottom - y };
}

// Submission visits the same clipped bounds as rendering without allocating
// a pixel buffer or painting. Costs include the first point of each stroke.
export function withinBrushBudget(op: Refine, region: Region, processing: Processing, bounds?: Region) {
  return processing === 'cutout-v2' && brush(op, expandedRegion(op, region, bounds));
}

function brush(op: Refine, crop: Region, data?: Uint8Array, keepPath?: Uint8Array) {
  // Shift the path to sample pixel centers.
  let budget = 32_000_000;
  for (const { mode, points, radius } of op.marks) {
    const path = points.map(({ x, y }) => ({ x: x - 0.5, y: y - 0.5 }));
    let a = path[0]!;
    for (const b of path) {
      const dx = b.x - a.x, dy = b.y - a.y;
      const left = Math.max(crop.x, Math.ceil(Math.min(a.x, b.x) - radius));
      const top = Math.max(crop.y, Math.ceil(Math.min(a.y, b.y) - radius));
      const right = Math.min(crop.x + crop.width - 1, Math.floor(Math.max(a.x, b.x) + radius));
      const bottom = Math.min(crop.y + crop.height - 1, Math.floor(Math.max(a.y, b.y) + radius));
      budget -= 1 + Math.max(0, right - left + 1) * Math.max(0, bottom - top + 1);
      if (budget < 0) return false;
      if (!data) { a = b; continue; }
      for (let y = top; y <= bottom; y++) {
        for (let x = left; x <= right; x++) {
          const dot = (x - a.x) * dx + (y - a.y) * dy;
          const t = Math.min(1, Math.max(0, dot / (dx * dx + dy * dy || 1)));
          const distance = (x - a.x - t * dx) ** 2 + (y - a.y - t * dy) ** 2;
          if (distance > radius ** 2) continue;
          const index = ((y - crop.y) * crop.width + x - crop.x) * 3;
          data[index + 1] = mode === 'keep' ? 255 : 0;
          data[index + 2] = mode === 'remove' ? 255 : 0;
          // Include any pixel whose center lies within half a pixel diagonal of the path.
          if (keepPath && (mode === 'remove' || distance <= 0.5)) keepPath[index / 3] = Number(mode === 'keep');
        }
      }
      a = b;
    }
  }
  return true;
}

// RGB carries prior, Keep and Remove respectively. Painting in order makes
// overlapping strokes deterministic. All coordinates are source pixels.
export function guidance(op: Refine, prior: PriorMask, crop: Region, cropRgb?: Uint8Array) {
  const data = new Uint8Array(crop.width * crop.height * 3);
  const r = prior.region;
  for (let i = 0; i < prior.alpha.length; i++) {
    const x = r.x + i % r.width, y = r.y + Math.floor(i / r.width);
    data[((y - crop.y) * crop.width + x - crop.x) * 3] = prior.alpha[i]!;
  }
  const keepPath = cropRgb && prior.bounds && op.marks.some(mark => mark.mode === 'keep')
    ? new Uint8Array(crop.width * crop.height) : undefined;
  if (!brush(op, crop, data, keepPath)) throw new ProviderError('failed', 'Brush coverage too large');
  // A final Keep mark can select a visible support that segmentation omitted.
  // Packed Remove marks are still subtracted by the mask graph.
  if (cropRgb && keepPath) {
    const coverage = data.filter((_, i) => i % 3 === 0);
    const support = propSupport(coverage, cropRgb, crop);
    if (!support) return data;
    const seeded = support.some(({ x, top, bottom }) => {
      for (let y = top; y < bottom; y++) {
        const i = y * crop.width + x;
        if (coverage[i]! < 128 && keepPath[i]) return true;
      }
      return false;
    });
    if (seeded) for (const { x, top, bottom } of support) for (let y = top; y < bottom; y++) {
      const i = 3 * (y * crop.width + x);
      if (!data[i + 2]) data[i + 1] = 255;
    }
  }
  return data;
}

export function punch(alpha: Uint8Array, crop: Region, opening: Region) {
  for (let y = opening.y; y < opening.y + opening.height; y++) {
    const i = (y - crop.y) * crop.width + opening.x - crop.x;
    alpha.fill(0, i, i + opening.width);
  }
}

function blurRadius({ width, height }: Dimensions) {
  return Math.max(1, Math.round(Math.min(width, height) / 40));
}

export function lightingClearance(alpha: Uint8Array, size: Dimensions) {
  const margin = 8 * blurRadius(size);
  const { width, height } = size;
  const tight = alpha.some((coverage, i) => {
    if (coverage < 8) return false; // Ignore matte noise only when warning about clipped lighting.
    const x = i % width, y = Math.floor(i / width);
    return x < margin || y < margin || x >= width - margin || y >= height - margin;
  });
  return tight ? 'tight' : 'clear';
}

export async function lighting(alpha: Uint8Array, size: Dimensions) {
  const { width, height } = size;
  const foot = new Uint8Array(alpha.length);
  const contact = alpha.some(value => value >= 128) ? propContact(size, alpha) : undefined;
  const radius = blurRadius(size);
  if (contact) {
    const top = Math.max(0, contact.pivot.y - 1 - radius * 4);
    for (let x = 0; x < width; x++) {
      const y = contact.columns[x]!;
      if (y < top) continue;
      for (let j = y; j < Math.min(height, y + radius + 1); j++) foot[j * width + x] = 180;
    }
  }
  async function sprite(mask: Uint8Array, sigma: number, outside: boolean) {
    const blurred = await sharp(mask, { raw: { ...size, channels: 1 } })
      .greyscale().blur(sigma).raw().toBuffer();
    const rgba = new Uint8Array(alpha.length * 4).fill(255);
    for (let i = 0; i < alpha.length; i++) {
      rgba[i * 4 + 3] = Math.round(blurred[i]! * (outside ? 1 - alpha[i]! / 255 : 1));
    }
    return rgba;
  }
  return { shadow: await sprite(foot, radius, false), glow: await sprite(alpha, radius * 2, true) };
}
