import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { hash } from '@node-rs/argon2';
import sharp from 'sharp';
import { z } from 'zod';
import { GamePlan, JobView } from '../../../libs/scenaria/contracts/index.ts';
import { artworkStore } from '../../../libs/scenaria/artwork/index.ts';
import type { PlanSources } from '../../../libs/scenaria/planning/service.ts';
import { createProject, insertAccount } from '../../../libs/scenaria/projects/index.ts';
import { openApiDatabase, migrateApiDatabase } from '../api/database.ts';
import { trySeed } from '../../../libs/scenaria/tries/index.ts';
import 'tsx/esm';

const { createApi } = await import('../api/http.ts');

const ORIGIN = 'http://127.0.0.1:3000';

async function openTestDb(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'scenaria-21a-'));
  const db = await openApiDatabase(join(dir, 'db.sqlite'));
  await migrateApiDatabase(db);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { db, dir, artworkRoot: join(dir, 'art') };
}

async function solidPng(width: number, height: number, fill: [number, number, number, number]) {
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = fill[0];
    rgba[i + 1] = fill[1];
    rgba[i + 2] = fill[2];
    rgba[i + 3] = fill[3];
  }
  return sharp(rgba, { raw: { width, height, channels: 4 } }).png().toBuffer();
}

async function signIn(app: Awaited<ReturnType<typeof createApi>>, username: string, password: string) {
  const guest = await app.inject({ method: 'GET', url: '/session' });
  const guestJson = guest.json<{ csrfToken: string }>();
  const guestSetCookie = guest.headers['set-cookie'];
  const guestCookie = Array.isArray(guestSetCookie)
    ? guestSetCookie.map(c => c.split(';')[0]).join('; ')
    : String(guestSetCookie ?? '').split(';')[0];
  const res = await app.inject({
    method: 'POST',
    url: '/session',
    headers: { origin: ORIGIN, 'x-csrf-token': guestJson.csrfToken, cookie: guestCookie },
    payload: { username, password },
  });
  assert.equal(res.statusCode, 200);
  const body = res.json<{ csrfToken: string; wholeGame?: boolean }>();
  const setCookie = res.headers['set-cookie'];
  const cookie = Array.isArray(setCookie) ? setCookie.map(c => c.split(';')[0]).join('; ') : String(setCookie ?? '').split(';')[0];
  return { csrfToken: body.csrfToken, cookie, wholeGame: body.wholeGame };
}

void test('Slice 21a: symbol planning proposes look (image vs text-only), respects userShapes, and checks names', async t => {
  const { db, artworkRoot } = await openTestDb(t);
  const passwordHash = await hash('secret123');
  const ownerId = db.write(tx => insertAccount(tx, 'artist', passwordHash));
  const project = db.write(tx => createProject(tx, ownerId, { name: 'Harbor', requestId: randomUUID() }).project);

  const conceptId = randomUUID();
  const conceptBytes = await solidPng(64, 64, [40, 80, 120, 255]);
  const stage = await artworkStore(db, artworkRoot).stagePublication(project.projectId, {
    variant: {
      id: conceptId,
      assetId: conceptId,
      sourceId: conceptId,
      pivot: { x: 32, y: 32 },
      crop: { source: { width: 64, height: 64 }, output: { width: 64, height: 64 }, region: { x: 0, y: 0, width: 64, height: 64 } },
    },
    prompt: 'Harbor at dusk',
    provider: 'comfyui',
    model: 'flux-dev',
    workflow: { id: 'flux-concept', version: 'v2' },
    references: [],
    derivatives: [],
    settings: {},
  }, [{ id: conceptId, bytes: conceptBytes }]);
  db.write(tx => stage(tx));

  let sawImage = false;
  const planSources: PlanSources = {
    subscription: {
      model: 'test-sub',
      supportsImages: false,
      enabled: true,
      installed: () => true,
      ask(data) {
        if (data.includes('Mode: look')) {
          return Promise.resolve(JSON.stringify({
            style: 'Storybook cartoon',
            line: 'Bold and dark',
            form: 'A little rounded',
            material: 'Matte paint',
            light: 'Dusk lantern light',
          }));
        }
        if (data.includes('Mode: suggest')) {
          return Promise.resolve(JSON.stringify({
            symbols: [
              { name: 'Brass lantern' },
              { name: "Ship's wheel" },
              { name: 'Blue anchor' },
              { name: 'Pink shell', shape: 'ignored because userShape' },
              { name: 'Green fish' },
              { name: 'Golden bell' },
            ],
          }));
        }
        return Promise.resolve(JSON.stringify({
          notes: [
            { id: 'symbol-4', shape: 'should not overwrite userShape' },
            { id: 'symbol-5', why: 'Too thin for phone.', better: 'Green fish' },
          ],
        }));
      },
    },
    openrouter: {
      model: 'test-or',
      supportsImages: true,
      hasKey: () => true,
      estimatedCostUsd: 0.001,
      ask(_data, _signal, image) {
        sawImage = Boolean(image && image.bytes.byteLength > 0);
        return Promise.resolve(JSON.stringify({
          style: 'Painted watercolor',
          line: 'Thin and dark',
          form: 'Flat',
          material: 'Watercolor',
          light: 'Warm sunset',
        }));
      },
    },
  };

  const app = await createApi({ db, origin: ORIGIN, key: randomBytes(32), artworkRoot, wholeGame: true, planSources });
  t.after(async () => { await app.close(); });

  const session = await signIn(app, 'artist', 'secret123');
  assert.equal(session.wholeGame, true);

  // Text-only source reports usedImage: false
  const subLook = await app.inject({
    method: 'POST',
    url: `/projects/${project.projectId}/symbols/plan`,
    headers: { origin: ORIGIN, 'x-csrf-token': session.csrfToken, cookie: session.cookie },
    payload: { mode: 'look', conceptPrompt: 'Harbor at dusk', conceptId, source: 'subscription' },
  });
  assert.equal(subLook.statusCode, 200);
  assert.equal(subLook.json<{ usedImage: boolean }>().usedImage, false);

  // Vision-capable source receives concept image and reports usedImage: true
  const orLook = await app.inject({
    method: 'POST',
    url: `/projects/${project.projectId}/symbols/plan`,
    headers: { origin: ORIGIN, 'x-csrf-token': session.csrfToken, cookie: session.cookie },
    payload: { mode: 'look', conceptPrompt: 'Harbor at dusk', conceptId, source: 'openrouter' },
  });
  assert.equal(orLook.statusCode, 200);
  assert.equal(orLook.json<{ usedImage: boolean }>().usedImage, true);
  assert.equal(sawImage, true);

  // Suggest respects userShapes
  const suggest = await app.inject({
    method: 'POST',
    url: `/projects/${project.projectId}/symbols/plan`,
    headers: { origin: ORIGIN, 'x-csrf-token': session.csrfToken, cookie: session.cookie },
    payload: {
      mode: 'suggest',
      conceptPrompt: 'Harbor at dusk',
      source: 'subscription',
      symbols: [
        { id: 'symbol-1', name: '' },
        { id: 'symbol-2', name: '' },
        { id: 'symbol-3', name: '' },
        { id: 'symbol-4', name: 'Shell', shape: 'spiral conch' },
        { id: 'symbol-5', name: '' },
        { id: 'symbol-6', name: '' },
      ],
      userShapes: ['symbol-4'],
    },
  });
  assert.equal(suggest.statusCode, 200);
  const suggested = suggest.json<{ symbols: { id: string; name: string; shape?: string }[] }>();
  assert.equal(suggested.symbols[3]?.shape, 'spiral conch');

  // Check never overwrites userShapes
  const check = await app.inject({
    method: 'POST',
    url: `/projects/${project.projectId}/symbols/plan`,
    headers: { origin: ORIGIN, 'x-csrf-token': session.csrfToken, cookie: session.cookie },
    payload: {
      mode: 'check',
      conceptPrompt: 'Harbor at dusk',
      source: 'subscription',
      symbols: [
        { id: 'symbol-4', name: 'Pink shell', shape: 'spiral conch' },
        { id: 'symbol-5', name: 'Fishing rod' },
      ],
      userShapes: ['symbol-4'],
    },
  });
  assert.equal(check.statusCode, 200);
  const notes = check.json<{ notes: { id: string; why?: string; better?: string; proposedShape?: string }[] }>().notes;
  assert.equal(notes.find(n => n.id === 'symbol-4'), undefined);
  assert.equal(notes.find(n => n.id === 'symbol-5')?.better, 'Green fish');
});

void test('Slice 21a: symbol-sheet validation names missing look fields and refuses when wholeGame is off', async t => {
  const { db, artworkRoot } = await openTestDb(t);
  const passwordHash = await hash('secret123');
  const ownerId = db.write(tx => insertAccount(tx, 'artist', passwordHash));
  const project = db.write(tx => createProject(tx, ownerId, { name: 'Harbor', requestId: randomUUID() }).project);

  const conceptId = randomUUID();
  const conceptBytes = await solidPng(64, 64, [40, 80, 120, 255]);
  const stage = await artworkStore(db, artworkRoot).stagePublication(project.projectId, {
    variant: {
      id: conceptId,
      assetId: conceptId,
      sourceId: conceptId,
      pivot: { x: 32, y: 32 },
      crop: { source: { width: 64, height: 64 }, output: { width: 64, height: 64 }, region: { x: 0, y: 0, width: 64, height: 64 } },
    },
    prompt: 'Harbor at dusk',
    provider: 'comfyui',
    model: 'flux-dev',
    workflow: { id: 'flux-concept', version: 'v2' },
    references: [],
    derivatives: [],
    settings: {},
  }, [{ id: conceptId, bytes: conceptBytes }]);
  db.write(tx => stage(tx));

  const app = await createApi({ db, origin: ORIGIN, key: randomBytes(32), artworkRoot, wholeGame: true });
  t.after(async () => { await app.close(); });
  const session = await signIn(app, 'artist', 'secret123');

  const plan = GamePlan.parse({
    placeAndMood: 'Harbor at dusk',
    title: 'Harbor',
    grid: { columns: 5, rows: 3 },
    windows: 'columns',
    bonusLook: false,
    symbols: [
      { id: 's1', name: 'Lantern' },
      { id: 's2', name: 'Wheel' },
      { id: 's3', name: 'Anchor' },
      { id: 's4', name: 'Shell' },
      { id: 's5', name: 'Fish' },
      { id: 's6', name: 'Bell' },
    ],
    conceptSymbols: ['s1', 's2', 's3', 's4', 's5', 's6'],
  });

  // Empty material field is refused with its field name
  const bad = await app.inject({
    method: 'POST',
    url: `/projects/${project.projectId}/tries/symbol-sheet`,
    headers: { origin: ORIGIN, 'x-csrf-token': session.csrfToken, cookie: session.cookie },
    payload: {
      requestId: randomUUID(),
      sourceId: conceptId,
      plan,
      look: { style: 'Cartoon', line: 'Bold and dark', form: 'Flat', material: '', light: 'Warm' },
      boardState: 'empty_reels',
      hasFigure: true,
    },
  });
  assert.equal(bad.statusCode, 400);
  assert.match(bad.json<{ message: string }>().message, /Material/);

  // Valid request creates a 3-try symbol-sheet job
  const ok = await app.inject({
    method: 'POST',
    url: `/projects/${project.projectId}/tries/symbol-sheet`,
    headers: { origin: ORIGIN, 'x-csrf-token': session.csrfToken, cookie: session.cookie },
    payload: {
      requestId: randomUUID(),
      sourceId: conceptId,
      plan,
      look: { style: 'Cartoon', line: 'no outline around any symbol', form: 'Flat', material: 'Matte paint', light: 'Warm' },
      boardState: 'empty_reels',
      hasFigure: true,
    },
  });
  assert.equal(ok.statusCode, 201, ok.body);
  const job = JobView.parse(ok.json());
  assert.equal(job.state, 'queued');

  const stepsRes = await app.inject({
    method: 'GET',
    url: `/projects/${project.projectId}/tries`,
    headers: { cookie: session.cookie },
  });
  assert.equal(stepsRes.statusCode, 200);
  const steps = stepsRes.json<{ steps: { firstJobId: string; step: string }[] }>().steps;
  assert.equal(steps.length, 1);
  assert.equal(steps[0]?.firstJobId, job.id);
  assert.equal(steps[0]?.step, 'symbol-sheet');
});

void test('Slice 21a: hosted/wholeGame-off exposes no wholeGame capability or routes', async t => {
  const { db, artworkRoot } = await openTestDb(t);
  const passwordHash = await hash('secret123');
  db.write(tx => insertAccount(tx, 'artist', passwordHash));

  const app = await createApi({ db, origin: ORIGIN, key: randomBytes(32), artworkRoot, wholeGame: false });
  t.after(async () => { await app.close(); });
  const session = await signIn(app, 'artist', 'secret123');
  assert.equal(session.wholeGame, undefined);

  const res = await app.inject({
    method: 'GET',
    url: `/projects/${randomUUID()}/tries`,
    headers: { cookie: session.cookie },
  });
  assert.equal(res.statusCode, 404);
});

void test('Slice 21a: split scene without figure (hasFigure=false), artwork_variants compatibility, resized piece dimensions, and consecutive picks', async t => {
  const { db, artworkRoot } = await openTestDb(t);
  const passwordHash = await hash('secret123');
  const ownerId = db.write(tx => insertAccount(tx, 'artist', passwordHash));
  const project = db.write(tx => createProject(tx, ownerId, { name: 'SplitHarbor', requestId: randomUUID() }).project);

  const conceptId = randomUUID();
  const conceptBytes = await solidPng(64, 64, [40, 80, 120, 255]);
  const stageConcept = await artworkStore(db, artworkRoot).stagePublication(project.projectId, {
    variant: {
      id: conceptId,
      assetId: conceptId,
      sourceId: conceptId,
      pivot: { x: 32, y: 32 },
      crop: { source: { width: 64, height: 64 }, output: { width: 64, height: 64 }, region: { x: 0, y: 0, width: 64, height: 64 } },
    },
    prompt: 'Split harbor at dusk',
    provider: 'comfyui',
    model: 'flux-dev',
    workflow: { id: 'flux-concept', version: 'v2' },
    references: [],
    derivatives: [],
    settings: {},
  }, [{ id: conceptId, bytes: conceptBytes }]);
  db.write(tx => stageConcept(tx));

  const app = await createApi({ db, origin: ORIGIN, key: randomBytes(32), artworkRoot, wholeGame: true });
  t.after(async () => { await app.close(); });
  const session = await signIn(app, 'artist', 'secret123');

  const plan = GamePlan.parse({
    placeAndMood: 'Split harbor at dusk',
    title: 'SplitHarbor',
    grid: { columns: 5, rows: 3 },
    windows: 'columns',
    bonusLook: false,
    symbols: [
      { id: 's1', name: 'Lantern' },
      { id: 's2', name: 'Wheel' },
      { id: 's3', name: 'Anchor' },
      { id: 's4', name: 'Shell' },
      { id: 's5', name: 'Fish' },
      { id: 's6', name: 'Bell' },
    ],
    conceptSymbols: ['s1', 's2', 's3', 's4', 's5', 's6'],
  });

  // Finding 1: ordinary split scene with hasFigure: false must validate & persist operation.hasFigure === false
  const ok = await app.inject({
    method: 'POST',
    url: `/projects/${project.projectId}/tries/symbol-sheet`,
    headers: { origin: ORIGIN, 'x-csrf-token': session.csrfToken, cookie: session.cookie },
    payload: {
      requestId: randomUUID(),
      sourceId: conceptId,
      plan,
      look: { style: 'Cartoon', line: 'Bold and dark', form: 'Flat', material: 'Matte paint', light: 'Warm' },
      boardState: 'empty_reels',
      hasFigure: false,
    },
  });
  assert.equal(ok.statusCode, 201, ok.body);
  const job = JobView.parse(ok.json());
  const row = z.object({ payload: z.string() }).parse(
    db.read(tx => tx.get("SELECT json_extract(job, '$.payload') AS payload FROM worker_jobs WHERE id = ?", job.id)),
  );
  const parsedPayload = z.object({ operation: z.object({ hasFigure: z.boolean() }) }).parse(JSON.parse(row.payload));
  assert.equal(parsedPayload.operation.hasFigure, false);

  // Finding 2 & 7: resized finishedId (150x150) & shadowId (150x150) with artwork_variants pass rollback-floor validateArtwork
  // and listSteps returns 150x150 instead of raw region 200x200
  const sheetVariantId = randomUUID();
  const sheetBytes = await solidPng(64, 64, [20, 20, 20, 255]);
  const finishedIds: string[] = [];
  const shadowIds: string[] = [];
  const pieceRegisters: Awaited<ReturnType<ReturnType<typeof artworkStore>['stagePublication']>>[] = [];
  const pieces = [];
  for (let i = 0; i < 6; i++) {
    const rawId = randomUUID();
    const finishedId = randomUUID();
    const shadowId = randomUUID();
    finishedIds.push(finishedId);
    shadowIds.push(shadowId);
    const resizedPng = await solidPng(150, 150, [200, 150, 50, 255]);
    const stgFin = await artworkStore(db, artworkRoot).stagePublication(project.projectId, {
      variant: {
        id: finishedId,
        assetId: finishedId,
        sourceId: finishedId,
        pivot: { x: 75, y: 75 },
        crop: { source: { width: 150, height: 150 }, output: { width: 150, height: 150 }, region: { x: 0, y: 0, width: 150, height: 150 } },
      },
      prompt: 'symbol-sheet',
      provider: 'comfyui',
      model: 'flux-kontext',
      workflow: { id: 'flux-symbol-sheet', version: 'v1' },
      references: [],
      derivatives: [],
      settings: {},
    }, [{ id: finishedId, bytes: resizedPng }]);
    const stgShad = await artworkStore(db, artworkRoot).stagePublication(project.projectId, {
      variant: {
        id: shadowId,
        assetId: shadowId,
        sourceId: shadowId,
        pivot: { x: 75, y: 75 },
        crop: { source: { width: 150, height: 150 }, output: { width: 150, height: 150 }, region: { x: 0, y: 0, width: 150, height: 150 } },
      },
      prompt: 'symbol-sheet',
      provider: 'comfyui',
      model: 'flux-kontext',
      workflow: { id: 'flux-symbol-sheet', version: 'v1' },
      references: [],
      derivatives: [],
      settings: {},
    }, [{ id: shadowId, bytes: resizedPng }]);
    pieceRegisters.push(stgFin, stgShad);
    pieces.push({
      index: i,
      rawId,
      finishedId,
      shadowId,
      region: { x: i * 200, y: 0, width: 200, height: 200 },
    });
  }
  const stgSheet = await artworkStore(db, artworkRoot).stagePublication(project.projectId, {
    variant: {
      id: sheetVariantId,
      assetId: sheetVariantId,
      sourceId: conceptId,
      pivot: { x: 32, y: 32 },
      crop: { source: { width: 64, height: 64 }, output: { width: 64, height: 64 }, region: { x: 0, y: 0, width: 64, height: 64 } },
    },
    prompt: 'symbol-sheet',
    provider: 'comfyui',
    model: 'flux-kontext',
    workflow: { id: 'flux-symbol-sheet', version: 'v1' },
    references: [conceptId],
    derivatives: [],
    settings: { step: 'symbol-sheet', tryIndex: 1, seed: trySeed(job.id, 1), pieces },
  }, [{ id: sheetVariantId, bytes: sheetBytes }]);
  db.write(tx => {
    stgSheet(tx);
    for (const reg of pieceRegisters) reg(tx);
    tx.run(
      "UPDATE worker_jobs SET job = json_set(job, '$.state', 'completed', '$.progress', 1) WHERE id = ?",
      job.id,
    );
    tx.run(
      'INSERT INTO job_results(project, job, result) VALUES (?, ?, ?)',
      project.projectId,
      job.id,
      JSON.stringify({
        kind: 'tries',
        step: 'symbol-sheet',
        firstJobId: job.id,
        tries: [{ index: 1, status: 'ready', variantId: sheetVariantId, seed: trySeed(job.id, 1), measures: {} }],
      }),
    );
  });

  const stepsRes = await app.inject({
    method: 'GET',
    url: `/projects/${project.projectId}/tries`,
    headers: { cookie: session.cookie },
  });
  assert.equal(stepsRes.statusCode, 200);
  const stepsBody = stepsRes.json<{
    steps: { jobs: { details?: Record<string, { pieces?: { dimensions: { width: number; height: number } }[] }> }[] }[];
  }>();
  const listedPieces = stepsBody.steps[0]?.jobs[0]?.details?.[sheetVariantId]?.pieces;
  assert.equal(listedPieces?.length, 6);
  assert.deepEqual(listedPieces?.[0]?.dimensions, { width: 150, height: 150 });

  // Rollback-floor openRevision -> validateArtwork (artwork_variants presence) succeeds for every finishedId & shadowId
  const { openRevision } = await import('../../../libs/scenaria/revisions/index.ts');
  const { BuiltScene } = await import('../../../libs/scenaria/contracts/index.ts');
  const sceneDoc = BuiltScene.parse({
    schemaVersion: 1,
    state: 'built',
    projectId: project.projectId,
    sceneId: project.sceneId,
    revisionId: randomUUID(),
    layouts: {
      landscape: {
        size: { width: 1152, height: 672 },
        safeArea: { x: 0, y: 0, width: 1152, height: 672 },
        placements: {
          reels: { position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, visible: true },
          bg: { position: { x: 576, y: 336 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, visible: true },
        },
      },
    },
    grid: { columns: 5, rows: 3, opening: { x: 330, y: 158, width: 492, height: 396 }, symbols: ['s1', 's2', 's3', 's4', 's5', 's6', 's1', 's2', 's3', 's4', 's5', 's6', 's1', 's2', 's3'] },
    hierarchy: {
      roots: ['reels', 'bg'],
      elements: [
        { id: 'reels', kind: 'reels', name: 'Runtime reels' },
        { id: 'bg', kind: 'background', name: 'Background', assetId: conceptId, variantId: conceptId },
      ],
    },
    symbols: plan.symbols.map((s, i) => ({
      id: s.id,
      name: s.name,
      assetId: finishedIds[i]!,
      variantId: finishedIds[i]!,
      shadow: { assetId: shadowIds[i]!, variantId: shadowIds[i]! },
    })),
    variants: [
      { id: conceptId, assetId: conceptId, sourceId: conceptId, pivot: { x: 32, y: 32 }, crop: { source: { width: 64, height: 64 }, output: { width: 64, height: 64 }, region: { x: 0, y: 0, width: 64, height: 64 } } },
      ...finishedIds.map(id => ({ id, assetId: id, sourceId: id, pivot: { x: 75, y: 75 }, crop: { source: { width: 150, height: 150 }, output: { width: 150, height: 150 }, region: { x: 0, y: 0, width: 150, height: 150 } } })),
      ...shadowIds.map(id => ({ id, assetId: id, sourceId: id, pivot: { x: 75, y: 75 }, crop: { source: { width: 150, height: 150 }, output: { width: 150, height: 150 }, region: { x: 0, y: 0, width: 150, height: 150 } } })),
    ],
  });
  db.write(tx => tx.run('INSERT INTO scene_revisions(scene, id, document) VALUES (?, ?, ?)', project.sceneId, sceneDoc.revisionId, JSON.stringify(sceneDoc)));
  const opened = db.read(tx => openRevision(tx, { projectId: project.projectId, ownerId }, sceneDoc.revisionId));
  assert.equal(opened.revisionId, sceneDoc.revisionId);

  // Finding 5: Consecutive pickStepSymbolTry succeeds with full priorPick.choice in replaces
  const makeSymbolsMap = () => Object.fromEntries(
    plan.symbols.map((s, i) => [s.id, {
      jobId: job.id,
      variantId: sheetVariantId,
      pieceIndex: i,
      finishedId: finishedIds[i]!,
      shadowId: shadowIds[i]!,
    }]),
  );
  const firstPickReqId = randomUUID();
  const firstChoice = { kind: 'try' as const, jobId: job.id, variantId: sheetVariantId, symbols: makeSymbolsMap() };
  const p1 = await app.inject({
    method: 'POST',
    url: `/projects/${project.projectId}/tries/${job.id}/pick`,
    headers: { origin: ORIGIN, 'x-csrf-token': session.csrfToken, cookie: session.cookie },
    payload: { requestId: firstPickReqId, choice: firstChoice, replaces: null },
  });
  assert.equal(p1.statusCode, 200, p1.body);

  const p2 = await app.inject({
    method: 'POST',
    url: `/projects/${project.projectId}/tries/${job.id}/pick`,
    headers: { origin: ORIGIN, 'x-csrf-token': session.csrfToken, cookie: session.cookie },
    payload: {
      requestId: randomUUID(),
      choice: { ...firstChoice, symbols: makeSymbolsMap() },
      replaces: firstChoice,
      replacesRequestId: firstPickReqId,
    },
  });
  assert.equal(p2.statusCode, 200, p2.body);
});

void test('Slice 21a: symbol planning rejects non-concept conceptId, surfaces unreadable concept image, and uses mode instructions', async t => {
  const { db, artworkRoot } = await openTestDb(t);
  const passwordHash = await hash('secret123');
  const ownerId = db.write(tx => insertAccount(tx, 'artist', passwordHash));
  const project = db.write(tx => createProject(tx, ownerId, { name: 'Harbor', requestId: randomUUID() }).project);

  const splitId = randomUUID();
  const splitBytes = await solidPng(64, 64, [40, 80, 120, 255]);
  const stgSplit = await artworkStore(db, artworkRoot).stagePublication(project.projectId, {
    variant: {
      id: splitId,
      assetId: splitId,
      sourceId: splitId,
      pivot: { x: 32, y: 32 },
      crop: { source: { width: 64, height: 64 }, output: { width: 64, height: 64 }, region: { x: 0, y: 0, width: 64, height: 64 } },
    },
    prompt: 'split layer',
    provider: 'comfyui',
    model: 'flux-dev',
    workflow: { id: 'flux-split', version: 'v2' },
    references: [],
    derivatives: [],
    settings: {},
  }, [{ id: splitId, bytes: splitBytes }]);
  const missingConceptId = randomUUID();
  const stgMissing = await artworkStore(db, artworkRoot).stagePublication(project.projectId, {
    variant: {
      id: missingConceptId,
      assetId: missingConceptId,
      sourceId: missingConceptId,
      pivot: { x: 32, y: 32 },
      crop: { source: { width: 64, height: 64 }, output: { width: 64, height: 64 }, region: { x: 0, y: 0, width: 64, height: 64 } },
    },
    prompt: 'Harbor concept',
    provider: 'comfyui',
    model: 'flux-dev',
    workflow: { id: 'flux-concept', version: 'v2' },
    references: [],
    derivatives: [],
    settings: {},
  }, [{ id: missingConceptId, bytes: splitBytes }]);
  db.write(tx => { stgSplit(tx); stgMissing(tx); });
  // Remove physical file on disk so reading missingConceptId fails
  const fileRow = z.object({ batch: z.string(), slot: z.number() }).parse(
    db.read(tx => tx.get('SELECT batch, slot FROM artwork_files WHERE id = ?', missingConceptId)),
  );
  rmSync(join(artworkRoot, fileRow.batch, String(fileRow.slot)));

  const seenInstructions: string[] = [];
  const planSources: PlanSources = {
    subscription: {
      model: 'test-sub',
      supportsImages: false,
      enabled: true,
      installed: () => true,
      ask(_data, _sig, _img, instructions) {
        if (instructions) seenInstructions.push(instructions);
        return Promise.resolve(JSON.stringify({
          style: 'Storybook cartoon',
          line: 'Bold and dark',
          form: 'A little rounded',
          material: 'Matte paint',
          light: 'Warm dusk',
        }));
      },
    },
    openrouter: {
      model: 'test-or',
      supportsImages: true,
      hasKey: () => false,
      estimatedCostUsd: 0.001,
      ask: () => Promise.resolve('{}'),
    },
  };

  const app = await createApi({ db, origin: ORIGIN, key: randomBytes(32), artworkRoot, wholeGame: true, planSources });
  t.after(async () => { await app.close(); });
  const session = await signIn(app, 'artist', 'secret123');

  const badTarget = await app.inject({
    method: 'POST',
    url: `/projects/${project.projectId}/symbols/plan`,
    headers: { origin: ORIGIN, 'x-csrf-token': session.csrfToken, cookie: session.cookie },
    payload: { mode: 'look', conceptPrompt: 'Harbor', conceptId: splitId, source: 'subscription' },
  });
  assert.equal(badTarget.statusCode, 400);

  const unreadable = await app.inject({
    method: 'POST',
    url: `/projects/${project.projectId}/symbols/plan`,
    headers: { origin: ORIGIN, 'x-csrf-token': session.csrfToken, cookie: session.cookie },
    payload: { mode: 'look', conceptPrompt: 'Harbor', conceptId: missingConceptId, source: 'subscription' },
  });
  assert.equal(unreadable.statusCode, 502);

  const textLook = await app.inject({
    method: 'POST',
    url: `/projects/${project.projectId}/symbols/plan`,
    headers: { origin: ORIGIN, 'x-csrf-token': session.csrfToken, cookie: session.cookie },
    payload: { mode: 'look', conceptPrompt: 'Harbor', source: 'subscription' },
  });
  assert.equal(textLook.statusCode, 200);
  assert.match(seenInstructions[0] ?? '', /style, line, form, material, light/);
});
