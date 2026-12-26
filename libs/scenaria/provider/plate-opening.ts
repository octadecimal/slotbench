import { Region, type Dimensions } from '../contracts/index.ts';

// A grid opening is a placement approval, not proof that the painting
// behind the reels is empty. Keep well inside the rim, then look for
// vertical contours (including curved symbol sides) and horizontal rails.
// Never inspect pixels covered by props.
export function clearInterior(source: Uint8Array, size: Dimensions, regions: Region[], opening: Region) {
  const [frame, ...props] = regions;
  if (!frame || !Region.safeParse(opening).success || opening.x < frame.x || opening.y < frame.y
    || opening.x + opening.width > frame.x + frame.width
    || opening.y + opening.height > frame.y + frame.height) return;
  const inset = Math.max(8, Math.ceil(Math.min(opening.width, opening.height) / 7));
  const x = opening.x + inset, y = opening.y + inset;
  const width = opening.width - 2 * inset, height = opening.height - 2 * inset;
  if (width < 16 || height < 16) return;
  const covered = new Uint8Array(size.width * size.height);
  for (const p of props) {
    for (let row = p.y; row < p.y + p.height; row++) {
      const start = row * size.width + p.x;
      covered.fill(1, start, start + p.width);
    }
  }
  return inspect(source, size, covered, { x, y, width, height }, true);
}

// A horizon and a shoreline may both span the opening. Closely spaced
// pairs suggest a rail, and repeated bands remain ambiguous.
function horizontalSteps(height: number) {
  let last = -1, count = 0;
  return (row: number) => {
    if (row !== last + 1) {
      if (last >= 0 && row - last <= Math.max(16, height / 8)) return false;
      if (++count > 2) return false;
    }
    last = row;
    return true;
  };
}

function inspect(source: Uint8Array, size: Dimensions, covered: Uint8Array, box: Region, trim: boolean): Region | undefined {
  const { x, y, width, height } = box;
  const sharpStep = horizontalSteps(height), broadStep = horizontalSteps(height);
  function contrast(a: number, b: number) {
    for (let c = 0; c < 3; c++) {
      if (Math.abs(source[a * 4 + c]! - source[b * 4 + c]!) >= 48) return true;
    }
    return false;
  }
  let previous = new Uint8Array(width), current = new Uint8Array(width);
  let available = 0;
  const margin = Math.floor(Math.min(width, height) / 8);
  let left = width, right = -1, top = height, bottom = -1;
  let leftStart = height, rightStart = height;
  let sidesOnly = true;
  for (let row = y; row < y + height; row++) {
    let across = 0, tested = 0, sharp = 0;
    current.fill(0);
    for (let col = 0; col < width; col++) {
      const i = row * size.width + x + col;
      if (covered[i]) continue;
      available++;
      if ((col && !covered[i - 1] && contrast(i, i - 1))
        || (col >= 4 && !covered[i - 4] && contrast(i, i - 4))) {
        current[col] = Math.min(6, 1 + Math.max(previous[col - 1]!, previous[col]!, previous[col + 1] ?? 0));
        if (current[col] === 6) {
          if (!trim) return;
          left = Math.min(left, col - 4);
          right = Math.max(right, col);
          top = Math.min(top, row - y - 5);
          bottom = row - y;
          // The four-pixel comparison may cross the proposed cut. Limit
          // each side's vertical span independently, then retest inside it.
          if (col - 4 < margin) {
            leftStart = Math.min(leftStart, row - y - 5);
            if (bottom - leftStart >= margin) sidesOnly = false;
          } else if (col >= width - margin) {
            rightStart = Math.min(rightStart, row - y - 5);
            if (bottom - rightStart >= margin) sidesOnly = false;
          } else sidesOnly = false;
          if (!sidesOnly && (right - left >= margin || bottom - top >= margin)) return;
        }
      }
      if (row >= y + 4 && !covered[i - 4 * size.width]) {
        tested++;
        if (contrast(i, i - 4 * size.width)) across++;
      }
      if (row > y && !covered[i - size.width] && contrast(i, i - size.width)) sharp++;
    }
    // A narrow rail can merge into one band in the four-pixel check.
    if (sharp >= width / 2 && !sharpStep(row)) return;
    if (tested >= 8 && across >= tested / 2 && !broadStep(row)) return;
    [previous, current] = [current, previous];
  }
  if (available < width * height / 2) return;
  if (right < 0) return box;

  // Remove the affected strips and recheck all evidence once.
  const inner = { ...box };
  if (sidesOnly && leftStart < height && rightStart < height) {
    inner.x += margin;
    inner.width -= 2 * margin;
  } else if (right - left >= margin || bottom - top >= margin) return;
  else if (left <= 0 && right < margin) {
    inner.x += margin;
    inner.width -= margin;
  } else if (right >= width - 4 && left >= width - margin) {
    inner.width -= margin;
  } else if (top === 0 && bottom < margin) {
    inner.y += margin;
    inner.height -= margin;
  } else if (bottom === height - 1 && top >= height - margin) {
    inner.height -= margin;
  } else return;
  if (inner.width < 16 || inner.height < 16) return;
  return inspect(source, size, covered, inner, false);
}

// Split only the working mask. Saved operations and inspection indices
// still refer to the frame and original prop rectangles in their order.
export function aroundInterior([frame, ...props]: Region[], keep: Region) {
  const { x, y, width, height } = frame!;
  const right = keep.x + keep.width, bottom = keep.y + keep.height;
  return [
    { x, y, width, height: keep.y - y },
    { x, y: bottom, width, height: y + height - bottom },
    { x, y: keep.y, width: keep.x - x, height: keep.height },
    { x: right, y: keep.y, width: x + width - right, height: keep.height },
    ...props,
  ];
}
