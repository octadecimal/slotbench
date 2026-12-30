import { lightEffectPixels } from '@slotbench/scene';
import { Dimensions } from '../contracts/index.ts';
import { clipCoverage, pixelAt, transformPoint, type Clip, type Matrix, type Sprite } from './drawing.ts';
import { symbolImage } from './symbols.ts';

type MipLevel = { width: number; height: number; data: Float32Array };
type MipChain = { width: number; height: number; levels: MipLevel[] };

const mipCache = new WeakMap<Uint8Array, MipChain>();
const provisionalCache = new Map<string, Uint8Array>();

function getProvisional(id: string) {
  let cached = provisionalCache.get(id);
  if (!cached) {
    cached = symbolImage(id).rgba;
    provisionalCache.set(id, cached);
  }
  return cached;
}

// Build premultiplied-alpha mipmaps once per image buffer: halve dimensions with floor(d / 2)
// (clamped to >= 1) and average 2x2 blocks, matching WebGL's premultiplied mipmap generation.
function getMipChain(pixels: Uint8Array, size: Dimensions): MipChain {
  const existing = mipCache.get(pixels);
  if (existing && existing.width === size.width && existing.height === size.height) return existing;
  const { width, height } = size;
  const level0 = new Float32Array(width * height * 4);
  for (let i = 0; i < pixels.length; i += 4) {
    const a = pixels[i + 3]! / 255;
    level0[i] = pixels[i]! * a;
    level0[i + 1] = pixels[i + 1]! * a;
    level0[i + 2] = pixels[i + 2]! * a;
    level0[i + 3] = a;
  }
  const levels: MipLevel[] = [{ width, height, data: level0 }];
  const sample = new Float64Array(4);
  let prev = levels[0]!;
  while (prev.width > 1 || prev.height > 1) {
    const nextW = Math.max(1, prev.width >> 1);
    const nextH = Math.max(1, prev.height >> 1);
    const nextData = new Float32Array(nextW * nextH * 4);
    for (let y = 0; y < nextH; y++) {
      const vNorm = (y + 0.5) / nextH;
      for (let x = 0; x < nextW; x++) {
        sampleLevel(prev, (x + 0.5) / nextW, vNorm, sample);
        const dst = (y * nextW + x) * 4;
        for (let c = 0; c < 4; c++) nextData[dst + c] = sample[c]!;
      }
    }
    prev = { width: nextW, height: nextH, data: nextData };
    levels.push(prev);
  }
  const chain = { width, height, levels };
  mipCache.set(pixels, chain);
  return chain;
}

function sampleLevel(level: MipLevel, uNorm: number, vNorm: number, out: Float64Array) {
  const { width, height, data } = level;
  const tx = uNorm * width - 0.5;
  const ty = vNorm * height - 0.5;
  const x0 = Math.floor(tx);
  const y0 = Math.floor(ty);
  const fx = tx - x0;
  const fy = ty - y0;
  const cx0 = Math.max(0, Math.min(width - 1, x0));
  const cx1 = Math.max(0, Math.min(width - 1, x0 + 1));
  const cy0 = Math.max(0, Math.min(height - 1, y0));
  const cy1 = Math.max(0, Math.min(height - 1, y0 + 1));
  const i00 = (cy0 * width + cx0) * 4;
  const i10 = (cy0 * width + cx1) * 4;
  const i01 = (cy1 * width + cx0) * 4;
  const i11 = (cy1 * width + cx1) * 4;
  const w00 = (1 - fx) * (1 - fy);
  const w10 = fx * (1 - fy);
  const w01 = (1 - fx) * fy;
  const w11 = fx * fy;
  for (let c = 0; c < 4; c++) {
    out[c] = data[i00 + c]! * w00 + data[i10 + c]! * w10 + data[i01 + c]! * w01 + data[i11 + c]! * w11;
  }
}

function sampleLod(m: Matrix, source: Dimensions) {
  const det = m.a * m.d - m.b * m.c;
  if (!det || !Number.isFinite(det)) throw new RangeError('Invalid transform');
  const dPdx = Math.hypot(m.d / det, -m.b / det);
  const dPdy = Math.hypot(-m.c / det, m.a / det);
  const rho = Math.max(dPdx, dPdy);
  const lambda = rho > 1 ? Math.log2(rho) : 0;
  return {
    lambda,
    locate: (x: number, y: number) => {
      const dx = x - m.tx;
      const dy = y - m.ty;
      return {
        u: (m.d * dx - m.c * dy) / det,
        v: (m.a * dy - m.b * dx) / det,
      };
    },
    maxU: source.width,
    maxV: source.height,
  };
}

// Clip to the transformed quad's bounding box, then inverse-sample pixel
// centers, scaled by any clip. Accumulate premultiplied values and round once into straight RGBA.
export function composite(size: Dimensions, sprites: readonly Sprite[], images: ReadonlyMap<string, Uint8Array>, smooth = false) {
  const { width, height } = Dimensions.parse(size);
  const buffer = new Float64Array(width * height * 4);
  // One reel's symbols share a clip.
  const clips = new Map<Clip, ReturnType<typeof clipCoverage>>();
  const s0 = new Float64Array(4);
  const s1 = new Float64Array(4);
  let reelsBuffer: Float64Array | undefined;
  let reelsClip: Clip | undefined;
  let nightShadowBuffer: Float64Array | undefined;
  function flushNightShadows() {
    if (!nightShadowBuffer) return;
    for (let i = 0; i < buffer.length; i += 4) {
      for (let c = 0; c < 3; c++) {
        buffer[i + c] = buffer[i + c]! * (nightShadowBuffer[i + c]! / 255);
      }
    }
    nightShadowBuffer = undefined;
  }
  function flushReels() {
    if (!reelsBuffer || !reelsClip) return;
    const coverage = clips.get(reelsClip)!;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const dst = (y * width + x) * 4;
        const ra = reelsBuffer[dst + 3]!;
        if (!ra) continue;
        const c = coverage({ x: x + 0.5, y: y + 0.5 });
        if (!c) continue;
        const alpha = ra * c;
        for (let i = 0; i < 3; i++) {
          buffer[dst + i] = reelsBuffer[dst + i]! * c + buffer[dst + i]! * (1 - alpha);
        }
        buffer[dst + 3] = alpha + buffer[dst + 3]! * (1 - alpha);
      }
    }
    reelsBuffer = undefined;
    reelsClip = undefined;
  }
  for (const sprite of sprites) {
    const { imageId, transform: m, size: source } = sprite;
    const pixels = sprite.kind === 'reels' && !sprite.stored ? getProvisional(imageId)
      : sprite.kind === 'lightEffect' ? lightEffectPixels(sprite, images) : images.get(imageId);
    if (!pixels || pixels.length !== source.width * source.height * 4) {
      throw new RangeError('Missing or incorrectly sized RGBA image ' + imageId);
    }
    const corners = [0, source.width].flatMap(x =>
      [0, source.height].map(y => transformPoint(m, { x, y })));
    const xs = corners.map(p => p.x);
    const ys = corners.map(p => p.y);
    const x0 = Math.max(0, Math.floor(Math.min(...xs)));
    const y0 = Math.max(0, Math.floor(Math.min(...ys)));
    const x1 = Math.min(width, Math.ceil(Math.max(...xs)));
    const y1 = Math.min(height, Math.ceil(Math.max(...ys)));
    const { clip } = sprite;
    if (clip && !clips.has(clip)) clips.set(clip, clipCoverage(clip, images));
    const coverage = clip && clips.get(clip);
    const tint = [1, 3, 5].map(i => Number.parseInt(sprite.tint.slice(i, i + 2), 16) / 255);
    if (!smooth) {
      const locate = pixelAt(m);
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const point = { x: x + 0.5, y: y + 0.5 };
          const { u, v } = locate(point);
          if (u < 0 || v < 0 || u >= source.width || v >= source.height) continue;
          const src = (v * source.width + u) * 4;
          const dst = (y * width + x) * 4;
          const alpha = sprite.opacity * pixels[src + 3]! / 255
            * (coverage ? coverage(point) : 1);
          if (!alpha) continue;
          for (let i = 0; i < 3; i++) {
            buffer[dst + i] = pixels[src + i]! * tint[i]! * alpha + buffer[dst + i]! * (1 - alpha);
          }
          buffer[dst + 3] = alpha + buffer[dst + 3]! * (1 - alpha);
        }
      }
      continue;
    }
    const groupedReel = Boolean(clip && (sprite.kind === 'symbolShadow' || sprite.kind === 'reels'));
    const groupedNightShadow = Boolean(sprite.nightShadow || sprite.blend === 'lighten');
    if (groupedReel) {
      flushNightShadows();
      if (reelsClip !== clip) {
        flushReels();
        reelsClip = clip;
        reelsBuffer = new Float64Array(width * height * 4);
      }
    } else if (groupedNightShadow) {
      flushReels();
      if (!nightShadowBuffer) {
        nightShadowBuffer = new Float64Array(width * height * 4);
        for (let i = 0; i < nightShadowBuffer.length; i += 4) {
          nightShadowBuffer[i] = 255;
          nightShadowBuffer[i + 1] = 255;
          nightShadowBuffer[i + 2] = 255;
          nightShadowBuffer[i + 3] = 1;
        }
      }
    } else {
      flushReels();
      flushNightShadows();
    }
    const target = groupedReel ? reelsBuffer! : groupedNightShadow ? nightShadowBuffer! : buffer;
    const chain = getMipChain(pixels, source);
    const { lambda, locate } = sampleLod(m, source);
    const maxLevel = chain.levels.length - 1;
    const l0 = Math.min(Math.floor(lambda), maxLevel);
    const l1 = Math.min(l0 + 1, maxLevel);
    const frac = l0 === maxLevel ? 0 : lambda - l0;
    const level0 = chain.levels[l0]!;
    const level1 = chain.levels[l1]!;
    const { hole, bounds } = sprite;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        if (hole && x >= hole.x && x < hole.x + hole.width && y >= hole.y && y < hole.y + hole.height) continue;
        if (bounds && (x < bounds.x || x >= bounds.x + bounds.width || y < bounds.y || y >= bounds.y + bounds.height)) continue;
        const point = { x: x + 0.5, y: y + 0.5 };
        const { u, v } = locate(point.x, point.y);
        if (u < 0 || v < 0 || u >= source.width || v >= source.height) continue;
        const uNorm = u / source.width;
        const vNorm = v / source.height;
        sampleLevel(level0, uNorm, vNorm, s0);
        if (frac > 0) {
          sampleLevel(level1, uNorm, vNorm, s1);
          for (let c = 0; c < 4; c++) s0[c] = s0[c]! * (1 - frac) + s1[c]! * frac;
        }
        const cov = sprite.opacity * (groupedReel || !coverage ? 1 : coverage(point));
        const alpha = s0[3]! * cov;
        if (!alpha) continue;
        const dst = (y * width + x) * 4;
        for (let i = 0; i < 3; i++) {
          const src = s0[i]! * tint[i]! * cov;
          const dest = target[dst + i]!;
          target[dst + i] = sprite.blend === 'multiply'
            ? dest * (1 - alpha + src / 255)
            : sprite.blend === 'lighten'
              ? Math.max(dest, src)
              : src + dest * (1 - (sprite.blend === 'screen' ? src / 255 : alpha));
        }
        if (!groupedNightShadow) {
          target[dst + 3] = alpha + target[dst + 3]! * (1 - alpha);
        }
      }
    }
  }
  flushReels();
  flushNightShadows();
  const rgba = new Uint8Array(buffer.length);
  for (let i = 0; i < buffer.length; i += 4) {
    const alpha = buffer[i + 3]!;
    if (!alpha) continue;
    for (let c = 0; c < 3; c++) rgba[i + c] = Math.round(buffer[i + c]! / alpha);
    rgba[i + 3] = Math.round(alpha * 255);
  }
  return rgba;
}
