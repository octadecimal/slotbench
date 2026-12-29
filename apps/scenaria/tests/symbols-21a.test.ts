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

void test('Slice 21a: real worker settlement with synthetic provider, authoritative SetSymbols save, stale tab rejection, undo, restore, and recovery inventory', async t => {
  const { db, artworkRoot } = await openTestDb(t);
  const passwordHash = await hash('secret123');
  const ownerId = db.write(tx => insertAccount(tx, 'artist', passwordHash));
  const { project } = db.write(tx => createProject(tx, ownerId, { name: 'RealWorkerHarbor', requestId: randomUUID() }));

  const store = artworkStore(db, artworkRoot);
  const conceptId = randomUUID();
  const bgId = randomUUID();
  const frameId = randomUUID();
  const maskId = randomUUID();
  const basePng = await solidPng(1152, 672, [40, 60, 100, 255]);
  const maskPng = await solidPng(1152, 672, [128, 128, 128, 255]);
  for (const [id, bytes, wf, asset] of [
    [conceptId, basePng, 'flux-concept', conceptId],
    [bgId, basePng, 'flux-split', bgId],
    [frameId, basePng, 'flux-split', frameId],
    [maskId, maskPng, 'flux-split', 'reel-mask'],
  ] as const) {
    const stg = await store.stagePublication(project.projectId, {
      variant: {
        id,
        assetId: asset,
        sourceId: id === conceptId ? conceptId : conceptId,
        pivot: { x: 576, y: 336 },
        crop: { source: { width: 1152, height: 672 }, output: { width: 1152, height: 672 }, region: { x: 0, y: 0, width: 1152, height: 672 } },
      },
      prompt: 'Harbor at dusk',
      provider: 'comfyui',
      model: 'flux-dev',
      workflow: { id: wf, version: 'v2' },
      references: [],
      derivatives: [],
      settings: {},
    }, [{ id, bytes }]);
    db.write(tx => stg(tx));
  }

  const { BuiltScene, OperationResult } = await import('../../../libs/scenaria/contracts/index.ts');
  const { initialize, openScene } = await import('../../../libs/scenaria/revisions/index.ts');
  const { validateInventory } = await import('../hosted/recovery.ts');
  const { runTurn } = await import('../worker/runner.ts');
  const { triesHandler } = await import('../worker/tries.ts');

  const initRevId = randomUUID();
  const approval = {
    projectId: project.projectId,
    sceneId: project.sceneId,
    approvalId: 'app-1',
    planRevision: 1,
    conceptId,
    source: { width: 1152, height: 672 },
    grid: { columns: 5, rows: 3, opening: { x: 330, y: 158, width: 492, height: 396 }, symbols: Array<'sun'>(15).fill('sun') },
    roots: ['frame', 'reels', 'bg'],
    elements: [
      { id: 'frame', name: 'Frame', kind: 'frame' as const, region: { x: 300, y: 128, width: 552, height: 456 } },
      { id: 'reels', name: 'Runtime reels', kind: 'reels' as const },
      { id: 'bg', name: 'Background', kind: 'background' as const, region: { x: 0, y: 0, width: 1152, height: 672 } },
    ],
  };
  const initDoc = BuiltScene.parse({
    schemaVersion: 1,
    state: 'built',
    projectId: project.projectId,
    sceneId: project.sceneId,
    revisionId: initRevId,
    layouts: {
      landscape: {
        size: { width: 1152, height: 672 },
        safeArea: { x: 0, y: 0, width: 1152, height: 672 },
        placements: {
          frame: { position: { x: 576, y: 336 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, visible: true },
          reels: { position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, visible: true },
          bg: { position: { x: 576, y: 336 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, visible: true },
        },
      },
    },
    grid: { columns: 5, rows: 3, opening: { x: 330, y: 158, width: 492, height: 396 }, symbols: Array<string>(15).fill('sun') },
    hierarchy: {
      roots: ['frame', 'reels', 'bg'],
      elements: [
        { id: 'frame', kind: 'frame', name: 'Frame', assetId: frameId, variantId: frameId },
        { id: 'reels', kind: 'reels', name: 'Runtime reels' },
        { id: 'bg', kind: 'background', name: 'Background', assetId: bgId, variantId: bgId },
      ],
    },
    variants: [
      { id: frameId, assetId: frameId, sourceId: conceptId, pivot: { x: 576, y: 336 }, crop: { source: { width: 1152, height: 672 }, output: { width: 1152, height: 672 }, region: { x: 0, y: 0, width: 1152, height: 672 } } },
      { id: bgId, assetId: bgId, sourceId: conceptId, pivot: { x: 576, y: 336 }, crop: { source: { width: 1152, height: 672 }, output: { width: 1152, height: 672 }, region: { x: 0, y: 0, width: 1152, height: 672 } } },
    ],
  });
  db.write(tx => initialize(tx, { ownerId, projectId: project.projectId }, approval, {
    type: 'InitializeScene',
    commandId: 'init-1',
    approvalId: 'app-1',
    planRevision: 1,
    document: initDoc,
  }, 'prompt-1'));
  const initScene = BuiltScene.parse(db.read(tx => openScene(tx, { ownerId, projectId: project.projectId })).scene);

  const app = await createApi({ db, origin: ORIGIN, key: randomBytes(32), artworkRoot, wholeGame: true });
  t.after(async () => { await app.close(); });
  const session = await signIn(app, 'artist', 'secret123');

  const plan = GamePlan.parse({
    placeAndMood: 'Harbor at dusk',
    title: 'RealWorkerHarbor',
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

  const jobRes = await app.inject({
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
  assert.equal(jobRes.statusCode, 201, jobRes.body);

  // Synthetic 1152x672 symbol sheet with 6 distinct 200x200 opaque tiles on transparent ground
  const sheetRgba = new Uint8Array(1152 * 672 * 4);
  for (let i = 0; i < 6; i++) {
    const ox = 80 + (i % 3) * 340;
    const oy = 60 + Math.floor(i / 3) * 300;
    for (let y = 0; y < 200; y++) {
      for (let x = 0; x < 200; x++) {
        const idx = ((oy + y) * 1152 + (ox + x)) * 4;
        sheetRgba[idx] = 40 + i * 35;
        sheetRgba[idx + 1] = 180 - i * 20;
        sheetRgba[idx + 2] = 90 + i * 25;
        sheetRgba[idx + 3] = 255;
      }
    }
  }
  const sheetPng = await sharp(sheetRgba, { raw: { width: 1152, height: 672, channels: 4 } }).png().toBuffer();
  const syntheticProvider = {
    available: () => Promise.resolve(true),
    run(input: { requestId: string; seed?: number | undefined; operation: unknown }) {
      return Promise.resolve(OperationResult.parse({
        provider: 'comfyui',
        model: 'flux-kontext',
        workflow: { id: 'flux-symbol-sheet', version: 'v1' },
        requestId: input.requestId,
        dimensions: { width: 1152, height: 672 },
        rgba: sheetRgba,
        layer: {
          operation: input.operation,
          ...(input.seed !== undefined && { seed: input.seed }),
          processing: 'synthetic-symbol-sheet',
          settings: {},
          original: new Uint8Array(sheetPng),
        },
      }));
    },
  };
  const handler = triesHandler(db, artworkRoot, true);
  for (let turn = 0; turn < 3; turn++) {
    const ok = await runTurn(db, syntheticProvider, handler);
    if (!ok) {
      const jobs = db.read(tx => tx.all('SELECT job FROM worker_jobs'));
      assert.fail(`runTurn returned false at turn ${turn}: ${JSON.stringify(jobs)}`);
    }
  }
  validateInventory(db);

  const stepsRes = await app.inject({
    method: 'GET',
    url: `/projects/${project.projectId}/tries`,
    headers: { cookie: session.cookie },
  });
  assert.equal(stepsRes.statusCode, 200);
  const stepParsed = z.object({
    steps: z.array(z.object({
      jobs: z.array(z.object({
        id: z.string(),
        tries: z.array(z.object({ status: z.string(), variantId: z.string().optional() })),
        details: z.record(z.string(), z.object({
          pieces: z.array(z.object({
            index: z.int(),
            finishedId: z.string(),
            shadowId: z.string(),
            dimensions: z.object({ width: z.int(), height: z.int() }),
          })),
        })),
      })),
    })),
  }).safeParse(stepsRes.json());
  assert.ok(stepParsed.success, stepsRes.body);
  const stepData = stepParsed.data;
  const jobId = stepData.steps[0]!.jobs[0]!.id;
  const firstVariantId = stepData.steps[0]!.jobs[0]!.tries[0]!.variantId!;
  const secondVariantId = stepData.steps[0]!.jobs[0]!.tries[1]!.variantId!;
  const pieces1 = stepData.steps[0]!.jobs[0]!.details[firstVariantId]!.pieces;
  const pieces2 = stepData.steps[0]!.jobs[0]!.details[secondVariantId]!.pieces;
  assert.equal(pieces1.length, 6);
  assert.equal(pieces2.length, 6);

  const { buildSceneSymbolsAndGrid } = await import('../studio/symbols/types.ts');
  const orderedIds = plan.symbols.map(s => s.id);

  // Step A: Pick 1 symbol (s1) from set 1 on the stand-in scene using actual client builder
  const onePick = new Map([
    [plan.symbols[0]!.id, {
      symbolId: plan.symbols[0]!.id,
      name: plan.symbols[0]!.name,
      jobId,
      variantId: firstVariantId,
      pieceIndex: pieces1[0]!.index,
      finishedId: pieces1[0]!.finishedId,
      shadowId: pieces1[0]!.shadowId,
      dimensions: pieces1[0]!.dimensions,
    }],
  ]);
  const oneBuilt = buildSceneSymbolsAndGrid(initScene, orderedIds, onePick);
  assert.equal(oneBuilt.symbols.length, 1);
  assert.deepEqual(
    oneBuilt.gridSymbols,
    ['s1', 'sun', 'sun', 'sun', 'sun', 'sun', 's1', 'sun', 'sun', 'sun', 'sun', 'sun', 's1', 'sun', 'sun'],
  );

  // Authoritative SetSymbols save (no separate job pick write)
  const oneApplyRes = await app.inject({
    method: 'POST',
    url: `/projects/${project.projectId}/scene/commands`,
    headers: { origin: ORIGIN, 'x-csrf-token': session.csrfToken, cookie: session.cookie },
    payload: {
      command: {
        commandId: randomUUID(),
        expectedRevision: initScene.revisionId,
        target: 'reels',
        edit: {
          type: 'SetSymbols',
          symbols: oneBuilt.symbols,
          grid: { columns: 5, rows: 3, symbols: oneBuilt.gridSymbols },
          variants: oneBuilt.variants,
        },
      },
    },
  });
  assert.equal(oneApplyRes.statusCode, 201, oneApplyRes.body);
  const oneApplied = z.object({ scene: BuiltScene, inverse: z.unknown() }).parse(oneApplyRes.json());
  validateInventory(db);

  // Step B: Pick the remaining 5 symbols (s2..s6) from set 2; verify s1 finished/shadow & grid cells stay unchanged
  const fivePicks = new Map(
    plan.symbols.slice(1).map((s, idx) => {
      const p = pieces2[idx + 1]!;
      return [s.id, {
        symbolId: s.id,
        name: s.name,
        jobId,
        variantId: secondVariantId,
        pieceIndex: p.index,
        finishedId: p.finishedId,
        shadowId: p.shadowId,
        dimensions: p.dimensions,
      }] as const;
    }),
  );
  const fiveBuilt = buildSceneSymbolsAndGrid(oneApplied.scene, orderedIds, fivePicks);
  assert.equal(fiveBuilt.symbols.length, 6);
  const s1After = fiveBuilt.symbols.find(s => s.id === 's1')!;
  assert.equal(s1After.variantId, pieces1[0]!.finishedId);
  assert.equal(s1After.shadow?.variantId, pieces1[0]!.shadowId);
  for (const id of orderedIds) {
    assert.ok(fiveBuilt.gridSymbols.includes(id), `Expected ${id} to be visible in grid`);
  }

  const applyRes = await app.inject({
    method: 'POST',
    url: `/projects/${project.projectId}/scene/commands`,
    headers: { origin: ORIGIN, 'x-csrf-token': session.csrfToken, cookie: session.cookie },
    payload: {
      command: {
        commandId: randomUUID(),
        expectedRevision: oneApplied.scene.revisionId,
        target: 'reels',
        edit: {
          type: 'SetSymbols',
          symbols: fiveBuilt.symbols,
          grid: { columns: 5, rows: 3, symbols: fiveBuilt.gridSymbols },
          variants: fiveBuilt.variants,
        },
      },
    },
  });
  assert.equal(applyRes.statusCode, 201, applyRes.body);
  const appliedRevId = z.object({ scene: z.object({ revisionId: z.string() }), inverse: z.unknown() }).parse(applyRes.json());
  validateInventory(db);

  // Stale tab with initRevId and confirmation/conflicting SetSymbols is rejected (409)
  const staleRes = await app.inject({
    method: 'POST',
    url: `/projects/${project.projectId}/scene/commands`,
    headers: { origin: ORIGIN, 'x-csrf-token': session.csrfToken, cookie: session.cookie },
    payload: {
      command: {
        commandId: randomUUID(),
        expectedRevision: initScene.revisionId,
        target: 'reels',
        edit: {
          type: 'SetSymbols',
          symbols: null,
          grid: { columns: 5, rows: 3, symbols: Array(15).fill('sun') },
        },
      },
      confirmation: 'stale-tab',
    },
  });
  assert.equal(staleRes.statusCode, 409);

  // Undo & Restore preserve recovery inventory
  const undoRes = await app.inject({
    method: 'POST',
    url: `/projects/${project.projectId}/scene/commands`,
    headers: { origin: ORIGIN, 'x-csrf-token': session.csrfToken, cookie: session.cookie },
    payload: {
      command: {
        commandId: randomUUID(),
        expectedRevision: appliedRevId.scene.revisionId,
        ...(z.record(z.string(), z.unknown()).parse(appliedRevId.inverse)),
      },
    },
  });
  assert.equal(undoRes.statusCode, 201, undoRes.body);
  const undoneRevId = z.object({ scene: z.object({ revisionId: z.string() }) }).parse(undoRes.json()).scene.revisionId;
  validateInventory(db);

  const restoreRes = await app.inject({
    method: 'POST',
    url: `/projects/${project.projectId}/scene/restore`,
    headers: { origin: ORIGIN, 'x-csrf-token': session.csrfToken, cookie: session.cookie },
    payload: {
      commandId: randomUUID(),
      expectedRevision: undoneRevId,
      revisionId: appliedRevId.scene.revisionId,
    },
  });
  assert.equal(restoreRes.statusCode, 201, restoreRes.body);
  validateInventory(db);
});

void test('Slice 21a: symbol planning preserves long concept prompts beyond 240 characters up to 8192', async t => {
  const { db, artworkRoot } = await openTestDb(t);
  const passwordHash = await hash('secret123');
  const ownerId = db.write(tx => insertAccount(tx, 'artist', passwordHash));
  const project = db.write(tx => createProject(tx, ownerId, { name: 'LongPromptProj', requestId: randomUUID() }).project);
  const conceptId = randomUUID();
  const longPrompt = `${'Harbor dock at dusk with glowing brass lanterns. '.repeat(8)}STYLE_TAIL_PAST_240: crisp cel-shaded gold edges and warm amber rim light.`;
  assert.ok(longPrompt.length > 400);

  const store = artworkStore(db, artworkRoot);
  const pngBytes = await solidPng(64, 64, [30, 50, 80, 255]);
  const stage = await store.stagePublication(project.projectId, {
    variant: {
      id: conceptId,
      assetId: conceptId,
      sourceId: conceptId,
      pivot: { x: 32, y: 32 },
      crop: { source: { width: 64, height: 64 }, output: { width: 64, height: 64 }, region: { x: 0, y: 0, width: 64, height: 64 } },
    },
    prompt: longPrompt,
    provider: 'comfyui',
    model: 'flux-dev',
    workflow: { id: 'flux-concept', version: 'v2' },
    references: [],
    derivatives: [],
    settings: {},
  }, [{ id: conceptId, bytes: pngBytes }]);
  db.write(tx => stage(tx));

  let capturedPrompt = '';
  const planSources: PlanSources = {
    subscription: {
      model: 'test-sub',
      supportsImages: false,
      enabled: true,
      installed: () => true,
      ask(data) {
        capturedPrompt = JSON.stringify(data);
        return Promise.resolve(JSON.stringify({
          style: 'Storybook',
          line: 'Bold and dark',
          form: 'A little rounded',
          material: 'Matte paint',
          light: 'Warm dusk',
        }));
      },
    },
    openrouter: {
      model: 'test-or',
      supportsImages: false,
      hasKey: () => false,
      estimatedCostUsd: 0.001,
      ask: () => Promise.resolve('{}'),
    },
  };
  const app = await createApi({ db, origin: ORIGIN, key: randomBytes(32), artworkRoot, wholeGame: true, planSources });
  t.after(async () => { await app.close(); });
  const session = await signIn(app, 'artist', 'secret123');

  const res = await app.inject({
    method: 'POST',
    url: `/projects/${project.projectId}/symbols/plan`,
    headers: { origin: ORIGIN, 'x-csrf-token': session.csrfToken, cookie: session.cookie },
    payload: {
      mode: 'look',
      conceptPrompt: 'Slot game scene',
      conceptId,
      source: 'subscription',
    },
  });
  assert.equal(res.statusCode, 200, res.body);
  assert.ok(capturedPrompt.includes('STYLE_TAIL_PAST_240'), `Expected tail in prompt: ${capturedPrompt}`);
});

void test('Slice 21a: failed-set 3a single retry runs one provider turn, cancels unused slots, passes recovery, allows repeat retry, and protects namespace', async t => {
  const { db, artworkRoot } = await openTestDb(t);
  const passwordHash = await hash('secret123');
  const ownerId = db.write(tx => insertAccount(tx, 'artist', passwordHash));
  const project = db.write(tx => createProject(tx, ownerId, { name: 'Retry3aProj', requestId: randomUUID() }).project);
  const conceptId = randomUUID();
  const conceptPng = await solidPng(1152, 672, [40, 50, 70, 255]);
  const store = artworkStore(db, artworkRoot);
  const stg = await store.stagePublication(project.projectId, {
    variant: {
      id: conceptId,
      assetId: conceptId,
      sourceId: conceptId,
      pivot: { x: 576, y: 336 },
      crop: { source: { width: 1152, height: 672 }, output: { width: 1152, height: 672 }, region: { x: 0, y: 0, width: 1152, height: 672 } },
    },
    prompt: 'Harbor at dusk',
    provider: 'comfyui',
    model: 'flux-dev',
    workflow: { id: 'flux-concept', version: 'v2' },
    references: [],
    derivatives: [],
    settings: {},
  }, [{ id: conceptId, bytes: conceptPng }]);
  db.write(tx => stg(tx));

  const app = await createApi({ db, origin: ORIGIN, key: randomBytes(32), artworkRoot, wholeGame: true });
  t.after(async () => { await app.close(); });
  const session = await signIn(app, 'artist', 'secret123');

  const plan = GamePlan.parse({
    placeAndMood: 'Harbor at dusk',
    title: 'Retry3aHarbor',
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
  const look = { style: 'Cartoon', line: 'Bold and dark', form: 'Flat', material: 'Matte paint', light: 'Warm' } as const;

  // Namespace protection on ordinary symbol-sheet
  const reservedStart = await app.inject({
    method: 'POST',
    url: `/projects/${project.projectId}/tries/symbol-sheet`,
    headers: { origin: ORIGIN, 'x-csrf-token': session.csrfToken, cookie: session.cookie },
    payload: {
      requestId: `retrySet__${randomUUID()}__1__${randomUUID()}`,
      sourceId: conceptId,
      plan,
      look,
      boardState: 'empty_reels',
      hasFigure: false,
    },
  });
  assert.notEqual(reservedStart.statusCode, 201);

  const startRes = await app.inject({
    method: 'POST',
    url: `/projects/${project.projectId}/tries/symbol-sheet`,
    headers: { origin: ORIGIN, 'x-csrf-token': session.csrfToken, cookie: session.cookie },
    payload: {
      requestId: randomUUID(),
      sourceId: conceptId,
      plan,
      look,
      boardState: 'empty_reels',
      hasFigure: false,
    },
  });
  assert.equal(startRes.statusCode, 201, startRes.body);
  const firstJobId = z.object({ id: z.string() }).parse(startRes.json()).id;

  const goodRgba = new Uint8Array(1152 * 672 * 4);
  for (let i = 0; i < 6; i++) {
    const ox = 80 + (i % 3) * 340;
    const oy = 60 + Math.floor(i / 3) * 300;
    for (let y = 0; y < 200; y++) {
      for (let x = 0; x < 200; x++) {
        const idx = ((oy + y) * 1152 + (ox + x)) * 4;
        goodRgba[idx] = 40 + i * 35;
        goodRgba[idx + 1] = 180 - i * 20;
        goodRgba[idx + 2] = 90 + i * 25;
        goodRgba[idx + 3] = 255;
      }
    }
  }
  const goodPng = await sharp(goodRgba, { raw: { width: 1152, height: 672, channels: 4 } }).png().toBuffer();
  const emptyRgba = new Uint8Array(1152 * 672 * 4);
  const emptyPng = await sharp(emptyRgba, { raw: { width: 1152, height: 672, channels: 4 } }).png().toBuffer();

  const { OperationResult } = await import('../../../libs/scenaria/contracts/index.ts');
  const { validateInventory } = await import('../hosted/recovery.ts');
  const { runTurn } = await import('../worker/runner.ts');
  const { triesHandler } = await import('../worker/tries.ts');
  const { controlJob, getJob } = await import('../../../libs/scenaria/queue/index.ts');

  let providerCalls = 0;
  let returnEmpty = false;
  let onProviderRun: (() => void) | undefined;
  const syntheticProvider = {
    available: () => Promise.resolve(true),
    run(input: { requestId: string; seed?: number | undefined; operation: unknown }) {
      providerCalls += 1;
      onProviderRun?.();
      const failNow = returnEmpty || providerCalls === 2;
      return Promise.resolve(OperationResult.parse({
        provider: 'comfyui',
        model: 'flux-kontext',
        workflow: { id: 'flux-symbol-sheet', version: 'v1' },
        requestId: input.requestId,
        dimensions: { width: 1152, height: 672 },
        rgba: failNow ? emptyRgba : goodRgba,
        layer: {
          operation: input.operation,
          ...(input.seed !== undefined && { seed: input.seed }),
          processing: 'synthetic-symbol-sheet',
          settings: {},
          original: new Uint8Array(failNow ? emptyPng : goodPng),
        },
      }));
    },
  };
  const handler = triesHandler(db, artworkRoot, true);

  // Initial 3-try job: try 1 ready, try 2 failed, try 3 ready
  for (let turn = 0; turn < 3; turn++) {
    assert.equal(await runTurn(db, syntheticProvider, handler), true);
  }
  assert.equal(providerCalls, 3);
  assert.equal(await runTurn(db, syntheticProvider, handler), false);
  validateInventory(db);

  // Namespace protection on /more
  const reservedMore = await app.inject({
    method: 'POST',
    url: `/projects/${project.projectId}/tries/${firstJobId}/more`,
    headers: { origin: ORIGIN, 'x-csrf-token': session.csrfToken, cookie: session.cookie },
    payload: { requestId: `retrySet__${firstJobId}__2__${randomUUID()}` },
  });
  assert.notEqual(reservedMore.statusCode, 201);

  // Reject retrying ready slot 1 and reject requestId containing '__'
  const readyRetryRes = await app.inject({
    method: 'POST',
    url: `/projects/${project.projectId}/tries/${firstJobId}/retry-set`,
    headers: { origin: ORIGIN, 'x-csrf-token': session.csrfToken, cookie: session.cookie },
    payload: { requestId: randomUUID(), tryIndex: 1 },
  });
  assert.notEqual(readyRetryRes.statusCode, 201);

  const badSepRetryRes = await app.inject({
    method: 'POST',
    url: `/projects/${project.projectId}/tries/${firstJobId}/retry-set`,
    headers: { origin: ORIGIN, 'x-csrf-token': session.csrfToken, cookie: session.cookie },
    payload: { requestId: 'bad__sep', tryIndex: 2 },
  });
  assert.equal(badSepRetryRes.statusCode, 400);

  // Cancelling a retry job before publication preserves ability to retry the target slot
  const retryCancelRes = await app.inject({
    method: 'POST',
    url: `/projects/${project.projectId}/tries/${firstJobId}/retry-set`,
    headers: { origin: ORIGIN, 'x-csrf-token': session.csrfToken, cookie: session.cookie },
    payload: { requestId: randomUUID(), tryIndex: 2 },
  });
  assert.equal(retryCancelRes.statusCode, 201);
  const retryCancelJobId = z.object({ id: z.string() }).parse(retryCancelRes.json()).id;
  db.write(tx => controlJob(tx, project.projectId, retryCancelJobId, { kind: 'cancel' }));

  // Retry failed slot 2: idempotency with same requestId
  const retryReq1 = randomUUID();
  const retryRes1 = await app.inject({
    method: 'POST',
    url: `/projects/${project.projectId}/tries/${firstJobId}/retry-set`,
    headers: { origin: ORIGIN, 'x-csrf-token': session.csrfToken, cookie: session.cookie },
    payload: { requestId: retryReq1, tryIndex: 2 },
  });
  assert.equal(retryRes1.statusCode, 201, retryRes1.body);
  const retryJob1Id = z.object({ id: z.string() }).parse(retryRes1.json()).id;

  const retryRes1Dup = await app.inject({
    method: 'POST',
    url: `/projects/${project.projectId}/tries/${firstJobId}/retry-set`,
    headers: { origin: ORIGIN, 'x-csrf-token': session.csrfToken, cookie: session.cookie },
    payload: { requestId: retryReq1, tryIndex: 2 },
  });
  assert.equal(retryRes1Dup.statusCode, 201);
  assert.equal(z.object({ id: z.string() }).parse(retryRes1Dup.json()).id, retryJob1Id);

  // First retry fails on turn 1 -> settles 1 try, cancels remaining 2 slots, 1 provider call only
  providerCalls = 0;
  returnEmpty = true;
  assert.equal(await runTurn(db, syntheticProvider, handler), true);
  assert.equal(await runTurn(db, syntheticProvider, handler), false);
  assert.equal(providerCalls, 1);
  const retryJob1 = db.read(tx => getJob(tx, project.projectId, retryJob1Id))!;
  assert.equal(retryJob1.state, 'cancelled');
  assert.ok(Math.abs(retryJob1.progress - 1 / 3) < 1e-9);
  validateInventory(db);

  // Repeat retry on the failed retry job with a pause race inside provider.run ->
  // still cancels unused 2 slots (not paused), 1 provider turn only
  const retryReq2 = randomUUID();
  const retryRes2 = await app.inject({
    method: 'POST',
    url: `/projects/${project.projectId}/tries/${retryJob1Id}/retry-set`,
    headers: { origin: ORIGIN, 'x-csrf-token': session.csrfToken, cookie: session.cookie },
    payload: { requestId: retryReq2, tryIndex: 1 },
  });
  assert.equal(retryRes2.statusCode, 201, retryRes2.body);
  const retryJob2Id = z.object({ id: z.string() }).parse(retryRes2.json()).id;

  providerCalls = 0;
  returnEmpty = false;
  onProviderRun = () => {
    db.write(tx => controlJob(tx, project.projectId, retryJob2Id, { kind: 'pause' }));
  };
  assert.equal(await runTurn(db, syntheticProvider, handler), true);
  onProviderRun = undefined;
  assert.equal(await runTurn(db, syntheticProvider, handler), false);
  assert.equal(providerCalls, 1);
  const retryJob2 = db.read(tx => getJob(tx, project.projectId, retryJob2Id))!;
  assert.equal(retryJob2.state, 'cancelled');
  assert.ok(Math.abs(retryJob2.progress - 1 / 3) < 1e-9);
  validateInventory(db);

  // Stale retry of EITHER ancestor (retryJob1Id:1 OR superseded firstJobId:2) with a new requestId is rejected,
  // while identical replays of retryReq2 and retryReq1 still succeed idempotently
  const staleRetryRes = await app.inject({
    method: 'POST',
    url: `/projects/${project.projectId}/tries/${retryJob1Id}/retry-set`,
    headers: { origin: ORIGIN, 'x-csrf-token': session.csrfToken, cookie: session.cookie },
    payload: { requestId: randomUUID(), tryIndex: 1 },
  });
  assert.notEqual(staleRetryRes.statusCode, 201);

  const staleAncestorRes = await app.inject({
    method: 'POST',
    url: `/projects/${project.projectId}/tries/${firstJobId}/retry-set`,
    headers: { origin: ORIGIN, 'x-csrf-token': session.csrfToken, cookie: session.cookie },
    payload: { requestId: randomUUID(), tryIndex: 2 },
  });
  assert.notEqual(staleAncestorRes.statusCode, 201);

  const replayRetryRes2 = await app.inject({
    method: 'POST',
    url: `/projects/${project.projectId}/tries/${retryJob1Id}/retry-set`,
    headers: { origin: ORIGIN, 'x-csrf-token': session.csrfToken, cookie: session.cookie },
    payload: { requestId: retryReq2, tryIndex: 1 },
  });
  assert.equal(replayRetryRes2.statusCode, 201);
  assert.equal(z.object({ id: z.string() }).parse(replayRetryRes2.json()).id, retryJob2Id);

  const replayRetryRes1 = await app.inject({
    method: 'POST',
    url: `/projects/${project.projectId}/tries/${firstJobId}/retry-set`,
    headers: { origin: ORIGIN, 'x-csrf-token': session.csrfToken, cookie: session.cookie },
    payload: { requestId: retryReq1, tryIndex: 2 },
  });
  assert.equal(replayRetryRes1.statusCode, 201);
  assert.equal(z.object({ id: z.string() }).parse(replayRetryRes1.json()).id, retryJob1Id);

  // Ordinary /more still runs all 3 tries
  const moreRes = await app.inject({
    method: 'POST',
    url: `/projects/${project.projectId}/tries/${firstJobId}/more`,
    headers: { origin: ORIGIN, 'x-csrf-token': session.csrfToken, cookie: session.cookie },
    payload: { requestId: randomUUID() },
  });
  assert.equal(moreRes.statusCode, 201, moreRes.body);
  const moreJobId = z.object({ id: z.string() }).parse(moreRes.json()).id;
  providerCalls = 0;
  for (let turn = 0; turn < 3; turn++) {
    assert.equal(await runTurn(db, syntheticProvider, handler), true);
  }
  assert.equal(await runTurn(db, syntheticProvider, handler), false);
  assert.equal(providerCalls, 3);
  const moreJob = db.read(tx => getJob(tx, project.projectId, moreJobId))!;
  assert.equal(moreJob.state, 'completed');
  assert.equal(moreJob.progress, 1);
  validateInventory(db);
});

void test('Slice 21a: second tab starting more tries blocks stale SetSymbols apply until settled while preserving undo, unrelated edits, and idempotent replay', async t => {
  const { db, artworkRoot } = await openTestDb(t);
  const passwordHash = await hash('secret123');
  const ownerId = db.write(tx => insertAccount(tx, 'artist', passwordHash));
  const project = db.write(tx => createProject(tx, ownerId, { name: 'TwoTabProj', requestId: randomUUID() }).project);
  const conceptId = randomUUID();
  const bgId = randomUUID();
  const frameId = randomUUID();
  const maskId = randomUUID();
  const basePng = await solidPng(1152, 672, [40, 50, 70, 255]);
  const maskPng = await solidPng(1152, 672, [255, 255, 255, 255]);

  const store = artworkStore(db, artworkRoot);
  for (const [id, bytes, wf, asset] of [
    [conceptId, basePng, 'flux-concept', conceptId],
    [bgId, basePng, 'flux-split', bgId],
    [frameId, basePng, 'flux-split', frameId],
    [maskId, maskPng, 'flux-split', 'reel-mask'],
  ] as const) {
    const stg = await store.stagePublication(project.projectId, {
      variant: {
        id,
        assetId: asset,
        sourceId: conceptId,
        pivot: { x: 576, y: 336 },
        crop: { source: { width: 1152, height: 672 }, output: { width: 1152, height: 672 }, region: { x: 0, y: 0, width: 1152, height: 672 } },
      },
      prompt: 'Harbor at dusk',
      provider: 'comfyui',
      model: 'flux-dev',
      workflow: { id: wf, version: 'v2' },
      references: [],
      derivatives: [],
      settings: {},
    }, [{ id, bytes }]);
    db.write(tx => stg(tx));
  }

  const { BuiltScene, OperationResult } = await import('../../../libs/scenaria/contracts/index.ts');
  const { initialize, openScene } = await import('../../../libs/scenaria/revisions/index.ts');
  const { runTurn } = await import('../worker/runner.ts');
  const { triesHandler } = await import('../worker/tries.ts');

  const initRevId = randomUUID();
  const approval = {
    projectId: project.projectId,
    sceneId: project.sceneId,
    approvalId: 'app-1',
    planRevision: 1,
    conceptId,
    source: { width: 1152, height: 672 },
    grid: { columns: 5, rows: 3, opening: { x: 330, y: 158, width: 492, height: 396 }, symbols: Array<'sun'>(15).fill('sun') },
    roots: ['frame', 'reels', 'bg'],
    elements: [
      { id: 'frame', name: 'Frame', kind: 'frame' as const, region: { x: 300, y: 128, width: 552, height: 456 } },
      { id: 'reels', name: 'Runtime reels', kind: 'reels' as const },
      { id: 'bg', name: 'Background', kind: 'background' as const, region: { x: 0, y: 0, width: 1152, height: 672 } },
    ],
  };
  const initDoc = BuiltScene.parse({
    schemaVersion: 1,
    state: 'built',
    projectId: project.projectId,
    sceneId: project.sceneId,
    revisionId: initRevId,
    layouts: {
      landscape: {
        size: { width: 1152, height: 672 },
        safeArea: { x: 0, y: 0, width: 1152, height: 672 },
        placements: {
          frame: { position: { x: 576, y: 336 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, visible: true },
          reels: { position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, visible: true },
          bg: { position: { x: 576, y: 336 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, visible: true },
        },
      },
    },
    grid: { columns: 5, rows: 3, opening: { x: 330, y: 158, width: 492, height: 396 }, symbols: Array<string>(15).fill('sun') },
    hierarchy: {
      roots: ['frame', 'reels', 'bg'],
      elements: [
        { id: 'frame', kind: 'frame', name: 'Frame', assetId: frameId, variantId: frameId },
        { id: 'reels', kind: 'reels', name: 'Runtime reels' },
        { id: 'bg', kind: 'background', name: 'Background', assetId: bgId, variantId: bgId },
      ],
    },
    variants: [
      { id: frameId, assetId: frameId, sourceId: conceptId, pivot: { x: 576, y: 336 }, crop: { source: { width: 1152, height: 672 }, output: { width: 1152, height: 672 }, region: { x: 0, y: 0, width: 1152, height: 672 } } },
      { id: bgId, assetId: bgId, sourceId: conceptId, pivot: { x: 576, y: 336 }, crop: { source: { width: 1152, height: 672 }, output: { width: 1152, height: 672 }, region: { x: 0, y: 0, width: 1152, height: 672 } } },
    ],
  });
  db.write(tx => initialize(tx, { ownerId, projectId: project.projectId }, approval, {
    type: 'InitializeScene',
    commandId: 'init-1',
    approvalId: 'app-1',
    planRevision: 1,
    document: initDoc,
  }, 'prompt-1'));
  const initScene = BuiltScene.parse(db.read(tx => openScene(tx, { ownerId, projectId: project.projectId })).scene);

  const app = await createApi({ db, origin: ORIGIN, key: randomBytes(32), artworkRoot, wholeGame: true });
  t.after(async () => { await app.close(); });
  const session = await signIn(app, 'artist', 'secret123');

  const plan = GamePlan.parse({
    placeAndMood: 'Harbor at dusk',
    title: 'TwoTabHarbor',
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
  const startRes = await app.inject({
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
  assert.equal(startRes.statusCode, 201);
  const firstJobId = z.object({ id: z.string() }).parse(startRes.json()).id;

  const sheetRgba = new Uint8Array(1152 * 672 * 4);
  for (let i = 0; i < 6; i++) {
    const ox = 80 + (i % 3) * 340;
    const oy = 60 + Math.floor(i / 3) * 300;
    for (let y = 0; y < 200; y++) {
      for (let x = 0; x < 200; x++) {
        const idx = ((oy + y) * 1152 + (ox + x)) * 4;
        sheetRgba[idx] = 40 + i * 35;
        sheetRgba[idx + 1] = 180 - i * 20;
        sheetRgba[idx + 2] = 90 + i * 25;
        sheetRgba[idx + 3] = 255;
      }
    }
  }
  const sheetPng = await sharp(sheetRgba, { raw: { width: 1152, height: 672, channels: 4 } }).png().toBuffer();
  const syntheticProvider = {
    available: () => Promise.resolve(true),
    run(input: { requestId: string; seed?: number | undefined; operation: unknown }) {
      return Promise.resolve(OperationResult.parse({
        provider: 'comfyui',
        model: 'flux-kontext',
        workflow: { id: 'flux-symbol-sheet', version: 'v1' },
        requestId: input.requestId,
        dimensions: { width: 1152, height: 672 },
        rgba: sheetRgba,
        layer: {
          operation: input.operation,
          ...(input.seed !== undefined && { seed: input.seed }),
          processing: 'synthetic-symbol-sheet',
          settings: {},
          original: new Uint8Array(sheetPng),
        },
      }));
    },
  };
  const handler = triesHandler(db, artworkRoot, true);
  for (let turn = 0; turn < 3; turn++) {
    assert.equal(await runTurn(db, syntheticProvider, handler), true);
  }

  const triesRes = await app.inject({
    method: 'GET',
    url: `/projects/${project.projectId}/tries`,
    headers: { cookie: session.cookie },
  });
  const triesData = z.object({
    steps: z.array(z.object({
      jobs: z.array(z.object({
        id: z.string(),
        tries: z.array(z.object({ variantId: z.string().optional() })),
        details: z.record(z.string(), z.object({
          pieces: z.array(z.object({
            index: z.int(),
            finishedId: z.string(),
            shadowId: z.string(),
            dimensions: z.object({ width: z.int(), height: z.int() }),
          })),
        })),
      })),
    })),
  }).parse(triesRes.json());
  const pieces1 = triesData.steps[0]!.jobs[0]!.details[triesData.steps[0]!.jobs[0]!.tries[0]!.variantId!]!.pieces;
  const { buildSceneSymbolsAndGrid } = await import('../studio/symbols/types.ts');
  const firstBuilt = buildSceneSymbolsAndGrid(initScene, ['s1'], new Map([['s1', {
    symbolId: 's1',
    name: 'Lantern',
    jobId: firstJobId,
    variantId: triesData.steps[0]!.jobs[0]!.tries[0]!.variantId!,
    pieceIndex: pieces1[0]!.index,
    finishedId: pieces1[0]!.finishedId,
    shadowId: pieces1[0]!.shadowId,
    dimensions: pieces1[0]!.dimensions,
  }]]));

  const firstCmdId = randomUUID();
  const apply1Res = await app.inject({
    method: 'POST',
    url: `/projects/${project.projectId}/scene/commands`,
    headers: { origin: ORIGIN, 'x-csrf-token': session.csrfToken, cookie: session.cookie },
    payload: {
      command: {
        commandId: firstCmdId,
        expectedRevision: initScene.revisionId,
        target: 'reels',
        edit: {
          type: 'SetSymbols',
          symbols: firstBuilt.symbols,
          grid: { columns: 5, rows: 3, symbols: firstBuilt.gridSymbols },
          variants: firstBuilt.variants,
        },
      },
    },
  });
  assert.equal(apply1Res.statusCode, 201);
  const revAfterApply1 = z.object({ scene: BuiltScene }).parse(apply1Res.json()).scene;

  // Second tab starts /more (unchanged scene revision!)
  const moreRes = await app.inject({
    method: 'POST',
    url: `/projects/${project.projectId}/tries/${firstJobId}/more`,
    headers: { origin: ORIGIN, 'x-csrf-token': session.csrfToken, cookie: session.cookie },
    payload: { requestId: randomUUID() },
  });
  assert.equal(moreRes.statusCode, 201);

  // Stale tab sends SetSymbols -> rejected 409, scene unchanged
  const sixBuilt = buildSceneSymbolsAndGrid(revAfterApply1, plan.symbols.map(s => s.id), new Map(
    plan.symbols.map((s, i) => [s.id, {
      symbolId: s.id,
      name: s.name,
      jobId: firstJobId,
      variantId: triesData.steps[0]!.jobs[0]!.tries[0]!.variantId!,
      pieceIndex: pieces1[i]!.index,
      finishedId: pieces1[i]!.finishedId,
      shadowId: pieces1[i]!.shadowId,
      dimensions: pieces1[i]!.dimensions,
    }]),
  ));
  const blockedRes = await app.inject({
    method: 'POST',
    url: `/projects/${project.projectId}/scene/commands`,
    headers: { origin: ORIGIN, 'x-csrf-token': session.csrfToken, cookie: session.cookie },
    payload: {
      command: {
        commandId: randomUUID(),
        expectedRevision: revAfterApply1.revisionId,
        target: 'reels',
        edit: {
          type: 'SetSymbols',
          symbols: sixBuilt.symbols,
          grid: { columns: 5, rows: 3, symbols: sixBuilt.gridSymbols },
          variants: sixBuilt.variants,
        },
      },
    },
  });
  assert.equal(blockedRes.statusCode, 409);
  const currentAfterBlock = BuiltScene.parse(db.read(tx => openScene(tx, { ownerId, projectId: project.projectId })).scene);
  assert.equal(currentAfterBlock.revisionId, revAfterApply1.revisionId);

  // Idempotent replay of firstCmdId and unrelated MoveElement still succeed while painting
  const replayRes = await app.inject({
    method: 'POST',
    url: `/projects/${project.projectId}/scene/commands`,
    headers: { origin: ORIGIN, 'x-csrf-token': session.csrfToken, cookie: session.cookie },
    payload: {
      command: {
        commandId: firstCmdId,
        expectedRevision: initScene.revisionId,
        target: 'reels',
        edit: {
          type: 'SetSymbols',
          symbols: firstBuilt.symbols,
          grid: { columns: 5, rows: 3, symbols: firstBuilt.gridSymbols },
          variants: firstBuilt.variants,
        },
      },
    },
  });
  assert.equal(replayRes.statusCode, 201);

  const unrelatedRes = await app.inject({
    method: 'POST',
    url: `/projects/${project.projectId}/scene/commands`,
    headers: { origin: ORIGIN, 'x-csrf-token': session.csrfToken, cookie: session.cookie },
    payload: {
      command: {
        commandId: randomUUID(),
        expectedRevision: revAfterApply1.revisionId,
        target: 'frame',
        edit: { type: 'MoveElement', position: { x: 580, y: 340 } },
      },
    },
  });
  assert.equal(unrelatedRes.statusCode, 201);
  const revAfterMove = z.object({ scene: BuiltScene }).parse(unrelatedRes.json()).scene;

  // Once the 3 turns settle, SetSymbols succeeds
  for (let turn = 0; turn < 3; turn++) {
    assert.equal(await runTurn(db, syntheticProvider, handler), true);
  }
  const settledApplyRes = await app.inject({
    method: 'POST',
    url: `/projects/${project.projectId}/scene/commands`,
    headers: { origin: ORIGIN, 'x-csrf-token': session.csrfToken, cookie: session.cookie },
    payload: {
      command: {
        commandId: randomUUID(),
        expectedRevision: revAfterMove.revisionId,
        target: 'reels',
        edit: {
          type: 'SetSymbols',
          symbols: sixBuilt.symbols,
          grid: { columns: 5, rows: 3, symbols: sixBuilt.gridSymbols },
          variants: sixBuilt.variants,
        },
      },
    },
  });
  assert.equal(settledApplyRes.statusCode, 201, settledApplyRes.body);

  // Real SceneController rejects 409 unsettled_step terminally (not offline/retrying)
  const { SceneController } = await import('../studio/scene/controller.ts');
  const { revisions } = await import('../studio/scene/revisions.ts');
  let commandPosts = 0;
  let stepSettled = false;
  const api = revisions((path, body) => {
    if (path === '/commands' && body) {
      commandPosts += 1;
      if (!stepSettled) {
        return Promise.resolve(new Response(JSON.stringify({
          code: 'unsettled_step',
          message: 'Finish or stop symbol painting before applying symbols to the scene.',
        }), { status: 409, headers: { 'content-type': 'application/json' } }));
      }
    }
    return Promise.resolve(new Response(JSON.stringify({ scene: revAfterMove }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }));
  });
  const controller = new SceneController(revAfterMove, {
    ownerId,
    current: () => ownerId,
    api,
    subscribe: () => () => {},
  }, () => false);
  const disconnect = controller.connect();
  t.after(disconnect);
  assert.equal(await controller.whenReadyAt(revAfterMove.revisionId, new AbortController().signal), true);
  const rejectedResult = await controller.applyReviewed(revAfterMove.revisionId, {
    target: 'reels',
    edit: {
      type: 'SetSymbols',
      symbols: sixBuilt.symbols,
      grid: { columns: 5, rows: 3, symbols: sixBuilt.gridSymbols },
      variants: sixBuilt.variants,
    },
  });
  assert.equal(rejectedResult, false, `error=${controller.error} ready=${controller.ready}`);
  assert.equal(controller.offline, false);
  assert.equal(controller.dirty, false);
  assert.ok(controller.error.includes('Finish or stop symbol painting'));
  assert.equal(commandPosts, 1);

  // After painting settles, controller.retry() must NOT automatically reapply
  stepSettled = true;
  controller.retry();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(commandPosts, 1);
});

void test('Slice 21a: blocked no-entry retry takes slot ownership and blocks stale ancestor replacement', async t => {
  const { db, artworkRoot } = await openTestDb(t);
  const passwordHash = await hash('secret123');
  const ownerId = db.write(tx => insertAccount(tx, 'artist', passwordHash));
  const project = db.write(tx => createProject(tx, ownerId, { name: 'BlockedAncestorProj', requestId: randomUUID() }).project);
  const conceptId = randomUUID();
  const conceptPng = await solidPng(1152, 672, [40, 50, 70, 255]);
  const stg = await artworkStore(db, artworkRoot).stagePublication(project.projectId, {
    variant: {
      id: conceptId,
      assetId: conceptId,
      sourceId: conceptId,
      pivot: { x: 576, y: 336 },
      crop: { source: { width: 1152, height: 672 }, output: { width: 1152, height: 672 }, region: { x: 0, y: 0, width: 1152, height: 672 } },
    },
    prompt: 'Harbor',
    provider: 'comfyui',
    model: 'flux-dev',
    workflow: { id: 'flux-concept', version: 'v2' },
    references: [],
    derivatives: [],
    settings: {},
  }, [{ id: conceptId, bytes: conceptPng }]);
  db.write(tx => stg(tx));

  const app = await createApi({ db, origin: ORIGIN, key: randomBytes(32), artworkRoot, wholeGame: true });
  t.after(async () => { await app.close(); });
  const session = await signIn(app, 'artist', 'secret123');
  const plan = GamePlan.parse({
    placeAndMood: 'Harbor',
    title: 'BlockedHarbor',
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
  const startRes = await app.inject({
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
  assert.equal(startRes.statusCode, 201);
  const firstJobId = z.object({ id: z.string() }).parse(startRes.json()).id;

  // Mark slot 2 of firstJobId as failed
  db.write(tx => {
    tx.run(
      "UPDATE worker_jobs SET job = json_set(job, '$.state', 'completed', '$.progress', 1, '$.checkpoint', json(?)) WHERE id = ?",
      JSON.stringify({
        tries: [
          { index: 1, status: 'ready', variantId: conceptId, seed: 1, measures: {} },
          { index: 2, status: 'failed', seed: 2, reason: 'Empty' },
          { index: 3, status: 'ready', variantId: conceptId, seed: 3, measures: {} },
        ],
      }),
      firstJobId,
    );
  });

  // Start retry of slot 2, then simulate a blocked no-entry retry
  const retry1Res = await app.inject({
    method: 'POST',
    url: `/projects/${project.projectId}/tries/${firstJobId}/retry-set`,
    headers: { origin: ORIGIN, 'x-csrf-token': session.csrfToken, cookie: session.cookie },
    payload: { requestId: randomUUID(), tryIndex: 2 },
  });
  assert.equal(retry1Res.statusCode, 201);
  const blockedRetryId = z.object({ id: z.string() }).parse(retry1Res.json()).id;
  db.write(tx => {
    tx.run(
      "UPDATE worker_jobs SET job = json_set(job, '$.state', 'blocked') WHERE id = ?",
      blockedRetryId,
    );
  });

  // While blockedRetryId is settled (BEFORE starting its child), stale retry of original firstJobId:2 -> 409
  const staleBeforeChild = await app.inject({
    method: 'POST',
    url: `/projects/${project.projectId}/tries/${firstJobId}/retry-set`,
    headers: { origin: ORIGIN, 'x-csrf-token': session.csrfToken, cookie: session.cookie },
    payload: { requestId: randomUUID(), tryIndex: 2 },
  });
  assert.equal(staleBeforeChild.statusCode, 409);

  // Invalid indices 2/3 on settled blocked single-set retry return 409 without enqueueing
  const beforeInvalidCount = z.object({ n: z.number() }).parse(
    db.read(tx => tx.get('SELECT COUNT(*) AS n FROM worker_jobs WHERE project = ?', project.projectId)),
  );
  for (const badIndex of [2, 3]) {
    const badRes = await app.inject({
      method: 'POST',
      url: `/projects/${project.projectId}/tries/${blockedRetryId}/retry-set`,
      headers: { origin: ORIGIN, 'x-csrf-token': session.csrfToken, cookie: session.cookie },
      payload: { requestId: randomUUID(), tryIndex: badIndex },
    });
    assert.equal(badRes.statusCode, 409);
  }
  const afterInvalidCount = z.object({ n: z.number() }).parse(
    db.read(tx => tx.get('SELECT COUNT(*) AS n FROM worker_jobs WHERE project = ?', project.projectId)),
  );
  assert.equal(afterInvalidCount.n, beforeInvalidCount.n);

  // Also cover failed no-entry state: rejects stale ancestor (409) before starting child, and rejects indices 2/3 (409)
  db.write(tx => {
    tx.run("UPDATE worker_jobs SET job = json_set(job, '$.state', 'failed') WHERE id = ?", blockedRetryId);
  });
  const staleWhileFailed = await app.inject({
    method: 'POST',
    url: `/projects/${project.projectId}/tries/${firstJobId}/retry-set`,
    headers: { origin: ORIGIN, 'x-csrf-token': session.csrfToken, cookie: session.cookie },
    payload: { requestId: randomUUID(), tryIndex: 2 },
  });
  assert.equal(staleWhileFailed.statusCode, 409);
  for (const badIndex of [2, 3]) {
    const badRes = await app.inject({
      method: 'POST',
      url: `/projects/${project.projectId}/tries/${blockedRetryId}/retry-set`,
      headers: { origin: ORIGIN, 'x-csrf-token': session.csrfToken, cookie: session.cookie },
      payload: { requestId: randomUUID(), tryIndex: badIndex },
    });
    assert.equal(badRes.statusCode, 409);
  }
  const afterFailedInvalidCount = z.object({ n: z.number() }).parse(
    db.read(tx => tx.get('SELECT COUNT(*) AS n FROM worker_jobs WHERE project = ?', project.projectId)),
  );
  assert.equal(afterFailedInvalidCount.n, beforeInvalidCount.n);

  // Retry the failed/blocked no-entry child directly with tryIndex 1 -> succeeds
  const retryBlockedRes = await app.inject({
    method: 'POST',
    url: `/projects/${project.projectId}/tries/${blockedRetryId}/retry-set`,
    headers: { origin: ORIGIN, 'x-csrf-token': session.csrfToken, cookie: session.cookie },
    payload: { requestId: randomUUID(), tryIndex: 1 },
  });
  assert.equal(retryBlockedRes.statusCode, 201, retryBlockedRes.body);
});
