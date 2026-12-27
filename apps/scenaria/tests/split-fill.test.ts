import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { SubmitRepair } from '../../../libs/scenaria/contracts/index.ts';
import { readJob, savedSplits } from '../../../libs/scenaria/jobs/index.ts';
import { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { getJob, InvalidTransition } from '../../../libs/scenaria/queue/index.ts';
import { finishedSplits, RevisionConflict, RevisionMissing } from '../../../libs/scenaria/revisions/index.ts';
import type { SavedSplit } from '../../../libs/scenaria/splits/saved.ts';
import { RecoveryError, validateRepair } from '../hosted/links.ts';
import { backupPoint, restorePoint, validateInventory, type PrivateStore } from '../hosted/recovery.ts';
import { readPicture } from '../../../libs/scenaria/splits/index.ts';
import { fillArea } from '../../../libs/scenaria/splits/fill-area.ts';
import { builtScene, splitSize as size } from './split-setup.ts';
import { drawn, look, near, ready, stroke } from './split-repairs.ts';
import { splitScene } from './split-model.ts';

const at = (x: number, y: number) => y * size.width + x;

void test('a gap in the Frame behind the object is filled, compared, applied, undone and opened again', async t => {
  const { f, r } = await ready(t), first = builtScene(f), before = await drawn(f);
  // Takes the rail away where the left object hides it, as a split does that loses it there.
  const gap = await r.correct('frame', stroke('remove', 7, [122, 190], [122, 300]));
  r.edit(r.use(gap.repaired.id));
  const was = await look(f, gap.repaired);
  assert.equal(was.at('frame', 122, 240)[3], 0);
  const shown = builtScene(f), calls = f.calls.length;

  const { of, layer, fill, repaired } = await r.fill('frame', stroke('keep', 9, [122, 185], [122, 260]));
  const [split] = f.db.read(tx => savedSplits(tx, f.projectId));
  assert.deepEqual([of, layer, fill, f.calls.length - calls], [split!.id, 'frame', true, 1]);
  assert.deepEqual(builtScene(f), shown, 'the scene stays as it was');
  assert.match(f.said()!, /^The Local fill of the Frame is ready\. The scene hasn’t changed\. Select the Frame/);
  const is = await look(f, repaired);
  assert.deepEqual(is.at('frame', 122, 240), [...splitScene.rail, 255]);
  assert.equal(is.at('frame', 122, 290)[3], 0, 'only where it was marked');

  // Nothing that the scene shows changes in any layer, and nothing at all outside the marks.
  const read = async (id: string) => (await readPicture(f.store, f.projectId, id)).pixels;
  const { layers } = gap.repaired, foreground = await read(layers.foreground);
  const hidden = fillArea('frame', { foreground, mask: was.mask });
  const old = await read(layers.frame!), now = await read(repaired.layers.frame!);
  for (let y = 0; y < size.height; y++) for (let x = 0; x < size.width; x++) {
    const i = at(x, y), marked = x >= 111 && x <= 133 && y >= 174 && y <= 271;
    if (!hidden[i] || !marked) assert.deepEqual(now.subarray(i * 4, i * 4 + 4), old.subarray(i * 4, i * 4 + 4), `${x},${y}`);
  }
  for (const name of ['background', 'panel'] as const) assert.deepEqual(await read(repaired.layers[name]!), await read(layers[name]!), name);

  const applied = r.edit(r.use(repaired.id));
  assert.ok(near(await drawn(f), before), 'the scene at rest');
  const undone = r.edit(applied.inverse!);
  assert.deepEqual(undone.scene.variants, shown.variants);
  assert.deepEqual(r.edit(undone.inverse!).scene.variants, applied.scene.variants);
  assert.deepEqual(r.list().repairs.map(({ layer, fill }) => [layer, fill]), [['frame', undefined], ['frame', true]]);
  assert.deepEqual(r.edit(r.use(split!.id)).scene.variants, first.variants);
});

/** Every pixel of a layer that changed, and whether each was hidden and marked. */
async function changed(f: Parameters<typeof look>[0], from: SavedSplit, to: SavedSplit, name: 'background' | 'panel' | 'frame') {
  const read = async (id: string | undefined) => id ? (await readPicture(f.store, f.projectId, id)).pixels : undefined;
  const { layers, input } = from, old = (await read(layers[name]))!, now = (await read(to.layers[name]))!;
  const hidden = fillArea(name, { panel: await read(layers.panel), frame: await read(layers.frame),
    foreground: (await read(layers.foreground))!, mask: (await read(input.reelMask))! });
  const pixels = [...hidden.keys()].filter(i => [0, 1, 2, 3].some(c => old[i * 4 + c] !== now[i * 4 + c]));
  return { count: pixels.length, shown: pixels.filter(i => !hidden[i]).length };
}

void test('a fill of the Background or the Panel changes only what is hidden, with and without layers of their own', async t => {
  for (const options of [{}, { method: 'one-pass' as const }]) {
    const { f, r } = await ready(t, { ...options, fills: [250, 0, 200] });
    // The Foreground takes a part of the opening, so that it hides some of what is behind the reels.
    const wide = await r.correct('foreground', stroke('keep', 12, [130, 200], [170, 200]));
    r.edit(r.use(wide.repaired.id));
    const resting = await drawn(f);
    for (const layer of ['background', 'panel'] as const) {
      if (!wide.repaired.layers[layer]) {
        assert.throws(() => r.askFill(layer, [stroke('keep', 5, [150, 200])]), /This split has no panel of its own\./);
        continue;
      }
      // From the hidden part out over what the scene shows.
      const { repaired } = await r.fill(layer, stroke('keep', 20, [20, 200], [200, 200]));
      const { count, shown } = await changed(f, wide.repaired, repaired, layer);
      assert.ok(count > 500, `${layer} ${count}`);
      assert.equal(shown, 0, layer);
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
  f.missing.set('flux-layer-fill', ['flux1-dev-fp8.safetensors']);
  const lost = await r.finish(r.askFill('frame', marks));
  assert.deepEqual([lost.job.state, lost.job.blockedReason], ['blocked', 'missing_dependency']);
  assert.match(f.said()!, /ComfyUI is missing a model or node that Local fill needs\. The scene hasn’t changed\.$/);
  f.missing.clear();
  // The words name the layer, and the Background keeps today’s Local fill.
  await r.fill('frame', ...marks);
  const frame = f.calls.at(-1)!;
  assert.equal(frame.workflow.id, 'flux-layer-fill');
  assert.ok(frame.operation.kind === 'inpaint' && / rail of the weathered driftwood frame/.test(frame.operation.prompt), JSON.stringify(frame.operation));
  assert.ok(!/diving bell|coil|harbor/.test(frame.operation.prompt), 'no object and no scenery');
  await r.fill('background', stroke('keep', 7, [80, 200], [80, 260]));
  assert.deepEqual(f.calls.at(-1)!.workflow, { id: 'flux-plate', version: 'v6' });
  // A repeated request is the same one. The same marks as an edge are another.
  const id = r.askFill('frame', marks, 'one');
  assert.equal(r.askFill('frame', marks, 'one'), id);
  assert.throws(() => r.ask('frame', marks, 'one'), InvalidTransition);
  for (const wrong of [{ layer: 'foreground', fill: true }, { layer: 'reels', fill: true }, { layer: 'background' }, { layer: 'panel' }, { layer: 'frame', fill: false }]) {
    assert.equal(SubmitRepair.safeParse({ requestId: 'x', revisionId: scene.revisionId, marks, ...wrong }).success, false, JSON.stringify(wrong));
  }
  assert.deepEqual(builtScene(f), scene);
});

void test('a fill belongs to its own split, and recovery checks it', async t => {
  const { f, r } = await ready(t), revision = builtScene(f);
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
  const change = (sql: string, ...values: string[]) => {
    const db = openDatabase(join(target, 'scenaria.sqlite'));
    try {
      assert.doesNotThrow(() => validateInventory(db));
      assert.deepEqual(db.read(tx => finishedSplits(tx, r.scope)), r.list());
      db.write(tx => {
        tx.run(sql, ...values);
        const { result } = readJob(tx, f.projectId, job);
        assert.ok(result?.kind === 'repair');
        assert.throws(() => validateRepair(tx, getJob(tx, f.projectId, job)!, result), RecoveryError, sql);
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
});
