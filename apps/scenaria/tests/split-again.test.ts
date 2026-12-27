import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { splitAgain, SplitRefused } from '../../../libs/scenaria/concepts/index.ts';
import { JobPayload, JobResult, type BuiltScene } from '../../../libs/scenaria/contracts/index.ts';
import { readJob } from '../../../libs/scenaria/jobs/index.ts';
import { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { controlJob, getJob, InvalidTransition } from '../../../libs/scenaria/queue/index.ts';
import { compareRevision, editScene, finishedSplits, restore, RevisionConflict, RevisionMissing } from '../../../libs/scenaria/revisions/index.ts';
import { restoreScene, type Change } from '../../../libs/scenaria/revisions/changes.ts';
import { lastShown, LockError, showSplit, swapTo, type SwapSplit } from '../../../libs/scenaria/scene/index.ts';
import { backupPoint, restorePoint, validateInventory, type PrivateStore } from '../hosted/recovery.ts';
import { readPicture } from '../../../libs/scenaria/splits/index.ts';
import type { SplitMethod } from '../../../libs/scenaria/splits/saved.ts';
import { renderBuild } from '../worker/build.ts';
import { near, splitScene } from './split-model.ts';
import { builtScene, splitSetup, splitSize, type SplitSetup } from './split-setup.ts';

function again(f: SplitSetup) {
  const scope = { ownerId: f.ownerId, projectId: f.projectId };
  let count = 0;
  const start = (method: SplitMethod, requestId = 'again-' + ++count) => f.db.write(tx => splitAgain(tx, f.project, { requestId, method }, true)).id;
  const job = (id: string) => f.db.read(tx => getJob(tx, f.projectId, id))!;
  const finish = async (id: string) => {
    for (let i = 0; i < 24 && ['queued', 'waiting', 'running'].includes(job(id).state); i++) assert.ok(await f.turn());
    return job(id);
  };
  const list = () => f.db.read(tx => finishedSplits(tx, scope));
  const edit = (change: Change, expectedRevision = builtScene(f).revisionId) => f.db.write(tx => editScene(tx, scope,
    { ...change, commandId: 'edit-' + ++count, expectedRevision }, { actor: 'artist' }));
  /** Sends a locked change again with the confirmation it asks for. */
  const confirm = (change: Change) => {
    const command = { ...change, commandId: 'edit-' + ++count, expectedRevision: builtScene(f).revisionId };
    const send = (confirmation?: string) => f.db.write(tx => editScene(tx, scope, command, { actor: 'artist', confirmation }));
    let confirmation: string | undefined;
    assert.throws(() => send(), error => error instanceof LockError && Boolean(confirmation = error.confirmation));
    // The API refuses a longer request.
    assert.ok(JSON.stringify({ command, confirmation }).length < 16 * 1024);
    return send(confirmation);
  };
  const swap = (index: number): Change => ({ target: 'reels', edit: swapTo(builtScene(f), list().splits.at(index)!, list().last) });
  return { scope, start, job, finish, list, edit, confirm, swap, result: (id: string) => f.db.read(tx => readJob(tx, f.projectId, id)).result };
}
const content = ({ revisionId, ...scene }: BuiltScene) => { assert.ok(revisionId); return scene; };

void test('a scene is split again, compared, applied, undone and redone', async t => {
  const f = await splitSetup(t);
  await f.until(() => f.job().state === 'completed');
  const s = again(f), first = builtScene(f), before = await renderBuild(f.store, first);
  const id = s.start('combined');
  assert.equal((await s.finish(id)).state, 'completed');
  assert.deepEqual(builtScene(f), first, 'the scene stays as it was');
  const { splits } = s.list();
  assert.equal(splits.length, 2);
  assert.equal(splits[0]!.maskId, first.grid.maskId);
  const applied = s.edit(s.swap(1));
  assert.equal(applied.scene.grid.maskId, splits[1]!.maskId);
  assert.deepEqual(applied.scene.variants.map(v => v.id), [splits[1]!.layers.background, splits[1]!.layers.panel!, splits[1]!.layers.frame!,
    splits[1]!.layers.foreground].map(v => v.id));
  const after = await renderBuild(f.store, applied.scene);
  assert.ok(after.rgba.every((value, i) => Math.abs(value - before.rgba[i]!) <= 2));
  const undone = s.edit(applied.inverse!);
  assert.deepEqual(content(undone.scene), content(first));
  const redone = s.edit(undone.inverse!);
  assert.deepEqual(content(redone.scene), content(applied.scene));
});

void test('splitting again takes off what the split left behind and keeps no copy', async t => {
  const f = await splitSetup(t, { method: 'one-pass', splitsFrame: true, leaves: [0, 1], copies: [0] });
  await f.until(() => f.job().state === 'completed');
  const s = again(f), front = async (index: number) => {
    const { pixels } = await readPicture(f.store, f.projectId, s.list().splits.at(index)!.layers.foreground.id);
    return pixels.filter((_, i) => i % 4 === 3).reduce((sum, value) => sum + (value >= 128 ? 1 : 0), 0);
  };
  assert.equal(await front(0), 0);
  const { length } = f.stages();
  assert.equal((await s.finish(s.start('combined'))).state, 'completed');
  assert.deepEqual(f.stages().slice(length), ['splitImage', 'removeForeground', 'removeForeground', 'reelArea']);
  assert.ok(await front(1) > 0);
  // Applied, the scene shows neither object once its Foreground is hidden.
  const { scene } = s.edit(s.swap(1));
  scene.layouts.landscape.placements[scene.hierarchy.elements.find(e => e.kind === 'foreground')!.id]!.visible = false;
  const { rgba } = await renderBuild(f.store, scene);
  for (const [x, y] of [[.15, .7], [.85, .8]] as const) {
    const at = rgba.subarray((Math.floor(y * splitSize.height) * splitSize.width + Math.floor(x * splitSize.width)) * 4).subarray(0, 3);
    assert.ok(near(at, splitScene.framed(x, y)), `behind ${x},${y}: ${at.join()}`);
  }
});

void test('a Frame and Panel that come back are as the scene last showed them', async t => {
  const f = await splitSetup(t);
  await f.until(() => f.job().state === 'completed');
  const s = again(f);
  s.edit({ target: 'frame', edit: { type: 'SetVisibility', visible: false } });
  await s.finish(s.start('one-pass'));
  const first = builtScene(f);
  s.edit(s.swap(1));
  assert.ok(!builtScene(f).hierarchy.elements.some(e => e.kind === 'frame' || e.kind === 'panel'));
  s.edit(s.swap(0));
  assert.deepEqual(content(builtScene(f)), content(first));
});

void test('a Frame and Panel the scene never showed come in beside the symbols, visible and unlocked', async t => {
  const f = await splitSetup(t, { method: 'one-pass' });
  await f.until(() => f.job().state === 'completed');
  const s = again(f), first = builtScene(f);
  await s.finish(s.start('step-by-step'));
  const { splits, last } = s.list();
  assert.deepEqual(last, {});
  const both = s.edit(s.swap(1));
  const shown = (scene: BuiltScene, id: string) => scene.hierarchy.elements.find(e => e.id === id)!;
  const order = (scene: BuiltScene) => scene.hierarchy.elements.flatMap(e => 'children' in e ? e.children : []);
  assert.deepEqual(order(both.scene), ['frame', 'reels', 'panel']);
  for (const id of ['frame', 'panel']) {
    assert.equal(shown(both.scene, id).lock, undefined);
    const { visible, opacity, scaleX, scaleY, rotation } = both.scene.layouts.landscape.placements[id]!;
    assert.deepEqual({ visible, opacity, scaleX, scaleY, rotation }, { visible: true, opacity: 1, scaleX: 1, scaleY: 1, rotation: 0 });
  }
  assert.deepEqual(content(s.edit(both.inverse!).scene), content(first));

  // Only the Panel has a place to come back to, and the Frame still comes in on the right side of the symbols.
  const known = lastShown(both.scene, 'panel')!;
  const one = structuredClone(first);
  assert.ok(showSplit(one, swapTo(first, splits[1]!, { panel: { ...known, order: ['reels', 'panel'], settings: { ...known.settings, index: 1 } } })));
  assert.deepEqual(order(one), ['frame', 'reels', 'panel']);
});

void test('settings, locks and pivots stay with each layer through swaps, Undo, Redo and History', async t => {
  const f = await splitSetup(t);
  await f.until(() => f.job().state === 'completed');
  const s = again(f), original = builtScene(f);
  const plate = original.hierarchy.elements.find(e => e.kind === 'background')!;
  const front = original.hierarchy.elements.find(e => e.kind === 'foreground')!;
  assert.ok('variantId' in plate && 'variantId' in front);
  const running = s.start('one-pass');
  // Work goes on while it runs.
  s.edit({ target: 'frame', edit: { type: 'MoveElement', position: { x: 300, y: 150 } } });
  s.edit({ target: 'panel', edit: { type: 'ResizeElement', scaleX: 1.2, scaleY: .9 } });
  s.edit({ target: 'frame', edit: { type: 'ReorderElement', siblings: ['frame', 'panel', 'reels'] } });
  s.edit({ target: front.id, edit: { type: 'SetPivot', variantId: front.variantId, pivot: { x: 10, y: 20 } } });
  s.edit({ target: 'reels', edit: { type: 'SetGridOpening', opening: { ...original.grid.opening, x: original.grid.opening.x + 3 } } });
  s.edit({ target: 'frame', edit: { type: 'SetLock', lock: 'layout' } });
  await s.finish(running);
  const edited = builtScene(f);
  assert.equal(edited.layouts.landscape.placements.frame!.position.x, 300);

  // A layout lock only matters for a layer that would leave.
  assert.doesNotThrow(() => s.edit({ target: plate.id, edit: { type: 'SetLock', lock: 'layout' } }));
  const out = s.confirm(s.swap(1));
  assert.deepEqual(out.scene.hierarchy.elements.flatMap(e => 'children' in e ? e.children : []), ['reels']);
  const moved = out.scene.hierarchy.elements.find(e => e.kind === 'foreground')!;
  assert.ok('variantId' in moved);
  assert.deepEqual(moved.pivots, { [moved.variantId]: { x: 10, y: 20 } });
  assert.equal(out.scene.grid.opening.x, original.grid.opening.x + 3);

  const undone = s.edit(out.inverse!);
  edited.hierarchy.elements.find(e => e.id === plate.id)!.lock = 'layout';
  assert.deepEqual(content(undone.scene), content(edited));
  const redone = s.confirm(undone.inverse!);
  assert.deepEqual(content(redone.scene), content(out.scene));

  // Brought back from the list, as after reopening.
  const back = s.edit(s.swap(0));
  assert.deepEqual(content(back.scene), content(undone.scene));

  // An artwork lock on any layer asks, also on one that stays.
  s.edit({ target: 'frame', edit: { type: 'SetLock', lock: null } });
  s.edit({ target: front.id, edit: { type: 'SetLock', lock: 'artwork' } });
  assert.throws(() => s.edit(s.swap(1)), LockError);
  s.edit({ target: front.id, edit: { type: 'SetLock', lock: null } });
  const group = original.hierarchy.elements.find(e => e.kind === 'group')!;
  s.edit({ target: group.id, edit: { type: 'SetLock', lock: 'artwork' } });
  assert.throws(() => s.edit(s.swap(1)), LockError, 'the group of the reels too');
  s.edit({ target: group.id, edit: { type: 'SetLock', lock: null } });

  // History restores each side from the other, first the split and then the rest.
  const go = (revisionId: string) => {
    const expectedRevision = builtScene(f).revisionId;
    const { changes } = f.db.read(tx => compareRevision(tx, s.scope, revisionId));
    f.db.write(tx => restore(tx, s.scope, { commandId: 'restore-' + revisionId + expectedRevision, expectedRevision, revisionId }));
    return changes!.map(({ edit }) => edit.type);
  };
  assert.equal(go(out.scene.revisionId)[0], 'SwapSplit');
  assert.equal(builtScene(f).grid.maskId, out.scene.grid.maskId);
  assert.deepEqual(builtScene(f).hierarchy.elements.map(e => e.id).toSorted(), out.scene.hierarchy.elements.map(e => e.id).toSorted());
  assert.equal(go(original.revisionId)[0], 'SwapSplit');
  assert.deepEqual(builtScene(f).layouts, original.layouts);
  assert.deepEqual(builtScene(f).variants, original.variants);
  assert.deepEqual(builtScene(f).hierarchy.elements.find(e => e.id === 'machine' || e.kind === 'group'), original.hierarchy.elements.find(e => e.kind === 'group'));

  const files = new Map<string, Buffer>();
  const store: PrivateStore = { async put(key, file) { files.set(key, await readFile(file)); }, async get(key, file) { await writeFile(file, files.get(key)!); } };
  const target = join(f.directory, 'restored');
  await mkdir(target);
  await restorePoint(await backupPoint(f.directory, store), target, store);
  const db = openDatabase(join(target, 'scenaria.sqlite'));
  try {
    assert.deepEqual(db.read(tx => finishedSplits(tx, s.scope)), s.list());
    // Each damage alone makes the point unusable.
    const { id, payload } = s.job(running);
    const saved = JobPayload.parse(payload), { result } = f.db.read(tx => readJob(tx, f.projectId, id));
    assert.ok(saved.kind === 'splitAgain' && result?.kind === 'split');
    const damaged = structuredClone(saved);
    damaged.approval.grid.opening.x++;
    db.write(tx => tx.run(`UPDATE worker_jobs SET job=json_set(job,'$.payload',json(?)) WHERE id=?`, JSON.stringify(damaged), id));
    assert.throws(() => validateInventory(db), /Split does not belong to the approved concept/);
    db.write(tx => tx.run(`UPDATE worker_jobs SET job=json_set(job,'$.payload',json(?)) WHERE id=?`, JSON.stringify(saved), id));
    validateInventory(db);
    db.write(tx => tx.run('DELETE FROM job_results WHERE job=?', id));
    assert.throws(() => validateInventory(db), RevisionMissing);
  } finally { db.close(); }
});

void test('recovery needs the record of every layer, also of a split the scene never showed', async t => {
  const f = await splitSetup(t);
  await f.until(() => f.job().state === 'completed');
  const s = again(f);
  await s.finish(s.start('combined'));
  validateInventory(f.db);
  const { foreground } = s.list().splits[1]!.layers;
  f.db.write(tx => tx.run('DELETE FROM artwork_variants WHERE project=? AND id=?', f.projectId, foreground.id));
  assert.throws(() => validateInventory(f.db), /Missing job output/);
});

void test('restoring a version leaves out the locks its Frame and Panel had then', async t => {
  const f = await splitSetup(t);
  await f.until(() => f.job().state === 'completed');
  const s = again(f);
  await s.finish(s.start('one-pass'));
  s.edit({ target: 'frame', edit: { type: 'ReorderElement', siblings: ['frame', 'panel', 'reels'] } });
  const old = s.edit({ target: 'panel', edit: { type: 'SetLock', lock: 'layout' } }).scene;
  s.edit({ target: 'panel', edit: { type: 'SetLock', lock: null } });
  s.edit({ target: 'frame', edit: { type: 'ReorderElement', siblings: ['reels', 'frame', 'panel'] } });
  s.edit(s.swap(1));
  // The layers that come back keep no lock, so nothing stands in the way of their old order.
  const { revisionId } = builtScene(f);
  f.db.write(tx => restore(tx, s.scope, { commandId: 'restore', expectedRevision: revisionId, revisionId: old.revisionId }));
  const { elements } = builtScene(f).hierarchy;
  assert.deepEqual(elements.flatMap(e => 'children' in e ? e.children : []), ['frame', 'panel', 'reels']);
  assert.ok(elements.every(e => e.lock === undefined));

  // A Panel that was locked comes back past a Frame that stayed, in another order.
  const now = structuredClone(old), { layers: { background, frame, foreground } } = s.list().splits[0]!;
  delete now.hierarchy.elements.find(e => e.id === 'panel')!.lock;
  assert.ok(showSplit(now, swapTo(now, { maskId: 'other', layers: { background, frame: frame!, foreground } }, {})));
  for (const e of now.hierarchy.elements) if ('children' in e && e.children.includes('reels')) e.children = ['reels', 'frame'];
  let count = 0;
  const back = restoreScene(now, old, isDeepStrictEqual, 'back', () => 'back-' + ++count).scene;
  assert.deepEqual(back.hierarchy.elements.flatMap(e => 'children' in e ? e.children : []), ['frame', 'panel', 'reels']);
});

void test('a swap has to be one finished split of this project, and only on the version compared', async t => {
  const [f, other] = await Promise.all([splitSetup(t), splitSetup(t)]);
  for (const one of [f, other]) await one.until(() => one.job().state === 'completed');
  const s = again(f);
  await s.finish(s.start('combined'));
  const before = builtScene(f), change = s.swap(1), theirs = again(other).swap(0);
  const swap = (work: (edit: SwapSplit) => void): Change => {
    const copy = structuredClone(change);
    assert.ok(copy.edit.type === 'SwapSplit');
    work(copy.edit);
    return copy;
  };
  const own = s.swap(0).edit;
  assert.ok(own.type === 'SwapSplit' && theirs.edit.type === 'SwapSplit');
  const mixes: Record<string, Change> = {
    mask: swap(edit => { edit.maskId = own.maskId; }),
    layer: swap(edit => { edit.layers.foreground = own.layers.foreground; }),
    frame: swap(edit => { edit.layers.frame = own.layers.frame!; }),
    missing: swap(edit => { delete edit.layers.panel; }),
  };
  for (const [name, mixed] of Object.entries(mixes)) assert.throws(() => s.edit(mixed), RevisionMissing, name);
  // Another project's layers name another concept plan, so they don't even fit.
  assert.throws(() => s.edit(theirs), error => error instanceof RevisionMissing || error instanceof RevisionConflict);
  assert.deepEqual(builtScene(f), before);

  const { inverse } = s.edit(change);
  const mixed = structuredClone(inverse!);
  assert.ok(mixed.edit.type === 'SwapSplit' && change.edit.type === 'SwapSplit');
  mixed.edit.layers.background = change.edit.layers.background;
  assert.throws(() => s.edit(mixed), RevisionMissing, 'through Undo');
  const seen = builtScene(f);
  s.edit({ target: 'frame', edit: { type: 'SetVisibility', visible: false } });
  assert.throws(() => s.edit(s.swap(0), seen.revisionId), RevisionConflict);
});

void test('a refused, failed, cancelled or interrupted split leaves the scene, and one runs at a time', async t => {
  const f = await splitSetup(t, { method: 'one-pass' });
  await f.until(() => f.job().state === 'completed');
  const s = again(f), before = builtScene(f);
  assert.throws(() => f.db.write(tx => splitAgain(tx, f.project, { requestId: 'hosted', method: 'combined' }, false)), SplitRefused);

  f.options.frameless = true;
  const refused = s.start('one-pass', 'one');
  assert.equal(s.start('one-pass', 'one'), refused, 'a repeated request gets its first answer');
  assert.throws(() => s.start('combined', 'one'), InvalidTransition);
  assert.throws(() => s.start('combined'), InvalidTransition, 'one at a time');
  assert.equal((await s.finish(refused)).state, 'blocked');
  assert.match(f.said()!, /^Splitting again stopped at “Finding the reel area”\. This concept has no clear reel area.*The scene hasn’t changed\.$/);
  f.options.frameless = false;

  f.missing.set('flux-remove-frame', ['flux1-dev-kontext_fp8_scaled.safetensors']);
  const lacking = s.start('combined');
  assert.equal((await s.finish(lacking)).blockedReason, 'missing_dependency');
  assert.match(f.said()!, /Needs FLUX\.1 Kontext.* Restore it, or choose another way/);
  f.missing.clear();

  const { run } = f.provider;
  const seeds: unknown[] = [];
  f.provider.run = async (input, signal) => {
    seeds.push(input.seed);
    const result = await run(input, signal), { additionalPictures, ...layer } = result.layer!;
    assert.ok(additionalPictures);
    return { ...result, layer };
  };
  assert.equal((await s.finish(s.start('one-pass'))).state, 'blocked');
  assert.equal(new Set(seeds).size, 3);
  assert.match(f.said()!, /^Splitting again stopped at “Splitting the picture”\. The image model didn’t return pictures that can be used\. Try again,/);

  f.provider.run = () => Promise.reject(Object.assign(new Error('Lost reply'), { kind: 'interrupted' }));
  const lost = s.start('one-pass');
  assert.equal((await s.finish(lost)).state, 'interrupted');
  assert.throws(() => s.start('one-pass'), InvalidTransition, 'an interrupted one still counts');
  f.provider.run = run;
  f.db.write(tx => controlJob(tx, f.projectId, lost, { kind: 'retry', attempt: 1, acknowledged: true }));
  assert.equal((await s.finish(lost)).state, 'completed');

  const cancelled = s.start('one-pass');
  await f.turn();
  f.db.write(tx => controlJob(tx, f.projectId, cancelled, { kind: 'pause' }));
  f.db.write(tx => controlJob(tx, f.projectId, cancelled, { kind: 'resume' }));
  f.db.write(tx => controlJob(tx, f.projectId, cancelled, { kind: 'cancel' }));
  assert.equal(await f.turn(), false);
  assert.deepEqual(builtScene(f), before);
  assert.deepEqual(s.list().splits.map(({ method }) => method), ['one-pass', 'one-pass']);
  assert.ok(JobResult.safeParse(s.result(lost)).success);
});
