import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test, { type TestContext } from 'node:test';
import sharp from 'sharp';
import { checkReels } from '../../../libs/scenaria/scene/index.ts';
import { isSplitPlan } from '../../../libs/scenaria/splits/saved.ts';
import { provisionalSymbols } from '../../../libs/scenaria/scene/symbols.ts';
import { createJourney, type Journey } from '../studio/tours/journey.ts';
import { quayReelArea, quaySize, quaySplit } from '../studio/tours/quay-split.ts';
import { harborScene } from '../studio/tours/saffron-quay.ts';
import regions from '../studio/tours/saffron-quay.json' with { type: 'json' };

const sheet = await readFile(new URL('../studio/tours/saffron-quay.png', import.meta.url));
const pictures: ReadonlyMap<string, Uint8Array> = new Map(await Promise.all(Object.entries(regions).map(async ([id, region]) => {
  const [left, top, width, height] = region;
  return [id, new Uint8Array(await sharp(sheet).extract({ left: left!, top: top!, width: width!, height: height! }).ensureAlpha().raw().toBuffer())] as const;
})));

function open(t: TestContext, stepMs = 1) {
  const journey = createJourney(pictures, { confirm: () => true, stepMs: () => stepMs });
  t.after(() => journey.close());
  return journey;
}
const jobs = (journey: Journey) => journey.state().snapshot.jobs;
const said = (journey: Journey) => journey.state().snapshot.chat.entries.map(({ message }) => 'text' in message ? message.text : message.kind);
const settled = (t: TestContext, journey: Journey, state: string) => t.waitFor(() => assert.equal(jobs(journey).at(-1)!.state, state));
async function reviewed(t: TestContext, journey: Journey) {
  journey.create('A harbor at dusk', 'first');
  await settled(t, journey, 'completed');
  return journey.state().concepts.directions[0]!.plan;
}

void test('Saffron Quay splits into whole layers that agree with its concept', () => {
  const before = new Map([...pictures].map(([id, bytes]) => [id, bytes.slice()]));
  const { pictures: split, measures } = quaySplit(pictures);
  assert.deepEqual(new Map(pictures), before);
  assert.equal(quaySplit(pictures).pictures, split);
  assert.equal(measures.atRest.faults, 0);
  assert.equal(measures.transparentBackground, 0);
  assert.equal(measures.frameInReelArea, 0);

  const alpha = (x: number, y: number) => split['quay-foreground'][(y * quaySize.width + x) * 4 + 3]!;
  // Each lantern's cord above its cutout, its solid body, and its glow beside it.
  for (const x of [195, 1405]) {
    assert.ok(alpha(x, 60) > 128);
    assert.equal(alpha(x, 300), 255);
  }
  for (const x of [60, 1540]) assert.ok(alpha(x, 300) > 8 && alpha(x, 300) < 200, `glow at ${x}`);
  // Specks along the frame would move with the lanterns.
  for (const x of [352, 362, 372, 1228, 1238, 1248]) for (let y = 160; y < 700; y++) assert.equal(alpha(x, y), 0, `speck at ${x}, ${y}`);

  const area = split['quay-reel-area'], mask = new Uint8Array(quaySize.width * quaySize.height).map((_, i) => area[i * 4]!);
  const grid = { opening: quayReelArea, columns: 5, rows: 3, maskId: 'quay-reel-area',
    symbols: Array.from({ length: 15 }, (_, i) => provisionalSymbols[i % provisionalSymbols.length]!) };
  for (const offset of [0, .5]) assert.equal(checkReels({ grid, size: quaySize, mask, offset }).passes, true, `moved ${offset}`);
});

void test('the frame’s rounded corners stay whole inside the reel area', () => {
  const layer = quaySplit(pictures).pictures['quay-frame'], brass = pictures.get('frame-1')!;
  const at = harborScene().variants.find(variant => variant.assetId === 'frame')!.crop.region;
  let solid = 0;
  for (let y = quayReelArea.y; y < quayReelArea.y + quayReelArea.height; y++) {
    for (let x = quayReelArea.x; x < quayReelArea.x + quayReelArea.width; x++) {
      if (brass[((y - at.y) * at.width + x - at.x) * 4 + 3] !== 255) continue;
      solid++;
      assert.equal(layer[(y * quaySize.width + x) * 4 + 3], 255, `frame at ${x}, ${y}`);
    }
  }
  assert.ok(solid > 100, `${solid} solid pixels`);
});

void test('a journey builds the plan as the person left it', async t => {
  const journey = open(t);
  const plan = await reviewed(t, journey);
  assert.ok(isSplitPlan(plan));
  // The same request sent again is the same job.
  journey.create('A harbor at dusk', 'first');
  assert.equal(jobs(journey).length, 1);

  const opening = { x: 380, y: 180, width: 840, height: 500 };
  journey.change({ ...plan, grid: { ...plan.grid, opening } });
  await assert.rejects(journey.approve(plan, 'combined'), /Stale plan/);
  const fitted = journey.state().concepts.directions[0]!.plan;
  await assert.rejects(journey.approve(fitted, 'one-pass'), /Stale plan/);
  const shown = new Set<unknown>();
  journey.subscribe(() => { shown.add(jobs(journey).at(-1)!.result?.kind ?? 'nothing yet'); });
  await journey.approve(fitted, 'combined');
  assert.deepEqual(journey.state().concepts.current?.frozen.approval.grid.opening, opening);
  await settled(t, journey, 'completed');
  assert.deepEqual([...shown], ['nothing yet', 'splitStage', 'build']);

  const { controller, snapshot } = journey.state().sample!;
  const { grid, hierarchy, revisionId } = controller.scene;
  assert.deepEqual(grid.opening, opening);
  assert.equal(grid.maskId, 'quay-reel-area');
  assert.deepEqual(hierarchy.elements.map(({ name }) => name).sort(), ['Background', 'Foreground', 'Frame', 'Reels', 'Runtime reels']);
  assert.deepEqual(snapshot().jobs.map(({ state, result }) => [state, result?.kind]), [['completed', 'concept'], ['completed', 'build']]);
  assert.deepEqual(snapshot().chat.entries, journey.state().snapshot.chat.entries);
  assert.deepEqual((await journey.state().sample!.document.session.api.list()).map(entry => entry.revisionId), [revisionId]);
});

void test('a request without a prepared result ends plainly and changes nothing', async t => {
  const journey = open(t);
  const plan = await reviewed(t, journey);
  for (const text of ['Make it stormy', '']) {
    journey.explore(text);
    await settled(t, journey, 'failed');
  }
  const none = 'This sample has no result ready for that request. Nothing changed.';
  assert.deepEqual(said(journey), ['prompt', 'prompt', none, 'prompt', none]);
  const { snapshot: { chat }, concepts } = journey.state();
  assert.deepEqual(chat.entries.flatMap(({ message }) => message.kind === 'prompt' ? [message.prompt] : []),
    ['A harbor at dusk', 'Make it stormy', 'A harbor at dusk']);
  assert.deepEqual(concepts.directions.map(draft => draft.plan), [plan]);
  assert.equal(concepts.current, null);
});

void test('a canceled concept can be asked for again, and a canceled build opens nothing', async t => {
  const journey = open(t, 60);
  journey.create('A harbor at dusk', 'first');
  await journey.client.control(jobs(journey)[0]!.id, { kind: 'cancel' });
  assert.equal(jobs(journey)[0]!.state, 'cancelled');
  assert.deepEqual(journey.state().concepts.directions, []);
  journey.explore('');
  await settled(t, journey, 'completed');

  await journey.approve(journey.state().concepts.directions[0]!.plan, 'combined');
  const build = jobs(journey).at(-1)!.id;
  await t.waitFor(() => assert.ok(jobs(journey).at(-1)!.progress > 0));
  const paused = await journey.client.control(build, { kind: 'pause' });
  assert.equal(paused.state, 'paused');
  const resumed = await journey.client.control(build, { kind: 'resume' });
  assert.ok(resumed.progress > paused.progress);
  await journey.client.control(build, { kind: 'cancel' });
  await t.waitFor(() => assert.equal(jobs(journey).at(-1)!.state, 'cancelled'));
  await assert.rejects(journey.client.control(build, { kind: 'cancel' }));
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal(journey.state().sample, undefined);
});

void test('a closed journey stops where it is', async t => {
  const journey = open(t);
  journey.create('A harbor at dusk', 'first');
  journey.close();
  const at = jobs(journey)[0]!.progress;
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(jobs(journey)[0]!.progress, at);
});
