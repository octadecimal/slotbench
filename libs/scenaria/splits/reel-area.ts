// Keeps a corrected reel mask one whole opening inside the frame. `checkReels` measures how a mask cuts the
// symbols, not its shape: one with a hole, or a second part above the frame, passes there too.
import { connectedTo, fillHoles, grow, parts, shrink, stripWidth } from '../concept-layers/assembly.ts';
import { scale, type LayersInput } from '../concept-layers/index.ts';
import type { Dimensions } from '../contracts/index.ts';

type Mask = Uint8Array;

const least = (reel: Mask, value: number): Mask => reel.map(found => found >= value ? 1 : 0);
/** How thick a scrap can be, in pixels. On real scenes they were up to 5 px thick at 1152 px wide. */
const scrapDepth = ({ width, height }: Dimensions) => Math.max(2, Math.round(Math.max(width, height) / 192));
/** Where symbols show at all, and where they show clearly. A faint bridge joins nothing. */
const levels = [1, 128];
/** Places inside the reel area where the symbols are clearly dimmed or gone. The rim around one can be dim as well. */
function holesOf(reel: Mask, size: Dimensions): Mask {
  const holes = new Uint8Array(reel.length);
  for (const level of [128, 192]) {
    const area = least(reel, level);
    fillHoles(area, size).forEach((value, i) => { if (value && !area[i]) holes[i] = 1; });
  }
  return holes;
}

/** Whether the reel area has a hole that the picture didn't have. */
function addedHole(reel: Mask, old: Mask, size: Dimensions) {
  const holes = holesOf(reel, size), kept = connectedTo(holes, old, size);
  return holes.some((value, i) => value && !kept[i]);
}

/** Where the artist painted, also where that changed nothing. */
type Painted = { keep: Mask; remove: Mask };

/**
 * The marked mask without the scraps that a stroke along an uneven edge leaves: slivers that Remove cut off, and
 * gaps that Keep closed in. It never undoes a mark, so what can't be both tidy and as marked is refused with
 * its reason instead.
 */
export function tidyReels(marked: Mask, before: Mask, painted: Painted, size: Dimensions): Mask {
  const tidy = withoutScraps(marked, before, painted, size), old = holesOf(before, size);
  if (!addedHole(tidy, old, size)) return tidy;
  // A Remove stroke just inside the edge leaves a thin strip that is still joined at its ends. It goes too.
  const depth = scrapDepth(size), area = least(marked, 128), wide = grow(shrink(area, size, depth), size, depth);
  const strip = connectedTo(area.map((value, i) => value && !wide[i] && marked[i] === before[i] ? 1 : 0),
    grow(marked.map((value, i) => value < before[i]! ? 1 : 0), size, 2), size);
  const around = grow(strip, size, 3);
  const cut = withoutScraps(marked.map((value, i) => around[i] && !wide[i] && !painted.keep[i] ? 0 : value), before, painted, size);
  return addedHole(cut, old, size) ? tidy : cut;
}

function withoutScraps(marked: Mask, before: Mask, { keep, remove }: Painted, size: Dimensions): Mask {
  const depth = scrapDepth(size);
  const removed = marked.map((value, i) => value < before[i]! ? 1 : 0);
  const most = least(before, 128).reduce((sum, value) => sum + value, 0) / 100;
  /** The thin or small parts of a mask beside the changes that made them, without those that a mark asked for. */
  const scraps = (mask: Mask, made: Mask, meant: Mask) => {
    if (!mask.includes(1) || !made.includes(1)) return new Uint8Array(mask.length);
    const { labels, sizes } = parts(mask, size);
    const at = (where: Mask) => new Set(labels.filter((_, i) => where[i]));
    const near = at(grow(made, size, 2)), own = at(meant);
    // The opening itself is no scrap.
    const found = sizes.map((count, label) => label > 0 && count < 50 * most && near.has(label) && !own.has(label));
    const large = (label: number) => found[label] && sizes[label]! > most;
    // Looking at how thick they are is slow, and few are large.
    if (sizes.some((_, label) => large(label))) for (const label of at(shrink(mask, size, depth))) if (large(label)) found[label] = false;
    return mask.map((_, i) => found[labels[i]!] ? 1 : 0);
  };
  const loose = scraps(least(marked, 128), removed, keep);
  let reel = marked.map((value, i) => loose[i] ? 0 : value);
  // A soft edge goes with what it was the edge of.
  if (removed.includes(1)) {
    const clear = grow(least(reel, 128), size, 3);
    const faint = connectedTo(reel.map((value, i) => value && !clear[i] && !keep[i] ? 1 : 0), grow(removed, size, 3), size);
    reel = reel.map((value, i) => faint[i] ? 0 : value);
  }
  // Filling a gap can close in a dim spot beside it, so look again until there is none.
  for (;;) {
    const gaps = scraps(holesOf(reel, size), reel.map((value, i) => value > before[i]! ? 1 : 0), remove);
    if (!gaps.includes(1)) return reel;
    const filled = grow(gaps, size, 1);
    reel = reel.map((value, i) => gaps[i] || (filled[i] && value >= 128 && !remove[i]) ? 255 : value);
  }
}

/**
 * Whether the marks took the reel area out through the frame. One that is closed around the reel area tells what is
 * outside. Where leaves hide part of it, it doesn't. Then a column or row counts where the frame stood on the
 * way out before and nothing of it is left, by how far the reel area now goes past the frame's last pixel. Where
 * the Foreground hides the frame, nobody knows where it ends, so what is behind the Foreground doesn't count.
 * Nor do a few pixels, because the frame may be open or thin in places.
 */
function breaksOut(before: LayersInput, was: Mask, is: Mask, size: Dimensions) {
  if (!before.frame) return false;
  const { width, height } = size, depth = scrapDepth(size);
  const coverage = scale(before.frame.coverage, size, 1), own = least(coverage, 128);
  // The split adds a thin strip along the reel area, also along leaves that hide whether there is a rail. So only what
  // the Frame has past that strip closes it. The Frame can go on under the symbols.
  const strip = grow(least(was, 1), size, stripWidth), enclosed = fillHoles(coverage.map((value, i) => value && !strip[i] ? 1 : 0), size);
  if (was.every((value, i) => value < 128 || enclosed[i])) {
    // The frame is closed around the reel area, so only the soft edge of a mark can be past it. A frame can reach the
    // edge of the picture. Going out there would still cut it open.
    const inside = fillHoles(own, size).map((value, i) => value && i >= width && i < width * (height - 1) && i % width && (i + 1) % width ? 1 : 0);
    const rim = grow(inside, size, 1);
    return is.some((value, i) => value > was[i]! && !inside[i] && (value >= 128 || !rim[i]));
  }
  const outside = own.map((value, i) => value && was[i]! < 128 ? 1 : 0);
  const rail = grow(shrink(outside, size, depth), size, depth).map((value, i) => value && outside[i] ? 1 : 0);
  const hidden = least(scale(before.foreground, size, 1), 128);
  let past = 0;
  const follow = (at: (step: number) => number, length: number) => {
    const line = Array.from({ length }, (_, step) => at(step));
    const from = line.findLastIndex(i => was[i]), to = line.findLastIndex(i => is[i]);
    if (from < 0 || to <= from || !line.slice(from + 1).some(i => rail[i]) || line.slice(to + 1).some(i => rail[i] && is[i]! < 128)) return;
    const last = Math.max(from, line.findLastIndex((i, step) => step <= to && own[i]));
    past += to === length - 1 ? Infinity : line.slice(last + 1, to + 1).filter(i => !hidden[i]).length;
  };
  for (let x = 0; x < width; x++) {
    follow(step => step * width + x, height);
    follow(step => (height - 1 - step) * width + x, height);
  }
  for (let y = 0; y < height; y++) {
    follow(step => y * width + step, width);
    follow(step => y * width + width - 1 - step, width);
  }
  return past > 4 * depth * depth;
}

/** Whether `mask` consists of `columns` ordered vertical strips, one covering each reel. */
export function isVerticalStripMask(mask: Mask, size: Dimensions, columns: number): boolean {
  if (columns <= 1) return false;
  const { width, height } = size;
  const binary = least(mask, 128);
  const { labels, sizes } = parts(binary, size);
  const area = binary.reduce((sum, value) => sum + value, 0);
  if (!area) return false;
  const substantial = sizes.slice(1).filter(n => n > area / (3 * columns));
  if (substantial.length !== columns || sizes.length - 1 !== columns) return false;
  if (parts(least(mask, 1), size).sizes.length - 1 !== columns) return false;

  const bounds = new Map<number, { minX: number; maxX: number; minY: number; maxY: number }>();
  let totalMinX = width, totalMaxX = -1, totalMinY = height, totalMaxY = -1;
  for (let i = 0; i < labels.length; i++) {
    const label = labels[i]!;
    if (!label) continue;
    const x = i % width, y = Math.floor(i / width);
    totalMinX = Math.min(totalMinX, x);
    totalMaxX = Math.max(totalMaxX, x);
    totalMinY = Math.min(totalMinY, y);
    totalMaxY = Math.max(totalMaxY, y);
    const box = bounds.get(label);
    if (box) {
      box.minX = Math.min(box.minX, x);
      box.maxX = Math.max(box.maxX, x);
      box.minY = Math.min(box.minY, y);
      box.maxY = Math.max(box.maxY, y);
    } else {
      bounds.set(label, { minX: x, maxX: x, minY: y, maxY: y });
    }
  }
  const span = totalMaxX - totalMinX + 1, tall = totalMaxY - totalMinY + 1;
  const strips = [...bounds.entries()]
    .map(([label, box]) => ({ label, ...box, centerX: (box.minX + box.maxX) / 2 }))
    .sort((a, b) => a.centerX - b.centerX);
  if (strips.length !== columns) return false;

  const colWidth = span / columns;
  const midY0 = totalMinY + Math.floor(tall / 4), midY1 = totalMaxY - Math.floor(tall / 4);
  for (let c = 0; c < columns; c++) {
    const strip = strips[c]!;
    if (c > 0 && strips[c - 1]!.maxX >= strip.minX) return false;
    if (strip.maxY - strip.minY + 1 < tall * 0.5) return false;
    const expectedCenter = totalMinX + (c + 0.5) * colWidth;
    if (expectedCenter < strip.minX || expectedCenter > strip.maxX) return false;
    let hits = 0;
    const cx = Math.round(expectedCenter);
    for (let y = midY0; y <= midY1; y++) if (labels[y * width + cx] === strip.label) hits++;
    if (hits === 0) return false;
  }
  return true;
}

/** What the marks did to the reel area's shape that would let symbols show in the wrong place, for the artist. */
export function reelAreaFault(before: LayersInput, after: LayersInput, columns = 1, allowStrips = false): string | undefined {
  const size = { width: after.concept.width, height: after.concept.height };
  const was = scale(before.reelMask, size, 1), is = scale(after.reelMask, size, 1);
  const count = (reel: Mask) => Math.max(...levels.map(level => parts(least(reel, level), size).sizes.length - 1));
  const clearStrips = allowStrips && isVerticalStripMask(is, size, columns);
  if (count(is) > Math.max(1, count(was)) && !clearStrips) {
    return 'The marks leave the reel area in separate parts. Join them with Keep, or mark only along its edge.';
  }
  if (addedHole(is, holesOf(was, size), size)) {
    return 'The marks leave a hole in the reel area. Fill it with Keep, or mark only along its edge.';
  }
  if (breaksOut(before, was, is, size)) {
    return 'The reel area would break through the frame. Leave some of the frame all around it.';
  }
}
