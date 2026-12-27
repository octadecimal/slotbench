import assert from 'node:assert/strict';
import test from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { getArtwork } from '../../../libs/scenaria/artwork/index.ts';
import { readPicture, SplitProgress, startProgress } from '../../../libs/scenaria/splits/index.ts';
import { renderBuild } from '../worker/build.ts';
import { creativeWorker } from '../worker/creative.ts';
import { near, splitScene } from './split-model.ts';
import { builtScene, checkSaved, splitSetup, splitSize as size, type SplitSetup } from './split-setup.ts';

/** The scene with its Foreground hidden shows nothing of either object. */
async function checkCleared(f: SplitSetup) {
  const hidden = structuredClone(builtScene(f));
  hidden.layouts.landscape.placements.foreground!.visible = false;
  const { rgba } = await renderBuild(f.store, hidden);
  for (const [x, y] of [[.15, .7], [.1, .9], [.85, .8], [.9, .6]] as const) {
    const at = rgba.subarray((Math.floor(y * size.height) * size.width + Math.floor(x * size.width)) * 4).subarray(0, 3);
    assert.ok(near(at, splitScene.framed(x, y)), `behind ${x},${y}: ${at.join()}`);
  }
}

for (const splitsFrame of [true, false]) for (const [leaves, copies] of [[[0], []], [[1], [1]], [[0, 1], [0]]] as const) {
  void test(`Combined takes off what the split left behind: ${leaves.length} object, ${copies.length} copied, frame ${splitsFrame ? 'separated' : 'left too'}`, async t => {
    const f = await splitSetup(t, { splitsFrame, leaves, copies });
    const planned = new Set<string>();
    // A new worker for each turn, as after a restart.
    for (let i = 0; i < 24 && f.job().state !== 'completed'; i++) {
      assert.ok(await f.turn(creativeWorker(f.db, f.root, { localMaterialRouting: true, splitConcepts: true })));
      planned.add(JSON.stringify(SplitProgress.parse(f.job().checkpoint).planned?.map(({ stage, side }) => side ?? stage)));
    }
    assert.deepEqual(f.stages(), ['splitImage', ...leaves.map(() => 'removeForeground'), 'reelArea', ...splitsFrame ? [] : ['removeFrame']]);
    // The split can hold a part of the object already, so the edit sees the whole of it.
    for (const { operation } of f.calls) if (operation.kind === 'removeForeground') assert.equal(operation.sourceId, f.plan.conceptId);
    const sides = leaves.map(index => ['left', 'right'][index]!), end = splitsFrame ? [] : ['frame'];
    assert.deepEqual([...planned].map(json => JSON.parse(json) as unknown), [['split', 'left', 'right', 'reels', 'frame'],
      ...sides.map((_, i) => [...sides.slice(i), 'reels', ...end]), ['reels', ...end], ...splitsFrame ? [] : [end], []]);
    const split = await checkSaved(f);
    assert.ok(split.layers.frame);
    await checkCleared(f);
  });
}

void test('a removal that changes nothing leaves the split as it was, and One pass never asks for one', async t => {
  const f = await splitSetup(t, { splitsFrame: true, leaves: [1], keepsObjects: true });
  await f.until(() => f.stages().includes('removeForeground') && f.job().state === 'queued');
  const { pictures } = SplitProgress.parse(f.job().checkpoint);
  assert.ok(pictures && pictures.bare !== f.plan.conceptId);
  await f.until(() => f.job().state === 'completed');
  assert.deepEqual(f.stages(), ['splitImage', 'removeForeground', 'reelArea']);
  await checkSaved(f);
  const single = await splitSetup(t, { method: 'one-pass', leaves: [0, 1] });
  await single.until(() => single.job().state === 'completed');
  assert.deepEqual(single.stages(), ['splitImage', 'reelArea']);
});

void test('a scene with nothing in front has an empty Foreground, and still opens and spins', async t => {
  const f = await splitSetup(t, { method: 'one-pass', leaves: [0, 1], copies: [0, 1] });
  await f.until(() => f.job().state === 'completed');
  const split = await checkSaved(f);
  const { pixels } = await readPicture(f.store, f.projectId, split.layers.foreground);
  assert.ok(pixels.every((value, i) => i % 4 < 3 || value === 0));
  const { rgba } = await renderBuild(f.store, builtScene(f)), spun = await renderBuild(f.store, builtScene(f), .5);
  assert.ok(!isDeepStrictEqual(rgba, spun.rgba));
});

for (const splitsFrame of [true, false]) {
  void test(`reels that are only found with the objects still there are looked for once more, frame ${splitsFrame ? 'separated' : 'left too'}`, async t => {
    const f = await splitSetup(t, { splitsFrame, leaves: [0, 1], needsObjects: true });
    let uncleaned: string | undefined;
    for (let i = 0; i < 24 && f.job().state !== 'completed'; i++) {
      assert.ok(await f.turn(creativeWorker(f.db, f.root, { localMaterialRouting: true, splitConcepts: true })), f.job().state);
      const { stages, pictures } = SplitProgress.parse(f.job().checkpoint);
      if (stages.length === 1) uncleaned = pictures!.bare;
      // Only until the reels are found.
      assert.equal(pictures?.before, stages.at(-1)?.stage === 'objects' ? uncleaned : undefined);
    }
    assert.deepEqual(f.stages(), ['splitImage', 'removeForeground', 'removeForeground', 'reelArea', 'reelArea', ...splitsFrame ? [] : ['removeFrame']]);
    const asked = f.calls.flatMap(({ operation, seed }) => operation.kind === 'reelArea' ? [{ source: operation.sourceId, seed }] : []);
    assert.equal(asked[1]!.source, uncleaned);
    assert.notEqual(asked[0]!.source, uncleaned);
    assert.equal(f.job().retries, 0);
    // The record of a stage names the picture it was asked with.
    const { artworkId } = SplitProgress.parse(f.job().checkpoint).stages.find(({ stage }) => stage === 'reels')!;
    assert.ok(f.db.read(tx => getArtwork(tx, f.projectId, artworkId)).references.includes(uncleaned!));
    await checkSaved(f);
    await checkCleared(f);
  });
}

void test('a second refusal stops the build, and a picture nothing was taken off is asked only once', async t => {
  for (const [keepsObjects, times] of [[false, 2], [true, 1]] as const) {
    const f = await splitSetup(t, { leaves: [0], frameless: true, keepsObjects });
    await f.until(() => f.job().state === 'blocked');
    assert.deepEqual(f.stages(), ['splitImage', 'removeForeground', ...Array.from({ length: times }, () => 'reelArea')]);
    assert.match(f.said()!, /^Build stopped at “Finding the reel area”\. This concept has no clear reel area inside a frame\./);
    assert.equal(f.scene().state, 'unbuilt');
  }
});

void test('a build has a workflow for every stage of its method, and plans no other stage', () => {
  const fresh = startProgress('combined', 'A harbor.');
  assert.ok(SplitProgress.safeParse(fresh).success);
  const { removeForeground, ...older } = fresh.workflows;
  assert.ok(removeForeground);
  assert.ok(!SplitProgress.safeParse({ ...fresh, workflows: older }).success);
  // Slice 8 pinned none, and planned nothing.
  const { planned, ...before } = fresh;
  assert.deepEqual(planned, []);
  assert.ok(SplitProgress.safeParse({ ...before, workflows: older }).success);
  const single = startProgress('one-pass', 'A harbor.');
  assert.ok(!SplitProgress.safeParse({ ...single, workflows: fresh.workflows, planned: [{ stage: 'frame', kind: 'removeFrame', source: 'bare', prompt: 'Remove it.' }] }).success);
});
