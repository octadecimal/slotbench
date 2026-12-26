import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { hash } from '@node-rs/argon2';
import { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { createProject, insertAccount } from '../../../libs/scenaria/projects/index.ts';
import { editScene, initialize, openScene } from '../../../libs/scenaria/revisions/index.ts';
import { scene } from '../../../libs/scenaria/testing/scenes.ts';
import type { Edit } from '../../../libs/scenaria/scene/index.ts';
import { seedArtwork } from './revision-fixture.ts';
import { redesignProvider } from './redesign-provider.ts';
import sharp from 'sharp';
import { BuiltScene, JobSnapshot, RetryElement, type ImageOperations, type OperationResult } from '../../../libs/scenaria/contracts/index.ts';
import { drawScene, transformPoint } from '../../../libs/scenaria/scene/index.ts';
import { endpoint } from '../../../libs/scenaria/provider/tests/endpoint.ts';
import { creativeWorker } from '../worker/creative.ts';
import { runTurn } from '../worker/runner.ts';
import { syntheticImages } from '../../../libs/scenaria/testing/images.ts';
import { appendChat, chatHistory, publishResult, reportIssue, submitJob } from '../../../libs/scenaria/jobs/index.ts';
import { groupComparisonPrompts } from '../../../libs/scenaria/job-client/index.ts';
import { appMigrations } from '../../../libs/scenaria/migrations/index.ts';
import { claimNext, controlJob, getJob, settle } from '../../../libs/scenaria/queue/index.ts';
import { selectLayerWorkflow } from '../../../libs/scenaria/provider/index.ts';
import { refinementHandler, refinementResolver } from '../worker/refinements.ts';
import { designPrompt } from '../../../libs/scenaria/provider/design.ts';
import { lighting } from '../../../libs/scenaria/provider/masks.ts';
import { layerProvider } from '../worker/layer-provider.ts';
import { backupPoint, restorePoint, type PrivateStore } from '../hosted/recovery.ts';
import { applyCandidate, bindDesign, candidate, frozen, requestRefinement, upgradedBy, type LocalDesign } from '../../../libs/scenaria/refinements/index.ts';
import { artworkStore, getArtwork, type Artwork } from '../../../libs/scenaria/artwork/index.ts';
import { steppedBasePixels, steppedBasePrompt } from './live-provider.ts';
import 'tsx/esm';

const { createApi } = await import('../api/http.ts');

// The old nonzero rule put the pivot at y=74, twelve pixels below the base.
function legacyAlpha(pad = 0) {
  const width = 40 + pad;
  const alpha = Buffer.alloc(width * (80 + pad));
  for (let y = 8; y < 62; y++) {
    const start = (y + pad) * width + pad + 10;
    alpha.fill(255, start, start + 20);
  }
  const fringe = (73 + pad) * width + pad + 19;
  alpha.fill(1, fringe, fringe + 2);
  return alpha;
}

async function fixture(t: TestContext, { nested = false, legacy = false, gray = false, localComparison = false,
  localControl = false, unmasked = false } = {}, localDesign?: LocalDesign) {
  const dir = mkdtempSync(join(tmpdir(), 'refine-'));
  const artworkRoot = join(dir, 'art');
  const db = openDatabase(join(dir, 'scenaria.sqlite'));
  const origin = localComparison || localControl || localDesign ? 'http://127.0.0.1:4200' : 'https://studio.example';
  const app = await createApi({ db, origin, key: randomBytes(32), artworkRoot, localComparison, localControl,
    ...(localDesign && { localDesign }) });
  t.after(async () => {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const password = 'test';
  const digest = await hash(password);
  const ownerId = db.write(tx => insertAccount(tx, 'artist', digest));
  db.write(tx => insertAccount(tx, 'stranger', digest));
  const { projectId, sceneId } = db.write(tx => createProject(tx, ownerId, {
    name: 'Garden', requestId: 'garden',
  }).project);
  async function login(username: string, appInstance = app, apiOrigin = origin) {
    const guest = await appInstance.inject('/session');
    function headers(response: typeof guest) {
      return { origin: apiOrigin, cookie: String(response.headers['set-cookie']).split(';')[0]!,
        'x-csrf-token': String(response.json().csrfToken) };
    }
    const response = await appInstance.inject({ method: 'POST', url: '/session', headers: headers(guest),
      payload: { username, password } });
    assert.equal(response.statusCode, 200);
    return headers(response);
  }
  const artist = await login('artist');
  const stranger = await login('stranger');
  const images = syntheticImages();
  if (gray) {
    for (const id of ['painting', 'left-1']) {
      const pixels = images.get(id)!;
      for (let i = 0; i < pixels.length; i += 4) pixels.fill(128, i, i + 3);
    }
  }
  if (legacy) {
    const alpha = legacyAlpha();
    for (const id of ['left-1', 'left-cutout']) {
      const bytes = images.get(id)!;
      alpha.forEach((value, i) => { bytes[i * 4 + 3] = value; });
    }
  }
  const { plan, command } = await seedArtwork(db, dir, projectId, sceneId, 'left-2', images, record => {
    const { crop, sourceId, assetId } = record.variant;
    if (unmasked && record.variant.id === 'left-1') {
      record.derivatives.push(record.variant.maskId!);
      delete record.variant.maskId;
    }
    if (legacy && record.variant.id === 'left-1') record.variant.pivot = { x: 20, y: 74 };
    const source = { sourceId, dimensions: crop.source };
    if (assetId === 'plate') {
      record.variant.sourceId = record.variant.id;
      record.workflow = { id: 'flux-plate', version: 'v6' };
      record.settings.operation = { ...source, kind: 'inpaint', prompt: 'Empty garden',
        regions: [{ x: 6, y: 84, width: 40, height: 80 }] };
    } else {
      record.workflow = selectLayerWorkflow('extract');
      if (assetId === 'right') record.workflow.version = 'unavailable';
      record.settings.operation = { ...source, kind: 'extract', region: crop.region };
    }
  });
  const scope = { ownerId, projectId };
  if (nested) {
    command.document = { ...scene(true), projectId, sceneId, variants: command.document.variants };
    plan.roots = command.document.hierarchy.roots;
    plan.elements = [...plan.elements, { id: 'pair', kind: 'group', name: 'Lantern pair', children: ['left', 'right'] }];
  }
  const first = db.write(tx => initialize(tx, scope, plan, command, 'build')).scene;
  const url = '/projects/' + projectId;
  const post = (path: string, payload: object, headers = artist) =>
    app.inject({ method: 'POST', url: url + path, payload, headers });
  const get = (path: string, headers = artist) => app.inject({ url: url + path, headers });
  const target = { revisionId: first.revisionId, elementId: 'left', variantId: 'left-1' };
  const mask = {
    requestId: 'edge', sourceId: 'painting', maskId: 'left-cutout',
    payload: { kind: 'refine', ...target, change: { kind: 'mask', marks: [
      { mode: 'keep', radius: 2, points: [{ x: 4, y: 93 }] },
      { mode: 'remove', radius: 1, points: [{ x: 26, y: 104 }] },
    ] } },
  };
  async function turn(png: Buffer, during?: () => Promise<void>, alter?: (result: OperationResult) => void) {
    const server = await endpoint(t, png, 'flux1-dev-fp8.safetensors');
    const adapter = layerProvider(db, server.origin, refinementResolver(db, artworkRoot));
    const provider: ImageOperations = { ...adapter, async run(input, signal) {
      const result = await adapter.run(input, signal);
      alter?.(result);
      await during?.();
      return result;
    } };
    assert.ok(await runTurn(db, provider, refinementHandler(db, artworkRoot)));
    return server;
  }
  function flag(elementId: string, revisionId = first.revisionId) {
    const job = db.write(tx => submitJob(tx, projectId, randomUUID(), { kind: 'build', approval: plan, references: [] }));
    const claim = db.write(tx => claimNext(tx, Date.now()))!;
    assert.equal(claim.id, job.id);
    const issueId = randomUUID();
    db.write(tx => settle(tx, claim, { kind: 'advance', progress: 1, checkpoint: null }, {
      canPublish: () => true,
      publish(tx) {
        publishResult(tx, projectId, job.id, { kind: 'build', revisionId, previews: [] });
        appendChat(tx, projectId, job.id, { kind: 'issue', issueId, elementId, text: 'Review edges' });
      },
    }, Date.now()));
    return (options: object = {}) => post('/jobs/' + job.id + '/control',
      { kind: 'retryElement', elementId, issueId, requestId: randomUUID(), ...options });
  }
  async function hosted() {
    const origin = 'https://hosted.example';
    const api = await createApi({ db, origin, key: randomBytes(32), artworkRoot });
    t.after(() => api.close());
    const headers = await login('artist', api, origin);
    return (path: string, payload: object) => api.inject({ method: 'POST', url: url + path, payload, headers });
  }
  return { dir, db, artworkRoot, scope, first, mask, target, post, get, stranger, turn, flag, hosted };
}

test('only the owner can submit marks against the matching full source and mask', async t => {
  const { post, mask, stranger, get } = await fixture(t);
  const send = (input: object) => post('/refinements', input);
  const excess = structuredClone(mask);
  excess.payload.change.marks[0]!.points = Array(16385).fill({ x: 12, y: 100 });
  assert.equal((await send(excess)).statusCode, 400);
  assert.equal((await post('/refinements', mask, stranger)).statusCode, 404);
  for (const changes of [{ sourceId: 'foreign' }, { maskId: 'right-cutout' },
    { payload: { ...mask.payload, elementId: 'right' } }]) {
    assert.equal((await send({ ...mask, ...changes })).statusCode, 404);
  }
  for (const x of [-1, 320]) {
    const invalid = structuredClone(mask);
    invalid.payload.change.marks[0]!.points[0]!.x = x;
    assert.equal((await send(invalid)).statusCode, 400);
  }
  const sent = await send(mask);
  assert.equal(sent.statusCode, 201, sent.body);
  assert.equal((await get('/refinements/' + sent.json().id)).json().retry, null);
  assert.deepEqual((await send(mask)).json(), sent.json());
  assert.equal((await send({ ...mask, workflow: 'latest' })).statusCode, 409);
  assert.equal((await get('/jobs')).json().jobs.length, 1);
});

test('submission budgets brush coverage inside the expanded crop before queueing', async t => {
  const { mask, post, get } = await fixture(t);
  const points = Array.from({ length: 16384 }, () => ({ x: 23, y: 121 }));
  const stroke = { mode: 'remove', radius: 36, points };
  mask.payload.change.marks = [stroke];
  assert.equal((await post('/refinements', mask)).statusCode, 400);
  assert.deepEqual((await get('/jobs')).json().jobs, []);
  // The same long stroke barely touches this crop.
  for (const point of points) point.x = 80;
  assert.equal((await post('/refinements', mask)).statusCode, 201);
});

function memoryStore(): PrivateStore {
  const objects = new Map<string, Buffer>();
  return {
    async put(key, file) { objects.set(key, await readFile(file)); },
    async get(key, file) { await writeFile(file, objects.get(key)!); },
  };
}

async function colorSession(t: TestContext, gray = false) {
  const f = await fixture(t, { gray });
  const { post, get, target, turn, mask, db, artworkRoot, scope, first } = f;
  let scene = first;
  let current = first.variants.find(v => v.id === target.variantId)!;
  const selection = () => ({ ...target, revisionId: scene.revisionId, variantId: current.id });
  const send = async (path: string, data: object) => {
    const response = await post(path, data);
    assert.ok(response.statusCode < 300, response.body);
    return response.json();
  };
  const edit = async (edit: Edit) => {
    scene = BuiltScene.parse((await send('/scene/commands', { command: { target: 'left', commandId: randomUUID(),
      expectedRevision: scene.revisionId, edit } })).scene);
    if (edit.type === 'SelectVariant') current = scene.variants.find(v => v.id === edit.variantId)!;
  };
  const result = async (job: string) => {
    const item = (await get('/jobs/' + job)).json();
    assert.equal(item.state, 'completed', JSON.stringify(item));
    return db.read(tx => candidate(tx, scope, item.result.variantId));
  };
  const submit = (prompt: string) => send('/refinements', { requestId: randomUUID(), payload: {
    kind: 'refine', ...selection(), change: { kind: 'prompt', prompt },
  } });
  const local = async (job: string) => {
    await runTurn(db, undefined, refinementHandler(db, artworkRoot));
    return result(job);
  };
  const color = async (name: string) => local((await submit('Make this ' + name)).id);
  const apply = async (item: Awaited<ReturnType<typeof result>>) => {
    const response = await send('/candidates/apply', { ...selection(), requestId: randomUUID(),
      candidateId: item.artwork.variant.id });
    scene = BuiltScene.parse(response.scene);
    current = item.artwork.variant;
  };
  const expand = async () => {
    const job = await send('/refinements', { ...mask, sourceId: current.sourceId, maskId: current.maskId,
      payload: { ...mask.payload, ...selection() } });
    await turn(await white(44, 80));
    const item = await result(job.id);
    await apply(item);
    return item;
  };
  const retry = async (jobId: string, options: object = {}) => {
    const issue = db.read(tx => chatHistory(tx, scope.projectId).entries.find(e =>
      e.jobId === jobId && e.message.kind === 'issue'))?.message;
    assert.ok(issue?.kind === 'issue');
    return send('/jobs/' + jobId + '/control', { kind: 'retryElement', elementId: 'left',
      issueId: issue.issueId, requestId: randomUUID(), ...options });
  };
  const pixels = async (id: string) => sharp((await get('/files/' + id)).rawPayload).ensureAlpha().raw().toBuffer();
  return { ...f, edit, submit, color, apply, expand, pixels, result, local, selection, send, retry };
}

test('Remove then recolor then Keep restores the pre-color pixels in the full source and cutout', async t => {
  const { apply, color, turn, result, pixels, selection, send, dir } = await colorSession(t, true);
  const i = 30 * 40 + 20;
  const sample = (bytes: Buffer, index: number) => [...bytes.subarray(index * 4, index * 4 + 4)];
  const mark = async (mode: 'remove' | 'keep', variant: { sourceId: string; maskId?: string | undefined }) => {
    const job = await send('/refinements', { sourceId: variant.sourceId, maskId: variant.maskId,
      requestId: randomUUID(), payload: { kind: 'refine', ...selection(), change: {
        kind: 'mask', marks: [{ mode, radius: 1, points: [{ x: 26, y: 114 }] }],
      } } });
    const alpha = Buffer.alloc(40 * 80, 255);
    if (mode === 'remove') alpha[i] = 0;
    await turn(await sharp(alpha, { raw: { width: 40, height: 80, channels: 1 } }).png().toBuffer());
    return result(job.id);
  };
  const blue = await color('blue');
  await apply(blue);
  const removed = await mark('remove', blue.artwork.variant);
  await apply(removed);
  const red = await color('red');
  await apply(red);
  const kept = await mark('keep', red.artwork.variant);
  const original = [128, 128, 128, 255];
  const source = await pixels(red.artwork.variant.sourceId);
  const cutout = await pixels(kept.artwork.variant.id);
  assert.deepEqual(sample(source, 114 * 320 + 26), original);
  assert.deepEqual(sample(await pixels(red.artwork.variant.id), i), [128, 128, 128, 0]);
  assert.deepEqual(sample(cutout, i), original);
  assert.deepEqual(sample(cutout, i + 1), [255, 0, 0, 255]);
  assert.deepEqual(sample(await pixels(blue.artwork.variant.sourceId), 114 * 320 + 26), [0, 0, 255, 255]);
  await backupPoint(dir, memoryStore());
});

for (const path of ['original extraction', 'original mask', 'extract flagged red']) {
  test('a retry keeps the manual pivot of a related green prop for ' + path, async t => {
    const { edit, apply, color, expand, flag, retry, result, turn, db, scope, dir } = await colorSession(t);
    const build = flag('left');
    const old = path === 'original mask' ? await expand() : await color('red');
    if (path === 'original extraction') await expand();
    const green = await color('green');
    await apply(green);
    const pivot = { x: 13, y: 61 };
    await edit({ type: 'SetPivot', variantId: green.artwork.variant.id, pivot });
    const job = path === 'original extraction' ? (await build()).json()
      : await retry(old.jobId, path === 'original mask' ? {} : { strategy: 'extract' });
    await turn(await white(path === 'original mask' ? 44 : 40, 80));
    const item = await result(job.id);
    const mapped = path === 'original extraction' ? { x: 9, y: 61 } : pivot;
    assert.deepEqual(item.pivot, mapped);
    await apply(item);
    const scene = BuiltScene.parse(db.read(tx => openScene(tx, scope).scene));
    const sprite = drawScene(scene).sprites.find(s => s.elementId === 'left-art')!;
    assert.deepEqual(transformPoint(sprite.transform, mapped), scene.layouts.landscape.placements.left!.position);
    await backupPoint(dir, memoryStore());
  });
}

test('a 1900 extraction retry follows its saved report across an unrelated live design', async t => {
  const { apply, color, submit, flag, db, scope, turn, result, dir, get } = await colorSession(t);
  const build = flag('left');
  const design = await submit('Add a wide pedestal');
  await turn(await designPng());
  const generated = await result(design.id);
  await apply(generated);
  const job = (await build()).json();
  await turn(await white(40, 80));
  const id = (await get('/jobs/' + job.id)).json().result.variantId;
  // The 1900 writer recorded the live variant as input, despite extracting
  // from the original report's source. Simulate both its spec and output.
  db.write(tx => {
    tx.run("UPDATE refinements SET spec=json_remove(spec,'$.prior') WHERE job=?", job.id);
    tx.run('UPDATE worker_jobs SET refinement_version=1900 WHERE id=?', job.id);
    const live = generated.artwork.variant;
    tx.run(`UPDATE artwork_variants SET record=json_set(record,'$.settings.inputVariantId',?,
      '$.references',json_array(?,'painting',?)) WHERE id=?`, live.id, live.id, live.maskId!, id);
  });
  await backupPoint(dir, memoryStore());
  const legacy = await result(job.id);
  assert.deepEqual(legacy.pivot, legacy.artwork.variant.pivot);
  await apply(legacy);
  const painted = await color('red');
  const frozenColor = db.read(tx => frozen(tx, scope.projectId, painted.jobId)).color;
  assert.equal(frozenColor?.toneSourceId, 'painting');
  await apply(painted);
  const store = memoryStore();
  const point = await backupPoint(dir, store);
  const destination = join(dir, 'legacy-color');
  await mkdir(destination);
  await restorePoint(point, destination, store);
  const restored = openDatabase(join(destination, 'scenaria.sqlite'));
  try {
    restored.read(tx => {
      assert.deepEqual(candidate(tx, scope, id).artwork, legacy.artwork);
      assert.deepEqual(candidate(tx, scope, painted.artwork.variant.id).artwork, painted.artwork);
    });
  } finally { restored.close(); }
  db.write(tx => tx.run(`UPDATE artwork_variants SET record=json_set(record,'$.settings.inputVariantId',
    'right-1') WHERE id=?`, id));
  await assert.rejects(backupPoint(dir, memoryStore()), /refinement/i);
  assert.equal((await get('/candidates/' + id)).statusCode, 404);
});

for (const gray of [true, false]) {
  test('blue then red matches direct red on ' + (gray ? 'gray 128' : 'shaded artwork'), async t => {
    const { apply, color, pixels } = await colorSession(t, gray);
    const direct = await pixels((await color('red')).artwork.variant.id);
    await apply(await color('blue'));
    const chained = await pixels((await color('red')).artwork.variant.id);
    const i = 4 * (40 * 30 + 20);
    if (gray) assert.deepEqual([...chained.subarray(i, i + 4)], [255, 0, 0, 255]);
    assert.ok(chained.equals(direct));
  });
}

test('a Keep expansion and another color use pre-color tones with current coverage through recovery', async t => {
  const { apply, color, expand, submit, db, scope, dir, local, pixels } = await colorSession(t, true);
  await apply(await color('cobalt blue'));
  await expand();
  const job = await submit('Make this cobalt blue');
  const store = memoryStore();
  const pending = await backupPoint(dir, store);
  const spec = db.read(tx => frozen(tx, scope.projectId, job.id));
  assert.equal(spec.color?.toneSourceId, 'painting');
  db.write(tx => tx.run(`UPDATE refinements SET spec=json_set(spec,'$.color.toneSourceId',
    spec ->> '$.operation.sourceId') WHERE job=?`, job.id));
  await assert.rejects(backupPoint(dir, memoryStore()), /refinement/i);
  db.write(tx => tx.run('UPDATE refinements SET spec=? WHERE job=?', JSON.stringify(spec), job.id));
  const item = await local(job.id);
  const rgba = await pixels(item.artwork.variant.id);
  const sample = (x: number) => [...rgba.subarray(4 * (44 * 30 + x), 4 * (44 * 30 + x + 1))];
  assert.deepEqual(sample(24), sample(1));
  assert.deepEqual(sample(24), [0, 71, 171, 255]);
  assert.ok(item.artwork.references.includes('painting'));
  const destination = join(dir, 'pending');
  await mkdir(destination);
  await restorePoint(pending, destination, store);
  const restored = openDatabase(join(destination, 'scenaria.sqlite'));
  try {
    restored.write(tx => controlJob(tx, scope.projectId, job.id, { kind: 'resume' }));
    await runTurn(restored, undefined, refinementHandler(restored, join(destination, 'art')));
    const restoredId = restored.read(tx => tx.get('SELECT candidate FROM refinements WHERE job=?', job.id))!.candidate;
    const file = await artworkStore(restored, join(destination, 'art')).read(scope.projectId, String(restoredId));
    assert.deepEqual(await sharp(file.bytes).raw().toBuffer(), rgba);
    await backupPoint(destination, memoryStore());
  } finally { restored.close(); }
  db.write(tx => tx.run(`UPDATE artwork_variants SET record=json_set(record,'$.settings.color.toneSourceId',
    record ->> '$.variant.sourceId') WHERE id=?`, item.artwork.variant.id));
  await assert.rejects(backupPoint(dir, memoryStore()), /refinement/i);
});

for (const related of [true, false]) {
  test('saved color retry ' + (related ? 'maps a pivot across crops' : 'ignores a generated pivot'), async t => {
    const { edit, color, apply, expand, submit, result, turn, scope, db, retry, local, dir } = await colorSession(t);
    const pivot = { x: 13, y: 61 };
    await edit({ type: 'SetPivot', variantId: 'left-1', pivot });
    const old = await color('red');
    if (related) await expand();
    else {
      const design = await submit('Add a wide pedestal');
      await turn(await designPng());
      const generated = await result(design.id);
      await apply(generated);
      await edit({ type: 'SetPivot', variantId: generated.artwork.variant.id, pivot });
      const fresh = await color('green');
      assert.ok(fresh.artwork.references.includes(generated.artwork.variant.sourceId));
      assert.ok(!fresh.artwork.references.includes('painting'));
    }
    const item = await local((await retry(old.jobId)).id);
    assert.deepEqual(item.pivot, related ? pivot : old.artwork.variant.pivot);
    await apply(item);
    const saved = BuiltScene.parse(db.read(tx => openScene(tx, scope).scene));
    const sprite = drawScene(saved).sprites.find(s => s.elementId === 'left-art')!;
    assert.deepEqual(transformPoint(sprite.transform, item.pivot), saved.layouts.landscape.placements.left!.position);
    await backupPoint(dir, memoryStore());
  });
}

test('whole-prop color runs offline, preserves registration and lighting, and survives locked Apply and restore', async t => {
  const { post, get, db, artworkRoot, scope, first, target, dir } = await fixture(t);
  const prompt = '  Recolor the entire left lantern cobalt blue.  ';
  const request = { requestId: 'color', payload: { kind: 'refine', ...target, change: { kind: 'prompt', prompt } } };
  const job = (await post('/refinements', request)).json();
  const workflow = { id: 'guided-color', version: 'v1' };
  const details = (await get('/refinements/' + job.id)).json();
  assert.deepEqual(details.workflow, workflow);
  assert.equal(details.canUpgrade, false);
  assert.equal((await post('/refinements', request)).json().id, job.id);
  await backupPoint(dir, memoryStore());
  await runTurn(db, undefined, refinementHandler(db, artworkRoot));
  const result = (await get('/jobs/' + job.id)).json();
  assert.equal(result.state, 'completed');
  const candidateId = result.result.variantId;
  const original = first.variants.find(v => v.id === target.variantId)!;
  const pixels = async (id: string) => sharp((await get('/files/' + id)).rawPayload).ensureAlpha().raw().toBuffer();
  const { artwork } = (await get('/candidates/' + candidateId)).json();
  assert.deepEqual(artwork.workflow, workflow);
  assert.equal(artwork.provider, 'local');
  assert.equal(artwork.model, 'none');
  assert.equal(artwork.prompt, prompt);
  assert.equal(artwork.settings.seed, undefined);
  assert.equal(artwork.settings.color.hex, '#0047ab');
  assert.notEqual(artwork.variant.sourceId, original.sourceId);
  assert.deepEqual(artwork.variant, { ...original, id: candidateId, sourceId: artwork.variant.sourceId });
  const before = await pixels(original.id);
  const colored = await pixels(candidateId);
  const source = await pixels(original.sourceId);
  const next = await pixels(artwork.variant.sourceId);
  const expected = Buffer.from(source);
  for (let i = 0; i < before.length; i += 4) {
    assert.equal(colored[i + 3], before[i + 3]);
    if (!before[i + 3]) assert.deepEqual(colored.subarray(i, i + 4), before.subarray(i, i + 4));
    else {
      assert.ok(colored[i + 2]! > colored[i]!);
      const x = (i / 4) % 40 + 6, y = Math.floor(i / 160) + 84;
      expected.set(colored.subarray(i, i + 3), 4 * (320 * y + x));
    }
  }
  assert.deepEqual(next, expected);
  assert.deepEqual(await pixels(original.id), before);
  let scene = first;
  const edit = async (edit: Edit) => {
    const response = await post('/scene/commands', { command: { commandId: randomUUID(), target: 'left',
      edit, expectedRevision: scene.revisionId } });
    assert.equal(response.statusCode, 201, response.body);
    scene = BuiltScene.parse(response.json().scene);
  };
  await edit({ type: 'SetPivot', variantId: original.id, pivot: { x: 12, y: 59 } });
  await edit({ type: 'SetLock', lock: 'artwork' });
  const review = (await get('/candidates/' + candidateId)).json();
  assert.deepEqual(review.pivot, { x: 12, y: 59 });
  const selection = { ...target, candidateId, revisionId: scene.revisionId, requestId: 'apply-color' };
  const lock = await post('/candidates/apply', selection);
  assert.equal(lock.statusCode, 409);
  const applied = await post('/candidates/apply', { ...selection, confirmation: lock.json().confirmation });
  assert.equal(applied.statusCode, 201, applied.body);
  const final = BuiltScene.parse(applied.json().scene);
  assert.deepEqual(drawScene(final).sprites, drawScene(scene).sprites.map(s =>
    s.imageId === original.id ? { ...s, imageId: candidateId } : s));
  const store = memoryStore();
  const point = await backupPoint(dir, store);
  const destination = join(dir, 'color-restore');
  await mkdir(destination);
  await restorePoint(point, destination, store);
  const restored = openDatabase(join(destination, 'scenaria.sqlite'));
  try {
    restored.read(tx => {
      assert.deepEqual(openScene(tx, scope).scene, final);
      assert.deepEqual(candidate(tx, scope, candidateId).artwork, artwork);
      assert.ok(chatHistory(tx, scope.projectId).entries.some(e => e.message.kind === 'prompt' && e.message.prompt === prompt));
    });
  } finally { restored.close(); }
  db.write(tx => tx.run("UPDATE artwork_variants SET record=json_set(record,'$.settings.color.hex','#aaaaaa') WHERE id=?",
    candidateId));
  await assert.rejects(backupPoint(dir, memoryStore()), /refinement/i);
});

test('offline generation waits while local color runs, and a part-specific request reaches the provider', async t => {
  const { post, get, db, artworkRoot, target, turn, dir } = await fixture(t);
  const submit = async (prompt: string) => (await post('/refinements', {
    requestId: randomUUID(), payload: { kind: 'refine', ...target, change: { kind: 'prompt', prompt } },
  })).json().id;
  const prompt = 'Make the lantern handle red';
  const handle = await submit(prompt);
  const color = await submit('Make this red');
  const handler = refinementHandler(db, artworkRoot);
  await runTurn(db, undefined, handler, { now: () => 1000 });
  await runTurn(db, undefined, handler, { now: () => 1001 });
  const waiting = (await get('/refinements/' + handle)).json();
  assert.equal(waiting.job.state, 'waiting');
  assert.deepEqual(waiting.workflow, selectLayerWorkflow('regenerate'));
  assert.equal((await get('/jobs/' + color)).json().state, 'completed');
  const png = await designPng();
  const provider = await turn(png);
  assert.equal((await provider.submitted).prompt['2']!.inputs.text, designPrompt(prompt));
  const result = (await get('/jobs/' + handle)).json().result;
  const generated = (await get('/candidates/' + result.variantId)).json().artwork;
  assert.equal(generated.provider, 'comfyui');
  assert.notEqual(generated.variant.maskId, 'left-cutout');

  // Same text submitted before the color workflow existed must remain generated.
  for (const version of ['v1', 'v2']) {
    const historical = await submit('Make this red');
    db.write(tx => tx.run(`UPDATE refinements SET spec=json_set(json_remove(spec,'$.color'),
      '$.workflow.id','flux-variant','$.workflow.version',?) WHERE job=?`, version, historical));
    await backupPoint(dir, memoryStore());
    const server = await turn(await designPng(256, 512));
    assert.equal((await server.submitted).prompt['2']!.inputs.text, 'Make this red');
    const old = (await get('/refinements/' + historical)).json();
    assert.equal(old.job.state, 'completed');
    assert.deepEqual(old.workflow, { id: 'flux-variant', version });
  }
  await backupPoint(dir, memoryStore());
});

async function legacyDesign(t: TestContext, version: 'v1' | 'v2') {
  const session = await colorSession(t);
  const { db, scope, turn, result, flag, submit } = session;
  const saved = (id: string) => db.read(tx => frozen(tx, scope.projectId, id));
  const pin = (id: string) => db.write(tx => tx.run(`UPDATE refinements SET spec=json_set(
    json_remove(spec,'$.designInput'),'$.workflow.version',?) WHERE job=?`, version, id));
  const job = version === 'v1' ? (await flag('left')({ strategy: 'regenerate' })).json()
    : await submit('Add a metal handle');
  if (version === 'v2') pin(job.id);
  assert.equal(saved(job.id).workflow.version, version);
  const png = await white(256, 512);
  await turn(png);
  const original = await result(job.id);
  return { ...session, saved, pin, original, png };
}

for (const version of ['v1', 'v2'] as const) {
  test('new design after applying ' + version + ' uses selected coverage while historical requests stay pinned', async t => {
    const { apply, submit, dir, saved, original, pin, scope, turn, result, png } = await legacyDesign(t, version);
    await apply(original);
    const older = await submit('Add a wooden grip');
    pin(older.id); // The previous writer inherited the selected artwork's graph.
    await turn(png);
    assert.equal((await result(older.id)).artwork.workflow.version, version);
    const fresh = await submit('Add two wheels');
    assert.equal(saved(fresh.id).workflow.version, 'v4');
    assert.deepEqual(saved(fresh.id).designInput, original.artwork.variant);
    await turn(await designPng());
    const generated = await result(fresh.id);
    assert.equal(generated.artwork.settings.designVariantId, original.artwork.variant.id);
    await checkRestoredDesign(dir, scope.projectId, saved, [original.jobId, older.id, fresh.id]);
  });

  test('explicit upgrade through repeated ' + version + ' generations recovers the original mask', async t => {
    const { retry, turn, png, saved, get, result, db, dir, scope, original, first } = await legacyDesign(t, version);
    const repeat = await retry(original.jobId);
    assert.equal(saved(repeat.id).workflow.version, version);
    await turn(png);
    const repeated = await result(repeat.id);
    const blocked = await retry(repeated.jobId);
    db.write(tx => {
      const now = Date.now();
      settle(tx, claimNext(tx, now)!, { kind: 'blocked', reason: 'missing_dependency' },
        { canPublish: () => false, publish: () => undefined }, now);
    });
    const details = async () => (await get('/refinements/' + blocked.id)).json();
    assert.equal((await details()).canUpgrade, true);
    const upgrade = await retry(repeated.jobId, { workflow: 'latest', upgradeOf: blocked.id });
    assert.equal(saved(upgrade.id).workflow.version, 'v4');
    assert.deepEqual(saved(upgrade.id).operation, saved(original.jobId).operation);
    assert.deepEqual(saved(upgrade.id).designInput, first.variants.find(v => v.id === 'left-1'));
    assert.equal((await details()).upgradedBy, upgrade.id);
    await turn(await designPng());
    assert.equal((await result(upgrade.id)).artwork.settings.designVariantId, 'left-1');
    await checkRestoredDesign(dir, scope.projectId, saved, [blocked.id, upgrade.id]);
  });
}

for (const selection of ['unrelated design', 'same crop with another mask']) {
  test('upgrading a 1900 design repeat uses the report after selecting ' + selection, async t => {
    const { original, submit, flag, apply, turn, retry, png, db, result, dir, scope, saved, get } =
      await legacyDesign(t, 'v2');
    const source = saved(original.jobId).parent;
    const different = selection === 'unrelated design';
    const other = different ? await submit('Add a wooden base') : (await flag('left')()).json();
    await turn(different ? await designPng() : await white(40, 80));
    const selected = await result(other.id);
    await apply(selected);
    const live = selected.artwork.variant;
    assert.equal(live.sourceId === source.sourceId, !different);
    assert.deepEqual(live.crop, source.crop);
    assert.notEqual(live.maskId, source.maskId);
    const repeat = await retry(original.jobId);
    await turn(png);
    const repeated = await result(repeat.id);
    // The 1900 worker named the live selection in both evidence fields.
    // Only the request points at the job that supplied the design.
    db.write(tx => {
      tx.run("UPDATE refinements SET spec=json_remove(spec,'$.prior') WHERE job=?", repeat.id);
      tx.run('UPDATE worker_jobs SET refinement_version=1900 WHERE id=?', repeat.id);
      tx.run(`UPDATE artwork_variants SET record=json_set(record,'$.settings.inputVariantId',?,
        '$.references',json_array(?,?,?)) WHERE id=?`,
      live.id, live.id, source.sourceId, live.maskId!, repeated.artwork.variant.id);
    });
    await backupPoint(dir, memoryStore());
    const latest = await retry(repeat.id, { workflow: 'latest' });
    assert.equal(saved(latest.id).workflow.version, 'v4');
    assert.deepEqual(saved(latest.id).designInput, source);
    await turn(await designPng());
    const candidate = await result(latest.id);
    assert.equal(candidate.artwork.settings.designVariantId, source.id);
    await checkRestoredDesign(dir, scope.projectId, saved, [repeat.id, latest.id]);
    db.write(tx => tx.run("UPDATE refinements SET request=json_set(request,'$.jobId',?) WHERE job=?",
      other.id, repeat.id));
    assert.equal((await get('/refinements/' + latest.id)).statusCode, 404);
    await assert.rejects(backupPoint(dir, memoryStore()), /refinement/i);
    // Rewriting both payloads still cannot move the original issue.
    db.write(tx => tx.run("UPDATE worker_jobs SET job=json_set(job,'$.payload.jobId',?) WHERE id=?",
      other.id, repeat.id));
    assert.equal((await get('/refinements/' + latest.id)).statusCode, 404);
  });
}

test('design upgrades stop at unrelated operations and reject cyclic, missing or cross-asset input links', async t => {
  const { original, turn, retry, png, db, result, get } = await legacyDesign(t, 'v2');
  const repeat = await retry(original.jobId);
  await turn(png);
  const repeated = await result(repeat.id);
  const job = await retry(repeated.jobId);
  const details = () => get('/refinements/' + job.id);
  const replace = (record: typeof original.artwork) => db.write(tx => tx.run(
    'UPDATE artwork_variants SET record=? WHERE id=?', JSON.stringify(record), original.artwork.variant.id));
  db.write(tx => tx.run(`UPDATE artwork_variants SET record=json_set(record,
    '$.settings.operation.prompt','A different operation') WHERE id=?`, original.artwork.variant.id));
  assert.equal((await details()).json().canUpgrade, false);
  for (const id of [repeated.artwork.variant.id, 'right-1', 'missing-input']) {
    const invalid = structuredClone(original.artwork);
    invalid.settings.inputVariantId = id;
    invalid.references.push(id);
    replace(invalid);
    assert.equal((await details()).statusCode, 404, id);
  }
  replace(original.artwork);
  db.write(tx => tx.run("DELETE FROM artwork_variants WHERE id='left-1'"));
  assert.equal((await details()).statusCode, 404);
});

async function checkRestoredDesign(dir: string, project: string, saved: (id: string) => ReturnType<typeof frozen>,
  ids: string[], published?: Artwork) {
  const store = memoryStore();
  const point = await backupPoint(dir, store);
  const destination = join(dir, 'design');
  await mkdir(destination);
  await restorePoint(point, destination, store);
  const restored = openDatabase(join(destination, 'scenaria.sqlite'));
  try {
    for (const id of ids) assert.deepEqual(restored.read(tx => frozen(tx, project, id)), saved(id));
    if (published) {
      const { id } = published.variant;
      assert.deepEqual(restored.read(tx => getArtwork(tx, project, id)), published);
      const file = await artworkStore(restored, join(destination, 'art')).read(project, id);
      const cutout = await sharp(file.bytes).ensureAlpha().raw().toBuffer();
      const foot = 4 * (78 * 40 + 20);
      assert.deepEqual([...cutout.subarray(foot, foot + 4)], [218, 211, 192, 255]);
    }
  } finally { restored.close(); }
}

test('generated design pins selected coverage across Apply, retry and recovery', async t => {
  const { db, scope, dir, color, apply, submit, result, retry, turn } = await colorSession(t);
  const blue = await color('blue');
  await apply(blue);
  const input = blue.artwork.variant;
  const prompt = steppedBasePrompt;
  const job = await submit(prompt);
  const saved = (id: string) => db.read(tx => frozen(tx, scope.projectId, id));
  assert.deepEqual(saved(job.id).designInput, input);
  const changeMask = (id: string) => db.write(tx => tx.run(
    "UPDATE refinements SET spec=json_set(spec,'$.designInput.maskId',?) WHERE job=?", id, job.id));
  changeMask('right-cutout');
  await assert.rejects(backupPoint(dir, memoryStore()), /refinement/i);
  changeMask(input.maskId!);
  const png = await sharp(steppedBasePixels(384, 768), { raw: { width: 384, height: 768, channels: 4 } }).png().toBuffer();
  const server = await turn(png);
  const item = await result(job.id);
  const { artwork } = item;
  assert.equal(server.requests.filter(url => url.pathname === '/prompt').length, 1);
  assert.deepEqual(artwork.workflow, { id: 'flux-variant', version: 'v4' });
  assert.equal(artwork.prompt, prompt);
  assert.equal(artwork.settings.designVariantId, input.id);
  assert.deepEqual(artwork.settings.render, { width: 384, height: 768 });
  const settings = artwork.settings.settings;
  assert.ok(settings && typeof settings === 'object' && !Array.isArray(settings));
  assert.ok(typeof settings.restoredSupportPixels === 'number' && settings.restoredSupportPixels > 0);
  assert.ok(artwork.references.includes(input.id) && artwork.references.includes(input.maskId!));
  await apply(item);
  const repeat = await retry(job.id);
  assert.deepEqual(saved(repeat.id).designInput, input);
  assert.deepEqual(saved(repeat.id).workflow, artwork.workflow);
  await checkRestoredDesign(dir, scope.projectId, saved, [job.id, repeat.id], artwork);
  const again = await turn(png);
  await result(repeat.id);
  assert.deepEqual(await again.uploads[0]!.arrayBuffer(), await server.uploads[0]!.arrayBuffer());
  await backupPoint(dir, memoryStore());
  db.write(tx => tx.run(`UPDATE artwork_variants SET record=json_set(record,
    '$.settings.settings.referenceMaskId','right-cutout') WHERE id=?`, artwork.variant.id));
  await assert.rejects(backupPoint(dir, memoryStore()), /refinement/i);
});

test('a retired color workflow blocks until an explicit same-workflow upgrade', async t => {
  const { db, post, get, artworkRoot, target, dir } = await fixture(t);
  db.write(tx => tx.run(`UPDATE artwork_variants SET record=json_set(record,
    '$.workflow.id','guided-color','$.workflow.version','retired') WHERE id=?`, target.variantId));
  const payload = { kind: 'refine', ...target, change: { kind: 'prompt', prompt: 'Paint it red' } };
  const job = (await post('/refinements', { requestId: 'old', payload })).json();
  const handler = refinementHandler(db, artworkRoot);
  await runTurn(db, undefined, handler);
  const old = (await get('/refinements/' + job.id)).json();
  assert.equal(old.blockedReason, 'unknown_workflow');
  assert.equal(old.canUpgrade, true);
  const next = await post('/refinements', { requestId: 'new', payload, workflow: 'latest', upgradeOf: job.id });
  assert.equal(next.statusCode, 201, next.body);
  await runTurn(db, undefined, handler);
  const updated = (await get('/refinements/' + next.json().id)).json();
  assert.deepEqual(updated.workflow, { id: 'guided-color', version: 'v1' });
  assert.equal(updated.job.state, 'completed');
  await backupPoint(dir, memoryStore());
});

test('color rejects a mismatched mask or damaged lighting before publishing anything', async t => {
  const { db, post, get, artworkRoot, scope, target, first } = await fixture(t);
  const variant = first.variants.find(v => v.id === target.variantId)!;
  const handler = refinementHandler(db, artworkRoot);
  for (const id of [variant.maskId!, variant.effects!.shadow]) {
    const job = (await post('/refinements', { requestId: randomUUID(), payload: {
      kind: 'refine', ...target, change: { kind: 'prompt', prompt: 'Paint it red' },
    } })).json();
    const row = db.read(tx => tx.get('SELECT batch,slot,sha256 FROM artwork_files WHERE project=? AND id=?',
      scope.projectId, id))!;
    const path = join(artworkRoot, String(row.batch), String(row.slot));
    const bytes = await readFile(path);
    if (id === variant.maskId) {
      const { createHash } = await import('node:crypto');
      const mask = await white(40, 80);
      await writeFile(path, mask);
      db.write(tx => tx.run('UPDATE artwork_files SET sha256=? WHERE id=?', createHash('sha256').update(mask).digest('hex'), id));
    } else await writeFile(path, 'bad pixels');
    await runTurn(db, undefined, handler);
    const details = (await get('/refinements/' + job.id)).json();
    assert.equal(details.blockedReason, 'invalid_artwork');
    assert.equal(details.job.result, null);
    await writeFile(path, bytes);
    db.write(tx => tx.run('UPDATE artwork_files SET sha256=? WHERE id=?', row.sha256!, id));
  }
});

test('color after a mask correction pins that exact cutout on repeat and permits explicit generation', async t => {
  const { post, get, db, dir, mask, artworkRoot, scope, target, turn } = await fixture(t);
  const edge = (await post('/refinements', mask)).json();
  await turn(await white(44, 80));
  const corrected = (await get('/jobs/' + edge.id)).json().result.variantId;
  const applied = await post('/candidates/apply', { ...target, candidateId: corrected, requestId: 'accept-edge' });
  const scene = BuiltScene.parse(applied.json().scene);
  const variant = scene.variants.find(v => v.id === corrected)!;
  const local = (await post('/refinements', { requestId: 'ruby', payload: {
    kind: 'refine', ...target, variantId: corrected, revisionId: scene.revisionId,
    change: { kind: 'prompt', prompt: 'Make this red' },
  } })).json();
  const handler = refinementHandler(db, artworkRoot);
  await runTurn(db, undefined, handler);
  const first = (await get('/jobs/' + local.id)).json().result.variantId;
  const { artwork } = (await get('/candidates/' + first)).json();
  assert.equal(artwork.settings.color.variantId, corrected);
  assert.equal(artwork.settings.lighting, 'silhouette-v1');
  assert.equal(artwork.variant.maskId, variant.maskId);
  assert.deepEqual(artwork.variant.crop, variant.crop);
  const issue = db.read(tx => chatHistory(tx, scope.projectId).entries.find(e =>
    e.jobId === local.id && e.message.kind === 'issue'))?.message;
  assert.ok(issue?.kind === 'issue');
  const retry = async (options: object) => (await post('/jobs/' + local.id + '/control', {
    kind: 'retryElement', elementId: 'left', issueId: issue.issueId, requestId: randomUUID(), ...options,
  })).json().id;
  const repeat = await retry({});
  await backupPoint(dir, memoryStore());
  await runTurn(db, undefined, handler);
  const repeated = (await get('/jobs/' + repeat)).json().result.variantId;
  assert.deepEqual((await get('/files/' + repeated)).rawPayload, (await get('/files/' + first)).rawPayload);
  const redesign = await retry({ strategy: 'regenerate', workflow: 'latest' });
  const saved = db.read(tx => frozen(tx, scope.projectId, redesign));
  assert.deepEqual(saved.workflow, selectLayerWorkflow('regenerate'));
  assert.equal(saved.color, undefined);
  assert.ok(saved.operation.kind === 'regenerate' && saved.operation.sourceId === artwork.variant.sourceId);
  await backupPoint(dir, memoryStore());
});

test('preservation retries keep full color unless upgraded, while an artist redesign uses the latest graph', async t => {
  const { flag, dir, db, scope, post, target } = await fixture(t);
  const spec = (id: string) => db.read(tx => frozen(tx, scope.projectId, id));
  const defaults: string[] = [];
  const reports = ['frame', 'left'].map(id => ({ role: id, retry: flag(id), latest: flag(id) }));
  for (const { role, retry, latest } of reports) {
    const id = (await retry({ strategy: 'regenerate' })).json().id;
    defaults.push(id);
    assert.deepEqual(spec(id).workflow, { id: 'flux-variant', version: 'v1' });
    const upgrade = (await latest({ strategy: 'regenerate', workflow: 'latest' })).json();
    assert.deepEqual(spec(upgrade.id).workflow, { id: 'flux-variant', version: role === 'frame' ? 'v2' : 'v4' });
    assert.deepEqual(spec(upgrade.id).operation, spec(id).operation);
  }
  const artist = await post('/refinements', { requestId: 'redesign', payload: {
    kind: 'refine', ...target, change: { kind: 'prompt', prompt: 'Make a blue glass orb' },
  } });
  assert.deepEqual(spec(artist.json().id).workflow, { id: 'flux-variant', version: 'v4' });
  await backupPoint(dir, memoryStore());
  // A previously queued preservation retry may have frozen v2 before the default changed.
  for (const id of defaults) {
    db.write(tx => tx.run("UPDATE refinements SET spec=json_set(spec,'$.workflow.version','v2') WHERE job=?", id));
  }
  await backupPoint(dir, memoryStore());
  for (const id of defaults) assert.equal(spec(id).workflow.version, 'v2');
});

test('recovery checks the frozen request, revision, input files and candidate against its job', async t => {
  const { dir, db, mask, post, turn, flag } = await fixture(t);
  const retry = flag('left');
  const job = (await post('/refinements', mask)).json();
  const damage = async (id: string, changes: string) => {
    const row = db.write(tx => tx.get('DELETE FROM refinements WHERE job=? RETURNING *', id))!;
    const restore = () => db.write(tx => tx.run(
      'INSERT INTO refinements(job,project,request,spec,candidate,original) VALUES(?,?,?,?,?,?)',
      id, row.project!, row.request!, row.spec!, row.candidate!, row.original!));
    if (changes) {
      restore();
      db.write(tx => tx.run('UPDATE refinements SET ' + changes + ' WHERE job=?', id));
    }
    try {
      await assert.rejects(backupPoint(dir, memoryStore()), /refinement/i, changes || 'missing spec');
    } finally {
      db.write(tx => tx.run('DELETE FROM refinements WHERE job=?', id));
      restore();
    }
  };
  for (const changes of ['', "spec='{}'", "spec=json_set(spec,'$.elementId','right')",
    "spec=json_set(spec,'$.operation.maskId','gone','$.parent.maskId','gone')",
    "spec=json_set(spec,'$.revisionId','gone')", "request=json_set(request,'$.requestId','other')",
    "spec=json_set(spec,'$.operation.marks[0].radius',3)"]) await damage(job.id, changes);
  await damage(job.id, "spec=json_set(spec,'$.workflow.version','gone')");
  await backupPoint(dir, memoryStore());
  await turn(await white(44, 80));
  await damage(job.id, "candidate='left-1'");
  await damage(job.id, 'original=NULL');
  const next = (await retry({ strategy: 'extract' })).json();
  await damage(next.id, '');
  await damage(next.id, "request=json_set(request,'$.strategy','regenerate')");
  await damage(next.id, "spec=json_set(spec,'$.operation.sourceId','gone')");
  await backupPoint(dir, memoryStore());
});

test('recovery verifies both candidate lineage IDs against the frozen inputs', async t => {
  const { dir, db, post, mask, turn, get } = await fixture(t);
  const job = (await post('/refinements', mask)).json();
  await turn(await white(44, 80));
  const candidateId = (await get('/jobs/' + job.id)).json().result.variantId;
  const original = db.read(tx => tx.get('SELECT record FROM artwork_variants WHERE id=?', candidateId))!.record!;
  for (const field of ['inputVariantId', 'maskVariantId', 'reportedVariantId']) {
    db.write(tx => tx.run('UPDATE artwork_variants SET record=json_set(?,?,?) WHERE id=?',
      original, '$.settings.' + field, 'gone', candidateId));
    await assert.rejects(backupPoint(dir, memoryStore()), /refinement/i);
  }
});

test('the 1900 writer can chain two correction retries and recover both reports', async t => {
  const { dir, db, scope, mask, post, turn, first } = await fixture(t);
  const { projectId } = scope;
  let jobId = (await post('/refinements', mask)).json().id;
  const matte = await white(44, 80);
  await turn(matte);
  const reports: string[] = [];
  for (let i = 0; i < 2; i++) {
    jobId = db.write(tx => {
      const message = chatHistory(tx, projectId).entries.find(e =>
        e.jobId === jobId && e.message.kind === 'issue')?.message;
      assert.ok(message?.kind === 'issue');
      const request = RetryElement.parse({ kind: 'retryElement', jobId, issueId: message.issueId, elementId: 'left' });
      const retry = submitJob(tx, projectId, randomUUID(), request);
      const id = String(tx.get('SELECT candidate FROM refinements WHERE job=?', jobId)!.candidate);
      reports.push(id);
      const { settings, workflow } = getArtwork(tx, projectId, id);
      // The still-running 1900 API uses inputVariantId as the mask input.
      const prior = getArtwork(tx, projectId, String(settings.inputVariantId)).variant;
      const spec = { role: 'prop', elementId: 'left', revisionId: first.revisionId, grid: first.grid,
        parent: first.variants.find(v => v.id === 'left-1'), prior, operation: settings.operation, workflow };
      tx.run('INSERT INTO refinements(project,job,request,spec) VALUES(?,?,?,?)',
        projectId, retry.id, JSON.stringify(request), JSON.stringify(spec));
      return retry.id;
    });
    await turn(matte);
    await backupPoint(dir, memoryStore());
    assert.equal(db.read(tx => getJob(tx, projectId, jobId))?.state, 'completed');
  }
  const store = memoryStore();
  const point = await backupPoint(dir, store);
  const destination = join(dir, 'retry-chain');
  await mkdir(destination);
  await restorePoint(point, destination, store);
  const restored = openDatabase(join(destination, 'scenaria.sqlite'));
  try {
    restored.read(tx => {
      const last = String(tx.get('SELECT candidate FROM refinements WHERE job=?', jobId)!.candidate);
      const chain = [...reports, last];
      for (const [i, id] of chain.entries()) {
        const { settings } = getArtwork(tx, projectId, id);
        assert.equal(settings.inputVariantId, 'left-1');
        assert.equal(settings.reportedVariantId, chain[i - 1]);
      }
    });
  } finally { restored.close(); }
});

test('recovery distinguishes legacy jobs from refinements across the 1900 and 1901 upgrades', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'legacy-refine-'));
  const db = openDatabase(join(dir, 'scenaria.sqlite'));
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  db.migrate(appMigrations.filter(m => m.id < 1900));
  const ownerId = db.write(tx => insertAccount(tx, 'artist', 'unused'));
  const { projectId, sceneId } = db.write(tx => createProject(tx, ownerId, {
    name: 'Garden', requestId: 'garden',
  }).project);
  const scope = { ownerId, projectId };
  const { plan, command } = await seedArtwork(db, dir, projectId, sceneId, 'left-2', syntheticImages(), record => {
    const { sourceId, crop } = record.variant;
    record.workflow = selectLayerWorkflow('extract');
    record.settings.operation = { kind: 'extract', sourceId, region: crop.region, dimensions: crop.source };
  });
  const { revisionId } = db.write(tx => initialize(tx, scope, plan, command, 'build')).scene;
  const payload = { kind: 'refine', revisionId, elementId: 'left', variantId: 'left-1',
    change: { kind: 'prompt', prompt: 'A bell' } } as const;
  const build = db.write(tx => submitJob(tx, projectId, 'build', { kind: 'build', approval: plan, references: [] }));
  const claim = db.write(tx => claimNext(tx, Date.now()))!;
  db.write(tx => settle(tx, claim, { kind: 'advance', progress: 1, checkpoint: null }, {
    canPublish: () => true, publish(tx) { publishResult(tx, projectId, build.id, { kind: 'build', revisionId, previews: [] }); },
  }, Date.now()));
  const issueId = db.write(tx => reportIssue(tx, projectId, build.id, { elementId: 'left', text: 'Inspect edge' }));
  const retry = { kind: 'retryElement', jobId: build.id, issueId, elementId: 'left' } as const;
  db.write(tx => {
    for (const job of [submitJob(tx, projectId, 'legacy', payload), submitJob(tx, projectId, 'legacy-retry', retry)]) {
      controlJob(tx, projectId, job.id, { kind: 'pause' });
    }
  });
  await backupPoint(dir, memoryStore());
  db.migrate(appMigrations.filter(m => m.id <= 1900));
  const add = (requestId: string) => db.write(tx => requestRefinement(tx, scope, { requestId, payload }));
  const completed = add('completed');
  const png = await designPng();
  const server = await endpoint(t, png, 'flux1-dev-fp8.safetensors');
  const art = join(dir, 'art');
  await runTurn(db, layerProvider(db, server.origin, refinementResolver(db, art)), refinementHandler(db, art));
  assert.equal(db.read(tx => getJob(tx, projectId, completed.id))?.state, 'completed');
  await backupPoint(dir, memoryStore());
  const output = db.write(tx => tx.get('DELETE FROM refinements WHERE job=? RETURNING *', completed.id))!;
  await assert.rejects(backupPoint(dir, memoryStore()), /refinement/i);
  db.write(tx => tx.run('INSERT INTO refinements(job,project,request,spec,candidate,original) VALUES(?,?,?,?,?,?)',
    completed.id, projectId, output.request!, output.spec!, output.candidate!, output.original!));
  const pending = add('pending');
  const ambiguous = add('unmarked');
  db.write(tx => tx.run('DELETE FROM refinements WHERE job=?', ambiguous.id));
  // A plain job without a row before 1901 is indistinguishable from 'legacy'.
  await backupPoint(dir, memoryStore());
  // Explicit strategies were introduced with specs. An old retry cannot have one.
  db.write(tx => tx.run(`UPDATE worker_jobs SET job=json_set(job,'$.payload.strategy','extract')
    WHERE request='legacy-retry'`));
  await assert.rejects(backupPoint(dir, memoryStore()), /refinement/i);
  db.write(tx => tx.run(`UPDATE worker_jobs SET job=json_remove(job,'$.payload.strategy')
    WHERE request='legacy-retry'`));
  const worker = openDatabase(join(dir, 'scenaria.sqlite'));
  worker.migrate(appMigrations);
  // The already-open 1900 writer does not rerun migrations. Its retries
  // include a prior only for a mask replay, and have no maskInput field.
  const base = command.document.variants.find(v => v.id === 'left-1')!;
  const spec = { revisionId, elementId: 'left', role: 'prop', parent: base, grid: command.document.grid,
    operation: { kind: 'extract', sourceId: base.sourceId, region: base.crop.region, dimensions: base.crop.source },
    workflow: selectLayerWorkflow('extract') };
  const late = db.write(tx => {
    for (const job of tx.all("SELECT id FROM worker_jobs WHERE state IN ('queued','paused')")) {
      controlJob(tx, projectId, String(job.id), { kind: 'cancel' });
    }
    const job = submitJob(tx, projectId, 'late-retry', retry);
    tx.run('INSERT INTO refinements(project,job,request,spec) VALUES(?,?,?,?)',
      projectId, job.id, JSON.stringify(retry), JSON.stringify(spec));
    return job;
  });
  const matte = await endpoint(t, await white(40, 80), 'flux1-dev-fp8.safetensors');
  try {
    await runTurn(worker, layerProvider(worker, matte.origin, refinementResolver(worker, art)), refinementHandler(worker, art));
  } finally { worker.close(); }
  assert.equal(db.read(tx => getJob(tx, projectId, late.id))?.state, 'completed');
  const store = memoryStore();
  const point = await backupPoint(dir, store);
  const destination = join(dir, 'mixed');
  await mkdir(destination);
  await restorePoint(point, destination, store);
  const restored = openDatabase(join(destination, 'scenaria.sqlite'));
  try {
    assert.equal(restored.read(tx => getJob(tx, projectId, late.id))?.state, 'completed');
  } finally { restored.close(); }
  await backupPoint(dir, memoryStore());
  db.write(tx => tx.run('DELETE FROM refinements WHERE job=?', pending.id));
  await assert.rejects(backupPoint(dir, memoryStore()), /refinement/i);
});

test('a saved 1900 correction over budget blocks before probing or retrying', async t => {
  const { db, scope, dir, post, get, mask, artworkRoot } = await fixture(t);
  const job = (await post('/refinements', mask)).json();
  const marks = JSON.stringify([{ mode: 'remove', radius: 36, points: Array(16384).fill({ x: 23, y: 121 }) }]);
  db.write(tx => {
    tx.run(`UPDATE worker_jobs SET refinement_version=1900,
      job=json_set(job,'$.payload.change.marks',json(?)) WHERE id=?`, marks, job.id);
    tx.run(`UPDATE refinements SET spec=json_set(spec,'$.operation.marks',json(?)),
      request=json_set(request,'$.payload.change.marks',json(?)) WHERE job=?`, marks, marks, job.id);
  });
  await backupPoint(dir, memoryStore());
  await runTurn(db, undefined, refinementHandler(db, artworkRoot));
  const details = (await get('/refinements/' + job.id)).json();
  assert.equal(details.job.state, 'blocked');
  assert.ok(details.blockedReason);
  assert.match(details.warning, /brush/i);
  assert.equal(db.read(tx => getJob(tx, scope.projectId, job.id))?.retries, 0);
});

test('an edge correction and a new design follow the moved anchor and survive reopening', async t => {
  const { dir, post, get, mask, first, stranger, turn, flag, scope } = await fixture(t);
  const edit = async (target: string, edit: object) => {
    const expectedRevision = (await get('/scene')).json().scene.revisionId;
    const response = await post('/scene/commands', {
      command: { commandId: randomUUID(), expectedRevision, target, edit },
    });
    assert.equal(response.statusCode, 201, response.body);
    return BuiltScene.parse(response.json().scene);
  };
  await edit('left-shadow', { type: 'MoveElement', position: { x: 3, y: 5 } });
  await edit('left-glow', { type: 'AdjustEffect', tint: '#abcdef', opacity: 0.37 });
  const manual = await edit('left', { type: 'SetPivot', variantId: 'left-1', pivot: { x: 13, y: 75 } });
  mask.payload.revisionId = manual.revisionId;
  const job = (await post('/refinements', mask)).json();
  const details = (await get('/refinements/' + job.id)).json();
  assert.equal(details.operation.maskId, 'left-cutout');
  assert.deepEqual(details.operation.marks, mask.payload.change.marks);
  assert.deepEqual(details.workflow, selectLayerWorkflow('refine'));
  assert.equal((await get('/candidates/unknown')).statusCode, 404);
  assert.equal((await post('/candidates/apply', {})).statusCode, 400);
  assert.equal((await get('/refinements/' + job.id, stranger)).statusCode, 404);
  assert.equal((await get('/scene')).json().scene.variants.length, first.variants.length);
  const original = syntheticImages().get('left-1')!;
  const coverage = Buffer.alloc(44 * 80);
  for (let i = 0; i < 40 * 80; i++) coverage[Math.floor(i / 40) * 44 + 4 + i % 40] = original[i * 4 + 3]!;
  coverage[9 * 44 + 2] = 255;
  coverage[20 * 44 + 24] = 0;
  const matte = await sharp(coverage, { raw: { width: 44, height: 80, channels: 1 } })
    .withMetadata().png().toBuffer();
  await turn(matte, async () => {
    await edit('left', { type: 'MoveElement', position: { x: 81, y: 144 } });
  });
  const moved = BuiltScene.parse((await get('/scene')).json().scene);
  assert.equal(moved.variants.length, 4);
  const result = (await get('/jobs/' + job.id)).json();
  assert.equal(result.state, 'completed', JSON.stringify(result));
  const candidateId = result.result.variantId;
  assert.equal((await get('/candidates/' + candidateId, stranger)).statusCode, 404);
  const item = (await get('/candidates/' + candidateId)).json();
  assert.equal(item.current, 'left-1');
  const bypass = await post('/scene/commands', { command: {
    commandId: 'bypass', expectedRevision: moved.revisionId, target: 'left',
    edit: { type: 'SelectVariant', variantId: candidateId, variant: item.artwork.variant },
  } });
  assert.equal(bypass.statusCode, 404);
  assert.equal(item.artwork.settings.lightingClearance, 'tight');
  const originalFile = await get('/files/' + item.artwork.settings.originalId);
  assert.equal(originalFile.statusCode, 200);
  assert.equal((await sharp(originalFile.rawPayload).metadata()).exif, undefined);
  assert.ok((await get('/jobs')).json().chat.entries.some((e: { message: { kind: string } }) => e.message.kind === 'issue'));
  assert.equal(item.artwork.variant.crop.region.x, 2);
  assert.deepEqual(item.pivot, { x: 17, y: 75 });
  const pixels = async (id: string) => sharp((await get('/files/' + id)).rawPayload).ensureAlpha().raw().toBuffer();
  const corrected = await pixels(candidateId);
  assert.equal(corrected[(9 * 44 + 2) * 4 + 3], 255);
  assert.equal(corrected[(20 * 44 + 24) * 4 + 3], 0);
  const apply = { requestId: 'apply', elementId: 'left', revisionId: moved.revisionId,
    variantId: 'left-1', candidateId };
  assert.equal((await post('/candidates/apply', { ...apply, elementId: 'right' })).statusCode, 404);
  const response = await post('/candidates/apply', apply);
  assert.equal(response.statusCode, 201, response.body);
  assert.deepEqual((await post('/candidates/apply', apply)).json(), response.json());
  const changed = BuiltScene.parse(response.json().scene);
  const sprite = (scene: BuiltScene, id: string) => drawScene(scene).sprites.find(s => s.elementId === id)!;
  assert.deepEqual(transformPoint(sprite(changed, 'left-art').transform, { x: 17, y: 75 }), { x: 81, y: 144 });
  assert.deepEqual(sprite(changed, 'left-shadow').imageId, item.artwork.variant.effects.shadow);
  assert.deepEqual(sprite(changed, 'left-glow').imageId, item.artwork.variant.effects.glow);
  assert.deepEqual(changed.layouts, moved.layouts);
  const prompt = '  Give this lantern a tall stepped roof  ';
  const design = await post('/refinements', { requestId: 'design', payload: {
    kind: 'refine', elementId: 'left', revisionId: changed.revisionId, variantId: candidateId,
    change: { kind: 'prompt', prompt },
  } });
  assert.equal(design.statusCode, 201, design.body);
  const server = await turn(await designPng(416));
  const next = (await get('/jobs/' + design.json().id)).json();
  assert.equal(next.state, 'completed', JSON.stringify(next));
  assert.equal((await server.submitted).prompt['2']!.inputs.text, designPrompt(prompt));
  const designId = next.result.variantId;
  const generated = await pixels(designId);
  assert.notDeepEqual(generated, corrected);
  assert.ok(generated[4 * (5 * 44 + 12) + 3]! > 200);
  assert.equal(corrected[4 * (5 * 44 + 12) + 3], 0);
  const selected = await post('/candidates/apply', { ...apply, requestId: 'applyDesign',
    revisionId: changed.revisionId, variantId: candidateId, candidateId: designId });
  assert.equal(selected.statusCode, 201, selected.body);
  const reopened = BuiltScene.parse((await get('/scene')).json().scene);
  assert.deepEqual(reopened.variants.filter(v => v.assetId === 'left').map(v => v.id),
    ['left-1', candidateId, designId]);
  assert.deepEqual(reopened.layouts, moved.layouts);
  assert.deepEqual(reopened.hierarchy.elements.filter(e => e.id !== 'left'),
    moved.hierarchy.elements.filter(e => e.id !== 'left'));
  const generatedVariant = reopened.variants.at(-1)!;
  assert.notEqual(generatedVariant.sourceId, 'painting');
  const source = await pixels(generatedVariant.sourceId);
  assert.deepEqual(source.subarray(0, 8), (await pixels('painting')).subarray(0, 8));
  assert.deepEqual(source.subarray(4 * (89 * 320 + 14), 4 * (89 * 320 + 14) + 3),
    generated.subarray(4 * (5 * 44 + 12), 4 * (5 * 44 + 12) + 3));
  const returned = await edit('left', { type: 'SelectVariant', variantId: 'left-1' });
  assert.deepEqual(drawScene(returned).sprites, drawScene(moved).sprites);

  // Include both the candidate selection journal and a pending retry in
  // a full private-store recovery, using a fresh database connection.
  const pending = await flag('left')({ strategy: 'extract', workflow: 'latest' });
  assert.equal(pending.statusCode, 200, pending.body);
  const store = memoryStore();
  const point = await backupPoint(dir, store);
  const destination = join(dir, 'restored');
  await mkdir(destination);
  await restorePoint(point, destination, store);
  const restored = openDatabase(join(destination, 'scenaria.sqlite'));
  try {
    // Replaying Apply must find the original receipt, including the mapped
    // initial pivot, even though the artist later selected different art.
    const replay = restored.write(tx => applyCandidate(tx, scope, apply));
    assert.deepEqual(replay.scene, changed);
    assert.deepEqual(replay.inverse?.edit, { type: 'SelectVariant', variantId: 'left-1' });
    const retryId = pending.json().id;
    restored.read(tx => {
      assert.deepEqual(openScene(tx, scope).scene, returned);
      const opening = chatHistory(tx, scope.projectId).entries.find(e => e.jobId === job.id);
      assert.deepEqual(opening?.message, { kind: 'action', action: {
        kind: 'refine', elementId: 'left', variantId: 'left-1', revisionId: manual.revisionId,
      } });
      assert.deepEqual(frozen(tx, scope.projectId, job.id).operation, details.operation);
      assert.equal(candidate(tx, scope, designId).artwork.prompt, prompt);
      const retry = getJob(tx, scope.projectId, retryId)!;
      assert.equal(retry.state, 'paused');
      const payload = RetryElement.parse(retry.payload);
      assert.equal(payload.strategy, 'extract');
      assert.equal(payload.workflow, 'latest');
      const saved = frozen(tx, scope.projectId, retryId);
      assert.equal(saved.parent.id, 'left-1');
      assert.deepEqual(saved.workflow, selectLayerWorkflow('extract'));
    });
    const files = artworkStore(restored, join(destination, 'art'));
    for (const fileId of ['painting', 'left-cutout', item.artwork.variant.maskId, generatedVariant.sourceId]) {
      const originalBytes = (await get('/files/' + fileId)).rawPayload;
      assert.deepEqual((await files.read(scope.projectId, fileId)).bytes, originalBytes);
    }
  } finally { restored.close(); }
});

function designPng(width = 384, height = 768) {
  return sharp(Buffer.from(`<svg viewBox="0 0 288 512" preserveAspectRatio="none" width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
    <path fill="#cd9747" d="M55 24h176v76h24v38H32v-38h23zM94 139h100v330H94z"/>
  </svg>`)).png().toBuffer();
}

for (const kind of ['refine', 'extract']) {
  test('a legacy prop keeps source pixels registered on ' + kind + ' until an explicit reset', async t => {
    const { first, get, post, target, turn, mask, flag, dir } = await fixture(t, { legacy: true });
    const pad = kind === 'refine' ? 4 : 0;
    mask.payload.change.marks[0]!.points = [{ x: 4, y: 82 }];
    const job = kind === 'refine' ? await post('/refinements', mask) : await flag('left')({ strategy: 'extract' });
    const matte = await sharp(legacyAlpha(pad), { raw: { width: 40 + pad, height: 80 + pad, channels: 1 } })
      .png().toBuffer();
    await turn(matte);
    const candidateId = (await get('/jobs/' + job.json().id)).json().result.variantId;
    let scene = first;
    const send = async (path: string, body: object) => {
      const response = await post(path, body);
      assert.equal(response.statusCode, 201, response.body);
      scene = BuiltScene.parse(response.json().scene);
      return response.json().inverse;
    };
    const command = (input: object) => send('/scene/commands', { command: {
      target: 'left', ...input, commandId: randomUUID(), expectedRevision: scene.revisionId,
    } });
    const choose = () => send('/candidates/apply', { ...target, requestId: randomUUID(),
      candidateId, revisionId: scene.revisionId });
    await command({ edit: { type: 'ResizeElement', scaleX: 1.25, scaleY: 1.5 } });
    const base = (scene: BuiltScene, offset: number) => drawScene(scene).sprites
      .filter(s => s.elementId.startsWith('left-'))
      .map(s => transformPoint(s.transform, { x: 20 + offset, y: 62 + offset }));
    const before = base(scene, 0);
    const review = (await get('/candidates/' + candidateId)).json();
    const inferred = { x: 20 + pad, y: 62 + pad };
    assert.deepEqual(review.artwork.variant.pivot, inferred);
    const inverse = await choose();
    assert.deepEqual(base(scene, pad), before);
    assert.deepEqual(review.pivot, { x: 20 + pad, y: 74 + pad });
    await command({ edit: { type: 'SetPivot', variantId: candidateId, pivot: null } });
    await command(inverse);
    assert.deepEqual((await get('/candidates/' + candidateId)).json().pivot, inferred);
    await choose();
    assert.deepEqual(base(scene, pad)[0], first.layouts.landscape.placements.left!.position);
    await backupPoint(dir, memoryStore());
  });
}

test('a shorter redesign stays on the floor recovered by Keep, through comparison, Apply and reopen', async t => {
  const { submit, apply, turn, send, selection, result, mask, get, post, edit, dir } = await colorSession(t);
  const read = async () => BuiltScene.parse((await get('/scene')).json().scene);
  await edit({ type: 'MoveElement', position: { x: 71, y: 130 } });
  await edit({ type: 'ResizeElement', scaleX: 1.25, scaleY: 1.5 });
  // Keep exposes a support below the extraction. Its lowest row is off center.
  const corrected = await send('/refinements', { ...mask, payload: { ...mask.payload, ...selection(),
    change: { kind: 'mask', marks: [{ mode: 'keep', radius: 3, points: [{ x: 28, y: 176 }] }] } } });
  const matte = Buffer.alloc(40 * 96);
  for (let y = 8; y < 96; y++) {
    const x = y < 80 ? 10 : 8;
    matte.fill(255, 40 * y + x, 40 * y + (y < 80 ? 30 : 36));
  }
  await turn(await sharp(matte, { raw: { width: 40, height: 96, channels: 1 } }).png().toBuffer());
  const kept = await result(corrected.id);
  assert.deepEqual(kept.pivot, { x: 20, y: 80 });
  assert.deepEqual(kept.artwork.variant.pivot, { x: 22, y: 96 });
  await apply(kept);
  const before = await read();
  const floor = { x: 73.5, y: 154 };
  const check = (scene: BuiltScene, foot: { x: number; y: number }) => {
    const sprites = drawScene(scene).sprites.filter(s => s.elementId.startsWith('left-'));
    assert.equal(sprites.length, 3);
    for (const sprite of sprites) assert.deepEqual(transformPoint(sprite.transform, foot), floor);
    assert.deepEqual(scene.layouts, before.layouts);
  };
  check(before, kept.artwork.variant.pivot);
  const job = await submit('Redesign the lantern with a low domed top and a stepped base');
  // The generated cutout ends well above the recovered support.
  await turn(await sharp(Buffer.from(`<svg width="320" height="768" xmlns="http://www.w3.org/2000/svg">
    <path fill="#bc8423" d="M64 240Q160 32 256 240V512H64Z"/>
  </svg>`)).png().toBuffer());
  const design = await result(job.id);
  const { pivot, id } = design.artwork.variant;
  assert.deepEqual(pivot, { x: 20, y: 64 });
  // A second design from the same correction has twice the horizontal
  // resolution and half the vertical resolution of the source crop.
  const second = await submit('Replace the lantern with a square lamp');
  const output = { width: 80, height: 48 };
  const effects = await lighting(Buffer.alloc(80 * 48, 255), output);
  await turn(await white(320, 768), undefined, sample => {
    const cut = sample.layer!.variant!;
    cut.crop.output = sample.dimensions = output;
    cut.effects = effects;
  });
  const other = await result(second.id);
  const alternative = other.artwork.variant.id;
  assert.deepEqual(other.artwork.variant.pivot, { x: 40, y: 48 });
  assert.deepEqual(other.pivot, { x: 36, y: 40 });
  await apply(design);
  check(await read(), pivot);
  assert.deepEqual(design.pivot, { x: 18, y: 48 });
  assert.deepEqual((await get('/candidates/' + id)).json().pivot, design.pivot);
  const late = (await get('/candidates/' + alternative)).json();
  assert.equal(late.superseded, true);
  assert.deepEqual(late.pivot, other.pivot);
  assert.equal((await post('/candidates/apply', { ...selection(), requestId: randomUUID(),
    candidateId: alternative })).statusCode, 409);
  const next = await submit('Replace the lamp with a tall column');
  await turn(await white(320, 768));
  assert.deepEqual((await result(next.id)).pivot, { x: 18, y: 80 });
  await edit({ type: 'SelectVariant', variantId: kept.artwork.variant.id });
  check(await read(), kept.artwork.variant.pivot);
  await edit({ type: 'SelectVariant', variantId: id });
  check(await read(), pivot);
  // A deliberate reset on the retained design opts out of registration.
  await edit({ type: 'SetPivot', variantId: id, pivot: null });
  await edit({ type: 'SelectVariant', variantId: kept.artwork.variant.id });
  assert.deepEqual((await get('/candidates/' + id)).json().pivot, pivot);
  await apply(design);
  assert.deepEqual((await get('/candidates/' + id)).json().pivot, pivot);
  await backupPoint(dir, memoryStore());
});

test('a pivot deliberately set on the original remains the anchor for a generated replacement', async t => {
  const { edit, submit, turn, result } = await colorSession(t);
  await edit({ type: 'SetPivot', variantId: 'left-1', pivot: { x: 12, y: 41 } });
  const job = await submit('Replace the lantern with a vase');
  await turn(await designPng());
  const design = await result(job.id);
  assert.deepEqual(design.pivot, design.artwork.variant.pivot);
});

for (const route of ['recolor', 'correction', 'both']) {
  test('design excludes the inherited artist displacement after ' + route, async t => {
    const { edit, submit, turn, result, apply, color, expand, get, send, dir, scope, selection } = await colorSession(t);
    await edit({ type: 'SetPivot', variantId: 'left-1', pivot: { x: 12, y: 41 } });
    if (route !== 'correction') await apply(await color('red'));
    if (route !== 'recolor') await expand();
    const base = selection();
    const job = await submit('Replace the lantern with a vase');
    await turn(await designPng(route === 'recolor' ? 384 : 416));
    const design = await result(job.id);
    const { id, pivot } = design.artwork.variant;
    // Expanding the left edge by four moves the new center two source
    // pixels left. Carry just that change, never the artist's (-8, -39).
    const automatic = { x: pivot.x + (route === 'recolor' ? 0 : 2), y: pivot.y };
    assert.deepEqual(design.pivot, automatic);
    if (route !== 'both') return;
    const review = async () => (await get('/candidates/' + id)).json().pivot;
    const command = async (change: object) => send('/scene/commands', { command: {
      commandId: randomUUID(), target: 'left', ...change, expectedRevision: (await get('/scene')).json().scene.revisionId,
    } });
    const reset = { edit: { type: 'SetPivot', variantId: base.variantId, pivot: null } };
    const { inverse } = await command(reset);
    assert.deepEqual(await review(), pivot);
    await command(inverse);
    assert.deepEqual(await review(), automatic);
    const input = { ...base, revisionId: (await get('/scene')).json().scene.revisionId,
      candidateId: id, requestId: randomUUID() };
    const applied = await send('/candidates/apply', input);
    await send('/scene/restore', { commandId: 'restore', revisionId: base.revisionId,
      expectedRevision: applied.scene.revisionId });
    assert.deepEqual(await review(), automatic);
    const store = memoryStore();
    const point = await backupPoint(dir, store);
    const destination = join(dir, 'restored');
    await mkdir(destination);
    await restorePoint(point, destination, store);
    const restored = openDatabase(join(destination, 'scenaria.sqlite'));
    try {
      assert.deepEqual(restored.read(tx => candidate(tx, scope, id).pivot), automatic);
      assert.deepEqual(restored.write(tx => applyCandidate(tx, scope, input)), applied);
    } finally { restored.close(); }
  });
}

test('reapplying a color after an explicit return to the same pivot updates the inherited choice', async t => {
  const { expand, color, apply, edit, submit, turn, result } = await colorSession(t);
  const kept = await expand();
  const red = await color('red');
  await apply(red);
  const variantId = kept.artwork.variant.id;
  await edit({ type: 'SelectVariant', variantId });
  await edit({ type: 'SetPivot', variantId, pivot: { x: 9, y: 61 } });
  await edit({ type: 'SetPivot', variantId, pivot: kept.pivot });
  await apply(red);
  const job = await submit('Replace the lantern with a vase');
  await turn(await designPng(416));
  const item = await result(job.id);
  assert.deepEqual(item.pivot, item.artwork.variant.pivot);
});

test('a resampled prompted prop lands on its visible base and retains an artist override', async t => {
  const { first, get, post, target, turn } = await fixture(t, { legacy: true });
  const job = await post('/refinements', { requestId: 'design', payload: {
    kind: 'refine', ...target, change: { kind: 'prompt', prompt: 'Add a wide pedestal' },
  } });
  assert.equal(job.statusCode, 201, job.body);
  // The opaque base ends at 397/512 of the crop. A faint off-center
  // speck below it survives the provider's resize to 40 by 80 pixels.
  await turn(await sharp(Buffer.from(`<svg viewBox="0 0 256 512" width="384" height="768" xmlns="http://www.w3.org/2000/svg">
    <path fill="#bb5522" d="M83 40h90v292h19v65H64v-65h19z"/>
    <rect x="218" y="461" width="13" height="13" opacity=".02"/>
  </svg>`)).png().toBuffer());
  const candidateId = (await get('/jobs/' + job.json().id)).json().result.variantId;
  const review = (await get('/candidates/' + candidateId)).json();
  assert.equal(review.artwork.settings.operation.sourceId, 'painting');
  assert.notEqual(review.artwork.variant.sourceId, 'painting');
  const alpha = await sharp((await get('/files/' + candidateId)).rawPayload).extractChannel('alpha').raw().toBuffer();
  assert.equal(Math.floor(alpha.findLastIndex(a => a >= 128) / 40), 61);
  assert.ok(alpha.subarray(70 * 40).some(a => a > 0 && a < 128));
  const base = { x: 20, y: 62 };
  assert.deepEqual(review.pivot, base);
  const apply = (revisionId: string) => post('/candidates/apply', {
    ...target, candidateId, requestId: randomUUID(), revisionId,
  });
  const selected = await apply(first.revisionId);
  assert.equal(selected.statusCode, 201, selected.body);
  const { scene, inverse } = selected.json();
  const anchor = first.layouts.landscape.placements.left!.position;
  const check = (scene: BuiltScene, pivot: typeof base) => {
    assert.deepEqual(scene.layouts, first.layouts);
    const { shadow, glow } = review.artwork.variant.effects;
    const sprites = drawScene(scene).sprites.filter(s => s.elementId.startsWith('left-'));
    assert.deepEqual(sprites.map(s => s.imageId), [shadow, glow, candidateId]);
    for (const sprite of sprites) assert.deepEqual(transformPoint(sprite.transform, pivot), anchor);
  };
  check(scene, base);
  const pivot = { x: 11, y: 56 };
  const adjusted = await post('/scene/commands', { command: { commandId: 'adjust', target: 'left',
    expectedRevision: scene.revisionId, edit: { type: 'SetPivot', variantId: candidateId, pivot } } });
  assert.equal(adjusted.statusCode, 201, adjusted.body);
  const undo = await post('/scene/commands', { command: { ...inverse, commandId: 'undo',
    expectedRevision: adjusted.json().scene.revisionId } });
  assert.equal(undo.statusCode, 201, undo.body);
  assert.deepEqual((await get('/candidates/' + candidateId)).json().pivot, pivot);
  const again = await apply(undo.json().scene.revisionId);
  assert.equal(again.statusCode, 201, again.body);
  check((await get('/scene')).json().scene, pivot);
});

const white = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: '#fff' } }).png().toBuffer();

test('cancelled work does not publish and a late competing design never replaces selected art', async t => {
  const { mask, target, post, get, turn, first } = await fixture(t);
  const cancelled = (await post('/refinements', mask)).json();
  const matte = await white(44, 80);
  await turn(matte, async () => {
    await post('/jobs/' + cancelled.id + '/control', { kind: 'cancel' });
  });
  const stopped = (await get('/jobs/' + cancelled.id)).json();
  assert.equal(stopped.state, 'cancelled');
  assert.equal(stopped.result, null);
  const submit = async (requestId: string) => (await post('/refinements', { ...mask, requestId })).json();
  const a = await submit('first');
  const b = await submit('late');
  await turn(matte);
  const selection = async (id: string) => ({ ...target, requestId: randomUUID(),
    candidateId: (await get('/jobs/' + id)).json().result.variantId });
  const chosen = await selection(a.id);
  await turn(matte, async () => {
    assert.equal((await post('/candidates/apply', chosen)).statusCode, 201);
  });
  const late = await selection(b.id);
  const retained = (await get('/candidates/' + late.candidateId)).json();
  assert.equal(retained.superseded, true);
  assert.equal(retained.current, chosen.candidateId);
  assert.equal((await post('/candidates/apply', late)).statusCode, 409);
  assert.equal((await get('/scene')).json().scene.variants.length, first.variants.length + 1);
});

test('a child artwork lock set during generation blocks Apply', async t => {
  const { mask, target, post, get, turn } = await fixture(t);
  const job = (await post('/refinements', mask)).json();
  await turn(await white(44, 80), async () => {
    const response = await post('/scene/commands', { command: {
      commandId: 'lock', expectedRevision: target.revisionId, target: 'left-glow',
      edit: { type: 'SetLock', lock: 'artwork' },
    } });
    assert.equal(response.statusCode, 201);
  });
  const candidateId = (await get('/jobs/' + job.id)).json().result.variantId;
  const revisionId = (await get('/scene')).json().scene.revisionId;
  const apply = { ...target, requestId: 'accept', candidateId, revisionId };
  const lock = await post('/candidates/apply', apply);
  assert.equal(lock.statusCode, 409);
  assert.equal(lock.json().code, 'locked');
  assert.equal((await get('/candidates/' + candidateId)).json().current, target.variantId);
  const accepted = await post('/candidates/apply', { ...apply, confirmation: lock.json().confirmation });
  assert.equal(accepted.statusCode, 201, accepted.body);
  assert.equal(accepted.json().inverse.edit.variantId, 'left-1');
  assert.equal(BuiltScene.parse(accepted.json().scene).hierarchy.elements.find(e => e.id === 'left-glow')?.lock, 'artwork');
});

test('a selected candidate replays without classifying itself as superseded', async t => {
  const { mask, target, post, get, turn } = await fixture(t);
  const job = (await post('/refinements', mask)).json();
  await turn(await white(44, 80));
  const candidateId = (await get('/jobs/' + job.id)).json().result.variantId;
  const apply = { ...target, candidateId, requestId: 'selected' };
  const first = await post('/candidates/apply', apply);
  assert.equal(first.statusCode, 201, first.body);
  assert.deepEqual((await post('/candidates/apply', apply)).json(), first.json());
  assert.equal((await get('/candidates/' + candidateId)).json().superseded, false);
  const undo = await post('/scene/commands', { command: { ...first.json().inverse, commandId: 'undo',
    expectedRevision: first.json().scene.revisionId } });
  assert.equal(undo.statusCode, 201);
  const choose = async (requestId: string) => {
    const item = (await get('/candidates/' + candidateId)).json();
    assert.equal(item.superseded, false);
    const selection = { ...apply, requestId, revisionId: item.currentRevision, variantId: item.current };
    const result = await post('/candidates/apply', selection);
    assert.equal(result.statusCode, 201, result.body);
    assert.deepEqual((await post('/candidates/apply', selection)).json(), result.json());
    return BuiltScene.parse(result.json().scene);
  };
  let scene = await choose('again');
  const pivot = { x: 9, y: 33 };
  for (const edit of [{ type: 'SetPivot', variantId: candidateId, pivot },
    { type: 'SelectVariant', variantId: 'left-1' }]) {
    const response = await post('/scene/commands', { command: {
      commandId: randomUUID(), target: 'left', expectedRevision: scene.revisionId, edit,
    } });
    scene = BuiltScene.parse(response.json().scene);
  }
  assert.deepEqual((await get('/candidates/' + candidateId)).json().pivot, pivot);
  const selected = await choose('adjusted');
  assert.deepEqual(selected.variants, scene.variants);
  const left = selected.hierarchy.elements.find(e => e.id === 'left');
  assert.ok(left?.kind === 'prop');
  assert.deepEqual(left.pivots?.[candidateId], pivot);
});

test('only an explicit upgrade of the same blocked mask replaces its warning across recovery', async t => {
  const { post, get, db, mask, dir, scope, target } = await fixture(t);
  db.write(tx => tx.run(`UPDATE artwork_variants SET record=json_set(record,
    '$.workflow.id','guided-mask','$.workflow.version','retired') WHERE id=?`, target.variantId));
  const send = (body: object) => post('/refinements', body);
  const original = (await send(mask)).json();
  const upgrade = { ...mask, requestId: randomUUID(), workflow: 'latest', upgradeOf: original.id };
  assert.equal((await send(upgrade)).statusCode, 409);
  db.write(tx => {
    const now = Date.now();
    const job = claimNext(tx, now)!;
    settle(tx, job, { kind: 'blocked', reason: 'unknown_workflow' }, {
      canPublish: () => false, publish: () => undefined,
    }, now);
  });
  const details = async () => (await get('/refinements/' + original.id)).json();
  // Identical marks with an independent workflow choice are not a receipt.
  const independent = await send({ ...mask, requestId: randomUUID(), workflow: 'latest' });
  assert.equal(independent.statusCode, 201);
  assert.equal((await details()).canUpgrade, true);
  assert.equal((await details()).upgradedBy, null);
  const different = structuredClone(upgrade);
  different.payload.change.marks[0]!.radius++;
  assert.equal((await send(different)).statusCode, 409);
  assert.equal((await send({ ...upgrade, upgradeOf: 'unrelated' })).statusCode, 409);
  assert.equal((await send({ ...upgrade, workflow: undefined })).statusCode, 409);
  const publisher = { canPublish: () => false, publish: () => undefined };
  db.write(tx => controlJob(tx, scope.projectId, independent.json().id, { kind: 'cancel' }));
  for (const state of ['cancelled', 'blocked', 'failed'] as const) {
    const request = { ...upgrade, requestId: randomUUID() };
    const attempt = (await send(request)).json();
    assert.equal((await details()).upgradedBy, attempt.id);
    db.write(tx => {
      const now = Date.now();
      if (state === 'cancelled') {
        settle(tx, claimNext(tx, now)!, { kind: 'offline' }, publisher, now);
        controlJob(tx, scope.projectId, attempt.id, { kind: 'cancel' });
      } else if (state === 'blocked') {
        settle(tx, claimNext(tx, now)!, { kind: 'blocked', reason: 'missing_dependency' }, publisher, now);
      } else {
        for (let i = 0; i < 3; i++) settle(tx, claimNext(tx, now)!, { kind: 'reject' }, publisher, now);
      }
    });
    assert.equal((await send(request)).json().state, state);
    assert.equal((await details()).canUpgrade, true);
    assert.equal((await details()).upgradedBy, null);
  }
  const accepted = await send(upgrade);
  assert.equal(accepted.statusCode, 201, accepted.body);
  const id = accepted.json().id;
  assert.equal((await send(upgrade)).json().id, id);
  assert.equal((await send({ ...upgrade, requestId: randomUUID() })).statusCode, 409);
  assert.equal((await details()).upgradedBy, id);
  assert.equal((await details()).canUpgrade, false);
  const store = memoryStore();
  const point = await backupPoint(dir, store);
  const destination = join(dir, 'restored');
  await mkdir(destination);
  await restorePoint(point, destination, store);
  const restored = openDatabase(join(destination, 'scenaria.sqlite'));
  try {
    assert.equal(restored.read(tx => upgradedBy(tx, scope.projectId, original.id)), id);
    assert.equal(restored.read(tx => upgradedBy(tx, 'another-project', original.id)), null);
  } finally { restored.close(); }
  const sibling = (await send({ ...mask, requestId: randomUUID(), workflow: 'latest' })).json();
  db.write(tx => tx.run("UPDATE refinements SET request=json_set(request,'$.upgradeOf',?) WHERE job=?",
    original.id, sibling.id));
  await assert.rejects(backupPoint(dir, memoryStore()), /refinement/i);
  db.write(tx => tx.run("UPDATE refinements SET request=json_remove(request,'$.upgradeOf') WHERE job=?", sibling.id));
  db.write(tx => tx.run("UPDATE refinements SET request=json_set(request,'$.upgradeOf','unrelated') WHERE job=?", id));
  await assert.rejects(backupPoint(dir, memoryStore()), /refinement/i);
});

test('a missing saved extraction blocks until an explicit upgrade and a prop can also regenerate', async t => {
  const { flag, get, turn, dir, stranger } = await fixture(t);
  const retry = flag('right');
  const old = (await retry()).json();
  const matte = await white(40, 80);
  const offline = await turn(matte);
  assert.equal(offline.uploads.length, 0);
  const blocked = (await get('/refinements/' + old.id)).json();
  assert.equal((await get('/refinements/' + old.id, stranger)).statusCode, 404);
  const issue = (await get('/jobs')).json().chat.entries.find((e: { message: { kind: string } }) => e.message.kind === 'issue');
  assert.deepEqual(blocked.retry, {
    kind: 'retryElement', jobId: issue.jobId, issueId: issue.message.issueId, elementId: 'right',
  });
  assert.equal(blocked.workflow.version, 'unavailable');
  assert.equal(blocked.job.state, 'blocked');
  assert.match(blocked.warning, /workflow.*latest/);
  await backupPoint(dir, memoryStore());
  assert.equal((await flag('left')({ workflow: 'latest', upgradeOf: old.id })).statusCode, 409);
  const upgrade = (await retry({ workflow: 'latest', upgradeOf: old.id })).json();
  assert.equal((await get('/refinements/' + old.id)).json().upgradedBy, upgrade.id);
  await backupPoint(dir, memoryStore());
  await turn(matte);
  const updated = (await get('/refinements/' + upgrade.id)).json();
  assert.deepEqual(updated.workflow, selectLayerWorkflow('extract'));
  assert.equal(updated.job.result.elementId, 'right');
  assert.equal((await get('/refinements/' + old.id)).json().upgradedBy, upgrade.id);
  assert.equal((await retry({ workflow: 'latest', upgradeOf: old.id })).statusCode, 409);
  const other = (await flag('left')({ strategy: 'regenerate' })).json();
  const png = await designPng(256, 512);
  await turn(png);
  const result = (await get('/refinements/' + other.id)).json();
  assert.equal(result.operation.kind, 'regenerate');
  assert.equal(result.job.result.elementId, 'left');
  assert.equal((await get('/scene')).json().scene.variants.length, 4);
});

test('retrying the frame rejects even one blocked opening pixel before publishing a candidate', async t => {
  const { flag, turn, get, first, post } = await fixture(t);
  const retry = flag('frame');
  const invalid = (await retry()).json();
  const matte = await white(216, 136);
  await turn(matte, undefined, result => {
    const index = 10 * 216 + 10;
    result.rgba[4 * index + 3] = 255;
    result.layer!.variant!.alpha[index] = 255;
  });
  const blocked = (await get('/jobs/' + invalid.id)).json();
  assert.equal(blocked.state, 'blocked');
  assert.equal(blocked.result, null);
  const details = (await get('/refinements/' + invalid.id)).json();
  assert.equal(details.blockedReason, 'rejected_output');
  assert.equal(details.canUpgrade, false);
  assert.doesNotMatch(details.warning, /upgrade|latest/);
  const valid = (await retry()).json();
  await turn(matte);
  const result = (await get('/jobs/' + valid.id)).json().result;
  assert.equal(result.elementId, 'frame');
  const applied = await post('/candidates/apply', { requestId: 'choose', elementId: 'frame',
    variantId: 'frame-1', revisionId: first.revisionId, candidateId: result.variantId });
  assert.equal(applied.statusCode, 201, applied.body);
  assert.deepEqual(applied.json().scene.grid, first.grid);
  assert.deepEqual(applied.json().scene.variants.at(-1).pivot, { x: 108, y: 68 });
});

test('plate retries preserve the recorded fill and support a new reference-guided background', async t => {
  const { db, artworkRoot, flag, get, first, post } = await fixture(t);
  const retry = flag('plate');
  for (const strategy of ['reconstruct', 'inpaint']) {
    const response = await retry({ strategy });
    assert.equal(response.statusCode, 200, response.body);
    const job = response.json();
    const { operation, workflow } = (await get('/refinements/' + job.id)).json();
    assert.deepEqual(workflow, strategy === 'reconstruct'
      ? { id: 'flux-plate', version: 'v6' } : selectLayerWorkflow('inpaint'));
    assert.equal(operation.prompt, 'Empty garden');
    assert.deepEqual(operation.regions, [{ x: 6, y: 84, width: 40, height: 80 }]);
    const pivot = { x: 100, y: 50 };
    let reviewed = first;
    if (strategy === 'inpaint') {
      for (const edit of [{ type: 'SetPivot', variantId: 'plate-1', pivot },
        { type: 'MoveElement', position: pivot }]) {
        const response = await post('/scene/commands', { command: {
          target: 'plate', commandId: randomUUID(), expectedRevision: reviewed.revisionId, edit,
        } });
        reviewed = BuiltScene.parse(response.json().scene);
      }
    }
    const dimensions = operation.dimensions;
    const original = await white(dimensions.width, dimensions.height);
    await runTurn(db, { async available() { return true; }, async run(input) {
      return { requestId: input.requestId, workflow, dimensions, rgba: new Uint8Array(4 * dimensions.width * dimensions.height).fill(255),
        provider: 'fixture', model: 'plate', layer: { operation, processing: 'plate', original, seed: 7, settings: {} } };
    } }, refinementHandler(db, artworkRoot));
    const result = (await get('/jobs/' + job.id)).json().result;
    assert.equal(result.elementId, 'plate');
    assert.deepEqual((await get('/scene')).json().scene, reviewed);
    if (strategy === 'inpaint') {
      assert.deepEqual((await get('/candidates/' + result.variantId)).json().pivot, pivot);
      const applied = await post('/candidates/apply', { requestId: 'choose', elementId: 'plate',
        variantId: 'plate-1', revisionId: reviewed.revisionId, candidateId: result.variantId });
      assert.equal(applied.statusCode, 201, applied.body);
      const plate = (s: BuiltScene) => drawScene(s).sprites.find(e => e.elementId === 'plate')!.transform;
      assert.deepEqual(plate(applied.json().scene), plate(first));
      const restored = await post('/scene/restore', { commandId: 'restore', revisionId: reviewed.revisionId,
        expectedRevision: applied.json().scene.revisionId });
      assert.equal(restored.statusCode, 201, restored.body);
      const item = (await get('/candidates/' + result.variantId)).json();
      assert.deepEqual(item.pivot, pivot);
      const again = await post('/candidates/apply', { requestId: 'again', elementId: 'plate',
        variantId: item.current, revisionId: item.currentRevision, candidateId: result.variantId });
      assert.equal(again.statusCode, 201, again.body);
      assert.deepEqual(plate(again.json().scene), plate(first));
      const undo = await post('/scene/commands', { command: { ...again.json().inverse,
        commandId: 'undo', expectedRevision: again.json().scene.revisionId } });
      const changed = await post('/scene/commands', { command: { commandId: 'adjust', target: 'plate',
        edit: { type: 'SetPivot', variantId: 'plate-1', pivot: { x: 125, y: 40 } },
        expectedRevision: undo.json().scene.revisionId } });
      const retained = (await get('/candidates/' + result.variantId)).json();
      assert.deepEqual(retained.pivot, { x: 125, y: 40 });
      const chosen = await post('/candidates/apply', { requestId: 'after-undo', elementId: 'plate',
        variantId: retained.current, revisionId: retained.currentRevision, candidateId: result.variantId });
      assert.equal(chosen.statusCode, 201, chosen.body);
      assert.deepEqual(plate(chosen.json().scene), plate(changed.json().scene));
    }
  }
});

async function legacyPlate(t: TestContext) {
  const context = await fixture(t);
  const { db, artworkRoot, flag, get, first, scope } = context;
  const variantId = 'plate-1';
  const pivot = { x: 100, y: 50 };
  const positioned = db.write(tx => editScene(tx, scope, { commandId: 'position', target: 'plate',
    expectedRevision: first.revisionId, edit: { type: 'MoveElement', position: pivot } }).scene);
  const adjusted = db.write(tx => editScene(tx, scope, { commandId: 'pivot', target: 'plate',
    expectedRevision: positioned.revisionId, edit: { type: 'SetPivot', variantId, pivot } }));
  const job = (await flag('plate')()).json();
  db.write(tx => {
    const old = tx.get("DELETE FROM refinements WHERE job=? RETURNING request,json_remove(spec,'$.prior') AS spec", job.id)!;
    tx.run('INSERT INTO refinements(project,job,request,spec) VALUES(?,?,?,?)',
      scope.projectId, job.id, old.request!, old.spec!);
  });
  const { operation, workflow } = (await get('/refinements/' + job.id)).json();
  const { dimensions } = operation;
  const original = await white(dimensions.width, dimensions.height);
  await runTurn(db, { async available() { return true; }, async run(input) {
    return { requestId: input.requestId, workflow, dimensions, rgba: new Uint8Array(4 * dimensions.width * dimensions.height).fill(255),
      provider: 'fixture', model: 'plate', layer: { operation, processing: 'plate', original, seed: 7, settings: {} } };
  } }, refinementHandler(db, artworkRoot));
  const candidateId = (await get('/jobs/' + job.id)).json().result.variantId;
  return { ...context, job, candidateId, variantId, adjusted, pivot };
}

test('an old plate Apply receipt replays with its original command and strict request identity', async t => {
  const { db, scope, post, first, dir, job, candidateId, variantId, adjusted } = await legacyPlate(t);
  const { revisionId } = adjusted.scene;
  const requestId = 'legacy-apply';
  const input = { requestId, elementId: 'plate', revisionId, variantId, candidateId };
  const saved = db.write(tx => {
    const result = editScene(tx, scope, { commandId: requestId, target: 'plate', expectedRevision: revisionId,
      expected: { type: 'SelectVariant', variantId },
      edit: { type: 'SelectVariant', variantId: candidateId, variant: candidate(tx, scope, candidateId).artwork.variant } });
    appendChat(tx, scope.projectId, job.id, { kind: 'action', action: { kind: 'select', ...input } });
    return result;
  });
  const replay = await post('/candidates/apply', input);
  assert.equal(replay.statusCode, 201, replay.body);
  assert.deepEqual(replay.json(), saved);
  const plate = (s: BuiltScene) => drawScene(s).sprites.find(e => e.elementId === 'plate')!.transform;
  assert.deepEqual(plate(saved.scene), plate(first));
  await backupPoint(dir, memoryStore());
  for (const change of [{ confirmation: 'different' }, { revisionId: first.revisionId }, { variantId: 'left-1' }]) {
    assert.equal((await post('/candidates/apply', { ...input, ...change })).statusCode, 409);
  }
});

for (const stage of ['first', 'retained']) {
  for (const action of ['reset', 'undo']) {
    test(`legacy plate on ${stage} Apply follows the original pivot after ${action}`, async t => {
      const { post, get, dir, first, candidateId, variantId, adjusted, pivot } = await legacyPlate(t);
      let scene = adjusted.scene;
      const send = async (url: string, input: object) => {
        const result = await post(url, input);
        assert.equal(result.statusCode, 201, result.body);
        scene = BuiltScene.parse(result.json().scene);
        return result.json().inverse;
      };
      const command = (input: object) => send('/scene/commands', { command: {
        ...input, commandId: randomUUID(), expectedRevision: scene.revisionId,
      } });
      const select = () => send('/candidates/apply', { requestId: randomUUID(), elementId: 'plate',
        candidateId, variantId, revisionId: scene.revisionId });
      const plate = (s: BuiltScene) => drawScene(s).sprites.find(e => e.elementId === 'plate')!.transform;
      if (stage === 'retained') await command(await select());
      await command(action === 'undo' ? adjusted.inverse! : {
        target: 'plate', edit: { type: 'SetPivot', variantId, pivot: null },
      });
      const before = plate(scene);
      const review = (await get('/candidates/' + candidateId)).json();
      assert.deepEqual(review.artwork.variant.pivot, pivot);
      const inverse = await select();
      assert.deepEqual(plate(scene), before);
      assert.deepEqual(review.pivot, first.variants.find(v => v.id === variantId)!.pivot);

      // A subsequent artist adjustment on the candidate takes precedence,
      // including a reset to the candidate's own stored pivot.
      const override = action === 'undo' ? { x: 90, y: 75 } : null;
      await command({ target: 'plate', edit: { type: 'SetPivot', variantId: candidateId, pivot: override } });
      const chosen = plate(scene);
      await command(inverse);
      assert.deepEqual((await get('/candidates/' + candidateId)).json().pivot, override ?? pivot);
      await select();
      assert.deepEqual(plate(scene), chosen);
      await backupPoint(dir, memoryStore());
    });
  }
}

for (const mode of ['restore', 'undo', 'changed', 'artist', 'nudge undo', 'reset', 'explicit return']) {
  test('retained correction maps the reviewed pivot after ' + mode, async t => {
    const { post, get, first, mask, turn, dir } = await fixture(t);
    const job = (await post('/refinements', mask)).json();
    await turn(await white(44, 80));
    const candidateId = (await get('/jobs/' + job.id)).json().result.variantId;
    const variantId = 'left-1';
    let scene = first;
    const send = async (url: string, input: object) => {
      const result = await post(url, input);
      assert.equal(result.statusCode, 201, result.body);
      scene = BuiltScene.parse(result.json().scene);
      return result.json().inverse;
    };
    const edit = (edit: object) => send('/scene/commands', { command: {
      commandId: randomUUID(), target: 'left', expectedRevision: scene.revisionId, edit,
    } });
    const select = () => send('/candidates/apply', { requestId: randomUUID(), elementId: 'left',
      candidateId, variantId, revisionId: scene.revisionId });
    const original = { x: 13, y: 60 };
    if (mode !== 'undo') await edit({ type: 'SetPivot', variantId, pivot: original });
    const before = scene;
    const inverse = await select();
    if (mode === 'restore') {
      await send('/scene/restore', { commandId: 'restore', revisionId: before.revisionId, expectedRevision: scene.revisionId });
    } else {
      if (mode === 'artist') await edit({ type: 'SetPivot', variantId: candidateId, pivot: { x: 9, y: 33 } });
      if (mode === 'reset') await edit({ type: 'SetPivot', variantId: candidateId, pivot: null });
      if (mode === 'nudge undo' || mode === 'explicit return') {
        const nudge = await edit({ type: 'SetPivot', variantId: candidateId, pivot: { x: 8, y: 35 } });
        if (mode === 'nudge undo') {
          await send('/scene/commands', { command: { ...nudge, commandId: 'undo-pivot', expectedRevision: scene.revisionId } });
        } else await edit(nudge.edit);
      }
      await send('/scene/commands', { command: { ...inverse, commandId: 'undo', expectedRevision: scene.revisionId } });
      await edit({ type: 'SetPivot', variantId, pivot: { x: 11, y: 53 } });
      await edit({ type: 'MoveElement', position: { x: 95, y: 151 } });
    }
    const item = (await get('/candidates/' + candidateId)).json();
    const expected = mode === 'artist' ? { x: 9, y: 33 } : mode === 'reset' ? item.artwork.variant.pivot
      : mode === 'restore' || mode === 'explicit return' ? { x: 17, y: 60 } : { x: 15, y: 53 };
    assert.deepEqual(item.pivot, expected);
    const forged = await post('/scene/commands', { command: { commandId: 'forge', target: 'left',
      expectedRevision: scene.revisionId, expected: { type: 'SelectVariant', variantId },
      edit: { type: 'SelectVariant', variantId: candidateId, initialPivot: { x: 4, y: 2 } } } });
    assert.equal(forged.statusCode, 400);
    const anchor = scene.layouts.landscape.placements.left!.position;
    await select();
    const sprite = drawScene(scene).sprites.find(s => s.elementId === 'left-art')!;
    assert.deepEqual(transformPoint(sprite.transform, expected), anchor);
    await backupPoint(dir, memoryStore());
  });
}


test('missing masks and corrupt sources block immediately with an artwork warning', async t => {
  const { db, artworkRoot, mask, post, turn, get, scope } = await fixture(t);
  const fs = await import('node:fs/promises');
  for (const name of ['left-cutout', 'painting']) {
    const job = (await post('/refinements', { ...mask, requestId: name })).json();
    const file = db.read(tx => tx.get('SELECT batch,slot FROM artwork_files WHERE project=? AND id=?',
      scope.projectId, name))!;
    const path = join(artworkRoot, String(file.batch), String(file.slot));
    if (name === 'painting') await fs.writeFile(path, 'bad pixels');
    else await fs.unlink(path);
    const server = await turn(await white(44, 80));
    assert.equal(server.uploads.length, 0);
    const details = (await get('/refinements/' + job.id)).json();
    assert.equal(details.job.state, 'blocked');
    assert.equal(details.blockedReason, 'invalid_artwork');
    assert.match(details.warning, /missing or damaged/);
  }
});

test('review at the latest head preserves the parent, effects and manual pivot across repeated corrections', async t => {
  const { db, dir, scope, mask, post, get, turn, flag } = await fixture(t, { nested: true });
  const edit = (target: string, edit: Edit) => db.write(tx => {
    const current = BuiltScene.parse(openScene(tx, scope).scene);
    return editScene(tx, scope, { target, edit, commandId: randomUUID(), expectedRevision: current.revisionId }).scene;
  });
  const job = (await post('/refinements', mask)).json();
  const matte = await white(44, 80);
  await turn(matte);
  const id = (await get('/jobs/' + job.id)).json().result.variantId;
  edit('pair', { type: 'MoveElement', position: { x: 14, y: 7 } });
  edit('left-glow', { type: 'AdjustEffect', opacity: .23, tint: '#aaccee' });
  edit('left-shadow', { type: 'MoveElement', position: { x: 4, y: 2 } });
  edit('left', { type: 'SetPivot', variantId: 'left-1', pivot: { x: 13, y: 60 } });
  edit('pair', { type: 'ReorderElement', siblings: ['frame', 'pair', 'reels', 'plate'] });
  edit('right', { type: 'SetLock', lock: 'all' });
  edit('left', { type: 'SetLock', lock: 'artwork' });
  edit('left', { type: 'SetLock', lock: null });
  const latest = edit('left', { type: 'SetLock', lock: 'layout' });
  const review = (await get('/candidates/' + id)).json();
  assert.deepEqual(review.pivot, { x: 17, y: 60 });
  assert.equal(review.currentRevision, latest.revisionId);
  const select = { requestId: 'one', elementId: 'left', revisionId: latest.revisionId,
    variantId: 'left-1', candidateId: id };
  const response = await post('/candidates/apply', select);
  assert.equal(response.statusCode, 201, response.body);
  const corrected = BuiltScene.parse(response.json().scene);
  assert.deepEqual(corrected.layouts, latest.layouts);
  assert.deepEqual(corrected.hierarchy.roots, latest.hierarchy.roots);
  const prior = corrected.variants.at(-1)!;
  const second = await post('/refinements', { ...mask, requestId: 'again', maskId: prior.maskId,
    payload: { ...mask.payload, revisionId: corrected.revisionId, variantId: id } });
  assert.equal(second.statusCode, 201, second.body);
  await turn(matte);
  const next = (await get('/jobs/' + second.json().id)).json().result.variantId;
  const chosen = await post('/candidates/apply', { ...select, requestId: 'two',
    revisionId: corrected.revisionId, variantId: id, candidateId: next });
  assert.equal(chosen.statusCode, 201, chosen.body);
  const after = BuiltScene.parse(chosen.json().scene);
  const art = (s: BuiltScene) => drawScene(s).sprites.find(sprite => sprite.elementId === 'left-art')!;
  assert.deepEqual(art(after).transform, art(corrected).transform);
  assert.deepEqual(transformPoint(art(after).transform, { x: 17, y: 60 }),
    transformPoint(art(latest).transform, { x: 13, y: 60 }));
  const undo = await post('/scene/commands', { command: { ...chosen.json().inverse,
    commandId: 'undo', expectedRevision: after.revisionId } });
  assert.equal(undo.statusCode, 201);
  assert.equal(art(undo.json().scene).imageId, id);
  const retry = await flag('left', corrected.revisionId)();
  assert.equal(retry.statusCode, 200, retry.body);
  await turn(matte);
  const repeated = (await get('/jobs/' + retry.json().id)).json();
  assert.equal(repeated.state, 'completed');
  const { settings } = (await get('/candidates/' + repeated.result.variantId)).json().artwork;
  assert.equal(settings.inputVariantId, 'left-1');
  assert.equal(settings.reportedVariantId, id);
  await backupPoint(dir, memoryStore());
  db.write(tx => tx.run(`UPDATE artwork_variants SET record=json_remove(record,'$.settings.reportedVariantId')
    WHERE id=?`, repeated.result.variantId));
  await assert.rejects(backupPoint(dir, memoryStore()), /refinement/i);
  // The previous worker used inputVariantId for the report and a
  // separate maskVariantId. Recovery still checks both in that format.
  db.write(tx => tx.run(`UPDATE artwork_variants SET record=json_set(record,
    '$.settings.inputVariantId',?,'$.settings.maskVariantId','left-1') WHERE id=?`, id, repeated.result.variantId));
  await backupPoint(dir, memoryStore());
  db.write(tx => tx.run(`UPDATE artwork_variants SET record=json_set(record,
    '$.settings.maskVariantId',?) WHERE id=?`, id, repeated.result.variantId));
  await assert.rejects(backupPoint(dir, memoryStore()), /refinement/i);
});

test('losing a source after dispatch blocks the job without crashing the worker', async t => {
  const { db, artworkRoot, mask, post, turn, get, scope } = await fixture(t);
  const job = (await post('/refinements', mask)).json();
  await turn(await white(44, 80), async () => {
    const row = db.read(tx => tx.get('SELECT batch,slot FROM artwork_files WHERE project=? AND id=?',
      scope.projectId, 'painting'))!;
    await (await import('node:fs/promises')).unlink(join(artworkRoot, String(row.batch), String(row.slot)));
  });
  const details = (await get('/refinements/' + job.id)).json();
  assert.equal(details.job.state, 'blocked');
  assert.equal(details.blockedReason, 'invalid_artwork');
});

test('missing dependencies on the latest workflow do not suggest an upgrade', async t => {
  const { mask, post, get, db, artworkRoot } = await fixture(t);
  const job = (await post('/refinements', mask)).json();
  await runTurn(db, {
    async available() { return false; },
    async probe() { return 'missing_dependency'; },
    async run() { throw new Error('Unexpected dispatch'); },
  }, refinementHandler(db, artworkRoot));
  const details = (await get('/refinements/' + job.id)).json();
  assert.equal(details.job.state, 'blocked');
  assert.equal(details.blockedReason, 'missing_dependency');
  assert.equal(details.canUpgrade, false);
  assert.doesNotMatch(details.warning, /upgrade|latest/);
});

test('retry targets the art seen at submission, using the original report inputs', async t => {
  const { db, dir, flag, turn, get, post, target } = await fixture(t);
  const retry = flag('left');
  const change = (await post('/refinements', { requestId: 'design', payload: {
    kind: 'refine', ...target, change: { kind: 'prompt', prompt: 'Blue glass orb' },
  } })).json();
  await turn(await designPng());
  const candidateId = (await get('/jobs/' + change.id)).json().result.variantId;
  const applied = await post('/candidates/apply', { ...target, candidateId, requestId: 'choose' });
  assert.equal(applied.statusCode, 201);
  const job = (await retry()).json();
  await turn(await white(40, 80));
  const details = (await get('/refinements/' + job.id)).json();
  assert.equal(details.operation.region.width, 40);
  const replacement = details.job.result.variantId;
  const item = (await get('/candidates/' + replacement)).json();
  assert.equal(item.superseded, false);
  assert.equal(item.variantId, candidateId);
  assert.equal(item.artwork.prompt, 'garden');
  assert.equal(item.artwork.settings.inputVariantId, 'left-1');
  const legacy = (await retry()).json();
  db.write(tx => {
    tx.run("UPDATE refinements SET spec=json_remove(spec,'$.prior') WHERE job=?", legacy.id);
    tx.run('UPDATE worker_jobs SET refinement_version=1900 WHERE id=?', legacy.id);
  });
  await backupPoint(dir, memoryStore());
  await turn(await white(40, 80));
  const repeated = (await get('/jobs/' + legacy.id)).json().result.variantId;
  const previous = (await get('/candidates/' + repeated)).json().artwork;
  assert.equal(previous.prompt, 'garden');
  assert.equal(previous.settings.inputVariantId, 'left-1');
  const chosen = await post('/candidates/apply', { requestId: 'accept', elementId: 'left',
    candidateId: replacement, revisionId: item.currentRevision, variantId: item.current });
  assert.equal(chosen.statusCode, 201, chosen.body);
});

const methods = [
  ['flux-variant', 'v4', 'design-v2', 'flux1-dev-fp8.safetensors'],
  ['flux-control', 'v1', 'design-control-v1', 'flux1-dev-fp8.safetensors'],
  ['flux-kontext', 'v1', 'design-kontext-v1', 'flux1-dev-kontext_fp8_scaled.safetensors'],
] as const;

for (const [family, version, processing, model] of methods) {
  test(family + ' binds before direct color, repeats the reference and survives restore', async t => {
    let seed = 37;
    const { post, get, target, db, dir, artworkRoot, scope, hosted } = await fixture(t, {}, { family, seed: () => seed++ });
    const { projectId } = scope;
    const request = { requestId: 'color', payload: { kind: 'refine', ...target,
      change: { kind: 'prompt', prompt: 'Make this red' } } };
    const submit = () => post('/refinements', request);
    const job = (await submit()).json();
    const saved = (id: string) => db.read(tx => frozen(tx, projectId, id));
    const spec = saved(job.id);
    assert.deepEqual(spec.workflow, { id: family, version });
    assert.deepEqual(spec.designInput, spec.parent);
    assert.deepEqual(spec.designRun, { model, processing, seed: 37 });
    assert.equal((await submit()).json().id, job.id);
    const worker = creativeWorker(db, artworkRoot, { localRedesign: true });
    const turn = async (id: string, expectedSeed: number) => {
      const server = await endpoint(t, await designPng(), 'flux1-dev-fp8.safetensors');
      await runTurn(db, worker.provider(server.origin), {
        ...worker.handler,
        async prepare(job, result) {
          const layer = result.layer!;
          const corrupt: OperationResult[] = [
            { ...result, model: 'other' }, { ...result, workflow: { ...result.workflow, version: 'other' } },
            { ...result, workflow: { id: 'other', version } },
            ...[{ processing: 'other' }, { seed: expectedSeed + 1 }, { render: result.dimensions },
              { settings: { ...layer.settings, guidance: 0 } },
              { settings: { ...layer.settings, referenceMaskId: 'other' } },
            ].map(change => ({ ...result, layer: { ...layer, ...change } })),
          ];
          for (const bad of corrupt) {
            assert.deepEqual(await worker.handler.prepare(job, bad), { kind: 'blocked', reason: 'rejected_output' });
          }
          return worker.handler.prepare(job, result);
        },
      });
      const result = db.read(tx => getJob(tx, projectId, id))!;
      assert.equal(result.state, 'completed');
      assert.equal((await server.submitted).prompt['6']!.inputs.seed, expectedSeed);
      const art = db.read(tx => getArtwork(tx, projectId, (result.checkpoint as { candidate: string }).candidate));
      assert.deepEqual(art.workflow, spec.workflow);
      assert.equal(art.model, model);
      assert.equal(art.settings.processing, processing);
      assert.equal(art.settings.seed, expectedSeed);
      const visible = (await get('/candidates/' + art.variant.id)).json();
      assert.equal(visible.artwork.settings.seed, undefined);
      assert.deepEqual(art.settings.operation, spec.operation);
      assert.ok(art.references.includes('left-cutout'));
      return art;
    };
    const art = await turn(job.id, 37);
    const issueId = db.write(tx => reportIssue(tx, projectId, job.id, { elementId: 'left', text: 'Check detail' }));
    const retry = { kind: 'retryElement', elementId: 'left', issueId, requestId: 'repeat' };
    const path = '/jobs/' + job.id + '/control';
    if (family !== 'flux-variant') {
      const deny = await hosted();
      assert.equal((await deny('/refinements', request)).statusCode, 409);
      assert.equal((await deny(path, retry)).statusCode, 409);
    }
    const repeat = (await post(path, retry)).json();
    assert.deepEqual(saved(repeat.id).workflow, spec.workflow);
    assert.deepEqual(saved(repeat.id).designInput, spec.designInput);
    assert.deepEqual(saved(repeat.id).operation, spec.operation);
    await turn(repeat.id, 38);
    await checkRestoredDesign(dir, projectId, saved, [job.id, repeat.id]);
    for (const [key, value] of [['model', 'other'], ['settings.processing', 'other'], ['settings.seed', 12],
      ['settings.render.width', 32], ['settings.settings.guidance', 0], ['settings.settings.referenceMaskId', 'other'],
      ['workflow.id', 'other']] as const) {
      db.write(tx => tx.run("UPDATE artwork_variants SET record=json_set(record,?,?) WHERE id=?",
        '$.' + key, value, art.variant.id));
      await assert.rejects(backupPoint(dir, memoryStore()), /refinement/i);
      db.write(tx => tx.run('UPDATE artwork_variants SET record=? WHERE id=?', JSON.stringify(art), art.variant.id));
    }
  });
}

test('trial designs never fall back to an unmasked graph or probe an unconfigured worker', async t => {
  const { db, scope, artworkRoot, post, target } = await fixture(t, {}, { family: 'flux-control', seed: () => 42 });
  const payload = { kind: 'refine', ...target, change: { kind: 'prompt', prompt: 'Add stripes' } };
  const job = (await post('/refinements', { requestId: 'test', payload })).json();
  const spec = db.read(tx => frozen(tx, scope.projectId, job.id));
  for (const id of ['flux-control', 'flux-kontext']) {
    const unregistered = { ...spec, workflow: { id, version: 'v1' }, parent: { ...spec.parent, maskId: undefined } };
    assert.throws(() => db.read(tx => bindDesign(tx, scope.projectId, unregistered)));
  }
  const worker = creativeWorker(db, artworkRoot);
  let traffic = 0;
  await runTurn(db, { async available() { traffic++; return true; }, async run() { traffic++; throw new Error(); } },
    worker.handler);
  assert.equal(traffic, 0);
  assert.equal(db.read(tx => getJob(tx, scope.projectId, job.id))?.blockedReason, 'unknown_workflow');
});

test('hosted API rejects client routing fields and worker rejects a substituted v4 model', async t => {
  const { db, scope, post, target, turn } = await fixture(t);
  const request = { requestId: 'model', payload: { kind: 'refine', ...target,
    change: { kind: 'prompt', prompt: 'Add stripes' } } };
  for (const field of [{ family: 'flux-control' }, { localRedesign: true }, { seed: 37 }, { graph: {} },
    { workflow: { id: 'flux-kontext', version: 'v1' } }]) {
    assert.equal((await post('/refinements', { ...request, ...field })).statusCode, 400);
  }
  const success = (await post('/refinements', { ...request, requestId: 'ordinary' })).json();
  await turn(await designPng());
  assert.equal(db.read(tx => getJob(tx, scope.projectId, success.id))?.state, 'completed');
  const job = (await post('/refinements', request)).json();
  await turn(await designPng(), undefined, result => { result.model = 'unexpected'; });
  assert.equal(db.read(tx => getJob(tx, scope.projectId, job.id))?.blockedReason, 'rejected_output');
});

for (const family of ['flux-control', 'flux-kontext'] as const) {
  test(family + ' denies hosted retry and upgrade and requires explicit same-family upgrade locally', async t => {
    const local: LocalDesign = { family, seed: () => 97 };
    const { db, artworkRoot, scope, target, post, get, hosted, dir } = await fixture(t, {}, local);
    const { projectId } = scope;
    const payload = { kind: 'refine', ...target, change: { kind: 'prompt', prompt: 'Make this red' } };
    const job = (await post('/refinements', { requestId: 'old', payload })).json();
    const saved = (id: string) => db.read(tx => frozen(tx, projectId, id));
    const spec = saved(job.id);
    const deny = await hosted();
    const path = '/jobs/' + job.id + '/control';
    await post(path, { kind: 'pause' });
    assert.equal((await deny(path, { kind: 'resume' })).statusCode, 409);
    await post(path, { kind: 'resume' });
    db.write(tx => {
      const now = Date.now();
      settle(tx, claimNext(tx, now)!, { kind: 'interrupted' }, {
        canPublish: () => false, publish: () => undefined,
      }, now);
    });
    const retry = { kind: 'retry', acknowledged: true, attempt: 1 };
    assert.equal((await deny(path, retry)).statusCode, 409);
    assert.equal((await post(path, retry)).statusCode, 200);
    assert.deepEqual(saved(job.id), spec);

    const store = memoryStore();
    const point = await backupPoint(dir, store);
    const destination = join(dir, 'restored');
    await mkdir(destination);
    await restorePoint(point, destination, store);
    const restored = openDatabase(join(destination, 'scenaria.sqlite'));
    try {
      assert.equal(restored.read(tx => getJob(tx, projectId, job.id))?.state, 'paused');
      // Simulate requeue outside the API after restore. The worker still has its own boundary.
      restored.write(tx => controlJob(tx, projectId, job.id, { kind: 'resume' }));
      const worker = creativeWorker(restored, join(destination, 'art'));
      const probe = async () => { throw new Error('Probe should never run'); };
      await runTurn(restored, { probe, available: probe, run: probe }, worker.handler);
      assert.equal(restored.read(tx => getJob(tx, projectId, job.id))?.blockedReason, 'unknown_workflow');
    } finally { restored.close(); }

    db.write(tx => tx.run("UPDATE refinements SET spec=json_set(spec,'$.workflow.version','retired') WHERE job=?", job.id));
    const worker = creativeWorker(db, artworkRoot, { localRedesign: true });
    await runTurn(db, undefined, worker.handler);
    const details = (await get('/refinements/' + job.id)).json();
    assert.equal(details.blockedReason, 'unknown_workflow');
    assert.equal(details.canUpgrade, true);
    local.family = 'flux-variant';
    const upgrade = { requestId: 'upgrade', upgradeOf: job.id, payload };
    assert.equal((await post('/refinements', upgrade)).statusCode, 409);
    const explicit = { ...upgrade, workflow: 'latest' };
    assert.equal((await deny('/refinements', explicit)).statusCode, 409);
    const replacement = (await post('/refinements', explicit)).json();
    assert.deepEqual(saved(replacement.id), spec);
  });
}

test('changed reference or processing blocks before dispatch, including a cross-family substitution', async t => {
  const { db, scope, artworkRoot, post, target } = await fixture(t, {}, { family: 'flux-control', seed: () => 42 });
  const worker = creativeWorker(db, artworkRoot, { localRedesign: true });
  for (const [key, value] of [['designInput.maskId', 'right-cutout'], ['workflow.id', 'flux-kontext'],
    ['designRun.processing', 'design-v2'], ['designRun.model', 'other'], ['operation.prompt', 'other']]) {
    const payload = { kind: 'refine', ...target, change: { kind: 'prompt', prompt: 'Add stripes' } };
    const job = (await post('/refinements', { requestId: randomUUID(), payload })).json();
    db.write(tx => tx.run('UPDATE refinements SET spec=json_set(spec,?,?) WHERE job=?', '$.' + key, value!, job.id));
    let traffic = 0;
    const probe = async () => { traffic++; throw new Error('Unexpected traffic'); };
    await runTurn(db, { probe, available: probe, run: probe }, worker.handler);
    assert.equal(traffic, 0, key);
    assert.equal(db.read(tx => getJob(tx, scope.projectId, job.id))?.blockedReason, 'invalid_artwork');
  }
});

async function queuedDesignRepeat(t: TestContext, family: LocalDesign['family']) {
  const f = await fixture(t, {}, { family, seed: () => 71 });
  const { db, target, scope: { projectId }, post, artworkRoot } = f;
  const payload = { kind: 'refine', ...target, change: { kind: 'prompt', prompt: 'Make this red' } };
  const original = (await post('/refinements', { requestId: 'source', payload })).json();
  const worker = creativeWorker(db, artworkRoot, { localRedesign: true });
  const render = async (job: string) => {
    const server = await endpoint(t, await designPng(), 'flux1-dev-fp8.safetensors');
    assert.ok(await runTurn(db, worker.provider(server.origin), worker.handler));
    const result = db.read(tx => getJob(tx, projectId, job))!;
    assert.equal(result.state, 'completed');
    return db.read(tx => getArtwork(tx, projectId, (result.checkpoint as { candidate: string }).candidate));
  };
  const art = await render(original.id);
  const issueId = db.write(tx => reportIssue(tx, projectId, original.id, { elementId: 'left', text: 'Check detail' }));
  const path = '/jobs/' + original.id + '/control';
  const action = { kind: 'retryElement', elementId: 'left', issueId };
  const repeat = (await post(path, { ...action, requestId: 'repeat' })).json();
  const blockedTurn = async (reason: string) => {
    let calls = 0;
    const probe = async () => { calls++; throw new Error('Unexpected traffic'); };
    assert.ok(await runTurn(db, { probe, available: probe, run: probe }, worker.handler));
    assert.equal(calls, 0);
    const job = db.read(tx => getJob(tx, projectId, repeat.id))!;
    assert.equal(job.state, 'blocked');
    assert.equal(job.blockedReason, reason);
  };
  return { ...f, art, original, repeat, path, action, render, blockedTurn };
}

for (const family of ['flux-control', 'flux-kontext'] as const) {
  test(family + ' explicitly upgrades a retired trial issue repeat only with intact evidence', async t => {
    const { art, db, original, repeat, get, post, path, action, render, blockedTurn, scope, hosted } =
      await queuedDesignRepeat(t, family);
    const saved = (id: string) => db.read(tx => frozen(tx, scope.projectId, id));
    const old = saved(original.id);
    const retire = (job: string) => db.write(tx => tx.run(
      "UPDATE refinements SET spec=json_set(spec,'$.workflow.version','retired') WHERE job=?", job));
    retire(original.id);
    retire(repeat.id);
    const retired = { ...art, workflow: { id: family, version: 'retired' } };
    const store = (record: Artwork) => db.write(tx => tx.run('UPDATE artwork_variants SET record=? WHERE id=?',
      JSON.stringify(record), art.variant.id));
    store(retired);
    await blockedTurn('unknown_workflow');
    const details = async () => (await get('/refinements/' + repeat.id)).json();
    const latest = { ...action, requestId: 'upgrade', workflow: 'latest', upgradeOf: repeat.id };
    assert.equal((await details()).canUpgrade, true);
    assert.equal((await post(path, { ...action, requestId: 'implicit' })).statusCode, 404);
    const attempt = await post(path, { ...latest, requestId: 'first-upgrade' });
    assert.equal(attempt.statusCode, 200);
    db.write(tx => controlJob(tx, scope.projectId, attempt.json().id, { kind: 'cancel' }));
    const deny = await hosted();
    assert.equal((await deny(path, latest)).statusCode, 409);
    const settings = retired.settings.settings as Record<string, string>;
    for (const change of [{ model: 'other' }, { prompt: 'other' },
      { references: art.references.filter(id => id !== 'left-cutout') },
      ...[{ seed: 0 }, { processing: 'design-v2' }, { originalId: 'other' }, { designVariantId: 'left-2' }, { inputVariantId: 'left-2' },
        { render: { width: 16, height: 16 } }, { segmenter: 'other' },
        { settings: { ...settings, referenceMaskId: 'right-cutout' } },
        { settings: { ...settings, positivePrompt: 'other' } },
        { settings: { ...settings, [family === 'flux-control' ? 'checkpoint' : 'unet']: 'other' } },
      ].map(delta => ({ settings: { ...retired.settings, ...delta } }))]) {
      store({ ...retired, ...change });
      assert.equal((await details()).canUpgrade, false);
      assert.equal((await post(path, latest)).statusCode, 404);
    }
    store(retired);
    db.write(tx => tx.run("UPDATE refinements SET spec=json_remove(spec,'$.designRun') WHERE job=?", original.id));
    assert.equal((await details()).canUpgrade, false);
    assert.equal((await post(path, latest)).statusCode, 404);
    db.write(tx => tx.run('UPDATE refinements SET spec=? WHERE job=?',
      JSON.stringify({ ...old, workflow: retired.workflow }), original.id));
    const upgraded = await post(path, latest);
    assert.equal(upgraded.statusCode, 200);
    const next = saved(upgraded.json().id);
    assert.deepEqual(next.workflow, old.workflow);
    assert.deepEqual(next.designInput, old.designInput);
    assert.deepEqual(next.operation, old.operation);
    assert.equal((await details()).canUpgrade, false);
    assert.equal((await render(upgraded.json().id)).settings.designVariantId, old.parent.id);
  });
}

test('a frozen issue with an incompatible source workflow blocks without probing', async t => {
  const { db, art, blockedTurn } = await queuedDesignRepeat(t, 'flux-variant');
  db.write(tx => tx.run("UPDATE artwork_variants SET record=json_set(record,'$.workflow.id','biref-cut') WHERE id=?",
    art.variant.id));
  await blockedTurn('invalid_artwork');
});

test('an unregistered harness v4 workflow blocks as unknown before probing', async t => {
  const { db, repeat, blockedTurn } = await queuedDesignRepeat(t, 'flux-variant');
  db.write(tx => tx.run("UPDATE refinements SET spec=json_set(spec,'$.workflow.version','retired') WHERE job=?", repeat.id));
  await blockedTurn('unknown_workflow');
});

async function comparisonFixture(t: TestContext, localComparison = true, unmasked = false) {
  const f = await fixture(t, { localComparison, unmasked });
  const action = { ...f.target, actionId: 'surface', intent: 'appearance', prompt: 'Make this red' };
  const submit = (fields: object = {}) => f.post('/comparisons', { ...action, ...fields });
  return { ...f, action, submit };
}

test('comparison commits once, replays after edits and validates only new actions against live selection', async t => {
  const { db, get, post, scope, action, submit, stranger, hosted } = await comparisonFixture(t);
  assert.equal((await post('/comparisons', action, stranger)).statusCode, 404);
  const readiness = (await get('/comparisons')).json();
  assert.equal(readiness.enabled, true);
  assert.match(readiness.limit, /figures.*structural/i);
  assert.ok(readiness.eligible.some((item: typeof action) => item.variantId === 'left-1'));
  for (const fields of [{ intent: undefined }, { intent: 'structure' }, { seed: 1 }, { family: 'flux-control' },
    { model: 'other' }, { workflow: 'latest' }, { prompt: ' ' }]) {
    assert.equal((await submit(fields)).statusCode, 400);
  }
  assert.equal((await submit({ variantId: 'left-2' })).statusCode, 404);
  assert.equal((await submit({ elementId: 'frame', variantId: 'frame-1' })).statusCode, 404);
  const before = (await get('/jobs')).json();
  db.write(tx => tx.run(`CREATE TRIGGER fail_second BEFORE INSERT ON worker_jobs
    WHEN (SELECT count(*) FROM worker_jobs)=1 BEGIN SELECT RAISE(ABORT,'second enqueue'); END`));
  assert.equal((await submit()).statusCode, 500);
  db.write(tx => tx.run('DROP TRIGGER fail_second'));
  assert.deepEqual((await get('/jobs')).json(), before);
  assert.equal(db.read(tx => tx.all('SELECT * FROM refinements')).length, 0);
  const [a, b] = await Promise.all([submit(), submit()]);
  assert.equal(a.statusCode, 201);
  const receipt = a.json();
  assert.deepEqual(receipt, b.json());
  assert.deepEqual(receipt.request, action);
  const [first, second] = receipt.members;
  assert.notEqual(first.jobId, second.jobId);
  assert.notEqual(first.requestId, second.requestId);
  assert.deepEqual([first.workflow, second.workflow], [{ id: 'flux-control', version: 'v1' },
    { id: 'flux-kontext', version: 'v1' }]);
  const snapshot = (await get('/jobs')).json();
  assert.deepEqual(snapshot.comparisons, [receipt]);
  assert.ok(JobSnapshot.safeParse(snapshot).success);
  assert.ok(!JobSnapshot.safeParse({ ...snapshot, comparisons: [] }).success);
  assert.ok(!JobSnapshot.safeParse({ ...snapshot, jobs: snapshot.jobs.slice(1) }).success);
  const broken = structuredClone(snapshot);
  broken.chat.entries[0].comparisonId = 'misdirected';
  assert.ok(!JobSnapshot.safeParse(broken).success);
  assert.equal(snapshot.jobs.length, 2);
  assert.equal(snapshot.chat.entries.length, 2);
  const specs = [first, second].map(({ jobId }, i) => {
    assert.equal(snapshot.jobs[i].comparisonId, 'surface');
    assert.equal(snapshot.chat.entries[i].comparisonId, 'surface');
    assert.equal(snapshot.chat.entries[i].jobId, jobId);
    const spec = db.read(tx => frozen(tx, scope.projectId, jobId));
    assert.deepEqual(spec.designInput, spec.parent);
    assert.equal(spec.designInput?.maskId, 'left-cutout');
    assert.deepEqual(spec.workflow, receipt.members[i].workflow);
    return spec;
  });
  assert.deepEqual(specs[0]!.parent, specs[1]!.parent);
  assert.equal(specs[0]!.designRun!.seed, specs[1]!.designRun!.seed);
  const [edit, replay] = await Promise.all([post('/scene/commands', { command: { target: 'left', commandId: 'move',
    expectedRevision: action.revisionId, edit: { type: 'MoveElement', position: { x: 71, y: 130 } } } }), submit()]);
  assert.equal(edit.statusCode, 201, edit.body);
  assert.deepEqual(replay.json(), receipt);
  assert.deepEqual((await submit()).json(), receipt);
  assert.equal((await submit({ prompt: 'Different' })).statusCode, 409);
  assert.equal((await submit({ actionId: 'new' })).statusCode, 409);
  assert.equal((await (await hosted())('/comparisons', action)).statusCode, 409);
  assert.equal((await get('/jobs')).json().jobs.length, 2);
});

test('comparison requires independent API and worker opt-ins including after restore', async t => {
  const { post, get, hosted, db, artworkRoot, scope, submit, action, dir } = await comparisonFixture(t);
  const { projectId } = scope;
  const [control, kontext] = (await submit()).json().members;
  const deny = await hosted();
  const path = '/jobs/' + control.jobId + '/control';
  await post(path, { kind: 'pause' });
  assert.equal((await deny(path, { kind: 'resume' })).statusCode, 409);
  assert.equal((await deny('/comparisons', { ...action, actionId: 'fresh' })).statusCode, 409);
  assert.equal((await post(path, { kind: 'resume' })).statusCode, 200);
  const store = memoryStore();
  const point = await backupPoint(dir, store);
  const destination = join(dir, 'restored');
  await mkdir(destination);
  await restorePoint(point, destination, store);
  const restored = openDatabase(join(destination, 'scenaria.sqlite'));
  let traffic = 0;
  const probe = async (): Promise<never> => { traffic++; throw new Error('unexpected traffic'); };
  try {
    restored.write(tx => controlJob(tx, projectId, control.jobId, { kind: 'resume' }));
    const worker = creativeWorker(restored, join(destination, 'art'), { localRedesign: true });
    await runTurn(restored, { probe, available: probe, run: probe }, worker.handler);
    assert.equal(restored.read(tx => getJob(tx, projectId, control.jobId))?.blockedReason, 'unknown_workflow');
  } finally { restored.close(); }
  await runTurn(db, { probe, available: probe, run: probe }, creativeWorker(db, artworkRoot).handler);
  assert.equal(traffic, 0);
  assert.equal((await get('/jobs/' + kontext.jobId)).json().state, 'blocked');
  assert.equal((await get('/refinements/' + kontext.jobId)).json().canUpgrade, false);
  assert.equal((await post('/refinements', { requestId: 'upgrade', upgradeOf: kontext.jobId, workflow: 'latest',
    payload: { kind: 'refine', ...actionTarget(action), change: { kind: 'prompt', prompt: action.prompt } } })).statusCode, 409);
  await assert.rejects(createApi({ db, artworkRoot, key: randomBytes(32), origin: 'https://hosted.example',
    localComparison: true }), /local API/);
});

test('comparison owners can stop running work and dismiss interruptions without dispatch permission', async t => {
  const { db, artworkRoot, submit, hosted, post, stranger, dir } = await comparisonFixture(t);
  const [a, b] = (await submit()).json().members;
  const withoutTrial = await hosted();
  const path = (job: string) => '/jobs/' + job + '/control';
  const worker = creativeWorker(db, artworkRoot, { localComparison: true });
  const claim = () => db.write(tx => claimNext(tx, Date.now()))!;
  const running = claim();
  assert.equal(running.id, a.jobId);
  assert.equal(claim().id, b.jobId);
  assert.equal((await post(path(a.jobId), { kind: 'pause' }, stranger)).statusCode, 404);
  const pause = await withoutTrial(path(a.jobId), { kind: 'pause' });
  assert.equal(pause.statusCode, 200);
  assert.equal(pause.json().pauseRequested, true);
  assert.equal((await withoutTrial(path(b.jobId), { kind: 'cancel' })).json().state, 'cancelled');
  assert.equal((await withoutTrial(path(a.jobId), { kind: 'resume' })).statusCode, 409);
  assert.equal(db.write(tx => settle(tx, running, { kind: 'yield' }, worker.handler, Date.now()))?.state, 'paused');
  assert.equal((await withoutTrial(path(a.jobId), { kind: 'resume' })).statusCode, 409);

  // Only the opted-in API can resume the paused job. Simulate losing its worker.
  assert.equal((await post(path(a.jobId), { kind: 'resume' })).statusCode, 200);
  const resumed = claim();
  db.write(tx => settle(tx, resumed, { kind: 'interrupted' }, worker.handler, Date.now()));
  const retry = { kind: 'retry', acknowledged: true, attempt: 1 };
  assert.equal((await withoutTrial(path(a.jobId), retry)).statusCode, 409);
  assert.equal((await withoutTrial(path(a.jobId), { kind: 'dismiss', attempt: 2 })).statusCode, 409);
  const dismissed = await withoutTrial(path(a.jobId), { kind: 'dismiss', attempt: 1 });
  assert.equal(dismissed.json().state, 'cancelled');
  assert.equal((await withoutTrial(path(a.jobId), { kind: 'pause' })).statusCode, 409);
  let calls = 0;
  const unexpected = async (): Promise<never> => { calls++; throw new Error('unexpected provider traffic'); };
  assert.equal(await runTurn(db, { probe: unexpected, available: unexpected, run: unexpected }, worker.handler), false);
  assert.equal(calls, 0);
  await backupPoint(dir, memoryStore());
});

test('comparison worker rejects simultaneous single-family and paired modes', async t => {
  const { db, artworkRoot } = await comparisonFixture(t);
  assert.throws(() => creativeWorker(db, artworkRoot, { localRedesign: true, localComparison: true }),
    /only one local design mode/);
});

function actionTarget({ revisionId, elementId, variantId }: { revisionId: string; elementId: string; variantId: string }) {
  return { revisionId, elementId, variantId };
}

test('comparison keeps receipt order when both succeed with Kontext first', async t => {
  const { db, artworkRoot, submit, post, get, hosted, target, dir } = await comparisonFixture(t);
  const receipt = (await submit()).json();
  const [control, kontext] = receipt.members;
  const path = '/jobs/' + control.jobId + '/control';
  const worker = creativeWorker(db, artworkRoot, { localComparison: true });
  const server = await redesignProvider(true);
  t.after(server.close);
  const turn = () => runTurn(db, worker.provider(server.origin), worker.handler);
  assert.equal((await post(path, { kind: 'pause' })).statusCode, 200);
  await turn();
  const first = (await get('/jobs/' + kontext.jobId)).json();
  assert.equal(first.state, 'completed');
  assert.equal((await (await hosted())('/candidates/apply', {
    ...target, requestId: 'denied', candidateId: first.result.variantId,
  })).statusCode, 409);
  assert.equal((await post(path, { kind: 'resume' })).statusCode, 200);
  await turn();
  const snapshot = JobSnapshot.parse((await get('/jobs')).json());
  assert.deepEqual(snapshot.comparisons, [receipt]);
  assert.deepEqual(snapshot.jobs.map(j => j.id), [control.jobId, kontext.jobId]);
  assert.deepEqual(snapshot.jobs.map(j => j.state), ['completed', 'completed']);
  assert.deepEqual(server.methods, ['ReferenceLatent', 'ControlNetApplyAdvanced']);
  assert.deepEqual(snapshot.jobs[1]?.result, first.result);
  assert.equal(await turn(), false);
  await backupPoint(dir, memoryStore());
});

test('comparison publishes Kontext first, retains a tight result and never retries it as an issue', async t => {
  const { db, dir, scope, artworkRoot, submit, get, post, action } = await comparisonFixture(t);
  const { projectId } = scope;
  const receipt = (await submit()).json();
  const [control, kontext] = receipt.members;
  const path = (id: string) => '/jobs/' + id + '/control';
  await post(path(control.jobId), { kind: 'pause' });
  const worker = creativeWorker(db, artworkRoot, { localComparison: true });
  const read = (id: string) => db.read(tx => getJob(tx, projectId, id))!;
  const seed = db.read(tx => frozen(tx, projectId, control.jobId)).designRun!.seed;
  const server = await endpoint(t, await designPng(), 'flux1-dev-fp8.safetensors');
  await runTurn(db, worker.provider(server.origin), { ...worker.handler, prepare(job, result) {
    result.layer!.lightingClearance = 'tight';
    return worker.handler.prepare(job, result);
  } });
  assert.equal(read(kontext.jobId).state, 'completed');
  assert.equal((await server.submitted).prompt['6']!.inputs.seed, seed);
  const result = (await get('/jobs/' + kontext.jobId)).json().result;
  const art = db.read(tx => getArtwork(tx, projectId, result.variantId));
  assert.equal(art.settings.seed, seed);
  assert.deepEqual(art.workflow, kontext.workflow);
  const issue = db.read(tx => tx.get('SELECT issue FROM project_chat WHERE issue IS NOT NULL'))!;
  assert.ok(issue.issue);
  const warning = (await get('/jobs')).json().chat.entries.at(-1);
  assert.equal(warning.message.kind, 'comparisonIssue');
  assert.equal(warning.message.issueId, issue.issue);
  assert.equal(warning.comparisonId, action.actionId);
  assert.equal((await post(path(kontext.jobId), { kind: 'retryElement', elementId: 'left',
    issueId: issue.issue, requestId: 'repeat' })).statusCode, 409);
  await post(path(control.jobId), { kind: 'resume' });
  await runTurn(db, undefined, worker.handler);
  assert.equal(read(control.jobId).state, 'waiting');
  const attempts: number[] = [];
  const provider: ImageOperations = { available: async () => true, async run(input) {
    attempts.push(input.seed!);
    throw { kind: 'failed' };
  } };
  for (let i = 0; i < 3; i++) await runTurn(db, provider, worker.handler, { now: () => Date.now() + 5000 });
  assert.deepEqual(attempts, [seed, seed, seed]);
  assert.equal(read(control.jobId).state, 'failed');
  assert.deepEqual((await submit()).json(), receipt);
  assert.equal(await runTurn(db, provider, worker.handler), false);
  const other = (await submit({ actionId: 'new' })).json();
  assert.notEqual(other.members[0].jobId, control.jobId);
  assert.notEqual(db.read(tx => frozen(tx, projectId, other.members[0].jobId)).designRun!.seed, seed);
  const applied = await post('/candidates/apply', { requestId: 'keep', ...actionTarget(action), candidateId: result.variantId });
  assert.equal(applied.statusCode, 201, applied.body);
  assert.deepEqual((await submit()).json(), receipt);
  assert.equal((await submit({ actionId: 'stale', revisionId: applied.json().scene.revisionId })).statusCode, 404);
  await backupPoint(dir, memoryStore());
  db.write(tx => tx.run("UPDATE artwork_variants SET record=json_set(record,'$.settings.seed',?) WHERE id=?",
    seed + 1, result.variantId));
  await assert.rejects(backupPoint(dir, memoryStore()), /refinement/i);
});

test('comparison rejects a lost group before dispatch and during recovery', async t => {
  const { db, dir, scope, artworkRoot, submit } = await comparisonFixture(t);
  const [first] = (await submit()).json().members;
  db.write(tx => tx.run('DELETE FROM comparison_groups'));
  assert.equal((await submit()).statusCode, 409);
  await assert.rejects(backupPoint(dir, memoryStore()), /refinement/i);
  const worker = creativeWorker(db, artworkRoot, { localComparison: true });
  let calls = 0;
  const probe = async (): Promise<never> => { calls++; throw new Error('unexpected traffic'); };
  await runTurn(db, { probe, available: probe, run: probe }, worker.handler);
  assert.equal(calls, 0);
  assert.equal(db.read(tx => getJob(tx, scope.projectId, first.jobId))?.blockedReason, 'invalid_artwork');
});

for (const mode of [{ localComparison: true }, { localControl: true }, {}]) {
  test('trial ' + JSON.stringify(mode) + ' preserves ordinary v4 and offline direct color', async t => {
    const { target, get, post, db, scope, artworkRoot } = await fixture(t, mode);
    if (!mode.localComparison && !mode.localControl) {
      assert.equal((await post('/comparisons', {})).statusCode, 409);
      assert.equal((await get('/comparisons')).json().enabled, false);
    }
    const worker = creativeWorker(db, artworkRoot, mode);
    for (const [prompt, id, version] of [['Make this red', 'guided-color', 'v1'], ['Hammered bronze', 'flux-variant', 'v4']]) {
      const job = (await post('/refinements', { requestId: randomUUID(), payload: {
        kind: 'refine', ...target, change: { kind: 'prompt', prompt },
      } })).json();
      const spec = db.read(tx => frozen(tx, scope.projectId, job.id));
      assert.deepEqual(spec.workflow, { id, version });
      assert.equal(spec.designRun, undefined);
      await runTurn(db, undefined, worker.handler);
      assert.equal((await get('/jobs/' + job.id)).json().state, id === 'guided-color' ? 'completed' : 'waiting');
    }
  });
}

test('comparison excludes unmasked props and refuses browser opt-in', async t => {
  const { submit, get } = await comparisonFixture(t, true, true);
  assert.equal((await submit()).statusCode, 404);
  assert.equal((await submit({ localComparison: true })).statusCode, 400);
  assert.equal((await get('/comparisons')).json().eligible.some((e: { elementId: string }) => e.elementId === 'left'), false);
  assert.equal((await get('/jobs')).json().jobs.length, 0);
});

test('comparison validates backlinks, receipts and both inputs at restore and dispatch', async t => {
  const { submit, db, dir, scope, artworkRoot } = await comparisonFixture(t);
  const { projectId } = scope;
  const [a, b] = (await submit()).json().members;
  const worker = creativeWorker(db, artworkRoot, { localComparison: true });
  const job = db.read(tx => getJob(tx, projectId, a.jobId))!;
  const rows = db.read(tx => ({
    group: tx.get('SELECT * FROM comparison_groups')!,
    job: tx.get('SELECT job FROM worker_jobs WHERE id=?', b.jobId)!,
    spec: tx.get('SELECT request,spec FROM refinements WHERE job=?', b.jobId)!,
    chat: tx.get("SELECT * FROM project_chat WHERE entry ->> '$.jobId'=?", b.jobId)!,
  }));
  await backupPoint(dir, memoryStore());
  for (const sql of [
    "UPDATE comparison_groups SET seed=seed+1",
    "UPDATE comparison_groups SET receipt=json_set(receipt,'$.members',json_array(receipt -> '$.members[1]',receipt -> '$.members[0]'))",
    "UPDATE comparison_groups SET receipt=json_set(receipt,'$.members[1].jobId',receipt ->> '$.members[0].jobId')",
    "UPDATE comparison_groups SET receipt=json_set(receipt,'$.members[1].requestId','wrong')",
    "UPDATE worker_jobs SET job=json_remove(job,'$.comparisonId') WHERE id=?",
    "UPDATE refinements SET spec=json_remove(spec,'$.comparisonId') WHERE job=?",
    "UPDATE refinements SET request=json_set(request,'$.workflow','latest') WHERE job=?",
    "UPDATE refinements SET spec=json_set(spec,'$.parent.effects.shadow','other') WHERE job=?",
    "UPDATE refinements SET spec=json_set(spec,'$.designRun.seed',1+(spec ->> '$.designRun.seed')) WHERE job=?",
    "UPDATE refinements SET spec=json_set(spec,'$.designInput.maskId','right-cutout') WHERE job=?",
    "UPDATE project_chat SET entry=json_set(entry,'$.comparisonId','other') WHERE entry ->> '$.jobId'=?",
  ]) {
    db.write(tx => tx.run(sql, ...sql.includes('?') ? [b.jobId] : []));
    assert.ok('local' in worker.handler.input(job), sql);
    await assert.rejects(backupPoint(dir, memoryStore()), /refinement|chat/i, sql);
    db.write(tx => {
      tx.run('UPDATE comparison_groups SET receipt=?,seed=?', rows.group.receipt!, rows.group.seed!);
      tx.run('UPDATE worker_jobs SET job=? WHERE id=?', rows.job.job!, b.jobId);
      tx.run('UPDATE refinements SET request=?,spec=? WHERE job=?', rows.spec.request!, rows.spec.spec!, b.jobId);
      tx.run('UPDATE project_chat SET entry=? WHERE sequence=?', rows.chat.entry!, rows.chat.sequence!);
    });
  }
  assert.ok('operation' in worker.handler.input(job));
  const server = await endpoint(t, await designPng(), 'flux1-dev-fp8.safetensors');
  await runTurn(db, worker.provider(server.origin), { ...worker.handler, async prepare(job, result) {
    const prepared = await worker.handler.prepare(job, result);
    assert.equal(prepared.kind, 'advance');
    db.write(tx => tx.run('UPDATE comparison_groups SET seed=seed+1'));
    return prepared;
  } });
  assert.equal(db.read(tx => getJob(tx, projectId, a.jobId))?.state, 'blocked');
  assert.equal(db.read(tx => tx.all('SELECT * FROM job_results')).length, 0);
});

test('comparison resumes acknowledged interruptions independently and groups paged openings by action', async t => {
  const { submit, post, get, db, scope, artworkRoot, dir } = await comparisonFixture(t);
  const [a, b] = (await submit()).json().members;
  await submit({ actionId: 'same-text' });
  const pages = [];
  let before = '';
  do {
    const page = (await get('/chat?limit=1' + before)).json();
    pages.unshift(...page.entries);
    before = page.before ? '&before=' + page.before : '';
  } while (before);
  assert.equal(pages.length, 4);
  assert.deepEqual(groupComparisonPrompts(pages).map(entry => entry.comparisonId), ['surface', 'same-text']);
  const worker = creativeWorker(db, artworkRoot, { localComparison: true });
  const interrupt: ImageOperations = { available: async () => true, run: async () => { throw new Error('lost'); } };
  for (const member of [a, b]) {
    await runTurn(db, interrupt, worker.handler);
    assert.equal(db.read(tx => getJob(tx, scope.projectId, member.jobId))?.state, 'interrupted');
  }
  const retry = { kind: 'retry', attempt: 1, acknowledged: true };
  const control = (job: string, body: object) => post('/jobs/' + job + '/control', body);
  assert.equal((await control(a.jobId, { ...retry, acknowledged: false })).statusCode, 400);
  assert.equal((await control(a.jobId, retry)).json().attempt, 2);
  assert.equal((await control(a.jobId, retry)).statusCode, 409);
  assert.equal((await control(b.jobId, { kind: 'dismiss', attempt: 1 })).json().state, 'cancelled');
  assert.equal((await control(b.jobId, retry)).statusCode, 409);
  assert.equal((await control(a.jobId, { kind: 'cancel' })).json().state, 'cancelled');
  assert.equal((await get('/jobs')).json().comparisons.length, 2);
  await backupPoint(dir, memoryStore());
});

test('material trial binds one explicit Control job and rejects cross-mode access before traffic', async t => {
  const { db, artworkRoot, get, post, hosted, scope, target, stranger, dir } = await fixture(t, { localControl: true });
  const action = { ...target, actionId: 'single', intent: 'material', prompt: 'Weathered bronze' };
  const submit = (changes = {}) => post('/comparisons', { ...action, ...changes });
  assert.equal((await get('/comparisons')).json().intent, 'material');
  assert.equal((await post('/comparisons', action, stranger)).statusCode, 404);
  assert.equal((await submit({ intent: 'appearance' })).statusCode, 409);
  assert.equal((await submit({ family: 'flux-kontext' })).statusCode, 400);
  assert.equal((await submit({ variantId: 'wrong' })).statusCode, 404);
  const receipt = (await submit()).json();
  assert.deepEqual(receipt.request, action);
  assert.equal(receipt.members.length, 1);
  const [{ jobId, workflow }] = receipt.members;
  assert.deepEqual(workflow, { id: 'flux-control', version: 'v1' });
  assert.deepEqual((await submit()).json(), receipt);
  assert.equal((await submit({ prompt: 'Other' })).statusCode, 409);
  assert.equal((await submit({ actionId: 'concurrent' })).statusCode, 409);
  const ordinary = { requestId: action.actionId, payload: { kind: 'refine', ...target,
    change: { kind: 'prompt', prompt: action.prompt } } };
  assert.equal((await post('/refinements', ordinary)).statusCode, 409);
  const deny = await hosted();
  assert.equal((await deny('/comparisons', action)).statusCode, 409);
  const path = '/jobs/' + jobId + '/control';
  await post(path, { kind: 'pause' });
  assert.equal((await deny(path, { kind: 'resume' })).statusCode, 409);
  assert.equal((await post(path, { kind: 'resume' })).statusCode, 200);
  const job = db.read(tx => getJob(tx, scope.projectId, jobId))!;
  const control = creativeWorker(db, artworkRoot, { localControl: true });
  assert.throws(() => control.provider('http://192.0.2.1:8188'), /loopback/);
  assert.throws(() => creativeWorker(db, artworkRoot, { localControl: true, localComparison: true }), /one local/);
  await assert.rejects(createApi({ db, artworkRoot, key: randomBytes(32), origin: 'https://hosted.example',
    localControl: true }), /local API/);
  await backupPoint(dir, memoryStore());
  assert.ok('operation' in control.handler.input(job));
  db.write(tx => tx.run('UPDATE comparison_groups SET seed=seed+1'));
  assert.ok('local' in control.handler.input(job));
  await assert.rejects(backupPoint(dir, memoryStore()), /refinement/i);
  db.write(tx => tx.run('UPDATE comparison_groups SET seed=seed-1'));
  for (const options of [{}, { localRedesign: true }, { localComparison: true }]) {
    assert.ok('local' in creativeWorker(db, artworkRoot, options).handler.input(job));
  }
  let traffic = 0;
  const probe = async (): Promise<never> => { traffic++; throw new Error('unexpected traffic'); };
  await runTurn(db, { probe, available: probe, run: probe }, creativeWorker(db, artworkRoot, { localComparison: true }).handler);
  assert.equal(traffic, 0);
  assert.equal((await get('/jobs/' + jobId)).json().state, 'blocked');
  assert.equal((await get('/refinements/' + jobId)).json().canUpgrade, false);
  assert.equal((await post('/refinements', { ...ordinary, requestId: 'upgrade', upgradeOf: jobId, workflow: 'latest' })).statusCode, 409);
  assert.equal((await submit({ actionId: 'fresh', prompt: 'Copper' })).statusCode, 201);
  assert.equal((await get('/jobs')).json().jobs.length, 2);
});

test('material trial reuses the interrupted seed, enforces locks and preserves selection receipts', async t => {
  const { db, artworkRoot, get, post, hosted, scope, target, dir } = await fixture(t, { localControl: true });
  const action = { ...target, actionId: 'material', intent: 'material', prompt: 'Weathered bronze' };
  const receipt = (await post('/comparisons', action)).json();
  const [{ jobId }] = receipt.members;
  const worker = creativeWorker(db, artworkRoot, { localControl: true });
  const fake = await redesignProvider(true);
  t.after(fake.close);
  const seed = db.read(tx => frozen(tx, scope.projectId, jobId)).designRun!.seed;
  const path = '/jobs/' + jobId + '/control';
  await runTurn(db, { available: async () => true, async run(input) {
    assert.equal(input.seed, seed);
    throw new Error('lost response');
  } }, worker.handler);
  assert.equal((await get('/jobs/' + jobId)).json().state, 'interrupted');
  const deny = await hosted();
  const retry = { kind: 'retry', attempt: 1, acknowledged: true };
  assert.equal((await deny(path, retry)).statusCode, 409);
  assert.equal((await post(path, retry)).statusCode, 200);
  await runTurn(db, worker.provider(fake.origin), worker.handler);
  assert.deepEqual(fake.seeds, [seed]);
  const candidateId = (await get('/jobs/' + jobId)).json().result.variantId;
  const apply = { ...target, requestId: 'apply', candidateId };
  assert.equal((await deny('/candidates/apply', apply)).statusCode, 409);
  async function lock(value: 'artwork' | null) {
    const result = await post('/scene/commands', { command: { commandId: randomUUID(), target: 'left',
      expectedRevision: apply.revisionId, edit: { type: 'SetLock', lock: value } } });
    assert.equal(result.statusCode, 201);
    return result.json().scene.revisionId;
  }
  const locked = await lock('artwork');
  assert.equal((await post('/candidates/apply', apply)).json().code, 'conflict');
  apply.revisionId = locked;
  const denied = await post('/candidates/apply', apply);
  assert.equal(denied.json().code, 'locked');
  assert.equal((await post('/candidates/apply', { ...apply, confirmation: denied.json().confirmation })).statusCode, 409);
  apply.revisionId = await lock(null);
  const applied = await post('/candidates/apply', apply);
  assert.equal(applied.statusCode, 201);
  assert.deepEqual((await post('/candidates/apply', apply)).json(), applied.json());
  assert.deepEqual((await post('/comparisons', action)).json(), receipt);
  await backupPoint(dir, memoryStore());
});
