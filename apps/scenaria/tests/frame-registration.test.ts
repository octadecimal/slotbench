import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { registerFrame } from '../../../libs/scenaria/provider/frame-registration.ts';
import { cover, paintFrame } from './frame-fixture.ts';
import { scoreFrame } from './frame-scoring.ts';

const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

function register(change?: (coverage: Uint8Array, width: number) => void) {
  const { rgba, coverage, render, crop, opening } = paintFrame();
  change?.(coverage, render.width);
  return { ...registerFrame(rgba, coverage, render, crop, opening), rgba, render, crop, opening };
}

test('registration output is unchanged by reporting its mapping', () => {
  // Hashes of the output before registration returned a mapping.
  const clean = register();
  assert.equal(digest(clean.unmasked), '5222c9ea71dd1c24c5d64b7f2e46f84fca525bacb030d1fed48ca3858dc343b6');
  assert.equal(digest(clean.alpha), '678386e7c7aad92abdc5c91a97f4bd45f02f70722b0c207dcda0b1e36061344b');
  const paneled = register((coverage, width) => cover(coverage, width, { left: 72, top: 62, right: 312, bottom: 74 }, 255));
  assert.equal(digest(paneled.unmasked), '9ddbd9ba701a2651a363b6e7b2af3fc862293901e1bc3ed365fdea421f02ae25');
  assert.equal(digest(paneled.alpha), '47c24337565dcf522ee2b8cd694d313633a73334dc41fdf4b63ee4ec7015f368');
});

test('the reported mapping locates every output pixel in the painting', () => {
  const { unmasked, columns, rows, rgba, render, crop } = register();
  assert.equal(columns.length, crop.width);
  assert.equal(rows.length, crop.height);
  for (let row = 0; row < crop.height; row += 7) for (let col = 0; col < crop.width; col += 7) {
    const x = Math.max(0, columns[col]!), y = Math.max(0, rows[row]!);
    const left = Math.floor(x), top = Math.floor(y);
    const right = Math.min(render.width - 1, left + 1), bottom = Math.min(render.height - 1, top + 1);
    const at = (px: number, py: number) => rgba[(py * render.width + px) * 4]!;
    const expected = (at(left, top) * (1 - x + left) + at(right, top) * (x - left)) * (1 - y + top)
      + (at(left, bottom) * (1 - x + left) + at(right, bottom) * (x - left)) * (y - top);
    assert.ok(Math.abs(unmasked[(row * crop.width + col) * 4]! - expected) <= 0.51);
  }
});

type Segment = (coverage: Uint8Array, width: number) => void;
const white = { rail: [246, 246, 244], backdrop: [250, 250, 250], shadow: 0.1 } as const;

/** Faults the marks find in today's cutout, after the app's opening is cleared. */
function faults(segment?: Segment, look: Parameters<typeof paintFrame>[0] = {}) {
  const { rgba, coverage, render, crop, opening, marks } = paintFrame(look);
  segment?.(coverage, render.width);
  const { alpha, columns, rows } = registerFrame(rgba, coverage, render, crop, opening);
  const left = opening.x - crop.x, top = opening.y - crop.y;
  for (let y = top; y < top + opening.height; y++) {
    alpha.fill(0, y * crop.width + left, y * crop.width + left + opening.width);
  }
  return scoreFrame(marks, { alpha, crop, opening, columns, rows })
    .map(({ kind, side }) => side ? `${kind} ${side}` : kind);
}

test('marks on the painting follow registration into the scene', () => {
  assert.deepEqual(faults(), []);
  assert.deepEqual(faults(undefined, white), []);
});

test('segmentation mistakes are scored on the registered frame', () => {
  const shadow: Segment = (coverage, width) => cover(coverage, width, { left: 60, top: 226, right: 320, bottom: 234 }, 255);
  const patch: Segment = (coverage, width) => cover(coverage, width, { left: 150, top: 62, right: 190, bottom: 74 }, 255);
  const gap: Segment = (coverage, width) => cover(coverage, width, { left: 140, top: 194, right: 240, bottom: 226 }, 0);
  const rail: Segment = (coverage, width) => cover(coverage, width, { left: 72, top: 194, right: 312, bottom: 226 }, 0);
  assert.deepEqual(faults(shadow), ['extends-outside']);
  assert.deepEqual(faults(patch), ['starts-early top']);
  assert.ok(faults(gap).includes('missing bottom'));
  assert.throws(() => faults(rail), /no measurable four-sided opening/);
  // A white frame on white fails for the same mistakes, because the score reads marks and not color.
  assert.deepEqual(faults(patch, white), ['starts-early top']);
  assert.ok(faults(gap, white).includes('missing bottom'));
});
