import assert from 'node:assert/strict';
import { test } from 'node:test';
import { missingReelEdges } from '../../../libs/scenaria/concepts/reel-edge.ts';

const size = { width: 320, height: 240 };
const opening = { x: 60, y: 40, width: 200, height: 144 };
const grid = { columns: 5, rows: 3 };

function board(kind: 'panel' | 'rail' | 'ledge' | 'shore' | 'light', symbols = false) {
  const pixels = new Uint8Array(size.width * size.height * 4);
  for (let y = 0; y < size.height; y++) {
    for (let x = 0; x < size.width; x++) {
      const { x: left, y: top, width, height } = opening;
      const right = left + width, bottom = top + height;
      const across = x >= left && x < right;
      const inside = across && y >= top && y < bottom;
      const strip = across && y >= bottom && y < bottom + 6;
      const upright = y >= top && y < bottom && (x >= left - 6 && x < left || x >= right && x < right + 6);
      const topRail = across && y >= top - 6 && y < top;
      const mark = symbols && inside && (x - left) % 40 >= 9 && (x - left) % 40 <= 30
        && (y - top) % 48 >= 8 && (y - top) % 48 <= 31;
      const light = kind === 'light' ? Math.max(0, Math.min(80, (bottom - y) * 1.5)) : y / 8;
      let value = 42 + light;
      if (mark || kind === 'panel' && inside || kind === 'rail' && (topRail || upright || strip)
        || (kind === 'ledge' || kind === 'light' || kind === 'shore') && (topRail || upright)
        || kind === 'ledge' && y >= bottom || kind === 'shore' && y >= bottom + 24) value += 75;
      const pixel = (y * size.width + x) * 4;
      pixels.fill(value, pixel, pixel + 3);
      pixels[pixel + 3] = 255;
    }
  }
  return pixels;
}

void test('a ledge, a rail or the board itself can bound the reels, with or without painted symbols', () => {
  for (const kind of ['panel', 'rail', 'ledge'] as const) {
    for (const symbols of [false, true]) {
      assert.deepEqual(missingReelEdges(board(kind, symbols), size, opening, grid), [], kind);
    }
  }
});

void test('a distant shore and soft light do not close an open bottom', () => {
  for (const kind of ['shore', 'light'] as const) {
    assert.deepEqual(missingReelEdges(board(kind), size, opening, grid), ['bottom'], kind);
  }
});
