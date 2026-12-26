import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { hash } from '@node-rs/argon2';
import { ConceptState, JobSnapshot, StartedConcept } from '../../../libs/scenaria/contracts/index.ts';
import { appMigrations } from '../../../libs/scenaria/migrations/index.ts';
import { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { insertAccount } from '../../../libs/scenaria/projects/index.ts';
import { journeyWire } from './journey-wire.ts';

const suffixes = ['ORIGIN', 'SESSION_KEY', 'DEV_GENERATION_USER', 'DATABASE', 'ARTWORK_ROOT', 'COMFY_ORIGIN'];
const entries = { api: 'api/server.ts', worker: 'worker/server.ts', dev: 'hosted/dev/server.ts' };
type Entry = keyof typeof entries;
type Settings = Record<string, string>;

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'scenaria-settings-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

const sessionKey = randomBytes(32).toString('hex');
const settings = (root: string): Settings => ({
  SCENARIA_ORIGIN: 'https://fixture.example', SCENARIA_SESSION_KEY: sessionKey,
  SCENARIA_DATABASE: join(root, 'app.sqlite'), SCENARIA_COMFY_ORIGIN: 'http://127.0.0.1:1',
});

function launch(t: TestContext, entry: Entry, env: Settings) {
  // Only the settings under test reach the child, whatever this shell has set.
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^SCEN(ERRA|ARIA)_/i.test(name)));
  const child: ChildProcess = spawn(process.execPath, ['--import', 'tsx', entries[entry]], {
    env: { ...inherited, ...env }, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true,
  });
  let output = '';
  child.stderr!.setEncoding('utf8').on('data', (chunk: string) => { output += chunk; });
  const closed = once(child, 'close');
  const stop = async () => { child.kill(); await closed; };
  t.after(stop);
  return { stop, output: () => output, async exit() {
    // A server that started instead of refusing would otherwise never exit.
    const timer = setTimeout(() => child.kill(), 20_000);
    const [code] = await closed;
    clearTimeout(timer);
    return { code: code as number | null, output };
  } };
}

async function refused(t: TestContext, entry: Entry, env: Settings) {
  const { code, output } = await launch(t, entry, env).exit();
  assert.equal(code, 1, entry + ' should refuse to start: ' + output);
  assert.ok(!output.includes(sessionKey), 'the session key stays out of the output');
  return output;
}

function contents(root: string): string[] {
  return readdirSync(root, { recursive: true, withFileTypes: true }).map(file => {
    const path = join(file.parentPath, file.name);
    return path.slice(root.length) + (file.isFile() ? ' ' + createHash('sha256').update(readFileSync(path)).digest('hex') : '');
  }).sort();
}

for (const entry of Object.keys(entries) as Entry[]) {
  test(entry + ' refuses every retired setting before touching storage', async t => {
    const root = fixture(t);
    await Promise.all(suffixes.map(async (suffix, i) => {
      // An empty value is still present, so it is refused like any other.
      const value = i % 2 ? '' : join(root, 'stale');
      const output = await refused(t, entry, { ...settings(root), ['SCENERRA_' + suffix]: value });
      assert.match(output, new RegExp('Remove the retired settings SCENERRA_' + suffix));
    }));
    assert.deepEqual(contents(root), []);
  });

  test(entry + ' refuses a setup that has only the retired names', async t => {
    const root = fixture(t);
    const old = Object.fromEntries(Object.entries(settings(root))
      .map(([name, value]) => [name.replace('SCENARIA_', 'SCENERRA_'), value]));
    assert.match(await refused(t, entry, old), /Remove the retired settings SCENERRA_ORIGIN/);
    assert.deepEqual(contents(root), []);
  });
}

for (const entry of ['api', 'worker'] as const) {
  test(entry + ' with a stale artwork root leaves existing data alone, even beside the new name', async t => {
    const root = fixture(t);
    const env = settings(root);
    const db = openDatabase(env.SCENARIA_DATABASE!);
    db.migrate(appMigrations);
    db.close();
    mkdirSync(join(root, 'art'));
    writeFileSync(join(root, 'art', 'kept'), 'synthetic artwork');
    const before = contents(root);
    const output = await refused(t, entry, { ...env, SCENARIA_ARTWORK_ROOT: join(root, 'art'),
      SCENERRA_ARTWORK_ROOT: join(root, 'old-art') });
    assert.match(output, /Remove the retired settings SCENERRA_ARTWORK_ROOT/);
    assert.deepEqual(contents(root), before);
  });
}

test('each server still requires its settings under the new names', async t => {
  const root = fixture(t);
  const required = { api: ['DATABASE', 'ORIGIN', 'SESSION_KEY'], worker: ['DATABASE', 'COMFY_ORIGIN'],
    dev: ['ORIGIN', 'SESSION_KEY'] };
  for (const entry of Object.keys(required) as Entry[]) {
    for (const suffix of required[entry]) {
      const env = settings(root);
      delete env['SCENARIA_' + suffix];
      assert.match(await refused(t, entry, env), new RegExp('Set [^\\n]*SCENARIA_' + suffix));
    }
  }
  // Valid new settings get the dev server as far as its systemd listener check.
  assert.match(await refused(t, 'dev', settings(root)), /Expected one systemd listener/);
  assert.deepEqual(contents(root), []);
});

async function freePort() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as { port: number };
  server.close();
  await once(server, 'close');
  return port;
}

async function until<T>(read: () => Promise<T | undefined>, what: () => string) {
  for (const deadline = Date.now() + 30_000; Date.now() < deadline; await delay(100)) {
    const value = await read();
    if (value !== undefined) return value;
  }
  throw new Error('Timed out: ' + what());
}

test('API and worker start on the new names alone and share the default artwork directory', async t => {
  const root = fixture(t);
  await using wire = await journeyWire();
  const port = await freePort();
  const env: Settings = { ...settings(root), SCENARIA_COMFY_ORIGIN: wire.origin, PORT: String(port) };
  const db = openDatabase(env.SCENARIA_DATABASE!);
  try {
    db.migrate(appMigrations);
    const password = await hash('test');
    db.write(tx => insertAccount(tx, 'artist', password));
  } finally {
    db.close();
  }
  const api = launch(t, 'api', env);
  const worker = launch(t, 'worker', env);
  try {
    const local = 'http://127.0.0.1:' + port;
    await until(async () => (await fetch(local + '/session').catch(() => undefined))?.ok || undefined, api.output);
    let csrf = '', cookie = '';
    async function request(path: string, payload?: object) {
      const response = await fetch(local + path, { headers: { cookie, origin: env.SCENARIA_ORIGIN!,
        'x-csrf-token': csrf, ...(payload ? { 'content-type': 'application/json' } : {}) },
        ...(payload ? { method: 'POST', body: JSON.stringify(payload) } : {}) });
      assert.ok(response.ok, path + ' returned ' + response.status);
      if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie')!.split(';')[0]!;
      return response;
    }
    const session = async (payload?: object) => {
      csrf = ((await (await request('/session', payload)).json()) as { csrfToken: string }).csrfToken;
    };
    await session();
    await session({ username: 'artist', password: 'test' });
    const { project } = StartedConcept.parse(await (await request('/concepts', {
      requestId: 'settings', payload: { kind: 'concept', prompt: 'A garden at sunset',
        dimensions: { width: 320, height: 192 }, references: [] },
    })).json());
    const base = '/projects/' + project.projectId;
    await until(async () => JobSnapshot.parse(await (await request(base + '/jobs')).json()).jobs
      .find(job => job.state === 'completed'), worker.output);
    const plan = ConceptState.parse(await (await request(base + '/concepts')).json()).directions[0]?.plan;
    assert.ok(plan, 'the worker published a concept');
    assert.equal((await request(base + '/files/' + plan.conceptId)).headers.get('content-type'), 'image/png');
    assert.ok(existsSync(env.SCENARIA_DATABASE + '.artwork'));
  } finally {
    await Promise.all([worker.stop(), api.stop()]);
  }
});

test('the dev worker names the same artwork directory that the dev API fixes', () => {
  const dev = 'hosted/dev';
  const unit = readdirSync(dev).find(file => file.endsWith('-dev-worker.service'))!;
  const [, artworkRoot] = /artworkRoot: '([^']+)'/.exec(readFileSync(join(dev, 'server.ts'), 'utf8')) ?? [];
  assert.ok(artworkRoot);
  const lines = readFileSync(join(dev, unit), 'utf8').split(/\r?\n/);
  assert.ok(lines.includes('Environment=SCENARIA_ARTWORK_ROOT=' + artworkRoot));
});
