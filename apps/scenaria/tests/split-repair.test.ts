import assert from 'node:assert/strict';
import test from 'node:test';
import type { SubmitRepair } from '../../../libs/scenaria/contracts/index.ts';
import { readJob, savedRepairs, savedSplits } from '../../../libs/scenaria/jobs/index.ts';
import { getJob } from '../../../libs/scenaria/queue/index.ts';
import { editScene, finishedSplits } from '../../../libs/scenaria/revisions/index.ts';
import type { Change } from '../../../libs/scenaria/revisions/changes.ts';
import { swapTo } from '../../../libs/scenaria/scene/index.ts';
import { repairSplit } from '../../../libs/scenaria/splits/repair-request.ts';
import { renderBuild } from '../worker/build.ts';
import { builtScene, splitSetup, type SplitSetup } from './split-setup.ts';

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
  return { scope, ask, finish, list, edit, use };
}

void test('a Remove mark takes a strip off the Foreground, and the scene can use it and go back', async t => {
  const f = await splitSetup(t);
  await f.until(() => f.job().state === 'completed');
  const r = repairs(f), first = builtScene(f), before = await renderBuild(f.store, first);
  const { job, result } = await r.finish(r.ask('foreground', [stroke('remove', 9, [50, 200], [130, 200])]));
  assert.equal(job.state, 'completed', f.said());
  assert.ok(result?.kind === 'repair');
  assert.deepEqual(builtScene(f), first, 'the scene stays as it was');
  const [split] = f.db.read(tx => savedSplits(tx, f.projectId));
  assert.equal(f.db.read(tx => savedSplits(tx, f.projectId)).length, 1, 'a correction isn’t a split');
  assert.deepEqual(f.db.read(tx => savedRepairs(tx, f.projectId)).map(({ of }) => of), [split!.id]);
  const applied = r.edit(r.use(result.repaired.id));
  assert.equal(applied.scene.grid.maskId, result.repaired.input.reelMask);
  const after = await renderBuild(f.store, applied.scene);
  assert.ok(after.rgba.every((value, i) => Math.abs(value - before.rgba[i]!) <= 1));
  assert.deepEqual(r.edit(applied.inverse!).scene.variants, first.variants);
});
