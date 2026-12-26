import type { Dimensions, OperationResult, Region } from '../contracts/index.ts';

export type Image = Pick<OperationResult, 'dimensions' | 'rgba'>;

export function registered(image: Image | null, size: Dimensions): image is Image {
  return image?.dimensions?.width === size.width && image.dimensions.height === size.height
    && image.rgba instanceof Uint8Array && image.rgba.length === size.width * size.height * 4;
}

export function area(size: Dimensions): Region {
  return { x: 0, y: 0, width: size.width, height: size.height };
}

// Premultiply to ignore RGB in fully transparent pixels.
export function colorDelta(a: Uint8Array, i: number, b: Uint8Array, j: number): number {
  const alpha = a[i + 3]!;
  const beta = b[j + 3]!;
  return Math.max(
    Math.abs(a[i]! * alpha - b[j]! * beta),
    Math.abs(a[i + 1]! * alpha - b[j + 1]! * beta),
    Math.abs(a[i + 2]! * alpha - b[j + 2]! * beta),
  ) / 255;
}

export function neighbors(index: number, { width, height }: Dimensions, visit: (p: number) => void) {
  if (index % width > 0) visit(index - 1);
  if (index % width < width - 1) visit(index + 1);
  if (index >= width) visit(index - width);
  if (index < width * (height - 1)) visit(index + width);
}

// Flood only marked pixels. Reuse a single queue and consume the scratch mask.
export function components(mask: Uint8Array, size: Dimensions, visit: (box: Region, pixels: Int32Array) => void) {
  const queue = new Int32Array(mask.length);
  let length = 0;
  function enqueue(p: number) {
    if (mask[p] !== 1) return;
    mask[p] = 3; // Keep visited marks distinct from unmarked pixels during boundary checks.
    queue[length++] = p;
  }
  for (let start = 0; start < mask.length; start++) {
    if (mask[start] !== 1) continue;
    length = 0;
    enqueue(start);
    let left = size.width, top = size.height, right = 0, bottom = 0;
    for (let i = 0; i < length; i++) {
      const p = queue[i]!;
      const x = p % size.width, y = Math.floor(p / size.width);
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
      neighbors(p, size, enqueue);
    }
    visit({ x: left, y: top, width: right - left + 1, height: bottom - top + 1 }, queue.subarray(0, length));
  }
}
