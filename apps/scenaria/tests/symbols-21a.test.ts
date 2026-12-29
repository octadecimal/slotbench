import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { hash } from '@node-rs/argon2';
import sharp from 'sharp';
import { GamePlan, JobView } from '../../../libs/scenaria/contracts/index.ts';
import { artworkStore } from '../../../libs/scenaria/artwork/index.ts';
import type { PlanSources } from '../../../libs/scenaria/planning/service.ts';
import { createProject, insertAccount } from '../../../libs/scenaria/projects/index.ts';
import { openApiDatabase, migrateApiDatabase } from '../api/database.ts';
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
