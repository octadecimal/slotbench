import assert from 'node:assert/strict';
import { unlinkSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { getArtwork } from '../../../libs/scenaria/artwork/index.ts';
import { splitLayers } from '../../../libs/scenaria/concept-layers/index.ts';
import { SubmitRepair } from '../../../libs/scenaria/contracts/index.ts';
import { readJob, savedSplits } from '../../../libs/scenaria/jobs/index.ts';
import { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { getJob, InvalidTransition } from '../../../libs/scenaria/queue/index.ts';
import { finishedSplits, RevisionConflict, RevisionMissing } from '../../../libs/scenaria/revisions/index.ts';
import type { SavedSplit } from '../../../libs/scenaria/splits/saved.ts';
import { RecoveryError, validateRepair } from '../hosted/links.ts';
import { backupPoint, restorePoint, validateInventory, type PrivateStore } from '../hosted/recovery.ts';
import { readPicture } from '../../../libs/scenaria/splits/index.ts';
import { fillLayer, fillRequest } from '../../../libs/scenaria/splits/fill.ts';
import { checkFill, RepairRefused } from '../../../libs/scenaria/splits/repair-request.ts';
import { creativeWorker } from '../worker/creative.ts';
import { builtScene, savedFile, splitSize as size } from './split-setup.ts';
import { drawn, look, near, ready, stroke, type Marks } from './split-repairs.ts';
import { splitScene } from './split-model.ts';

/** Whether the brush ends up marking a pixel, by the distance of its center from each stroke. A later stroke wins. */
function brushed(marks: Marks, x: number, y: number) {
  const last = marks.findLast(({ radius, points }) => points.some((b, i) => {
    const a = points[Math.max(0, i - 1)]!, dx = b.x - a.x, dy = b.y - a.y;
    const t = Math.min(1, Math.max(0, ((x + .5 - a.x) * dx + (y + .5 - a.y) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(x + .5 - a.x - t * dx, y + .5 - a.y - t * dy) <= radius;
  }));
  return last?.mode === 'keep';
}

// A small picture with a rail across it, which a bear hides from x 20 to 43.
const small = { width: 64, height: 48 };
const each = (channels: number, value: (x: number, y: number) => readonly number[]) => ({ ...small,
  pixels: Uint8Array.from({ length: small.width * small.height * channels }, (_, i) => value(Math.floor(i / channels) % small.width, Math.floor(i / channels / small.width))[i % channels]!) });
const pixel = (pixels: Uint8Array, x: number, y: number) => [...pixels.subarray((y * small.width + x) * 4).subarray(0, 4)];
const rail = [200, 150, 60], bear = [240, 240, 250], sea = [20, 60, 160];
const inRail = (y: number) => y >= 16 && y < 28, hides = (x: number) => x >= 20 && x < 44;
const bearScene = (gap: (x: number, y: number) => boolean) => ({
  concept: each(3, (x, y) => hides(x) ? bear : inRail(y) ? rail : sea), background: each(3, () => sea),
  foreground: each(1, x => [hides(x) ? 255 : 0]), reelMask: each(1, () => [0]),
  frame: { coverage: each(1, (x, y) => [inRail(y) && !gap(x, y) ? 255 : 0]), fill: each(3, () => rail) } });
/** Every place of the small picture where a layer changed. */
const places = (old: Uint8Array, now: Uint8Array) => Array.from({ length: small.width * small.height }, (_, i) => [i % small.width, Math.floor(i / small.width)] as const)
  .filter(([x, y]) => String(pixel(old, x, y)) !== String(pixel(now, x, y)));

void test('a Frame is shown to the model alone, without the marked part, and its empty backdrop fills nothing', () => {
  const input = bearScene(hides);
  const marks = [stroke('keep', 8, [16, 21], [48, 21])], { source, regions } = fillRequest(input, 'frame', marks)!;
  assert.deepEqual([pixel(source, 4, 20), pixel(source, 32, 20), pixel(source, 4, 4)], [[...rail, 255], [128, 128, 128, 255], [128, 128, 128, 255]]);
  assert.ok(regions.length);
  // The model continues the rail, a little lighter all over, and leaves the rest empty.
  const picture = each(4, (_, y) => inRail(y) ? [206, 156, 66, 255] : [131, 126, 128, 255]).pixels;
  const { layers, share } = fillLayer(input, 'frame', marks, picture)!;
  const [red, , , alpha] = pixel(layers.frame!, 32, 21);
  assert.ok(alpha === 255 && red! < 205, `in the shade of the rail beside it, ${red}`);
  assert.equal(pixel(layers.frame!, 32, 14)[3], 0, 'marked, and left empty');
  assert.ok(share > .3 && share < 1, String(share));
  assert.equal(fillLayer(input, 'frame', marks, source)!.share, 0);
});

void test('gray that the model leaves inside the Frame stays a gap, and the picture it was given changes nothing', () => {
  const inGap = (x: number, y: number) => x >= 29 && x < 36 && y >= 19 && y < 25, input = bearScene(inGap);
  const before = splitLayers(input).frame!, marks = [stroke('keep', 4, [32, 22])];
  const same = fillLayer(input, 'frame', marks, fillRequest(input, 'frame', marks)!.source)!;
  assert.deepEqual([pixel(same.layers.frame!, 32, 21)[3], places(before, same.layers.frame!), same.share], [0, [], 0]);
  // The whole picture comes back a shade lighter, which matching takes away again.
  const lighter = fillRequest(input, 'frame', marks)!.source.map((value, i) => i % 4 === 3 ? value : value + 5);
  const light = fillLayer(input, 'frame', marks, lighter)!;
  assert.deepEqual([pixel(light.layers.frame!, 32, 21)[3], places(before, light.layers.frame!), light.share], [0, [], 0]);
  // With a model's own noise, and the rail completed all round.
  const picture = each(4, (x, y) => inGap(x, y) ? [128 + x % 4, 125 + y % 6, 127, 255] : inRail(y) ? [...rail, 255] : [128, 128, 128, 255]).pixels;
  const { layers } = fillLayer(input, 'frame', [stroke('keep', 9, [32, 22])], picture)!;
  for (const [x, y] of [[29, 19], [32, 21], [35, 24]] as const) assert.equal(pixel(layers.frame!, x, y)[3], 0, `${x},${y}`);
  assert.deepEqual(pixel(layers.frame!, 26, 21), [...rail, 255]);
  // A silver rail can have that gray too. One such pixel with painted frame all round is the frame's.
  const dotted = each(4, (x, y) => inRail(y) && !(x === 32 && y === 21) ? [...rail, 255] : [128, 128, 128, 255]).pixels;
  assert.equal(pixel(fillLayer(input, 'frame', [stroke('keep', 9, [32, 22])], dotted)!.layers.frame!, 32, 21)[3], 255);
});

void test('a fill changes every marked pixel that is hidden and no other, for thin strokes, taps and Erase too', () => {
  const input = bearScene(() => false), color = [250, 0, 200], picture = each(4, () => [...color, 255]).pixels;
  const old = splitLayers(input).background;
  const cases: Record<string, Marks> = {
    'on both sides of the edge': [stroke('keep', 4, [14, 8], [26, 8])], 'a tap': [stroke('keep', 1, [30.5, 8.5])],
    'an erased line': [stroke('keep', 6, [24, 10], [40, 10]), stroke('remove', 1, [22, 10], [42, 10])],
    'marked again': [stroke('keep', 4, [30, 8]), stroke('remove', 6, [30, 8]), stroke('keep', 2, [32, 8])],
  };
  for (const [name, marks] of Object.entries(cases)) {
    const now = fillLayer(input, 'background', marks, picture)!.layers.background;
    const wanted = Array.from({ length: small.width * small.height }, (_, i) => [i % small.width, Math.floor(i / small.width)] as const).filter(([x, y]) => hides(x) && brushed(marks, x, y));
    assert.ok(wanted.length, name);
    assert.deepEqual(places(old, now), wanted, name);
    for (const [x, y] of wanted) assert.ok(Math.abs(pixel(now, x, y)[0]! - color[0]!) <= Math.abs(sea[0]! - color[0]!) / 2 + 1, `${name} ${x},${y}`);
  }
  // It ends beside the hidden part, whose first column is 20.
  assert.equal(fillRequest(input, 'background', [stroke('keep', 4, [10, 8], [15.9, 8])]), undefined);
});

void test('a patch that a fill leaves smoother than the scenery around it is told once', () => {
  const large = { width: 320, height: 240 }, hidden = (x: number, y: number) => x >= 60 && x < 260 && y >= 40 && y < 200;
  const paint = (channels: number, value: (x: number, y: number) => readonly number[]) => ({ ...large,
    pixels: Uint8Array.from({ length: large.width * large.height * channels }, (_, i) => value(Math.floor(i / channels) % large.width, Math.floor(i / channels / large.width))[i % channels]!) });
  const leaves = (x: number, y: number) => (x + y) % 2 ? [60, 120, 40] : [110, 170, 90], flat = [85, 145, 65, 255];
  const input = { concept: paint(3, (x, y) => hidden(x, y) ? bear : leaves(x, y)), background: paint(3, leaves), panelFill: paint(3, leaves),
    foreground: paint(1, (x, y) => [hidden(x, y) ? 255 : 0]), reelMask: paint(1, () => [0]) };
  const marks = [stroke('keep', 40, [130, 120], [190, 120])];
  const first = fillLayer(input, 'background', marks, paint(4, () => flat).pixels)!;
  assert.equal(first.smooth, true);
  assert.equal(fillLayer(first.input, 'background', marks, paint(4, () => [140, 90, 60, 255]).pixels)!.smooth, false, 'smooth before');
  assert.equal(fillLayer(input, 'background', marks, paint(4, (x, y) => [...leaves(x + 1, y), 255]).pixels)!.smooth, false, 'textured');
});

void test('a gap in the Frame behind the object is filled, compared, applied, undone and opened again', async t => {
  const { f, r } = await ready(t), first = builtScene(f), before = await drawn(f);
  // Takes the rail away where the left object hides it, as a split does that loses it there.
  const gap = await r.correct('frame', stroke('remove', 7, [122, 190], [122, 300]));
  r.edit(r.use(gap.repaired.id));
  const was = await look(f, gap.repaired);
  assert.equal(was.at('frame', 122, 240)[3], 0);
  const shown = builtScene(f), calls = f.calls.length;

  const marks = [stroke('keep', 9, [122, 185], [122, 260])];
  const { of, layer, fill, repaired } = await r.fill('frame', ...marks);
  const [split] = f.db.read(tx => savedSplits(tx, f.projectId));
  assert.deepEqual([of, layer, fill, f.calls.length - calls], [split!.id, 'frame', true, 1]);
  assert.deepEqual(builtScene(f), shown, 'the scene stays as it was');
  assert.match(f.said()!, /^The Local fill of the Frame is ready\. The scene hasn’t changed\. Select the Frame/);
  const is = await look(f, repaired);
  assert.deepEqual(is.at('frame', 122, 240), [...splitScene.rail, 255]);
  assert.equal(is.at('frame', 122, 290)[3], 0, 'only where it was marked');

  // Nothing that the scene shows changes in any layer, and nothing at all outside the marks.
  const read = async (id: string) => (await readPicture(f.store, f.projectId, id)).pixels;
  const { layers } = gap.repaired;
  const { count, stray } = await changed(f, gap.repaired, repaired, 'frame', marks);
  assert.ok(count > 500 && !stray.length, `${count} ${stray.slice(0, 5).join(' ')}`);
  for (const name of ['background', 'panel'] as const) assert.deepEqual(await read(repaired.layers[name]!), await read(layers[name]!), name);

  const applied = r.edit(r.use(repaired.id));
  assert.ok(near(await drawn(f), before), 'the scene at rest');
  const undone = r.edit(applied.inverse!);
  assert.deepEqual(undone.scene.variants, shown.variants);
  assert.deepEqual(r.edit(undone.inverse!).scene.variants, applied.scene.variants);
  assert.deepEqual(r.list().repairs.map(({ layer, fill }) => [layer, fill]), [['frame', undefined], ['frame', true]]);
  assert.deepEqual(r.edit(r.use(split!.id)).scene.variants, first.variants);
});

/** How many pixels of a layer changed, and those that weren't marked or that the known picture doesn't hide. */
async function changed(f: Parameters<typeof look>[0], from: SavedSplit, to: SavedSplit, name: 'background' | 'panel' | 'frame', marks: Marks, inFront: Marks = []) {
  const read = async (id: string) => (await readPicture(f.store, f.projectId, id)).pixels;
  const old = await read(from.layers[name]!), now = await read(to.layers[name]!);
  // The objects with their soft edge, what the test put in front of them, and for the Background the rails and the Panel too.
  const boxes = [...splitScene.objects.map(({ box }) => box), ...name === 'background' && from.layers.frame ? [splitScene.outer] : []];
  const hidden = (x: number, y: number) => brushed(inFront, x, y) || boxes.some(([left, top, right, bottom]) =>
    x > left * size.width - 4 && x < right * size.width + 3 && y > top * size.height - 4 && y < bottom * size.height + 3);
  const pixels = Array.from({ length: size.width * size.height }, (_, i) => [i % size.width, Math.floor(i / size.width)] as const)
    .filter((_, i) => [0, 1, 2, 3].some(c => old[i * 4 + c] !== now[i * 4 + c]));
  return { count: pixels.length, stray: pixels.filter(([x, y]) => !brushed(marks, x, y) || !hidden(x, y)) };
}

void test('a fill of the Background or the Panel changes only what is hidden, with and without layers of their own', async t => {
  for (const options of [{}, { method: 'one-pass' as const }]) {
    const { f, r } = await ready(t, { ...options, fills: [250, 0, 200] });
    // The Foreground takes a part of the opening, so that it hides some of what is behind the reels.
    const inFront = stroke('keep', 12, [130, 200], [170, 200]), wide = await r.correct('foreground', inFront);
    r.edit(r.use(wide.repaired.id));
    const resting = await drawn(f);
    for (const layer of ['background', 'panel'] as const) {
      if (!wide.repaired.layers[layer]) {
        assert.throws(() => r.askFill(layer, [stroke('keep', 5, [150, 200])]), /This split has no panel of its own\./);
        continue;
      }
      // From the hidden part out over what the scene shows.
      const marks = [stroke('keep', 20, [20, 200], [200, 200])], { repaired } = await r.fill(layer, ...marks);
      const { count, stray } = await changed(f, wide.repaired, repaired, layer, marks, [{ ...inFront, radius: 15 }]);
      assert.ok(count > 500 && !stray.length, `${layer} ${count} ${stray.slice(0, 5).join(' ')}`);
      assert.deepEqual((await look(f, repaired)).at(layer, 150, 200), [250, 0, 200, 255]);
      const back = r.edit(r.use(repaired.id));
      assert.ok(near(await drawn(f), resting), layer);
      r.edit(back.inverse!);
    }
  }
});

void test('a fill behind a soft edge leaves the scene at rest within one level', async t => {
  const { f, r } = await ready(t, { fills: [250, 0, 200] }), before = await drawn(f);
  // The object's own soft edge, all the way round, over scenery and rail.
  for (const layer of ['background', 'frame'] as const) {
    const { repaired } = await r.fill(layer, stroke('keep', 10, [46, 165], [135, 165], [135, 319], [46, 319], [46, 165]));
    const applied = r.edit(r.use(repaired.id));
    assert.ok(near(await drawn(f), before), layer);
    assert.equal(r.edit(applied.inverse!).scene.grid.maskId, builtScene(f).grid.maskId);
  }
});

void test('marks on what the scene shows, a missing model and a useless picture stop with the reason', async t => {
  const { f, r } = await ready(t), scene = builtScene(f), calls = f.calls.length;
  const top = await r.finish(r.askFill('frame', [stroke('keep', 5, [250, 60], [330, 60])]));
  assert.deepEqual([top.job.state, top.result, f.calls.length], ['blocked', null, calls]);
  assert.match(f.said()!, /^The Local fill of the Frame stopped\. Nothing hidden is marked\..* The scene hasn’t changed\.$/);
  const marks = [stroke('keep', 7, [122, 190], [122, 260])];
  f.missing.set('flux-frame-fill', ['flux1-dev-kontext_fp8_scaled.safetensors']);
  const lost = await r.finish(r.askFill('frame', marks));
  assert.deepEqual([lost.job.state, lost.job.blockedReason], ['blocked', 'missing_dependency']);
  assert.match(f.said()!, /Needs FLUX\.1 Kontext, which isn’t installed .*\. The scene hasn’t changed\.$/);
  f.missing.clear();
  // The rail is whole here, so completing it changes nothing. Another try has another seed.
  for (let i = 0; i < 2; i++) {
    const same = await r.finish(r.askFill('frame', marks));
    assert.deepEqual([same.job.state, same.result], ['blocked', null]);
    assert.match(f.said()!, /The image model left the marked area nearly as it was\. Try again for another result/);
  }
  const [first, frame] = f.calls.slice(-2);
  assert.notEqual(first!.seed, frame!.seed);
  assert.deepEqual(frame!.workflow, { id: 'flux-frame-fill', version: 'v1' });
  assert.ok(frame!.operation.kind === 'inpaint' && frame!.operation.prompt.startsWith('Complete the weathered driftwood frame bound with rope.'), JSON.stringify(frame!.operation));
  assert.ok(!/diving bell|coil|harbor/.test(frame!.operation.prompt), 'no object and no scenery');
  // A picture that stays empty where the frame should go fills nothing.
  f.options.fills = [130, 126, 128];
  assert.equal((await r.finish(r.askFill('frame', marks))).job.state, 'blocked');
  f.options.fills = [250, 0, 200];
  await r.fill('background', stroke('keep', 7, [80, 200], [80, 260]));
  assert.deepEqual(f.calls.at(-1)!.workflow, { id: 'flux-layer-fill', version: 'v1' });
  // The packaged worker has no grant for it.
  const id = r.askFill('frame', marks), hosted = creativeWorker(f.db, f.root), ran = f.calls.length;
  assert.ok(await f.turn(hosted));
  assert.deepEqual([(await r.finish(id)).job.state, f.calls.length], ['blocked', ran]);
  assert.match(f.said()!, /isn’t enabled on this worker/);
  // A repeated request is the same one. The same marks as an edge are another.
  const asked = r.askFill('frame', marks, 'one');
  assert.equal(r.askFill('frame', marks, 'one'), asked);
  assert.throws(() => r.ask('frame', marks, 'one'), InvalidTransition);
  for (const wrong of [{ layer: 'foreground', fill: true }, { layer: 'reels', fill: true }, { layer: 'background' }, { layer: 'panel' }, { layer: 'frame', fill: false }]) {
    assert.equal(SubmitRepair.safeParse({ requestId: 'x', revisionId: scene.revisionId, marks, ...wrong }).success, false, JSON.stringify(wrong));
  }
  assert.deepEqual(builtScene(f), scene);
});

void test('a fill belongs to its own split, and recovery checks it', async t => {
  const { f, r } = await ready(t, { fills: [250, 0, 200] }), revision = builtScene(f);
  const marks = [stroke('keep', 7, [122, 190], [122, 260])];
  const { repaired } = await r.fill('frame', ...marks);
  const use = r.use(repaired.id), other = await r.again('combined');
  r.edit(r.use(other.id));
  assert.throws(() => r.edit(use), RevisionMissing);
  assert.throws(() => r.askFill('frame', marks, 'late', revision), RevisionConflict);
  r.edit(r.use(r.list().splits[0]!.id));
  r.edit(r.use(repaired.id));

  const files = new Map<string, Buffer>();
  const store: PrivateStore = { async put(key, file) { files.set(key, await readFile(file)); }, async get(key, file) { await writeFile(file, files.get(key)!); } };
  const target = join(f.directory, 'restored');
  await mkdir(target);
  await restorePoint(await backupPoint(f.directory, store), target, store);
  const layers = Object.values(repaired.layers), named = f.db.read(tx => getArtwork(tx, f.projectId, repaired.layers.frame!)).settings.fill;
  assert.ok(typeof named === 'string');
  const change = (sql: string | string[], ...values: string[]) => {
    const db = openDatabase(join(target, 'scenaria.sqlite'));
    try {
      assert.doesNotThrow(() => validateInventory(db));
      assert.deepEqual(db.read(tx => finishedSplits(tx, r.scope)), r.list());
      db.write(tx => {
        for (const one of [sql].flat()) tx.run(one, ...values);
        const { result } = readJob(tx, f.projectId, job);
        assert.ok(result?.kind === 'repair');
        assert.throws(() => validateRepair(tx, getJob(tx, f.projectId, job)!, result), RecoveryError, String(sql));
        throw new Error('undo');
      });
    } catch (error) {
      if (!(error instanceof Error && error.message === 'undo')) throw error;
    } finally { db.close(); }
  };
  const job = String(f.db.read(tx => tx.get(`SELECT job FROM job_results WHERE result ->> '$.repaired.id'=?`, repaired.id))!.job);
  // A fill that says it is an edge, a layer that can't have one, and a job that asked for an edge.
  change(`UPDATE job_results SET result=json_remove(result,'$.fill') WHERE job=?`, job);
  change(`UPDATE job_results SET result=json_set(result,'$.layer','background') WHERE job=?`, job);
  change(`UPDATE worker_jobs SET job=json_remove(job,'$.payload.fill') WHERE id=?`, job);
  // The model's own picture: its record gone, another project's or no fill's, and named by no layer or by only some.
  change('DELETE FROM artwork_variants WHERE id=?', named);
  change([`INSERT INTO artwork_files SELECT 'another', id, batch || 'x', slot, format, width, height, sha256 FROM artwork_files WHERE id=?`,
    `INSERT INTO artwork_variants SELECT 'another', id, record FROM artwork_variants WHERE id=?`,
    `DELETE FROM artwork_variants WHERE id=? AND project<>'another'`], named);
  change(`UPDATE artwork_variants SET record=json_set(record,'$.variant.assetId','concept') WHERE id=?`, named);
  change(`UPDATE artwork_variants SET record=json_remove(record,'$.settings.fill') WHERE id=?`, layers[0]!);
  change(`UPDATE artwork_variants SET record=json_set(record,'$.settings.fill','other') WHERE id IN (${layers.map(() => '?').join()})`, ...layers);
});

void test('an edge that names a fill’s picture is refused in recovery', async t => {
  const { f, r } = await ready(t), { repaired } = await r.correct('foreground', stroke('remove', 5, [80, 200]));
  const check = () => { f.db.read(tx => {
    const row = tx.get(`SELECT job, result FROM job_results WHERE result ->> '$.repaired.id'=?`, repaired.id)!, { result } = readJob(tx, f.projectId, String(row.job));
    assert.ok(result?.kind === 'repair');
    validateRepair(tx, getJob(tx, f.projectId, String(row.job))!, result);
  }); };
  check();
  f.db.write(tx => tx.run(`UPDATE artwork_variants SET record=json_set(record,'$.settings.fill','any') WHERE id=?`, repaired.layers.foreground));
  assert.throws(check, RecoveryError);
});

for (const [when, damage] of [['before the model is asked', unlinkSync], ['while the model runs', (file: string) => { writeFileSync(file, 'damaged'); }]] as const) {
  void test(`a layer’s picture that is lost ${when} stops the fill with the reason, and the worker goes on`, async t => {
    const { f, r } = await ready(t, { fills: [250, 0, 200] }), scene = builtScene(f), calls = f.calls.length;
    const file = savedFile(f, f.db.read(tx => savedSplits(tx, f.projectId))[0]!.layers.background), { run } = f.provider;
    if (when === 'while the model runs') f.provider.run = async (input, signal) => {
      const result = await run(input, signal);
      damage(file);
      return result;
    };
    const id = r.askFill('frame', [stroke('keep', 7, [122, 190], [122, 260])]);
    if (when !== 'while the model runs') damage(file);
    const { job, result } = await r.finish(id);
    assert.deepEqual([job.state, job.blockedReason, result, f.calls.length - calls], ['blocked', 'invalid_artwork', null, when === 'while the model runs' ? 1 : 0]);
    assert.match(f.said()!, /^The Local fill of the Frame stopped\. A saved picture is missing or damaged\. The scene hasn’t changed\.$/);
    assert.deepEqual(builtScene(f), scene);
    assert.equal(await f.turn(), false);
  });
}

void test('marks that only come near a hidden part are refused before a job starts', async t => {
  const { f, r } = await ready(t), { revisionId } = builtScene(f);
  const { at } = await look(f, f.db.read(tx => savedSplits(tx, f.projectId))[0]!);
  // Down the left rail to the first row that the object hides.
  let row = 120;
  while (!at('foreground', 122, row)[3]) row++;
  const ask = (y: number) => checkFill(f.db, f.store, r.scope, { requestId: 'near', revisionId, layer: 'frame', fill: true, marks: [stroke('keep', 4, [122, 120], [122, y])] },
    () => Promise.resolve({ status: 'ready', missingFiles: [] }));
  await assert.rejects(ask(row - 4), RepairRefused);
  await ask(row - 3);
});

void test('a fill of the Background that comes out unusually smooth is ready, and Chat says so', async t => {
  const { f, r } = await ready(t, { fills: (x, y) => (Math.floor(x * size.width) + Math.floor(y * size.height)) % 2 ? [60, 120, 40] : [110, 170, 90] });
  const { repaired } = await r.fill('background', stroke('keep', 60, [90, 180], [90, 300]));
  assert.doesNotMatch(f.said()!, /smooth/);
  r.edit(r.use(repaired.id));
  f.options.fills = [85, 145, 65];
  await r.fill('background', ...[78, 90, 102].map(x => stroke('keep', 12, [x, 210], [x, 270])));
  assert.match(f.said()!, /^The Local fill of the Background is ready\. .* A part of the filled area is unusually smooth, so compare it with the scenery around it\.$/);
});
