import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { get, type IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { hash } from '@node-rs/argon2';
import sharp from 'sharp';
import { runTurn, type Handler } from '../worker/runner.ts';
import { creativeWorker } from '../worker/creative.ts';
import { artworkStore } from '../../../libs/scenaria/artwork/index.ts';
import { ProjectEvent, JobSnapshot, JobPayload, ConfirmPlan, SelectCandidate, type ReportOperationSteps } from '../../../libs/scenaria/contracts/index.ts';
import { appendChat, MissingReference, publishResult, reportIssue, submitJob } from '../../../libs/scenaria/jobs/index.ts';
import { readLiveProgress, writeLiveSteps } from '../../../libs/scenaria/jobs/progress.ts';
import { appMigrations } from '../../../libs/scenaria/migrations/index.ts';
import { initialize } from '../../../libs/scenaria/revisions/index.ts';
import { seedArtwork } from './revision-fixture.ts';
import { approval } from '../../../libs/scenaria/testing/index.ts';
import { fakeOperations } from '../../../libs/scenaria/testing/operations.ts';
import { claimNext, controlJob, enqueue, retryWarning, settle } from '../../../libs/scenaria/queue/index.ts';
import { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { createProject, insertAccount } from '../../../libs/scenaria/projects/index.ts';
import { endpoint as comfyEndpoint } from '../../../libs/scenaria/provider/tests/endpoint.ts';
import 'tsx/esm';

const { createApi } = await import('../api/http.ts');
const origin = 'https://studio.example';
const prompt = '  A garden\n at sunset.  ';
const payload = { kind: 'concept', prompt, dimensions: approval.source, references: [] };
const command = { requestId: 'first', payload };

async function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'scenaria-jobs-'));
  const path = join(dir, 'test.sqlite');
  const key = randomBytes(32);
  const worker = openDatabase(path);
  // Exercise an upgrade from a database last opened by the revision API.
  worker.migrate(appMigrations.filter(migration => migration.id <= 1100));
  let db = openDatabase(path);
  const start = async () => {
    const app = await createApi({ db, key, origin, artworkRoot: dir });
    await app.listen(0, '127.0.0.1');
    return app;
  };
  let app = await start();
  const restart = async () => {
    await app.close();
    db.close();
    db = openDatabase(path);
    app = await start();
  };
  t.after(async () => {
    await app.close();
    db.close();
    worker.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const passwordHash = await hash('test');
  async function signIn(username: string) {
    worker.write(tx => insertAccount(tx, username, passwordHash));
    const guest = await app.inject('/session');
    function headers(response: typeof guest) {
      return { origin, cookie: String(response.headers['set-cookie']).split(';')[0]!,
        'x-csrf-token': String(response.json().csrfToken) };
    }
    const response = await app.inject({ method: 'POST', url: '/session', headers: headers(guest),
      payload: { username, password: 'test' } });
    assert.equal(response.statusCode, 200);
    const signedIn = headers(response);
    const anonymous = headers(guest);
    assert.match(anonymous.cookie, /^__Host-scenaria-guest=/);
    assert.match(signedIn.cookie, /^__Host-scenaria=/);
    return { ...signedIn, cookie: signedIn.cookie + '; ' + anonymous.cookie };
  }
  const owner = await signIn('ada');
  const other = await signIn('bo');
  const project = await app.inject({ method: 'POST', url: '/projects', headers: owner,
    payload: { name: 'Synthetic', requestId: 'new' } });
  const projectId = String(project.json().projectId);
  const base = '/projects/' + projectId;
  const request = (route: string, body?: object, headers = owner) =>
    app.inject({ url: base + route, headers, ...(body ? { method: 'POST' as const, payload: body } : {}) });
  return { request, restart, other, owner, worker, projectId, dir, store: artworkStore(worker, dir),
    url: async () => await app.getUrl() + base };
}

test('submit once, retain verbatim Chat, pause and resume after an API restart', async t => {
  const { request, restart } = await fixture(t);
  const first = await request('/jobs', command);
  assert.equal(first.statusCode, 201);
  assert.deepEqual((await request('/jobs', command)).json(), first.json());
  assert.equal((await request('/jobs', { ...command, payload: { ...payload, prompt: 'Changed' } })).statusCode, 409);
  const job = '/jobs/' + first.json().id;
  const control = job + '/control';
  assert.equal((await request(control, { kind: 'pause' })).json().state, 'paused');
  await restart();
  assert.equal((await request(control, { kind: 'pause' })).json().state, 'paused');
  const state = (await request('/jobs')).json();
  assert.equal(state.jobs.length, 1);
  assert.equal(state.jobs[0].state, 'paused');
  assert.equal(state.chat.entries[0].message.prompt, prompt);
  assert.equal(state.chat.entries.length, 2);
  assert.equal((await request(control, { kind: 'resume' })).json().state, 'queued');
  assert.equal((await request(control, { kind: 'cancel' })).json().state, 'cancelled');
  assert.equal((await request(control, { kind: 'resume' })).statusCode, 409);
  assert.equal((await request(job)).json().state, 'cancelled');
});

const handler: Handler = {
  input: () => ({
    workflow: { id: 'garden', version: 'v1' }, operation: { ...payload, kind: 'concept' },
  }),
  canPublish: () => true,
  async prepare() { return { kind: 'advance', progress: 1, checkpoint: { private: 'internal-only' } }; },
  publish(tx, job) {
    appendChat(tx, job.projectId, job.id, { kind: 'director', text: 'Reviewed' });
    appendChat(tx, job.projectId, job.id,
      { kind: 'issue', issueId: 'flag', elementId: 'left', text: 'Check the edge' });
    appendChat(tx, job.projectId, job.id, { kind: 'summary', text: 'Done' });
    publishResult(tx, job.projectId, job.id, { kind: 'concept', conceptId: 'art', thumbnailId: 'thumb' });
  },
};

type Fixture = Awaited<ReturnType<typeof fixture>>;
async function artwork({ store, projectId }: Fixture) {
  const size = { width: 2, height: 2 };
  const bytes = await sharp({ create: { ...size, channels: 4, background: 'red' } }).png().toBuffer();
  await store.publish(projectId, {
    variant: { id: 'art', assetId: 'garden', sourceId: 'art', pivot: { x: 0, y: 0 },
      crop: { source: size, region: { ...size, x: 0, y: 0 }, output: size } },
    prompt, provider: 'fake', model: 'fake', workflow: { id: 'garden', version: 'v1' },
    references: [], settings: {}, derivatives: ['thumb'],
  }, [{ id: 'art', bytes }, { id: 'thumb', bytes }]);
  return bytes;
}

async function stream(f: Fixture, after: number, last?: number) {
  const response = await fetch(await f.url() + '/events?after=' + after, {
    headers: { ...f.owner, ...(last === undefined ? {} : { 'Last-Event-ID': String(last) }) },
    signal: AbortSignal.timeout(10000),
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type')!, /text\/event-stream/);
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let data = '';
  async function frameNext() {
    for (;;) {
      const end = data.indexOf('\n\n');
      if (end >= 0) {
        const frame = data.slice(0, end);
        data = data.slice(end + 2);
        if (frame.startsWith(':')) continue;
        return frame;
      }
      const chunk = await reader.read();
      if (chunk.done) return null;
      data += chunk.value;
    }
  }
  async function next() {
    for (;;) {
      const frame = await frameNext();
      if (frame === null) return null;
      if (frame.startsWith('event: job-progress\n')) continue;
      const item = ProjectEvent.parse(JSON.parse(frame.split('data: ')[1]!));
      assert.equal(frame.split('\n')[0], 'id: ' + item.sequence);
      return item;
    }
  }
  return { next, frameNext, close: () => reader.cancel() };
}

test('live concept steps are private, survive reconnect, and leave Chat unchanged', async t => {
  const f = await fixture(t);
  await artwork(f);
  const job = (await f.request('/jobs', command)).json();
  const ready = Promise.withResolvers<void>();
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  let late: ReportOperationSteps | undefined;
  const turn = runTurn(f.worker, { ...fakeOperations,
    async run(input, signal, report) {
      late = report;
      ready.resolve();
      await first.promise;
      report?.({ step: 2, total: 7 });
      await second.promise;
      report?.({ step: 5, total: 7 });
      await finish.promise;
      return fakeOperations.run(input, signal);
    },
  }, handler);
  await ready.promise;
  const initial = JobSnapshot.parse((await f.request('/jobs')).json());
  let live = await stream(f, initial.cursor);
  async function expectProgress(steps: object[]) {
    for (;;) {
      const frame = await live.frameNext();
      assert.ok(frame, 'stream ended before progress arrived');
      if (!frame.startsWith('event: job-progress\n')) continue;
      assert.deepEqual(JSON.parse(frame.split('data: ')[1]!), { projectId: f.projectId, jobs: steps });
      return;
    }
  }
  const stage = { jobId: job.id, attempt: 1, stage: 'concept' };
  try {
    assert.equal((await f.request('/events', undefined, f.other)).statusCode, 404);
    assert.ok(late, 'the worker supplies a live progress callback');
    f.worker.write(tx => {
      const foreignOwner = insertAccount(tx, 'other-owner', 'synthetic');
      const { projectId } = createProject(tx, foreignOwner, { name: 'Other', requestId: 'create' }).project;
      const buildJob = enqueue(tx, f.projectId, 'build', { kind: 'build', approval, references: [] });
      const build = claimNext(tx, Date.now())!;
      assert.equal(build.id, buildJob.id);
      writeLiveSteps(tx, build, { step: 6, total: 11 });
      const otherJob = enqueue(tx, projectId, 'other-job', payload);
      const otherClaim = claimNext(tx, Date.now())!;
      assert.equal(otherClaim.id, otherJob.id);
      writeLiveSteps(tx, otherClaim, { step: 8, total: 13 });
      assert.deepEqual(readLiveProgress(tx, projectId).jobs,
        [{ jobId: otherJob.id, attempt: 1, stage: 'concept', steps: { step: 8, total: 13 } }]);
    });
    await expectProgress([stage]);
    first.resolve();
    await expectProgress([{ ...stage, steps: { step: 2, total: 7 } }]);
    const during = JobSnapshot.parse((await f.request('/jobs')).json());
    assert.deepEqual(during.chat, initial.chat);
    assert.equal(during.cursor, initial.cursor + 2); // only the build's enqueue and dispatch
    await live.close();
    live = await stream(f, initial.cursor);
    await expectProgress([{ ...stage, steps: { step: 2, total: 7 } }]);
    second.resolve();
    await expectProgress([{ ...stage, steps: { step: 5, total: 7 } }]);
    finish.resolve();
    await turn;
    late?.({ step: 7, total: 7 });
    await expectProgress([]);
    assert.equal((await f.request('/jobs/' + job.id)).json().state, 'completed');
  } finally {
    first.resolve();
    second.resolve();
    finish.resolve();
    await live.close();
    await turn;
  }
});

test('progress from the production provider reaches the active queue claim', { timeout: 10000 }, async t => {
  const f = await fixture(t);
  const dimensions = { width: 320, height: 176 };
  const png = await sharp({ create: { ...dimensions, channels: 4, background: 'red' } }).png().toBuffer();
  const { origin, fake, connected, polled, promptId } = await comfyEndpoint(t, png, 'flux1-dev-fp8.safetensors', true);
  const { handler, provider } = creativeWorker(f.worker, f.dir);
  const job = (await f.request('/jobs', { ...command, payload: { ...payload, dimensions } })).json();
  const initial = JobSnapshot.parse((await f.request('/jobs')).json());
  const live = await stream(f, initial.cursor);
  fake.pending = true;
  const turn = runTurn(f.worker, provider(origin), handler);
  try {
    const [socket] = await Promise.race([Promise.all([connected, polled]), turn.then(() => {
      throw new Error('Concept worker stopped before contacting the provider');
    })]);
    await socket.send({ type: 'progress', data: { value: 3, max: 20, prompt_id: promptId, node: '6' } });
    for (;;) {
      const frame = await live.frameNext();
      assert.ok(frame);
      if (!frame.startsWith('event: job-progress\n') || !frame.includes('"step":3')) continue;
      assert.deepEqual(JSON.parse(frame.split('data: ')[1]!), { projectId: f.projectId,
        jobs: [{ jobId: job.id, attempt: 1, stage: 'concept', steps: { step: 3, total: 20 } }] });
      break;
    }
  } finally {
    fake.pending = false;
    await live.close();
    await turn;
  }
  assert.equal((await f.request('/jobs/' + job.id)).json().state, 'completed');
});

test('redispatch clears steps and rejects stale claim, attempt and cancelled updates', async t => {
  const f = await fixture(t);
  const job = (await f.request('/jobs', command)).json();
  f.worker.write(tx => {
    const now = Date.now();
    const first = claimNext(tx, now)!;
    writeLiveSteps(tx, first, { step: 6, total: 10 });
    const publisher = { canPublish: () => false, publish: () => undefined };
    settle(tx, first, { kind: 'interrupted' }, publisher, now);
    controlJob(tx, f.projectId, job.id, { kind: 'retry', attempt: 1, acknowledged: true });
    assert.deepEqual(readLiveProgress(tx, f.projectId).jobs, []);
    const next = claimNext(tx, now)!;
    const stage = { jobId: job.id, attempt: next.attempt, stage: 'concept' };
    writeLiveSteps(tx, { ...next, claim: first.claim }, { step: 7, total: 10 });
    writeLiveSteps(tx, { ...next, attempt: first.attempt }, { step: 8, total: 10 });
    assert.deepEqual(readLiveProgress(tx, f.projectId).jobs, [stage]);
    writeLiveSteps(tx, next, { step: 2, total: 10 });
    assert.deepEqual(readLiveProgress(tx, f.projectId).jobs, [{ ...stage, steps: { step: 2, total: 10 } }]);
    controlJob(tx, f.projectId, job.id, { kind: 'cancel' });
    writeLiveSteps(tx, next, { step: 9, total: 10 });
    assert.equal(tx.get('SELECT live_steps FROM worker_jobs WHERE id=?', job.id)?.live_steps, null);
  });
});

test('worker crosses snapshot and API restart, replay joins live results without a second submission', async t => {
  const f = await fixture(t);
  const { request, worker } = f;
  await artwork(f);
  await request('/jobs', command);
  const snapshot = () => request('/jobs').then(r => JobSnapshot.parse(r.json()));
  const initial = await snapshot();
  const old = await stream(f, initial.cursor);
  await old.close();
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const turn = runTurn(worker, { ...fakeOperations, async run(input, signal) {
    started.resolve();
    await finish.promise;
    return fakeOperations.run(input, signal);
  } }, handler);
  await started.promise;
  await f.restart();
  assert.equal((await snapshot()).jobs[0]?.state, 'running');
  const live = await stream(f, 0, initial.cursor);
  const running = await live.next();
  assert.equal(running?.sequence, initial.cursor + 1);
  assert.equal(running?.event.type, 'job');
  finish.resolve();
  await turn;
  const completed = await snapshot();
  assert.equal(completed.jobs.length, 1);
  assert.equal(completed.jobs[0]?.state, 'completed');
  assert.equal(completed.jobs[0]?.result?.kind, 'concept');
  assert.doesNotMatch((await request('/jobs')).body, /claim|internal-only|checkpoint/);
  const types = [];
  for (let i = running.sequence + 1; i <= completed.cursor; i++) {
    const item = await live.next();
    assert.equal(item?.sequence, i);
    types.push(item.event.type);
  }
  assert.deepEqual(types, ['chat', 'chat', 'chat', 'result', 'job']);
  await live.close();
  await f.restart();
  assert.deepEqual(await snapshot(), completed);
  const replayed = await stream(f, completed.cursor - 1);
  assert.equal((await replayed.next())?.sequence, completed.cursor);
  await replayed.close();
  const latest = (await request('/chat?limit=2')).json();
  const older = (await request('/chat?limit=2&before=' + latest.before)).json();
  assert.deepEqual([...older.entries, ...latest.entries], completed.chat.entries);
  assert.equal(older.before, null);
  const route = '/jobs/' + completed.jobs[0]!.id + '/control';
  const retry = { kind: 'retryElement', requestId: 'new', elementId: 'left', issueId: 'flag' };
  assert.equal((await request(route, { ...retry, elementId: 'right' })).statusCode, 404);
  const next = await request(route, retry);
  assert.equal(next.statusCode, 200);
  assert.deepEqual((await request(route, retry)).json(), next.json());
  assert.equal((await request(route, { ...retry, requestId: 'twice' })).statusCode, 409);
  assert.equal((await snapshot()).jobs.length, 2);
});

test('interrupted attempts require a matching acknowledgement, dismissal survives restart', async t => {
  const { request, restart, worker } = await fixture(t);
  const id = (await request('/jobs', command)).json().id;
  const route = '/jobs/' + id;
  const control = (action: object) => request(route + '/control', action);
  const interrupt = () => runTurn(worker, { ...fakeOperations, async run() { throw new Error('lost'); } }, handler);
  await interrupt();
  await restart();
  assert.equal((await request(route)).json().warning, retryWarning);
  const retry = { kind: 'retry', attempt: 1, acknowledged: true };
  assert.equal((await control({ ...retry, acknowledged: false })).statusCode, 400);
  assert.equal((await control(retry)).json().attempt, 2);
  await restart();
  assert.equal((await control(retry)).statusCode, 409);
  await interrupt();
  assert.equal((await control({ kind: 'dismiss', attempt: 1 })).statusCode, 409);
  assert.equal((await control({ kind: 'dismiss', attempt: 2 })).json().state, 'cancelled');
  await restart();
  assert.equal((await request(route)).json().state, 'cancelled');
});

test('deny foreign reads and commands, scope file references and end streams on lost access', async t => {
  const f = await fixture(t);
  const { request, other, worker } = f;
  const bytes = await artwork(f);
  const first = await request('/jobs', command);
  const job = '/jobs/' + first.json().id;
  for (const route of ['/jobs', job, '/chat', '/events', '/files/art', '/files/thumb']) {
    assert.equal((await request(route, undefined, other)).statusCode, 404, route);
  }
  assert.equal((await request('/jobs', command, other)).statusCode, 404);
  for (const route of ['/chat?limit=0', '/events?after=invalid']) {
    assert.equal((await request(route, undefined, other)).statusCode, 404);
    assert.equal((await request(route)).statusCode, 400);
  }
  assert.equal((await request(job + '/control', { kind: 'cancel' }, other)).statusCode, 404);
  for (const file of ['art', 'thumb']) {
    const read = await request('/files/' + file);
    assert.equal(read.headers['content-type'], 'image/png');
    assert.deepEqual(read.rawPayload, bytes);
  }
  assert.equal((await request('/jobs', { requestId: 'second', payload: { ...payload, references: ['missing'] } })).statusCode, 404);
  assert.equal((await request('/jobs', { requestId: 'second', payload: { ...payload, claim: 'forged' } })).statusCode, 400);
  assert.equal((await request('/jobs', { requestId: 'second', payload: { kind: 'build', approval, references: [] } })).statusCode, 400);
  const live = await stream(f, (await request('/jobs')).json().cursor);
  worker.write(tx => tx.run('UPDATE sessions SET expires_at = 0'));
  assert.equal(await live.next(), null);
  assert.equal((await request('/events')).statusCode, 401);
});

test('frozen approval, refinement, build progress and candidate selection examples', () => {
  const target = { revisionId: 'r1', elementId: 'left', variantId: 'left-1' };
  ConfirmPlan.parse({ requestId: 'approve', conceptId: 'painting', planRevision: 1, source: approval.source });
  JobPayload.parse({ kind: 'build', approval, references: [] });
  JobPayload.parse({ kind: 'refine', ...target, change: { kind: 'prompt', prompt } });
  SelectCandidate.parse({ requestId: 'select', ...target, candidateId: 'candidate' });
  ProjectEvent.parse({ projectId: 'demo', sequence: 1,
    event: { type: 'job', jobId: 'build', state: 'running', progress: 0.25 } });
});

test('an unpublishable file rolls back the result, Chat and journal as a unit', async t => {
  const { request, worker } = await fixture(t);
  await request('/jobs', command);
  await assert.rejects(runTurn(worker, fakeOperations, handler));
  const state = JobSnapshot.parse((await request('/jobs')).json());
  assert.equal(state.jobs[0]?.state, 'interrupted');
  assert.equal(state.jobs[0]?.result, null);
  assert.deepEqual(state.chat.entries.map(e => e.message.kind), ['prompt']);
  assert.equal(state.cursor, 4); // queued, prompt, running, interrupted
});

test('events tail a later commit and close on server shutdown', async t => {
  const f = await fixture(t);
  const live = await stream(f, 0);
  await f.request('/jobs', command);
  assert.equal((await live.next())?.event.type, 'job');
  assert.equal((await live.next())?.event.type, 'chat');
  await f.restart();
  assert.equal(await live.next(), null);
});

test('a paused reader with a backlog cannot block API shutdown', async t => {
  const f = await fixture(t);
  const job = (await f.request('/jobs', command)).json();
  // Exceed the TCP receive window even on hosts with large socket buffers.
  const text = 'a'.repeat(8192);
  f.worker.write(tx => {
    for (let i = 0; i < 2048; i++) {
      appendChat(tx, f.projectId, job.id, { kind: 'director', text });
    }
  });
  const url = await f.url() + '/events?after=0';
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    get(url, { headers: f.owner }, res => {
      res.pause();
      res.once('readable', () => resolve(res));
    }).once('error', reject);
  });
  // Only release the reader on timeout so the failing case can still clean up.
  let timedOut = false;
  const guard = setTimeout(() => {
    timedOut = true;
    response.destroy();
  }, 4000);
  try {
    assert.equal(response.statusCode, 200);
    assert.ok(response.isPaused());
    await f.restart();
    assert.equal(timedOut, false, 'shutdown waited for the paused reader');
    assert.equal((await f.request('/jobs/' + job.id)).json().state, 'queued');
  } finally {
    clearTimeout(guard);
    response.destroy();
  }
});

test('a capability probe is private, and a paused probe cannot dispatch after restart', async t => {
  const { request, worker, restart } = await fixture(t);
  const job = (await request('/jobs', command)).json();
  const route = '/jobs/' + job.id + '/control';
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<boolean>();
  let dispatches = 0;
  const pending = runTurn(worker, {
    available() { started.resolve(); return finish.promise; },
    async run(input, signal) {
      dispatches++;
      return fakeOperations.run(input, signal);
    },
  }, handler);
  await started.promise;
  const response = await request('/jobs');
  assert.doesNotMatch(response.body, /reservedUntil|claim|retryContext|checkpoint/);
  const during = JobSnapshot.parse(response.json());
  assert.equal(during.jobs[0]?.state, 'queued');
  assert.equal(during.cursor, 2);
  assert.equal((await request(route, { kind: 'pause' })).json().state, 'paused');
  finish.resolve(true);
  await pending;
  await restart();
  assert.equal((await request(route, { kind: 'resume' })).json().state, 'queued');
  await runTurn(worker, { ...fakeOperations, async probe() { return 'unknown_workflow'; } }, handler);
  const blocked = (await request('/jobs/' + job.id)).json();
  assert.equal(blocked.state, 'blocked');
  assert.equal(dispatches, 0);
  assert.equal((await request(route, { kind: 'retry', acknowledged: true, attempt: 1 })).statusCode, 409);
});

test('foreign artwork cannot be referenced from an owned project or recovered by file ID', async t => {
  const f = await fixture(t);
  const second = await fetch((await f.url()).split('/projects/')[0]! + '/projects', {
    method: 'POST', headers: { ...f.other, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Other', requestId: 'other' }),
  });
  assert.equal(second.status, 201);
  const projectId = (await second.json()).projectId;
  await artwork({ ...f, projectId });
  assert.equal((await f.request('/files/thumb')).statusCode, 404);
  assert.equal((await f.request('/jobs', { ...command, payload: { ...payload, references: ['art'] } })).statusCode, 404);
  const snapshot = JobSnapshot.parse((await f.request('/jobs')).json());
  assert.equal(snapshot.cursor, 0);
  assert.deepEqual(snapshot.chat.entries, []);
  assert.deepEqual(snapshot.jobs, []);
});

const retry = { kind: 'retryElement', requestId: 'r1', elementId: 'left', issueId: 'flag' };

test('two passes and a retry publish distinct reports for the same flaw', async t => {
  const f = await fixture(t);
  await artwork(f);
  const source = (await f.request('/jobs', command)).json();
  const route = '/jobs/' + source.id + '/control';
  const pass = (progress: number) => runTurn(f.worker, fakeOperations, {
    ...handler, async prepare() { return { kind: 'advance', progress, checkpoint: null }; },
    publish(tx, job) {
      reportIssue(tx, job.projectId, job.id, { elementId: 'left', text: 'Check the edge' });
      publishResult(tx, job.projectId, job.id, { kind: 'concept', conceptId: 'art' });
    },
  });
  await pass(0.5);
  await pass(1);
  const state = async () => JobSnapshot.parse((await f.request('/jobs')).json());
  const reports = (snapshot: JobSnapshot) => snapshot.chat.entries.flatMap(({ jobId, message }) =>
    message.kind === 'issue' ? [{ jobId, ...message }] : []);
  const issueId = reports(await state())[1]!.issueId;
  const action = { ...retry, issueId };
  const replacement = (await f.request(route, action)).json();
  await pass(1);
  const saved = await state();
  const flags = reports(saved);
  assert.deepEqual(flags.map(flag => flag.jobId), [source.id, source.id, replacement.id]);
  assert.equal(new Set(flags.map(flag => flag.issueId)).size, 3);
  assert.ok(flags.every(flag => flag.elementId === 'left' && flag.text === 'Check the edge'));
  assert.deepEqual(saved.jobs.map(job => [job.state, job.result?.kind]),
    [['completed', 'concept'], ['completed', 'concept']]);
  assert.equal((await f.request(route, action)).json().id, replacement.id);
  assert.deepEqual(await state(), saved);
});

async function flaggedSource(f: Fixture, requestId: string) {
  const source = (await f.request('/jobs', { ...command, requestId })).json();
  const issues = { first: '', second: '', right: '' };
  for (const pass of ['first', 'second'] as const) {
    await runTurn(f.worker, fakeOperations, {
      ...handler,
      async prepare() { return { kind: 'advance', progress: pass === 'first' ? 0.5 : 1, checkpoint: null }; },
      publish(tx, job) {
        const report = (elementId: string) => reportIssue(tx, job.projectId, job.id,
          { elementId, text: 'Check the edge' });
        issues[pass] = report('left');
        if (pass === 'second') issues.right = report('right');
        publishResult(tx, job.projectId, job.id, { kind: 'concept', conceptId: 'art' });
      },
    });
  }
  return { route: '/jobs/' + source.id + '/control', issues };
}

test('concurrent reports share one active retry per source and element', async t => {
  const f = await fixture(t);
  await artwork(f);
  const { route, issues } = await flaggedSource(f, 'source');
  const other = await flaggedSource(f, 'other');
  const state = async () => JobSnapshot.parse((await f.request('/jobs')).json());
  const before = await state();
  const actions = [
    { ...retry, issueId: issues.first },
    { ...retry, requestId: 'r2', issueId: issues.second },
  ];
  const results = await Promise.all(actions.map(action => f.request(route, action)));
  assert.deepEqual(results.map(r => r.statusCode).sort(), [200, 409]);
  const accepted = results.findIndex(r => r.statusCode === 200);
  const original = results[accepted]!.json();
  const saved = await state();
  assert.equal(saved.jobs.length, before.jobs.length + 1);
  assert.equal(saved.chat.entries.length, before.chat.entries.length + 1);
  assert.equal((await f.request(route, actions[accepted]!)).json().id, original.id);
  assert.deepEqual(await state(), saved);
  assert.equal((await f.request(route, { ...retry, requestId: 'right', issueId: issues.right,
    elementId: 'right' })).statusCode, 200);
  assert.equal((await f.request(other.route, { ...retry, requestId: 'another', issueId: other.issues.first })).statusCode, 200);

  await runTurn(f.worker, fakeOperations, { ...handler, publish() {} });
  assert.equal((await f.request('/jobs/' + original.id)).json().state, 'completed');
  assert.equal((await f.request(route, actions[1 - accepted]!)).statusCode, 200);
  assert.equal((await f.request(route, { ...actions[accepted], requestId: 'duplicate' })).statusCode, 409);
});

test('a completed retry allows a new request for the same report and both IDs replay', async t => {
  const f = await fixture(t);
  await artwork(f);
  const { route, issues } = await flaggedSource(f, 'source');
  const first = { ...retry, issueId: issues.first };
  const original = (await f.request(route, first)).json();
  await runTurn(f.worker, fakeOperations, { ...handler, publish() {} });
  assert.equal((await f.request('/jobs/' + original.id)).json().state, 'completed');
  const second = { ...first, requestId: 'r2' };
  const next = await f.request(route, second);
  assert.equal(next.statusCode, 200);
  assert.notEqual(next.json().id, original.id);
  await f.restart();
  const saved = (await f.request('/jobs')).json();
  assert.equal((await f.request(route, first)).json().id, original.id);
  assert.equal((await f.request(route, second)).json().id, next.json().id);
  assert.equal((await f.request(route, { ...first, requestId: 'r3' })).statusCode, 409);
  assert.deepEqual((await f.request('/jobs')).json(), saved);
});

test('another report cannot bypass a paused or interrupted retry', async t => {
  const f = await fixture(t);
  await artwork(f);
  const { route, issues } = await flaggedSource(f, 'source');
  const first = { ...retry, issueId: issues.first };
  const second = { ...retry, issueId: issues.second, requestId: 'r2' };
  const job = (await f.request(route, first)).json();
  const control = '/jobs/' + job.id + '/control';
  assert.equal((await f.request(control, { kind: 'pause' })).json().state, 'paused');
  assert.equal((await f.request(route, second)).statusCode, 409);
  await f.request(control, { kind: 'resume' });
  await runTurn(f.worker, { ...fakeOperations, async run() { throw new Error('lost'); } }, handler);
  await f.restart();
  assert.equal((await f.request(route, first)).json().state, 'interrupted');
  assert.equal((await f.request(route, second)).statusCode, 409);
  assert.equal((await f.request(control, { kind: 'dismiss', attempt: 1 })).json().state, 'cancelled');
  assert.equal((await f.request(route, second)).statusCode, 200);
  assert.equal((await f.request(route, first)).json().id, job.id);
});

async function endJob(f: Fixture, id: string, state: 'blocked' | 'failed' | 'cancelled') {
  if (state === 'cancelled') {
    await f.request('/jobs/' + id + '/control', { kind: 'cancel' });
  } else {
    for (let i = 0; i < (state === 'failed' ? 3 : 1); i++) {
      await runTurn(f.worker, fakeOperations, {
        ...handler, async prepare() { return { kind: state === 'failed' ? 'reject' : 'blocked' }; },
      });
    }
  }
  assert.equal((await f.request('/jobs/' + id)).json().state, state);
}

for (const state of ['blocked', 'failed', 'cancelled'] as const) {
  test('replace a ' + state + ' retry without losing the original request receipt', async t => {
    const f = await fixture(t);
    await artwork(f);
    const source = (await f.request('/jobs', command)).json();
    await runTurn(f.worker, fakeOperations, handler);
    const route = '/jobs/' + source.id + '/control';
    const first = (await f.request(route, retry)).json();
    await endJob(f, first.id, state);
    const replacement = await f.request(route, { ...retry, requestId: 'r2' });
    assert.equal(replacement.statusCode, 200);
    assert.notEqual(replacement.json().id, first.id);
    assert.equal((await f.request(route, retry)).json().id, first.id);
    assert.equal((await f.request(route, { ...retry, requestId: 'r3' })).statusCode, 409);
  });

  test('retry a flagged element after a usable pass ends ' + state, async t => {
    const f = await fixture(t);
    await artwork(f);
    const source = (await f.request('/jobs', command)).json();
    await runTurn(f.worker, fakeOperations, {
      ...handler, async prepare() { return { kind: 'advance', progress: 0.5, checkpoint: null }; },
    });
    const route = '/jobs/' + source.id + '/control';
    assert.equal((await f.request(route, retry)).statusCode, 409);
    await endJob(f, source.id, state);
    assert.equal((await f.request(route, retry)).statusCode, 200);
  });
}

test('a cancelled job with only a build preview cannot start an element retry', async t => {
  const f = await fixture(t);
  await artwork(f);
  const source = (await f.request('/jobs', command)).json();
  let issueId = '';
  await runTurn(f.worker, fakeOperations, {
    ...handler,
    async prepare() { return { kind: 'advance', progress: 0.5, checkpoint: null }; },
    publish(tx, job) {
      issueId = reportIssue(tx, job.projectId, job.id, { elementId: 'left', text: 'Preview only' });
      publishResult(tx, job.projectId, job.id, { kind: 'buildPreview', previews: ['art'] });
    },
  });
  await endJob(f, source.id, 'cancelled');
  assert.equal((await f.request('/jobs/' + source.id + '/control', { ...retry, issueId })).statusCode, 409);
});

test('a flag without a usable result cannot be retried', async t => {
  const f = await fixture(t);
  const source = (await f.request('/jobs', command)).json();
  await runTurn(f.worker, fakeOperations, {
    ...handler,
    publish(tx, job) {
      appendChat(tx, job.projectId, job.id,
        { kind: 'issue', issueId: 'flag', elementId: 'left', text: 'No pass yet' });
    },
  });
  assert.equal((await f.request('/jobs/' + source.id + '/control', retry)).statusCode, 409);
});

test('uncertain source or replacement dispatches must be resolved before a new element request', async t => {
  const f = await fixture(t);
  await artwork(f);
  const source = (await f.request('/jobs', command)).json();
  const route = '/jobs/' + source.id + '/control';
  const interrupt = () => runTurn(f.worker, { ...fakeOperations, async run() { throw new Error('lost'); } }, handler);
  await runTurn(f.worker, fakeOperations, {
    ...handler, async prepare() { return { kind: 'advance', progress: 0.5, checkpoint: null }; },
  });
  await interrupt();
  assert.equal((await f.request(route, retry)).statusCode, 409);
  assert.equal((await f.request(route, { kind: 'dismiss', attempt: 1 })).statusCode, 200);
  assert.equal((await f.request(route, retry)).statusCode, 200);
  await interrupt();
  await f.restart();
  assert.equal((await f.request(route, retry)).json().state, 'interrupted');
  assert.equal((await f.request(route, { ...retry, requestId: 'r2' })).statusCode, 409);
});

test('pause and resume during dispatch, repeat pause and cancel without extra journal events', async t => {
  const f = await fixture(t);
  const job = (await f.request('/jobs', command)).json();
  const control = (kind: string) => f.request('/jobs/' + job.id + '/control', { kind });
  const state = async () => (await f.request('/jobs')).json();
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const pending = runTurn(f.worker, { ...fakeOperations, async run(input, signal) {
    started.resolve();
    await finish.promise;
    return fakeOperations.run(input, signal);
  } }, handler);
  await started.promise;
  try {
    assert.equal((await control('pause')).json().pauseRequested, true);
    const paused = await state();
    assert.equal((await control('pause')).statusCode, 200);
    assert.deepEqual(await state(), paused);
    assert.equal((await control('resume')).json().pauseRequested, false);
    assert.equal((await control('cancel')).json().state, 'cancelled');
    const cancelled = await state();
    assert.equal((await control('cancel')).statusCode, 200);
    assert.deepEqual(await state(), cancelled);
  } finally {
    finish.resolve();
    await pending;
  }
  assert.equal((await state()).jobs[0].state, 'cancelled');
});

test('maximum multibyte and escaped prompts survive the bounded submission route', async t => {
  const { request } = await fixture(t);
  for (const [requestId, prompt] of [['garden', '庭'.repeat(8192)], ['escaped', 'x' + '\u0001'.repeat(8191)]]) {
    const response = await request('/jobs', { requestId, payload: { ...payload, prompt } });
    assert.equal(response.statusCode, 201);
    assert.equal((await request('/chat')).json().entries.at(-1).message.prompt, prompt);
  }
  assert.equal((await request('/jobs', { ...command, payload: { ...payload, prompt: 'x'.repeat(200000) } })).statusCode, 413);
  assert.equal((await request('/jobs/x/control', { kind: 'x'.repeat(18000) })).statusCode, 413);
});

test('scene revision and job results share the same project journal after migration', async t => {
  const f = await fixture(t);
  const { projectId, worker } = f;
  const { sceneId } = (await f.request('')).json();
  const ownerId = String(worker.read(tx => tx.get('SELECT owner_id FROM projects WHERE id = ?', projectId))!.owner_id);
  const { plan, command } = await seedArtwork(worker, f.dir, projectId, sceneId);
  const build = worker.write(tx => submitJob(tx, projectId, 'build', {
    kind: 'build', approval: plan, references: [],
  }));
  const before = (await f.request('/scene')).json();
  assert.equal(before.scene.state, 'unbuilt');
  const live = await stream(f, before.cursor);
  assert.throws(() => worker.write(tx => publishResult(tx, projectId, build.id, {
    kind: 'build', revisionId: 'unrelated', previews: [],
  })), MissingReference);
  await runTurn(worker, fakeOperations, {
    ...handler,
    publish(tx) {
      const { scene } = initialize(tx, { ownerId, projectId }, plan, command, 'build');
      publishResult(tx, projectId, build.id, {
        kind: 'build', revisionId: scene.revisionId, previews: ['painting'],
      });
    },
  });
  const { scene, cursor } = (await f.request('/scene')).json();
  assert.equal(scene.state, 'built');
  const state = JobSnapshot.parse((await f.request('/jobs')).json());
  assert.equal(state.cursor, cursor);
  assert.deepEqual(state.jobs[0]?.result, { kind: 'build', revisionId: scene.revisionId, previews: ['painting'] });
  assert.equal((await live.next())?.event.type, 'job');
  assert.deepEqual((await live.next())?.event, { type: 'revision', sceneId, revisionId: scene.revisionId });
  assert.equal((await live.next())?.event.type, 'result');
  assert.equal((await live.next())?.sequence, cursor);
  await live.close();
  const refine = { kind: 'refine', revisionId: scene.revisionId, elementId: 'left', variantId: 'left-1',
    change: { kind: 'prompt', prompt } } as const;
  assert.throws(() => worker.write(tx => submitJob(tx, projectId, 'target', {
    ...refine, elementId: 'right',
  })), MissingReference);
  assert.equal(worker.write(tx => submitJob(tx, projectId, 'target', refine)).state, 'queued');
});
