import { contains, CropTransform, Grid, type Point, type Region } from '../contracts/index.ts';
import { Finding, review } from './decision.ts';
import { colorDelta, registered, type Image } from './pixels.ts';

interface PlacementAdvice {
  pivot: Point | null;
  findings: Finding[];
}

function unavailable(region: Region): PlacementAdvice {
  return { pivot: null, findings: [Finding.parse(review('unavailable', region))] };
}

// Preserve fractional cell boundaries through scaling. The outer rim may
// contribute alpha to a mixed sample, but adjacent cells share that sample.
function cellSpans(count: number, extent: number, offset: number, sourceSize: number, outputSize: number) {
  const scale = (i: number) => (offset * count + i * extent) * outputSize / (count * sourceSize);
  return Array.from({ length: count }, (_, i) => {
    const start = scale(i), end = scale(i + 1);
    const origin = Math.floor(i * extent / count);
    return {
      origin, size: Math.ceil((i + 1) * extent / count) - origin,
      sampled: Math.ceil(start) < Math.floor(end),
      first: i === 0 ? Math.ceil(start) : Math.floor(start),
      // A shared sample belongs to both obstruction checks, but only the
      // preceding cell counts it towards the opening-wide review.
      firstUnique: Math.ceil(start),
      limit: i === count - 1 ? Math.floor(end) : Math.ceil(end),
    };
  });
}

// At native resolution project each side across its thickness. Even a
// single thin stroke can span a rail. Count missing positions only where
// the concept differs from the outer edge, never sampling inside the grid.
function railGaps(concept: Image, frame: Image, crop: Region, opening: Region) {
  const findings: Finding[] = [];
  const { width, height } = concept.dimensions;
  function side(band: Region, horizontal: boolean, outer: number) {
    const length = horizontal ? band.width : band.height;
    const depth = horizontal ? band.height : band.width;
    if (!depth) return;
    const baseline = Math.max(0, Math.min(outer, (horizontal ? height : width) - 1));
    let missing = 0;
    for (let i = 0; i < length; i++) {
      const along = (horizontal ? band.x : band.y) + i;
      const reference = horizontal ? baseline * width + along : along * width + baseline;
      let visible = false, contrast = false;
      for (let j = 0; j < depth; j++) {
        const x = horizontal ? along : band.x + j;
        const y = horizontal ? band.y + j : along;
        if (frame.rgba[4 * ((y - crop.y) * crop.width + x - crop.x) + 3]! >= 128) {
          visible = true;
          break;
        }
        contrast ||= colorDelta(concept.rgba, 4 * reference, concept.rgba, 4 * (y * width + x)) >= 40;
      }
      if (contrast && !visible) missing++;
    }
    if (missing >= Math.max(8, length / 2)) findings.push(review('rail-gap', band, missing));
  }
  const { x, y, width: w, height: h } = opening;
  const right = crop.x + crop.width, bottom = crop.y + crop.height;
  side({ x, y: crop.y, width: w, height: y - crop.y }, true, crop.y - 1);
  side({ x, y: y + h, width: w, height: bottom - y - h }, true, bottom);
  side({ x: crop.x, y, width: x - crop.x, height: h }, false, crop.x - 1);
  side({ x: x + w, y, width: right - x - w, height: h }, false, right);
  return findings;
}

export function assessFrame(input: {
  crop: CropTransform; frame: Image | null; grid: Grid; concept?: Image;
}): PlacementAdvice {
  const { source, region, output } = CropTransform.parse(input.crop);
  const { opening, rows, columns } = Grid.parse(input.grid);
  const { frame, concept } = input;
  const dx = opening.x - region.x, dy = opening.y - region.y;
  if (!registered(frame, output) || !contains(source, opening) || dx < 0 || dy < 0
    || dx + opening.width > region.width || dy + opening.height > region.height
    || columns > opening.width || rows > opening.height) return unavailable(region);
  if (!frame.rgba.some((value, i) => i % 4 === 3 && value >= 128)) return unavailable(region);

  const sx = output.width / region.width, sy = output.height / region.height;
  const horizontal = cellSpans(columns, opening.width, dx, region.width, output.width);
  const vertical = cellSpans(rows, opening.height, dy, region.height, output.height);
  if (horizontal.some(span => !span.sampled) || vertical.some(span => !span.sampled)) return unavailable(opening);
  const findings: Finding[] = [];
  // Lanczos3 can spread partial alpha up to three samples from the rim.
  // Its footprint expands in output pixels when enlarging, and in source
  // pixels when shrinking. Opaque intrusions still count right up to the rim.
  const bandX = sx === 1 ? 0 : 3 * Math.max(1, sx);
  const bandY = sy === 1 ? 0 : 3 * Math.max(1, sy);
  let uncertain = 0;
  for (const row of vertical) {
    for (const col of horizontal) {
      let pixels = 0;
      for (let y = row.first; y < row.limit; y++) {
        for (let x = col.first; x < col.limit; x++) {
          const alpha = frame.rgba[4 * (y * output.width + x) + 3]!;
          if (!alpha) continue;
          const rimX = Math.min(x + 0.5 - dx * sx, (dx + opening.width) * sx - x - 0.5);
          const rimY = Math.min(y + 0.5 - dy * sy, (dy + opening.height) * sy - y - 0.5);
          if (alpha < 255 && (rimX < bandX || rimY < bandY)) {
            if (x >= col.firstUnique && y >= row.firstUnique) uncertain++;
          } else pixels++;
        }
      }
      if (pixels) findings.push(Finding.parse({
        category: 'blocked-cell', action: 'regenerate', confidence: 'high', evidence: { pixels },
        region: { x: opening.x + col.origin, y: opening.y + row.origin, width: col.size, height: row.size },
      }));
    }
  }
  if (uncertain) findings.push(Finding.parse(review('uncertain', opening, uncertain)));
  if (!findings.length && sx === 1 && sy === 1 && concept && registered(concept, source)) {
    findings.push(...railGaps(concept, frame, region, opening));
  }
  return { pivot: { x: (dx + opening.width / 2) * sx, y: (dy + opening.height / 2) * sy }, findings };
}
