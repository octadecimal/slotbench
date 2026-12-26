import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { fork, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { SceneIdentity } from '../../../libs/scenaria/contracts/index.ts';
import { createProject, credentials, listProjects } from '../../../libs/scenaria/projects/index.ts';
import { appMigrations } from '../../../libs/scenaria/migrations/index.ts';
import 'tsx/esm';

// Only the Nest adapter needs decorator compilation during source tests.
const { createApi } = await import('../api/http.ts');
const origin = 'https://studio.example';
const password = 'synthetic only fixture';
const command = { name: 'Moon Garden', requestId: 'first' };

function temporaryDatabase(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'scenaria-accounts-'));
  const path = join(dir, 'projects.sqlite');
  const db = openDatabase(path);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { db, path };
}

function provision(path: string, name: string, input = password) {
  return spawnSync(process.execPath, ['api/provision.ts', path, name], {
    input: input + '\n', encoding: 'utf8',
  });
}

async function withStartupWriter(path: string, run: () => Promise<void> | void) {
  const writer = fork(new URL('./queue-startup-writer.ts', import.meta.url), [path], { execArgv: [] });
  const exit = once(writer, 'exit');
  try {
    await once(writer, 'message', { signal: AbortSignal.timeout(10000) });
    await run();
  } finally {
    assert.deepEqual(await exit, [0, null]);
  }
}

test('API startup retries migration on a current database held by a four-second writer', async t => {
  const { db, path } = temporaryDatabase(t);
  db.migrate(appMigrations);
  const migrations = t.mock.method(db, 'migrate');
  await withStartupWriter(path, async () => {
    const app = await createApi({ db, origin, key: randomBytes(32) });
    try {
      assert.ok(migrations.mock.callCount() >= 2);
      assert.equal((await app.inject('/session')).statusCode, 200);
    } finally {
      await app.close();
    }
  });
});

test('API startup bounds extended BUSY retries and propagates other failures immediately', async t => {
  const { db } = temporaryDatabase(t);
  for (const [errcode, expected] of [[261, 4], [6, 1]] as const) {
    const failure = Object.assign(new Error('SQLite startup error'), { errcode });
    let attempts = 0;
    const broken = { ...db, migrate() {
      assert.ok(++attempts <= expected);
      throw failure;
    } };
    await assert.rejects(createApi({ db: broken, origin, key: randomBytes(32) }), error => error === failure);
    assert.equal(attempts, expected);
  }
});

for (const stage of ['first WAL conversion', 'migration']) {
  test('CLI startup waits for a competing writer during ' + stage, async t => {
    const { path } = temporaryDatabase(t);
    // Start with the default journal for the first conversion. The fixture
    // has already enabled WAL on the other file.
    const target = stage === 'migration' ? path : path + '.new';
    await withStartupWriter(target, () => {
      const result = provision(target, 'Ada');
      assert.equal(result.status, 0, result.stderr);
    });
    const check = new DatabaseSync(target, { readOnly: true });
    try {
      assert.equal(check.prepare('PRAGMA journal_mode').get()?.journal_mode, 'wal');
      assert.deepEqual(check.prepare('SELECT username FROM accounts').all().map(r => r.username), ['ada']);
    } finally {
      check.close();
    }
  });
}

test('CLI provisions independent accounts without replacing an existing password', t => {
  const { db, path } = temporaryDatabase(t);
  assert.notEqual(provision(path, 'Ada', 'test').status, 0);
  for (const name of ['Ada', 'Bo']) assert.equal(provision(path, name).status, 0);
  const duplicate = provision(path, 'ada', 'different synthetic password');
  assert.notEqual(duplicate.status, 0);
  assert.doesNotMatch(duplicate.stdout + duplicate.stderr, /password|synthetic/);
  const rows = db.read(tx => tx.all('SELECT password_hash FROM accounts'));
  assert.equal(rows.length, 2);
  assert.match(String(rows[0]?.password_hash), /^\$argon2id\$/);
  assert.notEqual(rows[0]?.password_hash, rows[1]?.password_hash);
  const ada = db.read(tx => credentials(tx, 'ada'));
  assert.ok(ada);
  assert.equal(db.read(tx => credentials(tx, '  AdA  '))?.id, ada.id);
});

test('creation joins the caller transaction and persists a replay after reopening', t => {
  const { db, path } = temporaryDatabase(t);
  const result = provision(path, 'Ada');
  assert.equal(result.status, 0);
  const owner = result.stdout.trim().split(' ').at(-1)!;
  db.migrate(appMigrations);
  assert.throws(() => db.write(tx => {
    createProject(tx, owner, command);
    throw new Error('later write failed');
  }), /later write failed/);
  assert.deepEqual(db.read(tx => listProjects(tx, owner)), []);
  const first = db.write(tx => createProject(tx, owner, command));
  assert.equal(first.created, true);
  const other = openDatabase(path);
  try {
    other.migrate(appMigrations);
    assert.deepEqual(other.write(tx => createProject(tx, owner, command)),
      { created: false, project: first.project });
  } finally {
    other.close();
  }
});

async function fixture(t: TestContext) {
  const { db, path } = temporaryDatabase(t);
  const app = await createApi({ db, origin, key: randomBytes(32) });
  t.after(() => app.close());
  const guest = await app.inject('/session');
  assert.equal(guest.statusCode, 200);
  assert.equal(guest.json().account, null);
  assert.equal(provision(path, 'Ada').status, 0);
  assert.equal(provision(path, 'Bo').status, 0);

  function sessionHeaders(response: typeof guest) {
    const cookie = response.headers['set-cookie'];
    assert.equal(typeof cookie, 'string');
    return { origin, cookie: String(cookie).split(';')[0]!, 'x-csrf-token': String(response.json().csrfToken) };
  }
  const anonymous = sessionHeaders(guest);
  async function login(username: string, previous = anonymous) {
    const response = await app.inject({
      method: 'POST', url: '/session', headers: previous, payload: { username, password },
    });
    assert.equal(response.statusCode, 200);
    assert.doesNotMatch(response.body, /password|argon2/);
    const headers = sessionHeaders(response);
    assert.notEqual(headers.cookie, previous.cookie);
    assert.notEqual(headers['x-csrf-token'], previous['x-csrf-token']);
    return { headers, response };
  }
  return { db, path, app, login, anonymous, sessionHeaders };
}

test('creates exactly one scene per request per owner and hides guessed projects', async t => {
  const { app, login } = await fixture(t);
  const ada = (await login('ada')).headers;
  const bo = (await login('bo')).headers;
  const create = (headers: typeof ada, payload = command) =>
    app.inject({ method: 'POST', url: '/projects', headers, payload });
  const first = await create(ada);
  assert.equal(first.statusCode, 201);
  const { projectId, sceneId } = SceneIdentity.parse({
    projectId: first.json().projectId, sceneId: first.json().sceneId,
  });
  assert.notEqual(projectId, sceneId);
  assert.deepEqual((await create(ada)).json(), first.json());
  assert.equal((await create(ada, { ...command, name: 'Changed' })).statusCode, 409);
  const second = await create(ada, { name: 'Forest', requestId: 'two' });
  assert.notEqual(second.json().sceneId, sceneId);
  const list = (headers: typeof ada) => app.inject({ url: '/projects', headers });
  assert.deepEqual((await list(ada)).json(), [second.json(), first.json()]);
  assert.deepEqual((await list(bo)).json(), []);
  const url = '/projects/' + projectId;
  assert.deepEqual((await app.inject({ url, headers: ada })).json(), first.json());
  const hidden = await app.inject({ url, headers: bo });
  assert.equal(hidden.statusCode, 404);
  assert.equal(hidden.body, (await app.inject({ url: '/projects/absent', headers: bo })).body);
  assert.notEqual((await create(bo)).json().projectId, projectId);
  const forged = await app.inject({
    method: 'POST', url: '/projects', headers: bo, payload: { ...command, ownerId: 'ada' },
  });
  assert.equal(forged.statusCode, 400);
  assert.equal((await app.inject('/projects')).statusCode, 401);
  assert.equal((await app.inject('/files/example')).statusCode, 404);
  assert.equal((await app.inject({ method: 'POST', url: '/register', headers: bo })).statusCode, 404);
});

test('rejects forged writes, invalidates logout immediately and enforces server expiry', async t => {
  const { db, app, login, anonymous } = await fixture(t);
  const forged = { ...anonymous, origin: 'https://foreign.example' };
  assert.equal((await app.inject({
    method: 'POST', url: '/session', headers: forged, payload: { username: 'ada', password },
  })).statusCode, 403);
  const { response, headers } = await login('ada');
  assert.deepEqual((await app.inject({ url: '/session', headers })).json(), response.json());
  assert.equal((await app.inject({
    url: '/projects', headers: { cookie: headers.cookie.replace('=', '=x') },
  })).statusCode, 401);
  for (const flag of [/HttpOnly/, /Secure/, /SameSite=Strict/, /Max-Age=\d+/]) {
    assert.match(String(response.headers['set-cookie']), flag);
  }
  const read = () => app.inject({ url: '/projects', headers });
  assert.equal((await read()).headers['cache-control'], 'no-store');
  for (const patch of [
    { origin: '' }, { origin: forged.origin }, { 'x-csrf-token': anonymous['x-csrf-token'] },
    { 'x-csrf-token': 'é' + headers['x-csrf-token'].slice(1) },
  ]) {
    const result = await app.inject({
      method: 'POST', url: '/projects', headers: { ...headers, ...patch }, payload: command,
    });
    assert.equal(result.statusCode, 403);
  }
  assert.equal((await app.inject({ method: 'DELETE', url: '/session', headers: { ...headers, 'x-csrf-token': '' } })).statusCode, 403);
  assert.deepEqual((await read()).json(), []);
  assert.equal((await app.inject({ method: 'DELETE', url: '/session', headers })).statusCode, 204);
  assert.equal((await read()).statusCode, 401);
  const next = await login('ada');
  db.write(tx => tx.run('UPDATE sessions SET expires_at = 0'));
  assert.equal((await app.inject({ url: '/projects', headers: next.headers })).statusCode, 401);
});

test('a guest cannot make project creation compete for the writer lock', async t => {
  const { app, anonymous, path } = await fixture(t);
  const writer = new DatabaseSync(path);
  try {
    writer.exec('BEGIN IMMEDIATE');
    const response = await app.inject({
      method: 'POST', url: '/projects', headers: anonymous, payload: command,
    });
    assert.equal(response.statusCode, 401);
  } finally {
    writer.close();
  }
});

test('repeated logout leaves the old session unauthorized without taking the writer lock', async t => {
  const { app, login, path } = await fixture(t);
  const { headers } = await login('ada');
  const logout = () => app.inject({ method: 'DELETE', url: '/session', headers });
  assert.equal((await logout()).statusCode, 204);
  const writer = new DatabaseSync(path);
  try {
    writer.exec('BEGIN IMMEDIATE');
    const response = await logout();
    assert.equal(response.statusCode, 204);
    assert.equal((await app.inject({ url: '/projects', headers })).statusCode, 401);
  } finally {
    writer.close();
  }
});

test('a delayed logout cannot clear cookies from a newer sign-in', async t => {
  const { app, db, login, anonymous } = await fixture(t);
  for (const state of ['live', 'revoked', 'expired', 'guest']) {
    await t.test(state, async () => {
      const headers = { ...anonymous };
      if (state !== 'guest') {
        const { headers: ada } = await login('ada');
        headers.cookie += '; ' + ada.cookie;
        headers['x-csrf-token'] = ada['x-csrf-token'];
      }
      const logout = () => app.inject({ method: 'DELETE', url: '/session', headers });
      if (state === 'revoked') assert.equal((await logout()).statusCode, 204);
      if (state === 'expired') db.write(tx => tx.run('UPDATE sessions SET expires_at = 0'));

      const delayed = await logout();
      assert.equal(delayed.statusCode, 204);
      assert.equal((await app.inject({ url: '/projects', headers })).statusCode, 401);
      const newer = await login('bo', headers);
      // A browser applies Set-Cookie on arrival, even after another tab signed in.
      assert.equal(delayed.headers['set-cookie'], undefined);
      const current = await app.inject({ url: '/session', headers: newer.headers });
      assert.deepEqual(current.json(), newer.response.json());
    });
  }
});

test('a late anonymous session response cannot replace a newer sign-in or authorize its writes', async t => {
  const { app, login, anonymous, sessionHeaders } = await fixture(t);
  const { headers: first } = await login('ada');
  const { headers: second, response } = await login('bo', first);
  const late = await app.inject({ url: '/session', headers: first });
  assert.equal(late.json().account, null);
  const recovered = sessionHeaders(late);
  for (const guest of [recovered, anonymous]) {
    // Apply the late Set-Cookie to a browser that already received the second sign-in.
    assert.notEqual(guest.cookie.split('=')[0], second.cookie.split('=')[0]);
    const cookie = second.cookie + '; ' + guest.cookie;
    const current = await app.inject({ url: '/session', headers: { cookie } });
    assert.deepEqual(current.json(), response.json());
    const submit = (csrf: string) => app.inject({
      method: 'POST', url: '/projects', headers: { origin, cookie, 'x-csrf-token': csrf }, payload: command,
    });
    assert.equal((await submit(guest['x-csrf-token'])).statusCode, 403);
    assert.equal((await submit(second['x-csrf-token'])).statusCode, 201);
  }
});

test('guest, logged-out and expired sessions cannot open or submit projects, even invalid ones', async t => {
  const { app, anonymous, db, login } = await fixture(t);
  const { headers: loggedOut } = await login('ada');
  const project = await app.inject({
    method: 'POST', url: '/projects', headers: loggedOut, payload: command,
  });
  assert.equal(project.statusCode, 201);
  const url = '/projects/' + project.json().projectId;
  assert.equal((await app.inject({ method: 'DELETE', url: '/session', headers: loggedOut })).statusCode, 204);
  const { headers: expired } = await login('ada');
  db.write(tx => tx.run('UPDATE sessions SET expires_at = 0'));
  for (const headers of [anonymous, loggedOut, expired]) {
    assert.equal((await app.inject({ url, headers })).statusCode, 401);
    for (const payload of [{ ...command, requestId: 'new' }, {}]) {
      const denied = await app.inject({ method: 'POST', url: '/projects', headers, payload });
      assert.equal(denied.statusCode, 401);
    }
  }
});

test('signing in again revokes the old cookie and stale sessions get fresh anonymous credentials', async t => {
  const { app, db, login, sessionHeaders } = await fixture(t);
  const { headers: revoked } = await login('  AdA ');
  const { headers: active } = await login('bo', revoked);
  assert.equal((await app.inject({ url: '/projects', headers: revoked })).statusCode, 401);
  assert.equal((await app.inject({ url: '/session', headers: active })).json().account.username, 'bo');
  db.write(tx => tx.run('UPDATE sessions SET expires_at = 0'));
  for (const headers of [revoked, active]) {
    const guest = await app.inject({ url: '/session', headers });
    assert.equal(guest.json().account, null);
    assert.notEqual(guest.json().csrfToken, headers['x-csrf-token']);
    const fresh = sessionHeaders(guest);
    assert.notEqual(fresh.cookie, headers.cookie);
    assert.deepEqual((await app.inject({ url: '/session', headers: fresh })).json(), guest.json());
    const cookie = headers.cookie + '; ' + fresh.cookie;
    assert.deepEqual((await app.inject({ url: '/session', headers: { cookie } })).json(), guest.json());
    const stale = await app.inject({
      method: 'POST', url: '/session', headers: { ...headers, cookie },
      payload: { username: 'ada', password },
    });
    assert.equal(stale.statusCode, 403);
    await login('ada', { ...fresh, cookie });
  }
});

test('invalid sign-ins hide membership and count equivalent usernames together', async t => {
  const { app, anonymous } = await fixture(t);
  const attempt = (username: string) => app.inject({
    method: 'POST', url: '/session', headers: anonymous, payload: { username, password: 'wrong' },
  });
  const denied = await attempt('ada');
  assert.equal(denied.statusCode, 401);
  assert.equal((await attempt('absent')).body, denied.body);
  for (let i = 0; i < 5; i++) assert.equal((await attempt(' ADA ')).statusCode, 401);
  assert.equal((await attempt('ada')).statusCode, 429);
});

test('the sign-in peer limit ignores untrusted forwarded addresses across distinct names', async t => {
  const { app, anonymous } = await fixture(t);
  const attempt = (n: number, remoteAddress: string) => app.inject({
    method: 'POST', url: '/session', remoteAddress,
    headers: { ...anonymous, 'x-forwarded-for': '192.0.2.' + n },
    payload: { username: 'unknown' + n, password: 'wrong' },
  });
  for (let i = 1; i <= 30; i++) assert.equal((await attempt(i, '198.51.100.1')).statusCode, 401);
  assert.equal((await attempt(31, '198.51.100.1')).statusCode, 429);
  assert.equal((await attempt(31, '198.51.100.2')).statusCode, 401);
});

test('old scenerra session cookies are treated as signed out', async t => {
  const { app, login, anonymous } = await fixture(t);
  const { headers } = await login('ada');
  assert.match(anonymous.cookie, /^__Host-scenaria-guest=/);
  assert.match(headers.cookie, /^__Host-scenaria=/);
  const oldSessionCookie = headers.cookie.replace(/^__Host-scenaria=/, '__Host-scenerra=');
  const oldGuestCookie = anonymous.cookie.replace(/^__Host-scenaria-guest=/, '__Host-scenerra-guest=');
  const session = await app.inject({ url: '/session', headers: { cookie: oldSessionCookie } });
  assert.equal(session.statusCode, 200);
  assert.equal(session.json().account, null);
  assert.equal((await app.inject({ url: '/projects', headers: { cookie: oldSessionCookie } })).statusCode, 401);
  const forgedWithOldGuest = await app.inject({
    method: 'POST', url: '/session',
    headers: { origin, cookie: oldGuestCookie, 'x-csrf-token': anonymous['x-csrf-token'] },
    payload: { username: 'ada', password },
  });
  assert.equal(forgedWithOldGuest.statusCode, 403);
});
