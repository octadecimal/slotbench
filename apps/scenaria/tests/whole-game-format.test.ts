import assert from 'node:assert/strict';
import test from 'node:test';
import { BuiltScene } from '../../../libs/scenaria/contracts/index.ts';
import { Edit, applyEdit } from '../../../libs/scenaria/scene/commands.ts';
import { layerScene, scene } from '../../../libs/scenaria/testing/index.ts';
import { BuiltScene as FrozenBuiltScene } from '../../../libs/shared/scene/test-support/frozen-schema.ts';

void test('every Scenaria made-up scene parses identically to the frozen schema', () => {
  const scenes: BuiltScene[] = [
    scene(false),
    scene(true),
    layerScene({ frame: true, panel: true }),
    layerScene({ frame: false, panel: true }),
    layerScene({ frame: true, panel: false }),
    layerScene({ frame: false, panel: false }),
  ];

  for (const doc of scenes) {
    const parsed = BuiltScene.parse(doc);
    const frozen = FrozenBuiltScene.parse(doc);
    assert.equal(JSON.stringify(parsed), JSON.stringify(frozen));
  }
});

void test('no edit command of today can add a new part', () => {
  const doc = scene(false);
  assert.equal(Edit.safeParse({ type: 'SetVisibility', visible: false }).success, true);
  for (const candidate of [
    { type: 'add-portrait', layout: doc.layouts.landscape },
    { type: 'set-looks', looks: [] },
    { type: 'set-symbols', symbols: [] },
    { type: 'set-symbol-scale', symbolScale: 0.8 },
    { type: 'add-overlay', element: {} },
  ]) {
    assert.equal(Edit.safeParse(candidate).success, false);
  }
  const res = applyEdit(doc, {
    commandId: 'cmd-1',
    expectedRevision: doc.revisionId,
    target: 'plate',
    edit: { type: 'SetVisibility', visible: false },
  }, { actor: 'artist', revisionId: 'rev-2' });
  assert.equal(res.scene.layouts.landscape.placements['plate']?.visible, false);
});
