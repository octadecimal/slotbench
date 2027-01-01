import assert from 'node:assert/strict';
import test from 'node:test';
import { BuiltScene, PortraitLayout } from '../../../libs/scenaria/contracts/index.ts';
import { applyEdit, drawScene, LAYOUT_STANDARD, LockError, reelGridSpan, suggestPortraitLayout } from '../../../libs/scenaria/scene/index.ts';
import { scene as legacyScene } from '../../../libs/scenaria/testing/index.ts';
import { buildGolemDemoScene } from './golem-demo-scene.ts';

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

void test('reelGridSpan uses the fractional portrait row height when rotation puts it across the layout', () => {
  const base = legacyScene();
  const { layout: portrait } = suggestPortraitLayout(base);
  const scene = { ...base, layouts: { ...base.layouts, portrait: { ...portrait, rowScale: 1.25 } } };
  const reels = base.hierarchy.elements.find(element => element.kind === 'reels')!;
  const nodes = new Map([[reels.id, { world: { a: 0, b: 1, c: -1, d: 0, tx: 0, ty: 0 } }]]);
  assert.equal(reelGridSpan(scene, 'portrait', nodes)?.percent,
    Math.round(base.grid.opening.height * 125 / portrait.size.width));
});

void test('suggestPortraitLayout handles nested transforms, non-center pivots, and already-scaled 1254px background without double-scaling or overlap', () => {
  const bgScale = 2400 / 1254;
  const s = BuiltScene.parse({
    projectId: 'p1',
    sceneId: 's1',
    state: 'built',
    schemaVersion: 1,
    revisionId: 'r1',
    hierarchy: {
      roots: ['golem', 'drum', 'board', 'background'],
      elements: [
        { id: 'background', name: 'Background', kind: 'background', assetId: 'bg', variantId: 'bg-1' },
        { id: 'board', name: 'Board', kind: 'group', children: ['frame', 'reels'] },
        { id: 'frame', name: 'Frame', kind: 'frame', assetId: 'frame', variantId: 'frame-1' },
        { id: 'reels', name: 'Runtime reels', kind: 'reels' },
        { id: 'drum', name: 'Stone drum', kind: 'prop', assetId: 'drum', variantId: 'drum-1', children: ['drum-art'] },
        { id: 'drum-art', name: 'Drum art', kind: 'artwork' },
        { id: 'golem', name: 'Stone golem', kind: 'prop', assetId: 'golem', variantId: 'golem-1', children: ['golem-art'] },
        { id: 'golem-art', name: 'Golem art', kind: 'artwork' },
      ],
    },
    layouts: {
      landscape: {
        size: { width: 2400, height: 1350 },
        safeArea: { x: 0, y: 0, width: 2400, height: 1350 },
        placements: {
          background: { position: { x: 1200, y: 675 }, scaleX: bgScale, scaleY: bgScale, rotation: 0, visible: true, opacity: 1 },
          board: { position: { x: 1100, y: 800 }, scaleX: 1, scaleY: 1, rotation: 0, visible: true, opacity: 1 },
          frame: { position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, visible: true, opacity: 1 },
          reels: { position: { x: -1100, y: -800 }, scaleX: 1, scaleY: 1, rotation: 0, visible: true, opacity: 1 },
          drum: { position: { x: 1100, y: 380 }, scaleX: 1, scaleY: 1, rotation: 0, visible: true, opacity: 1 },
          'drum-art': { position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, visible: true, opacity: 1 },
          golem: { position: { x: 250, y: 1250 }, scaleX: 1, scaleY: 1, rotation: 0, visible: true, opacity: 1 },
          'golem-art': { position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, visible: true, opacity: 1 },
        },
      },
    },
    grid: { columns: 5, rows: 3, opening: { x: 580, y: 470, width: 1040, height: 660 }, symbols: Array<'sun'>(15).fill('sun') },
    variants: [
      { id: 'bg-1', assetId: 'bg', sourceId: 'bg-1', crop: { source: { width: 1254, height: 1254 }, region: { x: 0, y: 0, width: 1254, height: 1254 }, output: { width: 1254, height: 1254 } }, pivot: { x: 627, y: 627 } },
      { id: 'frame-1', assetId: 'frame', sourceId: 'frame-1', crop: { source: { width: 1200, height: 800 }, region: { x: 0, y: 0, width: 1200, height: 800 }, output: { width: 1200, height: 800 } }, pivot: { x: 400, y: 300 } },
      { id: 'drum-1', assetId: 'drum', sourceId: 'drum-1', crop: { source: { width: 900, height: 300 }, region: { x: 0, y: 0, width: 900, height: 300 }, output: { width: 900, height: 300 } }, pivot: { x: 450, y: 300 } },
      { id: 'golem-1', assetId: 'golem', sourceId: 'golem-1', crop: { source: { width: 460, height: 600 }, region: { x: 0, y: 0, width: 460, height: 600 }, output: { width: 460, height: 600 } }, pivot: { x: 230, y: 600 } },
    ],
  });

  const { layout } = suggestPortraitLayout(s);
  // Background already covers 2400x2400 -> must NOT be double-scaled.
  assert.ok(Math.abs(layout.placements.background!.scaleX - bgScale) < 0.01);
  assert.ok(Math.abs(layout.placements.background!.scaleY - bgScale) < 0.01);

  // Check world bounds in portrait: no clipping and no overlap between drum, board, golem.
  const withPort = BuiltScene.parse({ ...s, layouts: { ...s.layouts, portrait: layout } });
  const drawn = drawScene(withPort, 0, { layout: 'portrait' });
  const boxOf = (elId: string) => {
    const sp = drawn.sprites.find(item => item.elementId === elId)!;
    const xs = [0, sp.size.width].flatMap(x => [0, sp.size.height].map(y => sp.transform.a * x + sp.transform.c * y + sp.transform.tx));
    const ys = [0, sp.size.width].flatMap(x => [0, sp.size.height].map(y => sp.transform.b * x + sp.transform.d * y + sp.transform.ty));
    return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
  };
  const drumBox = boxOf('drum-art');
  const frameBox = boxOf('frame');
  const golemBox = boxOf('golem-art');
  assert.ok(drumBox.minY >= 200 && drumBox.maxY <= frameBox.minY);
  assert.ok(frameBox.minX >= 0 && frameBox.maxX <= 1350);
  assert.ok(frameBox.maxY <= golemBox.minY);
  assert.ok(golemBox.maxY <= 2400 - 450);

  // Also verify transformed grid containment and frame/reels registration on legacyScene() (sibling frame & reels).
  const leg = legacyScene();
  const legPort = BuiltScene.parse({ ...leg, layouts: { ...leg.layouts, portrait: suggestPortraitLayout(leg).layout } });
  const legDrawn = drawScene(legPort, 0, { layout: 'portrait' });
  const legReels = legDrawn.nodes.get('reels')!.world;
  const gOpen = legPort.grid.opening;
  const gx = [0, gOpen.width].flatMap(dx => [0, gOpen.height].map(dy =>
    legReels.a * (gOpen.x + dx) + legReels.c * (gOpen.y + dy) + legReels.tx));
  const gy = [0, gOpen.width].flatMap(dx => [0, gOpen.height].map(dy =>
    legReels.b * (gOpen.x + dx) + legReels.d * (gOpen.y + dy) + legReels.ty));
  assert.ok(Math.min(...gx) >= 0 && Math.max(...gx) <= 1350, `legacy grid x out of bounds: ${Math.min(...gx)}..${Math.max(...gx)}`);
  const legFrame = legDrawn.sprites.find(sp => sp.elementId === 'frame')!;
  const fx = [0, legFrame.size.width].flatMap(x => [0, legFrame.size.height].map(y => legFrame.transform.a * x + legFrame.transform.c * y + legFrame.transform.tx));
  const fy = [0, legFrame.size.width].flatMap(x => [0, legFrame.size.height].map(y => legFrame.transform.b * x + legFrame.transform.d * y + legFrame.transform.ty));
  assert.ok(Math.min(...gx) >= Math.min(...fx) - 1 && Math.max(...gx) <= Math.max(...fx) + 1, 'legacy reels must stay registered inside sibling frame horizontally');
  assert.ok(Math.min(...gy) >= Math.min(...fy) - 1 && Math.max(...gy) <= Math.max(...fy) + 1, 'legacy reels must stay registered inside sibling frame vertically');
});

void test('suggestPortraitLayout preserves registration when sibling frame or reels is hidden in landscape', () => {
  for (const hiddenId of ['frame', 'reels'] as const) {
    const base = structuredClone(legacyScene());
    base.layouts.landscape.placements[hiddenId]!.visible = false;
    const { layout } = suggestPortraitLayout(base);
    assert.equal(layout.placements[hiddenId]!.visible, false, `${hiddenId} stays hidden in portrait suggestion`);

    // Reveal in portrait and verify frame & reels remain registered in world space.
    layout.placements[hiddenId]!.visible = true;
    const revealed = BuiltScene.parse({ ...base, layouts: { ...base.layouts, portrait: layout } });
    const drawn = drawScene(revealed, 0, { layout: 'portrait' });
    const reelsWorld = drawn.nodes.get('reels')!.world;
    const gOpen = revealed.grid.opening;
    const gx = [0, gOpen.width].flatMap(dx => [0, gOpen.height].map(dy =>
      reelsWorld.a * (gOpen.x + dx) + reelsWorld.c * (gOpen.y + dy) + reelsWorld.tx));
    const gy = [0, gOpen.width].flatMap(dx => [0, gOpen.height].map(dy =>
      reelsWorld.b * (gOpen.x + dx) + reelsWorld.d * (gOpen.y + dy) + reelsWorld.ty));
    const frame = drawn.sprites.find(sp => sp.elementId === 'frame')!;
    const fx = [0, frame.size.width].flatMap(x => [0, frame.size.height].map(y => frame.transform.a * x + frame.transform.c * y + frame.transform.tx));
    const fy = [0, frame.size.width].flatMap(x => [0, frame.size.height].map(y => frame.transform.b * x + frame.transform.d * y + frame.transform.ty));
    assert.ok(Math.min(...gx) >= Math.min(...fx) - 1 && Math.max(...gx) <= Math.max(...fx) + 1, `${hiddenId} hidden: reels must align with frame horizontally`);
    assert.ok(Math.min(...gy) >= Math.min(...fy) - 1 && Math.max(...gy) <= Math.max(...fy) + 1, `${hiddenId} hidden: reels must align with frame vertically`);
  }
});

void test('stress reserve bounds hold for actual drawn portrait and landscape demo scene', () => {
  const scene = buildGolemDemoScene({ projectId: 'p-stress', sceneId: 's-stress', includePortrait: true });
  const boxOf = (drawn: ReturnType<typeof drawScene>, elId: string) => {
    const sp = drawn.sprites.find(item => item.elementId === elId)!;
    const xs = [0, sp.size.width].flatMap(x => [0, sp.size.height].map(y => sp.transform.a * x + sp.transform.c * y + sp.transform.tx));
    const ys = [0, sp.size.width].flatMap(x => [0, sp.size.height].map(y => sp.transform.b * x + sp.transform.d * y + sp.transform.ty));
    return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
  };

  // Portrait: drum/frame/golem stacked within stress reserves (380..1890), whole frame, >=85% width.
  const portView = LAYOUT_STANDARD.portrait.view;
  const { top, bottom } = LAYOUT_STANDARD.portrait.stressReserves;
  const portDrawn = drawScene(scene, 0, { layout: 'portrait' });
  const portDrum = boxOf(portDrawn, 'drum-art');
  const portFrame = boxOf(portDrawn, 'frame');
  const portGolem = boxOf(portDrawn, 'golem-art');
  assert.ok(portDrum.minY >= top, `drum top ${portDrum.minY} clears stress top ${top}`);
  assert.ok(portDrum.maxY <= portFrame.minY, `drum bottom ${portDrum.maxY} clears frame top ${portFrame.minY}`);
  assert.ok(portFrame.minX >= 0 && portFrame.maxX <= portView.width, `portrait frame x ${portFrame.minX}..${portFrame.maxX} stays in canvas`);
  assert.ok(portFrame.maxY <= portGolem.minY, `frame bottom ${portFrame.maxY} clears golem top ${portGolem.minY}`);
  assert.ok(portGolem.maxY <= portView.height - bottom, `golem bottom ${portGolem.maxY} clears stress bottom ${portView.height - bottom}`);
  const portSpan = reelGridSpan(scene, 'portrait', portDrawn.nodes);
  assert.ok(portSpan && !portSpan.belowTarget, `portrait grid span ${portSpan?.percent}% meets 85% target`);

  // Landscape: golem left of frame, drum & frame clear 700 stress reserve (<= 1700), whole pieces, >=60% height.
  const landView = LAYOUT_STANDARD.landscape.view;
  const stressLimitX = landView.width - LAYOUT_STANDARD.landscape.stressReserves.right;
  const landDrawn = drawScene(scene, 0, { layout: 'landscape' });
  const landDrum = boxOf(landDrawn, 'drum-art');
  const landFrame = boxOf(landDrawn, 'frame');
  const landGolem = boxOf(landDrawn, 'golem-art');
  assert.ok(landGolem.minX >= 0 && landGolem.maxY <= landView.height, `landscape golem stays in canvas`);
  assert.ok(landGolem.maxX <= landFrame.minX, `golem right ${landGolem.maxX} clears frame left ${landFrame.minX}`);
  assert.ok(landDrum.minY >= 0 && landDrum.maxY <= landFrame.minY, `drum y ${landDrum.minY}..${landDrum.maxY} clears frame top ${landFrame.minY}`);
  assert.ok(landDrum.maxX <= stressLimitX, `drum right ${landDrum.maxX} clears stress reserve ${stressLimitX}`);
  assert.ok(landFrame.maxX <= stressLimitX, `frame right ${landFrame.maxX} clears stress reserve ${stressLimitX}`);
  assert.ok(landFrame.minY >= 0 && landFrame.maxY <= landView.height, `frame y ${landFrame.minY}..${landFrame.maxY} stays in canvas`);
  const landSpan = reelGridSpan(scene, 'landscape', landDrawn.nodes);
  assert.ok(landSpan && !landSpan.belowTarget, `landscape grid span ${landSpan?.percent}% meets 60% target`);
});

void test('suggestPortraitLayout omits ground so SetPortraitLayout succeeds on scenes with landscape ground, and preserves tiny scales', () => {
  const base = legacyScene();
  const withGround = structuredClone(base);
  withGround.layouts.landscape.ground = { top: 60, depth: 0.3 };
  withGround.layouts.landscape.placements.frame!.scaleX = 0.0001;
  withGround.layouts.landscape.placements.frame!.scaleY = 0.0001;

  const { layout } = suggestPortraitLayout(withGround);
  assert.equal(layout.ground, undefined);
  assert.ok(layout.placements.frame!.scaleX > 0);
  assert.ok(layout.placements.frame!.scaleY > 0);

  const bgId = withGround.hierarchy.elements.find(e => e.kind === 'background')!.id;
  const applied = applyEdit(withGround, {
    commandId: 'c-ground',
    expectedRevision: withGround.revisionId,
    target: bgId,
    edit: { type: 'SetPortraitLayout', layout },
  }, { actor: 'artist', revisionId: 'r-ground' });
  assert.ok(applied.scene.layouts.portrait);
});

void test('first SetPortraitLayout cannot bypass layout or all locks', () => {
  const base = legacyScene();
  const locked = structuredClone(base);
  const frame = locked.hierarchy.elements.find(e => e.id === 'frame')!;
  frame.lock = 'layout';
  const { layout } = suggestPortraitLayout(locked);
  const bgId = locked.hierarchy.elements.find(e => e.kind === 'background')!.id;

  assert.throws(() => applyEdit(locked, {
    commandId: 'c1',
    expectedRevision: locked.revisionId,
    target: bgId,
    edit: { type: 'SetPortraitLayout', layout },
  }, { actor: 'artist', revisionId: 'r2' }), LockError);
});
