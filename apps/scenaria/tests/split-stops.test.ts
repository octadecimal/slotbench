import assert from 'node:assert/strict';
import { unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { MissingReference, publishResult, snapshot, submitJob } from '../../../libs/scenaria/jobs/index.ts';
import { freezeRetry, requestRefinement } from '../../../libs/scenaria/refinements/index.ts';
import { editScene, RevisionConflict } from '../../../libs/scenaria/revisions/index.ts';
import { claimNext, controlJob, getJob, InvalidTransition, settle } from '../../../libs/scenaria/queue/index.ts';
import { concepts, splitAgain } from '../../../libs/scenaria/concepts/index.ts';
import { creativeWorker } from '../worker/creative.ts';
import { SplitProgress } from '../../../libs/scenaria/splits/index.ts';
import { checkMethod } from '../../../libs/scenaria/splits/models.ts';
import { builtScene, splitSetup, type SplitSetup } from './split-setup.ts';

void test('a concept with no reel area stops at once, with the reason and another way to go', async t => {
  const f = await splitSetup(t, { method: 'one-pass', frameless: true });
  await f.until(() => f.job().state !== 'queued');
  assert.equal(f.job().state, 'blocked');
  assert.deepEqual(f.stages(), ['splitImage', 'reelArea']);
  assert.equal(f.job().retries, 0);
  assert.match(f.said()!, /^Build stopped at “Finding the reel area”\. This concept has no clear reel area inside a frame\./);
  assert.match(f.said()!, /Try another way to split the picture/);
  assert.equal(f.scene().state, 'unbuilt');
  assert.equal(f.db.read(tx => concepts(tx, f.projectId)).current?.canEdit, true);
});

void test('the models of every stage are checked before the first one starts', async t => {
  const f = await splitSetup(t);
  f.missing.set('flux-remove-frame', ['flux1-dev-kontext_fp8_scaled.safetensors']);
  await f.until(() => f.job().state === 'blocked');
  assert.deepEqual(f.stages(), []);
  assert.match(f.said()!, /Needs FLUX\.1 Kontext, which isn’t installed on the computer that runs ComfyUI\. Restore it, or choose another way/);
});

void test('Combined says when the model that takes off an object is missing', async t => {
  const f = await splitSetup(t);
  f.missing.set('flux-remove-foreground', ['flux1-dev-kontext_fp8_scaled.safetensors']);
  const status = await checkMethod('combined', f.dependencies);
  assert.ok(status.status === 'missing');
  assert.match(status.reason, /^Needs FLUX\.1 Kontext, which isn’t installed/);
  await f.until(() => f.job().state === 'blocked');
  assert.deepEqual(f.stages(), []);
  assert.match(f.said()!, /Needs FLUX\.1 Kontext/);
});

void test('a model that goes missing stops the build, named, with the finished stages saved', async t => {
  const f = await splitSetup(t, { method: 'one-pass' });
  await f.until(() => f.stages().length === 1 && f.job().state === 'queued');
  f.missing.set('flux-reel-area', ['flux1-dev-fp8.safetensors']);
  await f.until(() => f.job().state === 'blocked');
  assert.match(f.said()!, /^Build stopped at “Finding the reel area”\. Needs FLUX\.1 dev,/);
  assert.equal(f.job().blockedReason, 'missing_dependency');
  assert.ok(JSON.stringify(f.job().checkpoint).includes('"stage":"split"'));
});

void test('a build waits while ComfyUI doesn’t answer', async t => {
  const f = await splitSetup(t, { method: 'one-pass' });
  f.state.online = false;
  await f.turn();
  await f.turn();
  assert.equal(f.job().state, 'waiting');
  assert.deepEqual(f.stages(), []);
});

void test('rejected results are tried twice more with new seeds, then the build stops', async t => {
  const f = await splitSetup(t, { method: 'one-pass' });
  const { run } = f.provider;
  const seeds: unknown[] = [];
  f.provider.run = async (input, signal) => {
    seeds.push(input.seed);
    const result = await run(input, signal);
    const { additionalPictures, ...layer } = result.layer!;
    assert.ok(additionalPictures);
    return { ...result, layer };
  };
  await f.until(() => f.job().state === 'blocked');
  assert.equal(new Set(seeds).size, 3);
  assert.equal(seeds.length, 3);
  assert.match(f.said()!, /^Build stopped at “Splitting the picture”\. The image model didn’t return pictures that can be used\. Try another way/);
});

void test('an interrupted stage resumes with its own seed, and no finished stage runs again', async t => {
  const f = await splitSetup(t, { method: 'one-pass' });
  await f.until(() => f.stages().length === 1 && f.job().state === 'queued');
  const { run } = f.provider;
  let seed: number | undefined;
  f.provider.run = input => {
    seed = input.seed;
    return Promise.reject(Object.assign(new Error('Lost reply'), { kind: 'interrupted' }));
  };
  await f.until(() => f.job().state === 'interrupted');
  f.provider.run = run;
  const { id } = f.job();
  f.db.write(tx => controlJob(tx, f.projectId, id, { kind: 'retry', attempt: 1, acknowledged: true }));
  await f.until(() => f.job().state === 'completed');
  assert.deepEqual(f.stages(), ['splitImage', 'reelArea']);
  assert.equal(f.calls.at(-1)!.seed, seed);
});

/** The file of a picture that the build saved. */
function savedFile(f: SplitSetup, id: string) {
  const row = f.db.read(tx => tx.get('SELECT batch, slot FROM artwork_files WHERE project=? AND id=?', f.projectId, id))!;
  return join(f.root, String(row.batch), String(row.slot));
}
const saved = (f: SplitSetup) => SplitProgress.parse(f.job().checkpoint);

for (const [when, stages, damage] of [
  ['before a stage reads it', 1, unlinkSync],
  ['while the model works', 1, (file: string) => { writeFileSync(file, 'damaged'); }],
  ['before the layers are put together', 2, unlinkSync],
] as const) {
  void test('a saved picture that is lost ' + when + ' stops the build once, and the worker goes on', async t => {
    const f = await splitSetup(t, { method: 'one-pass' });
    await f.until(() => f.stages().length === stages && f.job().state === 'queued');
    const file = savedFile(f, saved(f).pictures!.bare);
    if (when === 'while the model works') {
      const { run } = f.provider;
      f.provider.run = async (input, signal) => {
        const result = await run(input, signal);
        damage(file);
        return result;
      };
    } else damage(file);
    await f.until(() => f.job().state !== 'queued');
    assert.equal(f.job().state, 'blocked');
    assert.equal(f.job().blockedReason, 'invalid_artwork');
    assert.equal(f.job().retries, 0);
    assert.match(f.said()!, /A saved picture is missing or damaged\. Try another way to split/);
    assert.equal(f.scene().state, 'unbuilt');
    assert.equal(await f.turn(), false);
  });
}

void test('a checkpoint that lacks a workflow or a finished stage’s pictures stops the build', async t => {
  const f = await splitSetup(t);
  await f.until(() => f.stages().length === 1 && f.job().state === 'queued');
  const whole = saved(f);
  for (const [name, damage] of Object.entries<(progress: SplitProgress) => void>({
    workflow: ({ workflows }) => { delete workflows.removeFrame; },
    pictures: progress => { delete progress.pictures; },
    stage: ({ stages }) => { stages.push({ stage: 'reels', artworkId: stages[0]!.artworkId }); },
  })) {
    const progress = structuredClone(whole);
    damage(progress);
    assert.ok(!SplitProgress.safeParse(progress).success, name);
  }
  const { workflows: { splitImage, reelArea }, ...rest } = whole;
  const { id } = f.job();
  f.db.write(tx => tx.run(`UPDATE worker_jobs SET job=json_set(job,'$.checkpoint',json(?)) WHERE id=?`,
    JSON.stringify({ ...rest, workflows: { splitImage, reelArea } }), id));
  assert.ok(await f.turn());
  assert.equal(f.job().state, 'blocked');
  assert.match(f.said()!, /^Build stopped at “Finding the reel area”\. Try another way/);
});

void test('a stage can’t name a picture that isn’t saved', async t => {
  const f = await splitSetup(t);
  const { id } = f.job();
  assert.throws(() => f.db.write(tx => publishResult(tx, f.projectId, id,
    { kind: 'splitStage', stage: 'reels', pictures: { bare: 'gone' } })), MissingReference);
});

void test('a build that stops after its scene is saved keeps the scene and says so', async t => {
  const f = await splitSetup(t, { method: 'one-pass' });
  await f.until(() => f.scene().state === 'built');
  const before = f.scene();
  f.db.write(tx => {
    const now = Date.now();
    settle(tx, claimNext(tx, now)!, { kind: 'blocked' }, f.worker.handler, now);
  });
  assert.equal(f.job().state, 'blocked');
  assert.deepEqual(f.scene(), before);
  assert.equal(f.said(), 'Review incomplete. Keep editing, and compare the layers with the approved concept.');
});

void test('a worker without the local app’s grant refuses a method in plain words', async t => {
  const f = await splitSetup(t);
  await f.turn(creativeWorker(f.db, f.root));
  assert.equal(f.job().state, 'blocked');
  assert.match(f.said()!, /works only in the local app/);
  assert.deepEqual(f.stages(), []);
});

void test('one layer of a split can’t be changed alone', async t => {
  const f = await splitSetup(t, { method: 'one-pass' });
  await f.until(() => f.job().state === 'completed');
  const scene = builtScene(f), scope = { ownerId: f.ownerId, projectId: f.projectId };
  for (const element of scene.hierarchy.elements) {
    if (!('variantId' in element)) continue;
    const { id: elementId, variantId } = element;
    assert.throws(() => f.db.write(tx => editScene(tx, scope, { commandId: 'pick-' + elementId, expectedRevision: scene.revisionId,
      target: elementId, edit: { type: 'SelectVariant', variantId } }, { actor: 'artist' })), RevisionConflict);
    assert.throws(() => f.db.write(tx => requestRefinement(tx, scope, { requestId: 'refine-' + elementId, payload: {
      kind: 'refine', revisionId: scene.revisionId, elementId, variantId, change: { kind: 'prompt', prompt: 'Make it blue' } } })), MissingReference);
  }
  const again = f.db.write(tx => splitAgain(tx, f.project, { requestId: 'again', method: 'one-pass' }, true)).id;
  while (f.db.read(tx => getJob(tx, f.projectId, again))!.state !== 'completed') assert.ok(await f.turn());
  const issues = f.db.read(tx => snapshot(tx, f.projectId)).chat.entries.flatMap(({ jobId, message }) => message.kind === 'issue' ? [{ jobId, issueId: message.issueId }] : []);
  assert.deepEqual(issues.map(({ jobId }) => jobId), [f.view().id, again]);
  for (const flagged of issues) {
    assert.throws(() => f.db.write(tx => {
      const retry = { kind: 'retryElement' as const, elementId: 'plate', ...flagged };
      const job = submitJob(tx, f.projectId, 'retry-' + flagged.jobId, retry);
      freezeRetry(tx, scope, job.id, retry);
    }), flagged.jobId === again ? InvalidTransition : MissingReference);
  }
  assert.deepEqual(f.scene(), scene);
});
