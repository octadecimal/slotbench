import assert from 'node:assert/strict';
import test from 'node:test';
import { BuiltScene } from '../../../libs/scenaria/contracts/index.ts';
import { Edit, applyEdit } from '../../../libs/scenaria/scene/commands.ts';
import { layerScene, scene } from '../../../libs/scenaria/testing/index.ts';
import { BuiltScene as FrozenBuiltScene } from '../../../libs/shared/scene/test-support/frozen-schema.ts';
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

void test('every Scenaria made-up scene parses identically to the frozen schema', async () => {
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
    const parsed = BuiltScene.parse(doc);
    const frozen = FrozenBuiltScene.parse(doc);
    assert.equal(JSON.stringify(parsed), JSON.stringify(frozen));
  }
});

void test('no edit command of today can add a new part', () => {
  const base = scene(true);
  const left = base.variants.find(v => v.assetId === 'left')!;
  const layers = layerScene({ frame: true, panel: true });
  const swap = layers.variants.map(v => ({ ...v }));

  type LegacyEditType = Exclude<
    Edit['type'],
    'SetPortraitLayout' | 'RemovePortraitLayout' | 'SetLook' | 'RemoveLook' | 'SetSymbols' | 'SetSymbolPicture' | 'SetReelWindows'
      | 'SetPiecePictures' | 'SetPieceEffects' | 'SetProp' | 'SetSceneLight' | 'SetLightShadows' | 'SetSceneGround'
      | 'SetSceneNight'
  >;
  const cases: Record<LegacyEditType, () => BuiltScene> = {
    MoveElement: () => applyEdit(base, {
      commandId: 'c1', expectedRevision: base.revisionId, target: 'left',
      edit: { type: 'MoveElement', position: { x: 10, y: 20 } },
    }, { actor: 'artist', revisionId: 'r-move' }).scene,
    SetGridOpening: () => applyEdit(layers, {
      commandId: 'c2', expectedRevision: layers.revisionId, target: 'reels',
      edit: { type: 'SetGridOpening', opening: { x: 80, y: 42, width: 150, height: 90 } },
    }, { actor: 'artist', revisionId: 'r-grid' }).scene,
    ResizeElement: () => applyEdit(base, {
      commandId: 'c3', expectedRevision: base.revisionId, target: 'left',
      edit: { type: 'ResizeElement', scaleX: 1.1, scaleY: 1.1 },
    }, { actor: 'artist', revisionId: 'r-resize' }).scene,
    SetVisibility: () => applyEdit(base, {
      commandId: 'c4', expectedRevision: base.revisionId, target: 'plate',
      edit: { type: 'SetVisibility', visible: false },
    }, { actor: 'artist', revisionId: 'r-vis' }).scene,
    ReorderElement: () => applyEdit(base, {
      commandId: 'c5', expectedRevision: base.revisionId, target: 'left',
      edit: { type: 'ReorderElement', siblings: ['right', 'left'] },
    }, { actor: 'artist', revisionId: 'r-reorder' }).scene,
    AdjustEffect: () => applyEdit(base, {
      commandId: 'c6', expectedRevision: base.revisionId, target: 'left-shadow',
      edit: { type: 'AdjustEffect', opacity: 0.5, tint: '#112233' },
    }, { actor: 'artist', revisionId: 'r-effect' }).scene,
    SetPivot: () => applyEdit(base, {
      commandId: 'c7', expectedRevision: base.revisionId, target: 'left',
      edit: { type: 'SetPivot', variantId: left.id, pivot: { x: 12, y: 34 } },
    }, { actor: 'artist', revisionId: 'r-pivot' }).scene,
    SelectVariant: () => applyEdit(base, {
      commandId: 'c8', expectedRevision: base.revisionId, target: 'left',
      edit: { type: 'SelectVariant', variantId: 'left-2', variant: { ...left, id: 'left-2' } },
    }, { actor: 'artist', revisionId: 'r-var' }).scene,
    SetLock: () => applyEdit(base, {
      commandId: 'c9', expectedRevision: base.revisionId, target: 'left',
      edit: { type: 'SetLock', lock: 'layout' },
    }, { actor: 'artist', revisionId: 'r-lock' }).scene,
    SwapSplit: () => applyEdit(layers, {
      commandId: 'c10', expectedRevision: layers.revisionId, target: 'reels',
      edit: {
        type: 'SwapSplit',
        maskId: layers.grid.maskId!,
        layers: {
          background: swap.find(v => v.assetId === 'scenery')!,
          frame: { variant: swap.find(v => v.assetId === 'frame')! },
          foreground: swap.find(v => v.assetId === 'foreground')!,
          panel: { variant: swap.find(v => v.assetId === 'panel')! },
        },
      },
    }, { actor: 'artist', revisionId: 'r-swap' }).scene,
  };

  assert.equal(Object.keys(cases).length, Edit.options.length - 14);
  for (const [name, run] of Object.entries(cases)) {
    const edited = run();
    assert.doesNotThrow(() => FrozenBuiltScene.parse(edited), `${name} must stay valid for frozen schema`);
  }

  for (const candidate of [
    { type: 'add-portrait', layout: base.layouts.landscape },
    { type: 'set-looks', looks: [] },
    { type: 'set-symbols', symbols: [] },
    { type: 'set-symbol-scale', symbolScale: 0.8 },
    { type: 'add-overlay', element: {} },
  ]) {
    assert.equal(Edit.safeParse(candidate).success, false);
  }
});
