import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { crc32 } from 'node:zlib';
import { hash } from '@node-rs/argon2';
import sharp from 'sharp';
import { z } from 'zod';
import { artworkStore } from '../../../libs/scenaria/artwork/index.ts';
import { publishDirection } from '../../../libs/scenaria/concepts/index.ts';
import { BuiltScene, ConceptApproval, ConceptState, GamePlan, StartedConcept, StepJob } from '../../../libs/scenaria/contracts/index.ts';
import { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { createProject, insertAccount } from '../../../libs/scenaria/projects/index.ts';
import { controlJob, enqueue, getJob } from '../../../libs/scenaria/queue/index.ts';
import { requestRefinement } from '../../../libs/scenaria/refinements/index.ts';
import { initialize } from '../../../libs/scenaria/revisions/index.ts';
import { ideaSettings, refuseWholeGameSetting, wholeGameSetting } from '../api/settings.ts';
import { Session } from '../studio/home/http.ts';
import { creativeWorker } from '../worker/creative.ts';
import { refinementHandler } from '../worker/refinements.ts';
import { runTurn } from '../worker/runner.ts';
import { seedArtwork } from './revision-fixture.ts';
import { bodyOf, SessionToken } from './response.ts';
import { splitModel } from './split-model.ts';
import 'tsx/esm';

const { createApi } = await import('../api/http.ts');

function privateDevDir() {
  const dir = mkdtempSync(join(tmpdir(), 'scenaria-switches-'));
  const editor = join(dir, 'dist/harness');
  mkdirSync(join(editor, 'assets'), { recursive: true });
  writeFileSync(join(dir, 'REVISION'), '0123456789abcdef0123456789abcdef01234567\n');
  writeFileSync(join(editor, 'index.html'), '<script type="module" src="/assets/index-test.js"></script>');
  writeFileSync(join(editor, 'assets/index-test.js'), 'export {}');
  return dir;
}

async function pngWithTextChunk(keyword: string, value: string) {
  const clean = await sharp({
    create: { width: 320, height: 180, channels: 4, background: { r: 30, g: 60, b: 90, alpha: 1 } },
  }).png().toBuffer();
  const data = Buffer.from(keyword + '\0' + value, 'latin1');
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  chunk.write('tEXt', 4, 4, 'latin1');
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  const iend = clean.length - 12;
  return Buffer.concat([clean.subarray(0, iend), chunk, clean.subarray(iend)]);
}

async function signIn(app: Awaited<ReturnType<typeof createApi>>, origin: string, username: string) {
  const guest = await app.inject('/session');
  const toHeaders = (res: typeof guest) => ({
    origin,
    cookie: String(res.headers['set-cookie']).split(';')[0]!,
    'x-csrf-token': bodyOf(res, SessionToken).csrfToken,
  });
  const guestHeaders = toHeaders(guest);
  const res = await app.inject({ method: 'POST', url: '/session', headers: guestHeaders, payload: { username, password: 'test' } });
  assert.equal(res.statusCode, 200);
  return { res, headers: toHeaders(res), guestHeaders };
}

void test('files endpoint strips embedded metadata from concept drafts and enforces project and owner isolation', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'scenaria-access-'));
  const db = openDatabase(join(dir, 'db.sqlite'));
  const origin = 'http://127.0.0.1:4188';
  const artworkRoot = join(dir, 'art');
  const app = await createApi({ db, origin, key: randomBytes(32), artworkRoot, buildEnabled: true, wholeGame: true });
  t.after(async () => { await app.close(); db.close(); rmSync(dir, { recursive: true, force: true }); });
  const pw = await hash('test');
  const adaId = db.write(tx => insertAccount(tx, 'ada', pw));
  db.write(tx => insertAccount(tx, 'bo', pw));
  const p1 = db.write(tx => createProject(tx, adaId, { name: 'One', requestId: 'p1' }).project);
  const p2 = db.write(tx => createProject(tx, adaId, { name: 'Two', requestId: 'p2' }).project);
  const { headers: ada, guestHeaders } = await signIn(app, origin, 'ada');
  const { headers: bo } = await signIn(app, origin, 'bo');

  const secretPng = await pngWithTextChunk('workflow', '{"secret":"private-graph"}');
  assert.equal(secretPng.includes(Buffer.from('private-graph')), true);
  const conceptId = randomUUID();
  await artworkStore(db, artworkRoot).publish(p1.projectId, {
    variant: {
      id: conceptId, assetId: conceptId, sourceId: conceptId, pivot: { x: 0, y: 0 },
      crop: { source: { width: 320, height: 180 }, output: { width: 320, height: 180 }, region: { x: 0, y: 0, width: 320, height: 180 } },
    },
    prompt: 'Harbor', provider: 'test', model: 'test', workflow: { id: 'flux-concept', version: 'v2' },
    references: [], derivatives: [], settings: {},
  }, [{ id: conceptId, bytes: secretPng }]);

  // Seed a real built scene and completed refinement so owner GETs succeed (200) before checking stranger refusal (404).
  const { plan, command } = await seedArtwork(db, dir, p1.projectId, p1.sceneId);
  const built = db.write(tx => initialize(tx, { ownerId: adaId, projectId: p1.projectId }, plan, command, 'build')).scene;
  const refJob = db.write(tx => requestRefinement(tx, { ownerId: adaId, projectId: p1.projectId }, {
    requestId: 'recolor-access',
    payload: { kind: 'refine', revisionId: built.revisionId, elementId: 'left', variantId: 'left-1', change: { kind: 'prompt', prompt: 'Recolor it emerald green' } },
  }));
  assert.equal(await runTurn(db, undefined, refinementHandler(db, artworkRoot)), true);
  const candId = String(db.read(tx => tx.get('SELECT candidate FROM refinements WHERE job=?', refJob.id))!.candidate);
  const job = db.write(tx => {
    const j = enqueue(tx, p1.projectId, 'c1', { kind: 'concept', prompt: 'Harbor', dimensions: plan.source, references: [] });
    publishDirection(tx, { jobId: j.id, plan: { ...plan, conceptId }, references: [], uncertain: [] });
    return j;
  });

  const ownerFile = await app.inject({ url: `/projects/${p1.projectId}/files/${conceptId}`, headers: ada });
  assert.equal(ownerFile.statusCode, 200);
  assert.equal(ownerFile.rawPayload.includes(Buffer.from('private-graph')), false);
  assert.equal((await sharp(ownerFile.rawPayload).metadata()).width, 320);

  assert.equal((await app.inject({ url: `/projects/${p1.projectId}/refinements/${refJob.id}`, headers: ada })).statusCode, 200);
  assert.equal((await app.inject({ url: `/projects/${p1.projectId}/candidates/${candId}`, headers: ada })).statusCode, 200);

  assert.equal((await app.inject({ url: `/projects/${p1.projectId}/files/${conceptId}`, headers: guestHeaders })).statusCode, 401);
  const strangerFile = await app.inject({ url: `/projects/${p1.projectId}/files/${conceptId}`, headers: bo });
  const missingFile = await app.inject({ url: `/projects/${p1.projectId}/files/${randomUUID()}`, headers: bo });
  assert.equal(strangerFile.statusCode, 404);
  assert.equal(strangerFile.body, missingFile.body);
  assert.equal((await app.inject({ url: `/projects/${p2.projectId}/files/${conceptId}`, headers: ada })).statusCode, 404);

  for (const [method, path] of [
    ['GET', `/projects/${p1.projectId}/concepts`],
    ['POST', `/projects/${p1.projectId}/concepts/draft`],
    ['POST', `/projects/${p1.projectId}/concepts/confirm`],
    ['POST', `/projects/${p1.projectId}/concepts/edit`],
    ['POST', `/projects/${p1.projectId}/concepts/project`],
    ['GET', `/projects/${p1.projectId}/refinements/${refJob.id}`],
    ['GET', `/projects/${p1.projectId}/candidates/${candId}`],
    ['POST', `/projects/${p1.projectId}/candidates/apply`],
    ['GET', `/projects/${p1.projectId}/comparisons`],
    ['POST', `/projects/${p1.projectId}/comparisons`],
    ['POST', `/projects/${p1.projectId}/tries/symbol-sheet`],
    ['POST', `/projects/${p1.projectId}/tries/${job.id}/more`],
    ['POST', `/projects/${p1.projectId}/tries/${job.id}/retry-set`],
  ] as const) {
    const req = (headers: typeof ada) => app.inject({ method, url: path, headers, ...(method === 'POST' ? { payload: {} } : {}) });
    assert.equal((await req(guestHeaders)).statusCode, 401, `guest ${method} ${path}`);
    assert.equal((await req(bo)).statusCode, 404, `stranger ${method} ${path}`);
  }

  const plan6 = GamePlan.parse({
    placeAndMood: 'Harbor', title: 'Harbor', grid: { columns: 5, rows: 3 }, windows: 'columns', bonusLook: false,
    symbols: ['s1', 's2', 's3', 's4', 's5', 's6'].map(id => ({ id, name: 'Item ' + id })),
    conceptSymbols: ['s1', 's2', 's3', 's4', 's5', 's6'],
  });
  assert.equal((await app.inject({
    method: 'POST', url: `/projects/${p1.projectId}/symbols/plan`, headers: guestHeaders,
    payload: {},
  })).statusCode, 401);
  assert.equal((await app.inject({
    method: 'POST', url: `/projects/${p1.projectId}/symbols/plan`, headers: bo,
    payload: {},
  })).statusCode, 404);
  assert.equal((await app.inject({
    method: 'POST', url: `/projects/${p2.projectId}/symbols/plan`, headers: ada,
    payload: { mode: 'look', conceptPrompt: 'Harbor', conceptId, source: 'subscription' },
  })).statusCode, 400);
  assert.equal((await app.inject({
    method: 'POST', url: `/projects/${p1.projectId}/symbols/plan`, headers: bo,
    payload: { mode: 'look', conceptPrompt: 'Harbor', source: 'subscription' },
  })).statusCode, 404);
  assert.equal((await app.inject({
    method: 'POST', url: `/projects/${p1.projectId}/symbols/plan`, headers: ada,
    payload: {},
  })).statusCode, 400);
  assert.equal((await app.inject({
    method: 'POST', url: `/projects/${p2.projectId}/tries/symbol-sheet`, headers: ada,
    payload: {
      requestId: randomUUID(), sourceId: conceptId, plan: plan6,
      look: { style: 'Painted', line: 'Bold and dark', form: 'Flat', material: 'Wood', light: 'Warm' },
    },
  })).statusCode, 404);
});

void test('symbols/plan uses stored picture MIME type for non-PNG and PNG concept artwork', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'scenaria-plan-mime-'));
  const db = openDatabase(join(dir, 'db.sqlite'));
  const origin = 'http://127.0.0.1:4192';
  const artworkRoot = join(dir, 'art');
  const seenMimeTypes: string[] = [];
  const planSources = {
    subscription: {
      model: 'sub-model', enabled: false, installed: () => false, supportsImages: false,
      ask: () => Promise.reject(new Error('unused')),
    },
    openrouter: {
      model: 'or-model', estimatedCostUsd: 0.001, hasKey: () => true, supportsImages: true,
      ask: (_data: string, _signal: AbortSignal, image?: { mimeType: string; bytes: Buffer }) => {
        if (image) seenMimeTypes.push(image.mimeType);
        return Promise.resolve(JSON.stringify({ style: 'Painted', line: 'Bold and dark', form: 'Flat', material: 'Wood', light: 'Warm' }));
      },
    },
  };
  const app = await createApi({ db, origin, key: randomBytes(32), artworkRoot, wholeGame: true, planSources });
  t.after(async () => { await app.close(); db.close(); rmSync(dir, { recursive: true, force: true }); });
  const pw = await hash('test');
  const adaId = db.write(tx => insertAccount(tx, 'ada', pw));
  const p1 = db.write(tx => createProject(tx, adaId, { name: 'Mime', requestId: 'p1' }).project);
  const { headers } = await signIn(app, origin, 'ada');

  const webpId = randomUUID();
  const jpegId = randomUUID();
  const pngId = randomUUID();
  const webpBytes = await sharp({ create: { width: 64, height: 64, channels: 4, background: { r: 20, g: 40, b: 60, alpha: 1 } } }).webp().toBuffer();
  const jpegBytes = await sharp({ create: { width: 64, height: 64, channels: 4, background: { r: 20, g: 40, b: 60, alpha: 1 } } }).jpeg().toBuffer();
  const pngBytes = await sharp({ create: { width: 64, height: 64, channels: 4, background: { r: 20, g: 40, b: 60, alpha: 1 } } }).png().toBuffer();
  const store = artworkStore(db, artworkRoot);
  for (const [id, bytes] of [[webpId, webpBytes], [jpegId, jpegBytes], [pngId, pngBytes]] as const) {
    await store.publish(p1.projectId, {
      variant: {
        id, assetId: id, sourceId: id, pivot: { x: 0, y: 0 },
        crop: { source: { width: 64, height: 64 }, output: { width: 64, height: 64 }, region: { x: 0, y: 0, width: 64, height: 64 } },
      },
      prompt: 'Harbor', provider: 'test', model: 'test', workflow: { id: 'flux-concept', version: 'v2' },
      references: [], derivatives: [], settings: {},
    }, [{ id, bytes }]);
  }

  for (const [conceptId, expectedMime] of [[webpId, 'image/webp'], [jpegId, 'image/jpeg'], [pngId, 'image/png']] as const) {
    const res = await app.inject({
      method: 'POST', url: `/projects/${p1.projectId}/symbols/plan`, headers,
      payload: { mode: 'look', conceptPrompt: 'Harbor', conceptId, source: 'openrouter' },
    });
    assert.equal(res.statusCode, 200);
    assert.equal(seenMimeTypes.at(-1), expectedMime);
  }
});

void test('scene commands block unapplied refinement candidates and unrecorded companion variants', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'scenaria-cand-smuggle-'));
  const db = openDatabase(join(dir, 'db.sqlite'));
  const origin = 'http://127.0.0.1:4189';
  const app = await createApi({ db, origin, key: randomBytes(32), artworkRoot: join(dir, 'art'), wholeGame: true });
  t.after(async () => { await app.close(); db.close(); rmSync(dir, { recursive: true, force: true }); });
  const pw = await hash('test');
  const ownerId = db.write(tx => insertAccount(tx, 'ada', pw));
  const { projectId, sceneId } = db.write(tx => createProject(tx, ownerId, { name: 'Garden', requestId: 'p1' }).project);
  const { headers } = await signIn(app, origin, 'ada');
  const { plan, command, alternate } = await seedArtwork(db, dir, projectId, sceneId);
  const built = db.write(tx => initialize(tx, { ownerId, projectId }, plan, command, 'build')).scene;

  db.write(tx => {
    const j = enqueue(tx, projectId, 'ref-1', { kind: 'refine', revisionId: built.revisionId, elementId: 'left', variantId: 'left-1', change: { kind: 'prompt', prompt: 'gold' } });
    tx.run('INSERT INTO refinements(job, project, request, spec, candidate, original) VALUES (?, ?, ?, ?, ?, NULL)',
      j.id, projectId, '{}', '{}', alternate.id);
  });

  const postCmd = (commandId: string, pictures: Record<string, string>, variants: typeof built.variants) => app.inject({
    method: 'POST', url: `/projects/${projectId}/scene/commands`, headers,
    payload: { command: { commandId, expectedRevision: built.revisionId, target: 'plate', edit: { type: 'SetLook', look: { id: 'bonus', name: 'Bonus', pictures }, variants } } },
  });
  assert.equal((await postCmd('smuggle', { left: alternate.id }, [alternate])).statusCode, 404);
  assert.equal((await postCmd('companion', { left: 'left-1' }, [built.variants.find(v => v.id === 'left-1')!, alternate])).statusCode, 400);
});

void test('hosted switches refuse split endpoints when off, tighter edge in hosted mode, and wholeGame/lighting edits when off', async t => {
  const devRoot = privateDevDir();
  const db = openDatabase(join(devRoot, 'db.sqlite'));
  const origin = 'https://dev.example';
  const pw = await hash('test');
  t.after(() => { db.close(); rmSync(devRoot, { recursive: true, force: true }); });

  await assert.rejects(createApi({ db, origin, key: randomBytes(32), privateDevRoot: devRoot, wholeGame: true }), /SCENARIA_WHOLE_GAME/);
  await assert.rejects(createApi({ db, origin, key: randomBytes(32), wholeGame: true }), /SCENARIA_WHOLE_GAME/);
  await assert.rejects(createApi({ db, origin: 'http://127.0.0.1:4190', key: randomBytes(32), sceneLighting: true, wholeGame: false }), /Scene lighting/);

  // First prove split-again, edge repair, and fill repair succeed (201) when splitConcepts is enabled,
  // while tighterEdge stays refused (400 / 403) in hosted mode.
  const onApp = await createApi({
    db, origin, key: randomBytes(32), privateDevRoot: devRoot,
    privateDevGenerationUser: 'ada', splitConcepts: true, artworkRoot: join(devRoot, 'art'),
  });
  db.write(tx => insertAccount(tx, 'ada', pw));
  let splitProjectId = '';
  let splitRevisionId = '';
  let splitConceptId!: string;
  let splitPlanRevision!: number;
  let splitSource!: { width: number; height: number };
  try {
    const { res, headers } = await signIn(onApp, origin, 'ada');
    assert.equal(Session.parse(res.json()).splitMethods, true);
    assert.equal(Session.parse(res.json()).tighterEdge, undefined);

    const start = await onApp.inject({
      method: 'POST', url: '/concepts', headers,
      payload: { requestId: 'c-start', payload: { kind: 'concept', prompt: 'Lantern harbor', dimensions: { width: 576, height: 336 }, references: [] } },
    });
    assert.equal(start.statusCode, 201);
    const { project } = StartedConcept.parse(start.json());
    splitProjectId = project.projectId;
    const worker = creativeWorker(db, join(devRoot, 'art'), { splitConcepts: true });
    const { provider } = splitModel(db, worker.resolve);
    assert.ok(await runTurn(db, provider, worker.handler));
    const draft = ConceptState.parse((await onApp.inject({ url: `/projects/${splitProjectId}/concepts`, headers })).json()).directions[0]!;
    splitConceptId = draft.plan.conceptId;
    splitPlanRevision = draft.plan.planRevision;
    splitSource = draft.plan.source;

    const confirmRes = await onApp.inject({
      method: 'POST', url: `/projects/${splitProjectId}/concepts/confirm`, headers,
      payload: { requestId: 'b1', conceptId: splitConceptId, planRevision: splitPlanRevision, source: splitSource, method: 'combined' },
    });
    assert.equal(confirmRes.statusCode, 201);
    const buildId = ConceptApproval.parse(confirmRes.json()).job!.id;
    while (db.read(tx => getJob(tx, splitProjectId, buildId))!.state !== 'completed') {
      assert.ok(await runTurn(db, provider, worker.handler));
    }
    splitRevisionId = z.object({ scene: BuiltScene }).parse(
      (await onApp.inject({ url: `/projects/${splitProjectId}/scene`, headers })).json()).scene.revisionId;

    assert.equal((await onApp.inject({
      method: 'POST', url: `/projects/${splitProjectId}/splits`, headers,
      payload: { requestId: 'on-split-again', method: 'one-pass' },
    })).statusCode, 201);
    const onEdgeRes = await onApp.inject({
      method: 'POST', url: `/projects/${splitProjectId}/splits/repairs`, headers,
      payload: { requestId: 'on-edge', revisionId: splitRevisionId, layer: 'foreground', marks: [{ mode: 'remove', radius: 5, points: [{ x: 60, y: 200 }, { x: 80, y: 200 }] }] },
    });
    assert.equal(onEdgeRes.statusCode, 201);
    const onEdgeJobId = z.object({ id: z.string() }).parse(onEdgeRes.json()).id;
    assert.equal((await onApp.inject({ method: 'POST', url: `/projects/${splitProjectId}/jobs/${onEdgeJobId}/control`, headers, payload: { kind: 'pause' } })).statusCode, 200);
    assert.equal((await onApp.inject({ method: 'POST', url: `/projects/${splitProjectId}/jobs/${onEdgeJobId}/control`, headers, payload: { kind: 'resume' } })).statusCode, 200);
    assert.equal((await onApp.inject({ method: 'POST', url: `/projects/${splitProjectId}/jobs/${onEdgeJobId}/control`, headers, payload: { kind: 'cancel' } })).statusCode, 200);

    const onFillRes = await onApp.inject({
      method: 'POST', url: `/projects/${splitProjectId}/splits/repairs`, headers,
      payload: { requestId: 'on-fill', revisionId: splitRevisionId, layer: 'frame', fill: true, marks: [{ mode: 'keep', radius: 5, points: [{ x: 122, y: 200 }, { x: 122, y: 240 }] }] },
    });
    assert.equal(onFillRes.statusCode, 201);
    const onFillJobId = z.object({ id: z.string() }).parse(onFillRes.json()).id;
    assert.equal((await onApp.inject({ method: 'POST', url: `/projects/${splitProjectId}/jobs/${onFillJobId}/control`, headers, payload: { kind: 'pause' } })).statusCode, 200);
    assert.equal((await onApp.inject({ method: 'POST', url: `/projects/${splitProjectId}/jobs/${onFillJobId}/control`, headers, payload: { kind: 'resume' } })).statusCode, 200);
    assert.equal((await onApp.inject({ method: 'POST', url: `/projects/${splitProjectId}/jobs/${onFillJobId}/control`, headers, payload: { kind: 'cancel' } })).statusCode, 200);

    const tighterPost = await onApp.inject({
      method: 'POST', url: `/projects/${splitProjectId}/splits/repairs`, headers,
      payload: { requestId: 'tight-1', revisionId: splitRevisionId, layer: 'reels', tighter: true },
    });
    assert.equal(tighterPost.statusCode, 400);
    assert.match(z.object({ message: z.string() }).parse(tighterPost.json()).message, /local app/i);
    const tighterJob = db.write(tx => {
      const j = enqueue(tx, splitProjectId, 'tight-job', { kind: 'repairSplit', revisionId: splitRevisionId, layer: 'reels', tighter: true });
      controlJob(tx, splitProjectId, j.id, { kind: 'pause' });
      return j;
    });
    assert.equal((await onApp.inject({ method: 'POST', url: `/projects/${splitProjectId}/jobs/${tighterJob.id}/control`, headers, payload: { kind: 'resume' } })).statusCode, 403);
    db.write(tx => tx.run("UPDATE worker_jobs SET job = json_set(job, '$.state', 'interrupted') WHERE id = ?", tighterJob.id));
    assert.equal((await onApp.inject({ method: 'POST', url: `/projects/${splitProjectId}/jobs/${tighterJob.id}/control`, headers, payload: { kind: 'retry', attempt: 1, acknowledged: true } })).statusCode, 403);

    const comparisonRepairJob = db.write(tx => {
      const j = enqueue(tx, splitProjectId, 'comp-repair', { kind: 'repairSplit', revisionId: splitRevisionId, layer: 'foreground', marks: [{ mode: 'remove', radius: 5, points: [{ x: 60, y: 200 }, { x: 80, y: 200 }] }] });
      controlJob(tx, splitProjectId, j.id, { kind: 'pause' });
      tx.run("UPDATE worker_jobs SET job = json_set(job, '$.comparisonId', 'comp-1') WHERE id = ?", j.id);
      return j;
    });
    assert.equal((await onApp.inject({ method: 'POST', url: `/projects/${splitProjectId}/jobs/${comparisonRepairJob.id}/control`, headers, payload: { kind: 'resume' } })).statusCode, 409);
  } finally {
    await onApp.close();
  }

  // Now run the exact same saved-split project with splitConcepts: false -> all split endpoints are refused (400),
  // paused/interrupted split repairs refuse resume/retry (403) while pause/cancel/dismiss remain possible,
  // and the worker blocks queued split repairs (edge, fill, tighter) before work.
  const offApp = await createApi({
    db, origin, key: randomBytes(32), privateDevRoot: devRoot,
    privateDevGenerationUser: 'ada', splitConcepts: false, artworkRoot: join(devRoot, 'art'),
  });
  try {
    const { res, headers } = await signIn(offApp, origin, 'ada');
    const sess = Session.parse(res.json());
    assert.deepEqual([sess.splitMethods, sess.tighterEdge, sess.wholeGame, sess.sceneLighting], [undefined, undefined, undefined, undefined]);
    assert.equal((await offApp.inject({ url: '/concepts/methods', headers })).statusCode, 404);
    for (const [url, payload] of [
      [`/projects/${splitProjectId}/concepts/confirm`, { requestId: 'off-cf', conceptId: splitConceptId, planRevision: splitPlanRevision, source: splitSource, method: 'combined' }],
      [`/projects/${splitProjectId}/concepts/project`, { requestId: 'off-cp', conceptId: splitConceptId }],
      [`/projects/${splitProjectId}/splits`, { requestId: 'off-sp', method: 'one-pass' }],
      [`/projects/${splitProjectId}/splits/repairs`, { requestId: 'off-edge', revisionId: splitRevisionId, layer: 'foreground', marks: [{ mode: 'remove', radius: 5, points: [{ x: 60, y: 200 }, { x: 80, y: 200 }] }] }],
      [`/projects/${splitProjectId}/splits/repairs`, { requestId: 'off-fill', revisionId: splitRevisionId, layer: 'frame', fill: true, marks: [{ mode: 'keep', radius: 5, points: [{ x: 122, y: 200 }, { x: 122, y: 240 }] }] }],
    ] as const) {
      assert.equal((await offApp.inject({ method: 'POST', url, headers, payload })).statusCode, 400, url);
    }
    const repairCases: [string, Parameters<typeof enqueue>[3]][] = [
      ['edge', { kind: 'repairSplit', revisionId: splitRevisionId, layer: 'foreground', marks: [{ mode: 'remove', radius: 5, points: [{ x: 60, y: 200 }, { x: 80, y: 200 }] }] }],
      ['fill', { kind: 'repairSplit', revisionId: splitRevisionId, layer: 'frame', fill: true, marks: [{ mode: 'keep', radius: 5, points: [{ x: 122, y: 200 }, { x: 122, y: 240 }] }] }],
      ['tighter', { kind: 'repairSplit', revisionId: splitRevisionId, layer: 'reels', tighter: true }],
    ];
    for (const [kind, payload] of repairCases) {
      const paused = db.write(tx => {
        const j = enqueue(tx, splitProjectId, `off-paused-${kind}`, payload);
        controlJob(tx, splitProjectId, j.id, { kind: 'pause' });
        return j;
      });
      assert.equal((await offApp.inject({ method: 'POST', url: `/projects/${splitProjectId}/jobs/${paused.id}/control`, headers, payload: { kind: 'resume' } })).statusCode, 403, `resume ${kind}`);
      assert.equal((await offApp.inject({ method: 'POST', url: `/projects/${splitProjectId}/jobs/${paused.id}/control`, headers, payload: { kind: 'cancel' } })).statusCode, 200, `cancel ${kind}`);

      const interrupted = db.write(tx => {
        const j = enqueue(tx, splitProjectId, `off-interrupted-${kind}`, payload);
        tx.run("UPDATE worker_jobs SET job = json_set(job, '$.state', 'interrupted') WHERE id = ?", j.id);
        return j;
      });
      assert.equal((await offApp.inject({ method: 'POST', url: `/projects/${splitProjectId}/jobs/${interrupted.id}/control`, headers, payload: { kind: 'retry', attempt: 1, acknowledged: true } })).statusCode, 403, `retry ${kind}`);
      assert.equal((await offApp.inject({ method: 'POST', url: `/projects/${splitProjectId}/jobs/${interrupted.id}/control`, headers, payload: { kind: 'dismiss', attempt: 1 } })).statusCode, 200, `dismiss ${kind}`);

      const queued = db.write(tx => enqueue(tx, splitProjectId, `off-worker-${kind}`, payload));
      const offWorker = creativeWorker(db, join(devRoot, 'art'), { splitConcepts: false, localTighterEdge: true });
      const { provider, calls } = splitModel(db, offWorker.resolve);
      assert.equal(await runTurn(db, provider, offWorker.handler, { jobId: queued.id }), true);
      assert.equal(db.read(tx => getJob(tx, splitProjectId, queued.id))!.state, 'blocked', `worker blocks ${kind}`);
      assert.equal(calls.length, 0, `worker makes no model calls for ${kind}`);
    }
    for (const [method, url] of [
      ['GET', '/plan-idea'], ['POST', '/plan-idea'], ['POST', `/projects/${splitProjectId}/symbols/plan`],
      ['GET', `/projects/${splitProjectId}/tries`], ['POST', `/projects/${splitProjectId}/tries/symbol-sheet`],
    ] as const) {
      assert.equal((await offApp.inject({ method, url, headers, ...(method === 'POST' ? { payload: {} } : {}) })).statusCode, 404, url);
    }
    const stepJob = db.write(tx => {
      const j = enqueue(tx, splitProjectId, 'step-1', z.json().parse(StepJob.parse({
        kind: 'step', step: 'concept', workflow: { id: 'flux-concept', version: 'v2' },
        operation: { kind: 'concept', prompt: 'Hosted', dimensions: { width: 64, height: 64 }, references: [] },
      })));
      controlJob(tx, splitProjectId, j.id, { kind: 'pause' });
      return j;
    });
    assert.equal((await offApp.inject({ method: 'POST', url: `/projects/${splitProjectId}/jobs/${stepJob.id}/control`, headers, payload: { kind: 'resume' } })).statusCode, 403);
    assert.equal((await offApp.inject({
      method: 'POST', url: `/projects/${splitProjectId}/scene/commands`, headers,
      payload: { command: { commandId: 'wg-1', expectedRevision: splitRevisionId, target: 'background', edit: { type: 'MoveElement', position: { x: 1, y: 1 }, layout: 'portrait' } } },
    })).statusCode, 403);
  } finally {
    await offApp.close();
  }

  const localOrigin = 'http://127.0.0.1:4191';
  const wgApp = await createApi({ db, origin: localOrigin, key: randomBytes(32), wholeGame: true, sceneLighting: false, artworkRoot: join(devRoot, 'art') });
  try {
    const { res, headers } = await signIn(wgApp, localOrigin, 'ada');
    assert.deepEqual([Session.parse(res.json()).wholeGame, Session.parse(res.json()).sceneLighting], [true, undefined]);
    for (const [commandId, target, edit] of [
      ['light-1', 'background', { type: 'SetSceneNight', night: { amount: 0.4, tint: '#112233', reels: 0.5 } }],
      ['light-2', 'background', { type: 'SetSceneGround', layout: 'landscape', ground: { top: 20, depth: 0.3 } }],
      ['light-3', 'background', { type: 'SetLightShadows', pieces: [{ id: 'background', amount: 0.5 }] }],
    ] as const) {
      assert.equal((await wgApp.inject({
        method: 'POST', url: `/projects/${splitProjectId}/scene/commands`, headers,
        payload: { command: { commandId, expectedRevision: splitRevisionId, target, edit } },
      })).statusCode, 403, commandId);
    }
  } finally {
    await wgApp.close();
  }
});

void test('settings module validates wholeGame and idea flags and hosted servers refuse SCENARIA_WHOLE_GAME before touching storage', async t => {
  const saved = {
    SCENARIA_WHOLE_GAME: process.env.SCENARIA_WHOLE_GAME,
    SCENARIA_PLAN_SUBSCRIPTION: process.env.SCENARIA_PLAN_SUBSCRIPTION,
    SCENARIA_PLAN_OPENROUTER_COST_USD: process.env.SCENARIA_PLAN_OPENROUTER_COST_USD,
  };
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  delete process.env.SCENARIA_WHOLE_GAME;
  assert.equal(wholeGameSetting(), false);
  assert.doesNotThrow(refuseWholeGameSetting);
  process.env.SCENARIA_WHOLE_GAME = '0';
  assert.equal(wholeGameSetting(), false);
  process.env.SCENARIA_WHOLE_GAME = '1';
  assert.equal(wholeGameSetting(), true);
  assert.throws(refuseWholeGameSetting, /local app/);
  process.env.SCENARIA_WHOLE_GAME = 'yes';
  assert.throws(wholeGameSetting, /1 or 0/);
  assert.throws(refuseWholeGameSetting, /1 or 0/);

  delete process.env.SCENARIA_PLAN_SUBSCRIPTION;
  delete process.env.SCENARIA_PLAN_OPENROUTER_COST_USD;
  assert.equal(ideaSettings().enabled, false);
  assert.equal(ideaSettings().estimatedCostUsd, 0.001);
  process.env.SCENARIA_PLAN_SUBSCRIPTION = '1';
  process.env.SCENARIA_PLAN_OPENROUTER_COST_USD = '0.02';
  assert.equal(ideaSettings().enabled, true);
  assert.equal(ideaSettings().estimatedCostUsd, 0.02);
  process.env.SCENARIA_PLAN_SUBSCRIPTION = 'true';
  assert.throws(ideaSettings, /1 or 0/);
  process.env.SCENARIA_PLAN_SUBSCRIPTION = '0';
  for (const bad of ['-0.1', 'NaN', 'Infinity', 'abc']) {
    process.env.SCENARIA_PLAN_OPENROUTER_COST_USD = bad;
    assert.throws(ideaSettings, /nonnegative cost/);
  }

  const dir = mkdtempSync(join(tmpdir(), 'scenaria-wg-env-'));
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^SCEN(ERRA|ARIA)_/i.test(k)));
  const baseEnv = {
    ...inherited,
    SCENARIA_ORIGIN: 'https://fixture.example', SCENARIA_SESSION_KEY: randomBytes(32).toString('hex'),
    SCENARIA_DATABASE: join(dir, 'app.sqlite'), SCENARIA_COMFY_ORIGIN: 'http://127.0.0.1:1',
  };
  const active: (() => Promise<void>)[] = [];
  t.after(async () => {
    await Promise.allSettled(active.map(stop => stop()));
    rmSync(dir, { recursive: true, force: true });
  });

  const scenariaDir = fileURLToPath(new URL('..', import.meta.url));
  const launchRefused = async (entry: string, val: string, pattern: RegExp) => {
    const child = spawn(process.execPath, ['--import', 'tsx', entry], {
      cwd: scenariaDir, env: { ...baseEnv, SCENARIA_WHOLE_GAME: val }, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true,
    });
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
    const closed = once(child, 'close');
    active.push(async () => { child.kill(); await closed; });
    const timer = setTimeout(() => child.kill(), 20_000);
    try {
      const code: unknown = (await closed)[0];
      assert.equal(code, 1, `${entry} with SCENARIA_WHOLE_GAME=${val}: ${stderr}`);
      assert.match(stderr, pattern);
    } finally {
      clearTimeout(timer);
    }
  };

  for (const entry of ['api/server.ts', 'worker/server.ts', 'hosted/dev/server.ts']) {
    await launchRefused(entry, '1', /only supported in the local app/);
  }
  assert.deepEqual(readdirSync(dir), []);
});
