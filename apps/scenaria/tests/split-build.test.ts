import assert from 'node:assert/strict';
import test from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { findArtwork } from '../../../libs/scenaria/artwork/index.ts';
import { checkReels } from '../../../libs/scenaria/scene/index.ts';
import { measureRestingSymbols } from '../../../libs/scenaria/reel-art/opening-measures.ts';
import { restingSymbolBoxes } from '../../../libs/scenaria/scene/fit-grid.ts';
import { readPicture } from '../../../libs/scenaria/splits/index.ts';
import { renderBuild } from '../worker/build.ts';
import { near, splitScene } from './split-model.ts';
import { builtScene, checkSaved, splitSetup, splitSize as size } from './split-setup.ts';


void test('Combined splits a confirmed concept into a scene that opens, looks like the concept and spins', async t => {
  const f = await splitSetup(t);
  await f.until(() => f.job().state === 'completed');
  assert.deepEqual(f.stages(), ['splitImage', 'reelArea', 'removeFrame']);
  const scene = builtScene(f);
  const named = (id: string) => scene.hierarchy.elements.find(e => e.id === id)!;
  assert.deepEqual(scene.hierarchy.roots.map(id => named(id).name), ['Foreground', 'Reels', 'Background']);
  const reels = named(scene.hierarchy.roots[1]!);
  assert.ok(reels.kind === 'group');
  assert.deepEqual(reels.children.map(id => named(id).name), ['Frame', 'Runtime reels', 'Panel']);

  const { rgba } = await renderBuild(f.store, scene);
  const at = (picture: Uint8Array, x: number, y: number) =>
    picture.subarray((Math.floor(y * size.height) * size.width + Math.floor(x * size.width)) * 4).subarray(0, 3);
  const concept = f.paintConcept(size);
  for (const [x, y] of [[.05, .1], [.15, .7], [.5, .19], [.85, .8], [.22, .3]] as const) {
    assert.ok(near(at(rgba, x, y), [...at(concept, x, y)]), `${x},${y}: ${at(rgba, x, y).join()}`);
  }
  const hidden = structuredClone(scene);
  hidden.layouts.landscape.placements.foreground!.visible = false;
  const without = (await renderBuild(f.store, hidden)).rgba;
  for (const [x, y] of [[.15, .7], [.22, .7], [.85, .8]] as const) {
    assert.ok(near(at(without, x, y), splitScene.framed(x, y)), `behind ${x},${y}: ${at(without, x, y).join()}`);
  }
  const mask = await readPicture(f.store, f.projectId, scene.grid.maskId!);
  const spun = await renderBuild(f.store, scene, .5);
  for (const offset of [0, .5]) {
    const { passes, ...reels } = checkReels({ grid: scene.grid, size, mask: mask.pixels, offset });
    assert.ok(passes, JSON.stringify({ offset, ...reels }));
  }
  assert.notDeepEqual(spun.rgba, rgba);
});

void test('One pass keeps a frame the model left behind in the background, says so and still plays', async t => {
  const f = await splitSetup(t, { method: 'one-pass' });
  await f.until(() => f.job().state === 'completed');
  assert.deepEqual(f.stages(), ['splitImage', 'reelArea']);
  const split = await checkSaved(f);
  assert.equal(split.method, 'one-pass');
  assert.equal(split.layers.frame ?? split.layers.panel, undefined);
  const issues = f.chat().filter(message => message.kind === 'issue');
  assert.equal(issues.length, 1);
  assert.equal(issues[0]!.elementId, 'plate');
  assert.match(issues[0]!.text, /frame.*stays in the background/);
  assert.match(f.said()!, /^Scene ready for editing/);
  const { rgba } = await renderBuild(f.store, builtScene(f)), spun = await renderBuild(f.store, builtScene(f), .5);
  assert.ok(!isDeepStrictEqual(rgba, spun.rgba));
});

void test('One pass keeps the layers of a frame that the model separated', async t => {
  const f = await splitSetup(t, { method: 'one-pass', splitsFrame: true });
  await f.until(() => f.job().state === 'completed');
  const split = await checkSaved(f);
  assert.ok(split.layers.frame);
  assert.equal(f.chat().filter(message => message.kind === 'issue').length, 0);
});

void test('Step by step takes off each object and then the frame, and saves every stage', async t => {
  const f = await splitSetup(t, { method: 'step-by-step' });
  const stages: string[] = [];
  const seen: string[][] = [];
  await f.until(() => {
    const { result } = f.view();
    if (result?.kind === 'splitStage') {
      if (stages.at(-1) !== result.stage) stages.push(result.stage);
      seen.push(Object.values(result.pictures));
    }
    return f.job().state === 'completed';
  });
  assert.deepEqual(stages, ['objects', 'reels', 'frame']);
  // The artist can look at each finished stage: nothing yet, one object gone, both gone, then the reel area too.
  assert.deepEqual([...new Map(seen.map(ids => [ids.join(), ids.length])).values()], [0, 1, 1, 2]);
  const at = async (id: string, x: number, y: number) => [...(await readPicture(f.store, f.projectId, id)).pixels
    .subarray((Math.floor(y * size.height) * size.width + Math.floor(x * size.width)) * 4).subarray(0, 3)];
  const bare = seen.at(-1)![0]!;
  for (const [x, y] of [[.15, .7], [.85, .8]] as const) assert.ok(near(await at(bare, x, y), splitScene.framed(x, y)), `${x},${y}`);
  assert.deepEqual(f.stages(), ['removeForeground', 'removeForeground', 'reelArea', 'removeFrame']);
  const split = await checkSaved(f);
  assert.ok(split.layers.frame && split.layers.panel);
  // Every edit starts from the picture the one before it left.
  const sources = f.calls.slice(1).map(({ operation }) => 'sourceId' in operation && operation.sourceId);
  assert.equal(sources[0], f.plan.conceptId);
  assert.equal(new Set(sources).size, 3);
  const checkpoint = f.job().checkpoint;
  assert.ok(checkpoint && typeof checkpoint === 'object' && 'stages' in checkpoint && Array.isArray(checkpoint.stages));
  for (const stage of checkpoint.stages) {
    assert.ok(stage && typeof stage === 'object' && 'artworkId' in stage && typeof stage.artworkId === 'string');
    const { artworkId } = stage;
    const record = f.db.read(tx => findArtwork(tx, f.projectId, artworkId))!;
    assert.ok(record.settings.operation && Number.isInteger(record.settings.seed));
  }
});

void test('First split build fits a misfit grid opening to the reel mask without mutating approval', async t => {
  const fullSize = { width: 1152, height: 672 };
  const maskBox = [355 / fullSize.width, 67 / fullSize.height, (355 + 451) / fullSize.width, (67 + 418) / fullSize.height] as const;
  const areaMask = (px: number, py: number) => {
    if (px < 355 || px >= 355 + 451 || py < 67 || py >= 67 + 418) return false;
    return py < 67 + 418 - 100 || (px >= 355 + 15 && px < 355 + 451 - 15);
  };
  const f = await splitSetup(t, { method: 'one-pass', size: fullSize, opening: maskBox, areaMask });
  assert.deepEqual(f.plan.grid.opening, { x: 241, y: 134, width: 670, height: 404 });
  await f.until(() => f.job().state === 'completed');

  const scene = builtScene(f);
  const mask = await readPicture(f.store, f.projectId, scene.grid.maskId!);
  const approvedRest = checkReels({ grid: f.plan.grid, size: fullSize, mask: mask.pixels });
  assert.equal(approvedRest.fits, false);
  assert.equal(approvedRest.hidden.length, 6);

  const { x, y, width, height } = scene.grid.opening;
  assert.ok(x > 355 && x + width < 806);
  assert.equal(y, 67);
  assert.equal(height, 418);
  assert.deepEqual(measureRestingSymbols(fullSize, mask.pixels, restingSymbolBoxes(scene.grid)), []);
  assert.deepEqual(f.plan.grid.opening, { x: 241, y: 134, width: 670, height: 404 });

  const rest = checkReels({ grid: scene.grid, size: fullSize, mask: mask.pixels });
  const mid = checkReels({ grid: scene.grid, size: fullSize, mask: mask.pixels, offset: 0.5 });
  assert.equal(rest.hidden.length, 0);
  assert.ok(rest.fits && rest.passes && mid.passes);
});

void test('First split build falls back to the approved grid when no acceptable fit exists', async t => {
  const fullSize = { width: 1152, height: 672 };
  const maskBox = [355 / fullSize.width, 67 / fullSize.height, (355 + 451) / fullSize.width, (67 + 418) / fullSize.height] as const;
  // A 100x80 notch in the top-center keeps >= 70% row coverage so fitGrid keeps it, but symbols leak outside the mask.
  const areaMask = (px: number, py: number) => {
    if (px < 355 || px >= 355 + 451 || py < 67 || py >= 67 + 418) return false;
    return !(py < 67 + 80 && px >= 530 && px < 630);
  };
  const f = await splitSetup(t, { method: 'one-pass', size: fullSize, opening: maskBox, areaMask });
  await f.until(() => f.job().state === 'completed');
  const scene = builtScene(f);
  assert.deepEqual(scene.grid.opening, f.plan.grid.opening);
});
