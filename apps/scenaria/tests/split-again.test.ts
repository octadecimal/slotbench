import assert from 'node:assert/strict';
import test from 'node:test';
import { splitAgain } from '../../../libs/scenaria/concepts/index.ts';
import type { BuiltScene } from '../../../libs/scenaria/contracts/index.ts';
import { readJob } from '../../../libs/scenaria/jobs/index.ts';
import { getJob } from '../../../libs/scenaria/queue/index.ts';
import { editScene, finishedSplits } from '../../../libs/scenaria/revisions/index.ts';
import type { Change } from '../../../libs/scenaria/revisions/changes.ts';
import { swapTo } from '../../../libs/scenaria/scene/index.ts';
import type { SplitMethod } from '../../../libs/scenaria/splits/saved.ts';
import { renderBuild } from '../worker/build.ts';
import { builtScene, splitSetup, type SplitSetup } from './split-setup.ts';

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
  const edit = (change: Change, confirmation?: string, expectedRevision = builtScene(f).revisionId) => f.db.write(tx => editScene(tx, scope,
    { ...change, commandId: 'edit-' + ++count, expectedRevision }, { actor: 'artist', confirmation }));
  const swap = (index: number): Change => ({ target: 'reels', edit: swapTo(builtScene(f), list().splits.at(index)!, list().last) });
  return { scope, start, job, finish, list, edit, swap, result: (id: string) => f.db.read(tx => readJob(tx, f.projectId, id)).result };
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
