import assert from 'node:assert/strict';
import test from 'node:test';
import type { FrameCutout } from './frame-scoring.ts';
import { scoreFrame, severeFaults } from './frame-scoring.ts';

const crop = { x: 0, y: 0, width: 300, height: 220 };
const opening = { x: 50, y: 40, width: 200, height: 140 };
// Rails run from 10 px inside each crop edge to 4 px outside the opening.
const rails = { left: 10, top: 10, right: 290, bottom: 210 };
const inside = { left: 46, top: 36, right: 254, bottom: 184 };

const contains = (box: typeof rails, x: number, y: number) =>
  x >= box.left && x < box.right && y >= box.top && y < box.bottom;

/** Marks and a cutout that follows them exactly, then an optional change to the cutout. */
function score(
  change?: (alpha: Uint8Array, fill: (box: typeof rails, value: number) => void) => void, hole = inside,
  { frame = rails, ornament }: { frame?: typeof rails; ornament?: typeof rails } = {},
) {
  const labels = new Uint8Array(crop.width * crop.height), alpha = new Uint8Array(labels.length);
  for (let i = 0; i < labels.length; i++) {
    const x = i % crop.width, y = Math.floor(i / crop.width);
    labels[i] = ornament && contains(ornament, x, y) ? 128 : contains(hole, x, y) ? 255 : contains(frame, x, y) ? 128 : 0;
    alpha[i] = labels[i] === 128 ? 255 : 0;
  }
  change?.(alpha, (box, value) => {
    for (let y = box.top; y < box.bottom; y++) alpha.fill(value, y * crop.width + box.left, y * crop.width + box.right);
  });
  for (let y = opening.y; y < opening.y + opening.height; y++) {
    alpha.fill(0, y * crop.width + opening.x, y * crop.width + opening.x + opening.width);
  }
  const cutout: FrameCutout = {
    alpha, crop, opening,
    columns: Float64Array.from({ length: crop.width }, (_, i) => i),
    rows: Float64Array.from({ length: crop.height }, (_, i) => i),
  };
  const marks = { width: crop.width, height: crop.height, labels };
  return {
    faults: scoreFrame(marks, cutout).map(({ kind, side }) => side ? `${kind} ${side}` : kind),
    severe: severeFaults(marks, cutout),
  };
}

test('a cutout that follows the marks has no faults', () => {
  assert.deepEqual(score(), { faults: [], severe: { missingRail: false, backdropBand: false } });
});

test('a rail outside its allowed gap is misplaced', () => {
  // The gap for this opening is 7 px, so 11 px is over the limit by more than 3 px.
  assert.deepEqual(score(undefined, { ...inside, top: 29 }).faults, ['placement top']);
  assert.deepEqual(score(undefined, { ...inside, top: 30 }).faults, []);
  assert.deepEqual(score(undefined, { ...inside, top: 44 }).faults, ['placement top']);
});

test('backdrop between the opening and a rail starts the artwork early', () => {
  const wide = { left: 41, top: 31, right: 259, bottom: 189 };
  const strip = { left: 100, top: 31, right: 109, bottom: 40 };
  assert.deepEqual(score((_, fill) => fill(strip, 255), wide).faults, ['starts-early top']);
  assert.deepEqual(score((_, fill) => fill({ ...strip, right: 104 }, 255), wide).faults, []);
  // Several short pieces along more than 2% of the side also count.
  assert.deepEqual(score((_, fill) => {
    for (let i = 0; i < 3; i++) fill({ ...strip, left: 80 + i * 20, right: 82 + i * 20 }, 255);
  }, wide).faults, ['starts-early top']);
});

test('a bitten inner edge starts the artwork late', () => {
  assert.deepEqual(score((_, fill) => fill({ left: 100, top: 30, right: 112, bottom: 36 }, 0)).faults,
    ['starts-late top', 'missing top']);
  assert.deepEqual(score((_, fill) => fill({ left: 100, top: 32, right: 112, bottom: 36 }, 0)).faults, []);
});

test('a missing or streaky rail is found on its side', () => {
  const gone = score((_, fill) => fill({ left: 60, top: 184, right: 240, bottom: 210 }, 0));
  assert.ok(gone.faults.includes('missing bottom'));
  assert.deepEqual(gone.severe, { missingRail: true, backdropBand: false });
  // A faint streak through an otherwise solid rail.
  const streaky = score((_, fill) => fill({ left: 60, top: 20, right: 240, bottom: 24 }, 150));
  assert.deepEqual(streaky, { faults: ['missing top'], severe: { missingRail: false, backdropBand: false } });
});

test('shadow outside a rail and a cut outer edge are found', () => {
  const shadow = score((_, fill) => fill({ left: 60, top: 210, right: 240, bottom: 219 }, 200));
  assert.deepEqual(shadow, { faults: ['extends-outside'], severe: { missingRail: false, backdropBand: true } });
  assert.deepEqual(score((_, fill) => fill({ left: 60, top: 210, right: 240, bottom: 213 }, 200)).faults, []);
  assert.deepEqual(score((_, fill) => fill({ left: 60, top: 206, right: 75, bottom: 210 }, 0)).faults, ['ends-short']);
});

test('the limits sit exactly where they were frozen', () => {
  const wide = { left: 41, top: 31, right: 259, bottom: 189 };
  // Run of 8 px on the rules without a share of the side: 8 px passes, 9 px fails.
  for (const [length, found] of [[8, false], [9, true]] as const) {
    const right = 60 + length;
    assert.equal(score((_, fill) => fill({ left: 60, top: 210, right, bottom: 219 }, 200)).faults.includes('extends-outside'), found);
    assert.equal(score((_, fill) => fill({ left: 60, top: 206, right, bottom: 210 }, 0)).faults.includes('ends-short'), found);
    assert.equal(score((_, fill) => fill({ left: 60, top: 16, right, bottom: 30 }, 0)).faults.includes('missing top'), found);
  }
  // Edge of 3 px plus one grid pixel on inner edges: 4 px passes, 5 px fails, both ways.
  assert.deepEqual(score((_, fill) => fill({ left: 100, top: 31, right: 109, bottom: 35 }, 255), wide).faults, []);
  assert.deepEqual(score((_, fill) => fill({ left: 100, top: 31, right: 109, bottom: 36 }, 255), wide).faults, ['starts-early top']);
  assert.deepEqual(score((_, fill) => fill({ left: 100, top: 31, right: 112, bottom: 36 }, 0)).faults, ['starts-late top']);
  // 2% of a 200 px side is 4 px: 4 px in short pieces pass, 5 px fail.
  const pieces = (widths: number[]) => score((_, fill) => {
    for (const [i, width] of widths.entries()) fill({ left: 80 + i * 20, top: 31, right: 80 + i * 20 + width, bottom: 40 }, 255);
  }, wide).faults;
  assert.deepEqual(pieces([2, 2]), []);
  assert.deepEqual(pieces([2, 2, 1]), ['starts-early top']);
  // 128 is visible and 192 is solid.
  assert.deepEqual(score((_, fill) => fill({ left: 60, top: 210, right: 240, bottom: 219 }, 127)).faults, []);
  assert.deepEqual(score((_, fill) => fill({ left: 60, top: 210, right: 240, bottom: 219 }, 128)).faults, ['extends-outside']);
  assert.deepEqual(score((_, fill) => fill({ left: 60, top: 20, right: 240, bottom: 24 }, 192)).faults, []);
  assert.deepEqual(score((_, fill) => fill({ left: 60, top: 20, right: 240, bottom: 24 }, 191)).faults, ['missing top']);
  // A rail must be solid over 90% of its depth: 36 of 40 px pass, 35 of 39 px fail.
  const gap = (left: number) => score((_, fill) => fill({ left: 20, top: 60, right: 24, bottom: 160 }, 0),
    inside, { frame: { ...rails, left } }).faults;
  assert.deepEqual(gap(0), []);
  assert.deepEqual(gap(1), ['missing left']);
});

test('an edge that starts early in one place and late in another shares one limit', () => {
  const wide = { left: 41, top: 31, right: 259, bottom: 189 };
  const both = (width: number) => score((_, fill) => {
    fill({ left: 100, top: 31, right: 100 + width, bottom: 40 }, 255);
    fill({ left: 150, top: 26, right: 150 + width, bottom: 31 }, 0);
  }, wide).faults;
  assert.deepEqual(both(2), []);
  // 3 px each way is 6 px of a 200 px side, over 2%, though neither is alone.
  assert.deepEqual(both(3), ['starts-early top', 'starts-late top']);
  // Where one kind is over the limit alone, only that kind is named.
  assert.deepEqual(score((_, fill) => {
    fill({ left: 100, top: 31, right: 109, bottom: 40 }, 255);
    fill({ left: 150, top: 26, right: 152, bottom: 31 }, 0);
  }, wide).faults, ['starts-early top']);
});

test('ornament that crosses into the opening is measured from the opening edge', () => {
  const ornament = { left: 120, top: 36, right: 150, bottom: 48 };
  assert.deepEqual(score(undefined, inside, { ornament }).faults, []);
  assert.deepEqual(score((_, fill) => fill({ left: 125, top: 30, right: 140, bottom: 40 }, 0), inside, { ornament }).faults,
    ['starts-late top', 'missing top']);
  // Beside the ornament the marked edge still counts.
  assert.deepEqual(score((_, fill) => fill({ left: 60, top: 30, right: 75, bottom: 36 }, 0), inside, { ornament }).faults,
    ['starts-late top', 'missing top']);
});

test('a rail that reaches the crop edge can still be cut short', () => {
  const frame = { left: 0, top: 0, right: 300, bottom: 220 };
  assert.deepEqual(score(undefined, inside, { frame }).faults, []);
  assert.deepEqual(score((_, fill) => fill({ left: 60, top: 0, right: 240, bottom: 5 }, 0), inside, { frame }).faults, ['ends-short']);
  assert.deepEqual(score((_, fill) => fill({ left: 60, top: 0, right: 240, bottom: 3 }, 0), inside, { frame }).faults, []);
  assert.deepEqual(score((_, fill) => fill({ left: 295, top: 60, right: 300, bottom: 160 }, 0), inside, { frame }).faults, ['ends-short']);
});

test('marks from another painting are refused', () => {
  const cutout = { alpha: new Uint8Array(4), crop, opening, columns: new Float64Array(2), rows: new Float64Array(2) };
  assert.throws(() => scoreFrame({ width: 2, height: 2, labels: new Uint8Array(4) }, cutout), RangeError);
});
