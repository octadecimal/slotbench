import assert from 'node:assert/strict';
import test from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { BuiltScene } from '@slotbench/scene';
import { restorable, restoreScene } from '../../../libs/scenaria/revisions/changes.ts';
import { applyEdit, SceneConflict, shownSplit } from '../../../libs/scenaria/scene/index.ts';

function makeVariant(id: string, assetId: string, maskId?: string) {
  return {
    id,
    assetId,
    sourceId: `src-${id}`,
    ...(maskId !== undefined ? { maskId } : {}),
    crop: {
      source: { width: 1280, height: 720 },
      region: { x: 0, y: 0, width: 1280, height: 720 },
      output: { width: 1280, height: 720 },
    },
    pivot: { x: 640, y: 360 },
  };
}

function makeSplitScene(revisionId: string, suffix: string): BuiltScene {
  const bg = makeVariant(`bg-${suffix}`, 'asset-bg');
  const fg = makeVariant(`fg-${suffix}`, 'asset-fg', `fg-mask-${suffix}`);
  const frame = makeVariant(`frame-${suffix}`, 'asset-frame');
  const place = (x: number, y: number) => ({
    position: { x, y },
    scaleX: 1,
    scaleY: 1,
    rotation: 0,
    visible: true,
    opacity: 1,
  });
  return BuiltScene.parse({
    schemaVersion: 1,
    state: 'built',
    projectId: 'proj-1',
    sceneId: 'scene-1',
    revisionId,
    grid: {
      columns: 5,
      rows: 3,
      opening: { x: 240, y: 120, width: 800, height: 480 },
      maskId: `mask-${suffix}`,
      symbolScale: 1,
      symbols: Array.from({ length: 15 }, () => 'cherry'),
    },
    hierarchy: {
      roots: ['el-fg', 'el-group', 'el-bg'],
      elements: [
        { id: 'el-bg', kind: 'background', name: 'Background', assetId: 'asset-bg', variantId: bg.id },
        { id: 'el-group', kind: 'group', name: 'Reels Group', children: ['el-frame', 'el-reels'] },
        { id: 'el-frame', kind: 'frame', name: 'Frame', assetId: 'asset-frame', variantId: frame.id },
        { id: 'el-reels', kind: 'reels', name: 'Reels' },
        { id: 'el-fg', kind: 'foreground', name: 'Foreground', assetId: 'asset-fg', variantId: fg.id },
      ],
    },
    layouts: {
      landscape: {
        size: { width: 1280, height: 720 },
        safeArea: { x: 0, y: 0, width: 1280, height: 720 },
        placements: {
          'el-bg': place(640, 360),
          'el-group': place(0, 0),
          'el-frame': place(640, 360),
          'el-reels': place(0, 0),
          'el-fg': place(640, 360),
        },
      },
    },
    variants: [bg, frame, fg],
  });
}

const equal = (a: unknown, b: unknown) => isDeepStrictEqual(a, b);

void test('restores across different splits in both directions with Night without weakening ordinary SwapSplit', () => {
  const splitA = makeSplitScene('rev-a', 'a');
  const splitB = makeSplitScene('rev-b', 'b');
  const nightB = applyEdit(
    splitB,
    {
      commandId: 'cmd-night-b',
      expectedRevision: splitB.revisionId,
      target: 'el-bg',
      edit: { type: 'SetSceneNight', night: { amount: 0.6, tint: '#263666', reels: 0 } },
    },
    { actor: 'artist', revisionId: 'rev-night-b' },
  ).scene;
  const nightA = applyEdit(
    splitA,
    {
      commandId: 'cmd-night-a',
      expectedRevision: splitA.revisionId,
      target: 'el-bg',
      edit: { type: 'SetSceneNight', night: { amount: 0.35, tint: '#1e2c55', reels: 0.5 } },
    },
    { actor: 'artist', revisionId: 'rev-night-a' },
  ).scene;

  // Ordinary swap restriction remains intact when Night is enabled.
  assert.equal(shownSplit(nightB, {}), undefined);
  const directSwap = shownSplit(splitA, {});
  assert.ok(directSwap);
  assert.throws(
    () =>
      applyEdit(
        nightB,
        { commandId: 'cmd-direct-swap', expectedRevision: nightB.revisionId, target: 'el-reels', edit: directSwap },
        { actor: 'artist', revisionId: 'rev-bad-swap' },
      ),
    SceneConflict,
  );

  let seq = 0;
  const nextRev = () => `restored-${++seq}`;

  // 1) Split B + Night -> Split A (Day)
  assert.ok(restorable(nightB, splitA, equal, true, true));
  const toDay = restoreScene(nightB, splitA, equal, 'restore-1', nextRev, true, true);
  assert.equal(toDay.scene.grid.maskId, 'mask-a');
  assert.equal(toDay.scene.night, undefined);

  // 2) Split A (Day) -> Split B + Night
  assert.ok(restorable(splitA, nightB, equal, true, true));
  const toNight = restoreScene(splitA, nightB, equal, 'restore-2', nextRev, true, true);
  assert.equal(toNight.scene.grid.maskId, 'mask-b');
  assert.deepEqual(toNight.scene.night, nightB.night);

  // 3) Split A + Night -> Split B + Night
  assert.ok(restorable(nightA, nightB, equal, true, true));
  const nightToNight = restoreScene(nightA, nightB, equal, 'restore-3', nextRev, true, true);
  assert.equal(nightToNight.scene.grid.maskId, 'mask-b');
  assert.deepEqual(nightToNight.scene.night, nightB.night);
});
