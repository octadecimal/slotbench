import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import test, { type TestContext } from 'node:test';
import { conceptFixture } from './concept-fixture.ts';
import sharp from 'sharp';
import { z } from 'zod';
import { ProviderError } from '../../../libs/scenaria/provider/index.ts';
import { conceptHandler } from '../worker/concepts.ts';
import { runTurn, type Handler } from '../worker/runner.ts';
import { artworkStore, getArtwork } from '../../../libs/scenaria/artwork/index.ts';
import { currentApproval } from '../../../libs/scenaria/concepts/index.ts';
import {
  JobView, JobSnapshot, ConceptApproval, ConceptDraft, ConceptState, frameOpeningFits, StartedConcept, type ImageOperations,
} from '../../../libs/scenaria/contracts/index.ts';
import { claimNext, settle } from '../../../libs/scenaria/queue/index.ts';
import { replay } from '../../../libs/scenaria/jobs/index.ts';
import { initialize } from '../../../libs/scenaria/revisions/index.ts';
import { seedArtwork } from './revision-fixture.ts';
import { promiseOf } from '../../../libs/scenaria/testing/async.ts';
import { bodyOf } from './response.ts';

const payload = { kind: 'concept', prompt: '  A garden\n at sunset.  ',
  dimensions: { width: 320, height: 192 }, references: [] };
const command = { requestId: 'first', payload };
async function setup(t: TestContext, enabled = true) {
  const f = await conceptFixture(enabled);
  t.after(() => f.close());
  return f;
}

void test('concurrent first prompts allocate one project, job and prompt per account', async t => {
  const { request, signIn } = await setup(t);
  const [first, replay] = await Promise.all([request('/concepts', command), request('/concepts', command)]);
  assert.equal(first.statusCode, 201);
  assert.deepEqual(first.json(), replay.json());
  const { project, job } = bodyOf(first, StartedConcept);
  assert.equal(project.name, 'A garden at sunset.');
  assert.deepEqual((await request('/projects')).json(), [project]);
  const state = bodyOf(await request('/projects/' + project.projectId + '/jobs'), JobSnapshot);
  assert.deepEqual(state.jobs, [job]);
  assert.equal(state.chat.entries.length, 1);
  assert.equal(state.cursor, 2);
  const message = state.chat.entries[0]?.message;
  assert.ok(message?.kind === 'prompt');
  assert.equal(message.prompt, payload.prompt);
  assert.equal((await request('/concepts', { ...command, payload: { ...payload, prompt: 'Blue' } })).statusCode, 409);
  const other = await signIn('second');
  assert.notEqual(bodyOf(await other.request('/concepts', command), StartedConcept).project.projectId, project.projectId);
  assert.equal((await other.request('/projects/' + project.projectId + '/concepts')).statusCode, 404);
});

void test('first prompt replay normalizes unpaired surrogates only in the project name', async t => {
  const { request } = await setup(t);
  const prompt = '\ud83d half \udc00';
  const input = { ...command, payload: { ...payload, prompt } };
  const first = await request('/concepts', input);
  assert.equal(first.statusCode, 201);
  const repeat = await request('/concepts', input);
  assert.equal(repeat.statusCode, 201);
  assert.deepEqual(repeat.json(), first.json());
  const { project } = StartedConcept.parse(first.json());
  assert.equal(project.name, '\ufffd half \ufffd');
  const snapshot = bodyOf(await request('/projects/' + project.projectId + '/jobs'), JobSnapshot);
  const message = snapshot.chat.entries[0]?.message;
  assert.ok(message?.kind === 'prompt');
  assert.equal(message.prompt, prompt);
});

void test('pre-enqueue failure rolls back the project and allows the same request', async t => {
  const { request, worker } = await setup(t);
  worker.write(tx => tx.run(`CREATE TRIGGER fail_job BEFORE INSERT ON worker_jobs
    BEGIN SELECT RAISE(ABORT, 'injected failure'); END`));
  assert.equal((await request('/concepts', command)).statusCode, 500);
  assert.deepEqual((await request('/projects')).json(), []);
  worker.write(tx => tx.run('DROP TRIGGER fail_job'));
  assert.equal((await request('/concepts', command)).statusCode, 201);
});

const provider: ImageOperations = {
  available(workflow) { return promiseOf(() => { return workflow.id === 'flux-concept' && (workflow.version === 'v1' || workflow.version === 'v2'); }); },
  async run({ requestId, workflow, operation }) {
    assert.equal(operation.kind, 'concept');
    const { dimensions, prompt, references, instructions } = operation;
    const rgba = new Uint8Array(dimensions.width * dimensions.height * 4).fill(255);
    const png = await sharp(rgba, { raw: { ...dimensions, channels: 4 } })
      .withExif({ IFD0: { ImageDescription: 'private graph' } }).png().toBuffer();
    const ids = { requestId, workflow, dimensions, provider: 'fixture', model: 'test' };
    return { ...ids, rgba, png, provenance: { ...ids, prompt, references, instructions, seed: 42, settings: {} } };
  },
};

async function generate(f: Awaited<ReturnType<typeof setup>>, requestId = 'new', dimensions = payload.dimensions) {
  const started = StartedConcept.parse((await f.request('/concepts', { requestId, payload: { ...payload, dimensions } })).json());
  const { projectId } = started.project;
  const base = '/projects/' + projectId;
  const route = base + '/concepts';
  const read = async () => ConceptState.parse((await f.request(route)).json());
  const handler = conceptHandler(f.worker, f.artworkRoot);
  await runTurn(f.worker, provider, handler);
  const { directions } = await read();
  assert.equal(directions.length, 1);
  return { draft: directions[0]!, read, route, base, projectId, handler };
}

function confirmation({ plan: { conceptId, planRevision, source } }: ConceptDraft, requestId = 'confirm') {
  return { requestId, conceptId, planRevision, source };
}

void test('reconnect, keep original evidence private and retain directions through failed generation', async t => {
  const f = await setup(t);
  const { draft, read, base, projectId, handler } = await generate(f);
  const { plan } = draft;
  assert.equal(plan.grid.symbols.length, 15);
  assert.deepEqual(plan.source, payload.dimensions);
  assert.ok(draft.uncertain.includes('reels'));
  const restart = await f.disconnect();
  await restart();
  assert.deepEqual(await read(), { directions: [draft], current: null });
  const saved = f.worker.read(tx => getArtwork(tx, projectId, plan.conceptId));
  assert.equal(saved.prompt, payload.prompt);
  assert.equal(saved.settings.seed, 42);
  assert.match(z.string().parse(saved.settings.instructions), /frame/);
  const raw = await artworkStore(f.worker, f.artworkRoot).read(projectId, plan.conceptId);
  assert.ok((await sharp(raw.bytes).metadata()).exif);
  const view = await f.request(base + '/files/' + plan.conceptId);
  assert.equal(view.statusCode, 200);
  assert.equal((await sharp(view.rawPayload).metadata()).exif, undefined);
  const failed = await f.request(base + '/jobs', { requestId: 'bad', payload });
  const broken = { ...provider, run() { return Promise.reject(new ProviderError('failed', 'Rendering failed')); } };
  for (let i = 0; i < 3; i++) await runTurn(f.worker, broken, handler);
  assert.equal(bodyOf(await f.request(base + '/jobs/' + bodyOf(failed, JobView).id), JobView).state, 'failed');
  assert.deepEqual((await read()).directions, [draft]);
  await f.request(base + '/jobs', { requestId: 'alternative', payload });
  await runTurn(f.worker, provider, handler);
  const { directions } = await read();
  assert.equal(directions.length, 2);
  assert.deepEqual(directions[0], draft);
  assert.notEqual(directions[1]?.plan.conceptId, plan.conceptId);
});

void test('validate project, source, references, geometry and revision before freezing a nested plan', async t => {
  const f = await setup(t);
  const { draft, route, read, projectId } = await generate(f);
  const other = await generate(f, 'another');
  const save = (input: ConceptDraft) => f.request(route + '/draft', input);
  const approve = (input: ConceptDraft) => f.request(route + '/confirm', confirmation(input));
  assert.equal((await save(other.draft)).statusCode, 404);
  assert.equal((await approve(other.draft)).statusCode, 404);
  assert.equal((await save({ ...draft, references: [other.draft.plan.conceptId] })).statusCode, 404);
  const moved = structuredClone(draft);
  moved.plan.grid.opening.x = 0;
  assert.equal((await save(moved)).statusCode, 400);
  const forged = { ...confirmation(draft), source: { width: 1, height: 1 } };
  assert.equal((await f.request(route + '/confirm', forged)).statusCode, 409);
  const nested = structuredClone(draft);
  nested.plan.roots = ['pair', 'frame', 'reels', 'plate'];
  nested.plan.elements.push({ kind: 'group', id: 'pair', children: ['right', 'left'], name: 'Pair' });
  nested.references.push(draft.plan.conceptId);
  const next = ConceptDraft.parse((await save(nested)).json());
  assert.deepEqual((await save(nested)).json(), next);
  assert.equal((await save(draft)).statusCode, 409);
  assert.equal((await approve(draft)).statusCode, 409);
  const approved = ConceptApproval.parse((await approve(next)).json());
  assert.equal((await save(next)).statusCode, 409);
  assert.deepEqual(approved.frozen.approval.elements.at(-1), nested.plan.elements.at(-1));
  assert.deepEqual(approved.frozen.references, nested.references);
  assert.deepEqual((await read()).current, approved);
  assert.equal((await f.request(route + '/edit', { approvalId: next.plan.approvalId })).statusCode, 409);
  const build: Handler = {
    input: () => ({ local() { return promiseOf(() => { return { kind: 'advance', progress: 1, checkpoint: null }; }); } }),
    prepare() { return promiseOf(() => { throw new Error('Unexpected operation'); }); },
    canPublish(tx, job) { return !!currentApproval(tx, job); },
    publish(tx, job) {
      assert.deepEqual(currentApproval(tx, job), approved.frozen);
      assert.equal(currentApproval(tx, { ...job, attempt: job.attempt + 1 }), undefined);
      assert.equal(currentApproval(tx, { ...job, payload: {} }), undefined);
    },
  };
  await runTurn(f.worker, undefined, build);
  assert.equal((await read()).current?.job?.state, 'completed');
  assert.ok(f.worker.read(tx => replay(tx, projectId, 0))?.some(row => row.event.type === 'concept'));
});

void test('blocked or cancelled builds reopen a copy once and cannot publish after correction', async t => {
  const f = await setup(t);
  const { draft, route, read, base, handler } = await generate(f);
  const confirm = (input: ConceptDraft, id: string) => f.request(route + '/confirm', confirmation(input, id));
  const first = ConceptApproval.parse((await confirm(draft, 'build')).json());
  const attempt = f.worker.write(tx => claimNext(tx, Date.now()))!;
  assert.equal(attempt.id, first.job?.id);
  f.worker.write(tx => settle(tx, attempt, { kind: 'blocked' }, handler, Date.now()));
  assert.equal((await read()).current?.canEdit, true);
  const edit = () => f.request(route + '/edit', { approvalId: draft.plan.approvalId });
  const copy = ConceptDraft.parse((await edit()).json());
  assert.notEqual(copy.plan.approvalId, draft.plan.approvalId);
  assert.deepEqual(copy.plan.grid, draft.plan.grid);
  assert.equal((await edit()).statusCode, 409);
  assert.equal((await confirm(draft, 'build')).statusCode, 409);
  copy.plan.grid.opening.x += 3;
  const fixed = ConceptDraft.parse((await f.request(route + '/draft', copy)).json());
  assert.equal((await confirm(fixed, 'build')).statusCode, 409);
  const [a, b] = await Promise.all([confirm(fixed, 'replacement'), confirm(fixed, 'replacement')]);
  const replacement = ConceptApproval.parse(a.json());
  assert.deepEqual(a.json(), b.json());
  assert.equal((await confirm(fixed, 'build')).statusCode, 409);
  assert.equal((await confirm(fixed, 'new')).statusCode, 409);
  assert.notEqual(replacement.job?.id, first.job?.id);
  assert.deepEqual(replacement.frozen.approval.grid, copy.plan.grid);
  assert.equal(bodyOf(await f.request(base + '/jobs'), JobSnapshot).jobs.length, 3);
  assert.equal(f.worker.read(tx => currentApproval(tx, attempt)), undefined);
  assert.equal(bodyOf(await f.request(base + '/jobs/' + attempt.id), JobView).state, 'blocked');
  await f.request(base + '/jobs/' + replacement.job!.id + '/control', { kind: 'cancel' });
  assert.equal((await f.request(route + '/edit', { approvalId: fixed.plan.approvalId })).statusCode, 201);
});

void test('a build that exhausts provider retries can be corrected before initialization', async t => {
  const f = await setup(t);
  const { draft, route, read, handler, base } = await generate(f);
  const body = confirmation(draft);
  const first = ConceptApproval.parse((await f.request(route + '/confirm', body)).json());
  const { conceptId, source, grid } = first.frozen.approval;
  const build: Handler = {
    ...handler, input: () => ({ workflow: { id: 'biref-cut', version: 'v4' },
      operation: { kind: 'extract', sourceId: conceptId, dimensions: source, region: grid.opening } }),
  };
  const broken = { available() { return Promise.resolve(true); },
    run() { return Promise.reject(new ProviderError('failed', 'Rendering failed')); } };
  for (let i = 0; i < 3; i++) await runTurn(f.worker, broken, build);
  const { current } = await read();
  assert.equal(current?.job?.state, 'failed');
  assert.equal(current?.canEdit, true);
  const edit = await f.request(route + '/edit', { approvalId: draft.plan.approvalId });
  const copy = ConceptDraft.parse(edit.json());
  assert.equal((await f.request(route + '/confirm', body)).statusCode, 409);
  const replacement = confirmation(copy, 'replace');
  const next = ConceptApproval.parse((await f.request(route + '/confirm', replacement)).json());
  assert.equal(next.job?.state, 'queued');
  assert.notEqual(next.job.id, first.job?.id);
  assert.deepEqual((await f.request(route + '/confirm', replacement)).json(), next);
  assert.equal(bodyOf(await f.request(base + '/jobs'), JobSnapshot).jobs.length, 3);
});

void test('an unsubmitted approval can be edited once and cannot override a replacement', async t => {
  const f = await setup(t, false);
  const { draft, route, base } = await generate(f);
  const confirm = (plan: ConceptDraft, id: string) => f.request(route + '/confirm', confirmation(plan, id));
  const saved = ConceptApproval.parse((await confirm(draft, 'first')).json());
  assert.equal(saved.job, null);
  assert.equal(saved.canEdit, true);
  const edit = () => f.request(route + '/edit', { approvalId: draft.plan.approvalId });
  const copy = ConceptDraft.parse((await edit()).json());
  assert.notEqual(copy.plan.approvalId, draft.plan.approvalId);
  assert.equal((await edit()).statusCode, 409);
  assert.equal((await confirm(draft, 'first')).statusCode, 409);
  assert.equal((await confirm(copy, 'first')).statusCode, 409);
  const replacement = ConceptApproval.parse((await confirm(copy, 'replacement')).json());
  assert.equal(replacement.job, null);
  await (await f.disconnect())(true);
  assert.equal((await confirm(copy, 'first')).statusCode, 409);
  assert.equal((await confirm(draft, 'late')).statusCode, 409);
  assert.equal(bodyOf(await f.request(base + '/jobs'), JobSnapshot).jobs.length, 1);
  const [a, b] = await Promise.all([confirm(copy, 'start'), confirm(copy, 'again')]);
  const started = ConceptApproval.parse(a.json());
  assert.deepEqual(started.frozen, replacement.frozen);
  assert.equal(started.canEdit, false);
  assert.equal(started.job?.state, 'queued');
  assert.deepEqual(b.json(), started);
  assert.deepEqual((await confirm(copy, 'replacement')).json(), started);
  assert.equal(bodyOf(await f.request(base + '/jobs'), JobSnapshot).jobs.length, 2);
});

void test('approval waits for a build handler and starts once on explicit reconfirmation', async t => {
  const f = await setup(t, false);
  const { draft, route, base } = await generate(f);
  const confirm = () => f.request(route + '/confirm', confirmation(draft));
  const saved = ConceptApproval.parse((await confirm()).json());
  assert.equal(saved.job, null);
  assert.equal(bodyOf(await f.request(base + '/jobs'), JobSnapshot).jobs.length, 1);
  await (await f.disconnect())(true);
  const resumed = ConceptApproval.parse((await confirm()).json());
  assert.equal(resumed.job?.state, 'queued');
  assert.deepEqual(resumed.frozen, saved.frozen);
  assert.deepEqual((await confirm()).json(), resumed);
});

void test('the smallest supported concept has rail clearance and can be approved without edits', async t => {
  const f = await setup(t);
  const { draft, route } = await generate(f, 'small', { width: 16, height: 16 });
  assert.deepEqual(draft.plan.source, { width: 16, height: 16 });
  assert.ok(frameOpeningFits(draft.plan, 1));
  const response = await f.request(route + '/confirm', confirmation(draft));
  assert.equal(response.statusCode, 201);
  assert.equal(ConceptApproval.parse(response.json()).job?.state, 'queued');
});

for (const launch of ['initial', 'reconfirmation'] as const) {
  void test(`${launch} approval with no room for a frame rail fails before creating a build job`, async t => {
    const f = await setup(t, launch === 'initial');
    const { draft, route, base, read } = await generate(f);
    const frame = draft.plan.elements.find(item => item.kind === 'frame');
    assert.ok(frame?.kind === 'frame');
    draft.plan.grid.opening.x = frame.region.x;
    const update = await f.request(route + '/draft', draft);
    const revised = ConceptDraft.parse(update.json());
    const confirm = () => f.request(route + '/confirm', confirmation(revised));
    if (launch === 'reconfirmation') {
      assert.equal(ConceptApproval.parse((await confirm()).json()).job, null);
      await (await f.disconnect())(true);
    }
    const rejected = await confirm();
    assert.equal(rejected.statusCode, 400);
  assert.match(bodyOf(rejected, z.object({ message: z.string() })).message, /room for frame rails on all four sides/i);
    assert.equal(bodyOf(await f.request(base + '/jobs'), JobSnapshot).jobs.length, 1);
    const { current } = await read();
    if (launch === 'initial') assert.equal(current, null);
    else assert.ok(current?.job === null && current.canEdit);
  });
}

void test('a disabled approval reserves its request and cannot be displaced by another operation', async t => {
  const f = await setup(t, false);
  const { draft, route, base } = await generate(f);
  const body = confirmation(draft);
  assert.equal((await f.request(route + '/confirm', body)).statusCode, 201);
  assert.equal((await f.request(base + '/jobs', { requestId: body.requestId, payload })).statusCode, 409);
});

for (const state of ['blocked', 'failed']) void test('an initialized scene cannot reopen a ' + state + ' build plan', async t => {
  const f = await setup(t);
  const { route, draft, projectId, handler, read } = await generate(f);
  const { sceneId } = draft.plan;
  const { plan, command } = await seedArtwork(f.worker, f.dir, projectId, sceneId);
  const saved = ConceptDraft.parse((await f.request(route + '/draft', {
    ...draft, plan: { ...draft.plan, roots: plan.roots, elements: plan.elements, grid: plan.grid },
  })).json());
  const { approvalId, planRevision } = saved.plan;
  await f.request(route + '/confirm', confirmation(saved));
  const attempt = f.worker.write(tx => claimNext(tx, Date.now()))!;
  f.worker.write(tx => {
    const current = currentApproval(tx, attempt)!;
    const document = command.document;
    document.layouts.landscape.size = saved.plan.source;
    initialize(tx, { ownerId: f.owner, projectId }, current.approval,
      { ...command, approvalId, planRevision, document }, 'scene');
    if (state === 'blocked') settle(tx, attempt, { kind: 'blocked' }, handler, Date.now());
    else {
      settle(tx, attempt, { kind: 'reject' }, handler, Date.now());
      for (let i = 0; i < 2; i++) {
        settle(tx, claimNext(tx, Date.now())!, { kind: 'reject' }, handler, Date.now());
      }
    }
  });
  assert.equal((await read()).current?.job?.state, state);
  assert.equal((await read()).current?.canEdit, false);
  assert.equal((await f.request(route + '/edit', { approvalId })).statusCode, 409);
});

void test('a cancellation after staging leaves no public file, direction or result', async t => {
  const f = await setup(t);
  const { project, job } = StartedConcept.parse((await f.request('/concepts', command)).json());
  const base = '/projects/' + project.projectId;
  const handler = conceptHandler(f.worker, f.artworkRoot);
  await runTurn(f.worker, provider, {
    ...handler, async prepare(current, result) {
      const step = await handler.prepare(current, result);
      assert.equal((await f.request(base + '/jobs/' + job.id + '/control', { kind: 'cancel' })).statusCode, 200);
      return step;
    },
  });
  assert.deepEqual((await f.request(base + '/concepts')).json(), { directions: [], current: null });
  assert.equal(bodyOf(await f.request(base + '/jobs/' + job.id), JobView).result, null);
  assert.equal(f.worker.read(tx => tx.get('SELECT 1 FROM artwork_files')), undefined);
  const files = await readdir(f.artworkRoot);
  assert.equal(files.filter(name => name.startsWith('quarantine-')).length, 1);
  assert.equal(await artworkStore(f.worker, f.artworkRoot).quarantineOrphans(), 0);
});

void test('the worker probes the recorded concept workflow and never upgrades silently', async t => {
  const f = await setup(t);
  const { project, job } = StartedConcept.parse((await f.request('/concepts', command)).json());
  const handler = conceptHandler(f.worker, f.artworkRoot);
  f.worker.write(tx => tx.run('UPDATE concept_requests SET workflow = ? WHERE job = ?',
    JSON.stringify({ id: 'flux-concept', version: 'archived' }), job.id));
  let probed;
  await runTurn(f.worker, {
    ...provider, probe(workflow) {
      return promiseOf(() => {
        probed = workflow;
        return 'unknown_workflow';
      });
    },
  }, handler);
  assert.deepEqual(probed, { id: 'flux-concept', version: 'archived' });
  assert.equal(bodyOf(await f.request('/projects/' + project.projectId + '/jobs/' + job.id), JobView).state, 'blocked');
});
