import assert from 'node:assert/strict';
import test from 'node:test';
import type { Grid } from '../../../libs/scenaria/contracts/index.ts';
import { checkGridFit, fitGrid, restingSymbolBoxes } from '../../../libs/scenaria/scene/fit-grid.ts';
import { checkReels } from '../../../libs/scenaria/scene/reels.ts';
import { measureRestingSymbols } from '../../../libs/scenaria/reel-art/opening-measures.ts';

const size = { width: 310, height: 164 };
const opening = { x: 30, y: 20, width: 242, height: 120 };
const grid: Grid = { opening, columns: 5, rows: 3, symbols: Array<string>(15).fill('sun'), maskId: 'reels' };
const mask = (centers: number[]) => Uint8Array.from({ length: size.width * size.height }, (_, i) => {
  const x = i % size.width, y = Math.floor(i / size.width);
  return y >= 20 && y < 140 && centers.some(center => x >= center - 23 && x < center + 23) ? 255 : 0;
});

void test('new splits center an already passing placement on the strips', () => {
  const m = mask([53, 103, 153, 203, 253]);
  const passing = { ...grid, opening: { ...opening, x: 28, width: 250 } };
  assert.deepEqual(checkGridFit(passing, size, m), { kind: 'fits' });
  const result = checkGridFit(passing, size, m, true);
  assert.deepEqual(result, { kind: 'fits' });
  const offCenter = { ...grid, opening: { ...opening, x: 27, width: 250 } };
  assert.deepEqual(measureRestingSymbols(size, m, restingSymbolBoxes(offCenter)), []);
  assert.deepEqual(checkGridFit(offCenter, size, m, true), { kind: 'misfit', opening: passing.opening });
  assert.deepEqual(checkGridFit(offCenter, size, m), { kind: 'fits' });
  assert.deepEqual(offCenter.opening, { ...opening, x: 27, width: 250 });
  for (const offset of [0, .5]) assert.equal(checkReels({ grid: passing, size, mask: m, offset }).passes, true);
});

void test('plain, uneven, and missing-strip masks retain the existing box fit', () => {
  const plain = Uint8Array.from({ length: size.width * size.height }, (_, i) => {
    return i % size.width >= 30 && i % size.width < 272 && Math.floor(i / size.width) >= 20 && Math.floor(i / size.width) < 140 ? 255 : 0;
  });
  assert.deepEqual(checkGridFit(grid, size, plain, true), { kind: 'fits' });
  for (const m of [mask([53, 103, 160, 210, 260]), mask([53, 103, 203, 253])]) {
    assert.deepEqual(checkGridFit(grid, size, m, true), { kind: 'misfit', opening: null });
  }
  assert.deepEqual(fitGrid(plain, size, grid).opening, opening);
});

void test('vertical repair centers a carved group of strips in one fit', () => {
  const size = { width: 304, height: 224 };
  const mask = Uint8Array.from({ length: size.width * size.height }, (_, i) => {
    const x = i % size.width, y = Math.floor(i / size.width);
    const bar = [79, 128, 177, 226].some(center => Math.abs(x - center) <= 2);
    const crest = y < 40 && Math.abs(x - 150) < 43 - 3 * (y - 28);
    return x >= 30 && x < 274 && y >= 28 && y < 196 && !bar && !crest ? 255 : 0;
  });
  const proposed = { ...grid, opening: { x: 30, y: 28, width: 244, height: 168 } };
  const opening = { x: 29, y: 35, width: 247, height: 161 };
  assert.deepEqual(checkGridFit(proposed, size, mask, true), { kind: 'misfit', opening });
  const fitted = { ...proposed, opening };
  assert.deepEqual(checkGridFit(fitted, size, mask, true), { kind: 'fits' });
  assert.equal(checkReels({ grid: fitted, size, mask, offset: .5 }).passes, true);
});

for (const halfWidth of [53, 55]) {
  void test('repairs vertical crest at fixed strip centers, half-width ' + halfWidth, () => {
    const size = { width: 1152, height: 672 };
    const centers = [330, 450, 570, 690, 810];
    const mask = Uint8Array.from({ length: size.width * size.height }, (_, i) => {
      const x = i % size.width, y = Math.floor(i / size.width);
      return y >= 120 && y < 520 && centers.some(center =>
        Math.abs(x + .5 - center) < halfWidth && (center !== 450 || y >= 145)) ? 255 : 0;
    });
    const proposed = { ...grid, opening: { x: 300, y: 120, width: 550, height: 400 } };
    const result = checkGridFit(proposed, size, mask, true);
    assert.equal(result.kind, 'misfit');
    assert.ok(result.opening);
    const fitted = { ...proposed, opening: result.opening };
    assert.equal(fitted.opening.x, 270);
    assert.equal(fitted.opening.width, 600);
    assert.ok(fitted.opening.y > 120);
    assert.equal(fitted.opening.y + fitted.opening.height, 520);
    assert.deepEqual(measureRestingSymbols(size, mask, restingSymbolBoxes(fitted)), []);
    for (const offset of [0, .5]) {
      const report = checkReels({ grid: fitted, size, mask, offset });
      assert.ok(report.fits && report.passes);
    }
    assert.deepEqual(checkGridFit(fitted, size, mask, true), { kind: 'fits' });
  });
}
