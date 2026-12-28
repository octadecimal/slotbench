import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { z } from 'zod';
import { BuiltScene, ConceptApproval, ConceptState, FrozenApproval, JobView, StartedConcept, type WorkflowDependencies } from '../../../libs/scenaria/contracts/index.ts';
import { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { readJob } from '../../../libs/scenaria/jobs/index.ts';
import { getJob } from '../../../libs/scenaria/queue/index.ts';
import { FinishedSplits, swapTo, type EditCommand } from '../../../libs/scenaria/scene/index.ts';
import { MethodStatuses, type SavedSplit } from '../../../libs/scenaria/splits/index.ts';
import { backupPoint, restorePoint, validateInventory, type PrivateStore } from '../hosted/recovery.ts';
import { creativeWorker } from '../worker/creative.ts';
import { runTurn } from '../worker/runner.ts';
import { conceptFixture } from './concept-fixture.ts';
import { bodyOf } from './response.ts';
import { journeyProvider } from './journey-provider.ts';
import { splitModel, type SplitModelOptions } from './split-model.ts';
import { splitSetup } from './split-setup.ts';

const size = { width: 576, height: 336 };
const layered = 'qwen_image_layered_fp8mixed.safetensors', kontext = 'flux1-dev-kontext_fp8_scaled.safetensors';

/** The local or hosted app with a concept to confirm. `proposed` is whether its plan has the three layers. */
async function setup(t: TestContext, { local = true, build = true, proposed = local, ...model }: { local?: boolean; build?: boolean; proposed?: boolean } & SplitModelOptions = {}) {
  const missing = new Map<string, string[]>();
  let online = true;
  const check = ({ id }: { id: string }): Promise<WorkflowDependencies> => Promise.resolve({ missingFiles: missing.get(id) ?? [],
    status: !online ? 'offline' : missing.has(id) ? 'missing_dependency' : 'ready' });
  const f = await conceptFixture(build, local ? check : undefined);
  t.after(() => f.close());
  const worker = creativeWorker(f.worker, f.artworkRoot, { localMaterialRouting: local, splitConcepts: local });
  const { provider, calls } = splitModel(f.worker, worker.resolve, model);
  const turn = (active = worker) => runTurn(f.worker, provider, active.handler);
  const { project } = bodyOf(await f.request('/concepts', { requestId: 'new',
    payload: { kind: 'concept', prompt: 'A harbor', dimensions: size, references: [] } }), StartedConcept);
  await turn(creativeWorker(f.worker, f.artworkRoot, { localMaterialRouting: proposed, splitConcepts: proposed }));
  const path = '/projects/' + project.projectId + '/concepts';
  const draft = async () => bodyOf(await f.request(path), ConceptState).directions[0]!;
  const { plan } = await draft();
  const confirm = (method?: string, requestId = 'build') => f.request(path + '/confirm',
    { requestId, conceptId: plan.conceptId, planRevision: plan.planRevision, source: plan.source, ...(method && { method }) });
  const methods = async () => bodyOf(await f.request('/concepts/methods'), MethodStatuses).methods;
  return { ...f, project, plan, path, draft, confirm, methods, missing, turn, calls, setOnline: (value: boolean) => { online = value; } };
}
const refusal = z.object({ message: z.string() });

void test('the local app proposes three layers, offers the methods and freezes the chosen one', async t => {
  const f = await setup(t);
  assert.deepEqual(f.plan.elements.map(e => e.kind), ['foreground', 'group', 'reels', 'background']);
  assert.deepEqual((await f.draft()).uncertain, ['reels']);
  assert.equal(z.object({ splitMethods: z.literal(true) }).loose().parse((await f.request('/session')).json()).splitMethods, true);
  assert.deepEqual(await f.methods(), [{ method: 'combined', status: 'ready' }, { method: 'one-pass', status: 'ready' }, { method: 'step-by-step', status: 'ready' }]);

  const none = await f.confirm();
  assert.equal(none.statusCode, 400);
  assert.match(bodyOf(none, refusal).message, /Choose how to split/);
  assert.equal((await f.confirm('other')).statusCode, 400);
  const first = await f.confirm('step-by-step');
  assert.equal(first.statusCode, 201);
  const { frozen, job } = bodyOf(first, ConceptApproval);
  assert.equal(frozen.method, 'step-by-step');
  const saved = f.worker.read(tx => getJob(tx, f.project.projectId, job!.id))!;
  assert.deepEqual(saved.payload, frozen);
  assert.deepEqual(z.object({ method: z.string(), workflows: z.record(z.string(), z.object({ version: z.string() }).loose()) }).loose()
    .parse(saved.checkpoint).workflows, { removeForeground: { id: 'flux-remove-foreground', version: 'v1' },
    reelArea: { id: 'flux-reel-area', version: 'v1' }, removeFrame: { id: 'flux-remove-frame', version: 'v1' } });
  // A lost reply gets the same answer, even after a model has gone.
  f.missing.set('flux-reel-area', [kontext]);
  assert.deepEqual((await f.confirm('step-by-step')).json(), first.json());
});

void test('a method whose models are missing says so and can’t be confirmed', async t => {
  const f = await setup(t);
  f.missing.set('qwen-image-layered', [layered, 'qwen_image_layered_vae.safetensors']);
  const reason = 'Needs Qwen-Image-Layered, which isn’t installed on the computer that runs ComfyUI.';
  assert.deepEqual(await f.methods(), [{ method: 'combined', status: 'missing', reason }, { method: 'one-pass', status: 'missing', reason },
    { method: 'step-by-step', status: 'ready' }]);
  const refused = await f.confirm('combined');
  assert.equal(refused.statusCode, 409);
  assert.deepEqual(refused.json(), { statusCode: 409, message: reason, missing: 'combined' });
  assert.equal(bodyOf(await f.request(f.path), ConceptState).current, null);

  for (const [id, file, name] of [['flux-reel-area', kontext, 'FLUX.1 Kontext'], ['flux-reel-area', 'flux1-dev-fp8.safetensors', 'FLUX.1 dev']] as const) {
    f.missing.clear();
    f.missing.set(id, [file]);
    for (const found of await f.methods()) assert.ok(found.status === 'missing' && found.reason.startsWith(`Needs ${name}, which isn’t`), found.method);
    assert.equal((await f.confirm('one-pass')).statusCode, 409);
  }
  f.setOnline(false);
  f.missing.clear();
  assert.ok((await f.methods()).every(({ status }) => status === 'unknown'));
  assert.equal((await f.confirm('combined')).statusCode, 201);
});

void test('the hosted app offers no method, refuses one and keeps today’s plan and build', async t => {
  const f = await setup(t, { local: false });
  assert.ok(f.plan.elements.some(e => e.kind === 'prop'));
  assert.equal((await f.request('/concepts/methods')).statusCode, 404);
  assert.ok(!('splitMethods' in z.object({}).loose().parse((await f.request('/session')).json())));
  const refused = await f.confirm('combined');
  assert.equal(refused.statusCode, 400);
  assert.match(bodyOf(refused, refusal).message, /can’t split/);
  const { frozen, job } = bodyOf(await f.confirm(), ConceptApproval);
  assert.equal(frozen.method, undefined);
  const { checkpoint } = f.worker.read(tx => getJob(tx, f.project.projectId, job!.id))!;
  assert.deepEqual(z.object({ workflows: z.json() }).loose().parse(checkpoint).workflows,
    { inpaint: { id: 'flux-scenery', version: 'v1' }, regenerate: { id: 'flux-artwork', version: 'v2' } });
});

void test('an approval saved while builds are off keeps its method until the plan is edited', async t => {
  const f = await setup(t, { build: false });
  const { frozen, job } = bodyOf(await f.confirm('one-pass'), ConceptApproval);
  assert.equal(job, null);
  assert.equal(frozen.method, 'one-pass');
  const restart = await f.disconnect();
  await restart(true);
  for (const requestId of ['build', 'other']) assert.equal((await f.confirm('combined', requestId)).statusCode, 409);
  assert.ok(bodyOf(await f.confirm('one-pass'), ConceptApproval).job);
});

void test('a confirmation that competes with a started build is refused unless it asks for the same method', async t => {
  const f = await setup(t);
  const first = await f.confirm('one-pass');
  assert.equal(first.statusCode, 201);
  for (const requestId of ['build', 'other']) {
    assert.deepEqual((await f.confirm('one-pass', requestId)).json(), first.json());
    for (const method of ['combined', undefined]) assert.equal((await f.confirm(method, requestId)).statusCode, 409, String(method));
  }
  assert.equal(bodyOf(await f.request(f.path), ConceptState).current?.frozen.method, 'one-pass');
});

void test('while builds are off, a repeated confirmation gets its answer and another method doesn’t', async t => {
  const f = await setup(t, { build: false });
  const first = await f.confirm('one-pass');
  assert.equal(first.statusCode, 201);
  assert.equal((await f.confirm('combined')).statusCode, 409);
  f.missing.set('flux-reel-area', [kontext]);
  assert.deepEqual((await f.confirm('one-pass')).json(), first.json());
  // Once builds are on, the same request starts one, so its models have to be there.
  await (await f.disconnect())(true);
  assert.equal((await f.confirm('one-pass')).statusCode, 409);
});

void test('the hosted app refuses a method even where an approval exists', async t => {
  const f = await setup(t, { local: false });
  assert.equal((await f.confirm()).statusCode, 201);
  assert.equal((await f.confirm('combined')).statusCode, 400);
});

void test('where splitting is on, confirm and the worker refuse a build without a method, except the material trial', async t => {
  const f = await setup(t, { proposed: false });
  assert.ok(f.plan.elements.some(e => e.kind === 'prop'));
  assert.match(bodyOf(await f.confirm('combined'), refusal).message, /separate props/);
  const noMethod = await f.confirm();
  assert.equal(noMethod.statusCode, 400);
  assert.match(bodyOf(noMethod, refusal).message, /Explore variations/);

  // An approval saved while splitting was off is refused by confirm() once splitting turns on.
  const g = await setup(t, { local: false, build: false });
  assert.equal((await g.confirm()).statusCode, 201);
  const restart = await g.disconnect();
  await restart(true, true);
  const savedRefused = await g.confirm();
  assert.equal(savedRefused.statusCode, 400);
  assert.match(bodyOf(savedRefused, refusal).message, /Edit plan.*Explore variations/);

  // A queued job without a method is refused by the worker once splitting is on, leaving the scene unbuilt.
  const q = await setup(t, { local: false });
  const { job } = bodyOf(await q.confirm(), ConceptApproval);
  assert.ok(job);
  const before = q.calls.length;
  const splitWorker = creativeWorker(q.worker, q.artworkRoot, { splitConcepts: true });
  const { provider } = splitModel(q.worker, splitWorker.resolve);
  assert.ok(await runTurn(q.worker, provider, splitWorker.handler));
  const stopped = q.worker.read(tx => getJob(tx, q.project.projectId, job.id))!;
  assert.equal(stopped.state, 'blocked');
  assert.equal(q.calls.length, before);

  // Material trial still builds separate props to completion.
  const m = await setup(t, { local: false });
  const { job: trialJob } = bodyOf(await m.confirm(), ConceptApproval);
  assert.ok(trialJob);
  const trialWorker = creativeWorker(m.worker, m.artworkRoot, { localControl: true, splitConcepts: true });
  const trialProvider = journeyProvider(m.worker, trialWorker.resolve);
  while (m.worker.read(tx => getJob(tx, m.project.projectId, trialJob.id))!.state !== 'completed') {
    assert.ok(await runTurn(m.worker, trialProvider.provider, trialWorker.handler));
  }
  assert.equal(m.worker.read(tx => readJob(tx, m.project.projectId, trialJob.id)).result?.kind, 'build');

  // A build that already created its scene (progress 0.8, result.kind === 'build') finishes instead of blocking when splitting turns on.
  const r = await setup(t, { local: false });
  const { job: builtJob } = bodyOf(await r.confirm(), ConceptApproval);
  assert.ok(builtJob);
  const offWorker = creativeWorker(r.worker, r.artworkRoot, { splitConcepts: false });
  const offProvider = journeyProvider(r.worker, offWorker.resolve);
  while (r.worker.read(tx => readJob(tx, r.project.projectId, builtJob.id)).result?.kind !== 'build') {
    assert.ok(await runTurn(r.worker, offProvider.provider, offWorker.handler));
  }
  const onWorker = creativeWorker(r.worker, r.artworkRoot, { splitConcepts: true });
  assert.ok(await runTurn(r.worker, journeyProvider(r.worker, onWorker.resolve).provider, onWorker.handler));
  const finished = r.worker.read(tx => getJob(tx, r.project.projectId, builtJob.id))!;
  assert.equal(finished.state, 'completed');
  assert.equal(finished.progress, 1);

  // Split worker allows a non-loopback provider without enabling material routing or redesign workflows.
  assert.doesNotThrow(() => splitWorker.provider('http://100.90.80.70:8188'));
  const hostedProvider = splitWorker.provider('http://100.90.80.70:8188');
  assert.equal((await hostedProvider.dependencies({ id: 'flux-control', version: 'v1' })).status, 'unknown_workflow');
  assert.equal((await hostedProvider.dependencies({ id: 'flux-outline', version: 'v1' })).status, 'unknown_workflow');
});

void test('hosted split worker (splitConcepts only, localMaterialRouting off) runs all three methods, stops on missing model or rejected reel area, and supports backup and recovery', async t => {
  for (const method of ['combined', 'one-pass', 'step-by-step'] as const) {
    const f = await splitSetup(t, { method });
    const worker = creativeWorker(f.db, f.root, { splitConcepts: true, localMaterialRouting: false });
    while (f.job().state !== 'completed') assert.ok(await f.turn(worker), f.job().state);
    assert.equal(f.view().result?.kind, 'build');
  }

  const missingCase = await splitSetup(t, { method: 'one-pass' });
  missingCase.missing.set('flux-reel-area', [kontext]);
  const missingWorker = creativeWorker(missingCase.db, missingCase.root, { splitConcepts: true, localMaterialRouting: false });
  while (missingCase.job().state === 'queued' || missingCase.job().state === 'running') {
    if (!await missingCase.turn(missingWorker)) break;
  }
  assert.equal(missingCase.job().state, 'blocked');

  const noReels = await splitSetup(t, { method: 'step-by-step', frameless: true });
  const noReelsWorker = creativeWorker(noReels.db, noReels.root, { splitConcepts: true, localMaterialRouting: false });
  while (noReels.job().state === 'queued' || noReels.job().state === 'running') {
    if (!await noReels.turn(noReelsWorker)) break;
  }
  assert.equal(noReels.job().state, 'blocked');

  const rec = await splitSetup(t, { method: 'combined' });
  const recWorker = creativeWorker(rec.db, rec.root, { splitConcepts: true, localMaterialRouting: false });
  while (rec.job().state !== 'completed') assert.ok(await rec.turn(recWorker), rec.job().state);
  const objects = new Map<string, Buffer>();
  const files: PrivateStore = {
    async put(key, file) { objects.set(key, await readFile(file)); },
    async get(key, file) { await writeFile(file, objects.get(key)!); },
  };
  const point = await backupPoint(rec.directory, files);
  const restored = join(rec.directory, 'restored-hosted');
  await mkdir(restored);
  await restorePoint(point, restored, files);
  const restoredDb = openDatabase(join(restored, 'scenaria.sqlite'));
  try {
    assert.doesNotThrow(() => validateInventory(restoredDb));
  } finally {
    restoredDb.close();
  }
});

void test('the local app splits a finished scene again, one at a time, and names a missing model', async t => {
  const f = await setup(t);
  const path = '/projects/' + f.project.projectId + '/splits';
  const list = async () => bodyOf(await f.request(path), FinishedSplits).splits;
  assert.equal((await f.request(path, { requestId: 'early', method: 'combined' })).statusCode, 400, 'nothing to split yet');
  assert.equal((await f.confirm('combined')).statusCode, 201);
  while (!(await list()).length) assert.ok(await f.turn());

  f.missing.set('qwen-image-layered', [layered]);
  const missing = await f.request(path, { requestId: 'again', method: 'combined' });
  assert.equal(missing.statusCode, 409);
  assert.deepEqual(missing.json(), { statusCode: 409, missing: 'combined',
    message: 'Needs Qwen-Image-Layered, which isn’t installed on the computer that runs ComfyUI.' });
  f.missing.clear();
  assert.equal((await f.request(path, { requestId: 'again', method: 'other' })).statusCode, 400);
  const stranger = await f.signIn('other');
  assert.equal((await stranger.request(path)).statusCode, 404);
  assert.equal((await stranger.request(path, { requestId: 'again', method: 'combined' })).statusCode, 404);

  const started = await f.request(path, { requestId: 'again', method: 'combined' });
  assert.equal(started.statusCode, 201);
  f.missing.set('qwen-image-layered', [layered]);
  assert.equal(bodyOf(await f.request(path, { requestId: 'again', method: 'combined' }), JobView).id, bodyOf(started, JobView).id, 'a lost reply');
  f.missing.clear();
  assert.equal((await f.request(path, { requestId: 'second', method: 'one-pass' })).statusCode, 409);
  while ((await list()).length < 2) assert.ok(await f.turn());
  const [first, second] = await list();
  assert.notEqual(first!.maskId, second!.maskId);

  // A swap of a locked layer sends its confirmation too, which can take more than the usual 16 KB.
  const scenePath = '/projects/' + f.project.projectId + '/scene';
  const scene = async () => z.object({ scene: BuiltScene }).parse((await f.request(scenePath)).json()).scene;
  const send = async (change: Pick<EditCommand, 'target' | 'edit'>, commandId: string, confirmation?: string) => f.request(scenePath + '/commands',
    { command: { ...change, commandId, expectedRevision: (await scene()).revisionId }, ...confirmation && { confirmation } });
  const front = (await scene()).hierarchy.elements.find(e => e.kind === 'foreground')!;
  assert.equal((await send({ target: front.id, edit: { type: 'SetLock', lock: 'artwork' } }, 'lock')).statusCode, 201);
  const swap = { target: 'reels', edit: swapTo(await scene(), second!, {}) };
  const asked = await send(swap, 'swap', 'x'.repeat(20 * 1024));
  assert.equal(asked.statusCode, 409);
  const { confirmation } = z.object({ code: z.literal('locked'), confirmation: z.string() }).parse(asked.json());
  assert.equal((await send(swap, 'swap', confirmation)).statusCode, 201);
  assert.equal((await scene()).grid.maskId, second!.maskId);
});

void test('an edge is corrected from marks on the scene as it is shown, without any image model', async t => {
  const f = await setup(t);
  const path = '/projects/' + f.project.projectId + '/splits', scenePath = '/projects/' + f.project.projectId + '/scene';
  const list = async () => bodyOf(await f.request(path), FinishedSplits);
  const scene = async () => z.object({ scene: BuiltScene }).parse((await f.request(scenePath)).json()).scene;
  const swap = async (offer: FinishedSplits['splits'][number]) => f.request(scenePath + '/commands', { command: { target: 'reels',
    edit: swapTo(await scene(), offer, {}), commandId: 'swap-' + offer.maskId, expectedRevision: (await scene()).revisionId } });
  assert.equal((await f.confirm('one-pass')).statusCode, 201);
  while (!(await list()).splits.length) assert.ok(await f.turn());

  const { revisionId } = await scene(), calls = f.calls.length;
  const mark = (x: number, y: number) => ({ mode: 'remove', radius: 5, points: [{ x, y }, { x: x + 20, y }] });
  const marked = { requestId: 'edge', revisionId, layer: 'foreground', marks: [mark(60, 200)] };
  const ask = (change: object) => f.request(path + '/repairs', { ...marked, ...change });
  for (const bad of [{ layer: 'panel' }, { marks: [] }, { marks: [{ ...mark(60, 200), radius: 0 }] }]) assert.equal((await ask(bad)).statusCode, 400);
  assert.equal((await ask({ revisionId: 'gone' })).statusCode, 404);
  const stranger = await f.signIn('other');
  // Who asks is checked before what they ask.
  for (const body of [marked, { nothing: true }]) {
    assert.equal((await stranger.request(path + '/repairs', body)).statusCode, 404);
    assert.equal((await (await f.guest())(path + '/repairs', body)).statusCode, 401);
  }

  const started = await f.request(path + '/repairs', marked);
  assert.equal(started.statusCode, 201);
  assert.equal(bodyOf(await f.request(path + '/repairs', marked), JobView).id, bodyOf(started, JobView).id, 'a lost reply');
  while (!(await list()).repairs.length) assert.ok(await f.turn());
  assert.equal(f.calls.length, calls);
  assert.equal((await scene()).revisionId, revisionId);
  const { splits: [split, ...others], repairs: [repair] } = await list();
  assert.deepEqual([others, repair!.of, repair!.layer], [[], split!.id, 'foreground']);
  assert.equal((await swap(repair!)).statusCode, 201);
  assert.equal((await scene()).grid.maskId, repair!.maskId);
  // The marks were made on the layers from before the swap.
  assert.equal((await ask({ requestId: 'late' })).statusCode, 409);
  // A long stroke takes more than the usual 16 KB.
  const long = { mode: 'remove', radius: 2, points: Array.from({ length: 2_000 }, (_, i) => ({ x: 60 + i % 40 + .123456, y: 200.123456 })) };
  assert.equal((await ask({ requestId: 'long', revisionId: (await scene()).revisionId, marks: [long] })).statusCode, 201);
});

void test('a fill is asked for where something is hidden, and refused with the reason before a job starts', async t => {
  // The rail is whole behind the object, so a fill in its own color would change nothing.
  const f = await setup(t, { fills: [250, 0, 200] });
  const path = '/projects/' + f.project.projectId + '/splits';
  const list = async () => bodyOf(await f.request(path), FinishedSplits);
  assert.equal((await f.confirm('combined')).statusCode, 201);
  while (!(await list()).splits.length) assert.ok(await f.turn());
  const { scene: { revisionId } } = z.object({ scene: BuiltScene }).parse((await f.request('/projects/' + f.project.projectId + '/scene')).json());
  const mark = (x: number, y: number) => ({ mode: 'keep', radius: 5, points: [{ x, y }, { x, y: y + 40 }] });
  const marked = { requestId: 'fill', revisionId, layer: 'frame', fill: true, marks: [mark(122, 200)] };
  const ask = (change: object) => f.request(path + '/repairs', { ...marked, ...change });
  const jobs = () => f.worker.read(tx => tx.get('SELECT count(*) AS n FROM worker_jobs'))!.n;
  const before = jobs();
  const stranger = await f.signIn('other'), guest = await f.guest();
  // Who asks is checked before what they ask.
  for (const body of [marked, { nothing: true }]) {
    assert.equal((await stranger.request(path + '/repairs', body)).statusCode, 404);
    assert.equal((await guest(path + '/repairs', body)).statusCode, 401);
  }
  for (const wrong of [{ layer: 'foreground' }, { layer: 'reels' }, { layer: 'panel', fill: undefined }, { fill: 'yes' }]) assert.equal((await ask(wrong)).statusCode, 400);
  // The left rail above the object shows in the scene. A Remove mark alone asks for nothing.
  for (const marks of [[mark(122, 90)], [{ ...mark(122, 200), mode: 'remove' }]]) {
    const refused = await ask({ marks });
    assert.equal(refused.statusCode, 400);
    assert.match(bodyOf(refused, refusal).message, /^Nothing hidden is marked\./);
  }
  assert.equal((await ask({ revisionId: 'gone' })).statusCode, 404);
  // A Frame needs Kontext, and the Background doesn't.
  f.missing.set('flux-frame-fill', ['flux1-dev-kontext_fp8_scaled.safetensors']);
  const missing = await ask({});
  assert.equal(missing.statusCode, 400);
  assert.equal(bodyOf(missing, refusal).message, 'Needs FLUX.1 Kontext, which isn’t installed on the computer that runs ComfyUI.');
  f.missing.set('flux-layer-fill', []);
  assert.match(bodyOf(await ask({ layer: 'background' }), refusal).message, /^Needs the ComfyUI nodes for FLUX\.1 dev,/);
  f.missing.clear();
  assert.equal(jobs(), before);
  const started = await ask({});
  assert.equal(started.statusCode, 201);
  assert.equal(bodyOf(await ask({}), JobView).id, bodyOf(started, JobView).id, 'a lost reply');
  while (!(await list()).repairs.length) assert.ok(await f.turn());
  const { repairs: [repair] } = await list();
  assert.deepEqual([repair!.layer, repair!.fill], ['frame', true]);
  // Once the scene shows other layers, marks from before say so first, and an answered request keeps its answer.
  const scenePath = '/projects/' + f.project.projectId + '/scene';
  const { scene } = z.object({ scene: BuiltScene }).parse((await f.request(scenePath)).json());
  assert.equal((await f.request(scenePath + '/commands', { command: { target: 'reels', edit: swapTo(scene, repair!, {}), commandId: 'swap', expectedRevision: revisionId } })).statusCode, 201);
  for (const change of [{}, { marks: [mark(122, 90)] }]) assert.equal((await ask({ requestId: 'late', ...change })).statusCode, 409);
  assert.equal(bodyOf(await ask({}), JobView).id, bodyOf(started, JobView).id);
});

void test('the hosted app refuses to split a scene again or to fill a layer', async t => {
  const f = await setup(t, { local: false });
  const refused = await f.request('/projects/' + f.project.projectId + '/splits', { requestId: 'again', method: 'combined' });
  assert.equal(refused.statusCode, 400);
  const fill = await f.request('/projects/' + f.project.projectId + '/splits/repairs', { requestId: 'fill', revisionId: 'any', layer: 'frame', fill: true,
    marks: [{ mode: 'keep', radius: 5, points: [{ x: 1, y: 1 }] }] });
  assert.deepEqual([fill.statusCode, bodyOf(fill, refusal).message], [400, 'This app can’t fill a layer of a split.']);
});

void test('an approval written before methods existed still parses and names none', () => {
  const old = { kind: 'build', references: [], approval: { projectId: 'p', sceneId: 's', conceptId: 'c', approvalId: 'a', planRevision: 1,
    source: size, grid: { opening: { x: 1, y: 1, width: 50, height: 30 }, columns: 5, rows: 3, symbols: Array.from({ length: 15 }, () => 'sun') },
    roots: ['reels', 'plate'], elements: [{ id: 'reels', name: 'Reels', kind: 'reels' },
      { id: 'plate', name: 'Background', kind: 'background', region: { x: 0, y: 0, ...size } }] } };
  assert.deepEqual(FrozenApproval.parse(old), old);
});

void test('backup and restore verify a split build and its saved split', async t => {
  const f = await splitSetup(t, { method: 'one-pass' });
  await f.until(() => f.job().state === 'completed');
  const objects = new Map<string, Buffer>();
  const files: PrivateStore = {
    async put(key, file) { objects.set(key, await readFile(file)); },
    async get(key, file) { await writeFile(file, objects.get(key)!); },
  };
  const point = await backupPoint(f.directory, files);
  const restored = join(f.directory, 'restored');
  await mkdir(restored);
  await restorePoint(point, restored, files);
  const db = openDatabase(join(restored, 'scenaria.sqlite'));
  try {
    assert.doesNotThrow(() => validateInventory(db));
    const { result } = f.view();
    assert.ok(result?.kind === 'build' && result.split);
    const row = db.read(tx => tx.get('SELECT result FROM job_results WHERE job=?', f.view().id));
    assert.deepEqual(JSON.parse(String(row?.result)), result);
    // A split that names a picture the point doesn't hold can't be restored.
    const damages: ((split: SavedSplit) => void)[] = [split => { split.input.panelFill = 'gone'; }, split => { split.conceptId = 'gone'; }];
    for (const damage of damages) {
      const damaged = structuredClone(result);
      damage(damaged.split!);
      db.write(tx => {
        tx.run('UPDATE job_results SET result=? WHERE job=?', JSON.stringify(damaged), f.view().id);
        tx.run(`UPDATE event_journal SET payload=json_set(payload,'$.result',json(?))
          WHERE payload ->> '$.type'='result' AND payload ->> '$.result.kind'='build'`, JSON.stringify(damaged));
      });
      assert.throws(() => validateInventory(db), /Missing job output/);
    }
  } finally {
    db.close();
  }
});
