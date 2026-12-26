// The drawn shape change (D41). The editor previews a drawing with this code
// and the provider paints from it, so both see the same altered picture. It
// runs in the browser too: no Node or image library imports.
import { drawingBudget, drawingWork, ShapeDrawing, stretchLeft, type BuiltScene, type Dimensions, type Point, type Region,
  type ShapeOp } from '../contracts/index.ts';

/** Both tested settings. A brushed part needs more freedom to look painted. */
export const outlineDenoise = { stretched: 0.74, brushed: 0.8 } as const;

export function drawingDenoise(drawing: ShapeDrawing) {
  return drawing.ops.some(op => op.tool === 'brush') ? outlineDenoise.brushed : outlineDenoise.stretched;
}

/** A prop has room when its outline is at least this far from its room's left, right or top edge. */
export const minRoomMargin = 16;
/** A result fails when parts separate from the prop hold more than this share of it. */
export const detachedLimit = 0.005;

// The room is painted at a fixed size, so a larger one gives the prop fewer
// pixels. The crops in the comparison grew by about a fifth of the built crop
// at each side, a tenth above and a twentieth below. Stay close to that.
const reach = { side: 0.25, top: 0.1, bottom: 0.05 };

export type RoomLimit = 'picture' | 'reels' | 'prop' | 'reach';
export type Room = { room: Region; limits: Record<'left' | 'right' | 'top' | 'bottom', RoomLimit> };

function sameSize(a: Dimensions, b: Dimensions) {
  return a.width === b.width && a.height === b.height;
}

/**
 * How far the redesign crop may grow in the prop's source picture: to the
 * picture's edge, the reel opening or a neighboring prop, as they were built.
 * Moving the prop in the scene doesn't change it.
 */
export function shapeRoom(scene: BuiltScene, elementId: string): Room | undefined {
  const element = scene.hierarchy.elements.find(node => node.id === elementId);
  if (element?.kind !== 'prop') return;
  const variant = scene.variants.find(item => item.id === element.variantId);
  if (!variant) return;
  const picture = variant.crop.source, crop = variant.crop.region;
  // An asset's first variant is the one the scene was built with.
  const built = (assetId: string) => scene.variants.find(item => item.assetId === assetId
    && sameSize(item.crop.source, picture))?.crop.region;
  const base = built(element.assetId) ?? crop;
  const span = (size: number, share: number) => Math.round(size * share);
  const edges = {
    left: Math.max(0, base.x - span(base.width, reach.side)),
    right: Math.min(picture.width, base.x + base.width + span(base.width, reach.side)),
    top: Math.max(0, base.y - span(base.height, reach.top)),
    bottom: Math.min(picture.height, base.y + base.height + span(base.height, reach.bottom)),
  };
  const limits: Room['limits'] = {
    left: edges.left ? 'reach' : 'picture', right: edges.right < picture.width ? 'reach' : 'picture',
    top: edges.top ? 'reach' : 'picture', bottom: edges.bottom < picture.height ? 'reach' : 'picture',
  };
  const right = crop.x + crop.width, bottom = crop.y + crop.height;
  // The room never cuts into the crop that is already there.
  edges.left = Math.min(edges.left, crop.x);
  edges.right = Math.max(edges.right, right);
  edges.top = Math.min(edges.top, crop.y);
  edges.bottom = Math.max(edges.bottom, bottom);
  const obstacles: { kind: RoomLimit; region: Region }[] = [];
  if (sameSize(scene.layouts.landscape.size, picture)) obstacles.push({ kind: 'reels', region: scene.grid.opening });
  for (const other of scene.hierarchy.elements) {
    if (other.kind !== 'prop' || other.id === elementId) continue;
    const region = built(other.assetId);
    if (region) obstacles.push({ kind: 'prop', region });
  }
  // Grow sideways beside the crop, then up and down across the new width.
  for (const { kind, region } of obstacles) {
    if (region.y >= bottom || region.y + region.height <= crop.y) continue;
    const end = Math.min(region.x + region.width, crop.x);
    if (region.x < crop.x && end > edges.left) [edges.left, limits.left] = [end, kind];
    const start = Math.max(region.x, right);
    if (region.x + region.width > right && start < edges.right) [edges.right, limits.right] = [start, kind];
  }
  for (const { kind, region } of obstacles) {
    if (region.x >= edges.right || region.x + region.width <= edges.left) continue;
    const end = Math.min(region.y + region.height, crop.y);
    if (region.y < crop.y && end > edges.top) [edges.top, limits.top] = [end, kind];
    const start = Math.max(region.y, bottom);
    if (region.y + region.height > bottom && start < edges.bottom) [edges.bottom, limits.bottom] = [start, kind];
  }
  return { room: { x: edges.left, y: edges.top, width: edges.right - edges.left, height: edges.bottom - edges.top },
    limits };
}

/** The solid outline's bounds inside a mask, in the mask's own pixels. */
export function outlineBounds(alpha: Uint8Array, { width, height }: Dimensions): Region | undefined {
  let left = width, right = -1, top = height, bottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (alpha[y * width + x]! < 128) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      bottom = y;
    }
  }
  if (right < 0) return;
  return { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}

/** Free pixels between the outline and each edge of a room-sized mask. */
export function roomMargins(alpha: Uint8Array, room: Dimensions) {
  const bounds = outlineBounds(alpha, room);
  if (!bounds) return;
  return { left: bounds.x, right: room.width - bounds.x - bounds.width, top: bounds.y,
    bottom: room.height - bounds.y - bounds.height, bounds };
}

export function hasRoom(alpha: Uint8Array, room: Dimensions) {
  const margins = roomMargins(alpha, room);
  return !!margins && Math.max(margins.left, margins.right, margins.top) >= minRoomMargin;
}

// Keep the points that leave a straight run by more than `tolerance` pixels.
export function simplifyStroke(points: readonly Point[], tolerance = 3): Point[] {
  if (points.length < 3) return points.slice();
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const pending: [number, number][] = [[0, points.length - 1]];
  for (let span = pending.pop(); span; span = pending.pop()) {
    const [first, last] = span;
    const a = points[first]!, b = points[last]!;
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    let most = 0, at = -1;
    for (let i = first + 1; i < last; i++) {
      const p = points[i]!;
      const distance = length < 0.01 ? Math.hypot(p.x - a.x, p.y - a.y)
        : Math.abs((b.x - a.x) * (a.y - p.y) - (a.x - p.x) * (b.y - a.y)) / length;
      if (distance > most) [most, at] = [distance, i];
    }
    if (most > tolerance) {
      keep[at] = 1;
      pending.push([first, at], [at, last]);
    }
  }
  return points.filter((_, i) => keep[i]).map(({ x, y }) => ({ x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 }));
}

// Curve through the kept points, in steps of about 2.5 pixels.
export function strokeCurve(points: readonly Point[]): Point[] {
  if (points.length < 3) return points.slice();
  const path = [points[0]!, ...points, points.at(-1)!];
  const curve: Point[] = [];
  for (let i = 1; i < path.length - 2; i++) {
    const [a, b, c, d] = [path[i - 1]!, path[i]!, path[i + 1]!, path[i + 2]!];
    const steps = Math.max(2, Math.ceil(Math.hypot(c.x - b.x, c.y - b.y) / 2.5));
    for (let step = 0; step < steps; step++) {
      const t = step / steps;
      const at = (axis: 'x' | 'y') => 0.5 * (2 * b[axis] + (c[axis] - a[axis]) * t
        + (2 * a[axis] - 5 * b[axis] + 4 * c[axis] - d[axis]) * t * t
        + (3 * b[axis] - a[axis] - 3 * c[axis] + d[axis]) * t * t * t);
      curve.push({ x: at('x'), y: at('y') });
    }
  }
  curve.push(points.at(-1)!);
  return curve;
}

export type Picture = Dimensions & { rgba: Uint8Array; alpha: Uint8Array };

function luma(rgba: Uint8Array, i: number) {
  return 0.299 * rgba[i * 4]! + 0.587 * rgba[i * 4 + 1]! + 0.114 * rgba[i * 4 + 2]!;
}

/** The prop's own light tone: the mean of its pixels between the 85th and 95th percentile of brightness. */
export function lightTone({ rgba, alpha }: Pick<Picture, 'rgba' | 'alpha'>): [number, number, number] {
  const solid: number[] = [];
  for (let i = 0; i < alpha.length; i++) if (alpha[i]! >= 200) solid.push(i);
  solid.sort((a, b) => luma(rgba, a) - luma(rgba, b));
  const band = solid.slice(Math.floor(solid.length * 0.85), Math.floor(solid.length * 0.95));
  const pixels = band.length ? band : solid;
  if (!pixels.length) return [255, 255, 255];
  const tone = [0, 0, 0];
  for (const i of pixels) for (let c = 0; c < 3; c++) tone[c]! += rgba[i * 4 + c]!;
  return [Math.round(tone[0]! / pixels.length), Math.round(tone[1]! / pixels.length), Math.round(tone[2]! / pixels.length)];
}

/** The colors a brush offers: the prop's dark, middle and light tones. */
export function propSwatches(picture: Pick<Picture, 'rgba' | 'alpha'>): string[] {
  const { rgba, alpha } = picture;
  const solid: number[] = [];
  for (let i = 0; i < alpha.length; i++) if (alpha[i]! >= 200) solid.push(i);
  solid.sort((a, b) => luma(rgba, a) - luma(rgba, b));
  const colors: string[] = [];
  for (const [from, to] of [[0.85, 0.95], [0.6, 0.7], [0.4, 0.5], [0.2, 0.3], [0.05, 0.12]] as const) {
    const band = solid.slice(Math.floor(solid.length * from), Math.max(Math.floor(solid.length * from) + 1, Math.floor(solid.length * to)));
    if (!band.length) continue;
    const tone = [0, 0, 0];
    for (const i of band) for (let c = 0; c < 3; c++) tone[c]! += rgba[i * 4 + c]!;
    const hex = '#' + tone.map(value => Math.round(value / band.length).toString(16).padStart(2, '0')).join('');
    if (!colors.includes(hex)) colors.push(hex);
  }
  return colors;
}

// Coverage of a round stroke, one byte per pixel inside its bounds.
function strokeCoverage(points: readonly Point[], size: number, picture: Dimensions, origin: Point) {
  const radius = size / 2;
  // Sample pixel centers.
  const path = points.map(({ x, y }) => ({ x: x - origin.x - 0.5, y: y - origin.y - 0.5 }));
  const reach = radius + 1;
  // A long stroke has too many points to spread into one call.
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const { x, y } of path) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const left = Math.max(0, Math.floor(minX - reach));
  const top = Math.max(0, Math.floor(minY - reach));
  const right = Math.min(picture.width - 1, Math.ceil(maxX + reach));
  const bottom = Math.min(picture.height - 1, Math.ceil(maxY + reach));
  const width = Math.max(0, right - left + 1), height = Math.max(0, bottom - top + 1);
  const coverage = new Uint8Array(width * height);
  const far = (radius + 0.5) ** 2;
  let a = path[0]!;
  for (const b of path) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const x0 = Math.max(left, Math.floor(Math.min(a.x, b.x) - reach)), x1 = Math.min(right, Math.ceil(Math.max(a.x, b.x) + reach));
    const y0 = Math.max(top, Math.floor(Math.min(a.y, b.y) - reach)), y1 = Math.min(bottom, Math.ceil(Math.max(a.y, b.y) + reach));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const t = Math.min(1, Math.max(0, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1)));
        const ox = x - a.x - t * dx, oy = y - a.y - t * dy, square = ox * ox + oy * oy;
        // Most pixels in the box lie outside the brush.
        if (square >= far) continue;
        const distance = Math.sqrt(square);
        const value = Math.round(255 * Math.min(1, Math.max(0, radius + 0.5 - distance)));
        const i = (y - top) * width + x - left;
        if (value > coverage[i]!) coverage[i] = value;
      }
    }
    a = b;
  }
  return { left, top, width, height, coverage };
}

function stretch(picture: Picture, op: Extract<ShapeOp, { tool: 'stretch' }>, origin: Point, light: readonly number[]) {
  const { rgba, alpha, width: columns } = picture;
  const box = { ...op.box, x: op.box.x - origin.x, y: op.box.y - origin.y };
  const left = stretchLeft(op.box, op.width) - origin.x;
  const strip = rgba.slice(box.y * columns * 4, (box.y + box.height) * columns * 4);
  const cover = alpha.slice(box.y * columns, (box.y + box.height) * columns);
  // The lit top edge makes two stretched parts read as two steps.
  const ledge = Math.max(3, Math.min(8, Math.round(box.height * 0.22)));
  for (let y = 0; y < box.height; y++) {
    for (let x = 0; x < op.width; x++) {
      const at = Math.min(box.width - 1, Math.max(0, (x + 0.5) * box.width / op.width - 0.5));
      const first = Math.floor(at), second = Math.min(box.width - 1, first + 1), mix = at - first;
      const i = y * columns + box.x + first, j = y * columns + box.x + second;
      const target = (y + box.y) * columns + left + x;
      const coverage = Math.round(cover[i]! * (1 - mix) + cover[j]! * mix);
      if (coverage < 8) {
        alpha[target] = 0;
        continue;
      }
      alpha[target] = coverage;
      for (let c = 0; c < 3; c++) {
        rgba[target * 4 + c] = y < ledge ? light[c]! : Math.round(strip[i * 4 + c]! * (1 - mix) + strip[j * 4 + c]! * mix);
      }
    }
  }
}

/**
 * Alter a room-sized picture and mask to the drawn shape. `origin` is the
 * room's corner in the source picture. Nothing is drawn outside the room.
 */
export function redraw(picture: Picture, ops: readonly ShapeOp[], origin: Point, light = lightTone(picture)) {
  const { width, height, rgba, alpha } = picture;
  if (rgba.length !== width * height * 4 || alpha.length !== width * height) throw new RangeError('Expected a room-sized picture');
  // Submission checks the same budget, so this only stops a drawing that skipped it.
  if (drawingWork(ops) > drawingBudget) throw new RangeError('Drawing is too large');
  for (const op of ops) {
    if (op.tool === 'stretch') {
      stretch(picture, op, origin, light);
      continue;
    }
    const mark = strokeCoverage(strokeCurve(op.points), op.size, picture, origin);
    const color = op.tool === 'brush' ? [1, 3, 5].map(at => parseInt(op.color.slice(at, at + 2), 16)) : undefined;
    for (let y = 0; y < mark.height; y++) {
      for (let x = 0; x < mark.width; x++) {
        const value = mark.coverage[y * mark.width + x]!;
        if (!value) continue;
        const i = (y + mark.top) * width + x + mark.left, t = value / 255;
        if (!color) {
          alpha[i] = Math.round(alpha[i]! * (1 - t));
          continue;
        }
        for (let c = 0; c < 3; c++) rgba[i * 4 + c] = Math.round(rgba[i * 4 + c]! * (1 - t) + color[c]! * t);
        alpha[i] = Math.max(alpha[i]!, value);
      }
    }
  }
  return picture;
}

/** Whether these changes make a drawing the API accepts. The editor asks before it keeps one. */
export function fitsDrawing(room: Region, ops: readonly ShapeOp[]) {
  return ShapeDrawing.safeParse({ room, ops }).success;
}

/** As much of a stroke, from its start, as the drawing still has room for. */
export function fitStroke<Stroke extends Exclude<ShapeOp, { tool: 'stretch' }>>(room: Region, ops: readonly ShapeOp[],
  stroke: Stroke): Stroke | undefined {
  for (let count = stroke.points.length; count > 0; count--) {
    const kept = count === stroke.points.length ? stroke : { ...stroke, points: stroke.points.slice(0, count) };
    if (fitsDrawing(room, [...ops, kept])) return kept;
  }
}

/** The part to stretch after an arrow key: moved, or resized from its top left corner, inside the room. */
export function nudgePart(part: Region, room: Region, dx: number, dy: number, resize: boolean): Region {
  const right = room.x + room.width, bottom = room.y + room.height;
  // The room's edge wins over the smallest size.
  return resize ? {
    ...part, width: Math.min(right - part.x, Math.max(8, part.width + dx)),
    height: Math.min(bottom - part.y, Math.max(6, part.height + dy)),
  } : {
    ...part, x: Math.max(room.x, Math.min(right - part.width, part.x + dx)),
    y: Math.max(room.y, Math.min(bottom - part.height, part.y + dy)),
  };
}

/** The widest a part can grow around its center inside the room. */
export function widestStretch(room: Region, box: Region) {
  const center = box.x + box.width / 2;
  const half = Math.floor(Math.min(center - room.x, room.x + room.width - center));
  // Growth alternates sides by pixel, so an odd width can take one more.
  for (let width = half * 2 + 1; width >= box.width; width--) {
    const left = stretchLeft(box, width);
    if (left >= room.x && left + width <= room.x + room.width) return width;
  }
  return box.width;
}

/** The share of the solid pixels that isn't joined to the largest part. */
export function detachedShare(alpha: Uint8Array, { width, height }: Dimensions) {
  if (alpha.length !== width * height) throw new RangeError('Expected a mask');
  const open = alpha.map(value => Number(value >= 128));
  const queue = new Uint32Array(alpha.length);
  let total = 0, largest = 0;
  for (let start = 0; start < open.length; start++) {
    if (!open[start]) continue;
    let end = 0;
    queue[end++] = start;
    open[start] = 0;
    for (let head = 0; head < end; head++) {
      const pixel = queue[head]!;
      const x = pixel % width, y = Math.floor(pixel / width);
      for (let row = Math.max(0, y - 1); row <= Math.min(height - 1, y + 1); row++) {
        for (let col = Math.max(0, x - 1); col <= Math.min(width - 1, x + 1); col++) {
          const next = row * width + col;
          if (!open[next]) continue;
          open[next] = 0;
          queue[end++] = next;
        }
      }
    }
    total += end;
    largest = Math.max(largest, end);
  }
  return total ? 1 - largest / total : 1;
}
