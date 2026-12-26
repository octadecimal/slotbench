import type { Dimensions } from '../contracts/index.ts';
import { ProviderError } from './workflows.ts';

export function validatePropSilhouette(alpha: Uint8Array, { width, height }: Dimensions) {
  const foreground = alpha.map(value => Number(value >= 128));
  const queue = new Int32Array(alpha.length);
  let total = 0, largest = 0, next = 0, span = 0;
  // Half-opaque, eight-connected pixels describe the visible silhouette.
  // A detached accent can accompany it, but a second subject cannot dominate.
  for (let i = 0; i < foreground.length; i++) {
    if (!foreground[i]) continue;
    let count = 1, left = width, right = 0, top = height, bottom = 0;
    queue[0] = i;
    foreground[i] = 0;
    for (let head = 0; head < count; head++) {
      const current = queue[head]!;
      const x = current % width, y = Math.floor(current / width);
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      for (let row = Math.max(0, y - 1); row <= Math.min(height - 1, y + 1); row++) {
        for (let col = Math.max(0, x - 1); col <= Math.min(width - 1, x + 1); col++) {
          const neighbor = row * width + col;
          if (!foreground[neighbor]) continue;
          foreground[neighbor] = 0;
          queue[count++] = neighbor;
        }
      }
    }
    total += count;
    if (count > largest) {
      next = largest;
      largest = count;
      span = Math.max(right - left + 1, bottom - top + 1);
    } else {
      next = Math.max(next, count);
    }
  }

  // Check the subject's reach on either axis so thin or open silhouettes
  // can pass without having to cover a large percentage of the canvas.
  if (span < Math.max(width, height) / 4 || largest < 24 || largest * 3 < total * 2 || next * 3 > largest
    || total >= alpha.length * 0.95) {
    throw new ProviderError('failed', 'Generated prop has no usable single silhouette');
  }
}
