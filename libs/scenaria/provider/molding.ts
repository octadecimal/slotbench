import type { Dimensions, Region } from '../contracts/index.ts';

// A saliency mask can select only a corner, or the contents of the opening.
// Look for the parallel steps of a molded frame in the registered source.
// Measure each side independently. Never infer a missing side from its opposite.
export function recoverMolding(alpha: Uint8Array, source: Uint8Array, size: Dimensions, crop: Region, opening: Region) {
  const { x, y, width, height } = opening;
  const right = x + width, bottom = y + height;
  const contrast = 12;
  function measure(horizontal: boolean, direction: -1 | 1) {
    const length = horizontal ? width : height;
    const start = horizontal ? x : y;
    const near = horizontal ? crop.x : crop.y;
    const far = near + (horizontal ? crop.width : crop.height);
    const limit = horizontal ? size.width : size.height;
    const axis = horizontal ? size.height : size.width;
    const low = horizontal ? y : x, high = horizontal ? bottom : right;
    const origin = direction < 0 ? low : high - 1;
    const depth = direction < 0 ? low - (horizontal ? crop.y : crop.x)
      : (horizontal ? crop.y + crop.height : crop.x + crop.width) - high;
    const step = 4 * direction * (horizontal ? size.width : 1);
    const along = 4 * (horizontal ? 1 : size.width);
    // Tiles and siding also contain parallel lines. Compare the same
    // transition beyond the ends of the crop, where the rail cannot be.
    const pad = Math.ceil(length / 10);
    const before = Math.min(near, pad), after = Math.min(limit - far, pad);
    if (length < 24 || before + after < 6) return;
    // Anchor the first step to the opening, then follow only a continuous
    // sequence. A distant floor stripe must not increase either allowance.
    const firstLimit = Math.max(4, Math.floor(length / 24));
    const gapLimit = Math.max(5, Math.floor(length / 12));
    const reach = Math.min(8, start - near, far - start - length);
    if (reach < 3) return;
    function transition(row: number, d: number) {
      const offset = 4 * row * (horizontal ? size.width : 1);
      let quiet = true;
      for (let c = 0; c < 3; c++) {
        // Require a consistent direction of contrast over most of the
        // span. Random texture has large differences of both signs.
        const delta = (p: number) => {
          const i = offset + p * along + c;
          return source[i + step]! - source[i]!;
        };
        let light = 0, dark = 0, flat = 0;
        for (let p = start; p < start + length; p++) {
          const change = delta(p);
          if (change >= contrast) light++;
          if (change <= -contrast) dark++;
          if (Math.abs(change) < contrast / 2) flat++;
        }
        // Rounding a smooth ramp can alternate between 11 and 12.
        // Require a low-contrast interval across the span in every channel.
        if (flat < length * 0.55) quiet = false;
        const support = Math.max(light, dark) / length;
        if (support < 0.55) continue;
        // A line that continues into the wall at just one end is still
        // suspect. Do not average its evidence with a quiet opposite end.
        const spill = (from: number, samples: number) => {
          let hits = 0;
          for (let p = from; p < from + samples; p++) if (Math.abs(delta(p)) >= contrast) hits++;
          return samples ? hits / samples : 0;
        };
        if (support - Math.max(spill(near - before, before), spill(far, after)) < 0.45) continue;
        const polarity = light > dark ? 1 : -1;
        // Check across a wider span to reject isolated lines. Allow a
        // second sample in case a line sits just beyond a real boundary.
        const sustainedAt = (distance: number) => {
          let sustained = 0;
          for (let p = start; p < start + length; p++) {
            const i = offset + p * along + c;
            if (polarity * (source[i + distance * step]! - source[i - step]!) >= contrast) sustained++;
          }
          return sustained >= length * 0.55;
        };
        const available = direction < 0 ? row : axis - row - 1;
        if (d > 1 && available >= 2 && !sustainedAt(2) && (available < 3 || !sustainedAt(3))) continue;
        // The same color step must continue beyond both ends. Scattered
        // changes of either sign in the corner texture are insufficient.
        const span = Math.min(d, reach);
        let a = 0, b = 0;
        for (let p = 0; p < span; p++) {
          if (polarity * delta(start - p - 1) >= contrast) a++;
          if (polarity * delta(start + length + p) >= contrast) b++;
        }
        return { channel: c, polarity, joined: span >= 3 && Math.min(a, b) >= span * 0.75 };
      }
      return quiet ? 'quiet' : undefined;
    }
    let previous = 0, sign = 0, channel = -1, separated = 0, count = 0;
    let lastJoin = 0, joins = 0;
    for (let d = 1; d <= depth; d++) {
      if (d > (previous ? previous + gapLimit : firstLimit)) break;
      const row = origin + d * direction;
      if (row + direction < 0 || row + direction >= axis) break;
      const edge = transition(row, d);
      if (!edge) continue;
      if (edge === 'quiet') {
        sign = 0;
        continue;
      }
      // Compare with the last counted step. A genuine reversal can
      // begin before the minimum separation and continue past it.
      const reversed = channel === edge.channel && edge.polarity !== sign;
      if (!count || (d - separated >= 3 && (!sign || reversed))) {
        count++;
        separated = d;
        channel = edge.channel;
        sign = edge.polarity;
      }
      if (edge.joined && separated !== lastJoin) {
        lastJoin = separated;
        joins++;
      }
      previous = d;
    }
    if (count >= 3) return { depth: previous, connected: joins >= 2 };
  }
  const left = measure(false, -1), rightSide = measure(false, 1);
  const top = measure(true, -1), bottomSide = measure(true, 1);
  if (!left || !rightSide || !top || !bottomSide) return 0;
  // Either pair of opposite rails can establish all four joints. For
  // example, uprights can terminate against a continuous header and sill.
  if (!(left.connected && rightSide.connected || top.connected && bottomSide.connected)) return 0;
  const west = left.depth, east = rightSide.depth, north = top.depth, south = bottomSide.depth;

  // Restrict this fallback to major losses. A well-segmented frame can
  // have intentional perforations, soft edges and sculpted corners.
  const area = (width + west + east) * (height + north + south) - width * height;
  function visit(restore: boolean) {
    let missing = 0;
    for (let j = y - north; j < bottom + south; j++) {
      for (let i = x - west; i < right + east; i++) {
        if (j >= y && j < bottom && i >= x && i < right) continue;
        const k = (j - crop.y) * crop.width + i - crop.x;
        if (alpha[k]! >= 128) continue;
        if (restore) alpha[k] = 255;
        missing++;
      }
    }
    return missing;
  }
  return visit(false) > area / 2 ? visit(true) : 0;
}
