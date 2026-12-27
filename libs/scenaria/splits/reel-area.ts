// Keeps a corrected reel mask one whole opening inside the frame. `checkReels` measures how a mask cuts the
// symbols, not its shape: one with a hole, or a second part above the frame, passes there too.
import { connectedTo, fillHoles, grow, parts, shrink } from '../concept-layers/assembly.ts';
import { scale, type LayersInput } from '../concept-layers/index.ts';
import type { Dimensions } from '../contracts/index.ts';

type Mask = Uint8Array;

const least = (reel: Mask, value: number): Mask => reel.map(found => found >= value ? 1 : 0);
/** How thick a scrap can be, in pixels. On real scenes they were up to 5 px thick at 1152 px wide. */
const scrapDepth = ({ width, height }: Dimensions) => Math.max(2, Math.round(Math.max(width, height) / 192));
/** Where symbols show at all, and where they show clearly. A faint bridge joins nothing. */
const levels = [1, 128];
/** Places inside the reel area where the symbols are clearly dimmed or gone. */
function holesOf(reel: Mask, size: Dimensions): Mask {
  const area = least(reel, 192);
  return fillHoles(area, size).map((value, i) => value && !area[i] ? 1 : 0);
}

/** Whether the reel area has a hole that the picture didn't have. */
function addedHole(reel: Mask, old: Mask, size: Dimensions) {
  const holes = holesOf(reel, size), kept = connectedTo(holes, old, size);
  return holes.some((value, i) => value && !kept[i]);
}

/**
 * The marked mask without the scraps that a stroke along an uneven edge leaves: slivers it cut off, and gaps
 * between it and the old edge. Only thin ones beside a change, so whatever the artist could mean stays.
 */
export function tidyReels(marked: Mask, before: Mask, size: Dimensions): Mask {
  const tidy = withoutScraps(marked, before, size), old = holesOf(before, size);
  if (!addedHole(tidy, old, size)) return tidy;
  // A Remove stroke just inside the edge leaves a thin strip that is still joined at its ends. It goes too.
  const depth = scrapDepth(size), area = least(marked, 128), wide = grow(shrink(area, size, depth), size, depth);
  const strip = connectedTo(area.map((value, i) => value && !wide[i] && marked[i] === before[i] ? 1 : 0),
    grow(marked.map((value, i) => value < before[i]! ? 1 : 0), size, 2), size);
  const around = grow(strip, size, 3);
  const cut = withoutScraps(marked.map((value, i) => around[i] && !wide[i] ? 0 : value), before, size);
  return addedHole(cut, old, size) ? tidy : cut;
}

function withoutScraps(marked: Mask, before: Mask, size: Dimensions): Mask {
  const depth = scrapDepth(size);
  const near = grow(marked.map((value, i) => value === before[i] ? 0 : 1), size, 2);
  const scraps = (mask: Mask) => {
    const thick = connectedTo(mask, shrink(mask, size, depth), size);
    return connectedTo(mask.map((value, i) => value && !thick[i] ? 1 : 0), near, size);
  };
  const reel = marked.slice();
  for (const level of levels) {
    const area = least(reel, level), loose = scraps(area);
    if (!loose.includes(1)) continue;
    // A sliver's own soft edge goes with it, but not that of the opening beside it.
    const around = grow(loose, size, 3), rest = grow(area.map((value, i) => value && !loose[i] ? 1 : 0), size, 3);
    reel.forEach((_, i) => { if (loose[i] || (around[i] && !rest[i])) reel[i] = 0; });
  }
  const gaps = scraps(holesOf(reel, size)), filled = grow(gaps, size, 1);
  return reel.map((value, i) => gaps[i] || (filled[i] && value >= 192) ? 255 : value);
}

/**
 * Whether the marks took the reel area out through the frame. A column or row counts where the frame stood on the
 * way out before and nothing of it is left, by how far the reel area now goes past the frame's last pixel. Leaves
 * can hide a rail, so the frame may be open or thin in places, and a few pixels there are no way out.
 */
function breaksOut(before: LayersInput, was: Mask, is: Mask, size: Dimensions) {
  if (!before.frame) return false;
  const { width, height } = size, depth = scrapDepth(size);
  const own = least(scale(before.frame.coverage, size, 1), 128);
  // The split adds a thin strip along the reel area, which is no rail.
  const rail = grow(shrink(own, size, depth), size, depth).map((value, i) => value && own[i] ? 1 : 0);
  let past = 0;
  const follow = (at: (step: number) => number, length: number) => {
    const line = Array.from({ length }, (_, step) => at(step));
    const from = line.findLastIndex(i => was[i]), to = line.findLastIndex(i => is[i]);
    if (from < 0 || to <= from || !line.slice(from + 1).some(i => rail[i] && was[i]! < 128) || line.slice(to + 1).some(i => rail[i] && is[i]! < 128)) return;
    past += to === length - 1 ? Infinity : to - Math.max(from, line.findLastIndex((i, step) => step <= to && own[i]));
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

/** What the marks did to the reel area's shape that would let symbols show in the wrong place, for the artist. */
export function reelAreaFault(before: LayersInput, after: LayersInput): string | undefined {
  const size = { width: after.concept.width, height: after.concept.height };
  const was = scale(before.reelMask, size, 1), is = scale(after.reelMask, size, 1);
  const count = (reel: Mask) => Math.max(...levels.map(level => parts(least(reel, level), size).sizes.length - 1));
  if (count(is) > Math.max(1, count(was))) {
    return 'The marks leave the reel area in separate parts. Join them with Keep, or mark only along its edge.';
  }
  if (addedHole(is, holesOf(was, size), size)) {
    return 'The marks leave a hole in the reel area. Fill it with Keep, or mark only along its edge.';
  }
  if (breaksOut(before, was, is, size)) {
    return 'The reel area would break through the frame. Leave some of the frame all around it.';
  }
}
