import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { hash } from '@node-rs/argon2';
import { openDatabase, type Snapshot, type Transaction } from '../../../libs/scenaria/persistence/src/index.ts';
import { createProject, insertAccount } from '../../../libs/scenaria/projects/index.ts';
import { initialize } from '../../../libs/scenaria/revisions/index.ts';
import { seedArtwork } from './revision-fixture.ts';
import 'tsx/esm';
import { bodyOf, SessionToken, ConflictBody, SceneBody, ConfirmationBody, SceneSnapshot } from './response.ts';
import { BuiltScene } from '../../../libs/scenaria/contracts/index.ts';
import { z } from 'zod';

const { createApi } = await import('../api/http.ts');

async function checkSceneAccess(t: TestContext, wholeGame: boolean) {
  const dir = mkdtempSync(join(tmpdir(), 'revision-api-'));
  const db = openDatabase(join(dir, 'test.sqlite'));
  const origin = 'http://127.0.0.1:4180';
  const app = await createApi({ db, origin, key: randomBytes(32), wholeGame, artworkRoot: join(dir, 'art') });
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
  const url = '/projects/' + projectId + '/scene';
  async function login(username: string) {
    const guest = await app.inject('/session');
    function headers(response: typeof guest) {
      return { origin, cookie: String(response.headers['set-cookie']).split(';')[0]!,
        'x-csrf-token': String(bodyOf(response, SessionToken).csrfToken) };
    }
    const response = await app.inject({ method: 'POST', url: '/session', headers: headers(guest),
      payload: { username, password } });
    assert.equal(response.statusCode, 200);
    return headers(response);
  }
  const artist = await login('artist');
  const stranger = await login('stranger');
  assert.equal((await app.inject(url)).statusCode, 401);
  assert.deepEqual((await app.inject({ url, headers: artist })).json(),
    { scene: { projectId, sceneId, state: 'unbuilt' }, cursor: 0 });
  for (const path of ['', '/history', '/history/unknown']) {
    assert.equal((await app.inject({ url: url + path, headers: stranger })).statusCode, 404);
  }
  const { plan, command } = await seedArtwork(db, dir, projectId, sceneId);
  const first = db.write(tx => initialize(tx, { ownerId, projectId }, plan, command, 'build')).scene;
  const post = (path: string, payload: object, headers = artist) =>
    app.inject({ method: 'POST', url: url + path, payload, headers });
  const expectedRevision = first.revisionId;
  const name = { commandId: 'name', name: 'Garden', expectedRevision };
  const edit = { commandId: 'lock', expectedRevision, target: 'left', edit: { type: 'SetLock', lock: 'all' } };
  const second = db.write(tx => createProject(tx, ownerId, { name: 'Forest', requestId: 'forest' }).project);
  const foreign = await seedArtwork(db, dir, second.projectId, second.sceneId, 'forest-left');
  const forest = db.write(tx => initialize(tx, { ownerId, projectId: second.projectId },
    foreign.plan, foreign.command, 'forest')).scene;
  const select = { type: 'SelectVariant', variantId: foreign.alternate.id };
  const choose = { ...edit, commandId: 'foreign', edit: select };
  const unknown = await post('/commands', { command: choose });
  assert.equal(unknown.statusCode, 409);
  assert.deepEqual(bodyOf(unknown, ConflictBody).saved, first);
  const payload = { command: { ...choose, edit: { ...select, variant: foreign.alternate } } };
  assert.equal((await post('/commands', payload)).statusCode, 404);
  const { read, write } = db;
  const reads: string[] = [];
  const tracked = (tx: Snapshot): Snapshot => ({
    ...tx,
    get(sql, ...values) {
      reads.push(sql);
      return tx.get(sql, ...values);
    },
  });
  const trackReads = t.mock.method(db, 'read', <T>(work: (tx: Snapshot) => T) => read(tx => work(tracked(tx))));
  const trackWrites = t.mock.method(db, 'write', <T>(work: (tx: Transaction) => T) =>
    write(tx => work({ ...tx, ...tracked(tx) })));
  const look = { command: { ...edit, target: 'bg', edit: { type: 'SetLook',
    look: { id: 'bonus', name: 'Bonus', pictures: { left: foreign.alternate.id } },
    variants: [foreign.alternate, first.variants[0]] } } };
  const windows = { command: { ...edit, target: 'reels', edit: { type: 'SetReelWindows', maskId: 'plate-1' } } };
  for (const body of [payload, look, windows]) {
    const denied = await post('/commands', body, stranger);
    const missing = await app.inject({ method: 'POST', url: '/projects/missing/scene/commands', payload: body, headers: stranger });
    assert.equal(denied.statusCode, 404);
    assert.equal(missing.statusCode, 404);
    assert.equal(denied.body, missing.body);
  }
  assert.ok(reads.every(sql => !/\b(refinements|scene_revisions|artwork_files)\b/i.test(sql)));
  // The owner's synthetic color plate reaches mask validation only when enabled.
  assert.equal((await post('/commands', windows)).statusCode, wholeGame ? 400 : 403);
  assert.equal(reads.some(sql => /\bartwork_files\b/i.test(sql)), wholeGame);
  trackReads.mock.restore();
  trackWrites.mock.restore();
  assert.equal((await app.inject({ url: url + '/history/' + forest.revisionId, headers: artist })).statusCode, 404);
  assert.equal((await post('/restore', { commandId: 'foreign', expectedRevision,
    revisionId: forest.revisionId })).statusCode, 404);
  assert.deepEqual((await app.inject({ url, headers: artist })).json(), { scene: first, cursor: 1 });
  assert.equal((await post('/commands', { command: edit, actor: 'director' })).statusCode, 400);
  assert.equal((await post('/commands', { command: edit, ownerId }, stranger)).statusCode, 400);
  assert.equal((await post('/commands', { command: edit }, stranger)).statusCode, 404);
  assert.equal((await post('/history', name, stranger)).statusCode, 404);
  assert.equal((await post('/history', name, { ...artist, origin: 'https://elsewhere.example' })).statusCode, 403);
  assert.equal(bodyOf(await post('/history', name), z.object({ name: z.string() })).name, 'Garden');
  const lock = await post('/commands', { command: edit });
  assert.equal(lock.statusCode, 201);
  const revisionId = bodyOf(lock, SceneBody).scene.revisionId;
  const moved = { ...edit, expectedRevision: revisionId, commandId: 'move',
    edit: { type: 'MoveElement', position: { x: 20, y: 40 } } };
  const blocked = await post('/commands', { command: moved });
  assert.equal(blocked.statusCode, 409);
  const confirmation = bodyOf(blocked, ConfirmationBody).confirmation;
  assert.ok(confirmation);
  const applied = await post('/commands', { command: moved, confirmation });
  assert.equal(applied.statusCode, 201);
  assert.deepEqual((await post('/commands', { command: moved, confirmation })).json(), applied.json());
  assert.equal(bodyOf(applied, SceneBody).inverse?.target, 'left');
  const stale = await post('/commands', { command: { ...moved, commandId: 'late' } });
  assert.equal(stale.statusCode, 409);
  assert.deepEqual(bodyOf(stale, ConflictBody).saved, bodyOf(applied, SceneBody).scene);
  const compare = url + '/history/' + expectedRevision;
  assert.equal((await app.inject({ url: compare, headers: stranger })).statusCode, 404);
  const review = bodyOf(await app.inject({ url: compare, headers: artist }), z.object({ current: BuiltScene, target: BuiltScene, changes: z.unknown() }));
  assert.deepEqual(review.target, first);
  const request = { commandId: 'return', revisionId: expectedRevision,
    expectedRevision: review.current.revisionId };
  assert.equal((await post('/restore', request, stranger)).statusCode, 404);
  assert.equal(bodyOf(await post('/restore', request), ConfirmationBody).code, 'locked');
  const unlock = await post('/commands', { command: { ...edit, commandId: 'unlock',
    expectedRevision: request.expectedRevision, edit: { type: 'SetLock', lock: null } } });
  assert.equal(bodyOf(await post('/restore', request), ConfirmationBody).code, 'conflict');
  const restored = await post('/restore', { ...request, expectedRevision: bodyOf(unlock, SceneBody).scene.revisionId });
  assert.equal(restored.statusCode, 201);
  const reopened = bodyOf(await app.inject({ url, headers: artist }), SceneSnapshot);
  assert.deepEqual(reopened.scene, { ...first, revisionId: bodyOf(restored, SceneBody).scene.revisionId });
  const list = await app.inject({ url: url + '/history', headers: artist });
  assert.equal(bodyOf(list, z.array(z.object({ kind: z.string() })))[0]?.kind, 'restore');
  assert.equal((await app.inject({ method: 'DELETE', url: '/session', headers: artist })).statusCode, 204);
  assert.equal((await app.inject({ url: compare, headers: artist })).statusCode, 401);
  const writes = t.mock.method(db, 'write');
  for (const path of ['/commands', '/restore', '/history']) {
    assert.equal((await post(path, {})).statusCode, 401);
  }
  assert.equal(writes.mock.callCount(), 0);
}

for (const wholeGame of [false, true]) {
  void test(`the session owner alone can read the scene, edit and access history (wholeGame=${wholeGame})`,
    t => checkSceneAccess(t, wholeGame));
}
