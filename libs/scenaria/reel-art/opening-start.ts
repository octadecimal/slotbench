import { fillHoles, parts } from '../concept-layers/assembly.ts';
import type { Dimensions, Region } from '../contracts/index.ts';
import { removeDetachedOpening } from './opening-components.ts';

export type OpeningStart = { box: Region; mask: Uint8Array };

function bounds(mask: Uint8Array, { width, height }: Dimensions): Region | undefined {
  let left = width, right = -1, top = height, bottom = -1;
  mask.forEach((value, at) => {
    if (value < 128) return;
    const x = at % width, y = Math.floor(at / width);
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  });
  if (right >= left) return { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}

/** Find the board from several interior samples per reel before either edge rule runs. */
export function findOpeningStart(bare: Uint8Array, given: Uint8Array, size: Dimensions, columns: number, guide?: Region): OpeningStart | undefined {
  const { width, height } = size;
  const rough = guide ?? bounds(given, size);
  if (!rough || rough.width < columns || rough.height < 3) return;
  const seeds = Array.from({ length: columns }, (_, column) => [.3, .5, .7].flatMap(across =>
    [.25, .375, .5, .625, .75].map(down => {
      const x = Math.floor(rough.x + (column + across) * rough.width / columns);
      const y = Math.floor(rough.y + down * rough.height);
      return y * width + x;
    })));
  const difference = (a: number, b: number) => Math.max(
    Math.abs(bare[a * 4]! - bare[b * 4]!),
    Math.abs(bare[a * 4 + 1]! - bare[b * 4 + 1]!),
    Math.abs(bare[a * 4 + 2]! - bare[b * 4 + 2]!),
  );
  const queue = new Int32Array(given.length);
  const traces = (limit: number) => {
    const mask = new Uint8Array(given.length);
    let end = 0;
    const add = (i: number) => {
      mask[i] = 255;
      queue[end++] = i;
    };
    for (const group of seeds) for (const i of group) {
      if (!mask[i] && given[i]! >= 128) add(i);
    }
    const advance = (from: number, to: number) => {
      if (!mask[to] && given[to]! >= 128 && difference(from, to) <= limit) add(to);
    };
    for (let n = 0; n < end; n++) {
      const i = queue[n]!, x = i % width;
      if (x > 0) advance(i, i - 1);
      if (x + 1 < width) advance(i, i + 1);
      advance(i, i - width);
      advance(i, i + width);
    }
    const joined = removeDetachedOpening({ mask, uncertain: false }, size, columns).mask;
    return fillHoles(joined, size).map((v, i) => v && given[i]! >= 128 ? 255 : 0);
  };
  const leakySide = (mask: Uint8Array, at: (n: number) => number, length: number, stride: number, room: number) => {
    let open = 0;
    for (let n = 0; n < length; n++) {
      const i = at(n);
      if (mask[i] && (room === 0 || difference(i, i + stride) < 16
        && difference(i, i + stride * Math.min(3, room)) < 24)) open++;
    }
    return open > length * .05;
  };
  const right = rough.x + rough.width - 1, bottom = rough.y + rough.height - 1;
  for (const limit of [25, 22, 19, 16, 13, 10, 7, 4]) {
    const mask = traces(limit);
    if (seeds.some(group => !group.some(i => mask[i]))) continue;
    const box = bounds(mask, size);
    if (!box) continue;
    if (guide) {
      if (box.x < guide.x - 8 || box.y < guide.y - 8
        || box.x + box.width > right + 9 || box.y + box.height > bottom + 9) continue;
    } else if (leakySide(mask, n => rough.y * width + rough.x + n, rough.width, -width, rough.y)
      || leakySide(mask, n => bottom * width + rough.x + n, rough.width, width, height - 1 - bottom)
      || leakySide(mask, n => (rough.y + n) * width + rough.x, rough.height, -1, rough.x)
      || leakySide(mask, n => (rough.y + n) * width + right, rough.height, 1, width - 1 - right)) continue;
    return { box, mask };
  }
}

/** Coverage is measured against the traced shape, with enclosed gaps filled in both masks. */
export function coversOpeningStart(result: Uint8Array, start: OpeningStart, size: Dimensions, columns = 1): boolean {
  const filled = fillHoles(result.map(value => value >= 128 ? 1 : 0), size);
  const { labels, sizes } = parts(filled, size);
  const { box } = start;
  const strips = sizes.map((pixels, label) => ({ pixels, label, left: size.width }))
    .filter(({ pixels, label }) => label && pixels >= box.width * box.height / (columns * 3));
  const dividers = new Uint8Array(result.length);
  if (columns > 1 && strips.length === columns) {
    const byLabel = new Map(strips.map(strip => [strip.label, strip]));
    labels.forEach((label, i) => {
      const strip = byLabel.get(label);
      if (strip) strip.left = Math.min(strip.left, i % size.width);
    });
    strips.sort((a, b) => a.left - b.left);
    const order = new Map(strips.map(({ label }, column) => [label, column]));
    const first = new Int32Array(columns), last = new Int32Array(columns);
    const maxWidth = box.width / (4 * columns);
    for (let y = box.y; y < box.y + box.height; y++) {
      const row = y * size.width;
      first.fill(size.width);
      last.fill(-1);
      for (let x = box.x; x < box.x + box.width; x++) {
        const column = order.get(labels[row + x]!);
        if (column === undefined) continue;
        first[column] = Math.min(first[column]!, x);
        last[column] = x;
      }
      for (let column = 1; column < columns; column++) {
        const from = last[column - 1]! + 1, to = first[column]!;
        if (from && to !== size.width && to >= from && to - from <= maxWidth) dividers.fill(1, row + from, row + to);
      }
    }
  }
  let total = 0, covered = 0;
  start.mask.forEach((value, i) => {
    if (!value || dividers[i]) return;
    total++;
    if (filled[i]) covered++;
  });
  return covered >= total * .95;
}
