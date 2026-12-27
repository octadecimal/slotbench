import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempDisposable } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hash } from '@node-rs/argon2';
import { expect, test } from '@playwright/test';
import { SceneBody } from '../response.ts';
import { ConceptApproval, ConceptState, JobSnapshot, StartedConcept } from '../../../../libs/scenaria/contracts/index.ts';
import { appMigrations } from '../../../../libs/scenaria/migrations/index.ts';
import { openDatabase } from '../../../../libs/scenaria/persistence/src/index.ts';
import { insertAccount } from '../../../../libs/scenaria/projects/index.ts';
import { freePort } from '../scenaria-test-port.ts';
import { ornamentRedesignPrompt, themes } from '../journey-provider.ts';
import { journeyWire } from '../journey-wire.ts';

function launch(entry: 'api' | 'worker', env: NodeJS.ProcessEnv) {
  const child = spawn(process.execPath, ['dist/node/apps/scenaria/' + entry + '/server.js'], {
    env: { ...process.env, ...env }, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true,
  });
  let output = '';
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => { output += chunk; });
  let error: Error | undefined;
  child.once('error', cause => { error = cause; });
  const ended = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(done => {
    child.once('close', (code, signal) => done({ code, signal }));
  });
  let terminationRequested = false;
  return { pid: child.pid, async stop() {
    terminationRequested ||= child.exitCode === null && child.signalCode === null && child.kill('SIGTERM');
    const state = await ended;
    if (error) throw error;
    // Nest re-emits SIGTERM after its shutdown hooks. On Windows Node's kill
    // terminates the child without POSIX signal delivery.
    if (terminationRequested && state.signal === 'SIGTERM' && (entry === 'api' || process.platform === 'win32')) return;
    expect(state, entry + ' shutdown: ' + output).toEqual({ code: 0, signal: null });
  } };
}

test('packaged API and worker route creative jobs against the loopback provider after an API process restart', async () => {
  test.setTimeout(90_000);
  await using directory = await mkdtempDisposable(join(tmpdir(), 'scenaria-entrypoints-'));
  await using wire = await journeyWire();
  const port = await freePort();
  const origin = 'https://fixture.example';
  const local = 'http://127.0.0.1:' + port;
  const env = { PORT: String(port), SCENARIA_ORIGIN: origin, SCENARIA_SESSION_KEY: randomBytes(32).toString('hex'),
    SCENARIA_DATABASE: join(directory.path, 'entries.sqlite'), SCENARIA_ARTWORK_ROOT: join(directory.path, 'art'),
    SCENARIA_COMFY_ORIGIN: wire.origin };
  const db = openDatabase(env.SCENARIA_DATABASE);
  try {
    db.migrate(appMigrations);
    const password = await hash('test');
    db.write(tx => insertAccount(tx, 'artist', password));
  } finally {
    db.close();
  }

  let api = launch('api', env);
  const worker = launch('worker', env);
  await using processes = new AsyncDisposableStack();
  processes.defer(async () => {
    wire.releasePlate();
    const stopped = await Promise.allSettled([worker.stop(), api.stop()]);
    const failures = stopped.flatMap((result): unknown[] => result.status === 'rejected' ? [result.reason] : []);
    if (failures.length) throw new AggregateError(failures, 'Packaged processes failed to shut down');
  });
  let csrf = '', cookie = '';
  const apiReady = () => expect.poll(async () =>
    (await fetch(local + '/session').catch(() => undefined))?.status, { timeout: 10_000 }).toBe(200);
  async function request(path: string, payload?: object) {
    const response = await fetch(local + path, { headers: { cookie, origin, 'x-csrf-token': csrf,
      ...(payload ? { 'content-type': 'application/json' } : {}) },
      ...(payload ? { method: 'POST', body: JSON.stringify(payload) } : {}), signal: AbortSignal.timeout(10_000) });
    expect(response.ok, path + ' returned ' + response.status).toBe(true);
    if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie')!.split(';')[0]!;
    const body: unknown = await response.json();
    if (body && typeof body === 'object' && 'csrfToken' in body && typeof body.csrfToken === 'string') csrf = body.csrfToken;
    return body;
  }
  await apiReady();
  await request('/session');
  await request('/session', { username: 'artist', password: 'test' });
  const source = { width: 320, height: 192 };
  const { project } = StartedConcept.parse(await request('/concepts', {
    requestId: 'entry-concept', payload: { kind: 'concept', prompt: themes[0].prompt, dimensions: source, references: [] },
  }));
  const path = '/projects/' + project.projectId;
  const jobs = async () => JobSnapshot.parse(await request(path + '/jobs')).jobs;
  await expect.poll(async () => (await jobs()).at(-1)?.state, { timeout: 25_000 }).toBe('completed');
  const plan = ConceptState.parse(await request(path + '/concepts')).directions[0]?.plan;
  if (!plan) throw new Error('Expected a generated concept direction');
  const approved = ConceptApproval.parse(await request(path + '/concepts/confirm',
    { requestId: 'entry-build', conceptId: plan.conceptId, planRevision: plan.planRevision, source }));
  if (!approved.job) throw new Error('Expected approval to queue a build');
  const buildId = approved.job.id;
  const buildState = async () => (await jobs()).find(job => job.id === buildId)?.state;
  try {
    await expect.poll(() => wire.plateRequested, { timeout: 25_000 }).toBe(true);
    expect(await buildState()).toBe('running');
    const oldApi = api.pid;
    await api.stop();
    api = launch('api', env);
    expect(api.pid).not.toBe(oldApi);
    await apiReady();
    expect(await buildState()).toBe('running');
  } finally {
    wire.releasePlate();
  }
  await expect.poll(buildState, { timeout: 30_000 }).toBe('completed');
  const { hierarchy, revisionId } = SceneBody.parse(await request(path + '/scene')).scene;
  const selected = hierarchy.elements.find(el => el.kind === 'prop' && el.id === 'left');
  expect(selected?.kind).toBe('prop');
  if (selected?.kind !== 'prop') throw new Error('Expected the first built prop');
  await request(path + '/refinements', { requestId: 'entry-variant', payload: {
    kind: 'refine', revisionId, elementId: 'left', variantId: selected.variantId,
    change: { kind: 'prompt', prompt: ornamentRedesignPrompt },
  } });
  await expect.poll(async () => (await jobs()).at(-1)?.result?.kind, { timeout: 25_000 }).toBe('candidate');
  expect(wire.sampled).toEqual(['concept', 'plate', 'studio-frame', 'studio-prop', 'studio-prop', 'variant']);
  // Guided concept v2 and the follow-up reference-guided redesign each upload one raster.
  expect(wire.uploads).toBe(2);
  expect((await jobs()).map(job => job.attempt)).toEqual([1, 1, 1]);
});
