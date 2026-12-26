import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import sharp from 'sharp';
import { conceptView } from '../../../libs/scenaria/renderer/views.ts';
import {
  checkReels, composite, drawScene, gridSprites, initializeScene, provisionalSymbols, reelLength, type Sprite,
} from '../../../libs/scenaria/scene/index.ts';
import { approval, scene, syntheticImages } from '../../../libs/scenaria/testing/index.ts';
import { slotImages, slotMask, slotPictures, slotScene, slotSize, type SlotEdge } from './slot-fixture.ts';

const size = { width: 60, height: 100 };
// Two reels of three 20 × 20 cells. The mask covers whole rows from top to bottom.
const grid = { opening: { x: 10, y: 20, width: 40, height: 60 }, columns: 2, rows: 3,
  symbols: ['sun', 'moon', 'star', 'sun', 'moon', 'star'], maskId: 'mask' };
function rows(top: number, bottom: number) {
  const mask = new Uint8Array(size.width * size.height);
  mask.fill(255, top * size.width, bottom * size.width);
  return mask;
}
const reelSprites = (sprites: Sprite[]) => sprites.filter(sprite => sprite.kind === 'reels');

test('existing scenes keep their pictures from before reel masks, pixel for pixel', async () => {
  const flat = scene();
  const moved = scene(true);
  moved.layouts.landscape.safeArea = { x: 10, y: 5, width: 300, height: 170 };
  Object.assign(moved.layouts.landscape.placements.reels!, {
    position: { x: 14, y: 6 }, rotation: 0.2, scaleX: 0.9, scaleY: 1.1, opacity: 0.6 });
  Object.assign(moved.layouts.landscape.placements.pair!, { position: { x: 20, y: 10 }, rotation: 0.1 });
  for (const [name, doc] of Object.entries({ flat, moved })) {
    const { data } = await sharp('tests/fixtures/reels/' + name + '.png').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const picture = composite(approval.source, drawScene(doc).sprites, syntheticImages());
    assert.ok(Buffer.from(picture).equals(data), name + ' changed');
    assert.ok(reelSprites(drawScene(doc).sprites).every(sprite => !sprite.clip && !sprite.extra));
  }
  const review = conceptView(approval.conceptId, approval.source, approval.grid);
  assert.equal(createHash('sha256').update(composite(review.size, review.sprites, syntheticImages())).digest('hex'),
    'e0a594e62f475d0ab0abf74e7f25616770f2deeb9f66aae981e68bb1e0441c85');
});

test('a reel is a loop: its cells, then symbols in the provisional order', () => {
  const symbol = (offset: number, slot: number) => {
    const y = 20 + 20 * slot;
    return gridSprites(grid, size, 'reels', offset).find(sprite => sprite.transform.tx === 10 && sprite.transform.ty === y)?.imageId;
  };
  // The first reel holds sun, star, moon. Moving it one cell brings the previous symbol of the loop down.
  assert.deepEqual([0, 1, 2, 3].map(slot => symbol(0, slot)), ['sun', 'star', 'moon', 'star']);
  const length = reelLength(grid);
  const loop = Array.from({ length }, (_, offset) => symbol(-offset, 0)!);
  assert.deepEqual(loop.slice(0, 3), ['sun', 'star', 'moon']);
  for (let i = 3; i < length; i++) {
    assert.equal(loop[i], provisionalSymbols[(provisionalSymbols.indexOf(loop[i - 1]!) + 1) % provisionalSymbols.length]);
  }
  assert.equal(symbol(0, -1), loop.at(-1));
  assert.deepEqual(gridSprites(grid, size, 'reels', length), gridSprites(grid, size, 'reels'));
  assert.deepEqual(gridSprites(grid, size, 'reels').slice(0, 6).map(sprite => sprite.imageId), grid.symbols);
});

test('a scene without a reel mask spins inside its opening and moves with its reels', () => {
  const doc = scene();
  Object.assign(doc.layouts.landscape.placements.reels!, { position: { x: 5, y: -4 }, scaleY: 0.9 });
  const reels = (offset: number) => composite(approval.source, reelSprites(drawScene(doc, offset).sprites), new Map());
  const still = reels(0);
  const moving = reels(0.5);
  assert.notDeepEqual(moving, still);
  let above = 0;
  for (let y = 0; y < 180; y++) {
    for (let x = 0; x < 320; x++) {
      const shown = moving[(y * 320 + x) * 4 + 3]!;
      const inside = x >= 65 && x < 265 && y + 0.5 >= 23 && y + 0.5 < 131;
      if (!inside) assert.equal(shown, 0, `${x},${y} is outside the opening`);
      // At half a cell, only a symbol added above the grid can show in the first half cell.
      else if (shown && y < 23 + 18) above++;
    }
  }
  assert.ok(above > 0);
});

for (const kind of ['curved', 'ornate'] as SlotEdge[]) {
  test(`a ${kind} frame's inner edge alone cuts the symbols at every tenth of a cell`, async () => {
    const mask = await slotMask(kind);
    const { grid } = slotScene();
    for (let tenth = 0; tenth < 10; tenth++) {
      const result = checkReels({ grid, size: slotSize, mask, offset: tenth / 10 });
      const { empty, ...rest } = result;
      assert.deepEqual(rest, { uncovered: 0, outside: 0, missing: [], beyond: [], hidden: [], passes: true, fits: true }, tenth + '/10');
      // At rest, a partial symbol shows at both ends of every reel.
      if (!tenth) assert.deepEqual(empty, []);
    }
  });

  test(`the worker draws a ${kind} slot screen with its symbols inside the mask only`, async () => {
    const pictures = await slotPictures(kind);
    const images = slotImages(pictures);
    const doc = slotScene();
    const hidden = structuredClone(doc);
    hidden.layouts.landscape.placements.reels!.visible = false;
    const without = composite(slotSize, drawScene(hidden).sprites, images);
    for (const offset of [0, 0.5]) {
      const picture = composite(slotSize, drawScene(doc, offset).sprites, images);
      let past = 0;
      for (let i = 0; i < pictures.mask.length; i++) {
        if (picture.subarray(i * 4, i * 4 + 4).every((value, c) => value === without[i * 4 + c])) continue;
        assert.ok(pictures.mask[i], 'a symbol shows outside the mask');
        const y = Math.floor(i / slotSize.width);
        if (y < doc.grid.opening.y || y >= doc.grid.opening.y + doc.grid.opening.height) past++;
      }
      assert.ok(past > 500, 'symbols reach past the grid to the frame');
    }
  });
}

test('the check fails a rectangle that stops short of the mask', () => {
  const mask = rows(8, 90);
  assert.equal(checkReels({ grid, size, mask }).passes, true);
  const { opening: { x, y, width, height } } = grid;
  const clip = { size: { width, height }, transform: { a: 1, b: 0, c: 0, d: 1, tx: x, ty: y } };
  const short = gridSprites(grid, size, 'reels').map(sprite => ({ ...sprite, clip }));
  const result = checkReels({ grid, size, mask, sprites: short });
  assert.equal(result.uncovered, 40 * (12 + 10));
  assert.equal(result.passes, false);
  assert.deepEqual(result.missing, [0, 1].flatMap(reel => [{ reel, side: 'above' }, { reel, side: 'below' }]));
});

test('the check fails symbols outside the mask', () => {
  const loose = gridSprites(grid, size, 'reels').map(sprite => {
    delete sprite.clip;
    return sprite;
  });
  const mask = rows(20, 80);
  const result = checkReels({ grid, size, mask, sprites: loose });
  const symbols = composite(size, loose, new Map());
  const leaked = mask.reduce((count, value, i) => count + (value || !symbols[i * 4 + 3] ? 0 : 1), 0);
  assert.ok(leaked > 300);
  assert.equal(result.outside, leaked);
  assert.equal(result.passes, false);
});

test('empty space around a symbol outside the mask is not a leak', () => {
  // A sun's artwork stays 3 px clear of its 32 px cell on every side.
  const size = { width: 32, height: 32 };
  const one = { opening: { x: 0, y: 0, ...size }, columns: 1, rows: 1, symbols: ['sun'], maskId: 'mask' };
  const mask = new Uint8Array(32 * 32);
  for (let y = 2; y < 30; y++) mask.fill(255, y * 32 + 2, y * 32 + 30);
  const loose = gridSprites(one, size, 'reels').map(sprite => {
    delete sprite.clip;
    return sprite;
  });
  const clipped = composite(size, gridSprites(one, size, 'reels'), new Map([['mask', new Uint8Array(mask.length * 4)
    .map((_, i) => i % 4 === 3 ? 255 : mask[i >> 2]!)]]));
  assert.deepEqual(composite(size, loose, new Map()), clipped);
  const result = checkReels({ grid: one, size, mask, sprites: loose });
  assert.equal(result.outside, 0);
  assert.equal(result.passes, true);
});

test('a soft edge lets through no more of a symbol than its coverage', () => {
  const mask = rows(8, 92);
  mask.fill(128, 14 * size.width, 15 * size.width);
  assert.equal(checkReels({ grid, size, mask }).outside, 0);
  const picture = { ...grid, maskId: 'hard' };
  const clip = { size: { width: 60, height: 84 }, transform: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 8 } };
  const hard = gridSprites(picture, size, 'reels').map(sprite => ({ ...sprite, clip }));
  assert.ok(checkReels({ grid, size, mask, sprites: hard }).outside > 0);
});

test('a reel fails when its symbol past the grid is not drawn, and only reports empty space', () => {
  // Tiles reach the mask in both drawings. Only the second leaves out the partial symbols.
  const mask = rows(8, 90);
  const drawn = gridSprites(grid, size, 'reels');
  const blank = drawn.map(sprite => sprite.extra ? { ...sprite, opacity: 0 } : sprite);
  assert.deepEqual(checkReels({ grid, size, mask, sprites: drawn }).missing, []);
  const result = checkReels({ grid, size, mask, sprites: blank });
  assert.equal(result.uncovered, 0);
  assert.equal(result.missing.length, 4);
  assert.equal(result.passes, false);
  // One pixel past the grid shows only the space between two symbols.
  const thin = checkReels({ grid, size, mask: rows(19, 81) });
  assert.deepEqual(thin.empty, [0, 1].flatMap(reel => [{ reel, side: 'above' }, { reel, side: 'below' }]));
  assert.deepEqual(thin.missing, []);
  assert.equal(thin.passes, true);
  assert.deepEqual(checkReels({ grid, size, mask: rows(20, 80) }).empty, []);
});

test('a grid placement with a cell mostly outside the mask does not fit', () => {
  const columns = (from: number, to: number) => {
    const mask = new Uint8Array(size.width * size.height);
    for (let y = 20; y < 80; y++) mask.fill(255, y * size.width + from, y * size.width + to);
    return checkReels({ grid, size, mask });
  };
  assert.deepEqual(columns(10, 50).hidden, []);
  const shifted = columns(30, 60);
  assert.deepEqual(shifted.hidden, [0, 1, 2].map(row => ({ reel: 0, row })));
  assert.equal(shifted.fits, false);
  assert.equal(shifted.passes, true);
  // Exactly half of a cell still fits.
  assert.deepEqual(columns(20, 50).hidden, []);
  assert.deepEqual(columns(21, 50).hidden, [0, 1, 2].map(row => ({ reel: 0, row })));
  // An empty mask, or one beside the grid, hides every cell.
  const everyCell = [0, 1, 2].flatMap(row => [{ reel: 0, row }, { reel: 1, row }]);
  assert.deepEqual(checkReels({ grid, size, mask: new Uint8Array(size.width * size.height) }).hidden, everyCell);
  const beside = columns(50, 60);
  assert.deepEqual(beside.hidden, everyCell);
  assert.equal(beside.fits, false);
  // The flag describes the grid at rest, whatever the spin shows.
  assert.deepEqual(checkReels({ grid, size, mask: rows(45, 80), offset: 0.5 }).hidden,
    [{ reel: 0, row: 0 }, { reel: 1, row: 0 }]);
});

test('three quarters of a symbol past the grid passes mid-spin, which one extra symbol could not cover', () => {
  const mask = rows(5, 95);
  for (const offset of [0, 0.5]) assert.equal(checkReels({ grid, size, mask, offset }).passes, true);
  assert.equal(checkReels({ grid, size, mask, offset: 0.5 }).fits, true);
  // Half a cell down, a single symbol above each reel starts at y 10 and leaves the mask's first 5 rows empty.
  const single = gridSprites(grid, size, 'reels', 0.5).filter(({ transform: { ty } }) => ty >= 0);
  assert.equal(checkReels({ grid, size, mask, offset: 0.5, sprites: single }).uncovered, 40 * 5);
});

test('a mask a whole symbol past the grid is flagged on the reels it affects', () => {
  assert.deepEqual(checkReels({ grid, size, mask: rows(1, 80) }).beyond, []);
  const whole = checkReels({ grid, size, mask: rows(0, 80) });
  assert.deepEqual(whole.beyond, [{ reel: 0, side: 'above' }, { reel: 1, side: 'above' }]);
  assert.equal(whole.fits, false);
  assert.equal(whole.passes, true);
  const mask = rows(20, 80);
  for (let y = 80; y < 100; y++) mask[y * size.width + 45] = 255;
  assert.deepEqual(checkReels({ grid, size, mask }).beyond, [{ reel: 1, side: 'below' }]);
});

test('a mask a whole reel past the side of the grid is flagged on the outer reel', () => {
  // Two reels of 15 px with 15 px free on each side of them.
  const narrow = { ...grid, opening: { x: 15, y: 20, width: 30, height: 60 } };
  const check = (from: number, to: number) => {
    const mask = new Uint8Array(size.width * size.height);
    for (let y = 20; y < 80; y++) mask.fill(255, y * size.width + from, y * size.width + to);
    return checkReels({ grid: narrow, size, mask });
  };
  const margins = check(1, 59);
  assert.deepEqual(margins.beyond, []);
  assert.equal(margins.fits, true);
  const whole = check(0, 60);
  assert.deepEqual(whole.beyond, [{ reel: 0, side: 'left' }, { reel: 1, side: 'right' }]);
  assert.equal(whole.fits, false);
  assert.equal(whole.passes, true);
});

test('the check rejects a mask that is not one value for each pixel', () => {
  assert.throws(() => checkReels({ grid, size, mask: new Uint8Array(4) }), /mask/i);
  assert.throws(() => composite(size, gridSprites(grid, size, 'reels'), new Map()), /mask/);
});

test('a build can add a reel mask to the approved grid but not move it', () => {
  const document = scene();
  const { projectId, sceneId, approvalId, planRevision } = approval;
  const start = (grid: typeof document.grid) => initializeScene({ projectId, sceneId, state: 'unbuilt' }, approval,
    { type: 'InitializeScene', commandId: 'build', approvalId, planRevision, document: { ...document, grid } },
    { actor: 'director', revisionId: 'first' });
  assert.equal(start({ ...document.grid, maskId: 'mask' }).scene.grid.maskId, 'mask');
  assert.equal('maskId' in start(document.grid).scene.grid, false);
  assert.throws(() => start({ ...document.grid, maskId: 'mask', opening: { ...document.grid.opening, x: 61 } }), /approval/);
});

test('concept review draws the same clipped reels when a grid has a mask', () => {
  const masked = { ...approval.grid, maskId: 'mask' };
  const doc = scene();
  doc.grid = masked;
  const review = conceptView(approval.conceptId, approval.source, masked);
  assert.deepEqual(review.sprites.slice(1), reelSprites(drawScene(doc).sprites));
  // The painted symbols under a partial symbol are covered too.
  assert.deepEqual(review.cover, { x: 0, y: 0, ...approval.source });
});
