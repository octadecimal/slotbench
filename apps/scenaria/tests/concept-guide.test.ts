import assert from 'node:assert/strict';
import { mkdtempDisposableSync, mkdirSync, writeFileSync } from 'node:fs';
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

  // Backup and recovery preserve jobs of both v1 and v2 versions.
  const restart = await f.disconnect();
  await restart();
  assert.deepEqual(f.worker.read(tx => conceptWorkflow(tx, startedV2.job.id)), v2);
  assert.deepEqual(f.worker.read(tx => conceptWorkflow(tx, v1Start.id)), v1);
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
