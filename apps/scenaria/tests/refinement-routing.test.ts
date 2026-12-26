import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { hash } from '@node-rs/argon2';
import { backupPoint, type PrivateStore } from '../hosted/recovery.ts';
import { creativeWorker } from '../worker/creative.ts';
import { runTurn } from '../worker/runner.ts';
import { getArtwork } from '../../../libs/scenaria/artwork/index.ts';
import type { BuiltScene, Region } from '../../../libs/scenaria/contracts/index.ts';
import { MissingReference, reportIssue } from '../../../libs/scenaria/jobs/index.ts';
import { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { insertAccount } from '../../../libs/scenaria/projects/index.ts';
import { getJob } from '../../../libs/scenaria/queue/index.ts';
import { checkDesignAccess, frozen, validateFrozenInputs, type LocalDesign } from '../../../libs/scenaria/refinements/index.ts';
import { classifyRefinement, planRefinementRoute, workflowMethodLabel } from '../../../libs/scenaria/refinements/routing.ts';
import { shapeRoom } from '../../../libs/scenaria/shapes/index.ts';
import { openScene } from '../../../libs/scenaria/revisions/index.ts';
import { seedRedesignScene } from '../tools/trial-scene.ts';
import { detachedSeed, redesignProvider } from './redesign-provider.ts';
import 'tsx/esm';

const { createApi } = await import('../api/http.ts');

function memoryStore(objects = new Map<string, Buffer>()): PrivateStore {
  return {
    async put(key, file) { objects.set(key, await readFile(file)); },
    async get(key, file) { await writeFile(file, objects.get(key)!); },
  };
}

test('classifyRefinement distinguishes offline color, approved material changes, and excluded classes', () => {
  assert.equal(classifyRefinement('Make this cobalt blue', 'Left lantern').kind, 'color');
  assert.equal(classifyRefinement('Make the whole lantern gold', 'Left lantern').kind, 'color');

  for (const prompt of [
    'Give this lantern a green patinated bronze finish',
    'Coat the lantern in brushed bronze',
    'Give the left lantern a dark bronze finish',
    'Replace the stone finish with polished brass',
    'Change the lantern to veined ivory marble with grey veins',
    'Make the lantern weathered bronze with green patina',
    'Turn this prop into polished brass',
    'Give it a brushed copper surface',
  ]) {
    const route = classifyRefinement(prompt, 'Left lantern');
    assert.equal(route.kind, 'material', prompt);
    assert.deepEqual(route.workflow, { id: 'flux-control', version: 'v1' }, prompt);
  }

  for (const [prompt, name, reason] of [
    ['Give the left lantern alternating cobalt and ivory enamel stripes', 'Left lantern', 'pattern'],
    ['Add golden polka dots to the lantern', 'Left lantern', 'structural'],
    ['Give it a checkered marble pattern', 'Left lantern', 'pattern'],
    ['Make this brazier more ornate', 'Left lantern', 'structural'],
    ['Add a bronze finial to the top', 'Left lantern', 'structural'],
    ['Flip the bronze statue horizontally', 'Left lantern', 'structural'],
    ['Make the gown velvet', 'Left lantern', 'figure'],
    ['Turn the dress dark violet', 'Left lantern', 'figure'],
    ['Give it a weathered bronze finish', 'Aurora figure', 'figure'],
    ['Make the leaf autumn red-orange with yellow veins', 'Held-out leaf', 'unclassified'],
    ['Make it darker and moodier', 'Left lantern', 'unclassified'],
    ['Give the lantern a golden glow', 'Left lantern', 'unclassified'],
    ['Paint the bronze lantern red and blue', 'Left lantern', 'unclassified'],
    ['Make the bronze lantern red', 'Left lantern', 'unclassified'],
    ['Turn the bronze lantern 90 degrees', 'Left lantern', 'unclassified'],
    ['Give the lantern a bronze pedestal', 'Left lantern', 'unclassified'],
    ['Replace the lantern with a stone one', 'Left lantern', 'structural'],
    ['Turn the bronze lantern left', 'Left lantern', 'unclassified'],
    ['Make the bronze lantern darker', 'Left lantern', 'unclassified'],
    ['Make the bronze lantern dark', 'Left lantern', 'unclassified'],
    ['Give the bronze lantern blue highlights', 'Left lantern', 'unclassified'],
    ['Give the bronze lantern soft highlights', 'Left lantern', 'unclassified'],
    ['Give the bronze lantern a sheen', 'Left lantern', 'unclassified'],
    ['Make the stone urn look red', 'Stone urn', 'unclassified'],
  ] as const) {
    const route = classifyRefinement(prompt, name);
    assert.equal(route.kind, 'default', prompt);
    assert.equal(route.reason, reason, prompt);
    assert.deepEqual(route.workflow, { id: 'flux-variant', version: 'v4' }, prompt);
  }

  assert.equal(workflowMethodLabel('flux-control'), 'Structure Control');
  assert.equal(workflowMethodLabel('guided-mask'), undefined);
  assert.equal(workflowMethodLabel('biref-cut'), undefined);

  const target = { maskId: 'm1', effects: { shadow: 's1', glow: 'g1' },
    crop: { region: { width: 40, height: 80 }, output: { width: 40, height: 80 } } };
  assert.equal(planRefinementRoute('Weathered bronze finish', 'Left lantern', target, true).kind, 'material');
  assert.equal(planRefinementRoute('Weathered bronze finish', 'Left lantern', target, false).kind, 'default');
  assert.equal(planRefinementRoute('Weathered bronze finish', 'Left lantern', { ...target, maskId: undefined }, true).kind, 'default');
});

function leftVariant(scene: BuiltScene) {
  return scene.hierarchy.elements.flatMap(e => e.id === 'left' && 'variantId' in e ? [e.variantId] : [])[0]!;
}

async function localFixture(t: TestContext,
  options: { hosted?: boolean; privateDev?: boolean; optOut?: boolean; design?: LocalDesign } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'routing-'));
  const artworkRoot = join(dir, 'art');
  const db = openDatabase(join(dir, 'scenaria.sqlite'));
  const origin = options.hosted || options.privateDev ? 'https://studio.example' : 'http://127.0.0.1:4200';
  if (options.privateDev) {
    mkdirSync(join(dir, 'dist/harness/assets'), { recursive: true });
    writeFileSync(join(dir, 'REVISION'), 'a'.repeat(40));
    writeFileSync(join(dir, 'dist/harness/index.html'), '<script type="module" src="/assets/index-test.js"></script>');
    writeFileSync(join(dir, 'dist/harness/assets/index-test.js'), 'export {}');
  }
  const app = await createApi({
    db, origin, key: randomBytes(32), artworkRoot,
    ...(!options.hosted && !options.privateDev && !options.optOut && !options.design && { localMaterialRouting: true }),
    ...(options.design && { localDesign: options.design }),
    ...(options.privateDev ? { privateDevRoot: dir, privateDevGenerationUser: 'artist' } : {}),
  });
  t.after(async () => {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const digest = await hash('test');
  const ownerId = db.write(tx => insertAccount(tx, 'artist', digest));
  const scope = await seedRedesignScene(db, dir, ownerId);
  const guest = await app.inject('/session');
  const headers = (response: typeof guest) => ({
    origin,
    cookie: String(response.headers['set-cookie']).split(';')[0]!,
    'x-csrf-token': String(response.json().csrfToken),
  });
  const login = await app.inject({ method: 'POST', url: '/session', headers: headers(guest),
    payload: { username: 'artist', password: 'test' } });
  assert.equal(login.statusCode, 200);
  const artist = headers(login);
  const base = '/projects/' + scope.projectId;
  const scene = db.read(tx => openScene(tx, scope).scene);
  assert.equal(scene.state, 'built');
  const target = {
    revisionId: scene.revisionId,
    elementId: 'left',
    variantId: leftVariant(scene),
  };
  const submit = (requestId: string, prompt: string) => app.inject({
    method: 'POST', url: base + '/refinements', headers: artist,
    payload: { requestId, payload: { kind: 'refine', ...target, change: { kind: 'prompt', prompt } } },
  });
  const room = shapeRoom(scene, 'left')!.room;
  const draw = (requestId: string, prompt: string, drawing: object, more: object = {}) => app.inject({
    method: 'POST', url: base + '/refinements', headers: artist,
    payload: { requestId, payload: { kind: 'refine', ...target, change: { kind: 'shape', prompt, drawing } }, ...more },
  });
  return { dir, artworkRoot, db, app, scope, scene, target, base, artist, login: login.json(), submit, room, draw };
}

test('local default routing runs Structure Control for material prompts and preserves existing routes', async t => {
  const { dir, artworkRoot, db, scope, submit, login } = await localFixture(t);
  assert.equal(login.localMaterialRouting, true);

  const server = await redesignProvider(true);
  t.after(server.close);
  const worker = creativeWorker(db, artworkRoot, { localMaterialRouting: true });
  const provider = worker.provider(server.origin);

  // Kontext stays disabled under localMaterialRouting (only Control is allowed).
  assert.equal(await provider.probe({ id: 'flux-control', version: 'v1' }), 'ready');
  assert.equal(await provider.probe({ id: 'flux-kontext', version: 'v1' }), 'unknown_workflow');

  // 1. Qualifying material prompt -> flux-control/v1 with frozen designRun.
  const mat = await submit('mat-1', 'Give this lantern a green patinated bronze finish');
  assert.equal(mat.statusCode, 201);
  const matJobId = mat.json().id;
  const matSpec = db.read(tx => frozen(tx, scope.projectId, matJobId));
  assert.deepEqual(matSpec.workflow, { id: 'flux-control', version: 'v1' });
  assert.equal(matSpec.designRun?.processing, 'design-control-v1');
  await runTurn(db, provider, worker.handler);
  const matJob = db.read(tx => getJob(tx, scope.projectId, matJobId))!;
  assert.equal(matJob.state, 'completed');
  const matCandidate = db.read(tx => getArtwork(tx, scope.projectId,
    (matJob.checkpoint as { candidate: string }).candidate));
  assert.deepEqual(matCandidate.workflow, { id: 'flux-control', version: 'v1' });

  // 2. Precise offline color -> guided-color/v1 (offline, no provider call).
  const beforeRequests = server.requests;
  const col = await submit('col-1', 'Make this cobalt blue');
  assert.equal(col.statusCode, 201);
  const colJobId = col.json().id;
  assert.deepEqual(db.read(tx => frozen(tx, scope.projectId, colJobId)).workflow, { id: 'guided-color', version: 'v1' });
  await runTurn(db, provider, worker.handler);
  assert.equal(db.read(tx => getJob(tx, scope.projectId, colJobId))?.state, 'completed');
  assert.equal(server.requests, beforeRequests);

  // 3. Structural, pattern, figure, and unclassified prompts -> flux-variant/v4.
  for (const [id, prompt] of [
    ['struct-1', 'Make this lantern more ornate'],
    ['pattern-1', 'Give the left lantern alternating cobalt and ivory enamel stripes'],
    ['figure-1', 'Make the gown velvet'],
    ['other-1', 'Make it darker and moodier'],
  ] as const) {
    const res = await submit(id, prompt);
    assert.equal(res.statusCode, 201);
    const jobId = res.json().id;
    assert.deepEqual(db.read(tx => frozen(tx, scope.projectId, jobId)).workflow, { id: 'flux-variant', version: 'v4' }, prompt);
    await runTurn(db, provider, worker.handler);
    assert.equal(db.read(tx => getJob(tx, scope.projectId, jobId))?.state, 'completed', prompt);
  }

  // Backup/restore validation accepts all frozen specs and published candidates.
  await backupPoint(dir, memoryStore());
});

test('partial and total failures keep Original intact and do not break other routes', async t => {
  const { artworkRoot, db, scope, submit } = await localFixture(t);
  const server = await redesignProvider(true);
  t.after(server.close);
  const worker = creativeWorker(db, artworkRoot, { localMaterialRouting: true });
  const provider = worker.provider(server.origin);

  // Partial failure: ControlNet model missing blocks flux-control/v1 before upload,
  // while flux-variant/v4 and offline color still succeed.
  server.unavailable.add('/models/controlnet');
  const blocked = await submit('mat-blocked', 'Give it a weathered bronze finish');
  assert.equal(blocked.statusCode, 201);
  const blockedId = blocked.json().id;
  await runTurn(db, provider, worker.handler);
  const blockedJob = db.read(tx => getJob(tx, scope.projectId, blockedId))!;
  assert.equal(blockedJob.state, 'blocked');
  assert.equal(blockedJob.blockedReason, 'missing_dependency');

  const fallback = await submit('v4-ok', 'Make it darker and moodier');
  assert.equal(fallback.statusCode, 201);
  await runTurn(db, provider, worker.handler);
  assert.equal(db.read(tx => getJob(tx, scope.projectId, fallback.json().id))?.state, 'completed');

  // Total failure: provider offline leaves job waiting, Original unchanged.
  server.unavailable.clear();
  server.offline = true;
  const waiting = await submit('mat-offline', 'Give it a polished brass surface');
  assert.equal(waiting.statusCode, 201);
  await runTurn(db, provider, worker.handler);
  assert.equal(db.read(tx => getJob(tx, scope.projectId, waiting.json().id))?.state, 'waiting');
});

test('a loopback API that did not opt in keeps material prompts on the standard variant', async t => {
  const { db, scope, submit, login } = await localFixture(t, { optOut: true });
  assert.equal(login.localMaterialRouting, undefined);
  const res = await submit('no-opt-in', 'Give this lantern a green patinated bronze finish');
  assert.equal(res.statusCode, 201);
  assert.deepEqual(db.read(tx => frozen(tx, scope.projectId, res.json().id)).workflow,
    { id: 'flux-variant', version: 'v4' });
});

test('the material grant covers only jobs routed by default', async t => {
  const { artworkRoot, db, scope, submit } = await localFixture(t);
  const routed = await submit('routed', 'Give it a weathered bronze finish');
  const jobId = routed.json().id;
  const spec = db.read(tx => frozen(tx, scope.projectId, jobId));
  assert.equal(spec.routed, true);
  // A restored fixed-family trial job has the same workflow but no grant.
  const { routed: _, ...trial } = spec;
  db.write(tx => tx.run('UPDATE refinements SET spec=? WHERE project=? AND job=?',
    JSON.stringify(trial), scope.projectId, jobId));
  assert.throws(() => db.write(tx => checkDesignAccess(tx, scope.projectId, jobId, undefined, true)));
  const worker = creativeWorker(db, artworkRoot, { localMaterialRouting: true });
  let calls = 0;
  const spy = async (): Promise<never> => { calls++; throw new Error('unexpected provider traffic'); };
  await runTurn(db, { available: spy, probe: spy, run: spy }, worker.handler);
  assert.equal(calls, 0);
  assert.equal(db.read(tx => getJob(tx, scope.projectId, jobId))?.blockedReason, 'unknown_workflow');
});

test('a saved grant must match how the job was submitted', async t => {
  const { db, scope, submit } = await localFixture(t);
  const jobId = (await submit('stripes', 'Add bronze stripes')).json().id;
  const spec = db.read(tx => frozen(tx, scope.projectId, jobId));
  assert.equal(spec.routed, undefined);
  const control = { ...spec, workflow: { id: 'flux-control', version: 'v1' },
    designRun: { model: 'flux1-dev-fp8.safetensors', processing: 'design-control-v1', seed: 1 } };
  const job = db.read(tx => getJob(tx, scope.projectId, jobId))!;
  assert.throws(() => db.read(tx => validateFrozenInputs(tx, job, { ...control, routed: true })), MissingReference);
});

test('hosted API and hosted worker strictly exclude local material routing per D55', async t => {
  for (const options of [{ hosted: true }, { privateDev: true }]) {
    const { db, artworkRoot, scope, submit, login } = await localFixture(t, options);
    assert.equal(login.localMaterialRouting, undefined);

    // Material prompt on hosted API stays on flux-variant/v4.
    const res = await submit('hosted-mat', 'Give this lantern a green patinated bronze finish');
    assert.equal(res.statusCode, 201);
    assert.deepEqual(db.read(tx => frozen(tx, scope.projectId, res.json().id)).workflow,
      { id: 'flux-variant', version: 'v4' });

    // Hosted API refuses explicit localMaterialRouting opt-in.
    await assert.rejects(createApi({
      db, origin: 'https://hosted.example', key: randomBytes(32), artworkRoot, localMaterialRouting: true,
    }), /local API/);
  }

  // Hosted worker rejects non-loopback provider for localMaterialRouting and blocks restored flux-control jobs.
  const { db, artworkRoot, scope, submit } = await localFixture(t);
  const mat = await submit('restored-mat', 'Give this lantern a green patinated bronze finish');
  assert.equal(mat.statusCode, 201);
  const jobId = mat.json().id;
  assert.deepEqual(db.read(tx => frozen(tx, scope.projectId, jobId)).workflow, { id: 'flux-control', version: 'v1' });

  const localWorker = creativeWorker(db, artworkRoot, { localMaterialRouting: true });
  assert.throws(() => localWorker.provider('http://192.0.2.1:8188'), /loopback/);

  const hostedWorker = creativeWorker(db, artworkRoot);
  let calls = 0;
  const spy = async (): Promise<never> => { calls++; throw new Error('unexpected provider traffic'); };
  await runTurn(db, { available: spy, probe: spy, run: spy }, hostedWorker.handler);
  assert.equal(calls, 0);
  const job = db.read(tx => getJob(tx, scope.projectId, jobId))!;
  assert.equal(job.state, 'blocked');
  assert.equal(job.blockedReason, 'unknown_workflow');
});

test('only a wider base, steps, leaves and handles open the drawing step', () => {
  const shape = (prompt: string, name = 'Left statue') => {
    const route = classifyRefinement(prompt, name);
    return route.kind === 'shape' ? route.tool : route.kind === 'default' ? route.reason : route.kind;
  };
  // The three requests the comparison tested.
  assert.equal(shape('Give it a much wider pedestal with two steps'), 'stretch');
  assert.equal(shape('Add a large leaf pointing right', 'Apple'), 'brush');
  assert.equal(shape('Add two large curved handles', 'Stone urn'), 'brush');
  // The same requests as the comparison summarised them, and worded the way it asked for them:
  // the prop as it stays, then the change.
  assert.equal(shape('a much wider pedestal with two steps'), 'stretch');
  assert.equal(shape('a large leaf pointing right', 'Apple'), 'brush');
  assert.equal(shape('two large curved handles', 'Stone urn'), 'brush');
  assert.equal(shape('The same seated stone lion statue, with a much wider pedestal with two steps', 'Left lion'), 'stretch');
  assert.equal(shape('The same shiny red pear with a large green leaf growing from the stem, pointing right', 'Pear'), 'brush');
  assert.equal(shape('The same carved pale clay jar with two large curved handles', 'Left jar'), 'brush');
  // A description of what stays ends at "but" or "and". What follows is a request again.
  assert.equal(shape('The same seated lion statue on a much wider sandstone pedestal with two broad steps', 'Left lion'), 'stretch');
  assert.equal(shape('The same stone lion but in bronze, with a wider base', 'Left lion'), 'structural');
  assert.equal(shape('A wider base in sandstone'), 'structural');
  assert.equal(shape('The same pear and make it blue, with a large leaf', 'Pear'), 'unclassified');
  assert.equal(shape('Make it green and add a leaf', 'Pear'), 'structural');
  assert.equal(shape('A green base with two steps'), 'unclassified');
  const route = classifyRefinement('Add two large curved handles', 'Stone urn');
  assert.deepEqual(route, { kind: 'shape', method: 'Structure Control', workflow: { id: 'flux-outline', version: 'v1' }, tool: 'brush' });
  for (const prompt of ['Widen the base', 'Make the plinth much wider', 'A stepped base', 'Add two steps to the pedestal',
    'Please make the base of the statue a lot wider', 'A wider base and two curved handles']) {
    assert.equal(shape(prompt), 'stretch', prompt);
  }
  for (const prompt of ['Add leaves', 'a big leaf on the left side', 'Give it a handle on each side', 'Two long thin leaves at the top']) {
    assert.equal(shape(prompt, 'Apple'), 'brush', prompt);
  }
  // A figure, a pattern and a mixed request keep the standard variant, like every untested change.
  assert.equal(shape('Add two large curved handles', 'Sorceress'), 'figure');
  assert.equal(shape('Give her gown a wider base'), 'figure');
  assert.equal(shape('Add a striped leaf', 'Apple'), 'structural');
  assert.equal(shape('Paint stripes on the base'), 'pattern');
  for (const prompt of ['Add a leaf and make it bronze', 'Add two handles and a lid',
    'Make it wider', 'Make the statue wider', 'Make the pedestal taller', 'Make the base taller and wider', 'Rotate the base',
    'Remove the handles', 'Make the handles wider', 'Add wings', 'Add steps', 'A narrower base', 'Add a leaf then flip it']) {
    assert.equal(shape(prompt), 'structural', prompt);
  }
  assert.equal(shape('Widen the base and turn it blue'), 'unclassified');
  // "The same" describes what stays only at the very start, and only until it says how the prop should now be.
  for (const prompt of ['Make the same statue bronze with a wider base', 'Make the same statue taller with two handles',
    'Make the same statue blue with a large leaf', 'The same statue in bronze with a wider base',
    'The same statue as a teapot with two handles', 'The same statue made of gold with a wider base']) {
    assert.notEqual(classifyRefinement(prompt, 'Left statue').kind, 'shape', prompt);
  }
  // A pattern wins, even after a description.
  for (const prompt of ['Give the same statue stripes with a large leaf', 'The same striped statue with a wider base',
    'Add two handles with a zigzag pattern', 'Add a spotted leaf']) {
    assert.notEqual(classifyRefinement(prompt, 'Left statue').kind, 'shape', prompt);
  }
  // Size and form words describe a part only right before it. Elsewhere they resize or reshape the whole prop.
  for (const prompt of ['Make the statue bigger and add two handles', 'Make it larger with a wider base',
    'Make it round and add a leaf', 'Make it long with a wider base', 'A wider base, much bigger']) {
    assert.notEqual(classifyRefinement(prompt, 'Left statue').kind, 'shape', prompt);
  }
  // A leaf or handle the prop already has is changed, not added.
  for (const prompt of ['Make the leaf bigger', 'Make the handles bigger', 'Make the leaf small', 'Make the handles curved',
    'Make its handles large', 'Curve both handles']) {
    assert.notEqual(classifyRefinement(prompt, 'Left statue').kind, 'shape', prompt);
  }
  // Counts may be digits.
  assert.equal(shape('Add 2 curved handles'), 'brush');
  assert.equal(shape('Make the base wider with 2 steps'), 'stretch');
  // A material on the named base stays with the base: the tested wording has one.
  assert.equal(shape('Give it a wider bronze pedestal'), 'stretch');
  // A prop's own name never counts as a request.
  assert.equal(shape('Make it weathered bronze', 'Leaf'), 'material');
  assert.equal(shape('Polish the leaf', 'Leaf'), 'unclassified');
  assert.equal(shape('Add a leaf', 'Leaf'), 'structural');
  assert.equal(shape('Make the pedestal wider', 'Stone pedestal'), 'structural');
  assert.equal(shape('Give the golden leaf a wider base', 'Golden leaf'), 'stretch');
  assert.equal(shape('Add a handle to the leaf', 'Leaf'), 'brush');
  assert.equal(workflowMethodLabel('flux-outline'), 'Structure Control');
});

test('a shape change needs the local worker, a registered prop and room', () => {
  const target = { maskId: 'coverage', effects: {}, crop: { region: { width: 64, height: 64 }, output: { width: 64, height: 64 } } };
  const plan = (local: boolean, room: boolean, from = target) => planRefinementRoute('Add two large curved handles', 'Stone urn', from, local, room);
  assert.equal(plan(true, true).kind, 'shape');
  assert.deepEqual(plan(false, true), { kind: 'default', method: 'Standard variant', workflow: { id: 'flux-variant', version: 'v4' }, reason: 'shape-hosted' });
  assert.equal((plan(true, false) as { reason?: string }).reason, 'shape-room');
  assert.equal((plan(false, false) as { reason?: string }).reason, 'shape-hosted');
  assert.equal((plan(true, true, { ...target, maskId: undefined as never }) as { reason?: string }).reason, 'structural');
  // Room is no concern of any other route.
  assert.equal(planRefinementRoute('Weathered bronze finish', 'Stone urn', target, true).kind, 'material');
  assert.equal(planRefinementRoute('Weathered bronze finish', 'Stone urn', target, true, false).kind, 'material');
});

// The lantern's outline starts 10 px inside its 40 by 80 crop at (6, 84).
const handles = (room: Region) => ({ room, ops: [
  { tool: 'brush', color: '#743e28', size: 6, points: [{ x: 36, y: 110 }, { x: 46, y: 118 }, { x: 36, y: 128 }] },
] });
const wider = (room: Region) => ({ room, ops: [{ tool: 'stretch', box: { x: 16, y: 150, width: 20, height: 9 }, width: 30 }] });

test('a drawn shape change runs the redrawn outline in the prop\'s room and keeps its contact point', async t => {
  const { dir, artworkRoot, db, app, scope, scene, target, base, artist, room, draw, submit } = await localFixture(t);
  assert.deepEqual(room, { x: 0, y: 76, width: 56, height: 92 });
  const server = await redesignProvider(true);
  t.after(server.close);
  const worker = creativeWorker(db, artworkRoot, { localMaterialRouting: true });
  const provider = worker.provider(server.origin);
  assert.equal(await provider.probe({ id: 'flux-outline', version: 'v1' }), 'ready');

  // The request must be one that routes to the drawing step, drawn in the room this revision gives.
  assert.equal((await draw('bad-room', 'Add two large curved handles', handles({ ...room, width: room.width - 2 }))).statusCode, 409);
  assert.equal((await draw('bad-prompt', 'Add wings', handles(room))).statusCode, 409);
  assert.equal((await draw('bad-size', 'Add two large curved handles', { room, ops: [] })).statusCode, 400);
  // A drawing that would take too long to draw is refused before it is saved.
  const corners = Array.from({ length: 512 }, (_, i) => i % 2 ? { x: 56, y: 168 } : { x: 0, y: 76 });
  assert.equal((await draw('too-much', 'Add two large curved handles',
    { room, ops: [{ tool: 'brush', color: '#743e28', size: 30, points: corners }] })).statusCode, 400);
  assert.equal(db.read(tx => tx.get('SELECT count(*) AS n FROM refinements WHERE project=?', scope.projectId))?.n, 0);
  assert.equal((await draw('outside', 'Add two large curved handles',
    { room, ops: [{ tool: 'brush', color: '#743e28', size: 6, points: [{ x: 70, y: 110 }] }] })).statusCode, 400);
  // The same words without a drawing keep today's method.
  const plain = await submit('plain', 'Add two large curved handles');
  assert.deepEqual(db.read(tx => frozen(tx, scope.projectId, plain.json().id)).workflow, { id: 'flux-variant', version: 'v4' });
  await runTurn(db, provider, worker.handler);

  let last = '';
  for (const [id, prompt, drawing, denoise] of [
    ['handles', 'Add two large curved handles', handles(room), 0.8],
    ['wider', 'Make the base much wider', wider(room), 0.74],
  ] as const) {
    const sent = await draw(id, prompt, drawing);
    assert.equal(sent.statusCode, 201, prompt);
    const jobId = sent.json().id;
    const spec = db.read(tx => frozen(tx, scope.projectId, jobId));
    assert.deepEqual(spec.workflow, { id: 'flux-outline', version: 'v1' });
    assert.equal(spec.routed, true);
    assert.equal(spec.designRun?.processing, 'design-outline-v1');
    assert.deepEqual(spec.sourceBounds, room);
    assert.deepEqual(spec.operation, { kind: 'regenerate', sourceId: spec.parent.sourceId,
      dimensions: spec.parent.crop.source, region: room, prompt, drawing });
    await runTurn(db, provider, worker.handler);
    const job = db.read(tx => getJob(tx, scope.projectId, jobId))!;
    assert.equal(job.state, 'completed', prompt);
    assert.equal(server.methods.at(-1), 'ControlNetApplyAdvanced');
    const candidateId = (job.checkpoint as { candidate: string }).candidate;
    const made = db.read(tx => getArtwork(tx, scope.projectId, candidateId));
    assert.deepEqual(made.variant.crop, { source: spec.parent.crop.source, region: room, output: { width: 56, height: 92 } });
    assert.equal(made.settings.denoise ?? (made.settings.settings as { denoise: number }).denoise, denoise);
    assert.deepEqual(made.settings.sourceBounds, room);
    // The contact point is the same picture pixel as before: (20, 73) in the crop at (6, 84).
    assert.deepEqual(made.variant.pivot, { x: 26, y: 81 });
    // The drawing comes back with the candidate, so the editor can reopen it after a reload.
    const shown = await app.inject({ url: base + '/candidates/' + candidateId, headers: artist });
    assert.deepEqual(shown.json().artwork.settings.operation.drawing, drawing);
    assert.equal(shown.json().artwork.settings.seed, undefined);
    const details = await app.inject({ url: base + '/refinements/' + jobId, headers: artist });
    assert.deepEqual(details.json().operation.drawing, drawing);
    last = candidateId;
  }
  // Applying keeps both versions, and undoing puts the original back.
  const applied = await app.inject({ method: 'POST', url: base + '/candidates/apply', headers: artist,
    payload: { requestId: 'apply', ...target, candidateId: last } });
  assert.equal(applied.statusCode, 201, applied.body);
  const live = db.read(tx => openScene(tx, scope).scene);
  assert.ok(live.state === 'built' && leftVariant(live) === last);
  assert.ok(live.variants.some(v => v.id === last) && live.variants.some(v => v.id === leftVariant(scene)));
  await backupPoint(dir, memoryStore());
});

test('a hosted worker blocks a restored outline job, and a retired outline retry upgrades with its drawing', async t => {
  const { artworkRoot, db, app, scope, base, artist, room, draw } = await localFixture(t);
  const server = await redesignProvider(true);
  t.after(server.close);
  const local = creativeWorker(db, artworkRoot, { localMaterialRouting: true });
  const post = (url: string, payload: object) => app.inject({ method: 'POST', url: base + url, headers: artist, payload });
  const state = (id: string) => db.read(tx => getJob(tx, scope.projectId, id))!;

  // A store restored onto a hosted worker never reaches Structure Control (D55).
  const restored = (await draw('restored', 'Add two large curved handles', handles(room))).json();
  let traffic = 0;
  const probe = async () => { traffic++; throw new Error('Unexpected traffic'); };
  await runTurn(db, { probe, available: probe, run: probe }, creativeWorker(db, artworkRoot).handler);
  assert.equal(traffic, 0);
  assert.equal(state(restored.id).blockedReason, 'unknown_workflow');

  const original = (await draw('source', 'Add two large curved handles', handles(room))).json();
  await runTurn(db, local.provider(server.origin), local.handler);
  assert.equal(state(original.id).state, 'completed');
  const candidate = (state(original.id).checkpoint as { candidate: string }).candidate;
  const old = db.read(tx => frozen(tx, scope.projectId, original.id));
  const issueId = db.write(tx => reportIssue(tx, scope.projectId, original.id, { elementId: 'left', text: 'Check the handles' }));
  const path = '/jobs/' + original.id + '/control';
  const action = { kind: 'retryElement', elementId: 'left', issueId };
  const repeat = await post(path, { ...action, requestId: 'repeat' });
  assert.equal(repeat.statusCode, 200, repeat.body);
  // The version is retired (D70). The repeat blocks, and only an explicit upgrade moves it on.
  db.write(tx => {
    for (const id of [original.id, repeat.json().id]) {
      tx.run("UPDATE refinements SET spec=json_set(spec,'$.workflow.version','retired') WHERE job=?", id);
    }
    tx.run("UPDATE artwork_variants SET record=json_set(record,'$.workflow.version','retired') WHERE id=?", candidate);
  });
  await runTurn(db, { probe, available: probe, run: probe }, local.handler);
  assert.equal(traffic, 0);
  assert.equal(state(repeat.json().id).blockedReason, 'unknown_workflow');
  const details = (await app.inject({ url: base + '/refinements/' + repeat.json().id, headers: artist })).json();
  assert.equal(details.canUpgrade, true);
  const upgraded = await post(path, { ...action, requestId: 'upgrade', workflow: 'latest', upgradeOf: repeat.json().id });
  assert.equal(upgraded.statusCode, 200, upgraded.body);
  const next = db.read(tx => frozen(tx, scope.projectId, upgraded.json().id));
  assert.deepEqual(next.workflow, { id: 'flux-outline', version: 'v1' });
  assert.deepEqual(next.operation, old.operation);
  assert.deepEqual(next.designInput, old.designInput);
  // The room still holds the registered crop, and the upgrade paints from the same drawing.
  await runTurn(db, local.provider(server.origin), local.handler);
  assert.equal(state(upgraded.json().id).state, 'completed');
});

test('a shape change stays off without the local worker and rejects a part that came out separate', async t => {
  for (const options of [{ hosted: true }, { optOut: true }]) {
    const { db, scope, room, draw } = await localFixture(t, options);
    assert.equal((await draw('handles', 'Add two large curved handles', handles(room))).statusCode, 409);
    assert.equal(db.read(tx => tx.get('SELECT count(*) AS n FROM refinements WHERE project=?', scope.projectId))?.n, 0);
  }
  // The harness pins the seed. The method still comes from the drawing, never from the harness family.
  const { artworkRoot, db, app, scope, base, artist, room, draw } = await localFixture(t,
    { design: { family: 'flux-variant', seed: () => detachedSeed } });
  const server = await redesignProvider(true);
  t.after(server.close);
  const worker = creativeWorker(db, artworkRoot, { localRedesign: true });
  const provider = worker.provider(server.origin);
  const drawing = handles(room);
  const sent = await draw('handles', 'Add two large curved handles', drawing);
  assert.equal(sent.statusCode, 201);
  const spec = db.read(tx => frozen(tx, scope.projectId, sent.json().id));
  assert.deepEqual(spec.workflow, { id: 'flux-outline', version: 'v1' });
  assert.equal(spec.routed, undefined);
  assert.equal(spec.designRun?.seed, detachedSeed);
  await runTurn(db, provider, worker.handler);
  const job = db.read(tx => getJob(tx, scope.projectId, sent.json().id))!;
  assert.equal(job.state, 'blocked');
  assert.equal(job.blockedReason, 'detached_output');
  const details = (await app.inject({ url: base + '/refinements/' + job.id, headers: artist })).json();
  assert.equal(details.warning, 'The added part came out separate from the prop. It can’t be used, and nothing changed.');
  assert.equal(details.canUpgrade, false);
  // The drawing stays with the blocked request, for Try again and Edit the drawing after a reload.
  assert.deepEqual(details.operation.drawing, drawing);
  const again = await draw('handles-again', 'Add two large curved handles', details.operation.drawing);
  assert.equal(again.statusCode, 201);
  assert.notEqual(again.json().id, job.id);
  // Any other rejection of a drawn result doesn't blame the drawing.
  db.write(tx => tx.run(`UPDATE worker_jobs SET job=json_set(job, '$.blockedReason', 'rejected_output') WHERE id=?`, job.id));
  const other = (await app.inject({ url: base + '/refinements/' + job.id, headers: artist })).json();
  assert.equal(other.warning, 'The painted picture couldn’t be used, and nothing changed. Try again.');
  assert.deepEqual(other.operation.drawing, drawing);
});
