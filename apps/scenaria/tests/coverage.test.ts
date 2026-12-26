import assert from 'node:assert/strict';
import test from 'node:test';
import { clipCoverage, coveragePicture, ReelMaskError, type Clip, type Matrix } from '../../../libs/scenaria/scene/index.ts';

const size = { width: 96, height: 60 };
const pose = (rotation: number, scaleX: number, scaleY: number, tx: number, ty: number): Matrix => ({
  a: Math.cos(rotation) * scaleX, b: Math.sin(rotation) * scaleX,
  c: -Math.sin(rotation) * scaleY, d: Math.cos(rotation) * scaleY, tx, ty,
});
// Every gray level, in an uneven shape that leaves the edges of the picture black.
const mask = new Uint8Array(size.width * size.height * 4);
for (let y = 0; y < size.height; y++) for (let x = 0; x < size.width; x++) {
  const inside = x >= 11 && x < 83 && y >= 7 && y < 49 && (x + y) % 17 !== 0;
  const value = inside ? (y * 72 + x) % 256 : 0;
  mask.set([value, value, value, 255], (y * size.width + x) * 4);
}

/** The worker's coverage, read one pixel center at a time. */
function expected(clip: Clip, images: ReadonlyMap<string, Uint8Array>) {
  const at = clipCoverage(clip, images);
  return Uint8Array.from({ length: size.width * size.height * 4 }, (_, i) => i % 4 === 3 ? 255
    : Math.round(at({ x: (i >> 2) % size.width + 0.5, y: Math.floor((i >> 2) / size.width) + 0.5 }) * 255));
}

const poses: [string, Matrix][] = [
  ['at rest', pose(0, 1, 1, 0, 0)],
  ['moved by whole pixels', pose(0, 1, 1, 13, -9)],
  ['moved by half a pixel', pose(0, 1, 1, 0.5, -0.5)],
  ['partly off the picture', pose(0, 1, 1, -61.3, 40.7)],
  ['wholly off the picture', pose(0, 1, 1, 400, -300)],
  ['scaled up', pose(0, 1.7, 2.3, -20, -31)],
  ['scaled down', pose(0, 0.31, 0.12, 30, 20)],
  ['rotated', pose(0.4, 1, 1, 12, -14)],
  ['turned a quarter', pose(Math.PI / 2, 1, 1, 80, 0)],
  ['flipped across', pose(0, -1, 1, 96, 0)],
  ['flipped down', pose(0, 1, -1, 0, 60)],
  ['skewed by a scaled parent', { a: 0.9, b: 0.3, c: -0.7, d: 1.1, tx: 21.7, ty: 3.2 }],
];
// A fixed sequence of poses no one would think to list.
let seed = 7;
const random = (from: number, to: number) => {
  seed = Math.imul(seed, 48271) >>> 0;
  return from + seed / 2 ** 32 * (to - from);
};
for (let i = 0; i < 60; i++) {
  const flip = i % 3 ? 1 : -1;
  poses.push([`random ${i}`, pose(i % 2 ? random(-4, 4) : 0, flip * random(0.05, 3), random(0.05, 3), random(-60, 120), random(-40, 80))]);
}

test("the renderer's coverage is the worker's, byte for byte, wherever the reels are", () => {
  // An odd offset in memory, as a picture cut from a larger buffer can have.
  const shifted = new Uint8Array(mask.length + 1).subarray(1);
  shifted.set(mask);
  const images = new Map([['mask', mask], ['shifted', shifted], ['empty', mask.map((_, i) => i % 4 === 3 ? 255 : 0)]]);
  let shown = 0;
  for (const [name, transform] of poses) {
    for (const imageId of [undefined, 'mask', 'shifted', 'empty']) {
      const clip: Clip = { transform, size: imageId ? size : { width: 41.5, height: 23.25 }, ...(imageId && { imageId }) };
      const picture = coveragePicture(clip, size, images);
      assert.ok(Buffer.from(picture).equals(expected(clip, images)), `${name}, ${imageId ?? 'no mask'}`);
      if (picture.some((value, i) => i % 4 !== 3 && value)) shown++;
    }
  }
  assert.ok(shown > poses.length, `only ${shown} pictures show anything`);
});

test('the same picture read at another size keeps every pixel it shows', () => {
  const pixels = new Uint8Array(800).map((_, i) => i % 4 === 3 || i >> 2 === 35 ? 255 : 0);
  const images = new Map([['mask', pixels]]);
  for (const size of [{ width: 20, height: 10 }, { width: 10, height: 20 }]) {
    const clip = { transform: pose(0, 1, 1, 0, 0), size, imageId: 'mask' };
    const picture = coveragePicture(clip, size, images);
    const at = clipCoverage(clip, images);
    assert.equal(at({ x: 35 % size.width + 0.5, y: Math.floor(35 / size.width) + 0.5 }), 1);
    assert.deepEqual(picture, pixels, `${size.width} × ${size.height}`);
  }
});

test('coverage refuses a missing, misshapen or colored mask and a flat transform', () => {
  const at = (imageId: string, transform = pose(0, 1, 1, 0, 0)) => () => coveragePicture({ transform, size, imageId },
    size, new Map([['mask', mask], ['short', mask.subarray(4)], ['red', mask.map((v, i) => i % 4 ? v : 9)]]));
  assert.throws(at('absent'), RangeError);
  assert.throws(at('short'), RangeError);
  assert.throws(at('red'), ReelMaskError);
  assert.throws(at('mask', pose(0, 0, 1, 0, 0)), RangeError);
});
