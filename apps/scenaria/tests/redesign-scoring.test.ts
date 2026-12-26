import assert from 'node:assert/strict';
import test from 'node:test';
import { scoreMask } from './redesign-scoring.ts';

function rectangle(w: number, h: number, dx = 0, dy = 0) {
  const width = 48, height = 64;
  const alpha = new Uint8Array(width * height).fill(127);
  for (let y = 4 + dy; y < 4 + dy + h; y++) {
    alpha.fill(128, y * width + 4 + dx, y * width + 4 + dx + w);
  }
  return { width, height, alpha };
}

test('prop shape and contact gates include the boundaries independently', () => {
  const prior = rectangle(20, 40);
  assert.deepEqual(scoreMask(prior, rectangle(18, 40), 'prop'), {
    rawIoU: .90, bottomDelta: 0, normalizedIoU: null, shapePass: true, contactPass: true, geometryPass: true,
  });
  assert.equal(scoreMask(prior, rectangle(17, 40), 'prop').shapePass, false);
  for (const direction of [-1, 1]) {
    const adjacent = scoreMask(prior, rectangle(20, 40 + direction * 2), 'prop');
    assert.equal(adjacent.bottomDelta, direction * 2);
    assert.equal(adjacent.geometryPass, true);
    const shifted = scoreMask(prior, rectangle(20, 40 + direction * 3), 'prop');
    assert.equal(shifted.bottomDelta, direction * 3);
    assert.equal(shifted.shapePass, true);
    assert.equal(shifted.contactPass, false);
    assert.equal(shifted.geometryPass, false);
  }
  const empty = scoreMask(prior, rectangle(0, 0), 'prop');
  assert.equal(empty.bottomDelta, null);
  assert.equal(empty.geometryPass, false);
});

test('figure geometry uses only centered and uniformly scaled overlap', () => {
  const prior = rectangle(20, 20);
  const smaller = scoreMask(prior, rectangle(10, 10, 30, 30), 'figure');
  assert.equal(smaller.rawIoU, 0);
  assert.equal(smaller.contactPass, false);
  assert.equal(smaller.normalizedIoU, 1);
  assert.equal(smaller.geometryPass, true);
  const stretched = scoreMask(rectangle(12, 25), rectangle(20, 25), 'figure');
  assert.equal(stretched.normalizedIoU, .6);
  assert.equal(stretched.geometryPass, false);
  const changed = rectangle(20, 20);
  for (let i = 0; i < 58; i++) changed.alpha[(5 + Math.floor(i / 10)) * changed.width + 5 + i % 10] = 127;
  const boundary = scoreMask(prior, changed, 'figure');
  assert.equal(boundary.normalizedIoU, .855);
  assert.equal(boundary.geometryPass, true);
  changed.alpha[15 * changed.width + 15] = 127;
  assert.equal(scoreMask(prior, changed, 'figure').geometryPass, false);
});
