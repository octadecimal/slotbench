import assert from 'node:assert/strict';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import type { SubmitRepair } from '../../../libs/scenaria/contracts/index.ts';
import { readJob, savedSplits } from '../../../libs/scenaria/jobs/index.ts';
import { splitAgain } from '../../../libs/scenaria/concepts/index.ts';
import { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { getJob, InvalidTransition } from '../../../libs/scenaria/queue/index.ts';
import { compareRevision, editScene, finishedSplits, restore, RevisionConflict, RevisionMissing } from '../../../libs/scenaria/revisions/index.ts';
import type { Change } from '../../../libs/scenaria/revisions/changes.ts';
import { checkReels, swapTo } from '../../../libs/scenaria/scene/index.ts';
import { readPicture } from '../../../libs/scenaria/splits/index.ts';
import type { SavedSplit } from '../../../libs/scenaria/splits/saved.ts';
import { RepairRefused, repairSplit } from '../../../libs/scenaria/splits/repair-request.ts';
import { RecoveryError, validateRepair } from '../hosted/links.ts';
import { backupPoint, restorePoint, validateInventory, type PrivateStore } from '../hosted/recovery.ts';
import { renderBuild } from '../worker/build.ts';
import { builtScene, splitSetup, splitSize as size, type SplitSetup } from './split-setup.ts';

type Marks = SubmitRepair['marks'];
const stroke = (mode: Marks[number]['mode'], radius: number, ...points: [number, number][]): Marks[number] =>
  ({ mode, radius, points: points.map(([x, y]) => ({ x, y })) });

function repairs(f: SplitSetup) {
  const scope = { ownerId: f.ownerId, projectId: f.projectId };
  let count = 0;
  const ask = (layer: SubmitRepair['layer'], marks: Marks, requestId = 'repair-' + ++count, { revisionId } = builtScene(f)) =>
    f.db.write(tx => repairSplit(tx, scope, { requestId, revisionId, layer, marks })).id;
  const finish = async (id: string) => {
    assert.ok(await f.turn());
    return f.db.read(tx => ({ job: getJob(tx, f.projectId, id)!, result: readJob(tx, f.projectId, id).result }));
  };
  const list = () => f.db.read(tx => finishedSplits(tx, scope));
  const edit = (change: Change, expectedRevision = builtScene(f).revisionId) => f.db.write(tx => editScene(tx, scope,
    { ...change, commandId: 'edit-' + ++count, expectedRevision }, { actor: 'artist' }));
  const use = (id: string): Change => {
    const { splits, repairs, last } = list();
    return { target: 'reels', edit: swapTo(builtScene(f), [...splits, ...repairs].find(offer => offer.id === id)!, last) };
  };
  /** Asks for a correction and waits for its candidate. */
  const correct = async (layer: SubmitRepair['layer'], ...marks: Marks) => {
    const { job, result } = await finish(ask(layer, marks));
    assert.equal(job.state, 'completed', f.said());
    assert.ok(result?.kind === 'repair');
    return result;
  };
  const again = async (method: 'combined' | 'one-pass') => {
    const id = f.db.write(tx => splitAgain(tx, f.project, { requestId: 'again-' + ++count, method }, true)).id;
    const state = () => f.db.read(tx => getJob(tx, f.projectId, id))!.state;
    for (let i = 0; i < 24 && state() !== 'completed'; i++) assert.ok(await f.turn(), state());
    return list().splits.at(-1)!;
  };
  return { scope, ask, finish, correct, again, list, edit, use };
}
type Name = keyof SavedSplit['layers'];

/** The pixels of a split's layers and mask at one place of the picture. */
async function look(f: SplitSetup, split: SavedSplit) {
  const read = async (id: string | undefined) => id ? (await readPicture(f.store, f.projectId, id)).pixels : undefined;
  const pixels = { background: await read(split.layers.background), panel: await read(split.layers.panel),
    frame: await read(split.layers.frame), foreground: await read(split.layers.foreground) };
  const mask = (await read(split.input.reelMask))!, concept = (await read(split.conceptId))!;
  return { mask, at: (name: Name | 'concept', x: number, y: number) =>
    [...(name === 'concept' ? concept : pixels[name]!).subarray((y * size.width + x) * 4).subarray(0, 4)] };
}

async function drawn(f: SplitSetup) {
  return (await renderBuild(f.store, builtScene(f))).rgba;
}
const near = (a: Uint8Array | Buffer, b: Uint8Array | Buffer, levels = 1) => a.every((value, i) => Math.abs(value - b[i]!) <= levels);
/** One built scene. The synthetic picture has an object from x 46 to 135 and y 165 to 319 in front of a rail that starts at x 115. */
async function ready(t: TestContext, options: Parameters<typeof splitSetup>[1] = {}) {
  const f = await splitSetup(t, options);
  await f.until(() => f.job().state === 'completed');
  return { f, r: repairs(f) };
}

void test('a Remove mark takes a strip off the Foreground, and every layer is applied, undone and restored together', async t => {
  const { f, r } = await ready(t), first = builtScene(f), before = await drawn(f);
  const { of, repaired } = await r.correct('foreground', stroke('remove', 9, [50, 200], [130, 200]));
  assert.deepEqual(builtScene(f), first, 'the scene stays as it was');
  assert.match(f.said()!, /^The new edge of the Foreground is ready\. The scene hasn’t changed\./);
  const [split, ...others] = f.db.read(tx => savedSplits(tx, f.projectId));
  assert.deepEqual([others, r.list().splits.length], [[], 1], 'a correction isn’t a split');
  assert.deepEqual(r.list().repairs.map(repair => [repair.of, repair.layer]), [[split!.id, 'foreground']]);
  assert.equal(of, split!.id);
  assert.notEqual(repaired.input.reelMask, split!.input.reelMask, 'the mask tells which layers a scene shows');

  // The strip left the Foreground, and the layer behind shows the concept there.
  const was = await look(f, split!), is = await look(f, repaired);
  assert.equal(was.at('foreground', 80, 200)[3], 255);
  assert.equal(is.at('foreground', 80, 200)[3], 0);
  assert.deepEqual(is.at('background', 80, 200), is.at('concept', 80, 200));
  assert.deepEqual(is.at('frame', 125, 200), is.at('concept', 125, 200));
  assert.deepEqual(is.at('background', 80, 260), was.at('background', 80, 260), 'nothing else moves');

  const applied = r.edit(r.use(repaired.id));
  assert.equal(applied.scene.grid.maskId, repaired.input.reelMask);
  assert.deepEqual(applied.scene.variants.map(v => v.id), Object.values(repaired.layers));
  assert.ok(near(await drawn(f), before));
  const undone = r.edit(applied.inverse!);
  assert.deepEqual([undone.scene.variants, undone.scene.grid], [first.variants, first.grid]);
  assert.deepEqual(r.edit(undone.inverse!).scene.variants, applied.scene.variants);
  assert.deepEqual(r.edit(r.use(split!.id)).scene.variants, first.variants, 'Restore Original');
});

void test('Keep marks bring back what Remove marks took, on the candidate that is in the scene', async t => {
  const { f, r } = await ready(t), before = await drawn(f);
  const { of, repaired } = await r.correct('foreground', stroke('remove', 9, [50, 200], [130, 200]));
  r.edit(r.use(repaired.id));
  const second = await r.correct('foreground', stroke('keep', 12, [50, 200], [125, 200]), stroke('remove', 4, [80, 260]));
  assert.equal(second.of, of, 'both correct the same split');
  const is = await look(f, second.repaired);
  assert.equal(is.at('foreground', 80, 200)[3], 255);
  assert.deepEqual(is.at('foreground', 80, 200), is.at('concept', 80, 200));
  assert.equal(is.at('foreground', 80, 260)[3], 0);
  r.edit(r.use(second.repaired.id));
  assert.ok(near(await drawn(f), before));

  // The later of two marks wins where they cross.
  const crossed = await look(f, (await r.correct('foreground', stroke('remove', 6, [60, 230], [120, 230]), stroke('keep', 6, [90, 215], [90, 245]))).repaired);
  assert.equal(crossed.at('foreground', 65, 230)[3], 0);
  assert.equal(crossed.at('foreground', 90, 230)[3], 255);
});

void test('marks give the Frame a part back, take one off, and never touch the reel area', async t => {
  const { f, r } = await ready(t), before = await drawn(f), [split] = f.db.read(tx => savedSplits(tx, f.projectId));
  const was = await look(f, split!);
  const off = await look(f, (await r.correct('frame', stroke('remove', 5, [250, 60], [330, 60]))).repaired);
  assert.equal(was.at('frame', 290, 60)[3], 255);
  assert.equal(off.at('frame', 290, 60)[3], 0);
  assert.deepEqual(off.at('background', 290, 60), off.at('concept', 290, 60));
  assert.deepEqual(off.mask, was.mask);
  // The left object covers the rail here. Kept for the Frame, the concept's pixels are the Frame's.
  const { repaired } = await r.correct('frame', stroke('keep', 4, [125, 200], [125, 230]));
  const on = await look(f, repaired);
  assert.equal(on.at('foreground', 125, 215)[3], 0);
  assert.deepEqual(on.at('frame', 125, 215), on.at('concept', 125, 215));
  assert.deepEqual(on.mask, was.mask);
  r.edit(r.use(repaired.id));
  assert.ok(near(await drawn(f), before));
});

void test('a corrected reel area passes the pass rule at rest and mid-spin, with and without a Panel', async t => {
  for (const options of [{}, { method: 'one-pass' as const }]) {
    const { f, r } = await ready(t, options), before = await drawn(f), { grid } = builtScene(f);
    // The opening runs from x 141 to 435 and y 76 to 255.
    for (const mark of [stroke('remove', 5, [200, 78], [380, 78]), stroke('keep', 5, [200, 73], [380, 73])]) {
      const { repaired, layer } = await r.correct('reels', mark);
      assert.equal(layer, 'reels');
      const [split] = f.db.read(tx => savedSplits(tx, f.projectId)), was = await look(f, split!), is = await look(f, repaired);
      const y = mark.mode === 'remove' ? 79 : 72;
      assert.deepEqual([was.mask[y * size.width + 290], is.mask[y * size.width + 290]], mark.mode === 'remove' ? [255, 0] : [0, 255]);
      for (const offset of [0, .5]) assert.equal(checkReels({ grid, size, mask: is.mask, offset }).passes, true);
      if (split!.layers.frame) assert.deepEqual(is.at('frame', 290, y)[3], mark.mode === 'remove' ? 255 : 0, 'what the reels give up is the Frame’s');
      const applied = r.edit(r.use(repaired.id));
      // Away from the symbols the picture is the concept's, as before.
      const after = await drawn(f), row = (y > 75 ? 66 : 60) * size.width * 4;
      assert.ok(near(after.subarray(0, row), before.subarray(0, row)));
      r.edit(applied.inverse!);
    }
  }
});

void test('a corrected reel area stays one whole opening inside the frame', async t => {
  const { f, r } = await ready(t), before = builtScene(f);
  // The top rail runs from y 50 to 75.
  const stops: [string, Marks[number], RegExp][] = [
    ['a part of its own above the frame', stroke('keep', 10, [290, 30]), /in separate parts\. Join them with Keep/],
    ['a cut from side to side', stroke('remove', 6, [120, 165], [460, 165]), /in separate parts\. Join them with Keep/],
    ['a hole', stroke('remove', 8, [290, 165]), /a hole in the reel area\. Fill it with Keep/],
    ['a speck', stroke('remove', 2, [290, 165]), /a hole in the reel area/],
    ['a speck above the frame', stroke('keep', 2, [290, 30]), /in separate parts/],
    ['a thin line well inside', stroke('remove', 2, [200, 100], [380, 100]), /a hole in the reel area/],
    ['a way out over the rail', stroke('keep', 8, [290, 85], [290, 20]), /break through the frame\. Leave some of the frame/],
    ['a narrow way out over the rail', stroke('keep', 8, [290, 85], [290, 51]), /break through the frame\. Leave some of the frame/],
    ['a thin line out over the rail', stroke('keep', 1, [290, 85], [290, 40]), /break through the frame\. Leave some of the frame/],
    ['the whole width of the rail', stroke('keep', 14, [290, 80], [290, 56]), /break through the frame\. Leave some of the frame/],
  ];
  for (const [name, mark, reason] of stops) {
    const { job, result } = await r.finish(r.ask('reels', [mark]));
    assert.deepEqual([job.state, result], ['blocked', null], name);
    assert.match(f.said()!, reason, name);
  }
  assert.deepEqual(builtScene(f), before);
  // Most of the rail's width can go.
  await r.correct('reels', stroke('keep', 8, [290, 80], [290, 66]));
  // A stroke that misses the edge by a little leaves no sliver of its own.
  const { repaired } = await r.correct('reels', stroke('remove', 5, [200, 85], [380, 85]));
  const is = await look(f, repaired);
  for (let y = 70; y < 85; y++) assert.equal(is.mask[y * size.width + 290], 0, `row ${y}`);
  // Nor does the default brush, which is this thin here, wherever it runs beside the edge.
  for (const y of [77, 79, 81]) {
    const thin = await look(f, (await r.correct('reels', stroke('remove', 2, [146, y], [430, y]))).repaired);
    for (let row = 70; row <= y; row++) assert.equal(thin.mask[row * size.width + 290], 0, `row ${row} of ${y}`);
  }
  // What was cut off can be filled in the same correction.
  await r.correct('reels', stroke('keep', 4, [200, 62], [380, 62]), stroke('keep', 6, [200, 70], [380, 70]));
});

void test('a thin rail that nothing hides still closes the frame', async t => {
  // The top rail is 6 px wide, from y 101 to 106.
  const { f, r } = await ready(t, { method: 'one-pass', splitsFrame: true, size: { width: 1152, height: 672 }, opening: [.245, 107 / 672, .755, .76] });
  const { job } = await r.finish(r.ask('reels', [stroke('keep', 10, [580, 106])]));
  assert.equal(job.state, 'blocked');
  assert.match(f.said()!, /break through the frame\. Leave some of the frame/);
  // Up to the middle of the rail is fine.
  await r.correct('reels', stroke('keep', 4, [540, 108], [620, 108]));
});

void test('corrections one after another don’t take the reel area out of the frame', async t => {
  const { f, r } = await ready(t), [split] = f.db.read(tx => savedSplits(tx, f.projectId)), was = await look(f, split!);
  let refused = 0;
  for (let y = 70; y > 30; y -= 6) {
    const { job, result } = await r.finish(r.ask('reels', [stroke('keep', 5, [290, y + 12], [290, y])]));
    if (result?.kind !== 'repair') {
      assert.equal(job.state, 'blocked');
      assert.match(f.said()!, /break through the frame/);
      refused++;
      continue;
    }
    r.edit(r.use(result.repaired.id));
    const is = await look(f, result.repaired);
    for (let row = 0; row < 76; row++) if (is.mask[row * size.width + 290]! >= 128) assert.ok(was.at('frame', 290, row)[3]! >= 128, `row ${row} after ${y}`);
  }
  assert.ok(refused > 2);
});

void test('a mark is never undone without saying so', async t => {
  const { f, r } = await ready(t);
  const stops: [string, Marks, RegExp][] = [
    ['a Keep line inside what Remove cut off', [stroke('remove', 2, [180, 83], [380, 83]), stroke('keep', 2, [240, 79], [350, 79])], /in separate parts\. Join them with Keep/],
    ['a Remove spot in what Keep closed in', [stroke('keep', 2, [280, 77], [280, 57], [300, 57], [300, 77]), stroke('remove', 2, [290, 62])], /a hole in the reel area\. Fill it with Keep/],
  ];
  for (const [name, marks, reason] of stops) {
    const { job } = await r.finish(r.ask('reels', marks));
    assert.equal(job.state, 'blocked', name);
    assert.match(f.said()!, reason, name);
  }
});

void test('what a smaller opening gives up moves with a Frame that has no Panel', async t => {
  const { f, r } = await ready(t, { method: 'one-pass', splitsFrame: true });
  const [split] = f.db.read(tx => savedSplits(tx, f.projectId));
  assert.ok(split!.layers.frame && !split!.layers.panel);
  for (const mark of [stroke('remove', 5, [200, 78], [380, 78]), stroke('remove', 14, [200, 78], [380, 78])]) {
    const is = await look(f, (await r.correct('reels', mark)).repaired);
    let y = 60;
    for (; is.mask[y * size.width + 290]! < 255; y++) {
      assert.ok(is.at('frame', 290, y)[3]! + is.mask[y * size.width + 290]! >= 254, `row ${y}`);
      if (!is.mask[y * size.width + 290]) assert.deepEqual(is.at('frame', 290, y), is.at('concept', 290, y));
    }
    assert.ok(y > 78);
  }
});

void test('a Frame mark changes nothing where the reel area leaves no Frame', async t => {
  const { f, r } = await ready(t), [split] = f.db.read(tx => savedSplits(tx, f.projectId)), was = await look(f, split!);
  for (const mode of ['keep', 'remove'] as const) {
    assert.equal((await r.finish(r.ask('frame', [stroke(mode, 6, [250, 160], [330, 160])]))).job.state, 'blocked', mode);
    assert.match(f.said()!, /The marks don’t change this edge\./);
  }
  // A mark that also crosses the rail changes only the rail.
  const is = await look(f, (await r.correct('frame', stroke('remove', 5, [290, 55], [290, 160]))).repaired);
  assert.equal(is.at('frame', 290, 60)[3], 0);
  for (let y = 80; y < 180; y++) for (let x = 270; x < 310; x++) for (const name of ['background', 'frame'] as const) {
    assert.deepEqual(is.at(name, x, y), was.at(name, x, y), `${name} ${x},${y}`);
  }
});

void test('marks that can’t be used stop with the reason, and the scene stays', async t => {
  const { f, r } = await ready(t), before = builtScene(f);
  const stops: [SubmitRepair['layer'], Marks, RegExp][] = [
    ['foreground', [stroke('remove', 5, [300, 20])], /The marks don’t change this edge\./],
    ['frame', [stroke('keep', 3, [290, 60])], /The marks don’t change this edge\./],
    ['reels', [stroke('remove', 120, [140, 165], [440, 165])], /The marks leave no reel area\./],
  ];
  for (const [layer, marks, reason] of stops) {
    const { job, result } = await r.finish(r.ask(layer, marks));
    assert.deepEqual([job.state, result], ['blocked', null]);
    assert.match(f.said()!, reason);
    assert.match(f.said()!, /The scene hasn’t changed\.$/);
  }
  assert.throws(() => r.ask('foreground', [stroke('remove', 300, ...Array.from({ length: 400 }, (_, i): [number, number] => [i % 2 * 570, i % 300]))]), RepairRefused);
  const id = r.ask('foreground', [stroke('remove', 5, [80, 200])], 'one');
  assert.equal(r.ask('foreground', [stroke('remove', 5, [80, 200])], 'one'), id, 'a repeated request gets its first answer');
  assert.throws(() => r.ask('foreground', [stroke('remove', 6, [80, 200])], 'one'), InvalidTransition);
  assert.deepEqual(builtScene(f), before);

  const frameless = await ready(t, { method: 'one-pass' });
  assert.throws(() => frameless.r.ask('frame', [stroke('remove', 5, [290, 60])]), /no frame of its own/);
});

void test('a correction is applied only while its own split is shown, and History and recovery keep both', async t => {
  const { f, r } = await ready(t), original = builtScene(f);
  const { repaired } = await r.correct('foreground', stroke('remove', 9, [50, 200], [130, 200]));
  const other = await r.again('combined');
  const use = r.use(repaired.id);
  const shown = r.edit(r.use(other.id)).scene;
  assert.throws(() => r.edit(use), RevisionMissing);
  assert.throws(() => r.edit(r.use(repaired.id)), RevisionMissing);
  // The marks were made on the first split, so they are refused on this one.
  const marks = [stroke('remove', 5, [80, 200])];
  assert.throws(() => f.db.write(tx => repairSplit(tx, r.scope, { requestId: 'late', revisionId: original.revisionId, layer: 'foreground', marks })), RevisionConflict);

  r.edit(r.use(r.list().splits[0]!.id));
  const applied = r.edit(r.use(repaired.id));
  // From one of its corrections, too.
  const second = await r.correct('foreground', stroke('keep', 9, [50, 200], [130, 200]));
  r.edit(r.use(second.repaired.id));
  r.edit(r.use(repaired.id));
  // Undo and History go back to it from any split.
  const away = r.edit(r.use(other.id));
  assert.equal(away.scene.grid.maskId, shown.grid.maskId);
  assert.equal(r.edit(away.inverse!).scene.grid.maskId, repaired.input.reelMask);
  r.edit(r.use(other.id));
  const go = (revisionId: string) => {
    const expectedRevision = builtScene(f).revisionId;
    const { changes } = f.db.read(tx => compareRevision(tx, r.scope, revisionId));
    f.db.write(tx => restore(tx, r.scope, { commandId: 'restore-' + expectedRevision, expectedRevision, revisionId }));
    return changes!.map(({ edit }) => edit.type);
  };
  assert.deepEqual(go(applied.scene.revisionId), ['SwapSplit']);
  assert.deepEqual(builtScene(f).variants, applied.scene.variants);
  assert.deepEqual(go(original.revisionId), ['SwapSplit']);
  assert.deepEqual(builtScene(f).variants, original.variants);

  // Two that no version of the scene has shown, one on a split without a Frame.
  const { repaired: spare } = await r.correct('foreground', stroke('remove', 5, [80, 200]));
  const plain = await r.again('one-pass');
  assert.equal(plain.layers.frame, undefined);
  r.edit(r.use(plain.id));
  const { repaired: frameless } = await r.correct('foreground', stroke('remove', 5, [80, 200]));

  const files = new Map<string, Buffer>();
  const store: PrivateStore = { async put(key, file) { files.set(key, await readFile(file)); }, async get(key, file) { await writeFile(file, files.get(key)!); } };
  const target = join(f.directory, 'restored');
  await mkdir(target);
  await restorePoint(await backupPoint(f.directory, store), target, store);
  const file = join(target, 'scenaria.sqlite');
  const open = <T>(path: string, work: (db: ReturnType<typeof openDatabase>) => T) => {
    const db = openDatabase(path);
    try { return work(db); } finally { db.close(); }
  };
  assert.deepEqual(open(file, db => db.read(tx => finishedSplits(tx, r.scope))), r.list());
  // Each damage alone makes the point unusable.
  const wrong = /Corrected split does not match its job/;
  const setMask = `UPDATE job_results SET result=json_set(result,'$.repaired.input.reelMask',?) WHERE result ->> '$.repaired.id'='${spare.id}'`;
  const damages: [string, string, string, RegExp?][] = [
    ['another correction’s mask', setMask, second.repaired.input.reelMask, wrong],
    ['no Frame, though its split has one', `UPDATE job_results SET result=json_remove(result,'$.repaired.layers.frame','$.repaired.input.frame')
      WHERE result ->> '$.repaired.id'=?`, spare.id, wrong],
    ['no Panel, though its split has one', `UPDATE job_results SET result=json_remove(result,'$.repaired.layers.panel','$.repaired.input.panel')
      WHERE result ->> '$.repaired.id'=?`, spare.id, wrong],
    ['the Frame of a split without one', `UPDATE job_results SET result=json_set(result,'$.layer','frame') WHERE result ->> '$.repaired.id'=?`, frameless.id, wrong],
    ['the split it corrects', `UPDATE job_results SET result=json_set(result,'$.of',?) WHERE result ->> '$.kind'='repair'`, other.id],
    ['its layer', `UPDATE worker_jobs SET job=json_set(job,'$.payload.layer',?) WHERE job ->> '$.payload.kind'='repairSplit'`, 'frame'],
    ['its way to split', `UPDATE job_results SET result=json_set(result,'$.repaired.method',?) WHERE result ->> '$.kind'='repair'`, 'one-pass'],
    ['the record of a layer', 'DELETE FROM artwork_variants WHERE id=?', second.repaired.layers.frame!],
    ['its result', `DELETE FROM job_results WHERE result ->> '$.repaired.id'=?`, repaired.id],
  ];
  // The scene has shown its split's own mask, so History refuses that one too, before this check.
  const shared = join(target, 'shared.sqlite');
  await copyFile(file, shared);
  open(shared, db => {
    const check = () => db.read(tx => {
      const id = String(tx.get(`SELECT job FROM job_results WHERE result ->> '$.repaired.id'=?`, spare.id)!.job), { result } = readJob(tx, f.projectId, id);
      assert.ok(result?.kind === 'repair');
      validateRepair(tx, getJob(tx, f.projectId, id)!, result);
    });
    check();
    db.write(tx => tx.run(setMask, r.list().splits[0]!.maskId));
    assert.throws(check, RecoveryError);
  });
  for (const [name, sql, value, reason] of damages) {
    const copy = join(target, 'damaged.sqlite');
    await copyFile(file, copy);
    open(copy, db => {
      validateInventory(db);
      db.write(tx => {
        tx.run(sql, value);
        if (value === frameless.id) tx.run(`UPDATE worker_jobs SET job=json_set(job,'$.payload.layer','frame') WHERE id=(SELECT job FROM job_results WHERE result ->> '$.repaired.id'=?)`, value);
      });
      assert.throws(() => validateInventory(db), reason ?? Error, name);
    });
  }
});
