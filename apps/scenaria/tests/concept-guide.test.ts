import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempDisposableSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { hash } from '@node-rs/argon2';
import sharp from 'sharp';
import { z } from 'zod';
import 'tsx/esm';
import { artworkStore, getArtwork } from '../../../libs/scenaria/artwork/index.ts';
import {
  assignLayers, clearOpening, hasForegroundBoard, objectRemovalMask, removalWords,
} from '../../../libs/scenaria/concept-layers/assembly.ts';
import { conceptWorkflow } from '../../../libs/scenaria/concepts/index.ts';
import { JobSnapshot, JobView, StartedConcept } from '../../../libs/scenaria/contracts/index.ts';
import { appMigrations } from '../../../libs/scenaria/migrations/index.ts';
import { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { createProject, insertAccount } from '../../../libs/scenaria/projects/index.ts';
import {
  conceptGuidePng, conceptGuideSpec, conceptInstructions, createComfyProvider, guidedConceptWorkflow,
  selectConceptWorkflow,
} from '../../../libs/scenaria/provider/index.ts';
import { endpoint as serve } from '../../../libs/scenaria/provider/tests/endpoint.ts';
import { pictureFiles, readState, saveState } from '../../../libs/scenaria/splits/index.ts';
import { missingNames, missingSentence } from '../../../libs/scenaria/splits/models.ts';
import { applyStage, assembleLayers, planStages, stagesLeft, startState } from '../../../libs/scenaria/splits/stages.ts';
import { backupPoint, restorePoint, type PrivateStore } from '../hosted/recovery.ts';
import { conceptHandler } from '../worker/concepts.ts';
import { readDirection } from '../worker/directions.ts';
import { runTurn } from '../worker/runner.ts';
import { conceptFixture } from './concept-fixture.ts';
import { bodyOf, SessionToken } from './response.ts';

const { createApi } = await import('../api/http.ts');

const v1 = { id: 'flux-concept', version: 'v1' } as const;
const v2 = { id: 'flux-concept', version: 'v2' } as const;
const controlNet = 'flux1-dev-controlnet-union-pro-2.0.safetensors';
const model = 'flux1-dev-fp8.safetensors';
const fullSize = { width: 1152, height: 672 };
const payload = { kind: 'concept' as const, prompt: 'A quiet lantern garden at dusk.', dimensions: fullSize, references: [] };

const expectedV2Words =
  'Straight-on landscape slot game illustration. The frame stands in the center with one side piece to its left and one to its right. '
  + 'Keep all three pieces fully within the picture, each freestanding with a visible gap around it and completely separate. '
  + 'Nothing overlaps them or obscures their feet or edges. '
  + 'The two side pieces are small, shorter than the board, each shown whole from top to base, standing on the ground beside the board with open ground between it and the board, never in front of the board and never at the picture edge. '
  + 'The center is a wide flat dark board with exactly 5 columns and 3 rows of straight, evenly spaced cells: five across and three down. '
  + 'Every cell is plain, dark and empty. Leave clear open scenery above the board. '
  + 'No logo, text, letters or numbers anywhere.';

async function blankPng(width: number, height: number) {
  const rgba = new Uint8Array(width * height * 4).fill(128);
  return sharp(rgba, { raw: { width, height, channels: 4 } }).removeAlpha().png().toBuffer();
}

function fillRect(
  rgba: Uint8Array, width: number,
  [x0, y0, x1, y1]: readonly [number, number, number, number],
  [r, g, b]: readonly [number, number, number], a = 255,
) {
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const i = (y * width + x) * 4;
    rgba[i] = r; rgba[i + 1] = g; rgba[i + 2] = b; rgba[i + 3] = a;
  }
}

void test('version 1 remains the default workflow and v2 keeps exact wording order', () => {
  assert.deepEqual(selectConceptWorkflow(), v1);
  assert.deepEqual(selectConceptWorkflow(v1), v1);
  assert.deepEqual(selectConceptWorkflow(v1, 'latest'), v1);
  assert.deepEqual(selectConceptWorkflow(v2), v2);
  assert.deepEqual(guidedConceptWorkflow, v2);

  const words = conceptInstructions(v2);
  assert.equal(words, expectedV2Words);
  const overlapIdx = words.indexOf('Nothing overlaps them or obscures their feet or edges.');
  const smallSidesIdx = words.indexOf(
    'The two side pieces are small, shorter than the board, each shown whole from top to base, '
    + 'standing on the ground beside the board with open ground between it and the board, '
    + 'never in front of the board and never at the picture edge.',
  );
  const boardIdx = words.indexOf('The center is a wide flat dark board');
  const emptyIdx = words.indexOf('Every cell is plain, dark and empty.');
  assert.ok(overlapIdx > 0 && smallSidesIdx > overlapIdx && boardIdx > smallSidesIdx && emptyIdx > boardIdx);
  assert.doesNotMatch(words, /repeating|symbol per cell/i);
  assert.match(conceptInstructions(v1), /Center a large ornate rectangular frame/);
});

void test('flux-concept/v2 runs without redesign permission, uploads exact 1152x672 guide, names missing ControlNet, and probes offline when unreachable', async t => {
  const png = await blankPng(fullSize.width, fullSize.height);
  const { origin, fake, uploads, submitted } = await serve(t, png, model);
  // Explicitly NO localRedesign and NO localConceptLayers permission.
  const provider = createComfyProvider(origin, { localRedesign: false, localConceptLayers: false });

  // Unreachable host stays offline.
  const unreachable = createComfyProvider('http://127.0.0.1:1', { timeoutMs: 250 });
  assert.equal(await unreachable.probe(v2), 'offline');

  assert.equal(await provider.probe(v2), 'ready');
  fake.files.set('controlnet', []);
  const deps = await provider.dependencies(v2);
  assert.equal(deps.status, 'missing_dependency');
  assert.deepEqual(deps.missingFiles, [controlNet]);
  assert.deepEqual(missingNames(v2, deps.missingFiles), [controlNet]);
  assert.match(missingSentence(missingNames(v2, deps.missingFiles)), /flux1-dev-controlnet-union-pro-2\.0\.safetensors/);

  // Fixed v2 dimensions (1152x672) are enforced before any guide upload or dispatch.
  await assert.rejects(
    conceptGuidePng(undefined, { width: 512, height: 512 }),
    error => error instanceof Error && /1152x672/.test(error.message),
  );
  await assert.rejects(
    provider.runWithProvenance({
      requestId: 'guided-bad-size',
      workflow: v2,
      seed: 102,
      operation: { kind: 'concept', dimensions: { width: 512, height: 512 }, prompt: payload.prompt, instructions: expectedV2Words, references: [] },
    }, new AbortController().signal),
    error => error instanceof Error && /1152x672/.test(error.message),
  );
  assert.equal(uploads.length, 0, 'mismatched v2 dimensions must not upload a guide');

  fake.files.set('controlnet', [controlNet]);
  const { result, provenance } = await provider.runWithProvenance({
    requestId: 'guided-run',
    workflow: v2,
    seed: 101,
    operation: { kind: 'concept', dimensions: fullSize, prompt: payload.prompt, instructions: expectedV2Words, references: [] },
  }, new AbortController().signal);

  assert.deepEqual(result.workflow, v2);
  assert.equal(provenance.settings.guidance, 4);
  assert.equal(uploads.length, 1);
  const uploaded = Buffer.from(await uploads[0]!.arrayBuffer());
  const expectedGuide = await conceptGuidePng(conceptGuideSpec, fullSize);
  assert.ok(uploaded.equals(expectedGuide), 'uploaded guide matches conceptGuidePng bytes');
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

void test('local and hosted APIs default to v1, opt into v2 independently, preserve pinning across wait/backup/restore, and copy-from-v2 works with switch off', async t => {
  const png = await blankPng(fullSize.width, fullSize.height);
  const ownerPasswordHash = await hash('test');

  async function signedInClient(api: Awaited<ReturnType<typeof createApi>>, origin: string) {
    const guest = await api.inject({ url: '/session', headers: { origin } });
    const login = await api.inject({
      url: '/session', method: 'POST',
      headers: { origin, cookie: String(guest.headers['set-cookie']).split(';')[0]!, 'x-csrf-token': bodyOf(guest, SessionToken).csrfToken },
      payload: { username: 'owner', password: 'test' },
    });
    assert.equal(login.statusCode, 200);
    const cookie = String(login.headers['set-cookie']).split(';')[0]!;
    const csrf = bodyOf(login, SessionToken).csrfToken;
    return (url: string, body?: object) => api.inject({
      url, method: body ? 'POST' : 'GET',
      headers: { origin, cookie, 'x-csrf-token': csrf },
      ...(body && { payload: body }),
    });
  }

  // 1. Default local API pins v1 on both /concepts and /projects/:id/jobs.
  const fDefault = await conceptFixture(true);
  t.after(() => fDefault.close());
  const localDefault = StartedConcept.parse((await fDefault.request('/concepts', { requestId: 'local-default-v1', payload })).json());
  assert.deepEqual(fDefault.worker.read(tx => conceptWorkflow(tx, localDefault.job.id)), v1);
  const localDefaultVar = JobView.parse((await fDefault.request('/projects/' + localDefault.project.projectId + '/jobs', {
    requestId: 'local-default-var-v1', payload,
  })).json());
  assert.deepEqual(fDefault.worker.read(tx => conceptWorkflow(tx, localDefaultVar.id)), v1);

  // 2. Local opt-in (guidedConcepts: true) pins v2, runs v2 with guide, and saves instructions + guide.
  const localDir = mkdtempDisposableSync(join(tmpdir(), 'scenaria-local-guided-'));
  const localDb = openDatabase(join(localDir.path, 'scenaria.sqlite'));
  const localArt = join(localDir.path, 'art');
  const localOrigin = 'http://127.0.0.1:4399';
  const localApi = await createApi({
    db: localDb, origin: localOrigin, key: Buffer.alloc(32, 5),
    artworkRoot: localArt, buildEnabled: true, splitConcepts: true, guidedConcepts: true,
  });
  const cleanupApis: Awaited<ReturnType<typeof createApi>>[] = [localApi];
  t.after(async () => {
    for (const api of cleanupApis.reverse()) await api.close();
    localDb.close();
    localDir.remove();
  });
  localDb.write(tx => insertAccount(tx, 'owner', ownerPasswordHash));
  const reqGuided = await signedInClient(localApi, localOrigin);

  const startedV2 = StartedConcept.parse((await reqGuided('/concepts', { requestId: 'local-optin-v2', payload })).json());
  assert.deepEqual(localDb.read(tx => conceptWorkflow(tx, startedV2.job.id)), v2);
  // Guided API rejects non-1152x672 concept dimensions with 400 (no project or job created).
  const badSizeRes = await reqGuided('/concepts', {
    requestId: 'local-optin-bad-size',
    payload: { ...payload, dimensions: { width: 512, height: 512 } },
  });
  assert.equal(badSizeRes.statusCode, 400);
  const badVarRes = await reqGuided('/projects/' + startedV2.project.projectId + '/jobs', {
    requestId: 'local-optin-var-bad-size',
    payload: { ...payload, dimensions: { width: 512, height: 512 } },
  });
  assert.equal(badVarRes.statusCode, 400);
  const varV2 = JobView.parse((await reqGuided('/projects/' + startedV2.project.projectId + '/jobs', {
    requestId: 'local-optin-var-v2', payload,
  })).json());
  assert.deepEqual(localDb.read(tx => conceptWorkflow(tx, varV2.id)), v2);

  const s1 = await serve(t, png, model);
  const provider1 = createComfyProvider(s1.origin, { localRedesign: false, localConceptLayers: false });
  const handler = conceptHandler(localDb, localArt, true);
  await runTurn(localDb, provider1, handler);
  assert.equal(s1.uploads.length, 1);

  const snapV2 = JobSnapshot.parse((await reqGuided('/projects/' + startedV2.project.projectId + '/jobs')).json());
  const jobV2 = snapV2.jobs.find(j => j.id === startedV2.job.id)!;
  assert.equal(jobV2.state, 'completed');
  assert.ok(jobV2.result?.kind === 'concept');
  const v2ConceptId = jobV2.result.conceptId;
  const artV2 = localDb.read(tx => getArtwork(tx, startedV2.project.projectId, v2ConceptId));
  assert.deepEqual(artV2.workflow, v2);
  assert.equal(z.string().parse(artV2.settings.instructions), expectedV2Words);
  assert.deepEqual(artV2.settings.guide, conceptGuideSpec);

  // 3. Copy-from-v2 with switch OFF (reconciled with #791 newProjectFromConcept + retry safety).
  const localOffApi = await createApi({
    db: localDb, origin: localOrigin, key: Buffer.alloc(32, 6),
    artworkRoot: localArt, buildEnabled: true, splitConcepts: true, guidedConcepts: false,
  });
  cleanupApis.push(localOffApi);
  const reqOff = await signedInClient(localOffApi, localOrigin);

  const copied = StartedConcept.parse((await reqOff(
    `/projects/${startedV2.project.projectId}/concepts/project`,
    { requestId: 'copy-v2-with-switch-off', conceptId: v2ConceptId },
  )).json());
  const copiedReplay = StartedConcept.parse((await reqOff(
    `/projects/${startedV2.project.projectId}/concepts/project`,
    { requestId: 'copy-v2-with-switch-off', conceptId: v2ConceptId },
  )).json());
  assert.deepEqual(copiedReplay, copied, 'replayed copy request returns same project/job');
  assert.deepEqual(localDb.read(tx => conceptWorkflow(tx, copied.job.id)), v2, 'copied v2 concept keeps v2 workflow even when switch is off');
  assert.ok(copied.job.result?.kind === 'concept');
  const copiedArt = localDb.read(tx => getArtwork(tx, copied.project.projectId, copied.job.result!.kind === 'concept' ? copied.job.result!.conceptId : ''));
  assert.deepEqual(copiedArt.workflow, v2);
  assert.deepEqual(copiedArt.settings.guide, conceptGuideSpec);
  assert.deepEqual(copiedArt.settings.copiedFrom, { projectId: startedV2.project.projectId, conceptId: v2ConceptId });

  // Meanwhile a brand-new concept on the switch-off API still pins v1.
  const freshV1 = StartedConcept.parse((await reqOff('/concepts', { requestId: 'fresh-off-v1', payload })).json());
  assert.deepEqual(localDb.read(tx => conceptWorkflow(tx, freshV1.job.id)), v1);

  // 4. Waiting v1 job after offline probe still runs v1 with v1 words and NO guide upload.
  s1.fake.offline = true;
  // Advance varV2 first so freshV1 is next, or pause varV2.
  await reqGuided(`/projects/${startedV2.project.projectId}/jobs/${varV2.id}/control`, { kind: 'pause', attempt: 1 });
  await runTurn(localDb, provider1, handler);
  const s2 = await serve(t, png, model);
  const provider2 = createComfyProvider(s2.origin, { localRedesign: false, localConceptLayers: false });
  await runTurn(localDb, provider2, handler, { now: () => Date.now() + 2000 });
  assert.equal(s2.uploads.length, 0, 'waiting v1 job must not upload a guide');
  const snapFresh = JobSnapshot.parse((await reqOff('/projects/' + freshV1.project.projectId + '/jobs')).json());
  const doneV1 = snapFresh.jobs[0]!;
  assert.equal(doneV1.state, 'completed');
  if (doneV1.result?.kind !== 'concept') assert.fail('Expected concept result');
  const doneV1Id = doneV1.result.conceptId;
  const artV1 = localDb.read(tx => getArtwork(tx, freshV1.project.projectId, doneV1Id));
  assert.deepEqual(artV1.workflow, v1);
  assert.match(z.string().parse(artV1.settings.instructions), /Center a large ornate rectangular frame/);
  assert.equal(artV1.settings.guide, undefined);

  // 4b. Replay of existing 512x512 v1 initial and variation requests keeps working after guided turns ON,
  // while brand-new 512x512 guided requests still fail validation.
  const smallPayload = { ...payload, dimensions: { width: 512, height: 512 } };
  const v1SmallStart = StartedConcept.parse((await reqOff('/concepts', {
    requestId: 'v1-small-initial-replay', payload: smallPayload,
  })).json());
  const v1SmallVar = JobView.parse((await reqOff('/projects/' + v1SmallStart.project.projectId + '/jobs', {
    requestId: 'v1-small-var-replay', payload: smallPayload,
  })).json());
  assert.deepEqual(localDb.read(tx => conceptWorkflow(tx, v1SmallStart.job.id)), v1);
  assert.deepEqual(localDb.read(tx => conceptWorkflow(tx, v1SmallVar.id)), v1);
  const offStartReplay = await reqOff('/concepts', { requestId: 'v1-small-initial-replay', payload: smallPayload });
  assert.equal(offStartReplay.statusCode, 201);
  assert.deepEqual(StartedConcept.parse(offStartReplay.json()), v1SmallStart);
  const offVarReplay = await reqOff('/projects/' + v1SmallStart.project.projectId + '/jobs', {
    requestId: 'v1-small-var-replay', payload: smallPayload,
  });
  assert.equal(offVarReplay.statusCode, 201);
  assert.deepEqual(JobView.parse(offVarReplay.json()), v1SmallVar);
  const onStartReplay = await reqGuided('/concepts', { requestId: 'v1-small-initial-replay', payload: smallPayload });
  assert.equal(onStartReplay.statusCode, 201, 'replaying existing 512x512 v1 initial request must succeed with guided ON');
  assert.deepEqual(StartedConcept.parse(onStartReplay.json()), v1SmallStart);
  const onVarReplay = await reqGuided('/projects/' + v1SmallStart.project.projectId + '/jobs', {
    requestId: 'v1-small-var-replay', payload: smallPayload,
  });
  assert.equal(onVarReplay.statusCode, 201, 'replaying existing 512x512 v1 variation request must succeed with guided ON');
  assert.deepEqual(JobView.parse(onVarReplay.json()), v1SmallVar);
  assert.deepEqual(localDb.read(tx => conceptWorkflow(tx, v1SmallStart.job.id)), v1);
  assert.deepEqual(localDb.read(tx => conceptWorkflow(tx, v1SmallVar.id)), v1);
  const onNewSmallVar = await reqGuided('/projects/' + v1SmallStart.project.projectId + '/jobs', {
    requestId: 'v1-small-new-var-while-guided', payload: smallPayload,
  });
  assert.equal(onNewSmallVar.statusCode, 400);

  // 5. Hosted private-dev API defaults to v1 (even with splitConcepts: true) and opts into v2 with guidedConcepts: true.
  for (const guidedOpt of [undefined, true] as const) {
    const dir = mkdtempDisposableSync(join(tmpdir(), 'scenaria-hosted-2a-'));
    writeFileSync(join(dir.path, 'REVISION'), '0'.repeat(40));
    mkdirSync(join(dir.path, 'dist', 'harness', 'assets'), { recursive: true });
    writeFileSync(join(dir.path, 'dist', 'harness', 'assets', 'app-12345678.js'), '');
    writeFileSync(join(dir.path, 'dist', 'harness', 'index.html'), '<!doctype html><script type="module" src="/assets/app-12345678.js"></script>');
    const hDb = openDatabase(join(dir.path, 'api.sqlite'));
    const hApi = await createApi({
      db: hDb, origin: 'https://www.scenaria.app', key: Buffer.alloc(32, 7),
      privateDevRoot: dir.path, privateDevGenerationUser: 'owner', splitConcepts: true,
      ...(guidedOpt !== undefined && { guidedConcepts: guidedOpt }),
      artworkRoot: join(dir.path, 'art'),
    });
    t.after(async () => { await hApi.close(); hDb.close(); dir.remove(); });
    hDb.write(tx => insertAccount(tx, 'owner', ownerPasswordHash));
    const hReq = await signedInClient(hApi, 'https://www.scenaria.app');
    const hStart = StartedConcept.parse((await hReq('/concepts', { requestId: 'hosted-start', payload })).json());
    const hVar = JobView.parse((await hReq('/projects/' + hStart.project.projectId + '/jobs', { requestId: 'hosted-var', payload })).json());
    const expected = guidedOpt ? v2 : v1;
    assert.deepEqual(hDb.read(tx => conceptWorkflow(tx, hStart.job.id)), expected);
    assert.deepEqual(hDb.read(tx => conceptWorkflow(tx, hVar.id)), expected);
  }

  // 6. Backup and recovery preserve finished and waiting jobs of both v1 and v2, including stored guide.
  const waitingV1 = JobView.parse((await reqOff('/projects/' + freshV1.project.projectId + '/jobs', {
    requestId: 'wait-v1-backup', payload,
  })).json());
  const rootDir = mkdtempDisposableSync(join(tmpdir(), 'scenaria-backup-2a-'));
  t.after(() => rootDir.remove());
  for (const suffix of ['', '-wal', '-shm']) {
    const src = join(localDir.path, 'scenaria.sqlite' + suffix);
    if (existsSync(src)) cpSync(src, join(rootDir.path, 'scenaria.sqlite' + suffix));
  }
  cpSync(localArt, join(rootDir.path, 'art'), { recursive: true });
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
    assert.deepEqual(restoredDb.read(tx => conceptWorkflow(tx, varV2.id)), v2);
    assert.deepEqual(restoredDb.read(tx => conceptWorkflow(tx, copied.job.id)), v2);
    assert.deepEqual(restoredDb.read(tx => conceptWorkflow(tx, freshV1.job.id)), v1);
    assert.deepEqual(restoredDb.read(tx => conceptWorkflow(tx, waitingV1.id)), v1);
    const restoredArt = restoredDb.read(tx => getArtwork(tx, startedV2.project.projectId, v2ConceptId));
    assert.deepEqual(restoredArt.settings.guide, conceptGuideSpec);
  } finally {
    restoredDb.close();
  }
});

void test('interrupted v1 and v2 jobs keep their pinned versions on retry, missing line guide names the file in chat, and unknown_workflow does not blame nodes', async t => {
  const png = await blankPng(fullSize.width, fullSize.height);
  const f = await conceptFixture(true);
  t.after(() => f.close());

  // Interrupted v1 retried -> v1 words, no guide upload.
  const startedV1 = StartedConcept.parse((await f.request('/concepts', { requestId: 'int-v1', payload })).json());
  const s1 = await serve(t, png, model);
  s1.fake.dropView = true;
  await runTurn(f.worker, createComfyProvider(s1.origin), conceptHandler(f.worker, f.artworkRoot));
  const afterIntV1 = JobSnapshot.parse((await f.request('/projects/' + startedV1.project.projectId + '/jobs')).json()).jobs[0]!;
  assert.equal(afterIntV1.state, 'interrupted');
  assert.equal((await f.request('/projects/' + startedV1.project.projectId + '/jobs/' + startedV1.job.id + '/control', {
    kind: 'retry', attempt: afterIntV1.attempt, acknowledged: true,
  })).statusCode, 200);
  const s2 = await serve(t, png, model);
  await runTurn(f.worker, createComfyProvider(s2.origin), conceptHandler(f.worker, f.artworkRoot));
  assert.equal(s2.uploads.length, 0);
  const doneV1 = JobSnapshot.parse((await f.request('/projects/' + startedV1.project.projectId + '/jobs')).json()).jobs[0]!;
  assert.equal(doneV1.state, 'completed');
  assert.ok(doneV1.result?.kind === 'concept');
  assert.equal(f.worker.read(tx => getArtwork(tx, startedV1.project.projectId, doneV1.result!.kind === 'concept' ? doneV1.result!.conceptId : '')).settings.guide, undefined);

  // Interrupted v2 retried -> v2 words, guide uploaded.
  const jobV2 = JobView.parse((await f.request('/projects/' + startedV1.project.projectId + '/jobs', {
    requestId: 'int-v2', payload,
  })).json());
  f.worker.write(tx => tx.run('UPDATE concept_requests SET workflow = ? WHERE job = ?', JSON.stringify(v2), jobV2.id));
  const s3 = await serve(t, png, model);
  s3.fake.dropView = true;
  await runTurn(f.worker, createComfyProvider(s3.origin), conceptHandler(f.worker, f.artworkRoot));
  const afterIntV2 = JobSnapshot.parse((await f.request('/projects/' + startedV1.project.projectId + '/jobs')).json()).jobs.find(j => j.id === jobV2.id)!;
  assert.equal(afterIntV2.state, 'interrupted');
  assert.equal((await f.request('/projects/' + startedV1.project.projectId + '/jobs/' + jobV2.id + '/control', {
    kind: 'retry', attempt: afterIntV2.attempt, acknowledged: true,
  })).statusCode, 200);
  const s4 = await serve(t, png, model);
  await runTurn(f.worker, createComfyProvider(s4.origin), conceptHandler(f.worker, f.artworkRoot));
  assert.equal(s4.uploads.length, 1);
  const doneV2 = JobSnapshot.parse((await f.request('/projects/' + startedV1.project.projectId + '/jobs')).json()).jobs.find(j => j.id === jobV2.id)!;
  assert.equal(doneV2.state, 'completed');
  assert.ok(doneV2.result?.kind === 'concept');
  assert.deepEqual(
    f.worker.read(tx => getArtwork(tx, startedV1.project.projectId, doneV2.result!.kind === 'concept' ? doneV2.result!.conceptId : '')).settings.guide,
    conceptGuideSpec,
  );

  // Missing line guide model blocks concept job and names the file in chat.
  const missingJob = JobView.parse((await f.request('/projects/' + startedV1.project.projectId + '/jobs', {
    requestId: 'missing-guide', payload,
  })).json());
  f.worker.write(tx => tx.run('UPDATE concept_requests SET workflow = ? WHERE job = ?', JSON.stringify(v2), missingJob.id));
  s4.fake.files.set('controlnet', []);
  await runTurn(f.worker, createComfyProvider(s4.origin), conceptHandler(f.worker, f.artworkRoot));
  const missSnap = JobSnapshot.parse((await f.request('/projects/' + startedV1.project.projectId + '/jobs')).json());
  assert.equal(missSnap.jobs.find(j => j.id === missingJob.id)?.state, 'blocked');
  const summary = missSnap.chat.entries.find(e => e.jobId === missingJob.id && e.message.kind === 'summary');
  assert.ok(summary && summary.message.kind === 'summary');
  assert.match(summary.message.text, /flux1-dev-controlnet-union-pro-2\.0\.safetensors/);

  // Unknown workflow blocks WITHOUT claiming ComfyUI nodes are missing.
  const unkJob = JobView.parse((await f.request('/projects/' + startedV1.project.projectId + '/jobs', {
    requestId: 'unk-wf', payload,
  })).json());
  f.worker.write(tx => tx.run('UPDATE concept_requests SET workflow = ? WHERE job = ?', JSON.stringify({ id: 'flux-concept', version: 'v99' }), unkJob.id));
  s4.fake.files.set('controlnet', [controlNet]);
  await runTurn(f.worker, createComfyProvider(s4.origin), conceptHandler(f.worker, f.artworkRoot));
  const unkSnap = JobSnapshot.parse((await f.request('/projects/' + startedV1.project.projectId + '/jobs')).json());
  assert.equal(unkSnap.jobs.find(j => j.id === unkJob.id)?.state, 'blocked');
  assert.equal(unkSnap.chat.entries.find(e => e.jobId === unkJob.id && e.message.kind === 'summary'), undefined);

  // Worker blocks a queued v2 job with non-1152x672 dimensions before dispatch (0 uploads) and posts reason in chat.
  const badSizeJob = JobView.parse((await f.request('/projects/' + startedV1.project.projectId + '/jobs', {
    requestId: 'worker-v2-bad-size',
    payload: { ...payload, dimensions: { width: 512, height: 512 } },
  })).json());
  f.worker.write(tx => tx.run('UPDATE concept_requests SET workflow = ? WHERE job = ?', JSON.stringify(v2), badSizeJob.id));
  const uploadsBefore = s4.uploads.length;
  await runTurn(f.worker, createComfyProvider(s4.origin), conceptHandler(f.worker, f.artworkRoot));
  assert.equal(s4.uploads.length, uploadsBefore, 'worker must not upload a guide for non-1152x672 v2 job');
  const badSnap = JobSnapshot.parse((await f.request('/projects/' + startedV1.project.projectId + '/jobs')).json());
  assert.equal(badSnap.jobs.find(j => j.id === badSizeJob.id)?.state, 'blocked');
  const badSummary = badSnap.chat.entries.find(e => e.jobId === badSizeJob.id && e.message.kind === 'summary');
  assert.ok(badSummary && badSummary.message.kind === 'summary');
  assert.match(badSummary.message.text, /1152 by 672/);
});

void test('server entry points wire SCENARIA_GUIDED_CONCEPTS and SCENARIA_DEV_GUIDED_CONCEPTS off by default', () => {
  const localSrc = readFileSync('api/server.ts', 'utf8');
  assert.match(localSrc, /SCENARIA_GUIDED_CONCEPTS:\s*guidedConcepts/);
  assert.match(localSrc, /guidedConcepts:\s*guidedConcepts\s*===\s*'1'/);
  const localToolSrc = readFileSync('tools/local.ts', 'utf8');
  assert.match(localToolSrc, /process\.env\.SCENARIA_GUIDED_CONCEPTS\s*===\s*'1'/);
  assert.match(localToolSrc, /guidedConcepts,/);
  const hostedSrc = readFileSync('hosted/dev/server.ts', 'utf8');
  assert.match(hostedSrc, /SCENARIA_DEV_GUIDED_CONCEPTS:\s*guidedConcepts/);
  assert.match(hostedSrc, /guidedConcepts:\s*guidedConcepts\s*===\s*'1'/);
});

void test('disconnected, shifted, 5-column, 15-cell, and asymmetric boards (including touching objects) keep both removals and preserve all non-board art', async () => {
  const full = fullSize;
  const prompt = 'A bright sunlit tropical coral reef with a pearl-inlaid frame, a cheerful sea turtle on the left and a treasure chest on the right.';
  const words = { ...removalWords(readDirection(prompt)), concept: prompt };

  const concept = new Uint8Array(full.width * full.height * 4);
  fillRect(concept, full.width, [0, 0, full.width, full.height], [40, 80, 110]);
  fillRect(concept, full.width, [296, 150, 856, 510], [180, 160, 120]);
  fillRect(concept, full.width, [312, 166, 840, 494], [25, 35, 45]);
  const leftProp: readonly [number, number, number, number] = [60, 340, 352, 620]; // overlaps opening x=312..352
  const rightProp: readonly [number, number, number, number] = [800, 340, 1090, 620]; // overlaps opening x=800..840
  const topOrnament: readonly [number, number, number, number] = [500, 100, 650, 162]; // non-board art 4px above opening
  fillRect(concept, full.width, leftProp, [220, 120, 40]);
  fillRect(concept, full.width, rightProp, [230, 190, 50]);
  fillRect(concept, full.width, topOrnament, [210, 60, 180]);

  const bg = new Uint8Array(concept.length);
  fillRect(bg, full.width, [0, 0, full.width, full.height], [40, 80, 110]);
  const frameLayer = new Uint8Array(concept.length);
  fillRect(frameLayer, full.width, [296, 150, 856, 510], [180, 160, 120]);
  fillRect(frameLayer, full.width, [312, 166, 840, 494], [0, 0, 0], 0);
  const emptyLayer = new Uint8Array(concept.length);

  const noLeft = concept.slice();
  fillRect(noLeft, full.width, [60, 340, 312, 620], [40, 80, 110]);
  fillRect(noLeft, full.width, [312, 340, 352, 620], [25, 35, 45]);
  const noRight = concept.slice();
  fillRect(noRight, full.width, [840, 340, 1090, 620], [40, 80, 110]);
  fillRect(noRight, full.width, [800, 340, 840, 620], [25, 35, 45]);
  const reelMask = new Uint8Array(concept.length);
  fillRect(reelMask, full.width, [312, 166, 840, 494], [255, 255, 255]);

  const fiveCols = (dx: number) => Array.from({ length: 5 }, (_, c) =>
    [312 + dx + c * 106, 166, 312 + dx + c * 106 + 96, 494] as const);
  const fifteenCells = (dx: number) => Array.from({ length: 15 }, (_, idx) => {
    const c = idx % 5, r = Math.floor(idx / 5);
    return [312 + dx + c * 106, 166 + r * 110, 312 + dx + c * 106 + 96, 166 + r * 110 + 99] as const;
  });

  const cases: readonly {
    name: string;
    boxes: readonly (readonly [number, number, number, number])[];
    gridded?: boolean;
    includeObjects: boolean;
    withFrame: boolean;
    fullLoop: boolean;
  }[] = [
    { name: 'whole board', boxes: [[312, 166, 840, 494]], includeObjects: false, withFrame: true, fullLoop: false },
    { name: 'whole gridded board without separate frame', boxes: [[312, 166, 840, 494]], gridded: true, includeObjects: false, withFrame: false, fullLoop: true },
    { name: 'shifted 40px left', boxes: [[272, 166, 800, 494]], includeObjects: false, withFrame: true, fullLoop: false },
    { name: 'shifted 40px right', boxes: [[352, 166, 880, 494]], includeObjects: false, withFrame: true, fullLoop: false },
    { name: 'two halves', boxes: [[312, 166, 566, 494], [586, 166, 840, 494]], includeObjects: false, withFrame: true, fullLoop: false },
    { name: '5 columns centered', boxes: fiveCols(0), includeObjects: false, withFrame: true, fullLoop: false },
    { name: '5 columns shifted 24px left', boxes: fiveCols(-24), includeObjects: false, withFrame: true, fullLoop: true },
    { name: '5 columns shifted 24px left without separate frame', boxes: fiveCols(-24), includeObjects: false, withFrame: false, fullLoop: false },
    { name: '15 disconnected cells centered', boxes: fifteenCells(0), includeObjects: false, withFrame: true, fullLoop: false },
    { name: '15 disconnected cells shifted 24px left', boxes: fifteenCells(-24), includeObjects: false, withFrame: true, fullLoop: false },
    { name: '15 disconnected cells shifted 24px left without separate frame', boxes: fifteenCells(-24), includeObjects: false, withFrame: false, fullLoop: false },
    { name: 'asymmetric two-piece board', boxes: [[312, 166, 480, 494], [500, 166, 840, 494]], includeObjects: false, withFrame: true, fullLoop: false },
    { name: '5 columns touching both overlapping objects', boxes: fiveCols(0), includeObjects: true, withFrame: true, fullLoop: false },
    { name: '15 cells touching both overlapping objects', boxes: fifteenCells(0), includeObjects: true, withFrame: true, fullLoop: true },
    { name: 'asymmetric board touching both overlapping objects', boxes: [[312, 166, 480, 494], [500, 166, 840, 494]], includeObjects: true, withFrame: true, fullLoop: true },
  ];

  for (const tc of cases) {
    const fgLayer = new Uint8Array(concept.length);
    for (const box of tc.boxes) fillRect(fgLayer, full.width, box, [25, 35, 45]);
    if (tc.gridded) {
      // Grid lines keep the board textured rather than a flat plain panel, so without a separate frame it lands in Foreground.
      for (let c = 1; c < 5; c++) {
        const gx = Math.round(312 + c * 528 / 5);
        fillRect(fgLayer, full.width, [gx - 3, 166, gx + 3, 494], [75, 85, 95]);
      }
      for (let r = 1; r < 3; r++) {
        const gy = Math.round(166 + r * 328 / 3);
        fillRect(fgLayer, full.width, [312, gy - 3, 840, gy + 3], [75, 85, 95]);
      }
    }
    fillRect(fgLayer, full.width, topOrnament, [210, 60, 180]);
    if (tc.includeObjects) {
      fillRect(fgLayer, full.width, leftProp, [220, 120, 40]);
      fillRect(fgLayer, full.width, rightProp, [230, 190, 50]);
    }

    let planned = planStages('combined', words);
    let state = startState(concept, full);
    state = await applyStage(state, planned[0]!, concept, full, [
      { ...full, pixels: concept },
      { ...full, pixels: bg },
      { ...full, pixels: tc.withFrame ? frameLayer : emptyLayer },
      { ...full, pixels: fgLayer },
    ]);
    assert.equal(hasForegroundBoard(state.split, concept), true, tc.name + ': board must be detected');
    planned = stagesLeft(planned, state);
    assert.deepEqual(planned.filter(s => s.stage === 'objects').map(s => s.side), ['left', 'right'], tc.name + ': must keep both side removals');
    if (!tc.fullLoop) continue;

    state = await applyStage(state, planned[0]!, concept, full, [{ ...full, pixels: noLeft }]);
    planned = stagesLeft(planned, state);
    state = await applyStage(state, planned[0]!, concept, full, [{ ...full, pixels: noRight }]);
    planned = stagesLeft(planned, state);
    state = await applyStage(state, planned[0]!, concept, full, [{ ...full, pixels: reelMask }]);
    const { layers } = assembleLayers(state, concept, full);

    assert.equal(layers.foreground[(250 * full.width + 576) * 4 + 3], 0, tc.name + ': board center must be behind reels');
    assert.equal(layers.foreground[(450 * full.width + 160) * 4 + 3], 255, tc.name + ': left side object outside opening preserved');
    assert.equal(layers.foreground[(450 * full.width + 332) * 4 + 3], 255, tc.name + ': left overlapping object inside opening preserved');
    assert.equal(layers.foreground[(450 * full.width + 820) * 4 + 3], 255, tc.name + ': right overlapping object inside opening preserved');
    assert.equal(layers.foreground[(450 * full.width + 990) * 4 + 3], 255, tc.name + ': right side object outside opening preserved');
    assert.equal(layers.foreground[(160 * full.width + 576) * 4 + 3], 255, tc.name + ': top non-board ornament near opening preserved');
  }

  // Asymmetric overlap: left object overlaps the opening deeply while right object stays outside the opening.
  const asymConcept = new Uint8Array(full.width * full.height * 4);
  fillRect(asymConcept, full.width, [0, 0, full.width, full.height], [40, 80, 110]);
  fillRect(asymConcept, full.width, [296, 150, 856, 510], [180, 160, 120]);
  fillRect(asymConcept, full.width, [312, 166, 840, 494], [25, 35, 45]);
  const deepLeft: readonly [number, number, number, number] = [60, 340, 400, 620];
  const clearRight: readonly [number, number, number, number] = [870, 340, 1090, 620];
  fillRect(asymConcept, full.width, deepLeft, [220, 120, 40]);
  fillRect(asymConcept, full.width, clearRight, [230, 190, 50]);
  const asymNoLeft = asymConcept.slice();
  fillRect(asymNoLeft, full.width, [60, 340, 312, 620], [40, 80, 110]);
  fillRect(asymNoLeft, full.width, [312, 340, 400, 620], [25, 35, 45]);
  const asymNoRight = asymConcept.slice();
  fillRect(asymNoRight, full.width, clearRight, [40, 80, 110]);
  const asymFg = new Uint8Array(asymConcept.length);
  for (const box of fiveCols(-24)) fillRect(asymFg, full.width, box, [25, 35, 45]);
  fillRect(asymFg, full.width, deepLeft, [220, 120, 40]);
  fillRect(asymFg, full.width, clearRight, [230, 190, 50]);

  let asymPlan = planStages('combined', words);
  let asymState = startState(asymConcept, full);
  asymState = await applyStage(asymState, asymPlan[0]!, asymConcept, full, [
    { ...full, pixels: asymConcept }, { ...full, pixels: bg }, { ...full, pixels: frameLayer }, { ...full, pixels: asymFg },
  ]);
  assert.equal(hasForegroundBoard(asymState.split, asymConcept), true, 'asymmetric overlap: board must be detected');
  asymPlan = stagesLeft(asymPlan, asymState);
  assert.deepEqual(asymPlan.filter(s => s.stage === 'objects').map(s => s.side), ['left', 'right']);
  asymState = await applyStage(asymState, asymPlan[0]!, asymConcept, full, [{ ...full, pixels: asymNoLeft }]);
  asymPlan = stagesLeft(asymPlan, asymState);
  asymState = await applyStage(asymState, asymPlan[0]!, asymConcept, full, [{ ...full, pixels: asymNoRight }]);
  asymPlan = stagesLeft(asymPlan, asymState);
  asymState = await applyStage(asymState, asymPlan[0]!, asymConcept, full, [{ ...full, pixels: reelMask }]);
  const { layers: asymLayers } = assembleLayers(asymState, asymConcept, full);
  assert.equal(asymLayers.foreground[(250 * full.width + 576) * 4 + 3], 0, 'asymmetric overlap: board center behind reels');
  assert.equal(asymLayers.foreground[(450 * full.width + 380) * 4 + 3], 255, 'asymmetric overlap: deep left overlap preserved');
  assert.equal(asymLayers.foreground[(450 * full.width + 980) * 4 + 3], 255, 'asymmetric overlap: non-overlapping right object preserved');
});

void test('genuine staged removals drop 100% of +16 board illumination (including adjacent boundary) and survive worker restarts', async t => {
  const full = fullSize;
  const prompt = 'A dark lantern temple with an ornate wood frame, a copper lantern on the left and a stone guardian on the right.';
  const words = { ...removalWords(readDirection(prompt)), concept: prompt };

  const concept = new Uint8Array(full.width * full.height * 4);
  fillRect(concept, full.width, [0, 0, full.width, full.height], [40, 80, 110]);
  fillRect(concept, full.width, [296, 150, 856, 510], [180, 160, 120]);
  fillRect(concept, full.width, [312, 166, 840, 494], [25, 35, 45]);
  const leftProp: readonly [number, number, number, number] = [60, 340, 352, 620];
  const rightProp: readonly [number, number, number, number] = [800, 340, 1090, 620];
  // +16 illumination on board DIRECTLY TOUCHING the left object boundary x=352!
  const glowBox: readonly [number, number, number, number] = [352, 260, 452, 494];
  fillRect(concept, full.width, glowBox, [41, 51, 61]);
  fillRect(concept, full.width, leftProp, [220, 120, 40]);
  fillRect(concept, full.width, rightProp, [230, 190, 50]);

  const bg = new Uint8Array(concept.length);
  fillRect(bg, full.width, [0, 0, full.width, full.height], [40, 80, 110]);
  const frameLayer = new Uint8Array(concept.length);
  fillRect(frameLayer, full.width, [296, 150, 856, 510], [180, 160, 120]);
  fillRect(frameLayer, full.width, [312, 166, 840, 494], [0, 0, 0], 0);
  const boardAndObjects = new Uint8Array(concept.length);
  fillRect(boardAndObjects, full.width, [312, 166, 840, 494], [25, 35, 45]);
  fillRect(boardAndObjects, full.width, glowBox, [41, 51, 61]);
  fillRect(boardAndObjects, full.width, leftProp, [220, 120, 40]);
  fillRect(boardAndObjects, full.width, rightProp, [230, 190, 50]);

  const noLeftGlow = concept.slice();
  fillRect(noLeftGlow, full.width, [60, 340, 312, 620], [40, 80, 110]);
  fillRect(noLeftGlow, full.width, [312, 340, 352, 620], [25, 35, 45]);
  fillRect(noLeftGlow, full.width, glowBox, [25, 35, 45]); // glow cleared when lantern removed

  const noRight = concept.slice();
  fillRect(noRight, full.width, [840, 340, 1090, 620], [40, 80, 110]);
  fillRect(noRight, full.width, [800, 340, 840, 620], [25, 35, 45]);

  const reelMask = new Uint8Array(concept.length);
  fillRect(reelMask, full.width, [312, 166, 840, 494], [255, 255, 255]);

  // Direct objectRemovalMask sanity check: 0 illuminated pixels even right at x=352.
  const directMask = objectRemovalMask(concept, noLeftGlow, full, 'left', { ...full, pixels: frameLayer.filter((_, i) => i % 4 === 3) });
  let directGlowCount = 0;
  for (let y = glowBox[1]; y < glowBox[3]; y++) for (let x = glowBox[0]; x < glowBox[2]; x++) {
    if (directMask[y * full.width + x]) directGlowCount++;
  }
  assert.equal(directGlowCount, 0, 'objectRemovalMask must retain zero +16 illuminated board pixels even at the object boundary');

  // Run 1: in-memory staged loop.
  let pMem = planStages('combined', words);
  let sMem = startState(concept, full);
  sMem = await applyStage(sMem, pMem[0]!, concept, full, [
    { ...full, pixels: concept }, { ...full, pixels: bg }, { ...full, pixels: frameLayer }, { ...full, pixels: boardAndObjects },
  ]);
  pMem = stagesLeft(pMem, sMem);
  sMem = await applyStage(sMem, pMem[0]!, concept, full, [{ ...full, pixels: noLeftGlow }]);
  pMem = stagesLeft(pMem, sMem);
  sMem = await applyStage(sMem, pMem[0]!, concept, full, [{ ...full, pixels: noRight }]);
  pMem = stagesLeft(pMem, sMem);
  sMem = await applyStage(sMem, pMem[0]!, concept, full, [{ ...full, pixels: reelMask }]);
  assert.ok(sMem.taken && sMem.taken.includes(1), 'taken mask remains available after reels stage');
  const { layers: memLayers } = assembleLayers(sMem, concept, full);

  // Verify ZERO illuminated pixels remain in Foreground (even at x=352, 0px from the object!).
  let glowInFg = 0;
  for (let y = glowBox[1]; y < glowBox[3]; y++) for (let x = glowBox[0]; x < glowBox[2]; x++) {
    if (memLayers.foreground[(y * full.width + x) * 4 + 3]! > 0) glowInFg++;
  }
  assert.equal(glowInFg, 0, 'all illuminated board pixels (interior and boundary) must be cleared from Foreground');
  // Verify 100% of left overlap inside opening (x=312..351, y=340..493) is preserved!
  for (let y = 340; y < 494; y += 5) for (let x = 312; x < 352; x += 4) {
    assert.equal(memLayers.foreground[(y * full.width + x) * 4 + 3], 255, `left overlap (${x},${y}) preserved`);
  }
  for (let y = 340; y < 494; y += 5) for (let x = 800; x < 840; x += 4) {
    assert.equal(memLayers.foreground[(y * full.width + x) * 4 + 3], 255, `right overlap (${x},${y}) preserved`);
  }

  // Run 2: persist & reload SplitState via artworkStore + saveState/readState between EVERY stage (simulated worker restarts).
  const dir = mkdtempDisposableSync(join(tmpdir(), 'scenaria-split-restart-'));
  const db = openDatabase(join(dir.path, 'scenaria.sqlite'));
  t.after(() => { db.close(); dir.remove(); });
  db.migrate(appMigrations);
  const pw = await hash('test');
  const ownerId = db.write(tx => insertAccount(tx, 'artist', pw));
  const { projectId } = db.write(tx => createProject(tx, ownerId, { requestId: 'restart-test', name: 'Restart' }).project);
  const store = artworkStore(db, join(dir.path, 'art'));
  const conceptPng = await sharp(concept, { raw: { ...full, channels: 4 } }).png().toBuffer();
  await store.publish(projectId, {
    variant: { id: 'concept-1', assetId: 'concept-1', sourceId: 'concept-1', pivot: { x: 0, y: 0 },
      crop: { source: full, output: full, region: { x: 0, y: 0, ...full } } },
    prompt, provider: 'comfyui', model, workflow: v2, references: [], derivatives: [], settings: {},
  }, [{ id: 'concept-1', bytes: conceptPng }], () => undefined);

  const stageInputs: readonly (readonly { width: number; height: number; pixels: Uint8Array }[])[] = [
    [{ ...full, pixels: concept }, { ...full, pixels: bg }, { ...full, pixels: frameLayer }, { ...full, pixels: boardAndObjects }],
    [{ ...full, pixels: noLeftGlow }],
    [{ ...full, pixels: noRight }],
    [{ ...full, pixels: reelMask }],
  ];
  let pDisk = planStages('combined', words);
  let savedPics: ReturnType<typeof saveState> | undefined;
  let stepIdx = 0;
  for (const pics of stageInputs) {
    const loaded = savedPics ? await readState(store, projectId, savedPics) : undefined;
    const prev = loaded?.state ?? startState(concept, full);
    const files = pictureFiles([['concept-1', { ...full, pixels: concept }], ...(loaded?.pictures ?? [])]);
    const next = await applyStage(prev, pDisk[0]!, concept, full, pics);
    savedPics = saveState(next, full, files);
    const added = await files.files();
    if (added.length) {
      const stageId = `stage-${++stepIdx}`;
      await store.publish(projectId, {
        variant: { id: stageId, assetId: stageId, sourceId: stageId, pivot: { x: 0, y: 0 },
          crop: { source: full, output: full, region: { x: 0, y: 0, ...full } } },
        prompt: '', provider: 'comfyui', model, workflow: v1, references: ['concept-1'],
        derivatives: added.map(f => f.id), settings: {},
      }, [{ id: stageId, bytes: conceptPng }, ...added], () => undefined);
    }
    pDisk = stagesLeft(pDisk, next);
  }
  assert.ok(savedPics?.taken, 'taken mask persisted in checkpoint across worker restarts');
  const finalLoaded = await readState(store, projectId, savedPics);
  const { layers: diskLayers } = assembleLayers(finalLoaded.state, concept, full);
  assert.deepEqual(diskLayers.foreground, memLayers.foreground, 'restarted foreground byte-identical to in-memory run');
  assert.deepEqual(diskLayers.background, memLayers.background, 'restarted background byte-identical to in-memory run');
  assert.deepEqual(diskLayers.frame, memLayers.frame, 'restarted frame byte-identical to in-memory run');
});

void test('One pass clears board and 6px board ring while keeping side and top non-board art, and non-board splits stay unchanged without regressions', async () => {
  const size = { width: 240, height: 160 };
  const opening: readonly [number, number, number, number] = [48, 28, 192, 132];
  const reel = new Uint8Array(size.width * size.height);
  for (let y = opening[1]; y < opening[3]; y++) for (let x = opening[0]; x < opening[2]; x++) reel[y * size.width + x] = 255;
  const reelPic = { ...size, pixels: reel.reduce((rgba, v, i) => { rgba.fill(v, i * 4, i * 4 + 4); return rgba; }, new Uint8Array(reel.length * 4)) };

  const concept = new Uint8Array(size.width * size.height * 4);
  fillRect(concept, size.width, [0, 0, size.width, size.height], [60, 60, 60]);
  fillRect(concept, size.width, [36, 16, 204, 144], [150, 150, 150]);
  fillRect(concept, size.width, opening, [30, 30, 30]);
  const bg = new Uint8Array(concept.length);
  fillRect(bg, size.width, [0, 0, size.width, size.height], [60, 60, 60]);
  const frameLayer = new Uint8Array(concept.length);
  fillRect(frameLayer, size.width, [36, 16, 204, 144], [150, 150, 150]);
  fillRect(frameLayer, size.width, opening, [0, 0, 0], 0);

  // 1. One pass: board with 6px ring + non-overlapping left prop + right prop + top ornament all in Foreground.
  const leftProp: readonly [number, number, number, number] = [8, 70, 44, 145];
  const rightProp: readonly [number, number, number, number] = [196, 70, 232, 145];
  const topCrest: readonly [number, number, number, number] = [95, 4, 145, 26];
  const c1 = concept.slice();
  fillRect(c1, size.width, leftProp, [220, 120, 40]);
  fillRect(c1, size.width, rightProp, [40, 180, 220]);
  fillRect(c1, size.width, topCrest, [200, 60, 190]);
  const fgLayer = new Uint8Array(concept.length);
  fillRect(fgLayer, size.width, [42, 22, 198, 138], [30, 30, 30]); // 6px board ring around opening
  fillRect(fgLayer, size.width, leftProp, [220, 120, 40]);
  fillRect(fgLayer, size.width, rightProp, [40, 180, 220]);
  fillRect(fgLayer, size.width, topCrest, [200, 60, 190]);

  const { split } = assignLayers([c1, bg, frameLayer, fgLayer], size, c1);
  assert.equal(hasForegroundBoard(split, c1), true);
  const afterReels = await applyStage({ bare: bg, split }, { stage: 'reels' }, c1, size, [reelPic]);
  const { layers } = assembleLayers(afterReels, c1, size);
  assert.equal(layers.foreground[(80 * size.width + 120) * 4 + 3], 0, 'board center behind reels');
  assert.equal(layers.foreground[(25 * size.width + 65) * 4 + 3], 0, '6px board ring away from objects cleared');
  assert.equal(layers.foreground[(110 * size.width + 25) * 4 + 3], 255, 'left side prop preserved');
  assert.equal(layers.foreground[(110 * size.width + 215) * 4 + 3], 255, 'right side prop preserved');
  assert.equal(layers.foreground[(23 * size.width + 120) * 4 + 3], 255, 'top crest near opening preserved');

  // 2. Non-board splits: byte-identical behavior, no `taken` recorded, v1 60% object & pendant preserved.
  const v1ObjFg = new Uint8Array(size.width * size.height);
  for (let y = opening[1]; y < opening[3]; y++) for (let x = opening[0]; x < 48 + 86; x++) v1ObjFg[y * size.width + x] = 255;
  const v1Split = { foreground: { ...size, pixels: v1ObjFg }, background: { ...size, pixels: bg } };
  assert.equal(hasForegroundBoard(v1Split), false, '60% left-side object is not a full board');
  assert.equal(clearOpening(v1Split, concept, size, reel), v1Split, 'non-board split returns same split reference unchanged');

  // Normal v1 Combined split with both side objects already in Foreground (no board): skips both removals and records no `taken`.
  const normalFg = new Uint8Array(concept.length);
  fillRect(normalFg, size.width, leftProp, [220, 120, 40]);
  fillRect(normalFg, size.width, rightProp, [40, 180, 220]);
  const prompt = 'A lantern garden with a wood frame, a lantern on the left and a statue on the right.';
  const words = { ...removalWords(readDirection(prompt)), concept: prompt };
  const normalPlan = planStages('combined', words);
  const normalState = await applyStage(startState(c1, size), normalPlan[0]!, c1, size, [
    { ...size, pixels: c1 }, { ...size, pixels: bg }, { ...size, pixels: frameLayer }, { ...size, pixels: normalFg },
  ]);
  assert.equal(hasForegroundBoard(normalState.split, c1), false);
  const remaining = stagesLeft(normalPlan, normalState);
  assert.deepEqual(remaining.filter(s => s.stage === 'objects'), [], 'non-board split with filled sides still skips removals');
  assert.equal(normalState.taken, undefined, 'non-board split records no taken mask');
});

void test('non-guided splits keep side objects and hanging ornaments, One pass/ineffective/low-contrast overlaps and nearby ornaments stay whole, and 15-cell/asymmetric boards clear', async () => {
  const size = { width: 240, height: 160 };
  const opening: readonly [number, number, number, number] = [48, 28, 192, 132];
  const frameBox: readonly [number, number, number, number] = [36, 16, 204, 144];
  const reel = new Uint8Array(size.width * size.height);
  for (let y = opening[1]; y < opening[3]; y++) for (let x = opening[0]; x < opening[2]; x++) reel[y * size.width + x] = 255;
  const reelPic = { ...size, pixels: reel.reduce((rgba, v, i) => { rgba.fill(v, i * 4, i * 4 + 4); return rgba; }, new Uint8Array(reel.length * 4)) };
  const countSolid = (mask: Uint8Array, [x0, y0, x1, y1]: readonly [number, number, number, number]) => {
    let n = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (mask[y * size.width + x]! >= 128) n++;
    return n;
  };
  const bg = new Uint8Array(size.width * size.height * 4);
  fillRect(bg, size.width, [0, 0, 240, 160], [60, 60, 60]);
  const frameCov = new Uint8Array(size.width * size.height);
  for (let y = frameBox[1]; y < frameBox[3]; y++) for (let x = frameBox[0]; x < frameBox[2]; x++) frameCov[y * size.width + x] = 255;
  for (let y = opening[1]; y < opening[3]; y++) for (let x = opening[0]; x < opening[2]; x++) frameCov[y * size.width + x] = 0;
  const frameFill = bg.slice();
  fillRect(frameFill, size.width, frameBox, [150, 150, 150]);
  const frame = { coverage: { ...size, pixels: frameCov }, fill: { ...size, pixels: frameFill } };
  const prompt = 'A lantern garden with a wood frame, a lantern on the left and a statue on the right.';
  const words = { ...removalWords(readDirection(prompt)), concept: prompt };

  // 1a. Non-guided split: two side objects (20,520 px) reaching into the opening with NO board.
  {
    const left: readonly [number, number, number, number] = [10, 32, 118, 127];
    const right: readonly [number, number, number, number] = [122, 32, 230, 127];
    const concept = bg.slice();
    fillRect(concept, size.width, frameBox, [150, 150, 150]);
    fillRect(concept, size.width, opening, [60, 60, 60]);
    fillRect(concept, size.width, left, [220, 120, 40]);
    fillRect(concept, size.width, right, [40, 180, 220]);
    const fg = new Uint8Array(size.width * size.height);
    for (const b of [left, right]) for (let y = b[1]; y < b[3]; y++) for (let x = b[0]; x < b[2]; x++) fg[y * size.width + x] = 255;
    const split = { foreground: { ...size, pixels: fg }, background: { ...size, pixels: bg }, frame };
    assert.equal(hasForegroundBoard(split), false, 'two side objects without board must not classify as board (1-arg)');
    assert.equal(hasForegroundBoard(split, concept), false, 'two side objects without board must not classify as board (2-arg)');
    const planned = planStages('combined', words);
    const leftStages = stagesLeft(planned, { bare: bg, split, hasBoard: false });
    assert.deepEqual(leftStages.filter(s => s.stage === 'objects'), [], 'two side objects without board schedule zero removals');
    const cleared = clearOpening(split, concept, size, reel);
    assert.equal(cleared, split, 'non-board split returns same reference');
    assert.equal(countSolid(cleared.foreground.pixels, [0, 0, 240, 160]), 20520);
  }

  // 1b. Non-guided split: hanging ornament (9,888 px inside opening) with NO board.
  {
    const orn: readonly [number, number, number, number] = [68, 4, 171, 124];
    const concept = bg.slice();
    fillRect(concept, size.width, frameBox, [150, 150, 150]);
    fillRect(concept, size.width, opening, [60, 60, 60]);
    fillRect(concept, size.width, orn, [210, 170, 60]);
    const fg = new Uint8Array(size.width * size.height);
    for (let y = orn[1]; y < orn[3]; y++) for (let x = orn[0]; x < orn[2]; x++) fg[y * size.width + x] = 255;
    const split = { foreground: { ...size, pixels: fg }, background: { ...size, pixels: bg }, frame };
    assert.equal(hasForegroundBoard(split), false, 'hanging ornament without board must not classify as board (1-arg)');
    assert.equal(hasForegroundBoard(split, concept), false, 'hanging ornament without board must not classify as board (2-arg)');
    const cleared = clearOpening(split, concept, size, reel);
    assert.equal(cleared, split);
    assert.equal(countSolid(cleared.foreground.pixels, opening), 9888);
  }

  // 2a, 2b, 2d. One pass AND Combined with ineffective removals: board + 1,488px overlapping side objects + separate 150px ornament right outside opening.
  {
    const left: readonly [number, number, number, number] = [8, 70, 60, 145];
    const right: readonly [number, number, number, number] = [180, 70, 232, 145];
    const nearOrn: readonly [number, number, number, number] = [105, 22, 135, 27]; // 30x5 = 150 px, 1px above opening
    const concept = bg.slice();
    fillRect(concept, size.width, frameBox, [150, 150, 150]);
    fillRect(concept, size.width, opening, [30, 30, 30]);
    fillRect(concept, size.width, left, [220, 120, 40]);
    fillRect(concept, size.width, right, [40, 180, 220]);
    fillRect(concept, size.width, nearOrn, [200, 60, 190]);
    const fg = new Uint8Array(size.width * size.height);
    for (const b of [opening, left, right, nearOrn]) for (let y = b[1]; y < b[3]; y++) for (let x = b[0]; x < b[2]; x++) fg[y * size.width + x] = 255;
    const split = { foreground: { ...size, pixels: fg }, background: { ...size, pixels: bg }, frame };
    assert.equal(hasForegroundBoard(split, concept), true);

    // One pass: no removals run at all.
    const onePass = await applyStage({ bare: bg, split, hasBoard: true }, { stage: 'reels' }, concept, size, [reelPic]);
    const overlapOnePass = countSolid(onePass.split.foreground.pixels, [48, 70, 60, 132])
      + countSolid(onePass.split.foreground.pixels, [180, 70, 192, 132]);
    assert.equal(overlapOnePass, 1488, 'One pass keeps all 1,488 overlapping side-object pixels');
    assert.equal(countSolid(onePass.split.foreground.pixels, nearOrn), 150, 'separate 150px ornament immediately outside opening preserved');
    assert.equal(onePass.split.foreground.pixels[80 * size.width + 120], 0, 'board center cleared behind reels');

    // Combined with ineffective removals (edits return concept unchanged).
    let st = await applyStage({ bare: bg, split, hasBoard: true }, { stage: 'objects', side: 'left' }, concept, size, [{ ...size, pixels: concept }]);
    st = await applyStage(st, { stage: 'objects', side: 'right' }, concept, size, [{ ...size, pixels: concept }]);
    st = await applyStage(st, { stage: 'reels' }, concept, size, [reelPic]);
    const overlapIneff = countSolid(st.split.foreground.pixels, [48, 70, 60, 132])
      + countSolid(st.split.foreground.pixels, [180, 70, 192, 132]);
    assert.equal(overlapIneff, 1488, 'Combined with ineffective removals keeps all 1,488 overlapping side-object pixels');
    assert.equal(countSolid(st.split.foreground.pixels, nearOrn), 150);
  }

  // 2c. Combined with successful removal of low-contrast overlapping object ([45,55,65] on dark board [25,35,45], Lab < 25).
  {
    const left: readonly [number, number, number, number] = [8, 70, 60, 145];
    const concept = bg.slice();
    fillRect(concept, size.width, frameBox, [150, 150, 150]);
    fillRect(concept, size.width, opening, [25, 35, 45]);
    fillRect(concept, size.width, left, [45, 55, 65]);
    const edited = bg.slice();
    fillRect(edited, size.width, frameBox, [150, 150, 150]);
    fillRect(edited, size.width, opening, [25, 35, 45]);
    const fg = new Uint8Array(size.width * size.height);
    for (let y = opening[1]; y < opening[3]; y++) for (let x = opening[0]; x < opening[2]; x++) fg[y * size.width + x] = 255;
    const split = { foreground: { ...size, pixels: fg }, background: { ...size, pixels: bg }, frame };
    let st = await applyStage({ bare: bg, split, hasBoard: true }, { stage: 'objects', side: 'left' }, concept, size, [{ ...size, pixels: edited }]);
    st = await applyStage(st, { stage: 'reels' }, concept, size, [reelPic]);
    assert.equal(countSolid(st.split.foreground.pixels, [48, 70, 60, 132]), 744, 'low-contrast object keeps all 744 overlapping pixels');
    assert.equal(st.split.foreground.pixels[80 * size.width + 120], 0, 'board center cleared behind reels');
  }

  // 3a. Fifteen 23x28 disconnected cells in 144x104 opening (9,660 px = 64.5%).
  {
    const concept = bg.slice();
    fillRect(concept, size.width, frameBox, [150, 150, 150]);
    fillRect(concept, size.width, opening, [30, 30, 30]);
    const fg = new Uint8Array(size.width * size.height);
    for (let r = 0; r < 3; r++) for (let c = 0; c < 5; c++) {
      const x0 = 48 + Math.round(c * (144 - 23) / 4), y0 = 28 + Math.round(r * (104 - 28) / 2);
      for (let y = y0; y < y0 + 28; y++) for (let x = x0; x < x0 + 23; x++) fg[y * size.width + x] = 255;
    }
    assert.equal(countSolid(fg, opening), 9660);
    const split = { foreground: { ...size, pixels: fg }, background: { ...size, pixels: bg }, frame };
    assert.equal(hasForegroundBoard(split), true, '15x(23x28) cells detected as board');
    const leftStages = stagesLeft(planStages('combined', words), { bare: bg, split });
    assert.deepEqual(leftStages.filter(s => s.stage === 'objects').map(s => s.side), ['left', 'right']);
    const cleared = clearOpening(split, concept, size, reel);
    assert.equal(countSolid(cleared.foreground.pixels, opening), 0, 'all 9,660 board pixels cleared');
  }

  // 3b. Asymmetric two-piece board (10,920 px = 72.9%, skewed < 50% on left half).
  {
    const concept = bg.slice();
    fillRect(concept, size.width, frameBox, [150, 150, 150]);
    fillRect(concept, size.width, opening, [30, 30, 30]);
    const fg = new Uint8Array(size.width * size.height);
    for (const b of [[48, 28, 83, 132], [122, 28, 192, 132]] as const) {
      for (let y = b[1]; y < b[3]; y++) for (let x = b[0]; x < b[2]; x++) fg[y * size.width + x] = 255;
    }
    assert.equal(countSolid(fg, opening), 10920);
    const split = { foreground: { ...size, pixels: fg }, background: { ...size, pixels: bg }, frame };
    assert.equal(hasForegroundBoard(split), true, 'asymmetric two-piece board detected');
    const leftStages = stagesLeft(planStages('combined', words), { bare: bg, split });
    assert.deepEqual(leftStages.filter(s => s.stage === 'objects').map(s => s.side), ['left', 'right']);
    const cleared = clearOpening(split, concept, size, reel);
    assert.equal(countSolid(cleared.foreground.pixels, opening), 0, 'all 10,920 board pixels cleared');
  }

  // 4a. Detailed artwork with sharp internal color changes (2px gold stripes) on no-board side objects and hanging ornament.
  {
    const left: readonly [number, number, number, number] = [10, 32, 118, 127];
    const right: readonly [number, number, number, number] = [122, 32, 230, 127];
    const concept = bg.slice();
    fillRect(concept, size.width, frameBox, [150, 150, 150]);
    fillRect(concept, size.width, opening, [60, 60, 60]);
    fillRect(concept, size.width, left, [220, 120, 40]);
    fillRect(concept, size.width, right, [40, 180, 220]);
    // Add sharp 2px gold stripes (horizontal and vertical, including right at the opening edge).
    for (let y = 36; y < 126; y += 12) {
      fillRect(concept, size.width, [10, y, 118, y + 2], [255, 215, 0]);
      fillRect(concept, size.width, [122, y, 230, y + 2], [255, 215, 0]);
    }
    for (let x = 24; x < 116; x += 16) fillRect(concept, size.width, [x, 32, x + 2, 127], [255, 215, 0]);
    fillRect(concept, size.width, [48, 32, 50, 127], [255, 215, 0]);
    fillRect(concept, size.width, [190, 32, 192, 127], [255, 215, 0]);
    const fg = new Uint8Array(size.width * size.height);
    for (const b of [left, right]) for (let y = b[1]; y < b[3]; y++) for (let x = b[0]; x < b[2]; x++) fg[y * size.width + x] = 255;
    const split = { foreground: { ...size, pixels: fg }, background: { ...size, pixels: bg }, frame };
    assert.equal(hasForegroundBoard(split, concept), false, 'striped side objects without board must not classify as board');
    const leftStages = stagesLeft(planStages('combined', words), { bare: bg, split, hasBoard: false });
    assert.deepEqual(leftStages.filter(s => s.stage === 'objects'), [], 'striped side objects schedule zero removals');
    const cleared = clearOpening(split, concept, size, reel);
    assert.equal(cleared, split);
    assert.equal(countSolid(cleared.foreground.pixels, [0, 0, 240, 160]), 20520, 'all 20,520 striped object pixels retained');

    // Striped hanging ornament with no board also retains all 9,888 opening pixels.
    const orn: readonly [number, number, number, number] = [68, 4, 171, 124];
    const ornConcept = bg.slice();
    fillRect(ornConcept, size.width, frameBox, [150, 150, 150]);
    fillRect(ornConcept, size.width, opening, [60, 60, 60]);
    fillRect(ornConcept, size.width, orn, [210, 170, 60]);
    for (let y = 8; y < 122; y += 10) fillRect(ornConcept, size.width, [68, y, 171, y + 2], [255, 215, 0]);
    fillRect(ornConcept, size.width, [68, 28, 171, 30], [255, 215, 0]);
    const ornFg = new Uint8Array(size.width * size.height);
    for (let y = orn[1]; y < orn[3]; y++) for (let x = orn[0]; x < orn[2]; x++) ornFg[y * size.width + x] = 255;
    const ornSplit = { foreground: { ...size, pixels: ornFg }, background: { ...size, pixels: bg }, frame };
    assert.equal(hasForegroundBoard(ornSplit, ornConcept), false, 'striped hanging ornament without board must not classify as board');
    const ornCleared = clearOpening(ornSplit, ornConcept, size, reel);
    assert.equal(ornCleared, ornSplit);
    assert.equal(countSolid(ornCleared.foreground.pixels, opening), 9888, 'all 9,888 striped hanging ornament pixels retained');
  }

  // 4b. Gold tips on overlapping objects (sharp color change at opening boundary) in One pass and ineffective Combined.
  {
    const left: readonly [number, number, number, number] = [8, 70, 60, 145];
    const right: readonly [number, number, number, number] = [180, 70, 232, 145];
    const concept = bg.slice();
    fillRect(concept, size.width, frameBox, [150, 150, 150]);
    fillRect(concept, size.width, opening, [30, 30, 30]);
    fillRect(concept, size.width, left, [220, 120, 40]);
    fillRect(concept, size.width, right, [40, 180, 220]);
    // Sharp gold tips covering the entire overlapping part inside the opening.
    fillRect(concept, size.width, [48, 70, 60, 132], [255, 215, 0]);
    fillRect(concept, size.width, [180, 70, 192, 132], [255, 215, 0]);
    const fg = new Uint8Array(size.width * size.height);
    for (const b of [opening, left, right]) for (let y = b[1]; y < b[3]; y++) for (let x = b[0]; x < b[2]; x++) fg[y * size.width + x] = 255;
    const split = { foreground: { ...size, pixels: fg }, background: { ...size, pixels: bg }, frame };
    assert.equal(hasForegroundBoard(split, concept), true);

    const onePass = await applyStage({ bare: bg, split, hasBoard: true }, { stage: 'reels' }, concept, size, [reelPic]);
    const overlapOnePass = countSolid(onePass.split.foreground.pixels, [48, 70, 60, 132])
      + countSolid(onePass.split.foreground.pixels, [180, 70, 192, 132]);
    assert.equal(overlapOnePass, 1488, 'One pass preserves all 1,488 gold-tip overlap pixels');
    assert.equal(onePass.split.foreground.pixels[80 * size.width + 120], 0, 'board center cleared behind reels');

    let st = await applyStage({ bare: bg, split, hasBoard: true }, { stage: 'objects', side: 'left' }, concept, size, [{ ...size, pixels: concept }]);
    st = await applyStage(st, { stage: 'objects', side: 'right' }, concept, size, [{ ...size, pixels: concept }]);
    st = await applyStage(st, { stage: 'reels' }, concept, size, [reelPic]);
    const overlapIneff = countSolid(st.split.foreground.pixels, [48, 70, 60, 132])
      + countSolid(st.split.foreground.pixels, [180, 70, 192, 132]);
    assert.equal(overlapIneff, 1488, 'ineffective Combined preserves all 1,488 gold-tip overlap pixels');
    assert.equal(st.split.foreground.pixels[80 * size.width + 120], 0, 'board center cleared behind reels');
  }

  // 5a. Slightly inset reel mask (7px horizontally: [55..185]x[28..132] = 13,520 px) still clears the board.
  {
    const insetBox: readonly [number, number, number, number] = [55, 28, 185, 132];
    const insetReel = new Uint8Array(size.width * size.height);
    for (let y = insetBox[1]; y < insetBox[3]; y++) for (let x = insetBox[0]; x < insetBox[2]; x++) insetReel[y * size.width + x] = 255;
    const concept = bg.slice();
    fillRect(concept, size.width, frameBox, [150, 150, 150]);
    fillRect(concept, size.width, opening, [30, 30, 30]);
    const fg = new Uint8Array(size.width * size.height);
    for (let y = opening[1]; y < opening[3]; y++) for (let x = opening[0]; x < opening[2]; x++) fg[y * size.width + x] = 255;
    assert.equal(countSolid(fg, insetBox), 13520);
    const split = { foreground: { ...size, pixels: fg }, background: { ...size, pixels: bg }, frame };
    const cleared = clearOpening(split, concept, size, insetReel);
    assert.equal(countSolid(cleared.foreground.pixels, insetBox), 0, 'all 13,520 inset reel-mask pixels cleared');
    assert.equal(countSolid(cleared.foreground.pixels, opening), 0, '7px board margins outside inset reel mask also cleared');
  }

  // 5b. Asymmetric two-piece board shifted 7px left ([41..76] and [115..185], 10,192 opening pixels) keeps removals and clears.
  {
    const concept = bg.slice();
    fillRect(concept, size.width, frameBox, [150, 150, 150]);
    fillRect(concept, size.width, opening, [30, 30, 30]);
    fillRect(concept, size.width, [41, 28, 48, 132], [30, 30, 30]);
    const fg = new Uint8Array(size.width * size.height);
    for (const b of [[41, 28, 76, 132], [115, 28, 185, 132]] as const) {
      for (let y = b[1]; y < b[3]; y++) for (let x = b[0]; x < b[2]; x++) fg[y * size.width + x] = 255;
    }
    assert.equal(countSolid(fg, opening), 10192);
    const split = { foreground: { ...size, pixels: fg }, background: { ...size, pixels: bg }, frame };
    assert.equal(hasForegroundBoard(split), true, '7px-shifted asymmetric board detected (1-arg)');
    assert.equal(hasForegroundBoard(split, concept), true, '7px-shifted asymmetric board detected (2-arg)');
    const leftStages = stagesLeft(planStages('combined', words), { bare: bg, split });
    assert.deepEqual(leftStages.filter(s => s.stage === 'objects').map(s => s.side), ['left', 'right'], '7px-shifted asymmetric board keeps both removals');
    const cleared = clearOpening(split, concept, size, reel);
    assert.equal(countSolid(cleared.foreground.pixels, opening), 0, 'all 10,192 opening pixels cleared');
  }

  // 6a. Bright neutral side artwork (RGB 240, RGB 210) with gray RGB 100 board at 1152x672:
  // all 160,864 exposed board pixels clear and Combined keeps both removals.
  {
    const full = fullSize;
    const openBox: readonly [number, number, number, number] = [312, 166, 840, 494];
    const fBox: readonly [number, number, number, number] = [296, 150, 856, 510];
    const lObj: readonly [number, number, number, number] = [60, 340, 352, 620];
    const rObj: readonly [number, number, number, number] = [800, 340, 1090, 620];
    const fBg = new Uint8Array(full.width * full.height * 4);
    fillRect(fBg, full.width, [0, 0, full.width, full.height], [40, 80, 110]);
    const fConcept = fBg.slice();
    fillRect(fConcept, full.width, fBox, [180, 160, 120]);
    fillRect(fConcept, full.width, openBox, [100, 100, 100]);
    fillRect(fConcept, full.width, lObj, [240, 240, 240]);
    fillRect(fConcept, full.width, rObj, [210, 210, 210]);
    const fCov = new Uint8Array(full.width * full.height);
    for (let y = fBox[1]; y < fBox[3]; y++) for (let x = fBox[0]; x < fBox[2]; x++) fCov[y * full.width + x] = 255;
    for (let y = openBox[1]; y < openBox[3]; y++) for (let x = openBox[0]; x < openBox[2]; x++) fCov[y * full.width + x] = 0;
    const fFill = fBg.slice();
    fillRect(fFill, full.width, fBox, [180, 160, 120]);
    const fFg = new Uint8Array(full.width * full.height);
    for (const b of [openBox, lObj, rObj]) {
      for (let y = b[1]; y < b[3]; y++) for (let x = b[0]; x < b[2]; x++) fFg[y * full.width + x] = 255;
    }
    const fReel = new Uint8Array(full.width * full.height);
    for (let y = openBox[1]; y < openBox[3]; y++) for (let x = openBox[0]; x < openBox[2]; x++) fReel[y * full.width + x] = 255;
    const fSplit = {
      foreground: { ...full, pixels: fFg },
      background: { ...full, pixels: fBg },
      frame: { coverage: { ...full, pixels: fCov }, fill: { ...full, pixels: fFill } },
    };
    assert.equal(hasForegroundBoard(fSplit, fConcept), true, 'bright neutral side pieces must not hide gray RGB 100 board');
    const fStages = stagesLeft(planStages('combined', words), { bare: fBg, split: fSplit, hasBoard: true });
    assert.deepEqual(fStages.filter(s => s.stage === 'objects').map(s => s.side), ['left', 'right']);
    const fCleared = clearOpening(fSplit, fConcept, full, fReel);
    let exposedRemaining = 0;
    for (let y = openBox[1]; y < openBox[3]; y++) for (let x = openBox[0]; x < openBox[2]; x++) {
      const inLeft = x >= lObj[0] && x < lObj[2] && y >= lObj[1] && y < lObj[3];
      const inRight = x >= rObj[0] && x < rObj[2] && y >= rObj[1] && y < rObj[3];
      if (!inLeft && !inRight && fCleared.foreground.pixels[y * full.width + x]! >= 128) exposedRemaining++;
    }
    assert.equal(exposedRemaining, 0, 'all 160,864 exposed RGB 100 board pixels cleared');
    assert.equal(fCleared.foreground.pixels[450 * full.width + 332], 255, 'RGB 240 left overlap preserved');
    assert.equal(fCleared.foreground.pixels[450 * full.width + 820], 255, 'RGB 210 right overlap preserved');
  }

  // 6b. No-board side objects with smooth horizontal gradients retain all 20,520 pixels.
  {
    const left: readonly [number, number, number, number] = [10, 32, 118, 127];
    const right: readonly [number, number, number, number] = [122, 32, 230, 127];
    const concept = bg.slice();
    fillRect(concept, size.width, frameBox, [150, 150, 150]);
    fillRect(concept, size.width, opening, [60, 60, 60]);
    for (let y = left[1]; y < left[3]; y++) {
      for (let x = left[0]; x < left[2]; x++) {
        const t = (x - left[0]) / (left[2] - left[0] - 1);
        const p = (y * size.width + x) * 4;
        concept[p] = Math.round(230 - 180 * t);
        concept[p + 1] = Math.round(60 + 140 * t);
        concept[p + 2] = Math.round(40 + 170 * t);
        concept[p + 3] = 255;
      }
      for (let x = right[0]; x < right[2]; x++) {
        const t = (right[2] - 1 - x) / (right[2] - right[0] - 1);
        const p = (y * size.width + x) * 4;
        concept[p] = Math.round(40 + 190 * t);
        concept[p + 1] = Math.round(180 - 110 * t);
        concept[p + 2] = Math.round(220 - 160 * t);
        concept[p + 3] = 255;
      }
    }
    const fg = new Uint8Array(size.width * size.height);
    for (const b of [left, right]) for (let y = b[1]; y < b[3]; y++) for (let x = b[0]; x < b[2]; x++) fg[y * size.width + x] = 255;
    const split = { foreground: { ...size, pixels: fg }, background: { ...size, pixels: bg }, frame };
    assert.equal(hasForegroundBoard(split, concept), false, 'gradient side objects without board must not classify as board');
    const cleared = clearOpening(split, concept, size, reel);
    assert.equal(cleared, split);
    assert.equal(countSolid(cleared.foreground.pixels, [0, 0, 240, 160]), 20520, 'all 20,520 gradient object pixels retained');
  }

  // 6c. Small 150-pixel ornament crossing 2px into opening ([105,25,135,30]) stays whole in both One pass and Combined.
  {
    const crossOrn: readonly [number, number, number, number] = [105, 25, 135, 30]; // 30x5 = 150 px, y=28..29 inside opening
    const concept = bg.slice();
    fillRect(concept, size.width, frameBox, [150, 150, 150]);
    fillRect(concept, size.width, opening, [30, 30, 30]);
    fillRect(concept, size.width, crossOrn, [200, 60, 190]);
    const fg = new Uint8Array(size.width * size.height);
    for (const b of [opening, crossOrn]) for (let y = b[1]; y < b[3]; y++) for (let x = b[0]; x < b[2]; x++) fg[y * size.width + x] = 255;
    const split = { foreground: { ...size, pixels: fg }, background: { ...size, pixels: bg }, frame };
    assert.equal(hasForegroundBoard(split, concept), true);

    const onePass = await applyStage({ bare: bg, split, hasBoard: true }, { stage: 'reels' }, concept, size, [reelPic]);
    assert.equal(countSolid(onePass.split.foreground.pixels, crossOrn), 150, 'One pass keeps all 150 pixels of small ornament crossing opening edge');
    assert.equal(onePass.split.foreground.pixels[80 * size.width + 120], 0, 'board center cleared behind reels');

    let st = await applyStage({ bare: bg, split, hasBoard: true }, { stage: 'objects', side: 'left' }, concept, size, [{ ...size, pixels: concept }]);
    st = await applyStage(st, { stage: 'objects', side: 'right' }, concept, size, [{ ...size, pixels: concept }]);
    st = await applyStage(st, { stage: 'reels' }, concept, size, [reelPic]);
    assert.equal(countSolid(st.split.foreground.pixels, crossOrn), 150, 'Combined keeps all 150 pixels of small ornament crossing opening edge');
    assert.equal(st.split.foreground.pixels[80 * size.width + 120], 0);
  }

  // 6d. Fragmented 512-speck exterior mask runs without allocating dense per-component palettes.
  {
    const concept = bg.slice();
    fillRect(concept, size.width, frameBox, [150, 150, 150]);
    fillRect(concept, size.width, opening, [30, 30, 30]);
    const fg = new Uint8Array(size.width * size.height);
    for (let y = opening[1]; y < opening[3]; y++) for (let x = opening[0]; x < opening[2]; x++) fg[y * size.width + x] = 255;
    let specks = 0;
    for (let y = 0; y < 16 && specks < 512; y += 2) {
      for (let x = 0; x < 240 && specks < 512; x += 2) {
        fg[y * size.width + x] = 255;
        const p = (y * size.width + x) * 4;
        concept[p] = 200; concept[p + 1] = 100; concept[p + 2] = 50; concept[p + 3] = 255;
        specks++;
      }
    }
    assert.equal(specks, 512);
    const split = { foreground: { ...size, pixels: fg }, background: { ...size, pixels: bg }, frame };
    assert.equal(hasForegroundBoard(split, concept), true);
    const cleared = clearOpening(split, concept, size, reel);
    assert.equal(countSolid(cleared.foreground.pixels, opening), 0, '512 exterior specks do not block board clearing');
  }
});
