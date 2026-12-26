import sharp from 'sharp';
import type { Dimensions } from '../../../libs/scenaria/contracts/index.ts';

type Mask = Dimensions & { alpha: Uint8Array };

function binary({ alpha, width, height }: Mask) {
  if (alpha.length !== width * height) throw new RangeError('Mask dimensions differ from coverage');
  return alpha.map(value => Number(value >= 128));
}

function overlap(a: Uint8Array, b: Uint8Array) {
  let intersection = 0, union = 0;
  for (const [i, value] of a.entries()) {
    intersection += value & b[i]!;
    union += value | b[i]!;
  }
  return union ? intersection / union : 0;
}

// Center the tight silhouette bounds and scale uniformly to a common long
// side. Sample binary masks by pixel center so normalization adds no fringe.
function normalize(mask: Uint8Array, { width, height }: Dimensions) {
  const side = 200;
  let left = width, right = 0, top = height, bottom = 0;
  for (const [i, covered] of mask.entries()) {
    if (!covered) continue;
    const x = i % width, y = Math.floor(i / width);
    left = Math.min(left, x);
    right = Math.max(right, x + 1);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y + 1);
  }
  const result = new Uint8Array(side * side);
  if (right <= left) return result;
  const scale = Math.max(right - left, bottom - top) / side;
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
    const u = Math.floor((left + right) / 2 + (x + .5 - side / 2) * scale);
    const v = Math.floor((top + bottom) / 2 + (y + .5 - side / 2) * scale);
    if (u >= left && u < right && v >= top && v < bottom) result[y * side + x] = mask[v * width + u]!;
  }
  return result;
}

export function scoreMask(reference: Mask, result: Mask, subject: 'prop' | 'figure') {
  const { width, height } = reference;
  if (width !== result.width || height !== result.height) throw new RangeError('Expected the same registered crop');
  const prior = binary(reference), next = binary(result);
  const priorBottom = prior.findLastIndex(Boolean), nextBottom = next.findLastIndex(Boolean);
  const bottomDelta = priorBottom < 0 || nextBottom < 0 ? null
    : Math.floor(nextBottom / width) - Math.floor(priorBottom / width);
  const rawIoU = overlap(prior, next);
  const contactPass = bottomDelta !== null && Math.abs(bottomDelta) <= 2;
  const normalizedIoU = subject === 'figure' ? overlap(normalize(prior, reference), normalize(next, result)) : null;
  const shapePass = normalizedIoU === null ? rawIoU >= .90 : normalizedIoU >= .855;
  return { rawIoU, bottomDelta, contactPass, normalizedIoU, shapePass,
    geometryPass: shapePass && (subject === 'figure' || contactPass) };
}

export async function scoreDesign(reference: Mask, finished: Mask, nativePng: Buffer, subject: 'prop' | 'figure') {
  const { width, height } = finished;
  const { data, info } = await sharp(nativePng).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const alpha = data.filter((_, i) => i % 4 === 3);
  const rgb = Buffer.from(data);
  for (let i = 3; i < rgb.length; i += 4) rgb[i] = 255;
  const unmasked = await sharp(rgb, { raw: { width: info.width, height: info.height, channels: 4 } })
    .resize(width, height, { fit: 'fill' }).raw().toBuffer();
  // The diagnostics share exactly the same generated RGB at registered size.
  function diagnostic(coverage: Uint8Array) {
    const mask = { width, height, alpha: coverage };
    const rgba = Buffer.from(unmasked);
    coverage.forEach((value, i) => { rgba[i * 4 + 3] = value; });
    const { rawIoU, bottomDelta, normalizedIoU } = scoreMask(reference, mask, subject);
    return { rgba, rawIoU, bottomDelta, normalizedIoU };
  }
  const matte = await sharp(alpha, { raw: { width: info.width, height: info.height, channels: 1 } })
    .resize(width, height, { fit: 'fill' }).greyscale().raw().toBuffer();
  return { finished: scoreMask(reference, finished, subject), unmasked,
    preRecovery: diagnostic(matte), priorMask: diagnostic(reference.alpha) };
}
