import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { hash } from '@node-rs/argon2';
import sharp from 'sharp';
import { z } from 'zod';
import {
  GamePlan, JobView, ProjectEvent, StepJob, TriesResult, WholeGameDisabled,
  type ImageOperations, type OperationInput,
} from '../../../libs/scenaria/contracts/index.ts';
import { readJob, submitJob } from '../../../libs/scenaria/jobs/index.ts';
import { appMigrations } from '../../../libs/scenaria/migrations/index.ts';
import { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { createProject, insertAccount, projectMigrations } from '../../../libs/scenaria/projects/index.ts';
import { ProviderError } from '../../../libs/scenaria/provider/index.ts';
import { controlJob, getJob } from '../../../libs/scenaria/queue/index.ts';
import { listSteps, pickStepTry, requestMoreTries } from '../../../libs/scenaria/tries/steps.ts';
import 'tsx/esm';
import { backupPoint, RecoveryError, restorePoint, validateInventory, type PrivateStore } from '../hosted/recovery.ts';
import { creativeWorker } from '../worker/creative.ts';
import { runTurn } from '../worker/runner.ts';

const { createApi } = await import('../api/http.ts');

const ORIGIN = 'http://127.0.0.1:3000';

const samplePlan: GamePlan = GamePlan.parse({
  placeAndMood: 'Moonlit enchanted pond at dusk',
  title: 'Moonlit Pond',
  host: 'Copper lantern keeper',
  sidePiece: 'Stone frog',
  frame: 'Carved dark wood frame',
  grid: { columns: 5, rows: 3 },
  windows: 'single',
  bonusLook: true,
  symbols: [
    { id: 'sym.lotus', name: 'Golden lotus' },
    { id: 'sym_koi', name: 'Koi fish' },
  ],
});

function conceptStepInput(plan: GamePlan = samplePlan): StepJob {
  return StepJob.parse({
    kind: 'step',
    step: 'concept',
    workflow: { id: 'flux-concept', version: 'v2' },
    operation: {
      kind: 'concept',
      prompt: 'Moonlit pond slot game',
      dimensions: { width: 64, height: 64 },
      references: [],
    },
    plan,
    areas: [{ id: 'frame', name: 'Frame', kind: 'frame', region: { x: 8, y: 8, width: 48, height: 48 } }],
  });
}

async function solidPng(width: number, height: number, fill: [number, number, number, number]) {
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = fill[0];
    rgba[i + 1] = fill[1];
    rgba[i + 2] = fill[2];
    rgba[i + 3] = fill[3];
  }
  const png = await sharp(rgba, { raw: { width, height, channels: 4 } }).png().toBuffer();
  return { rgba, png };
}

function fakeProvider(
  handler: (input: OperationInput, callIndex: number) => Promise<{ rgba: Uint8Array; png?: Buffer }>,
): ImageOperations {
  let calls = 0;
  return {
    available: () => Promise.resolve(true),
    async run(input) {
      calls++;
      if (input.operation.kind !== 'concept') throw new Error('Expected concept operation');
      const out = await handler(input, calls);
      const dimensions = input.operation.dimensions;
      return {
        requestId: input.requestId,
        dimensions,
        workflow: input.workflow,
        provider: 'comfyui',
        model: 'test-model',
        rgba: new Uint8Array(out.rgba),
        ...(out.png && {
          png: new Uint8Array(out.png),
          provenance: {
            requestId: input.requestId,
            dimensions,
            workflow: input.workflow,
            provider: 'comfyui',
            model: 'test-model',
            seed: input.seed ?? 0,
            prompt: input.operation.prompt,
            ...(input.operation.instructions !== undefined && { instructions: input.operation.instructions }),
            references: input.operation.references,
            settings: {},
          },
        }),
      };
    },
  };
}

function memoryStore(): PrivateStore {
  const objects = new Map<string, Buffer>();
  return {
    async put(key, source) { objects.set(key, await readFile(source)); },
    async get(key, destination) {
      const value = objects.get(key);
      if (!value) throw new Error(`Missing object: ${key}`);
      await writeFile(destination, value);
    },
  };
}

async function setupEnv(t: TestContext, wholeGame = true) {
  const dir = mkdtempSync(join(tmpdir(), 'scenaria-pick-try-'));
  const artRoot = join(dir, 'art');
  const db = openDatabase(join(dir, 'scenaria.sqlite'));
  db.migrate(projectMigrations);
  const pwHash = await hash('test');
  const ownerId = db.write(tx => insertAccount(tx, 'artist', pwHash));
  const otherId = db.write(tx => insertAccount(tx, 'other', pwHash));
  const { projectId } = db.write(tx =>
    createProject(tx, ownerId, { requestId: 'create-proj-1', name: 'Pick Try Test' }).project);
  const { projectId: otherProjectId } = db.write(tx =>
    createProject(tx, otherId, { requestId: 'create-proj-2', name: 'Other Project' }).project);
  db.migrate(appMigrations);

  const api = await createApi({
    db,
    origin: ORIGIN,
    key: randomBytes(32),
    artworkRoot: artRoot,
    wholeGame,
  });
  t.after(async () => {
    await api.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  async function signIn(username: string) {
    const csrfSchema = z.object({ csrfToken: z.string() });
    const sessionRes = await api.inject({ method: 'GET', url: '/session' });
    const guestCsrf = csrfSchema.parse(sessionRes.json()).csrfToken;
    const guestCookie = sessionRes.headers['set-cookie'];
    const guestCookieHeader = Array.isArray(guestCookie)
      ? guestCookie.map(c => c.split(';')[0]).join('; ')
      : String(guestCookie).split(';')[0]!;
    const signInRes = await api.inject({
      method: 'POST',
      url: '/session',
      headers: { origin: ORIGIN, 'x-csrf-token': guestCsrf, cookie: guestCookieHeader },
      payload: { username, password: 'test' },
    });
    assert.equal(signInRes.statusCode, 200);
    const authedCsrf = csrfSchema.parse(signInRes.json()).csrfToken;
    const authedCookie = signInRes.headers['set-cookie'];
    const authedCookieHeader = Array.isArray(authedCookie)
      ? authedCookie.map(c => c.split(';')[0]).join('; ')
      : String(authedCookie).split(';')[0]!;
    return { origin: ORIGIN, 'x-csrf-token': authedCsrf, cookie: authedCookieHeader };
  }

  const headers = await signIn('artist');
  const otherHeaders = await signIn('other');
  return { dir, artRoot, db, api, ownerId, otherId, projectId, otherProjectId, headers, otherHeaders };
}

void test('wholeGame off by default hides tries routes (404)', async t => {
  const { api, projectId, headers } = await setupEnv(t, false);

  const listRes = await api.inject({ method: 'GET', url: `/projects/${projectId}/tries`, headers });
  assert.equal(listRes.statusCode, 404);

  const pickRes = await api.inject({
    method: 'POST',
    url: `/projects/${projectId}/tries/${randomUUID()}/pick`,
    headers,
    payload: { requestId: randomUUID(), choice: { kind: 'keep' }, replaces: null },
  });
  assert.equal(pickRes.statusCode, 404);

  const moreRes = await api.inject({
    method: 'POST',
    url: `/projects/${projectId}/tries/${randomUUID()}/more`,
    headers,
    payload: { requestId: randomUUID() },
  });
  assert.equal(moreRes.statusCode, 404);
});

void test('pick, keep, three more, second-job pick landing on first, idempotence, conflict, and stale replay', async t => {
  const { dir, artRoot, db, api, projectId, headers } = await setupEnv(t, true);
  const worker = creativeWorker(db, artRoot, { wholeGame: true });
  const provider = fakeProvider(async (_input, i) => solidPng(64, 64, [i * 20, 100, 150, 255]));

  const firstJob = db.write(tx => submitJob(tx, projectId, 'req-step-1', conceptStepInput(), null, undefined, { wholeGame: true }));
  for (let i = 0; i < 3; i++) assert.equal(await runTurn(db, provider, worker.handler), true);

  // List steps returns firstJob with 3 ready tries and null pick.
  const list1 = await api.inject({ method: 'GET', url: `/projects/${projectId}/tries`, headers });
  assert.equal(list1.statusCode, 200);
  const listBody1 = list1.json<{
    projectId: string;
    steps: Array<{
      firstJobId: string;
      step: string;
      pick: unknown;
      jobs: Array<{ id: string; state: string; tries: Array<{ status: string; variantId?: string }> }>;
    }>;
  }>();
  assert.equal(listBody1.projectId, projectId);
  assert.equal(listBody1.steps.length, 1);
  assert.equal(listBody1.steps[0]!.firstJobId, firstJob.id);
  assert.equal(listBody1.steps[0]!.step, 'concept');
  assert.equal(listBody1.steps[0]!.pick, null);
  assert.equal(listBody1.steps[0]!.jobs.length, 1);
  assert.equal(listBody1.steps[0]!.jobs[0]!.tries.length, 3);

  const try1 = listBody1.steps[0]!.jobs[0]!.tries[0]!;
  assert.equal(try1.status, 'ready');
  const try1Choice = { kind: 'try' as const, jobId: firstJob.id, variantId: try1.variantId! };

  // Pick try 1.
  const pick1Req = randomUUID();
  const pick1Res = await api.inject({
    method: 'POST',
    url: `/projects/${projectId}/tries/${firstJob.id}/pick`,
    headers,
    payload: { requestId: pick1Req, choice: try1Choice, replaces: null },
  });
  assert.equal(pick1Res.statusCode, 200);
  const pick1Job = JobView.parse(pick1Res.json());
  assert.equal(pick1Job.id, firstJob.id);
  assert.equal(pick1Job.result?.kind, 'tries');
  assert.deepEqual(pick1Job.result.pick?.choice, try1Choice);
  assert.equal(pick1Job.result.pick?.replaces, null);

  // Same request twice is one pick (idempotent).
  const pick1Replay = await api.inject({
    method: 'POST',
    url: `/projects/${projectId}/tries/${firstJob.id}/pick`,
    headers,
    payload: { requestId: pick1Req, choice: try1Choice, replaces: null },
  });
  assert.equal(pick1Replay.statusCode, 200);
  assert.deepEqual(JobView.parse(pick1Replay.json()).result, pick1Job.result);

  // Two tabs pick at once: second tab sends replaces: null -> 409 Conflict.
  const tab2Conflict = await api.inject({
    method: 'POST',
    url: `/projects/${projectId}/tries/${firstJob.id}/pick`,
    headers,
    payload: { requestId: randomUUID(), choice: { kind: 'keep' }, replaces: null },
  });
  assert.equal(tab2Conflict.statusCode, 409);

  // Requesting three more tries creates a second job linked to firstJobId.
  const moreReq = randomUUID();
  const moreRes = await api.inject({
    method: 'POST',
    url: `/projects/${projectId}/tries/${firstJob.id}/more`,
    headers,
    payload: { requestId: moreReq },
  });
  assert.equal(moreRes.statusCode, 201);
  const secondJob = JobView.parse(moreRes.json());
  assert.notEqual(secondJob.id, firstJob.id);
  assert.equal(secondJob.state, 'queued');

  // Replaying the same more request returns the same second job.
  const moreReplay = await api.inject({
    method: 'POST',
    url: `/projects/${projectId}/tries/${firstJob.id}/more`,
    headers,
    payload: { requestId: moreReq },
  });
  assert.equal(moreReplay.statusCode, 201);
  assert.equal(JobView.parse(moreReplay.json()).id, secondJob.id);

  // Second tab asking for more while secondJob is queued is refused (409).
  const moreConflict = await api.inject({
    method: 'POST',
    url: `/projects/${projectId}/tries/${firstJob.id}/more`,
    headers,
    payload: { requestId: randomUUID() },
  });
  assert.equal(moreConflict.statusCode, 409);

  // While secondJob is queued, picking is refused (409), even if picking from firstJob.
  const pickWhileQueued = await api.inject({
    method: 'POST',
    url: `/projects/${projectId}/tries/${firstJob.id}/pick`,
    headers,
    payload: { requestId: randomUUID(), choice: { kind: 'keep' }, replaces: try1Choice, replacesRequestId: pick1Req },
  });
  assert.equal(pickWhileQueued.statusCode, 409);

  // Run the second job to completion.
  for (let i = 0; i < 3; i++) assert.equal(await runTurn(db, provider, worker.handler), true);
  const secondView = db.read(tx => readJob(tx, projectId, secondJob.id));
  assert.equal(secondView.state, 'completed');
  assert.equal(secondView.result?.kind, 'tries');
  const try4 = secondView.result.tries[0]!;
  assert.equal(try4.status, 'ready');
  const try4Choice = { kind: 'try' as const, jobId: secondJob.id, variantId: try4.variantId };

  // Pick from the second job (using secondJob.id in URL as well) lands on the first job.
  const pick2Req = randomUUID();
  const pick2Res = await api.inject({
    method: 'POST',
    url: `/projects/${projectId}/tries/${secondJob.id}/pick`,
    headers,
    payload: { requestId: pick2Req, choice: try4Choice, replaces: try1Choice, replacesRequestId: pick1Req },
  });
  assert.equal(pick2Res.statusCode, 200);
  const pick2Job = JobView.parse(pick2Res.json());
  assert.equal(pick2Job.id, firstJob.id);
  assert.equal(pick2Job.result?.kind, 'tries');
  assert.deepEqual(pick2Job.result.pick?.choice, try4Choice);
  assert.deepEqual(pick2Job.result.pick?.replaces, try1Choice);

  // An old request (pick1Req) that comes again after a newer pick (pick2Req) changes nothing.
  const staleReplay = await api.inject({
    method: 'POST',
    url: `/projects/${projectId}/tries/${firstJob.id}/pick`,
    headers,
    payload: { requestId: pick1Req, choice: try1Choice, replaces: null },
  });
  assert.equal(staleReplay.statusCode, 200);
  const afterStale = JobView.parse(staleReplay.json());
  assert.equal(afterStale.result?.kind, 'tries');
  assert.deepEqual(afterStale.result.pick?.choice, try4Choice);

  // Reusing pick1Req with a different choice is refused (409).
  const reusedReqDiffChoice = await api.inject({
    method: 'POST',
    url: `/projects/${projectId}/tries/${firstJob.id}/pick`,
    headers,
    payload: { requestId: pick1Req, choice: { kind: 'keep' }, replaces: null },
  });
  assert.equal(reusedReqDiffChoice.statusCode, 409);

  // Keep it as it is replaces try4Choice.
  const keepReq = randomUUID();
  const keepRes = await api.inject({
    method: 'POST',
    url: `/projects/${projectId}/tries/${firstJob.id}/pick`,
    headers,
    payload: { requestId: keepReq, choice: { kind: 'keep' }, replaces: try4Choice, replacesRequestId: pick2Req },
  });
  assert.equal(keepRes.statusCode, 200);
  const keepJob = JobView.parse(keepRes.json());
  assert.equal(keepJob.result?.kind, 'tries');
  assert.deepEqual(keepJob.result.pick?.choice, { kind: 'keep' });

  // Backup and recovery pass after picks, keep, and three more tries.
  const store = memoryStore();
  const pointId = await backupPoint(dir, store);
  const restored = mkdtempSync(join(tmpdir(), 'scenaria-pick-restored-'));
  await restorePoint(pointId, restored, store);
  const restoredDb = openDatabase(join(restored, 'scenaria.sqlite'));
  t.after(() => {
    restoredDb.close();
    rmSync(restored, { recursive: true, force: true });
  });
  assert.equal(TriesResult.parse(restoredDb.read(tx => readJob(tx, projectId, firstJob.id)).result).pick?.choice.kind, 'keep');
  validateInventory(db);
});

void test('refuses cross-account, other project, other step, older concept, and failed try', async t => {
  const { artRoot, db, api, projectId, otherProjectId, headers, otherHeaders } = await setupEnv(t, true);
  const worker = creativeWorker(db, artRoot, { wholeGame: true });

  // Provider fails on try 2, succeeds on 1 and 3.
  const provider = fakeProvider(async (_input, i) => {
    if (i === 2) throw new ProviderError('failed', 'Rejected');
    return solidPng(64, 64, [i * 30, 50, 80, 255]);
  });

  const step1 = db.write(tx => submitJob(tx, projectId, 'req-s1', conceptStepInput(), null, undefined, { wholeGame: true }));
  for (let i = 0; i < 3; i++) assert.equal(await runTurn(db, provider, worker.handler), true);

  // Older concept / another step in the same project.
  const step2 = db.write(tx => submitJob(tx, projectId, 'req-s2', conceptStepInput({
    ...samplePlan,
    title: 'Changed Plan',
  }), null, undefined, { wholeGame: true }));
  for (let i = 0; i < 3; i++) assert.equal(await runTurn(db, provider, worker.handler), true);

  // Job in another project.
  const otherJob = db.write(tx => submitJob(tx, otherProjectId, 'req-other', conceptStepInput(), null, undefined, { wholeGame: true }));
  for (let i = 0; i < 3; i++) assert.equal(await runTurn(db, provider, worker.handler), true);

  const step1Result = TriesResult.parse(db.read(tx => readJob(tx, projectId, step1.id)).result);
  const step2Result = TriesResult.parse(db.read(tx => readJob(tx, projectId, step2.id)).result);
  const otherResult = TriesResult.parse(db.read(tx => readJob(tx, otherProjectId, otherJob.id)).result);
  const step1Ready = step1Result.tries.find(entry => entry.status === 'ready')!;
  assert.equal(step1Ready.status, 'ready');
  const step2Ready = step2Result.tries.find(entry => entry.status === 'ready')!;
  assert.equal(step2Ready.status, 'ready');
  const otherReady = otherResult.tries.find(entry => entry.status === 'ready')!;
  assert.equal(otherReady.status, 'ready');

  // Cross-account access is refused (404).
  const crossList = await api.inject({ method: 'GET', url: `/projects/${projectId}/tries`, headers: otherHeaders });
  assert.equal(crossList.statusCode, 404);
  const crossPick = await api.inject({
    method: 'POST',
    url: `/projects/${projectId}/tries/${step1.id}/pick`,
    headers: otherHeaders,
    payload: { requestId: randomUUID(), choice: { kind: 'keep' }, replaces: null },
  });
  assert.equal(crossPick.statusCode, 404);

  // Try of another project is refused (404).
  const otherProjPick = await api.inject({
    method: 'POST',
    url: `/projects/${projectId}/tries/${step1.id}/pick`,
    headers,
    payload: {
      requestId: randomUUID(),
      choice: { kind: 'try', jobId: otherJob.id, variantId: otherReady.variantId },
      replaces: null,
    },
  });
  assert.equal(otherProjPick.statusCode, 404);

  // Try of another step / older concept is refused (409).
  const otherStepPick = await api.inject({
    method: 'POST',
    url: `/projects/${projectId}/tries/${step2.id}/pick`,
    headers,
    payload: {
      requestId: randomUUID(),
      choice: { kind: 'try', jobId: step1.id, variantId: step1Ready.variantId },
      replaces: null,
    },
  });
  assert.equal(otherStepPick.statusCode, 409);

  // Failed try (non-existent / non-ready variantId) is refused (404/409).
  const failedVariantPick = await api.inject({
    method: 'POST',
    url: `/projects/${projectId}/tries/${step1.id}/pick`,
    headers,
    payload: {
      requestId: randomUUID(),
      choice: { kind: 'try', jobId: step1.id, variantId: randomUUID() },
      replaces: null,
    },
  });
  assert.ok([404, 409].includes(failedVariantPick.statusCode));
});

void test('whole step status checks: queued, waiting, running, paused, interrupted refused; cancelled and dismissed allowed; retry race', async t => {
  const { artRoot, db, api, projectId, headers } = await setupEnv(t, true);
  const worker = creativeWorker(db, artRoot, { wholeGame: true });
  const provider = fakeProvider(async (_input, i) => solidPng(64, 64, [i * 25, 90, 140, 255]));

  const first = db.write(tx => submitJob(tx, projectId, 'req-state-1', conceptStepInput(), null, undefined, { wholeGame: true }));
  // Run 1 try, then pause.
  assert.equal(await runTurn(db, provider, worker.handler), true);
  db.write(tx => controlJob(tx, projectId, first.id, { kind: 'pause' }));
  assert.equal(db.read(tx => getJob(tx, projectId, first.id)?.state), 'paused');

  // Paused is refused for pick and more.
  const pickPaused = await api.inject({
    method: 'POST',
    url: `/projects/${projectId}/tries/${first.id}/pick`,
    headers,
    payload: { requestId: randomUUID(), choice: { kind: 'keep' }, replaces: null },
  });
  assert.equal(pickPaused.statusCode, 409);
  const morePaused = await api.inject({
    method: 'POST',
    url: `/projects/${projectId}/tries/${first.id}/more`,
    headers,
    payload: { requestId: randomUUID() },
  });
  assert.equal(morePaused.statusCode, 409);

  // Check waiting and running states are refused too.
  for (const state of ['waiting', 'running'] as const) {
    db.write(tx => tx.run('UPDATE worker_jobs SET job = json_set(job, \'$.state\', ?) WHERE id = ?', state, first.id));
    const res = await api.inject({
      method: 'POST',
      url: `/projects/${projectId}/tries/${first.id}/pick`,
      headers,
      payload: { requestId: randomUUID(), choice: { kind: 'keep' }, replaces: null },
    });
    assert.equal(res.statusCode, 409, `expected 409 for state ${state}`);
  }

  // Interrupted is refused, and retry race moves it back to queued (still refused).
  db.write(tx => tx.run('UPDATE worker_jobs SET job = json_set(job, \'$.state\', \'interrupted\') WHERE id = ?', first.id));
  const pickInterrupted = await api.inject({
    method: 'POST',
    url: `/projects/${projectId}/tries/${first.id}/pick`,
    headers,
    payload: { requestId: randomUUID(), choice: { kind: 'keep' }, replaces: null },
  });
  assert.equal(pickInterrupted.statusCode, 409);

  // Simulate retry race: retry transitions interrupted -> queued, pick/more still refused.
  const retryRes = await api.inject({
    method: 'POST',
    url: `/projects/${projectId}/jobs/${first.id}/control`,
    headers,
    payload: { kind: 'retry', attempt: 1, acknowledged: true },
  });
  assert.equal(retryRes.statusCode, 200);
  const pickAfterRetry = await api.inject({
    method: 'POST',
    url: `/projects/${projectId}/tries/${first.id}/pick`,
    headers,
    payload: { requestId: randomUUID(), choice: { kind: 'keep' }, replaces: null },
  });
  assert.equal(pickAfterRetry.statusCode, 409);

  // Cancel allows picking its ready try and asking for more.
  db.write(tx => controlJob(tx, projectId, first.id, { kind: 'cancel' }));
  const firstResult = TriesResult.parse(db.read(tx => readJob(tx, projectId, first.id)).result);
  const readyTry = firstResult.tries[0]!;
  assert.equal(readyTry.status, 'ready');

  const cancelPickReq = randomUUID();
  const pickCancelled = await api.inject({
    method: 'POST',
    url: `/projects/${projectId}/tries/${first.id}/pick`,
    headers,
    payload: {
      requestId: cancelPickReq,
      choice: { kind: 'try', jobId: first.id, variantId: readyTry.variantId },
      replaces: null,
    },
  });
  assert.equal(pickCancelled.statusCode, 200);

  // Ask for more, interrupt it, then dismiss it -> dismissed (cancelled) can be picked from!
  const moreRes = await api.inject({
    method: 'POST',
    url: `/projects/${projectId}/tries/${first.id}/more`,
    headers,
    payload: { requestId: randomUUID() },
  });
  assert.equal(moreRes.statusCode, 201);
  const second = JobView.parse(moreRes.json());
  assert.equal(await runTurn(db, provider, worker.handler), true);
  db.write(tx => tx.run('UPDATE worker_jobs SET job = json_set(job, \'$.state\', \'interrupted\') WHERE id = ?', second.id));

  // While second is interrupted, picking is refused.
  const pickWhileSecondInt = await api.inject({
    method: 'POST',
    url: `/projects/${projectId}/tries/${first.id}/pick`,
    headers,
    payload: {
      requestId: randomUUID(),
      choice: { kind: 'keep' },
      replaces: { kind: 'try', jobId: first.id, variantId: readyTry.variantId },
      replacesRequestId: cancelPickReq,
    },
  });
  assert.equal(pickWhileSecondInt.statusCode, 409);

  // Dismiss second -> now picking from second works!
  const dismissRes = await api.inject({
    method: 'POST',
    url: `/projects/${projectId}/jobs/${second.id}/control`,
    headers,
    payload: { kind: 'dismiss', attempt: 1 },
  });
  assert.equal(dismissRes.statusCode, 200);
  const secondResult = TriesResult.parse(db.read(tx => readJob(tx, projectId, second.id)).result);
  const secondReady = secondResult.tries[0]!;
  assert.equal(secondReady.status, 'ready');

  const pickDismissed = await api.inject({
    method: 'POST',
    url: `/projects/${projectId}/tries/${second.id}/pick`,
    headers,
    payload: {
      requestId: randomUUID(),
      choice: { kind: 'try', jobId: second.id, variantId: secondReady.variantId },
      replaces: { kind: 'try', jobId: first.id, variantId: readyTry.variantId },
      replacesRequestId: cancelPickReq,
    },
  });
  assert.equal(pickDismissed.statusCode, 200);
  assert.equal(JobView.parse(pickDismissed.json()).id, first.id);
});

void test('blocked/failed jobs allow keep and more; non-step jobs and direct lib wholeGame=false are refused', async t => {
  const { artRoot, db, api, projectId, headers } = await setupEnv(t, true);
  const worker = creativeWorker(db, artRoot, { wholeGame: true });
  const alwaysFail = fakeProvider(() => Promise.reject(new ProviderError('failed', 'Always fails')));

  const first = db.write(tx => submitJob(tx, projectId, 'req-all-fail', conceptStepInput(), null, undefined, { wholeGame: true }));
  for (let i = 0; i < 3; i++) assert.equal(await runTurn(db, alwaysFail, worker.handler), true);
  assert.equal(db.read(tx => getJob(tx, projectId, first.id)?.state), 'completed');

  // Also check blocked and failed states explicitly allow keep & more.
  let priorKeepReq: string | null = null;
  for (const state of ['blocked', 'failed'] as const) {
    db.write(tx => tx.run('UPDATE worker_jobs SET job = json_set(job, \'$.state\', ?) WHERE id = ?', state, first.id));
    const reqId = randomUUID();
    const keepRes = await api.inject({
      method: 'POST',
      url: `/projects/${projectId}/tries/${first.id}/pick`,
      headers,
      payload: {
        requestId: reqId,
        choice: { kind: 'keep' },
        replaces: priorKeepReq === null ? null : { kind: 'keep' },
        replacesRequestId: priorKeepReq,
      },
    }) as { statusCode: number };
    assert.equal(keepRes.statusCode, 200, `expected 200 for state ${state}`);
    priorKeepReq = reqId;
  }

  const moreAfterFail = await api.inject({
    method: 'POST',
    url: `/projects/${projectId}/tries/${first.id}/more`,
    headers,
    payload: { requestId: randomUUID() },
  });
  assert.equal(moreAfterFail.statusCode, 201);

  // Non-step job (legacy concept job) is refused (409).
  const legacyConcept = db.write(tx => submitJob(tx, projectId, 'req-legacy', {
    kind: 'concept',
    prompt: 'Legacy',
    references: [],
    dimensions: { width: 64, height: 64 },
  }));
  const nonStepPick = await api.inject({
    method: 'POST',
    url: `/projects/${projectId}/tries/${legacyConcept.id}/pick`,
    headers,
    payload: { requestId: randomUUID(), choice: { kind: 'keep' }, replaces: null },
  });
  assert.equal(nonStepPick.statusCode, 409);

  // Direct library calls with wholeGame=false throw WholeGameDisabled.
  assert.throws(() => db.read(tx => listSteps(tx, projectId, { wholeGame: false })), WholeGameDisabled);
  assert.throws(() => db.write(tx => pickStepTry(tx, projectId, first.id, {
    requestId: randomUUID(), choice: { kind: 'keep' }, replaces: { kind: 'keep' },
  }, { wholeGame: false })), WholeGameDisabled);
  assert.throws(() => db.write(tx => requestMoreTries(tx, projectId, first.id, {
    requestId: randomUUID(),
  }, { wholeGame: false })), WholeGameDisabled);
});

void test('A -> B -> A stale tab conflict, Keep -> Try -> Keep, replay of first A, and recovery with/without replacesRequestId', async t => {
  const { dir, artRoot, db, api, projectId, headers } = await setupEnv(t, true);
  const worker = creativeWorker(db, artRoot, { wholeGame: true });
  const provider = fakeProvider(async (_input, i) => solidPng(64, 64, [i * 20, 80, 120, 255]));

  const step1 = db.write(tx => submitJob(tx, projectId, 'req-aba-1', conceptStepInput(), null, undefined, { wholeGame: true }));
  for (let i = 0; i < 3; i++) assert.equal(await runTurn(db, provider, worker.handler), true);
  const step1Tries = TriesResult.parse(db.read(tx => readJob(tx, projectId, step1.id)).result).tries;
  const t0 = step1Tries[0]!;
  const t1 = step1Tries[1]!;
  assert.equal(t0.status, 'ready');
  assert.equal(t1.status, 'ready');
  const choiceA = { kind: 'try' as const, jobId: step1.id, variantId: t0.variantId };
  const choiceB = { kind: 'try' as const, jobId: step1.id, variantId: t1.variantId };

  // A -> B -> A
  const reqA1 = randomUUID();
  const resA1 = await api.inject({
    method: 'POST', url: `/projects/${projectId}/tries/${step1.id}/pick`, headers,
    payload: { requestId: reqA1, choice: choiceA, replaces: null },
  });
  assert.equal(resA1.statusCode, 200);

  const reqB = randomUUID();
  const resB = await api.inject({
    method: 'POST', url: `/projects/${projectId}/tries/${step1.id}/pick`, headers,
    payload: { requestId: reqB, choice: choiceB, replaces: choiceA, replacesRequestId: reqA1 },
  });
  assert.equal(resB.statusCode, 200);

  // Replacement without replacesRequestId is refused (409).
  const missingIdRes = await api.inject({
    method: 'POST', url: `/projects/${projectId}/tries/${step1.id}/pick`, headers,
    payload: { requestId: randomUUID(), choice: choiceA, replaces: choiceB },
  });
  assert.equal(missingIdRes.statusCode, 409);

  const reqA2 = randomUUID();
  const resA2 = await api.inject({
    method: 'POST', url: `/projects/${projectId}/tries/${step1.id}/pick`, headers,
    payload: { requestId: reqA2, choice: choiceA, replaces: choiceB, replacesRequestId: reqB },
  });
  assert.equal(resA2.statusCode, 200);

  // Stale tab still thinks reqA1 is current -> refused (409) even though current choice is also A.
  const staleTabRes = await api.inject({
    method: 'POST', url: `/projects/${projectId}/tries/${step1.id}/pick`, headers,
    payload: { requestId: randomUUID(), choice: choiceB, replaces: choiceA, replacesRequestId: reqA1 },
  });
  assert.equal(staleTabRes.statusCode, 409);

  // Replay of first A (reqA1) after second A (reqA2) returns current state and writes nothing.
  const replayA1 = await api.inject({
    method: 'POST', url: `/projects/${projectId}/tries/${step1.id}/pick`, headers,
    payload: { requestId: reqA1, choice: choiceA, replaces: null },
  });
  assert.equal(replayA1.statusCode, 200);
  const replayPick = TriesResult.parse(JobView.parse(replayA1.json()).result).pick;
  assert.equal(replayPick?.requestId, reqA2);

  // Keep -> Try -> Keep with stale Keep -> Keep and Keep -> Try conflicts on another step.
  const step2 = db.write(tx => submitJob(tx, projectId, 'req-aba-2', conceptStepInput({
    ...samplePlan,
    title: 'Keep ABA',
  }), null, undefined, { wholeGame: true }));
  for (let i = 0; i < 3; i++) assert.equal(await runTurn(db, provider, worker.handler), true);
  const step2Try = TriesResult.parse(db.read(tx => readJob(tx, projectId, step2.id)).result).tries[0]!;
  assert.equal(step2Try.status, 'ready');
  const step2Choice = { kind: 'try' as const, jobId: step2.id, variantId: step2Try.variantId };

  const reqK1 = randomUUID();
  assert.equal((await api.inject({
    method: 'POST', url: `/projects/${projectId}/tries/${step2.id}/pick`, headers,
    payload: { requestId: reqK1, choice: { kind: 'keep' }, replaces: null },
  })).statusCode, 200);

  const reqT = randomUUID();
  assert.equal((await api.inject({
    method: 'POST', url: `/projects/${projectId}/tries/${step2.id}/pick`, headers,
    payload: { requestId: reqT, choice: step2Choice, replaces: { kind: 'keep' }, replacesRequestId: reqK1 },
  })).statusCode, 200);

  const reqK2 = randomUUID();
  assert.equal((await api.inject({
    method: 'POST', url: `/projects/${projectId}/tries/${step2.id}/pick`, headers,
    payload: { requestId: reqK2, choice: { kind: 'keep' }, replaces: step2Choice, replacesRequestId: reqT },
  })).statusCode, 200);

  // Concurrent/stale Keep -> Keep and Keep -> Try both get 409.
  assert.equal((await api.inject({
    method: 'POST', url: `/projects/${projectId}/tries/${step2.id}/pick`, headers,
    payload: { requestId: randomUUID(), choice: { kind: 'keep' }, replaces: { kind: 'keep' }, replacesRequestId: reqK1 },
  })).statusCode, 409);
  assert.equal((await api.inject({
    method: 'POST', url: `/projects/${projectId}/tries/${step2.id}/pick`, headers,
    payload: { requestId: randomUUID(), choice: step2Choice, replaces: { kind: 'keep' }, replacesRequestId: reqK1 },
  })).statusCode, 409);

  // Backup and recovery pass with replacesRequestId present.
  const store = memoryStore();
  const pointId = await backupPoint(dir, store);
  const restored = mkdtempSync(join(tmpdir(), 'scenaria-aba-restored-'));
  await restorePoint(pointId, restored, store);
  const restoredDb = openDatabase(join(restored, 'scenaria.sqlite'));
  t.after(() => {
    restoredDb.close();
    rmSync(restored, { recursive: true, force: true });
  });
  assert.equal(TriesResult.parse(restoredDb.read(tx => readJob(tx, projectId, step1.id)).result).pick?.requestId, reqA2);
  validateInventory(db);

  // Recovery rejects a journal entry with a mismatched replacesRequestId.
  const tamperedEvent = db.read(tx => tx.get(
    `SELECT sequence, payload FROM event_journal WHERE project = ?
      AND payload ->> '$.type' = 'result' AND payload ->> '$.result.pick.requestId' = ?`,
    projectId, reqA2,
  ));
  assert.ok(tamperedEvent);
  const parsedEvent = ProjectEvent.shape.event.parse(JSON.parse(String(tamperedEvent.payload)));
  if (parsedEvent.type !== 'result' || parsedEvent.result.kind !== 'tries' || !parsedEvent.result.pick) {
    throw new Error('Expected tries pick event');
  }
  parsedEvent.result.pick.replacesRequestId = reqA1;
  db.write(tx => tx.run(
    'UPDATE event_journal SET payload = ? WHERE project = ? AND sequence = ?',
    JSON.stringify(parsedEvent), projectId, Number(tamperedEvent.sequence),
  ));
  assert.throws(() => validateInventory(db), (error: unknown) =>
    error instanceof RecoveryError && error.message === 'Pick replacement request ID does not match prior pick');

  // Recovery accepts a legacy Slice 7 record without replacesRequestId.
  delete parsedEvent.result.pick.replacesRequestId;
  db.write(tx => {
    tx.run(
      'UPDATE event_journal SET payload = ? WHERE project = ? AND sequence = ?',
      JSON.stringify(parsedEvent), projectId, Number(tamperedEvent.sequence),
    );
    const jobRes = TriesResult.parse(JSON.parse(String(tx.get('SELECT result FROM job_results WHERE project = ? AND job = ?', projectId, step1.id)?.result)));
    if (jobRes.pick) delete jobRes.pick.replacesRequestId;
    tx.run('UPDATE job_results SET result = ? WHERE project = ? AND job = ?', JSON.stringify(jobRes), projectId, step1.id);
  });
  validateInventory(db);
});

void test('two concept jobs in one project: pick and three more on older concept stay allowed without changing newer step', async t => {
  const { artRoot, db, api, projectId, headers } = await setupEnv(t, true);
  const worker = creativeWorker(db, artRoot, { wholeGame: true });
  const provider = fakeProvider(async (_input, i) => solidPng(64, 64, [i * 25, 70, 130, 255]));

  const older = db.write(tx => submitJob(tx, projectId, 'req-old-concept', conceptStepInput(), null, undefined, { wholeGame: true }));
  for (let i = 0; i < 3; i++) assert.equal(await runTurn(db, provider, worker.handler), true);

  const newer = db.write(tx => submitJob(tx, projectId, 'req-new-concept', conceptStepInput({
    ...samplePlan,
    title: 'Newer Concept',
  }), null, undefined, { wholeGame: true }));
  for (let i = 0; i < 3; i++) assert.equal(await runTurn(db, provider, worker.handler), true);

  // Pick on newer concept first.
  const newerTries = TriesResult.parse(db.read(tx => readJob(tx, projectId, newer.id)).result).tries;
  const newerTry = newerTries[0]!;
  assert.equal(newerTry.status, 'ready');
  const newerPickReq = randomUUID();
  assert.equal((await api.inject({
    method: 'POST', url: `/projects/${projectId}/tries/${newer.id}/pick`, headers,
    payload: { requestId: newerPickReq, choice: { kind: 'try', jobId: newer.id, variantId: newerTry.variantId }, replaces: null },
  })).statusCode, 200);

  // Pick and three more on older concept both work, and newer step's pick is unchanged.
  const olderTries = TriesResult.parse(db.read(tx => readJob(tx, projectId, older.id)).result).tries;
  const olderTry = olderTries[0]!;
  assert.equal(olderTry.status, 'ready');
  const olderPickRes = await api.inject({
    method: 'POST', url: `/projects/${projectId}/tries/${older.id}/pick`, headers,
    payload: { requestId: randomUUID(), choice: { kind: 'try', jobId: older.id, variantId: olderTry.variantId }, replaces: null },
  });
  assert.equal(olderPickRes.statusCode, 200);

  const olderMoreRes = await api.inject({
    method: 'POST', url: `/projects/${projectId}/tries/${older.id}/more`, headers,
    payload: { requestId: randomUUID() },
  });
  assert.equal(olderMoreRes.statusCode, 201);

  const newerAfter = TriesResult.parse(db.read(tx => readJob(tx, projectId, newer.id)).result).pick;
  assert.equal(newerAfter?.requestId, newerPickReq);
});
