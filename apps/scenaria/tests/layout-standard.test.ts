import assert from 'node:assert/strict';
import test from 'node:test';
import { BuiltScene, PortraitLayout } from '../../../libs/scenaria/contracts/index.ts';
import { drawScene, LAYOUT_STANDARD, reelGridSpan, suggestPortraitLayout } from '../../../libs/scenaria/scene/index.ts';
import { scene as legacyScene } from '../../../libs/scenaria/testing/index.ts';

void test('LAYOUT_STANDARD exposes the approved single set of draft numbers', () => {
  assert.equal(LAYOUT_STANDARD.painting, 3000);
  assert.equal(LAYOUT_STANDARD.safe, 1350);
  assert.deepEqual(LAYOUT_STANDARD.featureBlock, { width: 1350, height: 1250 });

  assert.deepEqual(LAYOUT_STANDARD.portrait.view, { width: 1350, height: 2400 });
  assert.equal(LAYOUT_STANDARD.portrait.topReserve, 200);
  assert.equal(LAYOUT_STANDARD.portrait.bottomReserve, 450);
  assert.deepEqual(LAYOUT_STANDARD.portrait.stressReserves, { top: 380, bottom: 510 });

  assert.deepEqual(LAYOUT_STANDARD.landscape.view, { width: 2400, height: 1350 });
  assert.equal(LAYOUT_STANDARD.landscape.rightReserve, 570);
  assert.equal(LAYOUT_STANDARD.landscape.targetHeightRatio, 0.6);
  assert.equal(LAYOUT_STANDARD.portrait.targetWidthRatio, 0.85);
  assert.deepEqual(LAYOUT_STANDARD.landscape.stressReserves, { right: 700 });
});

void test('suggestPortraitLayout builds a valid PortraitLayout without mutating the input scene', () => {
  const base = legacyScene();
  const snapshot = JSON.stringify(base);
  const { layout, suggestedIds } = suggestPortraitLayout(base);

  assert.equal(JSON.stringify(base), snapshot);
  assert.equal(base.layouts.portrait, undefined);

  const parsed = PortraitLayout.parse(layout);
  assert.deepEqual(parsed.size, { width: 1350, height: 2400 });
  assert.deepEqual(parsed.safeArea, { x: 0, y: 0, width: 1350, height: 2400 });

  // Every element in the scene has a placement in the suggested portrait layout.
  for (const el of base.hierarchy.elements) {
    assert.ok(parsed.placements[el.id], `missing placement for ${el.id}`);
  }

  // No persisted suggestion flags in the schema-validated layout.
  assert.equal('suggested' in parsed, false);
  assert.ok(suggestedIds.length > 0);

  // Applying the suggested layout produces a valid BuiltScene.
  const withPortrait = BuiltScene.parse({
    ...base,
    layouts: { ...base.layouts, portrait: parsed },
  });
  assert.ok(withPortrait.layouts.portrait);
});

void test('reelGridSpan measures portrait width and landscape height, applies thresholds, and excludes frame', () => {
  const base = legacyScene();
  const { layout: portrait } = suggestPortraitLayout(base);
  const twoLayouts = BuiltScene.parse({
    ...base,
    layouts: { ...base.layouts, portrait },
  });

  // Portrait: measures width, target >= 85%.
  const portNodes = drawScene(twoLayouts, 0, { layout: 'portrait' }).nodes;
  const portSpan = reelGridSpan(twoLayouts, 'portrait', portNodes)!;
  assert.match(portSpan.label, /^Reels \d+% of width$/);
  assert.equal(portSpan.targetPercent, 85);
  assert.equal(portSpan.belowTarget, false);

  // Shrink reels in portrait below 85% -> quiet hint appears.
  const shrunkPort = structuredClone(twoLayouts);
  shrunkPort.layouts.portrait!.placements.reels!.scaleX = 0.5;
  const shrunkPortSpan = reelGridSpan(shrunkPort, 'portrait', drawScene(shrunkPort, 0, { layout: 'portrait' }).nodes)!;
  assert.equal(shrunkPortSpan.belowTarget, true);
  assert.equal(shrunkPortSpan.hint, 'Target 85%+ of width');

  // Landscape: measures height, target >= 60%.
  const landSpan = reelGridSpan(twoLayouts, 'landscape', drawScene(twoLayouts, 0, { layout: 'landscape' }).nodes)!;
  assert.match(landSpan.label, /^Reels \d+% of height$/);
  assert.equal(landSpan.targetPercent, 60);
  assert.equal(landSpan.belowTarget, landSpan.percent < 60);

  // Frame exclusion: scaling frame has zero effect on reelGridSpan.
  const bigFrame = structuredClone(twoLayouts);
  bigFrame.layouts.portrait!.placements.frame!.scaleX = 3;
  bigFrame.layouts.portrait!.placements.frame!.scaleY = 3;
  const bigFrameSpan = reelGridSpan(bigFrame, 'portrait', drawScene(bigFrame, 0, { layout: 'portrait' }).nodes)!;
  assert.deepEqual(bigFrameSpan, portSpan);
});
