import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdtempDisposableSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { hash } from '@node-rs/argon2';
import sharp from 'sharp';
import { z } from 'zod';
import 'tsx/esm';
import { getArtwork } from '../../../libs/scenaria/artwork/index.ts';
import { conceptWorkflow } from '../../../libs/scenaria/concepts/index.ts';
import { JobSnapshot, JobView, StartedConcept } from '../../../libs/scenaria/contracts/index.ts';
import { chatHistory } from '../../../libs/scenaria/jobs/index.ts';
import { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { insertAccount } from '../../../libs/scenaria/projects/index.ts';
import {
  conceptGuidePng, conceptGuideSpec, conceptInstructions, createComfyProvider, guidedConceptWorkflow,
  selectConceptWorkflow,
} from '../../../libs/scenaria/provider/index.ts';
import { endpoint as serve } from '../../../libs/scenaria/provider/tests/endpoint.ts';
import { missingNames, missingSentence } from '../../../libs/scenaria/splits/models.ts';
import { backupPoint, restorePoint, type PrivateStore } from '../hosted/recovery.ts';
import { conceptHandler } from '../worker/concepts.ts';
import { creativeWorker } from '../worker/creative.ts';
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
    conceptGuidePng({ width: 512, height: 512 }),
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
  const expectedGuide = await conceptGuidePng(fullSize);
  assert.ok(uploaded.equals(expectedGuide), 'uploaded guide matches conceptGuidePng bytes');
  assert.equal(createHash('sha256').update(uploaded).digest('hex'), '74b3ae52cc6bf182d1f4c63ac90ceb65fb135951affec45580f8fa8fb378c97f');
  assert.equal(provider.runWithProvenance.length, 3, 'runWithProvenance accepts no guide override argument');
  const rejectOverrideCheck: () => Promise<unknown> = () => provider.runWithProvenance(
    { requestId: 'override-rejected', workflow: v2, seed: 103, operation: { kind: 'concept', dimensions: fullSize, prompt: payload.prompt, instructions: expectedV2Words, references: [] } },
    new AbortController().signal, undefined,
    // @ts-expect-error v2 guide is immutable and runWithProvenance must not accept a guide override
    { ...conceptGuideSpec, columns: 3 },
  );
  assert.equal(typeof rejectOverrideCheck, 'function');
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
  assert.equal(prompt['9']!.inputs.image, uploads[0]!.name, 'submitted LoadImage matches uploaded guide filename');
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
    const localConceptWorkflow = () => ({ id: 'flux-concept', version: 'v5' });
    await assert.rejects(createApi({ db: hDb, origin: 'https://www.scenaria.app', key: Buffer.alloc(32, 7),
      privateDevRoot: dir.path, localConceptWorkflow }), /Concept workflow overrides require a local API/);
    await assert.rejects(createApi({ db: hDb, origin: 'https://www.scenaria.app', key: Buffer.alloc(32, 7),
      localConceptWorkflow }), /Concept workflow overrides require a local API/);
    const worker = creativeWorker(hDb, dir.path, { localTrial: {
      seed: () => 1, capture: () => Promise.resolve(),
    } });
    assert.throws(() => worker.provider('https://example.test'), /loopback provider/);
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
    const route = '/projects/' + hStart.project.projectId;
    for (const fields of [{ version: 'v3' }, { version: 'v5' }, { workflow: localConceptWorkflow() }, { seed: 1 }]) {
      for (const url of ['/concepts', route + '/jobs']) {
        assert.equal((await hReq(url, { requestId: 'override', payload, ...fields })).statusCode, 400);
        assert.equal((await hReq(url, { requestId: 'override', payload: { ...payload, ...fields } })).statusCode, 400);
      }
      assert.equal((await hReq(route + '/concepts/confirm', { requestId: 'override', conceptId: randomUUID(),
        planRevision: 1, source: fullSize, method: 'one-pass', ...fields })).statusCode, 400);
    }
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

void test('server entry points wire SCENARIA_GUIDED_CONCEPTS and SCENARIA_DEV_GUIDED_CONCEPTS off by default on servers', () => {
  const localSrc = readFileSync('api/server.ts', 'utf8');
  assert.match(localSrc, /SCENARIA_GUIDED_CONCEPTS:\s*guidedConcepts/);
  assert.match(localSrc, /guidedConcepts:\s*guidedConcepts\s*===\s*'1'/);
  const localToolSrc = readFileSync('tools/local.ts', 'utf8');
  // The local launcher has it on unless it says 0. local-v5.test.ts checks what it then makes.
  assert.match(localToolSrc, /process\.env\.SCENARIA_GUIDED_CONCEPTS\s*!==\s*'0'/);
  const hostedSrc = readFileSync('hosted/dev/server.ts', 'utf8');
  assert.match(hostedSrc, /SCENARIA_DEV_GUIDED_CONCEPTS:\s*guidedConcepts/);
  assert.match(hostedSrc, /guidedConcepts:\s*guidedConcepts\s*===\s*'1'/);
});

const v3 = { id: 'flux-concept', version: 'v3' } as const;
const v4 = { id: 'flux-concept', version: 'v4' } as const;
const v5 = { id: 'flux-concept', version: 'v5' } as const;
const expectedV3Words =
  'Straight-on landscape slot game illustration. The frame stands in the center with one side piece to its left and one to its right. '
  + 'Keep all three pieces fully within the picture, each freestanding with a visible gap around it and completely separate. '
  + 'Nothing overlaps them or obscures their feet or edges. '
  + 'The two side pieces are small, shorter than the board, each shown whole from top to base, standing on the ground beside the board with open ground between it and the board, never in front of the board and never at the picture edge. '
  + 'The center is a wide flat dark reel window holding exactly five tall reel strips side by side, separated only by thin vertical dividers, with no horizontal dividers. '
  + 'Every reel is plain, dark and empty from top to bottom. Leave clear open scenery above the board. '
  + 'No logo, text, letters or numbers anywhere.';
const expectedV4Words =
  'Straight-on landscape slot game illustration. The picture has three parts side by side. '
  + 'In the left part, alone on open ground: one side piece, small, shorter than the board, shown whole from top to base. '
  + 'In the middle part: the frame, around a wide flat dark reel window. '
  + 'In the right part, alone on open ground: the other side piece, small, shorter than the board, shown whole from top to base. '
  + 'Open ground lies between each side piece and the board, and nothing overlaps the three pieces or hides their feet or edges. '
  + 'The reel window holds exactly five tall reel strips side by side, separated only by thin vertical dividers, with no horizontal dividers. '
  + 'Every reel is plain, dark and empty from top to bottom. Leave clear open scenery above the board. '
  + 'No logo, text, letters or numbers anywhere.';

void test('flux-concept/v3, v4 and v5 keep exact wording and the five-strip guide, with v3 and v4 surviving retry and recovery', async t => {
  assert.deepEqual(selectConceptWorkflow(), v1);
  assert.deepEqual(guidedConceptWorkflow, v2);
  assert.deepEqual(selectConceptWorkflow(v3), v3);
  assert.deepEqual(selectConceptWorkflow(v4), v4);
  assert.deepEqual(selectConceptWorkflow(v5), v5);
  assert.equal(conceptInstructions(v3), expectedV3Words);
  assert.equal(conceptInstructions(v4), expectedV4Words);
  const expectedV5Words = 'Straight-on landscape slot game illustration. '
    + 'An ornate surround, richly carved from one solid material of the scene and with decorated corners, stands in the center with one side piece to its left and one to its right. '
    + expectedV3Words.slice(expectedV3Words.indexOf('Keep all three pieces'));
  assert.equal(conceptInstructions(v5), expectedV5Words);

  const png = await blankPng(fullSize.width, fullSize.height);
  const { origin } = await serve(t, png, model);
  const provider = createComfyProvider(origin, { localRedesign: false, localConceptLayers: false });
  assert.equal(await provider.probe(v3), 'ready');
  assert.equal(await provider.probe(v4), 'ready');
  assert.equal(await provider.probe(v5), 'ready');

  const expectedCells = await conceptGuidePng(fullSize, 'cells');
  const expectedStrips = await conceptGuidePng(fullSize, 'strips');
  assert.ok(!expectedCells.equals(expectedStrips), '5-strip guide must differ from 5x3 cells guide');

  let v3Settings;
  for (const [wf, words] of [[v3, expectedV3Words], [v4, expectedV4Words], [v5, expectedV5Words]] as const) {
    const ep = await serve(t, png, model);
    const epProvider = createComfyProvider(ep.origin, { localRedesign: false, localConceptLayers: false });
    const { result, provenance } = await epProvider.runWithProvenance({
      requestId: randomUUID(),
      workflow: wf,
      seed: 302,
      operation: { kind: 'concept', dimensions: fullSize, prompt: payload.prompt, instructions: words, references: [] },
    }, new AbortController().signal);
    assert.deepEqual(result.workflow, wf);
    assert.equal(provenance.settings.guidance, 4);
    if (wf === v3) v3Settings = provenance.settings;
    if (wf === v5) assert.deepEqual(provenance.settings, v3Settings);
    assert.equal(ep.uploads.length, 1);
    const uploaded = Buffer.from(await ep.uploads[0]!.arrayBuffer());
    assert.ok(uploaded.equals(expectedStrips), `${wf.version} must upload 5-strip guide`);
  }

  const f = await conceptFixture(true);
  t.after(() => f.close());
  const started = StartedConcept.parse((await f.request('/concepts', { requestId: 'v3-pin', payload })).json());
  assert.deepEqual(f.worker.read(tx => conceptWorkflow(tx, started.job.id)), v1);
  await runTurn(f.worker, createComfyProvider((await serve(t, png, model)).origin), conceptHandler(f.worker, f.artworkRoot));

  const jobV3 = JobView.parse((await f.request('/projects/' + started.project.projectId + '/jobs', { requestId: 'v3-job', payload })).json());
  const jobV4 = JobView.parse((await f.request('/projects/' + started.project.projectId + '/jobs', { requestId: 'v4-job', payload })).json());
  f.worker.write(tx => {
    tx.run('UPDATE concept_requests SET workflow = ? WHERE job = ?', JSON.stringify(v3), jobV3.id);
    tx.run('UPDATE concept_requests SET workflow = ? WHERE job = ?', JSON.stringify(v4), jobV4.id);
  });

  const s1 = await serve(t, png, model);
  s1.fake.dropView = true;
  await runTurn(f.worker, createComfyProvider(s1.origin), conceptHandler(f.worker, f.artworkRoot));
  const afterInt = JobSnapshot.parse((await f.request('/projects/' + started.project.projectId + '/jobs')).json()).jobs.find(j => j.id === jobV3.id)!;
  assert.equal(afterInt.state, 'interrupted');
  assert.equal((await f.request('/projects/' + started.project.projectId + '/jobs/' + jobV3.id + '/control', {
    kind: 'retry', attempt: afterInt.attempt, acknowledged: true,
  })).statusCode, 200);

  const s2 = await serve(t, png, model);
  await runTurn(f.worker, createComfyProvider(s2.origin), conceptHandler(f.worker, f.artworkRoot));
  const s3 = await serve(t, png, model);
  await runTurn(f.worker, createComfyProvider(s3.origin), conceptHandler(f.worker, f.artworkRoot));
  assert.equal(s2.uploads.length, 1);
  assert.equal(s3.uploads.length, 1);

  const snap = JobSnapshot.parse((await f.request('/projects/' + started.project.projectId + '/jobs')).json());
  const doneV3 = snap.jobs.find(j => j.id === jobV3.id)!;
  const doneV4 = snap.jobs.find(j => j.id === jobV4.id)!;
  assert.equal(doneV3.state, 'completed');
  assert.equal(doneV4.state, 'completed');
  const art3Id = doneV3.result?.kind === 'concept' ? doneV3.result.conceptId : '';
  const art4Id = doneV4.result?.kind === 'concept' ? doneV4.result.conceptId : '';

  const rootDir = mkdtempDisposableSync(join(tmpdir(), 'scenaria-bk-v34-'));
  t.after(() => rootDir.remove());
  for (const suffix of ['', '-wal', '-shm']) {
    const src = join(f.dir, 'db.sqlite' + suffix);
    if (existsSync(src)) cpSync(src, join(rootDir.path, 'scenaria.sqlite' + suffix));
  }
  cpSync(f.artworkRoot, join(rootDir.path, 'art'), { recursive: true });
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
  const restoredDir = mkdtempDisposableSync(join(tmpdir(), 'scenaria-restore-v34-'));
  t.after(() => restoredDir.remove());
  await restorePoint(point, restoredDir.path, store);
  const restoredDb = openDatabase(join(restoredDir.path, 'scenaria.sqlite'));
  try {
    assert.deepEqual(restoredDb.read(tx => conceptWorkflow(tx, jobV3.id)), v3);
    assert.deepEqual(restoredDb.read(tx => conceptWorkflow(tx, jobV4.id)), v4);
    const art3 = restoredDb.read(tx => getArtwork(tx, started.project.projectId, art3Id));
    const art4 = restoredDb.read(tx => getArtwork(tx, started.project.projectId, art4Id));
    assert.equal(art3.settings.instructions, expectedV3Words);
    assert.equal(art4.settings.instructions, expectedV4Words);
    assert.deepEqual(art3.settings.guide, { ...conceptGuideSpec, rows: 1 });
    assert.deepEqual(art4.settings.guide, { ...conceptGuideSpec, rows: 1 });
    const warnings = restoredDb.read(tx => chatHistory(tx, started.project.projectId)).entries
      .filter(({ message }) => message.kind === 'summary' && message.text === 'Look at the top, bottom, left, and right edges of the reels.');
    assert.deepEqual(warnings.map(({ jobId }) => jobId).sort(), [jobV3.id, jobV4.id].sort());
  } finally {
    restoredDb.close();
  }
});
