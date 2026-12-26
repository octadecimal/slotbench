import { Dimensions } from '../contracts/index.ts';
import { clipCoverage, pixelAt, transformPoint, type Clip, type Sprite } from './drawing.ts';
import { symbolImage } from './symbols.ts';

// Clip to the transformed quad's bounding box, then inverse-sample pixel
// centers, scaled by any clip. Accumulate premultiplied values and round once into straight RGBA.
export function composite(size: Dimensions, sprites: readonly Sprite[], images: ReadonlyMap<string, Uint8Array>) {
  const { width, height } = Dimensions.parse(size);
  const buffer = new Float64Array(width * height * 4);
  const symbols = new Map<string, Uint8Array>();
  // One reel's symbols share a clip.
  const clips = new Map<Clip, ReturnType<typeof clipCoverage>>();
  for (const sprite of sprites) {
    const { imageId, transform: m, size: source } = sprite;
    if (sprite.kind === 'reels' && !symbols.has(imageId)) symbols.set(imageId, symbolImage(imageId).rgba);
    const pixels = (sprite.kind === 'reels' ? symbols : images).get(imageId);
    if (!pixels || pixels.length !== source.width * source.height * 4) {
      throw new RangeError('Missing or incorrectly sized RGBA image ' + imageId);
    }
    const locate = pixelAt(m);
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
  }
  const rgba = new Uint8Array(buffer.length);
  for (let i = 0; i < buffer.length; i += 4) {
    const alpha = buffer[i + 3]!;
    if (!alpha) continue;
    for (let c = 0; c < 3; c++) rgba[i + c] = Math.round(buffer[i + c]! / alpha);
    rgba[i + 3] = Math.round(alpha * 255);
  }
  return rgba;
}
