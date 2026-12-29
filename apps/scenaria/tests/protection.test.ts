import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { BuiltScene } from '../../../libs/scenaria/contracts/index.ts';
import { pictureProtectionReason } from '../studio/scene/protection.ts';

function wholeGameFixture(): BuiltScene {
  const path = fileURLToPath(import.meta.resolve('@slotbench/scene/fixtures/whole-game.json'));
  return BuiltScene.parse(JSON.parse(readFileSync(path, 'utf8')));
}

void test('pictureProtectionReason names the portrait layout when a piece has a portrait picture', () => {
  const scene = wholeGameFixture();
  const prop = scene.hierarchy.elements.find(e => e.kind === 'prop' && 'variantId' in e);
  assert.ok(prop);
  scene.layouts.portrait = {
    size: { width: 896, height: 1536 },
    safeArea: { x: 112, y: 192, width: 672, height: 1152 },
    placements: scene.layouts.landscape.placements,
    pictures: { [prop.id]: prop.variantId },
  };
  scene.looks = [];
  scene.hierarchy.elements = scene.hierarchy.elements.filter(e => e.kind !== 'shadow' && e.kind !== 'glow');
  if (prop.kind === 'prop') prop.children = [];

  const reason = pictureProtectionReason(scene, prop.id);
  assert.ok(reason);
  assert.match(reason, /another picture in the portrait layout/);
});
