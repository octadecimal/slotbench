import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { hash } from '@node-rs/argon2';
import { publishDirection } from '../../../libs/scenaria/concepts/index.ts';
import { BuiltScene, ConceptApproval, ConceptState, JobSnapshot, JobView, StartedConcept } from '../../../libs/scenaria/contracts/index.ts';
import { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { insertAccount } from '../../../libs/scenaria/projects/index.ts';
import { claimNext, getJob, settle } from '../../../libs/scenaria/queue/index.ts';
import { creativeWorker } from '../worker/creative.ts';
import { runTurn } from '../worker/runner.ts';
import { seedArtwork } from './revision-fixture.ts';
import { splitModel } from './split-model.ts';
import 'tsx/esm';
import { Session } from '../studio/home/http.ts';
import { z } from 'zod';
import { bodyOf, SessionToken, ProjectBody } from './response.ts';

const { createApi } = await import('../api/http.ts');
const origin = 'https://dev.example';
const sha = '0123456789abcdef0123456789abcdef01234567';
const html = '<script type="module" src="/assets/index-test.js"></script>';

function session(response: { headers: Record<string, unknown>; json(): { csrfToken: string } }) {
  return { origin, cookie: String(response.headers['set-cookie']).split(';')[0]!,
    'x-csrf-token': bodyOf(response, SessionToken).csrfToken };
}

function fixture(t: TestContext) {
  const privateDevRoot = mkdtempSync(join(tmpdir(), 'scenaria-dev-'));
  const db = openDatabase(join(privateDevRoot, 'db.sqlite'));
  t.after(() => {
    db.close();
    rmSync(privateDevRoot, { recursive: true, force: true });
  });
  const editor = join(privateDevRoot, 'dist/harness');
  mkdirSync(join(editor, 'assets'), { recursive: true });
  writeFileSync(join(privateDevRoot, 'REVISION'), sha + '\n');
  writeFileSync(join(editor, 'index.html'), html);
  writeFileSync(join(editor, 'assets/index-test.js'), 'export {}');
  writeFileSync(join(editor, 'assets/style-test.css'), 'body {}');
  writeFileSync(join(editor, 'assets/font-test.woff2'), 'wOF2');
  writeFileSync(join(editor, 'assets/app-Bz57_P9-.js'), 'export {}');
  writeFileSync(join(editor, 'assets/app-B9x2y5Ac.css'), 'body {}');
  writeFileSync(join(editor, 'assets/inter-latin-wght-normal-C38fXH4l.woff2'), 'wOF2');
  writeFileSync(join(editor, 'assets/index-test.js.map'), '{}');
  writeFileSync(join(editor, 'scene.html'), 'fixture');
  return { privateDevRoot, db, origin, key: randomBytes(32) };
}

void test('private dev serves only the packaged editor and reports the running release', async t => {
  const options = fixture(t);
  const app = await createApi(options);
  try {
    writeFileSync(join(options.privateDevRoot, 'REVISION'), 'a'.repeat(40));
    const health = await app.inject('/healthz');
    assert.equal(health.statusCode, 200);
    assert.deepEqual(health.json(), { sha });
    assert.equal(health.headers['cache-control'], 'no-store');
    const expectedCsp =
      "default-src 'self';base-uri 'self';font-src 'self' https: data:;form-action 'self';frame-ancestors 'self';img-src 'self' data: blob:;object-src 'none';script-src 'self' https://static.cloudflareinsights.com/beacon.min.js/;script-src-attr 'none';style-src 'self' https: 'unsafe-inline';upgrade-insecure-requests";
    for (const url of ['/', '/project/tea', '/project/tea/']) {
      const response = await app.inject(url);
      assert.equal(response.body, html);
      assert.match(String(response.headers['content-type']), /^text\/html/);
      assert.equal(response.headers['content-security-policy'], expectedCsp);
      assert.equal(response.headers['cache-control'], 'no-store');
    }
    const script = await app.inject('/assets/index-test.js');
    assert.equal(script.body, 'export {}');
    assert.equal(script.headers['cache-control'], 'no-store');
    assert.match(String(script.headers['content-type']), /javascript/);
    assert.match(String((await app.inject('/assets/style-test.css')).headers['content-type']), /^text\/css/);
    const unhashedFont = await app.inject('/assets/font-test.woff2');
    assert.equal(unhashedFont.statusCode, 200);
    assert.match(String(unhashedFont.headers['content-type']), /^font\/woff2/);
    assert.equal(unhashedFont.headers['cache-control'], 'no-store');
    for (const url of ['/assets/app-Bz57_P9-.js', '/assets/app-B9x2y5Ac.css', '/assets/inter-latin-wght-normal-C38fXH4l.woff2']) {
      const response = await app.inject(url);
      assert.equal(response.statusCode, 200);
      assert.equal(response.headers['cache-control'], 'public, max-age=31536000, immutable');
      assert.equal(response.headers['set-cookie'], undefined);
      if (url.endsWith('.woff2')) assert.match(String(response.headers['content-type']), /^font\/woff2/);
    }
    for (const url of ['/session', '/projects', '/assets/missing-aBCdEfGh.js']) {
      const response = await app.inject(url);
      assert.equal(response.headers['cache-control'], 'no-store', url);
      if (url === '/session' || url === '/projects') {
        assert.equal(response.headers['content-security-policy'], expectedCsp, url);
      }
    }
    for (const url of ['/scene.html', '/contracts', '/assets/index-test.js.map', '/REVISION',
      '/assets/..%2f..%2f..%2fREVISION', '/assets/missing.js', '/projects/tea/unknown']) {
      assert.equal((await app.inject(url)).statusCode, 404, url);
    }
    assert.equal((await app.inject('/projects')).statusCode, 401);
  } finally {
    await app.close();
  }
});

void test('private dev rejects invalid release metadata and missing editor entry points', async t => {
  const options = fixture(t);
  const revision = join(options.privateDevRoot, 'REVISION');
  writeFileSync(revision, 'invalid');
  await assert.rejects(createApi(options), /REVISION/);
  writeFileSync(revision, sha);
  rmSync(join(options.privateDevRoot, 'dist/harness/assets/index-test.js'));
  await assert.rejects(createApi(options), /editor/);
});

void test('private dev keeps sessions, projects and SSE but never queues generation', async t => {
  const options = fixture(t);
  const app = await createApi(options);
  try {
    await app.listen(0, '127.0.0.1');
    const guest = await app.inject('/session');
    assert.equal(bodyOf(guest, Session).generationDisabled, true);
    const password = await hash('test');
    options.db.write(tx => insertAccount(tx, 'ada', password));
    const login = await app.inject({ method: 'POST', url: '/session', headers: session(guest),
      payload: { username: 'ada', password: 'test' } });
    assert.equal(login.statusCode, 200);
    assert.equal(bodyOf(login, Session).generationDisabled, true);
    const headers = session(login);
    assert.equal(bodyOf(await app.inject({ url: '/session', headers }), Session).generationDisabled, true);
    const post = (url: string, payload: object) => app.inject({ method: 'POST', url, headers, payload });
    const project = await post('/projects', { name: 'Synthetic', requestId: 'new' });
    assert.equal(project.statusCode, 201);
    const base = '/projects/' + bodyOf(project, ProjectBody).projectId;
    const command = { requestId: 'garden', payload: { kind: 'concept', prompt: 'A garden',
      dimensions: { width: 1152, height: 672 }, references: [] } };
    // A malformed body should reach each allowed command's own validator.
    for (const suffix of ['/scene/commands', '/scene/history', '/scene/restore', '/candidates/apply']) {
      assert.equal((await post(base + suffix, {})).statusCode, 400, suffix);
    }
    for (const url of ['/concepts', base + '/jobs', base + '/jobs/previous/control',
      base + '/concepts/confirm', base + '/concepts/draft', base + '/concepts/edit', base + '/refinements']) {
      const response = await post(url, command);
      assert.equal(response.statusCode, 503, url);
      assert.match(bodyOf(response, z.object({ message: z.string() })).message, /Generation is disabled/);
    }
    assert.deepEqual((await app.inject({ url: '/projects', headers })).json(), [project.json()]);
    assert.deepEqual(bodyOf(await app.inject({ url: base + '/jobs', headers }), JobSnapshot).jobs, []);
    const stream = await fetch(await app.getUrl() + base + '/events', { headers, signal: AbortSignal.timeout(5000) });
    assert.equal(stream.headers.get('x-accel-buffering'), 'no');
    const reader = stream.body!.getReader();
    try {
      assert.match(new TextDecoder().decode((await reader.read()).value), /^: connected/);
    } finally {
      await reader.cancel();
    }
    assert.equal((await app.inject({ method: 'DELETE', url: '/session', headers })).statusCode, 204);
    assert.equal((await app.inject({ url: '/projects', headers })).statusCode, 401);
  } finally {
    await app.close();
  }
});

void test('private dev enables concept and build submissions only for the configured account', async t => {
  const options = fixture(t);
  const app = await createApi({ ...options, privateDevGenerationUser: ' Ada ' });
  try {
    const password = await hash('test');
    const adaId = options.db.write(tx => insertAccount(tx, 'ada', password));
    options.db.write(tx => insertAccount(tx, 'other', password));
    const guest = await app.inject('/session');
    const login = (username: string) => app.inject({ method: 'POST', url: '/session', headers: session(guest),
      payload: { username, password: 'test' } });
    const ada = await login('ada');
    const other = await login('other');
    assert.equal(bodyOf(guest, Session).generationDisabled, undefined);
    assert.equal(bodyOf(other, Session).generationDisabled, true);
    assert.equal(bodyOf(ada, Session).generationDisabled, undefined);
    const headers = session(ada);
    assert.equal(bodyOf(await app.inject({ url: '/session', headers }), Session).generationDisabled, undefined);
    assert.equal(bodyOf(await app.inject({ url: '/session', headers: session(other) }), Session).generationDisabled, true);

    const source = { width: 320, height: 192 };
    const input = { requestId: 'garden', payload: { kind: 'concept', prompt: 'A garden',
      dimensions: source, references: [] } };
    const post = (url: string, payload: object, requestHeaders = headers) =>
      app.inject({ method: 'POST', url, headers: requestHeaders, payload });
    assert.equal((await post('/concepts', input, session(guest))).statusCode, 401);
    assert.equal((await post('/concepts', input, session(other))).statusCode, 503);
    assert.equal((await post('/concepts', input, { ...headers, 'x-csrf-token': '' })).statusCode, 403);
    assert.equal((await post('/concepts', input, { ...headers, origin: 'https://elsewhere.example' })).statusCode, 403);
    assert.deepEqual((await app.inject({ url: '/projects', headers })).json(), []);
    const start = await post('/concepts', input);
    assert.equal(start.statusCode, 201);
    const { project, job } = StartedConcept.parse(start.json());
    assert.equal(job.state, 'queued');

    const base = '/projects/' + project.projectId;
    const otherProject = await post('/projects', { name: 'Other', requestId: 'other' }, session(other));
    assert.equal(otherProject.statusCode, 201);
    assert.equal((await post('/projects/' + bodyOf(otherProject, ProjectBody).projectId + '/jobs', input)).statusCode, 404);
    assert.equal((await post(base + '/comparisons', {})).statusCode, 503);

    const { plan } = await seedArtwork(options.db, options.privateDevRoot, project.projectId, project.sceneId);
    const conceptId = 'plate-1';
    options.db.write(tx => {
      const claim = claimNext(tx, Date.now())!;
      assert.equal(claim.id, job.id);
      publishDirection(tx, { plan: { ...plan, conceptId }, jobId: job.id, references: [], uncertain: [] });
      settle(tx, claim, { kind: 'advance', progress: 1, checkpoint: null }, {
        canPublish: () => true, publish: () => undefined,
      }, Date.now());
    });
    const approve = await post(base + '/concepts/confirm', {
      requestId: 'build', conceptId, planRevision: plan.planRevision, source: plan.source,
    });
    assert.equal(approve.statusCode, 201);
    const build = ConceptApproval.parse(approve.json()).job;
    assert.equal(build?.state, 'queued');
    const cancel = await post(base + '/jobs/' + build.id + '/control', { kind: 'cancel' });
    assert.equal(cancel.statusCode, 200);
    assert.equal(bodyOf(cancel, JobView).state, 'cancelled');

    options.db.write(tx => tx.run('UPDATE accounts SET username = ? WHERE id = ?', 'renamed', adaId));
    assert.equal(bodyOf(await app.inject({ url: '/session', headers }), Session).generationDisabled, true);
    assert.equal((await post(base + '/jobs', { ...input, requestId: 'denied' })).statusCode, 503);
  } finally {
    await app.close();
  }
});

void test('an invalid private dev generation username keeps generation paused', async t => {
  const options = fixture(t);
  const app = await createApi({ ...options, privateDevGenerationUser: 'ada,other' });
  try {
    const password = await hash('test');
    options.db.write(tx => insertAccount(tx, 'ada', password));
    const guest = await app.inject('/session');
    const login = await app.inject({ method: 'POST', url: '/session', headers: session(guest),
      payload: { username: 'ada', password: 'test' } });
    assert.equal(login.statusCode, 200);
    assert.equal(bodyOf(login, Session).generationDisabled, true);
    assert.equal((await app.inject({ method: 'POST', url: '/concepts', headers: session(login), payload: {} })).statusCode, 503);
  } finally {
    await app.close();
  }
});

void test('private dev rejects local trials even when generation has a configured account', async t => {
  const options = { ...fixture(t), privateDevGenerationUser: 'ada' };
  await assert.rejects(createApi({ ...options, localComparison: true }), /Design tests require a local API/);
  await assert.rejects(createApi({ ...options, localControl: true }), /Design tests require a local API/);
});

void test('private dev split opt-in defaults off and grants split only to the configured account', async t => {
  const options = { ...fixture(t), privateDevGenerationUser: 'ada' };
  const password = await hash('test');
  const seedAccounts = (db: ReturnType<typeof openDatabase>) => db.write(tx => {
    insertAccount(tx, 'ada', password);
    insertAccount(tx, 'other', password);
  });
  const signIn = async (app: Awaited<ReturnType<typeof createApi>>, username: string) => {
    const guest = await app.inject('/session');
    const res = await app.inject({
      method: 'POST', url: '/session', payload: { username, password: 'test' },
      headers: session(guest),
    });
    return {
      res,
      headers: session(res),
    };
  };

  // Default OFF: no splitMethods, /concepts/methods returns 404, split routes refuse.
  const offApp = await createApi(options);
  seedAccounts(options.db);
  try {
    const ada = await signIn(offApp, 'ada');
    const parsed = z.object({ splitMethods: z.boolean().optional(), localMaterialRouting: z.boolean().optional() }).loose().parse(ada.res.json());
    assert.equal(parsed.splitMethods, undefined);
    assert.equal(parsed.localMaterialRouting, undefined);
    assert.equal((await offApp.inject({ url: '/concepts/methods', headers: ada.headers })).statusCode, 404);
  } finally {
    await offApp.close();
  }

  // Opt-in ON: only ada sees splitMethods, gets unknown+checked:false, and can enqueue splits; guest and second account are refused.
  const onApp = await createApi({ ...options, artworkRoot: options.privateDevRoot, splitConcepts: true });
  try {
    const guestSession = await onApp.inject('/session');
    assert.equal(z.object({ splitMethods: z.boolean().optional() }).loose().parse(guestSession.json()).splitMethods, undefined);
    assert.equal((await onApp.inject('/concepts/methods')).statusCode, 401);

    const ada = await signIn(onApp, 'ada');
    const adaSession = z.object({ splitMethods: z.literal(true), localMaterialRouting: z.boolean().optional() }).loose().parse(ada.res.json());
    assert.equal(adaSession.splitMethods, true);
    assert.equal(adaSession.localMaterialRouting, undefined);
    const methodsRes = await onApp.inject({ url: '/concepts/methods', headers: ada.headers });
    assert.equal(methodsRes.statusCode, 200);
    assert.deepEqual(methodsRes.json(), {
      methods: [
        { method: 'combined', status: 'unknown' },
        { method: 'one-pass', status: 'unknown' },
        { method: 'step-by-step', status: 'unknown' },
      ],
      checked: false,
    });

    // Enqueue a concept, run it with the split-enabled worker, confirm with a method, build the scene,
    // and verify ada can enqueue splitAgain, edge repair, and fill repair without checkModels.
    const start = await onApp.inject({
      method: 'POST', url: '/concepts', headers: ada.headers,
      payload: { requestId: 'c1', payload: { kind: 'concept', prompt: 'A pond', dimensions: { width: 576, height: 336 }, references: [] } },
    });
    assert.equal(start.statusCode, 201);
    const { project } = StartedConcept.parse(start.json());
    const splitWorker = creativeWorker(options.db, options.privateDevRoot, { splitConcepts: true });
    const { provider } = splitModel(options.db, splitWorker.resolve);
    assert.ok(await runTurn(options.db, provider, splitWorker.handler));
    const draft = ConceptState.parse((await onApp.inject({ url: `/projects/${project.projectId}/concepts`, headers: ada.headers })).json()).directions[0]!;
    const confirmRes = await onApp.inject({
      method: 'POST', url: `/projects/${project.projectId}/concepts/confirm`, headers: ada.headers,
      payload: { requestId: 'b1', conceptId: draft.plan.conceptId, planRevision: draft.plan.planRevision, source: draft.plan.source, method: 'combined' },
    });
    assert.equal(confirmRes.statusCode, 201);
    const buildId = ConceptApproval.parse(confirmRes.json()).job!.id;
    while (options.db.read(tx => getJob(tx, project.projectId, buildId))!.state !== 'completed') {
      assert.ok(await runTurn(options.db, provider, splitWorker.handler));
    }
    const { scene: { revisionId } } = z.object({ scene: BuiltScene }).parse(
      (await onApp.inject({ url: `/projects/${project.projectId}/scene`, headers: ada.headers })).json());

    assert.equal((await onApp.inject({
      method: 'POST', url: `/projects/${project.projectId}/splits`, headers: ada.headers,
      payload: { requestId: 'ada-split-again', method: 'one-pass' },
    })).statusCode, 201);
    assert.equal((await onApp.inject({
      method: 'POST', url: `/projects/${project.projectId}/splits/repairs`, headers: ada.headers,
      payload: { requestId: 'ada-edge', revisionId, layer: 'foreground',
        marks: [{ mode: 'remove', radius: 5, points: [{ x: 60, y: 200 }, { x: 80, y: 200 }] }] },
    })).statusCode, 201);
    assert.equal((await onApp.inject({
      method: 'POST', url: `/projects/${project.projectId}/splits/repairs`, headers: ada.headers,
      payload: { requestId: 'ada-fill', revisionId, layer: 'frame', fill: true,
        marks: [{ mode: 'keep', radius: 5, points: [{ x: 122, y: 200 }, { x: 122, y: 240 }] }] },
    })).statusCode, 201);

    const other = await signIn(onApp, 'other');
    const otherSession = z.object({ generationDisabled: z.literal(true), splitMethods: z.boolean().optional() }).loose().parse(other.res.json());
    assert.equal(otherSession.splitMethods, undefined);
    assert.equal((await onApp.inject({ url: '/concepts/methods', headers: other.headers })).statusCode, 404);
    assert.equal((await onApp.inject({
      method: 'POST', url: `/projects/${project.projectId}/splits`,
      payload: { requestId: 'r1', method: 'combined' },
      headers: other.headers,
    })).statusCode, 503);
    assert.equal((await onApp.inject({
      method: 'POST', url: `/projects/${project.projectId}/splits/repairs`,
      payload: { requestId: 'r2', revisionId: 'rev', layer: 'foreground', marks: [] },
      headers: other.headers,
    })).statusCode, 503);
    assert.equal((await onApp.inject({
      method: 'POST', url: `/projects/${project.projectId}/splits`,
      payload: { requestId: 'r1', method: 'combined' },
      headers: session(guestSession),
    })).statusCode, 401);
  } finally {
    await onApp.close();
  }
});

void test('only hosted loopback sign-ins use one valid Cloudflare address, never X-Forwarded-For', async t => {
  const { privateDevRoot, ...options } = fixture(t);
  for (const hosted of [true, false]) {
    const app = await createApi(hosted ? { ...options, privateDevRoot } : options);
    try {
      const guest = await app.inject('/session');
      let count = 0;
      async function attempt(username: string, address?: string, remoteAddress = '127.0.0.1') {
        const response = await app.inject({
          method: 'POST', url: '/session', remoteAddress, payload: { username, password: 'test' },
          headers: {
            origin, cookie: String(guest.headers['set-cookie']).split(';')[0]!,
            'x-csrf-token': bodyOf(guest, SessionToken).csrfToken, 'x-forwarded-for': '192.0.2.' + ++count,
            ...(address !== undefined && { 'cf-connecting-ip': address }),
          },
        });
        return response.statusCode;
      }
      // The name limit still applies across visitors. Attempts denied by name
      // also consume the IP budget, avoiding unnecessary password hashing here.
      for (let i = 0; i < 6; ++i) assert.equal(await attempt('artist', '192.0.2.' + i), 401);
      assert.equal(await attempt(' Artist ', '2001:db8::1'), 429);
      for (let i = 0; i < 29; ++i) assert.equal(await attempt('artist', '2001:db8::1'), 429);
      assert.equal(await attempt('other', '2001:0db8:0:0:0:0:0:1'), 429);
      assert.equal(await attempt('other', '203.0.113.5'), hosted ? 401 : 429);
      if (!hosted) continue;
      for (let i = 0; i < 30; ++i) {
        await attempt('artist');
        await attempt('artist', '203.0.113.' + i, '198.51.100.1');
      }
      for (const address of [undefined, 'invalid', '203.0.113.5, 192.0.2.1', 'fe80::1%zone']) {
        assert.equal(await attempt('other', address), 429);
      }
      assert.equal(await attempt('other', '203.0.113.20', '198.51.100.1'), 429);
      assert.equal(await attempt('other', '2001:db8::2'), 401);
    } finally {
      await app.close();
    }
  }
});

void test('the private dev socket is the only host listener and the service has its own network', () => {
  const readDev = (name: string) =>
    readFileSync('hosted/dev/' + name, 'utf8').replaceAll('\r', '');
  const oldOwnedNames =
    /(?:\/(?:etc|opt|var\/lib)\/scenerra-(?:dev|edge)\b|scenerra-(?:dev|tunnel)|scenerra_dev\b|Description=.*Scenerra)/;

  const socket = readDev('scenaria-dev-api.socket');
  assert.match(socket, /^Description=Scenaria loopback ingress$/m);
  assert.deepEqual(socket.match(/^Listen.*$/gm), ['ListenStream=127.0.0.1:3190']);
  assert.match(socket, /^PartOf=scenaria-dev-api.service$/m);
  assert.doesNotMatch(socket, oldOwnedNames);

  const service = readDev('scenaria-dev-api.service');
  assert.match(service, /^Description=Scenaria private development editor and API$/m);
  assert.match(service, /^Requires=scenaria-dev-api.socket$/m);
  assert.match(service, /^After=scenaria-dev-api.socket$/m);
  assert.match(service, /^User=scenaria-dev-api$/m);
  assert.match(service, /^Group=scenaria-dev-api$/m);
  assert.match(service, /^WorkingDirectory=\/opt\/scenaria-dev\/current$/m);
  assert.match(service, /^EnvironmentFile=\/etc\/scenaria-dev\/api.env$/m);
  assert.match(service, /^ExecStart=\/opt\/scenaria-dev\/node\/bin\/node dist\/node\/apps\/hosted\/dev\/server.js$/m);
  assert.match(service, /^TimeoutStopSec=30s$/m);
  assert.match(service, /^ReadOnlyPaths=\/run$/m);
  assert.match(service, /^PrivateTmp=yes$/m);
  assert.match(service, /^InaccessiblePaths=-\/dev\/shm -\/dev\/mqueue -\/run\/lock -\/run\/shm$/m);
  assert.match(service, /^PrivateIPC=yes$/m);
  assert.match(service, /^ReadWritePaths=\/var\/lib\/scenaria-dev$/m);
  assert.match(service, /^PrivateNetwork=yes$/m);
  assert.match(service, /^SystemCallArchitectures=native$/m);
  assert.match(service, /^RestrictAddressFamilies=AF_INET$/m);
  assert.match(
    service,
    /^SystemCallFilter=~bind connect sendto sendmsg sendmmsg flock io_uring_setup io_uring_enter io_uring_register$/m,
  );
  assert.doesNotMatch(service, /policy\.js|iptables|worker|provider\.env/);
  assert.doesNotMatch(service, oldOwnedNames);

  const dropIn = readDev('generation.conf');
  assert.match(dropIn, /^Group=scenaria-dev-data$/m);
  assert.match(dropIn, /^UMask=0007$/m);
  assert.match(dropIn, /^EnvironmentFile=\/etc\/scenaria-dev\/generation.env$/m);
  assert.doesNotMatch(dropIn, oldOwnedNames);

  const egress = readDev('scenaria-dev-egress.service');
  assert.match(egress, /^Description=Restrict the Scenaria Desktop provider route$/m);
  assert.match(egress, /^Type=oneshot$/m);
  assert.match(egress, /^RemainAfterExit=yes$/m);
  assert.match(egress, /^ExecStart=\/usr\/sbin\/nft -f \/etc\/scenaria-dev\/provider.nft$/m);
  assert.doesNotMatch(egress, oldOwnedNames);

  const worker = readDev('scenaria-dev-worker.service');
  assert.match(worker, /^Description=Scenaria private development queue$/m);
  assert.match(worker, /^Requires=scenaria-dev-egress.service$/m);
  assert.match(worker, /^After=scenaria-dev-egress.service network-online.target$/m);
  assert.match(worker, /^ConditionPathExists=!\/var\/lib\/scenaria-dev\/jobs.disabled$/m);
  assert.match(worker, /^ConditionPathExists=\/var\/lib\/scenaria-dev\/scenaria\.sqlite$/m);
  assert.match(worker, /^User=scenaria-dev-worker$/m);
  assert.match(worker, /^Group=scenaria-dev-data$/m);
  assert.match(worker, /^WorkingDirectory=\/opt\/scenaria-dev\/worker$/m);
  assert.match(worker, /^EnvironmentFile=\/etc\/scenaria-dev\/provider.env$/m);
  assert.match(worker, /^Environment=SCENARIA_DATABASE=\/var\/lib\/scenaria-dev\/scenaria\.sqlite$/m);
  assert.match(worker, /^Environment=SCENARIA_ARTWORK_ROOT=\/var\/lib\/scenaria-dev\/art$/m);
  assert.match(worker, /^ExecStartPre=\/usr\/bin\/cmp --silent MIGRATIONS.sha256 \/opt\/scenaria-dev\/current\/MIGRATIONS.sha256$/m);
  assert.match(worker, /^ExecStartPre=\+\/usr\/sbin\/nft -f \/etc\/scenaria-dev\/provider.nft$/m);
  assert.match(worker, /^ExecStart=\/opt\/scenaria-dev\/node\/bin\/node dist\/node\/apps\/worker\/server.js$/m);
  assert.match(worker, /^ReadWritePaths=\/var\/lib\/scenaria-dev$/m);
  assert.match(worker, /^RestrictAddressFamilies=AF_INET$/m);
  assert.match(worker, /^IPAddressDeny=any$/m);
  assert.match(worker, /^IPAddressAllow=@DESKTOP4@\/32$/m);
  assert.doesNotMatch(worker, oldOwnedNames);

  const tunnel = readDev('scenaria-tunnel.service');
  assert.match(tunnel, /^Description=Scenaria Cloudflare Tunnel$/m);
  assert.match(tunnel, /^LoadCredential=tunnel.json:\/etc\/scenaria-edge\/tunnel.json$/m);
  assert.match(tunnel, /^ExecStart=\/usr\/local\/bin\/cloudflared tunnel --config \/etc\/scenaria-edge\/config.yml --no-autoupdate --metrics 127.0.0.1:3191 run$/m);
  assert.doesNotMatch(tunnel, oldOwnedNames);

  const firewall = readDev('provider.nft');
  assert.match(firewall, /^destroy table inet scenaria_dev$/m);
  assert.match(firewall, /^table inet scenaria_dev \{$/m);
  assert.match(firewall, /^\s*meta skuid "scenaria-dev-worker" oifname "tailscale0" ip daddr @DESKTOP4@ tcp dport 8188 accept$/m);
  assert.match(firewall, /^\s*meta skuid "scenaria-dev-worker" drop$/m);
  assert.match(firewall, /^\s*ip daddr @DESKTOP4@ tcp dport 8188 drop$/m);
  assert.match(firewall, /^\s*ip6 daddr @DESKTOP6@ tcp dport 8188 drop$/m);
  assert.doesNotMatch(firewall, oldOwnedNames);

  const forwardSwap = readDev('provider-switch.nft');
  assert.match(forwardSwap, /^destroy table inet scenerra_dev$/m);
  assert.match(forwardSwap, /^include "\/etc\/scenaria-dev\/provider\.nft"$/m);

  const rollbackSwap = readDev('provider-rollback.nft');
  assert.match(rollbackSwap, /^destroy table inet scenaria_dev$/m);
  assert.match(rollbackSwap, /^include "\/etc\/scenerra-dev\/provider\.nft"$/m);

  const server = readDev('server.ts');
  assert.match(server, /openApiDatabase\('\/var\/lib\/scenaria-dev\/scenaria\.sqlite'\)/);
  assert.match(server, /artworkRoot:\s*'\/var\/lib\/scenaria-dev\/art'/);
  assert.doesNotMatch(server, /\/var\/lib\/scenerra-dev/);

  const edge = readDev('EDGE.md');
  assert.match(edge, /\[systemd service\]\(scenaria-tunnel\.service\)/);
  assert.match(edge, /\/etc\/scenaria-edge\/tunnel\.json/);
  assert.match(edge, /\/etc\/scenaria-edge\/config\.yml/);
  assert.match(edge, /credentials-file: \/run\/credentials\/scenaria-tunnel\.service\/tunnel\.json/);
  assert.match(edge, /hostname: www\.scenaria\.app\n\s+service: http:\/\/127\.0\.0\.1:3190/);
  assert.match(edge, /hostname: scenerra\.com\n\s+service: http:\/\/127\.0\.0\.1:3190/);
  assert.match(edge, /service: http_status:404/);
  assert.match(edge, /stop just `scenaria-tunnel\.service`/);
});

void test('the hosted dev API, worker, receiver and guides agree on every Scenaria name', () => {
  const read = (path: string) => readFileSync('./' + path, 'utf8').replaceAll('\r', '');
  const units = ['api.socket', 'api.service', 'worker.service', 'egress.service']
    .map(name => read('hosted/dev/scenaria-dev-' + name)).join('\n');
  const server = read('hosted/dev/server.ts');
  const guide = read('hosted/dev/README.md');
  const receiver = read('hosted/release/activate.py');
  const installer = read('hosted/release/install.sh');
  const command = read('hosted/release/forced-command.sh');
  const deploy = read('hosted/release/deploy.sh');
  const runtime = [units, server, read('hosted/dev/generation.conf'), read('hosted/dev/provider.nft'),
    read('hosted/dev/scenaria-tunnel.service'), receiver, installer, command, deploy].join('\n');
  assert.doesNotMatch(runtime, /scenerra/i);

  // One value for each root, whichever component names it.
  const only = (source: string, pattern: RegExp) => [...new Set(Array.from(source.matchAll(pattern), m => m[0]))].sort();
  assert.deepEqual(only(runtime, /\/var\/lib\/[\w-]+/g), ['/var/lib/scenaria-dev']);
  assert.deepEqual(only(runtime, /\/opt\/[\w-]+/g), ['/opt/scenaria-dev']);
  assert.deepEqual(only(runtime, /\/etc\/scen[\w-]+/g), ['/etc/scenaria-dev', '/etc/scenaria-edge']);
  assert.deepEqual(only(runtime, /\/usr\/local\/lib\/[\w-]+/g), ['/usr/local/lib/scenaria-dev']);
  assert.deepEqual(only(units + server + receiver, /\bscen\w+\.sqlite/g), ['scenaria.sqlite']);
  assert.match(receiver, /UNIT = "scenaria-dev-api\.service"/);
  assert.match(installer, /^account=scenaria-dev-deploy$/m);
  assert.match(deploy, /scenaria-dev-deploy@/);

  // The guide writes exactly the settings that the servers read and the units do not set.
  const names = (source: string, pattern: RegExp) => [...new Set(Array.from(source.matchAll(pattern), m => m[1]!))].sort();
  const readByServers = names(server + read('worker/server.ts'), /\b(SCENARIA_[A-Z_]+)\b/g);
  const written = names(guide, /^(SCENARIA_[A-Z_]+)=/gm);
  const setByUnits = names(units, /^Environment=(SCENARIA_[A-Z_]+)=/gm);
  assert.deepEqual([...written, ...setByUnits].sort(), readByServers);
  assert.doesNotMatch(guide, /^\s*SCENERRA_/m);
  assert.doesNotMatch(guide, /\/scenaria-dev\/scenerra|\/scenerra-dev\/scenaria/);
});
