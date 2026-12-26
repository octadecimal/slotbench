import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { hash } from '@node-rs/argon2';
import { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { createProject, insertAccount } from '../../../libs/scenaria/projects/index.ts';
import { initialize } from '../../../libs/scenaria/revisions/index.ts';
import { seedArtwork } from './revision-fixture.ts';
import 'tsx/esm';

const { createApi } = await import('../api/http.ts');

test('the session owner alone can read the scene, edit and access history', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'revision-api-'));
  const db = openDatabase(join(dir, 'test.sqlite'));
  const origin = 'https://studio.example';
  const app = await createApi({ db, origin, key: randomBytes(32) });
  t.after(async () => {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const password = 'synthetic only';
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
        'x-csrf-token': String(response.json().csrfToken) };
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
  assert.deepEqual(unknown.json().saved, first);
  const supplied = await post('/commands', { command: { ...choose, edit: { ...select, variant: foreign.alternate } } });
  assert.equal(supplied.statusCode, 404);
  assert.equal((await app.inject({ url: url + '/history/' + forest.revisionId, headers: artist })).statusCode, 404);
  assert.equal((await post('/restore', { commandId: 'foreign', expectedRevision,
    revisionId: forest.revisionId })).statusCode, 404);
  assert.deepEqual((await app.inject({ url, headers: artist })).json(), { scene: first, cursor: 1 });
  assert.equal((await post('/commands', { command: edit, actor: 'director' })).statusCode, 400);
  assert.equal((await post('/commands', { command: edit, ownerId }, stranger)).statusCode, 400);
  assert.equal((await post('/commands', { command: edit }, stranger)).statusCode, 404);
  assert.equal((await post('/history', name, stranger)).statusCode, 404);
  assert.equal((await post('/history', name, { ...artist, origin: 'https://elsewhere.example' })).statusCode, 403);
  assert.equal((await post('/history', name)).json().name, 'Garden');
  const lock = await post('/commands', { command: edit });
  assert.equal(lock.statusCode, 201);
  const revisionId = lock.json().scene.revisionId as string;
  const moved = { ...edit, expectedRevision: revisionId, commandId: 'move',
    edit: { type: 'MoveElement', position: { x: 20, y: 40 } } };
  const blocked = await post('/commands', { command: moved });
  assert.equal(blocked.statusCode, 409);
  const confirmation = blocked.json().confirmation as string;
  const applied = await post('/commands', { command: moved, confirmation });
  assert.equal(applied.statusCode, 201);
  assert.deepEqual((await post('/commands', { command: moved, confirmation })).json(), applied.json());
  assert.equal(applied.json().inverse.target, 'left');
  const stale = await post('/commands', { command: { ...moved, commandId: 'late' } });
  assert.equal(stale.statusCode, 409);
  assert.deepEqual(stale.json().saved, applied.json().scene);
  const compare = url + '/history/' + expectedRevision;
  assert.equal((await app.inject({ url: compare, headers: stranger })).statusCode, 404);
  const review = (await app.inject({ url: compare, headers: artist })).json();
  assert.deepEqual(review.target, first);
  const request = { commandId: 'return', revisionId: expectedRevision,
    expectedRevision: review.current.revisionId as string };
  assert.equal((await post('/restore', request, stranger)).statusCode, 404);
  assert.equal((await post('/restore', request)).json().code, 'locked');
  const unlock = await post('/commands', { command: { ...edit, commandId: 'unlock',
    expectedRevision: request.expectedRevision, edit: { type: 'SetLock', lock: null } } });
  assert.equal((await post('/restore', request)).json().code, 'conflict');
  const restored = await post('/restore', { ...request, expectedRevision: unlock.json().scene.revisionId });
  assert.equal(restored.statusCode, 201);
  const reopened = (await app.inject({ url, headers: artist })).json();
  assert.deepEqual(reopened.scene, { ...first, revisionId: restored.json().scene.revisionId });
  const list = await app.inject({ url: url + '/history', headers: artist });
  assert.equal(list.json()[0].kind, 'restore');
  assert.equal((await app.inject({ method: 'DELETE', url: '/session', headers: artist })).statusCode, 204);
  assert.equal((await app.inject({ url: compare, headers: artist })).statusCode, 401);
  const writes = t.mock.method(db, 'write');
  for (const path of ['/commands', '/restore', '/history']) {
    assert.equal((await post(path, {})).statusCode, 401);
  }
  assert.equal(writes.mock.callCount(), 0);
});
