import assert from 'node:assert/strict';
import test from 'node:test';
import { coversOpeningStart, findOpeningStart } from '../../../libs/scenaria/reel-art/opening-start.ts';
import { bars, box, fixture, rectangle, size } from './painted-opening-fixture.ts';

void test('the starting area excludes the frame even when the given mask covers it', () => {
  const { concept, state } = fixture(rectangle, 'plain lip', false, true);
  const given = state.reel.map((_, i) => box(i % size.width, Math.floor(i / size.width), -13) ? 255 : 0);
  const start = findOpeningStart(concept, given, size, 5);
  assert.ok(start);
  const { mask } = start;
  assert.equal(mask[16 * size.width + 150], 0);
  assert.equal(mask[100 * size.width + 150], 255);
  assert.deepEqual(start.box, { x: 30, y: 28, width: 244, height: 168 });
});

void test('an opening with no painted edge falls back', () => {
  const { concept, state } = fixture(rectangle, 'plain lip', false, true);
  concept.fill(100);
  assert.equal(findOpeningStart(concept, state.reel, size, 5), undefined);
});

void test('a correct accepted mask can meet its own rim at a painted edge', () => {
  const { concept, state } = fixture(rectangle, 'plain lip', false, true);
  const start = findOpeningStart(concept, state.reel, size, 5);
  assert.ok(start);
  assert.deepEqual(start.mask, state.reel);
});

void test('coverage uses the actual shape of an uneven board without filling outside it', () => {
  const { concept, state } = fixture((x, y) => rectangle(x, y) && y >= 28 + Math.floor(Math.abs(x - 151) / 8),
    'plain lip', false, false);
  const start = findOpeningStart(concept, state.reel, size, 5);
  assert.ok(start);
  assert.equal(start.mask[29 * size.width + 35], 0);
  assert.equal(coversOpeningStart(start.mask, start, size), true);
  assert.equal(coversOpeningStart(new Uint8Array(state.reel.length), start, size), false);
});

void test('clear dividers are excluded from the size comparison', () => {
  const { concept, state } = fixture(rectangle, 'plain lip', false, true);
  const start = findOpeningStart(concept, state.reel, size, 5);
  assert.ok(start);
  const strips = start.mask.map((value, i) => bars(i % size.width, Math.floor(i / size.width)) ? value : 0);
  assert.equal(coversOpeningStart(strips, start, size, 5), true);
  assert.equal(coversOpeningStart(strips, start, size), false);
});

void test('the guide allows at most eight pixels outward and does not limit the inward edge', () => {
  const { concept, state } = fixture(rectangle, 'plain lip', false, true);
  assert.ok(findOpeningStart(concept, state.reel, size, 5, { x: 38, y: 36, width: 228, height: 152 }));
  assert.equal(findOpeningStart(concept, state.reel, size, 5, { x: 39, y: 36, width: 227, height: 152 }), undefined);
  assert.ok(findOpeningStart(concept, state.reel, size, 5, { x: 15, y: 13, width: 274, height: 198 }));
});
