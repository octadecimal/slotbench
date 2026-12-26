import type { Dimensions } from '../contracts/index.ts';

type Component = {
  start: number; end: number;
  left: number; right: number; top: number; bottom: number;
};

// A short, one-pixel projection from a broad shelf is an edge irregularity.
// Leave gradually tapered bases and longer, deliberate feet at full depth.
function contactFloor(component: Component, pixels: Uint32Array, width: number) {
  const { start, end, top, bottom } = component;
  const depth = Math.min(6, bottom - top);
  const counts = new Uint32Array(depth + 1);
  for (let i = start; i < end; i++) {
    const offset = bottom - Math.floor(pixels[i]! / width);
    if (offset <= depth) counts[offset]!++;
  }
  for (let i = 0; i < depth && counts[i] === 1; i++) {
    if (counts[i + 1]! >= 8) return bottom - i - 1;
  }
  return bottom;
}

export function propContact(size: Dimensions, alpha: Uint8Array) {
  const { width, height } = size;
  if (alpha.length !== width * height) throw new RangeError('Expected an alpha mask');
  let peak = 0;
  for (const value of alpha) {
    peak = Math.max(peak, value);
    if (peak >= 128) break;
  }
  if (!peak) return;
  const minAlpha = peak >= 128 ? 128 : Math.ceil(peak / 2);
  const foreground = alpha.map(value => Number(value >= minAlpha));
  const pixels = new Uint32Array(alpha.length);
  const components: Component[] = [];
  let end = 0;
  let main: Component | undefined;
  for (let i = 0; i < foreground.length; i++) {
    if (!foreground[i]) continue;
    const start = end;
    const top = Math.floor(i / width);
    let bottom = top, left = width, right = -1;
    pixels[end++] = i;
    foreground[i] = 0;
    // Diagonal joins count so narrow feet stay connected to their body.
    for (let head = start; head < end; head++) {
      const pixel = pixels[head]!;
      const y = Math.floor(pixel / width), x = pixel % width;
      bottom = Math.max(bottom, y);
      left = Math.min(left, x);
      right = Math.max(right, x);
      for (let row = Math.max(0, y - 1); row <= Math.min(height - 1, y + 1); row++) {
        for (let col = Math.max(0, x - 1); col <= Math.min(width - 1, x + 1); col++) {
          const neighbor = row * width + col;
          if (!foreground[neighbor]) continue;
          pixels[end++] = neighbor;
          foreground[neighbor] = 0;
        }
      }
    }
    const component = { start, end, left, right, top, bottom };
    components.push(component);
    if (!main || end - start > main.end - main.start) main = component;
  }
  if (!main) return;
  const minArea = Math.ceil((main.end - main.start) / 100);
  const mainFloor = contactFloor(main, pixels, width);
  const columns = new Int32Array(width).fill(-1);
  let top = height, bottom = -1;
  for (const part of components) {
    const span = part.bottom - part.top + 1;
    // Keep small, narrow contacts within the body's span and near its floor.
    // A detached speck far below or beside the body has no supporting role.
    const nearFoot = span >= 3 && span > part.right - part.left + 1
      && part.left >= main.left && part.right <= main.right
      && Math.abs(part.bottom - mainFloor) <= 3;
    if (part.end - part.start < minArea && !nearFoot) continue;
    const floor = part === main ? mainFloor : contactFloor(part, pixels, width);
    top = Math.min(top, part.top);
    bottom = Math.max(bottom, floor);
    for (let i = part.start; i < part.end; i++) {
      const pixel = pixels[i]!;
      const y = Math.floor(pixel / width), x = pixel % width;
      if (y <= floor) columns[x] = Math.max(columns[x]!, y);
    }
  }

  const band = Math.min(4, Math.ceil((bottom - top + 1) / 8));
  const fade = band > 1 ? band : 0;
  const leftEdges = new Int32Array(band + fade).fill(width);
  const rightEdges = new Int32Array(band + fade).fill(-1);
  for (let x = 0; x < width; x++) {
    const depth = bottom - columns[x]!;
    if (columns[x]! < 0 || depth >= leftEdges.length) continue;
    leftEdges[depth] = Math.min(leftEdges[depth]!, x);
    rightEdges[depth] = x;
  }
  // Average nested spans to reduce the contribution of higher contacts
  // gradually as the height difference grows.
  let left = width, right = -1, midpoint = 0;
  for (let depth = 0; depth < leftEdges.length; depth++) {
    left = Math.min(left, leftEdges[depth]!);
    right = Math.max(right, rightEdges[depth]!);
    if (depth >= band - 1) midpoint += (left + right + 1) / 2;
  }
  return { pivot: { x: midpoint / (fade + 1), y: bottom + 1 }, columns };
}
