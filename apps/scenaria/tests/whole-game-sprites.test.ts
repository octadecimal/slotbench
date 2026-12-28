import assert from 'node:assert/strict';
import test from 'node:test';
import { BuiltScene } from '../../../libs/scenaria/contracts/index.ts';
import { drawScene } from '../../../libs/scenaria/scene/drawing.ts';
import { layerScene, scene } from '../../../libs/scenaria/testing/index.ts';
import { BuiltScene as FrozenBuiltScene } from '../../../libs/shared/scene/test-support/frozen-schema.ts';
import { frozenDrawScene } from '../../../libs/shared/scene/test-support/frozen-drawing.ts';
import { harborScene } from '../studio/tours/saffron-quay.ts';
import { layeredSlot, layeredSlotPictures, slotScene } from './slot-fixture.ts';

async function loadGarden(): Promise<BuiltScene> {
  const prevDoc = globalThis.document;
  const prevImg = globalThis.ImageData;
  const ctx = {
    drawImage() {},
    clearRect() {},
    fillRect() {},
    putImageData() {},
    getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
  };
  const doc = {
    createElement: () => ({ width: 0, height: 0, getContext: () => ctx }),
  };
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true });
  Object.defineProperty(globalThis, 'ImageData', {
    value: class {
      data: Uint8ClampedArray;
      width: number;
      height: number;
      constructor(data: Uint8ClampedArray, width: number, height: number) {
        this.data = data;
        this.width = width;
        this.height = height;
      }
    },
    configurable: true,
  });
  try {
    const mod = await import('../studio/production/garden.ts');
    return mod.garden();
  } finally {
    if (prevDoc === undefined) {
      delete (globalThis as { document?: unknown }).document;
    } else {
      Object.defineProperty(globalThis, 'document', { value: prevDoc, configurable: true });
    }
    if (prevImg === undefined) {
      delete (globalThis as { ImageData?: unknown }).ImageData;
    } else {
      Object.defineProperty(globalThis, 'ImageData', { value: prevImg, configurable: true });
    }
  }
}

void test('every Scenaria made-up scene matches the frozen drawing at rest and between two cells', async () => {
  const ornate = await layeredSlotPictures('ornate', true);
  const curved = await layeredSlotPictures('curved', false);
  const scenes: BuiltScene[] = [
    scene(false),
    scene(true),
    layerScene({ frame: true, panel: true }),
    layerScene({ frame: false, panel: true }),
    layerScene({ frame: true, panel: false }),
    layerScene({ frame: false, panel: false }),
    harborScene(),
    slotScene(),
    layeredSlot(ornate).document,
    layeredSlot(curved).document,
    await loadGarden(),
  ];

  for (const doc of scenes) {
    for (const offset of [0, 0.35]) {
      const actual = drawScene(doc, offset);
      const expected = frozenDrawScene(FrozenBuiltScene.parse(doc), offset);
      assert.deepEqual(actual.sprites, expected.sprites);
      assert.equal(actual.smooth, false);
      if (doc.grid.maskId) {
        assert.ok(actual.sprites.some(s => s.kind === 'reels'));
      }
    }
  }
});
