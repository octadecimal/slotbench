import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempDisposableSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { readDirection } from '../worker/directions.ts';
import { removalWords } from '../../../libs/scenaria/concept-layers/assembly.ts';
import { planStages, stagesLeft, startState } from '../../../libs/scenaria/splits/stages.ts';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import { z } from 'zod';
import 'tsx/esm';
import { conceptHandler } from '../worker/concepts.ts';
import { runTurn } from '../worker/runner.ts';
import { getArtwork } from '../../../libs/scenaria/artwork/index.ts';
import { conceptWorkflow } from '../../../libs/scenaria/concepts/index.ts';
import { backupPoint, restorePoint, type PrivateStore } from '../hosted/recovery.ts';
import { applyStage, assembleLayers } from '../../../libs/scenaria/splits/stages.ts';
import { clearOpening, assignLayers } from '../../../libs/scenaria/concept-layers/assembly.ts';
import { splitLayers } from '../../../libs/scenaria/concept-layers/index.ts';
import { JobSnapshot, JobView, StartedConcept } from '../../../libs/scenaria/contracts/index.ts';
import { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { insertAccount } from '../../../libs/scenaria/projects/index.ts';
import { hash } from '@node-rs/argon2';
import { endpoint as serve } from '../../../libs/scenaria/provider/tests/endpoint.ts';
import { missingNames, missingSentence } from '../../../libs/scenaria/splits/models.ts';
import { createComfyProvider, selectConceptWorkflow } from '../../../libs/scenaria/provider/index.ts';
import { conceptFixture } from './concept-fixture.ts';
import { bodyOf, SessionToken } from './response.ts';

const { createApi } = await import('../api/http.ts');

const v1 = { id: 'flux-concept', version: 'v1' } as const;
const v2 = { id: 'flux-concept', version: 'v2' } as const;
const controlNet = 'flux1-dev-controlnet-union-pro-2.0.safetensors';
const model = 'flux1-dev-fp8.safetensors';
const fullSize = { width: 1152, height: 672 };
const payload = { kind: 'concept' as const, prompt: 'A quiet lantern garden at dusk.', dimensions: fullSize, references: [] };

async function blankPng(width: number, height: number) {
  const rgba = new Uint8Array(width * height * 4).fill(128);
  return sharp(rgba, { raw: { width, height, channels: 4 } }).removeAlpha().png().toBuffer();
}

void test('selectConceptWorkflow defaults to v2 and keeps v1 when recorded', () => {
  assert.deepEqual(selectConceptWorkflow(), v2);
  assert.deepEqual(selectConceptWorkflow(v1), v1);
  assert.deepEqual(selectConceptWorkflow(v1, 'latest'), v2);
});

void test('flux-concept/v2 runs without redesign permission, uploads the immutable 1152x672 guide, and names missing ControlNet', async t => {
  const png = await blankPng(fullSize.width, fullSize.height);
  const { origin, fake, uploads, submitted } = await serve(t, png, model);
  // Explicitly NO localRedesign and NO localConceptLayers permission.
  const provider = createComfyProvider(origin, { localRedesign: false, localConceptLayers: false });

  assert.equal(await provider.probe(v2), 'ready');
  fake.files.set('controlnet', []);
  const deps = await provider.dependencies(v2);
  assert.equal(deps.status, 'missing_dependency');
  assert.deepEqual(deps.missingFiles, [controlNet]);
  assert.deepEqual(missingNames(v2, deps.missingFiles), [controlNet]);
  assert.match(missingSentence(missingNames(v2, deps.missingFiles)), /flux1-dev-controlnet-union-pro-2\.0\.safetensors/);

  fake.files.set('controlnet', [controlNet]);
  const { result, provenance } = await provider.runWithProvenance({
    requestId: 'guided-run',
    workflow: v2,
    seed: 101,
    operation: { kind: 'concept', dimensions: fullSize, prompt: payload.prompt, instructions: 'v2 words', references: [] },
  }, new AbortController().signal);

  assert.deepEqual(result.workflow, v2);
  assert.equal(provenance.settings.guidance, 4);
  assert.equal(uploads.length, 1);
  const uploaded = Buffer.from(await uploads[0]!.arrayBuffer());
  const meta = await sharp(uploaded).metadata();
  assert.equal(meta.width, 1152);
  assert.equal(meta.height, 672);

  // Check flat gray guide pixels: outer background (#444), frame (296,150 560x360 #aaa), opening (312,166 528x328 #222/#707070).
  const { data: guideRaw } = await sharp(uploaded).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const px = (x: number, y: number) => guideRaw[(y * 1152 + x) * 3]!;
  assert.equal(px(10, 10), 0x44);
  assert.equal(px(300, 155), 0xaa);
  assert.equal(px(312 + 5, 166 + 5), 0x70);

  const { prompt } = await submitted;
  assert.deepEqual(Object.values(prompt).map(n => n.class_type), [
    'CheckpointLoaderSimple', 'CLIPTextEncode', 'FluxGuidance', 'CLIPTextEncode',
    'EmptySD3LatentImage', 'KSampler', 'VAEDecode', 'SaveImage',
    'LoadImage', 'ControlNetLoader', 'Canny', 'ControlNetApplyAdvanced',
  ]);
  assert.equal(prompt['15']!.inputs.strength, 0.45);
  assert.equal(prompt['15']!.inputs.start_percent, 0);
  assert.equal(prompt['15']!.inputs.end_percent, 0.5);
  assert.equal(prompt['14']!.inputs.low_threshold, 0.1);
  assert.equal(prompt['14']!.inputs.high_threshold, 0.3);
});

void test('local API pins v2, hosted switch is independently OFF, and waiting/retried v1 keeps v1 words and no guide', async t => {
  const png = await blankPng(fullSize.width, fullSize.height);
  const { origin, fake, uploads } = await serve(t, png, model);
  const f = await conceptFixture(true);
  t.after(() => f.close());

  // Local API submits v2 by default.
  const startedV2 = StartedConcept.parse((await f.request('/concepts', { requestId: 'local-v2', payload })).json());
  assert.deepEqual(f.worker.read(tx => conceptWorkflow(tx, startedV2.job.id)), v2);

  const provider = createComfyProvider(origin, { localRedesign: false, localConceptLayers: false });
  const handler = conceptHandler(f.worker, f.artworkRoot);
  await runTurn(f.worker, provider, handler);
  assert.equal(uploads.length, 1);

  const snapV2 = JobSnapshot.parse((await f.request('/projects/' + startedV2.project.projectId + '/jobs')).json());
  const jobV2 = snapV2.jobs[0]!;
  assert.equal(jobV2.state, 'completed');
  assert.ok(jobV2.result?.kind === 'concept');
  const art = f.worker.read(tx => getArtwork(tx, startedV2.project.projectId, jobV2.result!.kind === 'concept' ? jobV2.result!.conceptId : ''));
  assert.deepEqual(art.workflow, v2);
  assert.match(z.string().parse(art.settings.instructions), /Straight-on landscape slot game illustration\./);
  assert.match(z.string().parse(art.settings.instructions), /Every cell is plain, dark and empty\./);
  assert.ok(art.settings.guide !== undefined, 'artwork record should name the guide');

  // Hosted API with splitConcepts: true and guidedConcepts: false (default when privateDevRoot is set) submits v1.
  const dir = mkdtempDisposableSync(join(tmpdir(), 'scenaria-hosted-switch-'));
  writeFileSync(join(dir.path, 'REVISION'), '0'.repeat(40));
  mkdirSync(join(dir.path, 'dist', 'harness', 'assets'), { recursive: true });
  writeFileSync(join(dir.path, 'dist', 'harness', 'assets', 'app-12345678.js'), '');
  writeFileSync(join(dir.path, 'dist', 'harness', 'index.html'), '<!doctype html><script type="module" src="/assets/app-12345678.js"></script>');
  const hostedDb = openDatabase(join(dir.path, 'api.sqlite'));
  const hostedApi = await createApi({
    db: hostedDb,
    origin: 'https://www.scenaria.app',
    key: Buffer.alloc(32, 7),
    privateDevRoot: dir.path,
    privateDevGenerationUser: 'owner',
    splitConcepts: true,
    artworkRoot: join(dir.path, 'art'),
  });
  t.after(async () => {
    await hostedApi.close();
    hostedDb.close();
    dir.remove();
  });
  const ownerPasswordHash = await hash('test');
  hostedDb.write(tx => insertAccount(tx, 'owner', ownerPasswordHash));
  const guestReply = await hostedApi.inject({ url: '/session', headers: { origin: 'https://www.scenaria.app' } });
  const guestCookie = String(guestReply.headers['set-cookie']).split(';')[0]!;
  const guestCsrf = bodyOf(guestReply, SessionToken).csrfToken;
  const loginReply = await hostedApi.inject({
    url: '/session', method: 'POST',
    headers: { origin: 'https://www.scenaria.app', cookie: guestCookie, 'x-csrf-token': guestCsrf },
    payload: { username: 'owner', password: 'test' },
  });
  assert.equal(loginReply.statusCode, 200);
  const authCookie = String(loginReply.headers['set-cookie']).split(';')[0]!;
  const authCsrf = bodyOf(loginReply, SessionToken).csrfToken;
  const hostedStart = StartedConcept.parse((await hostedApi.inject({
    url: '/concepts', method: 'POST',
    headers: { origin: 'https://www.scenaria.app', cookie: authCookie, 'x-csrf-token': authCsrf },
    payload: { requestId: 'hosted-v1', payload },
  })).json());
  assert.deepEqual(hostedDb.read(tx => conceptWorkflow(tx, hostedStart.job.id)), v1);

  // Project jobs route with hosted switch OFF also pins v1.
  const hostedVar = JobView.parse((await hostedApi.inject({
    url: '/projects/' + hostedStart.project.projectId + '/jobs', method: 'POST',
    headers: { origin: 'https://www.scenaria.app', cookie: authCookie, 'x-csrf-token': authCsrf },
    payload: { requestId: 'hosted-var-v1', payload },
  })).json());
  assert.deepEqual(hostedDb.read(tx => conceptWorkflow(tx, hostedVar.id)), v1);

  // Hosted switch ON writes v2.
  const dirOn = mkdtempDisposableSync(join(tmpdir(), 'scenaria-hosted-on-'));
  writeFileSync(join(dirOn.path, 'REVISION'), '0'.repeat(40));
  mkdirSync(join(dirOn.path, 'dist', 'harness', 'assets'), { recursive: true });
  writeFileSync(join(dirOn.path, 'dist', 'harness', 'assets', 'app-12345678.js'), '');
  writeFileSync(join(dirOn.path, 'dist', 'harness', 'index.html'), '<!doctype html><script type="module" src="/assets/app-12345678.js"></script>');
  const hostedOnDb = openDatabase(join(dirOn.path, 'api.sqlite'));
  const hostedOnApi = await createApi({
    db: hostedOnDb,
    origin: 'https://www.scenaria.app',
    key: Buffer.alloc(32, 7),
    privateDevRoot: dirOn.path,
    privateDevGenerationUser: 'owner',
    splitConcepts: true,
    guidedConcepts: true,
    artworkRoot: join(dirOn.path, 'art'),
  });
  t.after(async () => {
    await hostedOnApi.close();
    hostedOnDb.close();
    dirOn.remove();
  });
  hostedOnDb.write(tx => insertAccount(tx, 'owner', ownerPasswordHash));
  const g2 = await hostedOnApi.inject({ url: '/session', headers: { origin: 'https://www.scenaria.app' } });
  const l2 = await hostedOnApi.inject({
    url: '/session', method: 'POST',
    headers: { origin: 'https://www.scenaria.app', cookie: String(g2.headers['set-cookie']).split(';')[0]!, 'x-csrf-token': bodyOf(g2, SessionToken).csrfToken },
    payload: { username: 'owner', password: 'test' },
  });
  const onStart = StartedConcept.parse((await hostedOnApi.inject({
    url: '/concepts', method: 'POST',
    headers: { origin: 'https://www.scenaria.app', cookie: String(l2.headers['set-cookie']).split(';')[0]!, 'x-csrf-token': bodyOf(l2, SessionToken).csrfToken },
    payload: { requestId: 'hosted-on-v2', payload },
  })).json());
  assert.deepEqual(hostedOnDb.read(tx => conceptWorkflow(tx, onStart.job.id)), v2);

  // Ensure we can also verify v1 waiting/retried jobs in f.worker:
  const v1Start = JobView.parse((await f.request('/projects/' + startedV2.project.projectId + '/jobs', {
    requestId: 'wait-v1',
    payload,
  })).json());
  // Simulate a job pinned to v1 before the switch was turned on.
  f.worker.write(tx => tx.run('UPDATE concept_requests SET workflow = ? WHERE job = ?', JSON.stringify(v1), v1Start.id));
  assert.deepEqual(f.worker.read(tx => conceptWorkflow(tx, v1Start.id)), v1);

  // First attempt: offline -> waiting.
  fake.offline = true;
  await runTurn(f.worker, provider, handler);
  fake.offline = false;

  // Second attempt: runs v1 with v1 words and NO guide upload!
  const s2 = await serve(t, png, model);
  const provider2 = createComfyProvider(s2.origin, { localRedesign: false, localConceptLayers: false });
  await runTurn(f.worker, provider2, handler, { now: () => Date.now() + 2000 });
  assert.equal(s2.uploads.length, 0, 'v1 job must not upload a guide');
  const snapV1 = JobSnapshot.parse((await f.request('/projects/' + startedV2.project.projectId + '/jobs')).json());
  const jobV1 = snapV1.jobs.find(j => j.id === v1Start.id)!;
  assert.equal(jobV1.state, 'completed');
  assert.ok(jobV1.result?.kind === 'concept');
  const artV1 = f.worker.read(tx => getArtwork(tx, startedV2.project.projectId, jobV1.result!.kind === 'concept' ? jobV1.result!.conceptId : ''));
  assert.deepEqual(artV1.workflow, v1);
  assert.match(z.string().parse(artV1.settings.instructions), /Center a large ornate rectangular frame/);
  assert.equal(artV1.settings.guide, undefined);

  // Backup and recovery with backupPoint/restorePoint preserve finished and waiting jobs of both v1 and v2, including stored guide.
  const waitingV2 = JobView.parse((await f.request('/projects/' + startedV2.project.projectId + '/jobs', {
    requestId: 'wait-v2-backup', payload,
  })).json());
  const waitingV1 = JobView.parse((await f.request('/projects/' + startedV2.project.projectId + '/jobs', {
    requestId: 'wait-v1-backup', payload,
  })).json());
  f.worker.write(tx => tx.run('UPDATE concept_requests SET workflow = ? WHERE job = ?', JSON.stringify(v1), waitingV1.id));
  const restart = await f.disconnect();
  await restart();
  const rootDir = mkdtempDisposableSync(join(tmpdir(), 'scenaria-backup-2a-'));
  t.after(() => rootDir.remove());
  const fixtureDir = join(f.artworkRoot, '..');
  for (const suffix of ['', '-wal', '-shm']) {
    const src = join(fixtureDir, 'db.sqlite' + suffix);
    if (existsSync(src)) cpSync(src, join(rootDir.path, 'scenaria.sqlite' + suffix));
  }
  cpSync(join(fixtureDir, 'artwork'), join(rootDir.path, 'art'), { recursive: true });
  const objects = new Map<string, Buffer>();
  const store: PrivateStore = {
    put(key, path) { objects.set(key, readFileSync(path)); return Promise.resolve(); },
    get(key, path) {
      const data = objects.get(key);
      if (!data) return Promise.reject(new Error('Missing object: ' + key));
      writeFileSync(path, data);
      return Promise.resolve();
    },
  };
  const point = await backupPoint(rootDir.path, store);
  const restoredDir = mkdtempDisposableSync(join(tmpdir(), 'scenaria-restore-2a-'));
  t.after(() => restoredDir.remove());
  await restorePoint(point, restoredDir.path, store);
  const restoredDb = openDatabase(join(restoredDir.path, 'scenaria.sqlite'));
  try {
    assert.deepEqual(restoredDb.read(tx => conceptWorkflow(tx, startedV2.job.id)), v2);
    assert.deepEqual(restoredDb.read(tx => conceptWorkflow(tx, v1Start.id)), v1);
    assert.deepEqual(restoredDb.read(tx => conceptWorkflow(tx, waitingV2.id)), v2);
    assert.deepEqual(restoredDb.read(tx => conceptWorkflow(tx, waitingV1.id)), v1);
    const restoredArt = restoredDb.read(tx => getArtwork(tx, startedV2.project.projectId, jobV2.result!.kind === 'concept' ? jobV2.result!.conceptId : ''));
    assert.ok(restoredArt.settings.guide !== undefined);
  } finally {
    restoredDb.close();
  }
});

void test('interrupted v1 job retried keeps v1 words and no guide, and unknown workflow does not blame missing nodes', async t => {
  const png = await blankPng(fullSize.width, fullSize.height);
  const f = await conceptFixture(true);
  t.after(() => f.close());
  const started = StartedConcept.parse((await f.request('/concepts', { requestId: 'int-v1', payload })).json());
  f.worker.write(tx => tx.run('UPDATE concept_requests SET workflow = ? WHERE job = ?', JSON.stringify(v1), started.job.id));

  // Interrupt while running (drop view).
  const s1 = await serve(t, png, model);
  s1.fake.dropView = true;
  const p1 = createComfyProvider(s1.origin, { localRedesign: false, localConceptLayers: false });
  await runTurn(f.worker, p1, conceptHandler(f.worker, f.artworkRoot));
  const afterInt = JobSnapshot.parse((await f.request('/projects/' + started.project.projectId + '/jobs')).json()).jobs[0]!;
  assert.equal(afterInt.state, 'interrupted');

  // Explicit retry runs v1 with v1 words and no guide upload.
  const retryReply = await f.request('/projects/' + started.project.projectId + '/jobs/' + started.job.id + '/control', {
    kind: 'retry', attempt: afterInt.attempt, acknowledged: true,
  });
  assert.equal(retryReply.statusCode, 200);
  const s2 = await serve(t, png, model);
  const p2 = createComfyProvider(s2.origin, { localRedesign: false, localConceptLayers: false });
  await runTurn(f.worker, p2, conceptHandler(f.worker, f.artworkRoot));
  assert.equal(s2.uploads.length, 0);
  const afterRetry = JobSnapshot.parse((await f.request('/projects/' + started.project.projectId + '/jobs')).json()).jobs[0]!;
  assert.equal(afterRetry.state, 'completed');
  assert.ok(afterRetry.result?.kind === 'concept');
  const art = f.worker.read(tx => getArtwork(tx, started.project.projectId, afterRetry.result!.kind === 'concept' ? afterRetry.result!.conceptId : ''));
  assert.deepEqual(art.workflow, v1);
  assert.match(z.string().parse(art.settings.instructions), /Center a large ornate rectangular frame/);
  assert.equal(art.settings.guide, undefined);

  // Unknown workflow version must block with unknown_workflow and NOT say ComfyUI nodes are missing.
  const unk = JobView.parse((await f.request('/projects/' + started.project.projectId + '/jobs', {
    requestId: 'unk-wf', payload,
  })).json());
  f.worker.write(tx => tx.run('UPDATE concept_requests SET workflow = ? WHERE job = ?', JSON.stringify({ id: 'flux-concept', version: 'v99' }), unk.id));
  await runTurn(f.worker, p2, conceptHandler(f.worker, f.artworkRoot));
  const unkSnap = JobSnapshot.parse((await f.request('/projects/' + started.project.projectId + '/jobs')).json());
  const unkJob = unkSnap.jobs.find(j => j.id === unk.id)!;
  assert.equal(unkJob.state, 'blocked');
  const unkSummary = unkSnap.chat.entries.find(e => e.jobId === unk.id && e.message.kind === 'summary');
  assert.equal(unkSummary, undefined, 'unknown_workflow must not claim ComfyUI nodes are missing');
});

void test('missing line guide model blocks concept job and names the file in chat', async t => {
  const png = await blankPng(fullSize.width, fullSize.height);
  const { origin, fake } = await serve(t, png, model);
  const f = await conceptFixture(true);
  t.after(() => f.close());

  const started = StartedConcept.parse((await f.request('/concepts', { requestId: 'missing-guide', payload })).json());
  fake.files.set('controlnet', []);
  const provider = createComfyProvider(origin, { localRedesign: false, localConceptLayers: false });
  await runTurn(f.worker, provider, conceptHandler(f.worker, f.artworkRoot));

  const snap = JobSnapshot.parse((await f.request('/projects/' + started.project.projectId + '/jobs')).json());
  assert.equal(snap.jobs[0]!.state, 'blocked');
  const summary = snap.chat.entries.find(e => e.jobId === started.job.id && e.message.kind === 'summary');
  assert.ok(summary && summary.message.kind === 'summary');
  assert.match(summary.message.text, /flux1-dev-controlnet-union-pro-2\.0\.safetensors/);
});

void test('a split with the board on a layer of its own keeps it behind the reels', () => {
  const size = { width: 240, height: 160 };
  const fillBox = (rgba: Uint8Array, [x0, y0, x1, y1]: readonly [number, number, number, number], c: number, a = 255) => {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const i = (y * size.width + x) * 4;
      rgba[i] = c; rgba[i + 1] = c; rgba[i + 2] = c; rgba[i + 3] = a;
    }
  };
  const concept = new Uint8Array(size.width * size.height * 4);
  fillBox(concept, [0, 0, size.width, size.height], 60);
  fillBox(concept, [36, 16, 204, 144], 150); // frame
  fillBox(concept, [48, 28, 192, 132], 30);  // dark board inside opening

  const bg = new Uint8Array(concept.length);
  fillBox(bg, [0, 0, size.width, size.height], 60);

  const frameLayer = new Uint8Array(concept.length);
  fillBox(frameLayer, [36, 16, 204, 144], 150);
  fillBox(frameLayer, [48, 28, 192, 132], 0, 0); // hole for reels

  // Board returned as its own layer, extending 2px past the reel opening under the frame inner edge.
  const boardLayer = new Uint8Array(concept.length);
  fillBox(boardLayer, [46, 26, 194, 134], 30);

  const { split } = assignLayers([concept, bg, frameLayer, boardLayer], size, concept);
  const reel = new Uint8Array(size.width * size.height);
  for (let y = 28; y < 132; y++) for (let x = 48; x < 192; x++) reel[y * size.width + x] = 255;

  const cleared = clearOpening(split, concept, size, reel);
  // Center of the reel opening must not be in foreground.
  assert.equal(cleared.foreground.pixels[80 * size.width + 120], 0);
  // And splitLayers keeps the board in background, not foreground.
  const layers = splitLayers({
    concept: { ...size, pixels: concept },
    foreground: cleared.foreground,
    background: cleared.background,
    frame: cleared.frame,
    reelMask: { ...size, pixels: reel },
  });
  assert.equal(layers.foreground[(80 * size.width + 120) * 4 + 3], 0);
  assert.equal(layers.background[(80 * size.width + 120) * 4], 30);
});

void test('clearOpening handles board in two halves, Combined overlapping lantern, and v1 half-opening object without regression', async () => {
  const size = { width: 240, height: 160 };
  const fillBox = (rgba: Uint8Array, [x0, y0, x1, y1]: readonly [number, number, number, number], c: number, a = 255) => {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const i = (y * size.width + x) * 4;
      rgba[i] = c; rgba[i + 1] = c; rgba[i + 2] = c; rgba[i + 3] = a;
    }
  };
  const opening: readonly [number, number, number, number] = [48, 28, 192, 132];
  const reel = new Uint8Array(size.width * size.height);
  for (let y = opening[1]; y < opening[3]; y++) for (let x = opening[0]; x < opening[2]; x++) reel[y * size.width + x] = 255;
  const reelPic = { ...size, pixels: reel.reduce((rgba, v, i) => { rgba.fill(v, i * 4, i * 4 + 4); return rgba; }, new Uint8Array(reel.length * 4)) };

  // 1. Board returned in two halves -> 0% over reels.
  const concept = new Uint8Array(size.width * size.height * 4);
  fillBox(concept, [0, 0, size.width, size.height], 60);
  fillBox(concept, [36, 16, 204, 144], 150);
  fillBox(concept, opening, 30);
  const bg = new Uint8Array(concept.length);
  fillBox(bg, [0, 0, size.width, size.height], 60);
  const halvesFg = new Uint8Array(size.width * size.height);
  for (let y = opening[1]; y < opening[3]; y++) {
    for (let x = opening[0]; x < 118; x++) halvesFg[y * size.width + x] = 255;
    for (let x = 122; x < opening[2]; x++) halvesFg[y * size.width + x] = 255;
  }
  const clearedHalves = clearOpening({ foreground: { ...size, pixels: halvesFg }, background: { ...size, pixels: bg } }, concept, size, reel);
  assert.equal(clearedHalves.foreground.pixels[80 * size.width + 80], 0);
  assert.equal(clearedHalves.foreground.pixels[80 * size.width + 150], 0);

  // 2. Combined: lantern overlapping ~3% of opening taken off by removal -> 0% board over reels, 100% lantern kept in Foreground.
  const lantern: readonly [number, number, number, number] = [10, 80, 62, 130]; // overlaps opening x=48..62, y=80..130
  const concept2 = concept.slice();
  fillBox(concept2, lantern, 220);
  const frameLayer = new Uint8Array(concept.length);
  fillBox(frameLayer, [36, 16, 204, 144], 150);
  fillBox(frameLayer, opening, 0, 0);
  const boardAndLantern = new Uint8Array(concept.length);
  fillBox(boardAndLantern, opening, 30);
  fillBox(boardAndLantern, lantern, 220);
  const { split: split2 } = assignLayers([concept2, bg, frameLayer, boardAndLantern], size, concept2);
  // Removal edited out the lantern (so bare has background/frame there, not lantern).
  const bareAfterRemoval = concept2.slice();
  fillBox(bareAfterRemoval, [10, 80, 48, 130], 60);
  fillBox(bareAfterRemoval, [48, 80, 62, 130], 30);
  const state2 = await applyStage({ bare: bareAfterRemoval, before: concept2, split: split2 }, { stage: 'reels' }, concept2, size, [reelPic]);
  const assembled2 = assembleLayers(state2, concept2, size);
  // Board center is clear of foreground, lantern overlap is kept in foreground!
  assert.equal(assembled2.layers.foreground[(80 * size.width + 120) * 4 + 3], 0);
  assert.equal(assembled2.layers.foreground[(100 * size.width + 55) * 4 + 3], 255);

  // 3. v1 regression: single object covering ~60% of opening (not a full board) must stay in Foreground!
  const v1Obj = new Uint8Array(size.width * size.height);
  for (let y = opening[1]; y < opening[3]; y++) for (let x = opening[0]; x < 48 + 86; x++) v1Obj[y * size.width + x] = 255;
  const clearedV1 = clearOpening({ foreground: { ...size, pixels: v1Obj }, background: { ...size, pixels: bg } }, concept, size, reel);
  assert.equal(clearedV1.foreground.pixels[80 * size.width + 80], 255);
});

void test('full Combined stage loop at 1152x672 keeps both side removals when board is on its own layer', async () => {
  const full = { width: 1152, height: 672 };
  const fill = (rgba: Uint8Array, [x0, y0, x1, y1]: readonly [number, number, number, number], [r, g, b]: readonly [number, number, number], a = 255) => {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const i = (y * full.width + x) * 4;
      rgba[i] = r; rgba[i + 1] = g; rgba[i + 2] = b; rgba[i + 3] = a;
    }
  };
  const prompt = 'A bright sunlit tropical coral reef with a pearl-inlaid frame, a cheerful sea turtle on the left and a treasure chest on the right.';
  const words = { ...removalWords(readDirection(prompt)), concept: prompt };
  let planned = planStages('combined', words);
  assert.equal(planned.filter(s => s.stage === 'objects').length, 2);

  const concept = new Uint8Array(full.width * full.height * 4);
  fill(concept, [0, 0, full.width, full.height], [40, 80, 110]);
  fill(concept, [296, 150, 856, 510], [180, 160, 120]);
  fill(concept, [312, 166, 840, 494], [25, 35, 45]);
  const leftProp: readonly [number, number, number, number] = [60, 340, 260, 620];
  const rightProp: readonly [number, number, number, number] = [890, 340, 1090, 620];
  fill(concept, leftProp, [220, 120, 40]);
  fill(concept, rightProp, [230, 190, 50]);

  const bg = new Uint8Array(concept.length);
  fill(bg, [0, 0, full.width, full.height], [40, 80, 110]);
  const frameLayer = new Uint8Array(concept.length);
  fill(frameLayer, [296, 150, 856, 510], [180, 160, 120]);
  fill(frameLayer, [312, 166, 840, 494], [0, 0, 0], 0);
  const boardLayer = new Uint8Array(concept.length);
  fill(boardLayer, [312, 166, 840, 494], [25, 35, 45]);

  let state = startState(concept, full);
  state = await applyStage(state, planned[0]!, concept, full, [
    { ...full, pixels: concept },
    { ...full, pixels: bg },
    { ...full, pixels: frameLayer },
    { ...full, pixels: boardLayer },
  ]);
  planned = stagesLeft(planned, state);
  // Both left and right removals MUST remain in planned!
  assert.deepEqual(planned.filter(s => s.stage === 'objects').map(s => s.side), ['left', 'right']);

  // Run left and right removals, then reels.
  const noLeft = concept.slice(); fill(noLeft, leftProp, [40, 80, 110]);
  state = await applyStage(state, planned[0]!, concept, full, [{ ...full, pixels: noLeft }]);
  planned = stagesLeft(planned, state);
  const noRight = noLeft.slice(); fill(noRight, rightProp, [40, 80, 110]);
  state = await applyStage(state, planned[0]!, concept, full, [{ ...full, pixels: noRight }]);
  planned = stagesLeft(planned, state);
  const reelMask = new Uint8Array(concept.length); fill(reelMask, [312, 166, 840, 494], [255, 255, 255]);
  state = await applyStage(state, planned[0]!, concept, full, [{ ...full, pixels: reelMask }]);
  const { layers } = assembleLayers(state, concept, full);
  // Board center clear, both side pieces in foreground.
  assert.equal(layers.foreground[(330 * full.width + 576) * 4 + 3], 0);
  assert.equal(layers.foreground[(450 * full.width + 160) * 4 + 3], 255);
  assert.equal(layers.foreground[(450 * full.width + 990) * 4 + 3], 255);
});

void test('clearOpening handles 13% side overlaps, lantern light across board, and 6px board ring', async () => {
  const size = { width: 240, height: 160 };
  const fillBox = (rgba: Uint8Array, [x0, y0, x1, y1]: readonly [number, number, number, number], c: number, a = 255) => {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const i = (y * size.width + x) * 4;
      rgba[i] = c; rgba[i + 1] = c; rgba[i + 2] = c; rgba[i + 3] = a;
    }
  };
  const opening: readonly [number, number, number, number] = [48, 28, 192, 132];
  const reel = new Uint8Array(size.width * size.height);
  for (let y = opening[1]; y < opening[3]; y++) for (let x = opening[0]; x < opening[2]; x++) reel[y * size.width + x] = 255;
  const reelPic = { ...size, pixels: reel.reduce((rgba, v, i) => { rgba.fill(v, i * 4, i * 4 + 4); return rgba; }, new Uint8Array(reel.length * 4)) };

  const concept = new Uint8Array(size.width * size.height * 4);
  fillBox(concept, [0, 0, size.width, size.height], 60);
  fillBox(concept, [36, 16, 204, 144], 150);
  fillBox(concept, opening, 30);
  const bg = new Uint8Array(concept.length);
  fillBox(bg, [0, 0, size.width, size.height], 60);
  const frameLayer = new Uint8Array(concept.length);
  fillBox(frameLayer, [36, 16, 204, 144], 150);
  fillBox(frameLayer, opening, 0, 0);

  // 1. Two side pieces overlapping ~14% each (28% total) + 60px soft lantern light on board.
  const leftObj: readonly [number, number, number, number] = [10, 60, 74, 132]; // 26x72 inside opening (~13%)
  const rightObj: readonly [number, number, number, number] = [166, 60, 230, 132]; // 26x72 inside opening (~13%)
  const c1 = concept.slice();
  fillBox(c1, leftObj, 220);
  fillBox(c1, rightObj, 220);
  // Soft warm glow (+16 levels) across 150px of the board.
  for (let y = 40; y < 120; y++) for (let x = 50; x < 190; x++) {
    const i = (y * size.width + x) * 4;
    if (x >= 74 && x < 166) { c1[i] = 46; c1[i + 1] = 46; c1[i + 2] = 46; }
  }
  const boardLayer = new Uint8Array(concept.length);
  // Board extends 6px outside opening (creating a 6px ring if reel area is 6px smaller).
  fillBox(boardLayer, [42, 22, 198, 138], 30);
  fillBox(boardLayer, leftObj, 220);
  fillBox(boardLayer, rightObj, 220);
  const { split } = assignLayers([c1, bg, frameLayer, boardLayer], size, c1);
  const bare = concept.slice();
  fillBox(bare, [10, 60, 48, 132], 60);
  fillBox(bare, [192, 60, 230, 132], 60);
  const st = await applyStage({ bare, before: c1, split }, { stage: 'reels' }, c1, size, [reelPic]);
  const { layers } = assembleLayers(st, c1, size);
  assert.equal(layers.foreground[(80 * size.width + 120) * 4 + 3], 0, 'board center should be 0% in foreground despite 26% overlap + light');
  assert.equal(layers.foreground[(25 * size.width + 120) * 4 + 3], 0, '6px board ring outside reel area should be 0% in foreground');
  assert.equal(layers.foreground[(90 * size.width + 60) * 4 + 3], 255, 'left overlapping prop kept');
  assert.equal(layers.foreground[(90 * size.width + 180) * 4 + 3], 255, 'right overlapping prop kept');
});

void test('hosted/dev/server.ts wires SCENARIA_DEV_GUIDED_CONCEPTS', () => {
  const src = readFileSync('hosted/dev/server.ts', 'utf8');
  assert.match(src, /SCENARIA_DEV_GUIDED_CONCEPTS:\s*guidedConcepts/);
  assert.match(src, /guidedConcepts:\s*guidedConcepts\s*===\s*'1'/);
});

void test('shifted and disconnected boards keep both side removals, and Combined preserves overlapping objects returned with board', async () => {
  const full = { width: 1152, height: 672 };
  const fill = (rgba: Uint8Array, [x0, y0, x1, y1]: readonly [number, number, number, number], [r, g, b]: readonly [number, number, number], a = 255) => {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const i = (y * full.width + x) * 4;
      rgba[i] = r; rgba[i + 1] = g; rgba[i + 2] = b; rgba[i + 3] = a;
    }
  };
  const prompt = 'A bright sunlit tropical coral reef with a pearl-inlaid frame, a cheerful sea turtle on the left and a treasure chest on the right.';
  const words = { ...removalWords(readDirection(prompt)), concept: prompt };

  const concept = new Uint8Array(full.width * full.height * 4);
  fill(concept, [0, 0, full.width, full.height], [40, 80, 110]);
  fill(concept, [296, 150, 856, 510], [180, 160, 120]);
  fill(concept, [312, 166, 840, 494], [25, 35, 45]);
  // Both objects overlap the opening by ~40px on each side!
  const leftProp: readonly [number, number, number, number] = [60, 340, 352, 620];
  const rightProp: readonly [number, number, number, number] = [800, 340, 1090, 620];
  fill(concept, leftProp, [220, 120, 40]);
  fill(concept, rightProp, [230, 190, 50]);

  const bg = new Uint8Array(concept.length);
  fill(bg, [0, 0, full.width, full.height], [40, 80, 110]);
  const frameLayer = new Uint8Array(concept.length);
  fill(frameLayer, [296, 150, 856, 510], [180, 160, 120]);
  fill(frameLayer, [312, 166, 840, 494], [0, 0, 0], 0);

  // 1. Shifted 40px left, shifted 40px right, and disconnected two-half boards all keep both side removals.
  for (const boxes of [
    [[272, 166, 800, 494]] as const,
    [[352, 166, 880, 494]] as const,
    [[312, 166, 566, 494], [586, 166, 840, 494]] as const,
  ]) {
    const board = new Uint8Array(concept.length);
    for (const box of boxes) fill(board, box, [25, 35, 45]);
    let planned = planStages('combined', words);
    let state = startState(concept, full);
    state = await applyStage(state, planned[0]!, concept, full, [
      { ...full, pixels: concept }, { ...full, pixels: bg }, { ...full, pixels: frameLayer }, { ...full, pixels: board },
    ]);
    planned = stagesLeft(planned, state);
    assert.deepEqual(planned.filter(s => s.stage === 'objects').map(s => s.side), ['left', 'right']);
  }

  // 2. Both overlapping objects AND the board returned together in splitImage -> 100% of both overlaps survive in Foreground.
  const boardAndObjects = new Uint8Array(concept.length);
  fill(boardAndObjects, [312, 166, 840, 494], [25, 35, 45]);
  fill(boardAndObjects, leftProp, [220, 120, 40]);
  fill(boardAndObjects, rightProp, [230, 190, 50]);

  let planned = planStages('combined', words);
  let state = startState(concept, full);
  state = await applyStage(state, planned[0]!, concept, full, [
    { ...full, pixels: concept }, { ...full, pixels: bg }, { ...full, pixels: frameLayer }, { ...full, pixels: boardAndObjects },
  ]);
  planned = stagesLeft(planned, state);
  assert.deepEqual(planned.filter(s => s.stage === 'objects').map(s => s.side), ['left', 'right']);

  const noLeft = concept.slice(); fill(noLeft, [60, 340, 312, 620], [40, 80, 110]); fill(noLeft, [312, 340, 352, 620], [25, 35, 45]);
  state = await applyStage(state, planned[0]!, concept, full, [{ ...full, pixels: noLeft }]);
  planned = stagesLeft(planned, state);
  const noRight = concept.slice(); fill(noRight, [840, 340, 1090, 620], [40, 80, 110]); fill(noRight, [800, 340, 840, 620], [25, 35, 45]);
  state = await applyStage(state, planned[0]!, concept, full, [{ ...full, pixels: noRight }]);
  planned = stagesLeft(planned, state);
  const reelMask = new Uint8Array(concept.length); fill(reelMask, [312, 166, 840, 494], [255, 255, 255]);
  state = await applyStage(state, planned[0]!, concept, full, [{ ...full, pixels: reelMask }]);
  const { layers } = assembleLayers(state, concept, full);

  assert.equal(layers.foreground[(250 * full.width + 576) * 4 + 3], 0, 'board center clear');
  assert.equal(layers.foreground[(450 * full.width + 332) * 4 + 3], 255, 'left overlapping object inside opening preserved');
  assert.equal(layers.foreground[(450 * full.width + 820) * 4 + 3], 255, 'right overlapping object inside opening preserved');
});

void test('5-column and asymmetric disconnected boards keep side removals, and real removal stages drop 16-level board illumination', async () => {
  const full = { width: 1152, height: 672 };
  const fill = (rgba: Uint8Array, [x0, y0, x1, y1]: readonly [number, number, number, number], [r, g, b]: readonly [number, number, number], a = 255) => {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const i = (y * full.width + x) * 4;
      rgba[i] = r; rgba[i + 1] = g; rgba[i + 2] = b; rgba[i + 3] = a;
    }
  };
  const prompt = 'A bright sunlit tropical coral reef with a pearl-inlaid frame, a cheerful sea turtle on the left and a treasure chest on the right.';
  const words = { ...removalWords(readDirection(prompt)), concept: prompt };

  const concept = new Uint8Array(full.width * full.height * 4);
  fill(concept, [0, 0, full.width, full.height], [40, 80, 110]);
  fill(concept, [296, 150, 856, 510], [180, 160, 120]);
  fill(concept, [312, 166, 840, 494], [25, 35, 45]);
  const leftProp: readonly [number, number, number, number] = [60, 340, 352, 620];
  const rightProp: readonly [number, number, number, number] = [800, 340, 1090, 620];
  fill(concept, leftProp, [220, 120, 40]);
  fill(concept, rightProp, [230, 190, 50]);

  const bg = new Uint8Array(concept.length);
  fill(bg, [0, 0, full.width, full.height], [40, 80, 110]);
  const frameLayer = new Uint8Array(concept.length);
  fill(frameLayer, [296, 150, 856, 510], [180, 160, 120]);
  fill(frameLayer, [312, 166, 840, 494], [0, 0, 0], 0);

  // 1. 5-column disconnected board at guide opening -> keeps both ['left', 'right'].
  const fiveCols = new Uint8Array(concept.length);
  for (let c = 0; c < 5; c++) {
    const x0 = 312 + c * 106;
    fill(fiveCols, [x0, 166, x0 + 96, 494], [25, 35, 45]);
  }
  let p5 = planStages('combined', words);
  const s5 = await applyStage(startState(concept, full), p5[0]!, concept, full, [
    { ...full, pixels: concept }, { ...full, pixels: bg }, { ...full, pixels: frameLayer }, { ...full, pixels: fiveCols },
  ]);
  p5 = stagesLeft(p5, s5);
  assert.deepEqual(p5.filter(s => s.stage === 'objects').map(s => s.side), ['left', 'right']);

  // 2. Asymmetric two-piece board (left piece stops before center) -> keeps ['left', 'right'].
  const asym = new Uint8Array(concept.length);
  fill(asym, [312, 166, 480, 494], [25, 35, 45]);
  fill(asym, [500, 166, 840, 494], [25, 35, 45]);
  let pa = planStages('combined', words);
  const sa = await applyStage(startState(concept, full), pa[0]!, concept, full, [
    { ...full, pixels: concept }, { ...full, pixels: bg }, { ...full, pixels: frameLayer }, { ...full, pixels: asym },
  ]);
  pa = stagesLeft(pa, sa);
  assert.deepEqual(pa.filter(s => s.stage === 'objects').map(s => s.side), ['left', 'right']);

  // 3. Real removal stages with +16 illumination on board -> illuminated board pixels NOT retained in Foreground.
  const cGlow = concept.slice();
  fill(cGlow, [360, 260, 440, 380], [41, 51, 61]); // +16 illumination on board
  const boardAndGlow = new Uint8Array(concept.length);
  fill(boardAndGlow, [312, 166, 840, 494], [25, 35, 45]);
  fill(boardAndGlow, [360, 260, 440, 380], [41, 51, 61]);
  fill(boardAndGlow, leftProp, [220, 120, 40]);
  fill(boardAndGlow, rightProp, [230, 190, 50]);

  let pg = planStages('combined', words);
  let sg = await applyStage(startState(cGlow, full), pg[0]!, cGlow, full, [
    { ...full, pixels: cGlow }, { ...full, pixels: bg }, { ...full, pixels: frameLayer }, { ...full, pixels: boardAndGlow },
  ]);
  pg = stagesLeft(pg, sg);
  const noLeftGlow = cGlow.slice();
  fill(noLeftGlow, [60, 340, 312, 620], [40, 80, 110]);
  fill(noLeftGlow, [312, 340, 352, 620], [25, 35, 45]);
  fill(noLeftGlow, [360, 260, 440, 380], [25, 35, 45]); // illumination cleared when lantern removed
  sg = await applyStage(sg, pg[0]!, cGlow, full, [{ ...full, pixels: noLeftGlow }]);
  pg = stagesLeft(pg, sg);
  const noRight = cGlow.slice();
  fill(noRight, [840, 340, 1090, 620], [40, 80, 110]);
  fill(noRight, [800, 340, 840, 620], [25, 35, 45]);
  sg = await applyStage(sg, pg[0]!, cGlow, full, [{ ...full, pixels: noRight }]);
  pg = stagesLeft(pg, sg);
  const reelMask = new Uint8Array(concept.length); fill(reelMask, [312, 166, 840, 494], [255, 255, 255]);
  sg = await applyStage(sg, pg[0]!, cGlow, full, [{ ...full, pixels: reelMask }]);
  const { layers } = assembleLayers(sg, cGlow, full);
  assert.equal(layers.foreground[(320 * full.width + 400) * 4 + 3], 0, 'illuminated board pixels must not stay in Foreground');
  assert.equal(layers.foreground[(450 * full.width + 332) * 4 + 3], 255, 'left overlapping prop preserved');
});
