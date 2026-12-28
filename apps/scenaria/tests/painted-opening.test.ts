import assert from 'node:assert/strict';
import test from 'node:test';
import { checkGridFit } from '../../../libs/scenaria/scene/fit-grid.ts';
import { assembleLayers } from '../../../libs/scenaria/splits/stages.ts';
import { bars, box, carved, count, fixture, rectangle, rounded, size, type Edge } from './painted-opening-fixture.ts';

const cases: ReadonlyArray<[string, Edge, boolean, boolean]> = [
  ['plain lip', rectangle, true, false],
  ['carved lip', carved, true, false],
  ['paired lines', rectangle, true, false],
  ['shadow', rectangle, true, false],
  ['round corners', rounded, true, false],
  ['clear dividers', bars, true, false],
  ['faint dividers', rectangle, true, false],
  ['lip in the background', rectangle, false, false],
  ['already correct', rectangle, true, true],
];

for (const [look, edge, hasFrame, alreadyFits] of cases) {
  void test(`new splits follow the painted edge of ${look}`, () => {
    const { concept, state } = fixture(edge, look, hasFrame, alreadyFits);
    const { input, layers } = assembleLayers(state, concept, size);
    let lip = 0, gap = 0;
    for (let i = 0; i < count; i++) {
      const x = i % size.width, y = Math.floor(i / size.width);
      const neighbors = [edge(x - 1, y), edge(x + 1, y), edge(x, y - 1), edge(x, y + 1)];
      const open = input.reelMask.pixels[i]! >= 128 && layers.frame?.[4 * i + 3] !== 255;
      if (open && !edge(x, y) && !neighbors.some(Boolean)) lip++;
      if (!open && edge(x, y) && neighbors.every(Boolean)) gap++;
    }
    assert.deepEqual({ lip, gap }, { lip: 0, gap: 0 });
    if (hasFrame) assert.equal(layers.frame?.[(68 * size.width + 27) * 4 + 3], 255);
    if (alreadyFits) assert.deepEqual(input.reelMask.pixels, state.reel);
  });
}

void test('new splits move symbols clear of a notch that the stored-scene check accepts', () => {
  const mask = Uint8Array.from({ length: count }, (_, i) => {
    const x = i % size.width, y = Math.floor(i / size.width);
    return box(x, y) && !(x < 75 && y < 47) ? 255 : 0;
  });
  const grid = { opening: { x: 30, y: 28, width: 244, height: 168 }, columns: 5, rows: 3,
    symbols: Array<string>(15).fill('sun') };
  assert.deepEqual(checkGridFit(grid, size, mask), { kind: 'fits' });
  const fit = checkGridFit(grid, size, mask, true);
  assert.equal(fit.kind, 'misfit');
  assert.ok(fit.opening && fit.opening.y >= 37);
});

void test('an indistinguishable lip leaves the given opening with a warning', () => {
  const { concept, state } = fixture(rectangle, 'low contrast', true, false);
  const { input, uncertain } = assembleLayers(state, concept, size);
  assert.ok(uncertain);
  assert.deepEqual(input.reelMask.pixels, state.reel);
});

void test('a deep notch at the outer edge cannot take away more than twelve percent', () => {
  const edge: Edge = (x, y) => box(x, y) && !(x >= 90 && x < 210 && y < 95);
  const { concept, state } = fixture(edge, 'carved lip', true, false);
  const { input, uncertain } = assembleLayers(state, concept, size);
  assert.ok(uncertain);
  assert.deepEqual(input.reelMask.pixels, state.reel);
});

void test('a detached patch of board color cannot show symbols away from every reel', () => {
  const { concept, state } = fixture(rectangle, 'plain lip', true, false);
  for (let y = 10; y < 20; y++) for (let x = 12; x < 21; x++) {
    const i = y * size.width + x;
    state.reel[i] = 255;
    concept.set([70, 56, 50, 255], i * 4);
  }
  const { input, uncertain } = assembleLayers(state, concept, size);
  assert.equal(uncertain, false);
  assert.equal(input.reelMask.pixels[14 * size.width + 17], 0);
  assert.equal(input.reelMask.pixels[100 * size.width + 150], 255);
});
