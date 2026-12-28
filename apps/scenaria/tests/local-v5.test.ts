import assert from 'node:assert/strict';
import { mkdtempDisposableSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { hash } from '@node-rs/argon2';
import sharp from 'sharp';
import 'tsx/esm';
import { conceptWorkflow } from '../../../libs/scenaria/concepts/index.ts';
import { ConceptApproval, ConceptState, JobSnapshot, JobView, StartedConcept, type ImageOperations, type Workflow } from '../../../libs/scenaria/contracts/index.ts';
import { insertAccount } from '../../../libs/scenaria/projects/index.ts';
import { ProviderError } from '../../../libs/scenaria/provider/workflows.ts';
import { SplitMethod } from '../../../libs/scenaria/splits/saved.ts';
import { conceptHandler } from '../worker/concepts.ts';
import { runTurn } from '../worker/runner.ts';
import { conceptFixture } from './concept-fixture.ts';
import { bodyOf, SessionToken } from './response.ts';

const workflow = (version: string): Workflow => ({ id: 'flux-concept', version });
const versions = ['v1', 'v2', 'v3', 'v4', 'v5'];
const payload = { kind: 'concept' as const, prompt: 'A quiet lantern garden.', dimensions: { width: 1152, height: 672 }, references: [] };
const ready = () => Promise.resolve({ status: 'ready' as const, missingFiles: [] });
const passwordHash = await hash('test');

const provider: ImageOperations = {
  available: () => Promise.resolve(true),
  async run({ requestId, workflow, operation }) {
    assert.equal(operation.kind, 'concept');
    const rgba = new Uint8Array(operation.dimensions.width * operation.dimensions.height * 4).fill(180);
    const png = await sharp(rgba, { raw: { ...operation.dimensions, channels: 4 } }).png().toBuffer();
    const ids = { requestId, workflow, dimensions: operation.dimensions, provider: 'fixture', model: 'test' };
    return { ...ids, rgba, png,
      provenance: { ...ids, prompt: operation.prompt, references: [], instructions: operation.instructions, seed: 7, settings: {} } };
  },
};

/** A local app whose new concepts get `localConceptDefault`, unless the request's name pins another version. */
async function localApp(t: TestContext, localConceptDefault = workflow('v5'), buildEnabled = true) {
  const f = await conceptFixture(buildEnabled, ready, { localConceptDefault,
    localConceptWorkflow: id => id.startsWith('pin-') ? workflow(id.split('-')[1]!) : undefined });
  t.after(() => f.close());
  return f;
}
type App = Awaited<ReturnType<typeof localApp>>;

const run = (f: App) => runTurn(f.worker, provider, conceptHandler(f.worker, f.artworkRoot, true));
const stored = (f: App, job: string) => f.worker.read(tx => conceptWorkflow(tx, job).version);
async function start(f: App, requestId: string) {
  return bodyOf(await f.request('/concepts', { requestId, payload }), StartedConcept);
}
async function state(f: App, projectId: string) {
  return bodyOf(await f.request(`/projects/${projectId}/concepts`), ConceptState);
}
/** The version of each concept that the app marks as a local version 5 one. */
async function marked(f: App, projectId: string) {
  const { directions, localV5 = [] } = await state(f, projectId);
  return directions.filter(({ plan }) => localV5.includes(plan.conceptId)).map(({ jobId }) => stored(f, jobId));
}

void test('a new concept and a repeat in the local app both have version 5', async t => {
  const f = await localApp(t);
  const first = await start(f, 'new-concept');
  await run(f);
  const again = bodyOf(await f.request(`/projects/${first.project.projectId}/jobs`, { requestId: 'repeat', payload }), JobView);
  await run(f);
  assert.deepEqual([stored(f, first.job.id), stored(f, again.id)], ['v5', 'v5']);
  assert.deepEqual(await marked(f, first.project.projectId), ['v5', 'v5']);
});

void test('guided concepts and variations keep their original picture and approval after a reel edge warning', async t => {
  const f = await localApp(t, workflow('v5'), false);
  const { project, job } = await start(f, 'guided');
  const path = `/projects/${project.projectId}`;
  const outputs: Uint8Array[] = [];
  const watched: ImageOperations = { ...provider, async run(input, signal) {
    const result = await provider.run(input, signal);
    outputs.push(result.png!);
    return result;
  } };
  const process = () => runTurn(f.worker, watched, conceptHandler(f.worker, f.artworkRoot, true));
  await process();
  const varied = bodyOf(await f.request(path + '/jobs', { requestId: 'variation', payload }), JobView);
  await process();
  assert.equal(await process(), false);
  assert.equal(outputs.length, 2);
  const snapshot = bodyOf(await f.request(path + '/jobs'), JobSnapshot);
  const { directions } = await state(f, project.projectId);
  for (const [index, jobId] of [job.id, varied.id].entries()) {
    const { plan } = directions.find(direction => direction.jobId === jobId)!;
    assert.deepEqual(snapshot.jobs.find(saved => saved.id === jobId)?.result, { kind: 'concept', conceptId: plan.conceptId });
    const picture = await f.request(path + '/files/' + plan.conceptId);
    assert.equal(picture.statusCode, 200);
    assert.deepEqual(picture.rawPayload, outputs[index]);
    assert.deepEqual(snapshot.chat.entries.filter(entry => entry.jobId === jobId && entry.message.kind === 'summary').map(entry => entry.message),
      [{ kind: 'summary', text: 'Look at the top, bottom, left, and right edges of the reels.' }]);
  }
  const { plan } = directions.find(direction => direction.jobId === varied.id)!;
  const approved = bodyOf(await f.request(path + '/concepts/confirm', {
    requestId: 'confirm-warning', conceptId: plan.conceptId, planRevision: plan.planRevision, source: plan.source, method: 'combined',
  }), ConceptApproval);
  assert.equal(approved.frozen.approval.conceptId, plan.conceptId);
});

void test('a cancelled guided concept publishes neither its picture nor a reel edge warning', async t => {
  const f = await localApp(t);
  const { project, job } = await start(f, 'cancel');
  const path = `/projects/${project.projectId}`;
  const handler = conceptHandler(f.worker, f.artworkRoot, true);
  await runTurn(f.worker, provider, {
    ...handler, async prepare(current, result) {
      const step = await handler.prepare(current, result);
      const cancelled = bodyOf(await f.request(`${path}/jobs/${job.id}/control`, { kind: 'cancel' }), JobView);
      assert.equal(cancelled.state, 'cancelled');
      return step;
    },
  });
  assert.deepEqual((await state(f, project.projectId)).directions, []);
  assert.equal(f.worker.read(tx => tx.get('SELECT 1 FROM artwork_files')), undefined);
  const snapshot = bodyOf(await f.request(path + '/jobs'), JobSnapshot);
  assert.equal(snapshot.jobs[0]?.result, null);
  assert.equal(snapshot.chat.entries.some(({ message }) => message.kind === 'summary' && message.text.startsWith('Look at the ')), false);
});

void test('each concept is marked by its own version, also after a copy', async t => {
  // The app now makes version 1, so every other version here is a stored one.
  const f = await localApp(t, workflow('v1'));
  for (const version of versions) {
    const made = await start(f, `pin-${version}-own`);
    await run(f);
    assert.deepEqual(await marked(f, made.project.projectId), version === 'v5' ? ['v5'] : [], version);
    const { conceptId } = (await state(f, made.project.projectId)).directions[0]!.plan;
    const copy = bodyOf(await f.request(`/projects/${made.project.projectId}/concepts/project`,
      { requestId: `copy-${version}`, conceptId }), StartedConcept);
    assert.equal(stored(f, copy.job.id), version);
    assert.deepEqual(await marked(f, copy.project.projectId), version === 'v5' ? ['v5'] : [], 'copy of ' + version);
  }
});

void test('one project with concepts of two versions marks only the version 5 one', async t => {
  const f = await localApp(t);
  for (const version of versions.slice(0, -1)) {
    const { project } = await start(f, `pin-${version}-first`);
    await run(f);
    bodyOf(await f.request(`/projects/${project.projectId}/jobs`, { requestId: 'repeat', payload }), JobView);
    await run(f);
    const { directions, localV5 } = await state(f, project.projectId);
    assert.deepEqual(directions.map(({ jobId }) => stored(f, jobId)), [version, 'v5']);
    assert.deepEqual(localV5, [directions[1]!.plan.conceptId], version);
  }
});

void test('a job that waits keeps its version after the default changes, and a new one gets the new default', async t => {
  const f = await localApp(t, workflow('v1'));
  const { project, job } = await start(f, 'waiting');
  const resume = await f.disconnect();
  await resume(true, undefined, { localConceptDefault: workflow('v5') });
  await run(f);
  const added = bodyOf(await f.request(`/projects/${project.projectId}/jobs`, { requestId: 'after', payload }), JobView);
  await run(f);
  assert.deepEqual([stored(f, job.id), stored(f, added.id)], ['v1', 'v5']);
  assert.deepEqual(await marked(f, project.projectId), ['v5']);
  const snapshot = bodyOf(await f.request(`/projects/${project.projectId}/jobs`), JobSnapshot);
  assert.deepEqual(snapshot.chat.entries.filter(({ message }) => message.kind === 'summary' && message.text.startsWith('Look at the '))
    .map(entry => entry.jobId), [added.id]);
});

const lost: ImageOperations = {
  available: () => Promise.resolve(true),
  run: () => Promise.reject(new ProviderError('interrupted', 'The reply was lost.')),
};

void test('a retried job keeps its version after the default changes', async t => {
  for (const [version, next] of [['v1', 'v5'], ['v5', 'v1']] as const) {
    const f = await localApp(t, workflow(version));
    const { project, job } = await start(f, 'interrupted');
    await runTurn(f.worker, lost, conceptHandler(f.worker, f.artworkRoot, true));
    const resume = await f.disconnect();
    await resume(true, undefined, { localConceptDefault: workflow(next) });
    const url = `/projects/${project.projectId}/jobs/${job.id}`;
    const stopped = bodyOf(await f.request(url), JobView);
    assert.equal(stopped.state, 'interrupted');
    bodyOf(await f.request(url + '/control', { kind: 'retry', attempt: stopped.attempt, acknowledged: true }), JobView);
    await run(f);
    assert.equal(bodyOf(await f.request(url), JobView).state, 'completed');
    assert.equal(stored(f, job.id), version);
    assert.deepEqual(await marked(f, project.projectId), version === 'v5' ? ['v5'] : []);
  }
});

void test('every way to split can still be approved for a version 5 concept', async t => {
  // Without building, so that only concept jobs are queued.
  const f = await localApp(t, workflow('v5'), false);
  for (const method of SplitMethod.options) {
    const { project } = await start(f, 'approve-' + method);
    await run(f);
    const { plan } = (await state(f, project.projectId)).directions[0]!;
    const approved = bodyOf(await f.request(`/projects/${project.projectId}/concepts/confirm`, {
      requestId: 'confirm-' + method, conceptId: plan.conceptId, planRevision: plan.planRevision, source: plan.source, method,
    }), ConceptApproval);
    assert.equal(approved.frozen.method, method);
  }
});

void test('the hosted app keeps version 1, or 2 with its switch, and marks nothing', async t => {
  for (const [guidedConcepts, version] of [[false, 'v1'], [true, 'v2']] as const) {
    const f = await conceptFixture(true, undefined, { guidedConcepts });
    t.after(() => f.close());
    const { project, job } = await start(f, 'hosted-new');
    await run(f);
    const again = bodyOf(await f.request(`/projects/${project.projectId}/jobs`, { requestId: 'hosted-repeat', payload }), JobView);
    assert.deepEqual([stored(f, job.id), stored(f, again.id)], [version, version]);
    assert.equal('localV5' in (await state(f, project.projectId)), false);
  }
  // A version 5 concept there, such as one from a restored backup, is shown as before.
  const f = await conceptFixture(true, undefined, {});
  t.after(() => f.close());
  const { project, job } = await start(f, 'hosted-v5');
  f.worker.write(tx => tx.run('UPDATE concept_requests SET workflow = ? WHERE job = ?', JSON.stringify(workflow('v5')), job.id));
  await run(f);
  assert.equal(stored(f, job.id), 'v5');
  assert.equal('localV5' in (await state(f, project.projectId)), false);
});

void test('only a local app can have a default concept version', async () => {
  await assert.rejects(conceptFixture(true, undefined, { localConceptDefault: workflow('v5') }), /require a local API/);
});

void test('the local launcher makes version 5 without a setting, and its setting still chooses version 1', async t => {
  const { startLocalScenaria } = await import('../tools/local.ts');
  const setting = process.env.SCENARIA_GUIDED_CONCEPTS;
  t.after(() => {
    if (setting === undefined) delete process.env.SCENARIA_GUIDED_CONCEPTS;
    else process.env.SCENARIA_GUIDED_CONCEPTS = setting;
  });
  for (const [value, version] of [[undefined, 'v5'], ['1', 'v5'], ['0', 'v1']] as const) {
    if (value === undefined) delete process.env.SCENARIA_GUIDED_CONCEPTS;
    else process.env.SCENARIA_GUIDED_CONCEPTS = value;
    const dir = mkdtempDisposableSync(join(tmpdir(), 'scenaria-local-v5-'));
    const harnessDir = join(dir.path, 'harness');
    mkdirSync(harnessDir);
    writeFileSync(join(harnessDir, 'index.html'), '<!doctype html>');
    const app = await startLocalScenaria({ dbPath: join(dir.path, 'db.sqlite'), harnessDir, comfyOrigin: 'http://127.0.0.1:1', port: 0 });
    try {
      app.db.write(tx => insertAccount(tx, 'artist', passwordHash));
      const origin = new URL(app.url).origin;
      const guest = await fetch(origin + '/session');
      const login = await fetch(origin + '/session', { method: 'POST', body: JSON.stringify({ username: 'artist', password: 'test' }),
        headers: { origin, 'content-type': 'application/json', cookie: guest.headers.getSetCookie()[0]!.split(';')[0]!,
          'x-csrf-token': SessionToken.parse(await guest.json()).csrfToken } });
      const headers = { origin, 'content-type': 'application/json', cookie: login.headers.getSetCookie()[0]!.split(';')[0]!,
        'x-csrf-token': SessionToken.parse(await login.json()).csrfToken };
      const reply = await fetch(origin + '/concepts', { method: 'POST', headers, body: JSON.stringify({ requestId: 'launch', payload }) });
      const { job } = StartedConcept.parse(await reply.json());
      assert.equal(app.db.read(tx => conceptWorkflow(tx, job.id).version), version, String(value));
    } finally {
      await app.close();
      dir.remove();
    }
  }
});
