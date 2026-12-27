import assert from 'node:assert/strict';
import { mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { endpoint as serve } from '../../../../libs/scenaria/provider/tests/endpoint.ts';
import sharp from 'sharp';
import { runOperation } from '../../worker/index.ts';
import { runTurn, type Handler } from '../../worker/runner.ts';
import { OperationInput } from '../../../../libs/scenaria/contracts/index.ts';
import { openDatabase } from '../../../../libs/scenaria/persistence/src/index.ts';
import { enqueue, getJob, queueMigrations } from '../../../../libs/scenaria/queue/index.ts';
import { syntheticImages } from '../../../../libs/scenaria/testing/index.ts';
import { createComfyProvider, selectConceptWorkflow } from '../../../../libs/scenaria/provider/index.ts';
import { promiseOf } from '../../../../libs/scenaria/testing/async.ts';

const dimensions = { width: 320, height: 176 };
const pixels = syntheticImages().get('painting')!.slice(0, 320 * 176 * 4);
const png = await sharp(pixels, { raw: { ...dimensions, channels: 4 } }).removeAlpha().png().toBuffer();
const model = 'flux1-dev-fp8.safetensors';
const workflow = { id: 'flux-concept', version: 'v1' };
const input = OperationInput.parse({
  requestId: 'sample', workflow, seed: 73,
  operation: { kind: 'concept', dimensions, prompt: '  glass garden\n', instructions: 'Side lanterns', references: [] },
});
const { signal } = new AbortController();
const endpoint = (t: TestContext) => serve(t, png, model);

void test('probes the pinned graph and model without dispatching work', async t => {
  const { provider, requests, fake } = await endpoint(t);
  assert.equal(await provider.probe?.({ ...workflow, version: 'v0' }), 'unknown_workflow');
  await assert.rejects(provider.probe(workflow, AbortSignal.abort()), { name: 'AbortError' });
  assert.equal(requests.length, 0);
  assert.equal(await provider.probe(workflow), 'ready');
  assert.equal(await provider.available(workflow), true);
  fake.models = [];
  assert.equal(await provider.probe(workflow), 'missing_dependency');
  assert.equal(await provider.available(workflow), false);
  fake.models = [model];
  fake.missing = 'FluxGuidance';
  assert.equal(await provider.probe(workflow), 'missing_dependency');
  assert.equal(await provider.available(workflow), false);
  fake.probeStatus = 404;
  assert.equal(await provider.probe(workflow), 'missing_dependency');
  fake.probeStatus = 503;
  assert.equal(await provider.probe(workflow), 'offline');
  fake.probeStatus = 200;
  fake.offline = true;
  assert.equal(await provider.probe(workflow), 'offline');
  assert.equal(await provider.available(workflow), false);
  assert.ok(requests.every(url => url.pathname.startsWith('/object_info/')));
});

void test('invalid recorded workflows and runtime choices cannot select the default or an upgrade', () => {
  const invalid = { name: 'ProviderError', kind: 'failed' };
  for (const version of ['', '../v1', 'v 1']) {
    assert.throws(() => selectConceptWorkflow({ ...workflow, version }, 'latest'), invalid);
  }
  assert.throws(() => { Reflect.apply(selectConceptWorkflow, undefined, [null]); }, invalid);
  assert.throws(() => { Reflect.apply(selectConceptWorkflow, undefined, [workflow, 'automatic']); }, invalid);
});

void test('a missing recorded version requires an explicit upgrade before dispatch', async t => {
  const { provider, requests } = await endpoint(t);
  const old = { ...workflow, version: 'v0' };
  const v2 = { ...workflow, version: 'v2' };
  assert.deepEqual(selectConceptWorkflow(), v2);
  assert.deepEqual(selectConceptWorkflow(old), old);
  assert.equal(await provider.available(old), false);
  await assert.rejects(provider.run({ ...input, workflow: old }, signal), { kind: 'unavailable' });
  assert.equal(requests.length, 0);
  const upgraded = selectConceptWorkflow(old, 'latest');
  assert.deepEqual(upgraded, v2);
  const rendered = await provider.runWithProvenance({ ...input, workflow }, signal);
  assert.deepEqual(rendered.provenance.workflow, workflow);
  assert.equal(old.version, 'v0');
  assert.throws(() => selectConceptWorkflow({ ...old, id: 'other' }, 'latest'));
});

void test('renders only the declared graph and returns original bytes, RGBA and separate provenance', async t => {
  const { provider, submitted, requests } = await endpoint(t);
  const { result, provenance, png: original } = await provider.runWithProvenance(input, signal);
  const { prompt, client_id } = await submitted;
  assert.deepEqual(Object.values(prompt).map(n => n.class_type), [
    'CheckpointLoaderSimple', 'CLIPTextEncode', 'FluxGuidance', 'CLIPTextEncode',
    'EmptySD3LatentImage', 'KSampler', 'VAEDecode', 'SaveImage',
  ]);
  assert.equal(prompt['2']!.inputs.text, '  glass garden\n\nSide lanterns');
  assert.equal(prompt['6']!.inputs.seed, 73);
  assert.equal(prompt['8']!.inputs.filename_prefix, 'scenaria_' + client_id);
  assert.equal(requests.at(-1)?.searchParams.get('filename'), 'scenaria_' + client_id + '_00001_.png');
  assert.deepEqual(Buffer.from(original), png);
  assert.deepEqual(result, {
    requestId: 'sample', provider: 'comfyui', model, workflow, dimensions, rgba: pixels, provenance, png: original,
  });
  assert.equal(requests.filter(url => url.pathname === '/prompt').length, 1);
  assert.deepEqual(provenance, {
    requestId: 'sample', provider: 'comfyui', model, workflow, dimensions, seed: 73,
    prompt: '  glass garden\n', instructions: 'Side lanterns', references: [],
    settings: { steps: 20, guidance: 3.5, cfg: 1, sampler: 'euler', scheduler: 'simple', denoise: 1 },
  });
});

void test('the worker receives the generated seed, settings and original PNG from a single submission', async t => {
  const { provider, submitted, requests } = await endpoint(t);
  const result = await runOperation(provider, { ...input, seed: undefined }, signal);
  const sampler = (await submitted).prompt['6']!.inputs;
  assert.ok(Number.isSafeInteger(sampler.seed));
  assert.equal(result.provenance?.seed, sampler.seed);
  assert.equal(result.provenance?.settings.steps, sampler.steps);
  assert.equal(result.provenance?.instructions, 'Side lanterns');
  assert.deepEqual(result.rgba, pixels);
  assert.deepEqual(result.png, png);
  assert.equal(requests.filter(url => url.pathname === '/prompt').length, 1);
});

void test('negative zero is recorded as the same zero seed sent over JSON', async t => {
  const { provider, submitted } = await endpoint(t);
  const result = await runOperation(provider, { ...input, seed: -0 }, signal);
  assert.equal((await submitted).prompt['6']!.inputs.seed, 0);
  assert.equal(result.provenance?.seed, 0);
});

void test('only correlated sampler steps reach the reporter and a silent peer cannot retain the socket', { timeout: 5000 }, async t => {
  const { provider, submitted, connected, polled, fake, promptId } = await serve(t, png, model, true);
  fake.pending = true;
  fake.ignoreClose = true;
  const seen: unknown[] = [];
  const second = Promise.withResolvers<void>();
  const running = provider.run(input, AbortSignal.timeout(4000), steps => {
    seen.push(steps);
    if (steps?.step === 7) second.resolve();
  });
  const [{ client_id }, socket] = await Promise.all([submitted, connected, polled]);
  assert.equal(socket.clientId, client_id);
  const sample = (value: number, prompt_id = promptId, node = '6') =>
    socket.send({ type: 'progress', data: { value, max: 20, prompt_id, node } });
  await sample(11, '8ad62902-0c64-466b-a3b2-90318731baf0');
  await sample(12, promptId, '7');
  await sample(21);
  await sample(3);
  await sample(7);
  await second.promise;
  fake.pending = false;
  assert.deepEqual((await running).rgba, pixels);
  await socket.disconnected;
  assert.deepEqual(seen, [{ step: 3, total: 20 }, { step: 7, total: 20 }]);
});

void test('losing the progress socket clears the count and keeps polling for a concept', { timeout: 5000 }, async t => {
  const { provider, connected, polled, fake, promptId } = await serve(t, png, model, true);
  fake.pending = true;
  const sampled = Promise.withResolvers<void>();
  const cleared = Promise.withResolvers<void>();
  const running = provider.run(input, AbortSignal.timeout(4000), steps => {
    if (steps) sampled.resolve();
    else cleared.resolve();
  });
  const [socket] = await Promise.all([connected, polled]);
  await socket.send({ type: 'progress', data: { value: 3, max: 20, prompt_id: promptId, node: '6' } });
  await sampled.promise;
  socket.drop();
  await cleared.promise;
  fake.pending = false;
  assert.deepEqual((await running).rgba, pixels);
});

void test('a provider without a progress socket still returns its concept', async t => {
  const { provider } = await endpoint(t);
  const result = await provider.run(input, signal, () => assert.fail('unexpected provider progress'));
  assert.deepEqual(result.rgba, pixels);
});

void test('rejects graph, path and address injection, unsupported references and invalid sizes locally', async t => {
  const { provider, requests } = await endpoint(t);
  for (const extra of [{ graph: {} }, { endpoint: 'https://example.org' }, { filename: 'private.png' },
    { references: ['art'] }, { dimensions: { width: 17, height: 64 } },
    { dimensions: { width: 4096, height: 4096 } }]) {
    await assert.rejects(provider.run({ ...input, operation: { ...input.operation, ...extra } }, signal));
  }
  await assert.rejects(provider.run(input, AbortSignal.abort()), { name: 'AbortError' });
  assert.equal(requests.length, 0);
});

void test('never fetches a different job, graph, client, file or failed result', async t => {
  for (const change of [{ otherId: true }, { otherGraph: true }, { otherClient: true }, { wrongPromptId: true },
    { oldPrefix: true }, { otherOutputClient: true }, { extraImage: true },
    { output: { subfolder: '..' } }, { output: { filename: 'unrelated_00001_.png' } },
    { output: { type: 'input' } }, { status: 'error' }]) {
    const { fake, provider, requests } = await endpoint(t);
    Object.assign(fake, change);
    await assert.rejects(provider.run(input, signal), { name: 'ProviderError' });
    assert.equal(requests.some(url => url.pathname === '/view'), false);
  }
});

void test('rejects redirects, oversized bodies, malformed data, wrong formats and different dimensions', async t => {
  for (const change of [{ redirect: true }, { viewStatus: 404 },
    { image: Buffer.alloc(9 * 1024 * 1024) },
    { image: Buffer.alloc(9 * 1024 * 1024), chunked: true },
    { image: png.subarray(0, 80) }, { image: await sharp(png).jpeg().toBuffer() },
    { image: await sharp(png).resize(16, 16).png().toBuffer() }]) {
    const { fake, provider, requests } = await endpoint(t);
    Object.assign(fake, change);
    await assert.rejects(provider.run(input, signal), { kind: 'failed' });
    assert.equal(requests.at(-1)?.pathname, '/view');
  }
});

void test('a transient output download error interrupts the attempt', async t => {
  for (const viewStatus of [408, 429, 500, 503, 504]) {
    const { provider, fake, requests } = await endpoint(t);
    fake.viewStatus = viewStatus;
    await assert.rejects(provider.run(input, signal), { kind: 'interrupted' });
    assert.equal(requests.at(-1)?.pathname, '/view');
  }
});

void test('the queue never resubmits a completed generation after a gateway timeout fetching its PNG', async t => {
  const { provider, fake, requests } = await endpoint(t);
  fake.viewStatus = 504;
  const root = mkdtempDisposableSync(join(tmpdir(), 'scenaria-download-'));
  const db = openDatabase(join(root.path, 'queue.sqlite'));
  t.after(() => { db.close(); root.remove(); });
  db.migrate(queueMigrations);
  const job = db.write(tx => enqueue(tx, 'project', 'concept', {}));
  const handler: Handler = {
    input: () => ({ workflow, operation: input.operation }),
    prepare() { return promiseOf(() => { throw new Error('Unexpected result'); }); },
    canPublish: () => false,
    publish() { throw new Error('Unexpected publication'); },
  };
  assert.equal(await runTurn(db, provider, handler), true);
  assert.equal(await runTurn(db, provider, handler), false);
  assert.equal(requests.filter(url => url.pathname === '/prompt').length, 1);
  assert.equal(requests.at(-1)?.pathname, '/view');
  const saved = db.read(tx => getJob(tx, 'project', job.id));
  assert.equal(saved?.state, 'interrupted');
  assert.equal(saved.retries, 0);
});

void test('a lost view reply remains interrupted even after the workflow completed', async t => {
  const { provider, fake, requests } = await endpoint(t);
  fake.dropView = true;
  await assert.rejects(provider.run(input, signal), { kind: 'interrupted' });
  assert.equal(requests.at(-1)?.pathname, '/view');
});

void test('distinguishes a rejected workflow from an uncertain server failure without leaking the reply', async t => {
  for (const rejection of [400, 503]) {
    const { provider, requests, fake } = await endpoint(t);
    fake.rejection = rejection;
    await assert.rejects(provider.run(input, signal), { kind: rejection === 400 ? 'failed' : 'interrupted' });
    assert.deepEqual(requests.map(url => url.pathname), ['/prompt']);
  }
});

void test('lost replies and timeouts interrupt once, and cancellation never drains a shared queue', async t => {
  for (const mode of ['lost', 'timeout', 'abort']) {
    const { fake, origin, requests, submitted } = await endpoint(t);
    fake.drop = mode === 'lost';
    fake.pending = true;
    const controller = new AbortController();
    const provider = createComfyProvider(origin, { timeoutMs: mode === 'timeout' ? 500 : 5000 });
    const check = assert.rejects(provider.run(input, controller.signal),
      mode === 'abort' ? { name: 'AbortError' } : { kind: 'interrupted' });
    if (mode === 'abort') {
      await submitted;
      controller.abort();
    }
    await check;
    assert.deepEqual(requests.filter(url => !url.pathname.startsWith('/history/')).map(url => url.pathname), ['/prompt']);
  }
});
