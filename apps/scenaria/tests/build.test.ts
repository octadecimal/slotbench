import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { hash } from '@node-rs/argon2';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import sharp from 'sharp';
import { artworkStore, getArtwork } from '../../../libs/scenaria/artwork/index.ts';
import { buildDependencyUnavailable, FrozenApproval, JobResult, OperationResult, type ImageOperations, type OperationInput, type Region } from '../../../libs/scenaria/contracts/index.ts';
import { buildHandler, buildResolver, renderBuild } from '../worker/build.ts';
import { creativeWorker } from '../worker/creative.ts';
import { refinementHandler, refinementResolver } from '../worker/refinements.ts';
import { backupPoint, restorePoint, type PrivateStore } from '../hosted/recovery.ts';
import { runTurn, type Handler } from '../worker/runner.ts';
import { prepareLayer } from '../../../libs/scenaria/provider/layers.ts';
import { endpoint } from '../../../libs/scenaria/provider/tests/endpoint.ts';
import { claimNext, controlJob, getJob, reserveNext, runningClaim, settle } from '../../../libs/scenaria/queue/index.ts';
import { editScene, openScene } from '../../../libs/scenaria/revisions/index.ts';
import 'tsx/esm';
import { changeJob, reportIssue, submitJob, snapshot } from '../../../libs/scenaria/jobs/index.ts';
import { applyCandidate, freezeRetry, frozen, requestRefinement } from '../../../libs/scenaria/refinements/index.ts';
import { concepts, confirm, currentApproval, editPlan, publishDirection, reservedApproval } from '../../../libs/scenaria/concepts/index.ts';
import { appMigrations } from '../../../libs/scenaria/migrations/index.ts';
import { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { createProject, insertAccount } from '../../../libs/scenaria/projects/index.ts';
import { approval } from '../../../libs/scenaria/testing/scenes.ts';
import { clearSampleOpening } from './live-provider.ts';

const source = { width: 320, height: 192 };
const full = { ...source, x: 0, y: 0 };
const conceptId = 'painting';
const artDirection = 'A glazed ceramic courtyard with soft lavender shadows and copper trim.';
const plate = Buffer.alloc(320 * 192 * 4);
for (let i = 0; i < plate.length; i += 4) plate.set([30, 60, 90, 255], i);
const concept = Buffer.from(plate);
for (let y = 22; y < 158; y++) {
  for (let x = 52; x < 268; x++) {
    if (x < 60 || y < 30 || x >= 260 || y >= 150) concept.set([202, 157, 78, 255], (y * 320 + x) * 4);
  }
}
for (const x of [6, 274]) {
  for (let y = 10; y < 70; y++) {
    for (let dx = 10; dx < 30; dx++) concept.set([200, 100, 50, 255], ((84 + y) * 320 + x + dx) * 4);
  }
}
const painting = await sharp(concept, { raw: { ...source, channels: 4 } }).png().toBuffer();

async function fixture(t: TestContext, change?: (plan: typeof approval) => void, artwork = painting, direction = artDirection) {
  const directory = await mkdtemp(join(tmpdir(), 'build-'));
  const root = join(directory, 'art');
  const path = join(directory, 'scenaria.sqlite');
  const db = openDatabase(path);
  db.migrate(appMigrations);
  t.after(async () => { db.close(); await rm(directory, { recursive: true, force: true }); });
  const store = artworkStore(db, root);
  const ownerId = db.write(tx => insertAccount(tx, 'ada', 'fixture'));
  const { project: { projectId, sceneId } } = db.write(tx =>
    createProject(tx, ownerId, { requestId: 'new', name: 'Garden' }));
  const scope = { ownerId, projectId };
  const plan = structuredClone({ ...approval, projectId, sceneId, source });
  for (const e of plan.elements) if (e.kind === 'background') e.region = full;
  plan.elements.push({ id: 'pair', name: 'Pair', kind: 'group', children: ['right', 'left'] });
  plan.roots = ['pair', 'frame', 'reels', 'plate'];
  change?.(plan);
  const payload = FrozenApproval.parse({ kind: 'build', approval: plan, references: [] });
  const stage = await store.stagePublication(projectId, {
    variant: { id: conceptId, sourceId: conceptId, assetId: 'concept', crop: { source, region: full, output: source },
      pivot: { x: 160, y: 96 } },
    workflow: { id: 'garden', version: 'v1' }, prompt: direction, model: 'fixture', provider: 'synthetic',
    settings: {}, derivatives: [], references: [],
  }, [{ id: conceptId, bytes: artwork }]);
  assert.throws(() => db.read(tx => getArtwork(tx, projectId, conceptId)));
  const { id } = db.write(tx => {
    stage(tx);
    return submitJob(tx, projectId, 'build', payload, {
      artDirection: direction, workflows: { inpaint: { id: 'flux-scenery', version: 'v1' },
        regenerate: { id: 'flux-artwork', version: 'v2' } }, previews: [], issues: [],
    });
  });
  const state = () => db.read(tx => snapshot(tx, projectId));
  return { db, store, root, directory, scope, payload, id, state, path };
}

test('previews are valid before there is a revision, with a separately committed frozen concept', async t => {
  assert.ok(JobResult.safeParse({ kind: 'buildPreview', previews: ['plate'] }).success);
  const { state } = await fixture(t);
  assert.equal(state().jobs[0]!.result, null);
});

test('a build without a current checkpoint blocks before sampling and allows plan correction', async t => {
  const f = await confirmed(t);
  f.db.write(tx => tx.run("UPDATE worker_jobs SET job=json_set(job,'$.checkpoint',NULL) WHERE id=?", f.id));
  const w = worker(f, currentApproval);
  await w.turn();
  assert.equal(w.read().state, 'blocked');
  assert.equal(w.scene().state, 'unbuilt');
  assert.equal(w.calls.length, 0);
  assert.match(JSON.stringify(f.state().chat), /confirm a corrected plan/i);
  assert.equal(f.db.read(tx => concepts(tx, f.scope.projectId).current?.canEdit), true);
});

for (const { name, progress, previews } of [
  { name: 'a build has previews before its first step', progress: 0, previews: ['plate'] },
  { name: 'a build has more previews than approved layers', progress: 0.5, previews: ['plate', 'frame', 'left', 'right', 'extra'] },
]) {
  test('blocks without dispatch when ' + name, async t => {
    const f = await confirmed(t);
    f.db.write(tx => tx.run(`UPDATE worker_jobs SET job=json_set(job,
      '$.progress',?, '$.checkpoint.previews',json(?)) WHERE id=?`, progress, JSON.stringify(previews), f.id));
    const w = worker(f, currentApproval);
    await w.turn();
    assert.equal(w.read().state, 'blocked');
    assert.equal(w.calls.length, 0);
    assert.equal(w.scene().state, 'unbuilt');
    assert.equal(f.state().jobs.find(job => job.id === f.id)?.result, null);
  });
}

// Concept review can approve these scenes, but this method paints a frame and props from words.
for (const { name, change } of [
  { name: 'a plan without a frame', change(plan: typeof approval) {
    // As many layers as before, so only the missing frame counts.
    plan.elements = plan.elements.filter(e => e.id !== 'frame');
    plan.elements.push({ id: 'urn', name: 'Urn', kind: 'prop', region: { x: 100, y: 150, width: 30, height: 30 } });
    plan.roots = plan.roots.map(id => id === 'frame' ? 'urn' : id);
  } },
  { name: 'a plan with a Foreground', change(plan: typeof approval) {
    plan.elements.push({ id: 'front', name: 'Foreground', kind: 'foreground', region: full });
    plan.roots.unshift('front');
  } },
]) {
  test('blocks without dispatch for ' + name, async t => {
    const f = await confirmed(t, change);
    const w = worker(f, currentApproval);
    await w.turn();
    assert.equal(w.read().state, 'blocked');
    assert.equal(w.calls.length, 0);
    assert.equal(w.scene().state, 'unbuilt');
    assert.equal(f.db.read(tx => concepts(tx, f.scope.projectId).current?.canEdit), true);
  });
}

type Fixture = Awaited<ReturnType<typeof fixture>>;
async function recovered(f: Fixture) {
  const objects = new Map<string, Buffer>();
  const files: PrivateStore = {
    async put(key, file) { objects.set(key, await readFile(file)); },
    async get(key, file) { await writeFile(file, objects.get(key)!); },
  };
  const point = await backupPoint(f.directory, files);
  const restored = join(f.directory, 'restored');
  await mkdir(restored);
  await restorePoint(point, restored, files);
  return { root: join(restored, 'art'), db: openDatabase(join(restored, 'scenaria.sqlite')) };
}

function worker(f: Fixture, guardOverride?: Parameters<typeof buildHandler>[2],
  sample?: (rgba: Buffer, width: number, input: OperationInput) => void) {
  const { db, root, scope, payload, id } = f;
  let current = payload;
  const guard: Parameters<typeof buildHandler>[2] = guardOverride ?? ((tx, job) =>
    job.claim && runningClaim(tx, job.claim)?.id === id ? current : undefined);
  const resolve = buildResolver(db, root, guard);
  const resolveRetry = refinementResolver(db, root);
  const calls: OperationInput[] = [];
  const plateOpenings: unknown[] = [];
  const provider: ImageOperations = {
    async available() { return true; },
    async run(input, signal) {
      calls.push(input);
      const job = db.read(tx => runningClaim(tx, input.requestId))!;
      const resolver = job.id === id ? resolve : resolveRetry;
      let opening: Region | undefined;
      const layer = await prepareLayer(input, 'fixture', async (op, abort) => {
        const resolved = await resolver(job, op, abort);
        if (op.kind === 'inpaint') plateOpenings.push(resolved.opening);
        else opening = resolved.opening;
        return resolved;
      }, signal);
      const { width, height } = layer.size;
      const raw = { width, height, channels: 4 as const };
      const decoded = Buffer.alloc(width * height * 4);
      if (input.operation.kind === 'inpaint') decoded.set(plate);
      else if ('region' in input.operation && input.operation.region.width === 216) decoded.fill(255);
      else {
        for (let y = height / 8; y < height * 7 / 8; y++) {
          for (let x = width / 4; x < width * 3 / 4; x++) {
            decoded.set(input.operation.kind === 'extract' ? [255, 255, 255, 255] : [200, 100, 50, 255],
              (y * width + x) * 4);
          }
        }
      }
      if (input.workflow.id === 'flux-artwork' && opening && input.operation.kind === 'regenerate') {
        clearSampleOpening(decoded, layer.size, input.operation.region, opening);
      }
      sample?.(decoded, width, input);
      const original = await sharp(decoded, { raw }).png().toBuffer();
      const { result, provenance, variant } = await layer.finish(decoded);
      const { operation, processing, seed, settings } = provenance;
      return OperationResult.parse({ ...result, layer: { operation, processing, original, variant, seed, settings,
        ...('crop' in provenance ? { opening: provenance.opening, lighting: provenance.lighting,
          lightingClearance: provenance.lightingClearance } : {}) } });
    },
  };
  const handler = buildHandler(db, root, guard);
  const read = () => db.read(tx => getJob(tx, scope.projectId, id))!;
  const scene = () => db.read(tx => openScene(tx, scope).scene);
  const turn = (active: Handler = handler) => runTurn(db, provider, active);
  async function until(done: () => boolean, active = handler) {
    for (let i = 0; i < 24 && !done(); i++) assert.ok(await turn(active), read().state);
    assert.ok(done());
  }
  return { calls, plateOpenings, provider, handler, guard, turn, until, read, scene,
    supersede() { current = structuredClone(payload); current.approval.planRevision++; } };
}

test('registered assembly publishes grouped artwork and exact reels before review', async t => {
  const f = await fixture(t);
  const w = worker(f);
  await w.until(() => w.calls.length === 3);
  assert.equal(w.scene().state, 'unbuilt');
  assert.equal(w.calls[0]!.workflow.id, 'flux-scenery');
  const result = f.state().jobs[0]!.result;
  assert.ok(result?.kind === 'buildPreview');
  assert.equal(result.previews.length, 3);
  await w.turn();
  const scene = w.scene();
  assert.ok(scene.state === 'built');
  assert.equal(w.read().state, 'queued');
  assert.deepEqual(scene.hierarchy.roots, f.payload.approval.roots);
  assert.deepEqual(scene.hierarchy.elements.find(e => e.id === 'pair'), f.payload.approval.elements.at(-1));
  assert.deepEqual(scene.hierarchy.elements.find(e => e.kind === 'reels'),
    { id: 'reels', kind: 'reels', name: 'Runtime reels' });
  assert.equal(new Set(scene.variants.map(v => v.id)).size, 4);
  const pixels = await renderBuild(f.store, scene);
  const pixel = (x: number, y: number) => Array.from(pixels.rgba.subarray((y * 320 + x) * 4, (y * 320 + x + 1) * 4));
  assert.deepEqual(pixel(10, 10), [30, 60, 90, 255]);
  assert.deepEqual(pixel(26, 110), [200, 100, 50, 255]);
  assert.deepEqual(pixel(294, 110), [200, 100, 50, 255]);
  assert.deepEqual(pixel(80, 50), [255, 172, 60, 255]);
  assert.deepEqual(pixel(53, 25), [255, 255, 255, 255]);
  for (const prop of scene.hierarchy.elements.filter(e => e.kind === 'prop')) {
    assert.deepEqual(prop.children.map((id): string | undefined => scene.hierarchy.elements.find(e => e.id === id)?.kind),
      ['artwork', 'glow', 'shadow']);
    const record = f.db.read(tx => getArtwork(tx, f.scope.projectId, prop.variantId));
    assert.ok(record.settings.lighting && record.settings.operation && record.variant.effects);
    assert.equal((await f.store.read(f.scope.projectId, record.variant.maskId!)).width, 40);
  }
  f.db.write(tx => editScene(tx, f.scope, { commandId: 'move', target: 'left', expectedRevision: scene.revisionId,
    edit: { type: 'MoveElement', position: { x: 123, y: 100 } } }));
  await w.until(() => w.read().state === 'completed');
  const edited = w.scene();
  assert.ok(edited.state === 'built');
  assert.equal(edited.layouts.landscape.placements.left!.position.x, 123);
  const messages = f.state().chat.entries.map(e => e.message);
  assert.equal(messages.at(-1)?.kind, 'summary');
  const issues = messages.filter(m => m.kind === 'issue');
  assert.ok(!issues.some(i => i.elementId === 'frame' || i.text.includes('smooth')));
  assert.equal(new Set(issues.map(i => i.issueId)).size, issues.length);
  assert.ok(!issues.some(i => i.text.includes('Visible difference')));
  const proof = process.env.SCENARIA_BUILD_PROOF;
  if (proof) {
    await writeFile(join(proof, 'concept.png'), painting);
    await sharp(pixels.rgba, { raw: { ...source, channels: 4 } }).png().toFile(join(proof, 'build.png'));
    const moved = await renderBuild(f.store, edited);
    await sharp(moved.rgba, { raw: { ...source, channels: 4 } }).png().toFile(join(proof, 'edited.png'));
    await writeFile(join(proof, 'review.json'), JSON.stringify({ scene, messages }, null, 2));
  }
});

test('explicit Local fill and its repeat flag uncertain and repaired regions separately', async t => {
  const f = await fixture(t);
  const w = worker(f, undefined, (rgba, width, input) => {
    if (width !== source.width || input.workflow.id !== 'flux-plate') return;
    // Grainy gray on the left. A 40-level red shift on the right
    // triggers repair alone, below the 48-level uncertainty threshold.
    for (let y = 84; y < 164; y++) {
      for (let x = 6; x < 46; x++) {
        const i = (y * width + x) * 4;
        rgba.fill((x + y) % 2 ? 125 : 131, i, i + 3);
        rgba[i + 268 * 4] = 70;
      }
    }
  });
  await w.until(() => w.read().state === 'completed');
  const repair = localFill(f);
  const handler = refinementHandler(f.db, f.root);
  await w.turn(handler);
  const op = w.calls[4]!.operation;
  assert.ok(op.kind === 'inpaint');
  function reports(id: string, pattern: RegExp) {
    return f.state().chat.entries.filter(e => e.jobId === id).map(e => e.message)
      .filter(m => m.kind === 'issue').filter(m => m.elementId === 'plate' && pattern.test(m.text));
  }
  const warnings = reports(repair, /texture and color/);
  assert.deepEqual(warnings.map(w => w.region), [op.regions[1]]);
  assert.equal(warnings[0]!.text,
    'Check the background texture and color here. Local fill may differ from the surrounding scenery.');
  assert.deepEqual(reports(repair, /repaired background texture/).map(w => w.region), [op.regions[2]]);
  const id = f.db.write(tx => {
    const retry = { kind: 'retryElement', elementId: 'plate', issueId: warnings[0]!.issueId } as const;
    const job = changeJob(tx, f.scope.projectId, repair, { ...retry, requestId: 'uncertain' });
    freezeRetry(tx, f.scope, job.id, { ...retry, jobId: repair });
    return job.id;
  });
  await w.turn(handler);
  assert.deepEqual(reports(id, /texture and color/).map(w => w.region), [op.regions[1]]);
  assert.deepEqual(reports(id, /repaired background texture/).map(w => w.region), [op.regions[2]]);
  assert.equal(w.calls.length, 6);
  for (const call of w.calls.slice(4)) assert.deepEqual(call.workflow, { id: 'flux-plate', version: 'v6' });
  assert.deepEqual(w.plateOpenings, [approval.grid.opening, approval.grid.opening, approval.grid.opening]);
});

function localFill(f: Fixture) {
  return f.db.write(tx => {
    const { projectId } = f.scope;
    const issueId = reportIssue(tx, projectId, f.id, { elementId: 'plate', text: 'Inspect this background.' });
    const action = { kind: 'retryElement', elementId: 'plate', issueId, strategy: 'reconstruct' } as const;
    const job = changeJob(tx, projectId, f.id, { ...action, requestId: 'local-fill' });
    freezeRetry(tx, f.scope, job.id, { ...action, jobId: f.id });
    return job.id;
  });
}

test('Local fill retry ignores a mismatched or malformed initialization approval', async t => {
  const f = await fixture(t);
  const w = worker(f);
  await w.until(() => w.read().state === 'completed');
  const id = localFill(f);
  const job = f.db.write(tx => claimNext(tx, Date.now())!);
  assert.equal(job.id, id);
  const { operation } = f.db.read(tx => frozen(tx, job.projectId, job.id));
  assert.ok(operation.kind === 'inpaint');
  const resolve = refinementResolver(f.db, f.root);
  const signal = new AbortController().signal;
  const plan = f.payload.approval;
  assert.deepEqual((await resolve(job, operation, signal)).opening, plan.grid.opening);
  const shifted = structuredClone(plan);
  const prop = shifted.elements.find(e => e.kind === 'prop');
  assert.ok(prop?.kind === 'prop');
  prop.region.x++;
  for (const bad of [{ ...plan, conceptId: 'different' }, shifted, { ...plan, grid: {} }]) {
    f.db.write(tx => tx.run(`UPDATE scene_receipts SET request=json_set(request,'$.approval',json(?))
      WHERE seq=(SELECT MIN(seq) FROM scene_receipts WHERE scene=?)`, JSON.stringify(bad), plan.sceneId));
    const input = await resolve(job, operation, signal);
    assert.equal(input.opening, undefined);
    assert.ok(Buffer.from(input.source).equals(concept));
  }
});

test('explicit Local fill masks a painted symbol and prompts a specific inspection', async t => {
  const painted = Buffer.from(concept);
  for (let y = 65; y < 98; y++) painted.fill(Buffer.from([200, 55, 70, 255]), (y * 320 + 143) * 4, (y * 320 + 177) * 4);
  const f = await fixture(t, undefined, await sharp(painted, { raw: { ...source, channels: 4 } }).png().toBuffer());
  const w = worker(f);
  await w.until(() => w.read().state === 'completed');
  const id = localFill(f);
  await w.turn(refinementHandler(f.db, f.root));
  const issues = f.state().chat.entries.filter(e => e.jobId === id).map(e => e.message).filter(m => m.kind === 'issue');
  assert.ok(issues.some(m => m.elementId === 'plate' && m.text
    === 'Check the scenery here. The entire reel opening was filled to avoid keeping frame details or painted symbols.'));
});

function damage(w: ReturnType<typeof worker>, transform: (r: OperationResult) => void) {
  const run = w.provider.run;
  w.provider.run = async (input, signal) => {
    const result = await run(input, signal);
    transform(result);
    return result;
  };
}

test('missing masks retry immediately and never substitute the concept', async t => {
  const f = await fixture(t);
  const w = worker(f);
  damage(w, r => { if (r.layer?.variant?.effects) delete r.layer.variant; });
  await w.until(() => w.read().state === 'blocked');
  assert.equal(w.read().retries, 2);
  assert.equal(w.calls.length, 5);
  assert.equal(w.scene().state, 'unbuilt');
  const result = f.state().jobs[0]!.result;
  assert.ok(result?.kind === 'buildPreview' && result.previews.length === 2);
  assert.deepEqual((await f.store.read(f.scope.projectId, conceptId)).bytes, painting);
  assert.match(JSON.stringify(f.state().chat), /confirm/i);
});

for (const action of ['cancel', 'supersede', 'rollback']) {
  test(action + ' at first publication exposes neither the last preview nor a revision', async t => {
    const f = await fixture(t);
    const w = worker(f);
    await w.until(() => w.calls.length === 3);
    const turn = w.turn({
      ...w.handler,
      async prepare(job, result) {
        const decision = await w.handler.prepare(job, result);
        if (action === 'cancel') f.db.write(tx => controlJob(tx, job.projectId, job.id, { kind: 'cancel' }));
        if (action === 'supersede') w.supersede();
        return decision;
      },
      publish(tx, job, step) {
        w.handler.publish(tx, job, step);
        if (action === 'rollback') throw new Error('late write failed');
      },
    });
    if (action === 'rollback') await assert.rejects(turn, /late write/);
    else await turn;
    assert.equal(w.read().state, action === 'cancel' ? 'cancelled' : action === 'rollback' ? 'interrupted' : 'blocked');
    assert.equal(w.scene().state, 'unbuilt');
    const result = f.state().jobs[0]!.result;
    assert.ok(result?.kind === 'buildPreview' && result.previews.length === 3);
    assert.equal(f.db.read(tx => tx.get('SELECT count(*) n FROM artwork_variants')!.n), 4);
    assert.equal(await f.store.quarantineOrphans(), 0);
  });
}
test('invalid opening blocks dispatch and reports how to correct the plan', async t => {
  const f = await fixture(t, plan => { plan.grid.opening.x = 0; });
  const w = worker(f);
  await w.turn();
  assert.equal(w.read().state, 'blocked');
  assert.equal(w.calls.length, 0);
  assert.match(JSON.stringify(f.state().chat), /opening/);
});

test('rejects holes, blocked cells and opaque props, stopping at six retries across layers', async t => {
  const f = await fixture(t);
  const w = worker(f);
  damage(w, r => {
    const n = w.calls.length;
    if ([3, 6, 9].includes(n)) return;
    const v = r.layer!.variant;
    if (!v) r.rgba[3] = 0;
    else if (r.layer!.opening) {
      const p = 20 * 216 + 20;
      v.alpha[p] = r.rgba[p * 4 + 3] = 255;
    } else {
      v.alpha.fill(255);
      for (let p = 3; p < r.rgba.length; p += 4) r.rgba[p] = 255;
    }
  });
  await w.until(() => w.read().state === 'blocked');
  assert.equal(w.read().retries, 6);
  assert.equal(w.calls.length, 10);
  assert.equal(w.scene().state, 'unbuilt');
  for (const call of w.calls.slice(3)) {
    assert.equal(call.operation.kind, 'regenerate');
    assert.deepEqual(call.workflow, { id: 'flux-artwork', version: 'v2' });
  }
});

test('the API can restart between previews, pause, resume and read the same finished job', async t => {
  const f = await fixture(t);
  const w = worker(f);
  const password = await hash('test');
  f.db.write(tx => tx.run('UPDATE accounts SET password_hash = ?', password));
  const { createApi } = await import('../api/http.ts');
  const key = randomBytes(32), origin = 'https://studio.example';
  const path = '/projects/' + f.scope.projectId + '/jobs';
  async function start() {
    const db = openDatabase(f.path);
    const api = await createApi({ db, origin, key, artworkRoot: f.root });
    await api.init();
    return { api, close: async () => { await api.close(); db.close(); } };
  }
  const first = await start();
  const guest = await first.api.inject('/session');
  function session(response: typeof guest) {
    return { origin, cookie: String(response.headers['set-cookie']).split(';')[0]!,
      'x-csrf-token': String(response.json().csrfToken) };
  }
  const signed = await first.api.inject({ method: 'POST', url: '/session', headers: session(guest),
    payload: { username: 'ada', password: 'test' } });
  const headers = session(signed);
  await w.until(() => w.calls.length === 1);
  const before = await first.api.inject({ url: path, headers });
  assert.equal(before.json().jobs[0].result.kind, 'buildPreview');
  await first.close();
  await w.turn();
  const second = await start();
  try {
    const control = (kind: string) => second.api.inject({ method: 'POST', url: path + '/' + f.id + '/control',
      headers, payload: { kind } });
    assert.equal((await control('pause')).json().state, 'paused');
    assert.equal(await w.turn(), false);
    assert.equal((await control('resume')).json().state, 'queued');
    await w.until(() => w.read().state === 'completed');
    const after = (await second.api.inject({ url: path, headers })).json();
    assert.equal(after.jobs.length, 1);
    assert.equal(after.jobs[0].id, f.id);
    assert.equal(after.jobs[0].result.kind, 'build');
    assert.equal(after.jobs[0].result.previews.length, 4);
    assert.equal(w.calls.length, 4);
    assert.ok(after.cursor > before.json().cursor);
  } finally {
    await second.close();
  }
});

test('tight lighting is flagged without a speculative regeneration', async t => {
  const f = await fixture(t);
  const w = worker(f);
  damage(w, result => {
    const layer = result.layer!;
    if (layer.operation.kind === 'regenerate' && layer.operation.region.x === 274) layer.lightingClearance = 'tight';
  });
  await w.until(() => w.read().state === 'completed');
  const issues = f.state().chat.entries.map(e => e.message).filter(m => m.kind === 'issue');
  assert.ok(issues.some(issue => issue.elementId === 'right' && issue.text.includes('glow')));
  assert.equal(w.calls.length, 4);
});

test('a corrected confirmation starts a distinct build after a blocked opening', async t => {
  const f = await fixture(t, plan => { plan.grid.opening.x = 0; });
  const first = worker(f);
  await first.turn();
  assert.equal(first.read().state, 'blocked');
  const payload = structuredClone(f.payload);
  payload.approval.approvalId = 'corrected';
  payload.approval.planRevision++;
  payload.approval.grid.opening.x = 60;
  const { checkpoint } = first.read();
  const { id } = f.db.write(tx => submitJob(tx, f.scope.projectId, 'corrected', payload, checkpoint));
  const next = worker({ ...f, payload, id });
  await next.until(() => next.read().state === 'completed');
  assert.equal(next.scene().state, 'built');
  assert.equal(first.read().state, 'blocked');
});

async function confirmed(t: TestContext, change?: Parameters<typeof fixture>[1], prompt = artDirection) {
  const f = await fixture(t, change, painting, prompt);
  const { db, scope: { projectId }, payload: { approval: plan } } = f;
  const project = { projectId, sceneId: plan.sceneId, name: 'Garden' };
  const first = db.write(tx => {
    controlJob(tx, projectId, f.id, { kind: 'cancel' });
    const direction = submitJob(tx, projectId, 'concept', {
      kind: 'concept', prompt, references: [], dimensions: source,
    });
    const now = Date.now();
    const claim = claimNext(tx, now)!;
    assert.equal(claim.id, direction.id);
    settle(tx, claim, { kind: 'advance', progress: 1, checkpoint: { conceptId } }, {
      canPublish: () => true,
      publish() { publishDirection(tx, { jobId: direction.id, plan, references: [], uncertain: [] }); },
    }, now);
    return confirm(tx, project, { conceptId, planRevision: 1, source, requestId: 'first' }, true);
  });
  return { ...f, project, id: first.job!.id };
}

test('a new confirmation dispatches the empty plate from the approved art direction', async t => {
  const f = await confirmed(t);
  const w = worker(f, currentApproval);
  await w.turn();
  const input = w.handler.input(w.read());
  assert.ok('operation' in input);
  assert.deepEqual(input.workflow, { id: 'flux-scenery', version: 'v1' });
  assert.equal(input.operation.kind, 'inpaint');
  assert.ok(input.operation.prompt.includes(artDirection));
  assert.equal(input.operation.sourceId, f.payload.approval.conceptId);
  assert.ok(Number.isInteger(input.seed));
});

test('new independent approvals direct named and generic props as centered studio assets', async t => {
  const f = await confirmed(t, plan => { plan.elements.find(e => e.id === 'right')!.name = 'Right subject'; });
  const w = worker(f, currentApproval);
  await w.turn();
  const job = w.read();
  const checkpoint = job.checkpoint;
  assert.ok(checkpoint && typeof checkpoint === 'object' && !Array.isArray(checkpoint));
  const frame = w.handler.input({ ...job, checkpoint: { ...checkpoint, previews: ['plate'] } });
  assert.ok('operation' in frame && frame.operation.kind === 'regenerate');
  assert.deepEqual(frame.workflow, { id: 'flux-artwork', version: 'v2' });
  assert.match(frame.operation.prompt, /four complete rails.*200:120.*Approved frame: Gilded frame/si);

  for (const [id, previews] of [['left', ['plate', 'frame']], ['right', ['plate', 'frame', 'left']]] as const) {
    const input = w.handler.input({ ...job, checkpoint: { ...checkpoint, previews: [...previews] } });
    assert.ok('operation' in input && input.operation.kind === 'regenerate');
    assert.deepEqual(input.workflow, { id: 'flux-artwork', version: 'v2' });
    const element = f.payload.approval.elements.find(e => e.id === id);
    assert.ok(element?.kind === 'prop');
    assert.deepEqual(input.operation.region, element.region);
    const { prompt } = input.operation;
    assert.match(prompt, /one single object.*top to its base.*centered/i);
    assert.match(prompt, /clear empty space on every side.*height filling three quarters/i);
    assert.match(prompt, /plain flat light gray studio backdrop/i);
    // The setting would come back as scenery behind the isolated object.
    if (id === 'left') {
      assert.ok(prompt.includes('illustration of Left lantern.'));
      assert.ok(!prompt.includes(artDirection));
    } else {
      assert.match(prompt, /one freestanding ornamental object|one decorated vessel/i);
      assert.ok(prompt.includes(artDirection));
      assert.doesNotMatch(prompt, /right side|right subject/i);
    }
  }
});

async function defaultLayerPrompts(t: TestContext, direction: string) {
  const f = await confirmed(t, plan => {
    plan.elements.find(e => e.id === 'plate')!.name = 'Background';
    plan.elements.find(e => e.id === 'frame')!.name = 'Reel frame';
    plan.elements.find(e => e.id === 'left')!.name = 'Left subject';
    plan.elements.find(e => e.id === 'right')!.name = 'Right subject';
  }, direction);
  const w = worker(f, currentApproval);
  await w.turn();
  const job = w.read();
  const checkpoint = job.checkpoint;
  assert.ok(checkpoint && typeof checkpoint === 'object' && !Array.isArray(checkpoint));
  const background = w.handler.input(job);
  const frame = w.handler.input({ ...job, checkpoint: { ...checkpoint, previews: ['plate'] } });
  const left = w.handler.input({ ...job, checkpoint: { ...checkpoint, previews: ['plate', 'frame'] } });
  const right = w.handler.input({ ...job, checkpoint: { ...checkpoint, previews: ['plate', 'frame', 'left'] } });
  assert.ok('operation' in background && background.operation.kind === 'inpaint');
  assert.ok('operation' in frame && frame.operation.kind === 'regenerate');
  assert.ok('operation' in left && left.operation.kind === 'regenerate');
  assert.ok('operation' in right && right.operation.kind === 'regenerate');
  return { background: background.operation.prompt, frame: frame.operation.prompt,
    left: left.operation.prompt, right: right.operation.prompt };
}

test('default roles use concept setting and style without carrying scene composition into individual layers', async t => {
  const prompts = await defaultLayerPrompts(t,
    `${artDirection} Use a 7 by 4 opening. Center an ivory gateway, a bronze astrolabe, and a sundial.`);
  for (const prompt of [prompts.background, prompts.left, prompts.right]) {
    assert.ok(prompt.includes(artDirection), prompt);
    assert.doesNotMatch(prompt, /ivory gateway|7 by 4|bronze astrolabe|sundial/i);
  }
  assert.doesNotMatch(prompts.frame, /glazed ceramic courtyard|ivory gateway|7 by 4|bronze astrolabe|sundial/i);
  assert.notEqual(prompts.left, prompts.right);
  assert.match(prompts.left, /of one freestanding ornamental object\./i);
  assert.match(prompts.right, /of one decorated vessel with a lid and a wide foot\./i);
});

test('default layers keep settings and style mixed with reel, size and object instructions', async t => {
  for (const { direction, keep, omit } of [
    { direction: 'An Egyptian temple slot with golden reels, torchlit sandstone and turquoise inlay.',
      keep: ['Egyptian temple', 'torchlit sandstone', 'turquoise inlay'], omit: /golden reels/i },
    { direction: 'A 5-reel Egyptian temple slot at dusk.', keep: ['Egyptian temple at dusk'], omit: /5-reel|slot at dusk/i },
    { direction: 'Egyptian reels in a torchlit tomb.', keep: ['Egyptian', 'torchlit tomb'], omit: /Egyptian reels/i },
    { direction: 'A 5x3 neon cyberpunk alley in heavy rain.', keep: ['neon cyberpunk alley in heavy rain'], omit: /5x3/i },
    { direction: 'A snowy timber lodge with a 7×4 grid, stippled clouds and warm reflected light.',
      keep: ['snowy timber lodge', 'stippled clouds', 'warm reflected light'], omit: /7×4/i },
    { direction: 'A ukiyo-e koi garden with a stone lantern on the left and a bonsai on the right.',
      keep: ['ukiyo-e koi garden'], omit: /on the left|on the right/i },
  ]) {
    const prompts = await defaultLayerPrompts(t, direction);
    const identified = /lantern/.test(direction);
    for (const prompt of [prompts.background, prompts.left, prompts.right]) {
      const themed = prompt === prompts.background || !identified;
      for (const detail of keep) assert.equal(prompt.includes(detail), themed, prompt);
      assert.doesNotMatch(prompt, omit);
    }
    if (identified) assert.match(prompts.left, /^Ukiyo-e style/);
    assert.doesNotMatch(prompts.background, /stone lantern|bonsai/i);
    assert.doesNotMatch(prompts.frame, /frame material and ornament reference|stone lantern|bonsai/i);
  }
});

test('default prop roles keep only their named object and disregard directional lighting', async t => {
  for (const direction of [
    'A misty koi garden. A stone lantern stands on the left; a bonsai on the right.',
    'A ukiyo-e koi garden with a stone lantern on the left and a bonsai on the right.',
    'A misty koi garden, a stone lantern on the left, and a bonsai on the right.',
    'A misty koi garden. On the lower left, a stone lantern, and on the lower right, a bonsai.',
  ]) {
    const prompts = await defaultLayerPrompts(t, direction);
    assert.match(prompts.left, /illustration of a stone lantern\./i);
    assert.doesNotMatch(prompts.left, /bonsai|on the left|on the right/i);
    assert.match(prompts.right, /illustration of a bonsai\./i);
    assert.doesNotMatch(prompts.right, /stone lantern|on the left|on the right/i);
  }

  const lighting = await defaultLayerPrompts(t,
    'A rainy courtyard. Soft blue lighting on the left. A lacquered vase on the right.');
  assert.match(lighting.left, /one freestanding ornamental object/i);
  assert.match(lighting.right, /lacquered vase/i);
  const named = await defaultLayerPrompts(t, 'A sandstone court. Left: a scarab; Right: an ankh');
  assert.match(named.left, /illustration of a scarab\./);
  assert.doesNotMatch(named.left, /ankh/i);
  assert.match(named.right, /illustration of an ankh\./);
  assert.doesNotMatch(named.right, /scarab/i);
  for (const prompt of [named.background, named.frame]) assert.doesNotMatch(prompt, /scarab|ankh/i);
  const layout = await defaultLayerPrompts(t, 'Use a 7 by 4 opening. Center an ivory gateway.');
  for (const prompt of Object.values(layout)) assert.doesNotMatch(prompt, /reference|7 by 4|ivory gateway/i);
});

test('default layers separate frame finish and comma-led corner subjects from the scenery', async t => {
  const prompts = await defaultLayerPrompts(t,
    'A glass conservatory with dusty violet light. '
    + 'An ornate rectangular reel frame of verdigris bronze, engraved silver and pearl studs. '
    + 'On the lower left, a glazed ceramic fox with a low base. '
    + 'On the lower right, a cut-glass perfume bottle, with a faceted stopper.');

  assert.match(prompts.background, /glass conservatory.*violet light/i);
  assert.doesNotMatch(prompts.background, /verdigris bronze|ceramic fox|perfume bottle/i);
  assert.match(prompts.frame, /single empty central opening/i);
  assert.match(prompts.frame, /plain solid neutral backdrop, also visible through the opening/i);
  assert.match(prompts.frame, /verdigris bronze.*engraved silver.*pearl studs/i);
  assert.doesNotMatch(prompts.frame, /glass conservatory|ceramic fox|perfume bottle/i);
  assert.match(prompts.left, /illustration of a glazed ceramic fox with a low base\./i);
  assert.match(prompts.right, /illustration of a cut-glass perfume bottle, with a faceted stopper\./i);
  assert.doesNotMatch(prompts.left, /perfume bottle|verdigris bronze|lower left/i);
  assert.doesNotMatch(prompts.right, /ceramic fox|verdigris bronze|lower right/i);
});

test('a frame finish excludes neighboring subjects and leaves scenery and lighting with the background', async t => {
  const placed = await defaultLayerPrompts(t,
    'A misty koi garden, a bronze reel frame, a stone lantern on the left, and a bonsai on the right.');
  assert.match(placed.frame, /bronze reel frame/i);
  assert.doesNotMatch(placed.frame, /stone lantern|bonsai|misty koi garden/i);
  assert.match(placed.background, /misty koi garden/i);
  assert.doesNotMatch(placed.background, /bronze reel frame|stone lantern|bonsai/i);
  assert.match(placed.left, /illustration of a stone lantern\./i);
  assert.match(placed.right, /illustration of a bonsai\./i);

  const mixed = await defaultLayerPrompts(t, 'A carved jade reel frame, misty mountain valley, soft dawn light.');
  assert.match(mixed.frame, /carved jade reel frame/i);
  assert.doesNotMatch(mixed.frame, /mountain valley|dawn light/i);
  assert.match(mixed.background, /misty mountain valley, soft dawn light/i);
  assert.doesNotMatch(mixed.background, /carved jade reel frame/i);
});

test('frame vocabulary in placement commands and scenery does not establish a finish', async t => {
  const placed = await defaultLayerPrompts(t, 'Place a bronze fox to the left of the frame.');
  assert.doesNotMatch(placed.frame, /frame material and ornament reference|bronze fox/i);
  assert.doesNotMatch(placed.background, /bronze fox/i);

  for (const scene of [
    'Snowy peaks frame a quiet alpine lake at dawn.',
    'A timber-frame cottage in a snowy forest.',
  ]) {
    const prompts = await defaultLayerPrompts(t, scene);
    assert.ok(prompts.background.includes(scene), prompts.background);
    assert.doesNotMatch(prompts.frame, /frame material and ornament reference/i);
  }
});

test('frame noun phrases exclude companion subjects even inside a scenery sentence', async t => {
  for (const { direction, setting, finish, companion } of [
    { direction: 'A moonlit garden with a gilded frame and lanterns on each side.',
      setting: 'moonlit garden', finish: 'gilded frame', companion: /lanterns/i },
    { direction: 'A moonlit garden with a gilded frame and two lanterns.',
      setting: 'moonlit garden', finish: 'gilded frame', companion: /lanterns/i },
    { direction: 'A misty koi garden with a bronze reel frame and two stone lanterns.',
      setting: 'misty koi garden', finish: 'bronze reel frame', companion: /stone lanterns/i },
    { direction: 'A misty koi garden with a bronze reel frame and two lanterns with copper trim.',
      setting: 'misty koi garden', finish: 'bronze reel frame', companion: /lanterns|copper trim/i },
    { direction: 'A misty mountain valley behind a carved jade reel frame.',
      setting: 'misty mountain valley', finish: 'carved jade reel frame', companion: /\bbehind\b/i },
  ]) {
    const prompts = await defaultLayerPrompts(t, direction);
    assert.ok(prompts.background.includes(setting), prompts.background);
    assert.ok(prompts.frame.includes(finish), prompts.frame);
    assert.ok(!prompts.background.includes(finish), prompts.background);
    assert.ok(!prompts.frame.includes(setting), prompts.frame);
    assert.doesNotMatch(prompts.background, companion);
    assert.doesNotMatch(prompts.frame, companion);
  }
});

test('plain frame nouns and material lists keep their finish apart from scenery and incidental placement', async t => {
  for (const { direction, finish } of [
    { direction: 'The frame is carved jade with gold filigree.', finish: /carved jade with gold filigree/i },
    { direction: 'Ornate gold frame with ruby inlay.', finish: /ornate gold frame with ruby inlay/i },
    { direction: 'A reel frame of bronze, silver, and pearl.', finish: /bronze, silver, and pearl/i },
  ]) {
    const prompts = await defaultLayerPrompts(t, direction);
    assert.match(prompts.frame, finish);
    assert.doesNotMatch(prompts.background, finish);
  }

  const mixed = await defaultLayerPrompts(t, 'A jade reel frame, carved sandstone temple, soft dawn light.');
  assert.match(mixed.background, /carved sandstone temple, soft dawn light/i);
  assert.match(mixed.frame, /jade reel frame/i);
  assert.doesNotMatch(mixed.frame, /sandstone temple|dawn light/i);
  const placement = await defaultLayerPrompts(t, 'A bronze fox beside the reel frame.');
  assert.doesNotMatch(placement.frame, /frame material and ornament reference|bronze fox/i);
  assert.doesNotMatch(placement.background, /bronze fox/i);
});

test('a matched pair becomes one subject for each prop and leaves the scenery', async t => {
  for (const { direction, subject, setting } of [
    { direction: 'A moonlit bamboo garden with a lacquered reel frame with four rails including a wide lower bar, '
        + 'and two separate crouching bronze tigers on granite plinths, one at each side',
      subject: 'a crouching bronze tiger on a granite plinth', setting: 'moonlit bamboo garden' },
    { direction: 'A moonlit bamboo garden. Two crouching bronze tigers on granite plinths in the lower corners, with clear gaps between each statue and the frame.',
      subject: 'a crouching bronze tiger on a granite plinth', setting: 'moonlit bamboo garden' },
    { direction: 'A moonlit bamboo garden with a pair of bronze tigers flanking the reels.',
      subject: 'a bronze tiger', setting: 'moonlit bamboo garden' },
    { direction: 'A moonlit bamboo garden flanked by twin bronze tigers, drifting mist.',
      subject: 'a bronze tiger', setting: 'drifting mist' },
    { direction: 'A moonlit bamboo garden. Add two bronze tigers. One on the left of the reels, one to the right.',
      subject: 'a bronze tiger', setting: 'moonlit bamboo garden' },
    { direction: 'A moonlit bamboo garden with bronze tigers on each side.',
      subject: 'a bronze tiger', setting: 'moonlit bamboo garden' },
  ]) {
    const prompts = await defaultLayerPrompts(t, direction);
    for (const prompt of [prompts.left, prompts.right]) {
      assert.ok(prompt.includes(`illustration of ${subject}.`), prompt);
      assert.doesNotMatch(prompt, /tigers|\btwo\b|each side|bamboo/i);
    }
    assert.ok(prompts.background.includes(setting), prompts.background);
    for (const prompt of [prompts.background, prompts.frame]) assert.doesNotMatch(prompt, /tiger|plinth|each (?:side|statue)|one on/i);
  }
});

test('everyday wording for a pair of props and a golden frame reaches the right layers', async t => {
  for (const { direction, subject } of [
    { direction: 'A moonlit bamboo garden with two bronze tigers', subject: 'a bronze tiger' },
    { direction: 'A moonlit bamboo garden, a golden frame and two bronze tigers.', subject: 'a bronze tiger' },
    { direction: 'A moonlit bamboo garden, golden frame, a bronze tiger on each side of the reels', subject: 'a bronze tiger' },
    { direction: 'A moonlit bamboo garden with an iron lantern on each side.', subject: 'an iron lantern' },
  ]) {
    const prompts = await defaultLayerPrompts(t, direction);
    for (const prompt of [prompts.left, prompts.right]) assert.ok(prompt.includes(`illustration of ${subject}.`), prompt);
    assert.match(prompts.background, /moonlit bamboo garden/i);
    assert.doesNotMatch(prompts.background, /tiger|lantern|golden/i);
    if (direction.includes('golden')) assert.match(prompts.frame, /golden frame/i);
  }
  // Distant or built features that come in twos belong to the scenery.
  for (const setting of ['A desert plateau with two pale moons', 'A harbor with two stone towers', 'A garden with two koi in the pond']) {
    const prompts = await defaultLayerPrompts(t, setting);
    assert.ok(prompts.background.includes(setting), prompts.background);
    assert.match(prompts.left, /freestanding ornamental object/i);
  }
});

test('complete placed objects keep their identity out of the scenery whatever their details', async t => {
  for (const { direction, left, right } of [
    { direction: 'A tidal cave with green light. A copper diving bell with a round window and three riveted feet stands on the left. '
        + 'A separate coral throne with its complete base stands on the right.',
      left: 'a copper diving bell with a round window and three riveted feet', right: 'a coral throne with its complete base' },
    { direction: 'A tidal cave with green light. One copper diving bell with a chain is on the sand at lower left. One coral throne is on the sand at lower right.',
      left: 'one copper diving bell with a chain', right: 'one coral throne' },
    { direction: 'A tidal cave with green light. Copper diving bell with a chain at far left and a coral throne at far right, clean margins around each.',
      left: 'copper diving bell with a chain', right: 'a coral throne' },
    { direction: 'A tidal cave with green light. On the left stands a copper diving bell. On the far right a separate coral throne.',
      left: 'a copper diving bell', right: 'a coral throne' },
    { direction: 'A tidal cave with green light. Place a copper diving bell with a chain on the left. Put exactly one coral throne on the right.',
      left: 'a copper diving bell with a chain', right: 'one coral throne' },
    { direction: 'A tidal cave with green light. Keep just two props: a copper diving bell on the left and one coral throne on the far right.',
      left: 'a copper diving bell', right: 'one coral throne' },
  ]) {
    const prompts = await defaultLayerPrompts(t, direction);
    assert.ok(prompts.left.includes(`illustration of ${left}.`), prompts.left);
    assert.ok(prompts.right.includes(`illustration of ${right}.`), prompts.right);
    assert.match(prompts.background, /tidal cave with green light/i);
    for (const prompt of [prompts.background, prompts.frame]) {
      assert.doesNotMatch(prompt, /diving bell|throne|chain|just two|clean margins|far left|the sand/i);
    }
    for (const prompt of [prompts.left, prompts.right]) assert.doesNotMatch(prompt, /tidal cave/i);
  }
});

test('scenery directions drop frame geometry, layout notes and exclusions that would be painted', async t => {
  const { background, frame } = await defaultLayerPrompts(t,
    'A frosted greenhouse at midnight. A wide closed rectangular carved silver frame floats above the slate floor. '
    + 'Show four uninterrupted rails, with a thick continuous lower sill. Its empty opening shows the windows. '
    + 'Leave clear space between both subjects and the frame. Continuous slate floor under all three objects. '
    + 'Soft violet light, no lettering or symbols. No text, logos or buttons.');
  assert.match(background, /frosted greenhouse at midnight/i);
  assert.match(background, /continuous slate floor/i);
  assert.match(background, /soft violet light/i);
  const reference = background.slice(background.indexOf('reference'));
  assert.doesNotMatch(reference, /frame|rails?|sill|opening|subjects|objects|lettering|logos|symbols/i);
  assert.match(frame, /wide closed rectangular carved silver frame/i);
});

test('an unidentified prop asks for a concrete keepsake in the scene theme and art style', async t => {
  const prompts = await defaultLayerPrompts(t, 'A windy cliffside harbor slot game, cartoon style');
  for (const prompt of [prompts.left, prompts.right]) {
    assert.match(prompt, /^Cartoon style game asset illustration of one /);
    assert.match(prompt, /symbolizes this theme: A windy cliffside harbor/);
    assert.match(prompt, /plain flat light gray studio backdrop/);
    assert.doesNotMatch(prompt, /choose|omit|slot/i);
  }
  assert.notEqual(prompts.left, prompts.right);
  const plain = await defaultLayerPrompts(t, 'A windy cliffside harbor with a brass buoy on the left.');
  assert.match(plain.left, /^Stylized painted game asset illustration of a brass buoy\. /);
});

test('detailed approved layer directions stand alone after confirmation', async t => {
  const directions = [
    'An open salt terrace under a cloudy apricot sky, with continuous alabaster paving',
    'Brushed silver rails with inset blue enamel, etched wave patterns and rounded outer corners',
    'A cobalt ceramic kettle with a braided handle and a low hammered brass foot',
    'A small frosted lantern with a red glass globe and a dark patinated copper base',
  ];
  const ids = ['plate', 'frame', 'left', 'right'];
  const studio = 'One single object, shown whole from its top to its base, centered with clear empty space on every side, '
    + 'its height filling three quarters of the image, isolated on a plain flat light gray studio backdrop.';
  const expected = [
    'Paint an empty, unobstructed scenic environment edge to edge, with continuous ground and open foreground. '
      + `Omit foreground subjects, frames, reels, slot symbols, signage and text.\nApproved background: ${directions[0]}.`,
    'Paint one isolated, straight-on rectangular reel frame with four complete rails and all outer edges in view. '
      + 'Its single empty central opening has a 200:120 width-to-height ratio. '
      + 'In a 216 by 136 crop, place the opening 8 pixels from the left and 8 from the top. '
      + 'Fit the rail thicknesses to the approved margins of 8 top, 8 right, 8 bottom and 8 left pixels. '
      + 'Align all four inner rails to the opening edges. Use a plain solid neutral backdrop, also visible through the opening. '
      + `Omit scenery, props, reels, symbols and text.\nApproved frame: ${directions[1]}.`,
    `Stylized painted game asset illustration of ${directions[2]}. ${studio}`,
    `Stylized painted game asset illustration of ${directions[3]}. ${studio}`,
  ];
  const f = await confirmed(t, plan => {
    for (const [index, id] of ids.entries()) plan.elements.find(e => e.id === id)!.name = directions[index]!;
  }, `${artDirection} A green wooden reel frame with red lacquer. Center an ivory gateway over a 7 by 4 grid. Put a bronze astrolabe on the left.`);
  const w = worker(f, currentApproval);
  await w.turn();
  const job = w.read();
  const checkpoint = job.checkpoint;
  assert.ok(checkpoint && typeof checkpoint === 'object' && !Array.isArray(checkpoint));
  for (const [index, prompt] of expected.entries()) {
    const input = w.handler.input({ ...job, checkpoint: { ...checkpoint, previews: ids.slice(0, index) } });
    assert.ok('operation' in input && (input.operation.kind === 'inpaint' || input.operation.kind === 'regenerate'));
    assert.equal(input.operation.prompt, prompt);
  }
});

test('a new build with an opening touching the frame edge stops before sampling', async t => {
  const f = await fixture(t, plan => { plan.grid.opening.x = 52; });
  const w = worker(f);
  await w.until(() => w.read().state === 'blocked');
  assert.equal(w.calls.length, 0);
  assert.equal(f.state().jobs.find(j => j.id === f.id)!.result, null);
});

test('an independent frame reports a gap at the approved opening without flagging artistic differences', async t => {
  const f = await confirmed(t);
  const w = worker(f, currentApproval);
  damage(w, result => {
    const layer = result.layer;
    if (!layer?.opening || !layer.variant) return;
    const { width } = result.dimensions;
    for (let y = 0; y < 8; y++) for (let x = 60; x < 120; x++) {
      const pixel = y * width + x;
      layer.variant.alpha[pixel] = result.rgba[pixel * 4 + 3] = 0;
    }
  });
  await w.until(() => w.read().state === 'completed');
  const notes = f.state().chat.entries.map(entry => entry.message);
  assert.ok(notes.some(note => note.kind === 'issue' && note.elementId === 'frame' && /top.*rail/i.test(note.text)));
  assert.ok(!notes.some(note => note.kind === 'issue' && /Visible difference/.test(note.text)));
  assert.equal(w.calls.length, 4);
});

test('an ambiguous independent frame exhausts its own retry budget while keeping the completed plate', async t => {
  const f = await confirmed(t);
  const w = worker(f, currentApproval, (rgba, _width, { operation }) => {
    if (operation.kind === 'regenerate') rgba.fill(255);
  });
  await w.turn();
  await w.turn();
  const preview = f.state().jobs.find(j => j.id === f.id)!.result;
  assert.ok(preview?.kind === 'buildPreview');
  await w.until(() => w.read().state === 'blocked');
  assert.deepEqual(f.state().jobs.find(j => j.id === f.id)!.result, preview);
  assert.equal(w.scene().state, 'unbuilt');
  assert.equal(w.read().retries, 2);
  assert.equal(w.calls.length, 4);
  const frames = w.calls.slice(1);
  assert.ok(frames.every(({ workflow, operation }) => workflow.id === 'flux-artwork' && operation.kind === 'regenerate'
    && operation.region.width === 216));
  assert.equal(new Set(frames.map(call => call.seed)).size, 3);
});

test('Keep strokes stay inside independently generated pixels after applying and restoring a saved correction', async t => {
  const f = await confirmed(t);
  const w = worker(f, currentApproval);
  await w.until(() => w.read().state === 'completed');
  const { scope } = f;
  async function keep(db: Fixture['db'], root: string, attempt: number) {
    const scene = db.read(tx => openScene(tx, scope).scene);
    assert.ok(scene.state === 'built');
    const element = scene.hierarchy.elements.find(e => e.id === 'left');
    assert.ok(element?.kind === 'prop');
    const variant = scene.variants.find(v => v.id === element.variantId)!;
    const { id } = db.write(tx => requestRefinement(tx, scope, { requestId: 'keep-' + attempt,
      sourceId: variant.sourceId, maskId: variant.maskId!, payload: { kind: 'refine', elementId: element.id,
        revisionId: scene.revisionId, variantId: variant.id,
        change: { kind: 'mask', marks: [{ mode: 'keep', radius: 10, points: [{ x: 8, y: 95 }] }] },
      },
    }));
    const active = db === f.db ? w : worker({ ...f, db, root }, currentApproval);
    await active.turn(refinementHandler(db, root));
    const result = db.read(tx => snapshot(tx, scope.projectId).jobs.find(j => j.id === id)!.result);
    assert.ok(result?.kind === 'candidate');
    const saved = db.read(tx => getArtwork(tx, scope.projectId, result.variantId));
    assert.deepEqual(saved.variant.crop.region, { x: 6, y: 84, width: 40, height: 80 });
    db.write(tx => applyCandidate(tx, scope, { requestId: 'apply-keep-' + attempt, elementId: element.id,
      revisionId: scene.revisionId, variantId: variant.id, candidateId: result.variantId,
    }));
  }
  await keep(f.db, f.root, 1);
  const scene = w.scene();
  assert.ok(scene.state === 'built');
  const element = scene.hierarchy.elements.find(e => e.id === 'left');
  assert.ok(element?.kind === 'prop');
  const target = { elementId: element.id, revisionId: scene.revisionId, variantId: element.variantId };
  const color = f.db.write(tx => requestRefinement(tx, scope, {
    requestId: 'color', payload: { kind: 'refine', ...target, change: { kind: 'prompt', prompt: 'Make it blue' } },
  }));
  await w.turn(refinementHandler(f.db, f.root));
  const result = f.state().jobs.find(j => j.id === color.id)!.result;
  assert.ok(result?.kind === 'candidate');
  assert.equal(f.db.read(tx => getArtwork(tx, scope.projectId, result.variantId)).provider, 'local');
  f.db.write(tx => applyCandidate(tx, scope, { requestId: 'apply-color', ...target, candidateId: result.variantId }));
  const restored = await recovered(f);
  try { await keep(restored.db, restored.root, 2); }
  finally { restored.db.close(); }
});

test('current independent artwork keeps its exact grid, saved directions and repair methods', async t => {
  const f = await confirmed(t, plan => {
    plan.elements.find(e => e.id === 'right')!.name = 'Right subject';
  });
  const { db, store, scope, root } = f;
  const { projectId } = scope;
  let obscureOpening = true;
  const w = worker(f, currentApproval, (rgba, _width, { workflow, operation }) => {
    if (!obscureOpening || workflow.id !== 'flux-artwork' || operation.kind !== 'regenerate'
      || operation.region.width !== 216) return;
    // A fully opaque, uniform sample has neither an inner matte edge nor
    // an RGB seam the provider can register as an opening.
    rgba.fill(255);
    obscureOpening = false;
  });
  await w.turn();
  await w.turn();
  const preview = f.state().jobs.find(j => j.id === f.id)!.result;
  assert.ok(preview?.kind === 'buildPreview');
  assert.equal(preview.previews.length, 1);
  const firstPlate = db.read(tx => getArtwork(tx, projectId, preview.previews[0]!));
  assert.equal(firstPlate.variant.sourceId, firstPlate.variant.id);
  assert.deepEqual(await sharp((await store.read(projectId, firstPlate.variant.id)).bytes).raw().toBuffer(), plate);
  assert.equal(w.scene().state, 'unbuilt');

  const beforeFrame = w.read();
  const freshHandler = buildHandler(db, root, currentApproval);
  assert.deepEqual(freshHandler.input(beforeFrame), w.handler.input(beforeFrame));
  await w.turn(freshHandler);
  assert.equal(w.read().state, 'queued');
  assert.equal(w.read().stepRetries, 1);
  assert.deepEqual(f.state().jobs.find(j => j.id === f.id)!.result, preview);
  await w.until(() => w.read().state === 'completed', freshHandler);
  const [, frameFailure, frame, left, right] = w.calls;
  for (const [index, input] of [frameFailure!, frame!, left!, right!].entries()) {
    assert.deepEqual(input.workflow, { id: 'flux-artwork', version: 'v2' });
    assert.equal(input.operation.kind, 'regenerate');
    assert.equal(input.operation.prompt.includes(artDirection), index === 3);
    assert.ok(Number.isInteger(input.seed));
    assert.match(input.operation.prompt, index < 2 ? /four complete rails.*200:120.*Gilded frame/si
      : index === 2 ? /illustration of Left lantern\. One single object/i
      : /illustration of one decorated vessel.*symbolizes this theme/i);
    if (index < 2) assert.match(input.operation.prompt, /8 pixels from the left and 8 from the top.*8 top, 8 right, 8 bottom and 8 left/s);
  }
  assert.notEqual(frameFailure!.seed, frame!.seed);
  assert.deepEqual(frameFailure!.operation, frame!.operation);
  assert.equal(new Set(w.calls.map(call => call.seed)).size, 5);

  const scene = w.scene();
  assert.ok(scene.state === 'built');
  assert.deepEqual(scene.grid, f.payload.approval.grid);
  assert.equal(scene.grid.symbols.length, 15);
  const frameVariant = scene.variants.find(v => v.assetId === 'frame')!;
  const framePixels = await sharp((await store.read(projectId, frameVariant.id)).bytes).ensureAlpha().raw().toBuffer();
  for (let y = 8; y < 128; y++) {
    for (let x = 8; x < 208; x++) assert.equal(framePixels[(y * 216 + x) * 4 + 3], 0);
  }
  const prop = scene.variants.find(v => v.assetId === 'left')!;
  const propRecord = db.read(tx => getArtwork(tx, projectId, prop.id));
  assert.ok(prop.effects && prop.maskId);
  assert.deepEqual(propRecord.settings.operation, left!.operation);
  assert.equal(propRecord.settings.seed, left!.seed);
  const propSource = await sharp((await store.read(projectId, prop.sourceId)).bytes).raw().toBuffer();
  // The registered prop source contains only its generated crop. The old
  // frame's pixels from the concept would appear at this location in a stitch.
  assert.deepEqual([...propSource.subarray((25 * 320 + 53) * 4, (25 * 320 + 54) * 4)], [0, 0, 0, 255]);
  db.write(tx => editScene(tx, scope, { commandId: 'move-first', target: 'left', expectedRevision: scene.revisionId,
    edit: { type: 'MoveElement', position: { x: 100, y: 175 } } }));
  const moved = w.scene();
  assert.ok(moved.state === 'built');
  assert.deepEqual(moved.layouts.landscape.placements.right, scene.layouts.landscape.placements.right);

  const before = await renderBuild(store, scene);
  const after = await renderBuild(store, moved);
  const originalPropPixel = (110 * source.width + 26) * 4;
  const originalPlatePixel = [...plate.subarray(originalPropPixel, originalPropPixel + 4)];
  assert.notDeepEqual([...before.rgba.subarray(originalPropPixel, originalPropPixel + 4)], originalPlatePixel);
  assert.deepEqual([...after.rgba.subarray(originalPropPixel, originalPropPixel + 4)], originalPlatePixel);

  const repair = (elementId: string, strategy?: 'extract' | 'reconstruct') => db.write(tx => {
    const issueId = reportIssue(tx, projectId, f.id, { elementId, text: 'Inspect this artwork.' });
    const action = { kind: 'retryElement', elementId, issueId, ...(strategy && { strategy }) } as const;
    const { id } = changeJob(tx, projectId, f.id, { ...action, requestId: `repair-${elementId}-${strategy ?? 'saved'}` });
    freezeRetry(tx, scope, id, { ...action, jobId: f.id });
    return { id, spec: frozen(tx, projectId, id) };
  });
  const repeat = repair('left');
  assert.deepEqual(repeat.spec.workflow, left!.workflow);
  assert.deepEqual(repeat.spec.operation, left!.operation);
  await w.turn(refinementHandler(db, root));
  const candidate = f.state().jobs.find(j => j.id === repeat.id)!.result;
  assert.ok(candidate?.kind === 'candidate');
  assert.deepEqual(w.scene(), moved);
  const extraction = repair('left', 'extract');
  assert.deepEqual(extraction.spec.workflow, { id: 'biref-cut', version: 'v4' });
  assert.equal(extraction.spec.operation.kind, 'extract');
  assert.equal(extraction.spec.operation.sourceId, prop.sourceId);
  const fallback = repair('plate', 'reconstruct');
  assert.deepEqual(fallback.spec.workflow, { id: 'flux-plate', version: 'v6' });
  assert.equal(fallback.spec.operation.kind, 'inpaint');
  assert.equal(fallback.spec.operation.sourceId, conceptId);

  const { db: reopened, root: restored } = await recovered(f);
  try {
    const saved = reopened.read(tx => openScene(tx, scope).scene);
    assert.deepEqual(saved, moved);
    assert.ok(saved.state === 'built');
    assert.deepEqual((await renderBuild(artworkStore(reopened, restored), saved)).rgba, after.rgba);
    assert.deepEqual(reopened.read(tx => getJob(tx, projectId, f.id))?.checkpoint, w.read().checkpoint);
    assert.deepEqual(reopened.read(tx => frozen(tx, projectId, fallback.id)), fallback.spec);
  } finally { reopened.close(); }

  const refine = refinementHandler(db, root);
  await w.turn(refine);
  await w.turn(refine);
  for (const { id, spec } of [extraction, fallback]) {
    const result = f.state().jobs.find(j => j.id === id)!.result;
    assert.ok(result?.kind === 'candidate');
    assert.deepEqual(db.read(tx => getArtwork(tx, projectId, result.variantId)).workflow, spec.workflow);
  }
  assert.deepEqual(w.scene(), moved);
});

test('exhausted artwork retries unlock Edit Plan and a new confirmation', async t => {
  const f = await confirmed(t);
  const { db, project, scope: { projectId }, payload: { approval: plan } } = f;
  const failed = worker(f, currentApproval);
  damage(failed, r => { if (r.layer?.variant?.effects) delete r.layer.variant; });
  await failed.until(() => ['blocked', 'failed'].includes(failed.read().state));
  assert.equal(db.read(tx => concepts(tx, projectId).current?.canEdit), true);
  const next = db.write(tx => {
    const draft = editPlan(tx, project, plan.approvalId);
    return confirm(tx, project, { conceptId, planRevision: draft.plan.planRevision, source, requestId: 'again' }, true);
  });
  const active = worker({ ...f, id: next.job!.id, payload: next.frozen }, currentApproval);
  await active.until(() => active.read().state === 'completed');
  assert.equal(active.scene().state, 'built');
  assert.equal(db.read(tx => concepts(tx, projectId).current?.canEdit), false);
});

test('the first probe reports a missing dependency without dispatching', async t => {
  const f = await confirmed(t);
  const w = worker(f, currentApproval);
  w.provider.probe = async () => 'missing_dependency';
  await w.until(() => w.read().state === 'blocked');
  assert.equal(w.calls.length, 0);
  const last = f.state().chat.entries.at(-1)!.message;
  assert.ok(last.kind === 'summary' && /dependency/i.test(last.text));
});

test('losing a dependency at the build recheck reports recovery and preserves the plate preview', async t => {
  const f = await confirmed(t);
  const w = worker(f, currentApproval);
  const result = () => f.state().jobs.find(job => job.id === f.id)!.result;
  await w.until(() => result()?.kind === 'buildPreview');
  const preview = result();
  assert.ok(preview?.kind === 'buildPreview' && preview.previews.length === 1);

  const { origin, fake, requests, uploads } = await endpoint(t, painting, 'flux1-dev-fp8.safetensors');
  const creative = creativeWorker(f.db, f.root);
  const provider = creative.provider(origin);
  await runTurn(f.db, {
    ...provider,
    run(input, signal) {
      // The first probe succeeded and the frame step now holds a running claim.
      fake.weights = false;
      return provider.run(input, signal);
    },
  }, creative.handler);

  assert.equal(requests.filter(r => r.pathname === '/models/rmbg').length, 2);
  assert.equal(uploads.length, 0);
  assert.equal(requests.some(r => r.pathname === '/prompt'), false);
  assert.equal(w.read().state, 'blocked');
  assert.equal(w.read().blockedReason, 'missing_dependency');
  assert.deepEqual(result(), preview);
  const last = f.state().chat.entries.at(-1)!;
  assert.equal(last.jobId, f.id);
  assert.deepEqual(last.message, { kind: 'summary',
    text: buildDependencyUnavailable + ' Build stopped. Completed previews are saved.' });
});

test('only an unexpired reservation for this exact frozen approval can explain a stop', async t => {
  const f = await confirmed(t);
  const w = worker(f, currentApproval);
  await w.turn();
  f.db.write(tx => {
    const first = reserveNext(tx, 100)!;
    settle(tx, first, { kind: 'offline' }, w.handler, 101);
    const job = reserveNext(tx, 2000)!;
    assert.equal(job.state, 'waiting');
    assert.deepEqual(reservedApproval(tx, job, 2001), job.payload);
    assert.equal(currentApproval(tx, job), undefined);
    for (const change of [{ claim: first.claim }, { projectId: 'another' }, { id: 'another' },
      { attempt: job.attempt + 1 }, { reservedUntil: job.reservedUntil + 1 }, { payload: {} }]) {
      assert.equal(reservedApproval(tx, { ...job, ...change }, 2001), undefined);
    }
    assert.equal(reservedApproval(tx, job, job.reservedUntil), undefined);
    tx.run("UPDATE concept_approvals SET frozen = json_set(frozen, '$.approval.planRevision', 99)");
    assert.equal(reservedApproval(tx, job, 2001), undefined);
  });
});

for (const reason of ['expired', 'cancelled', 'superseded']) {
  test(reason + ' probes cannot notify the artist', async t => {
    const f = await confirmed(t);
    const w = worker(f, currentApproval);
    await w.turn();
    const before = f.state().chat;
    f.db.write(tx => {
      const reservation = reserveNext(tx, 100)!;
      assert.equal(currentApproval(tx, reservation), undefined);
      if (reason === 'cancelled') controlJob(tx, f.scope.projectId, f.id, { kind: 'cancel' });
      if (reason === 'superseded') tx.run('UPDATE concept_approvals SET superseded = 1');
      settle(tx, reservation, { kind: 'blocked' }, w.handler, reason === 'expired' ? reservation.reservedUntil : 101);
    });
    assert.deepEqual(f.state().chat, before);
    assert.equal(w.scene().state, 'unbuilt');
  });
}

test('losing a commit response never quarantines a committed plate', async t => {
  const f = await fixture(t);
  const w = worker(f);
  await w.turn();
  const { write } = f.db;
  let published = false;
  const uncertain = {
    ...f.db,
    write<T>(work: Parameters<typeof write<T>>[0]) {
      const result = write(work);
      if (published) {
        published = false;
        throw new Error('lost commit response');
      }
      return result;
    },
  };
  await assert.rejects(runTurn(uncertain, w.provider, {
    ...w.handler, publish(tx, job, step) {
      w.handler.publish(tx, job, step);
      published = true;
    },
  }), /lost commit response/);
  const result = f.state().jobs[0]!.result;
  assert.ok(result?.kind === 'buildPreview');
  assert.equal((await f.store.read(f.scope.projectId, result.previews[0]!)).width, 320);
  assert.equal(w.read().state, 'queued');
});

// Retries one built layer through the worker, as "Retry element" does, and returns the flags it publishes.
async function retryLayer(f: Fixture, w: ReturnType<typeof worker>, elementId: string, strategy: 'extract' | 'inpaint') {
  const { projectId } = f.scope;
  const id = f.db.write(tx => {
    const issueId = reportIssue(tx, projectId, f.id, { elementId, text: 'Inspect this layer.' });
    const action = { kind: 'retryElement', elementId, issueId, strategy } as const;
    const job = changeJob(tx, projectId, f.id, { ...action, requestId: 'retry-' + elementId });
    freezeRetry(tx, f.scope, job.id, { ...action, jobId: f.id });
    return job.id;
  });
  await w.turn(refinementHandler(f.db, f.root));
  assert.equal(f.state().jobs.find(job => job.id === id)!.state, 'completed');
  return flags(f, id, elementId);
}

function flags(f: Fixture, jobId: string, elementId: string) {
  return f.state().chat.entries.filter(entry => entry.jobId === jobId).map(entry => entry.message)
    .filter(m => m.kind === 'issue').filter(m => m.elementId === elementId).map(m => m.text);
}

test('a repair of a newly built frame by the saved method or Regenerate repeats its build request', async t => {
  const f = await confirmed(t);
  const w = worker(f, currentApproval);
  await w.until(() => w.read().state === 'completed');
  const { projectId } = f.scope;
  const scene = w.scene();
  assert.ok(scene.state === 'built');
  const variantId = scene.variants.find(v => v.assetId === 'frame')!.id;
  const [built, ...others] = w.calls.filter(({ operation }) =>
    operation.kind === 'regenerate' && operation.region.width === 216);
  assert.ok(built && !others.length);
  for (const strategy of [undefined, 'regenerate'] as const) {
    const spec = f.db.write(tx => {
      const issueId = reportIssue(tx, projectId, f.id, { elementId: 'frame', text: 'Inspect this layer.' });
      const action = { kind: 'retryElement', elementId: 'frame', issueId, ...(strategy && { strategy }) } as const;
      const { id } = changeJob(tx, projectId, f.id, { ...action, requestId: 'retry-' + (strategy ?? 'saved') });
      freezeRetry(tx, f.scope, id, { ...action, jobId: f.id });
      return { id, ...frozen(tx, projectId, id) };
    });
    assert.equal(spec.prior!.id, variantId);
    assert.deepEqual(spec.workflow, built.workflow);
    assert.deepEqual(spec.operation, built.operation);
    const calls = w.calls.length;
    await w.turn(refinementHandler(f.db, f.root));
    assert.deepEqual(w.calls.slice(calls).map(({ workflow, operation }) => ({ workflow, operation })),
      [{ workflow: built.workflow, operation: built.operation }]);
    assert.equal(f.state().jobs.find(job => job.id === spec.id)!.state, 'completed');
  }
});

test('a build calls an absent rail a gap, and only a frame retry says it may be missing', async t => {
  const f = await confirmed(t);
  // Neither the matte nor the painted picture has a top rail, so extraction can't restore one.
  const w = worker(f, currentApproval, (rgba, width, { operation }) => {
    if (operation.kind === 'extract' && operation.region.width === 216) rgba.fill(0, 0, 8 * width * 4);
  });
  damage(w, ({ rgba, layer }) => {
    if (layer?.operation.kind !== 'regenerate' || !layer.opening || !layer.variant) return;
    const { alpha, unmasked } = layer.variant;
    alpha.fill(0, 0, 8 * 216);
    rgba.fill(0, 0, 8 * 216 * 4);
    for (let i = 0; i < 8 * 216; i++) unmasked.set([0, 0, 0, 255], i * 4);
  });
  await w.until(() => w.read().state === 'completed');
  assert.deepEqual(flags(f, f.id, 'frame'),
    ['The top frame rail may have a gap along the approved opening. Inspect this edge or retry the frame.']);
  assert.deepEqual(await retryLayer(f, w, 'frame', 'extract'),
    ['The top frame rail may be missing. Compare with the concept or retry using Regenerate frame.']);
});

test('extracting a frame again restores its rails and says so, and a build does not', async t => {
  const f = await confirmed(t);
  // Leave the same hole in the top rail of the build's matte and the extraction's matte.
  const w = worker(f, currentApproval, (rgba, width, { operation }) => {
    if (operation.kind !== 'extract' || operation.region.width !== 216) return;
    for (let y = 0; y < 8; y++) rgba.fill(0, (y * width + 60) * 4, (y * width + 120) * 4);
  });
  damage(w, ({ rgba, layer }) => {
    if (layer?.operation.kind !== 'regenerate' || !layer.opening || !layer.variant) return;
    for (let y = 0; y < 8; y++) for (let x = 60; x < 120; x++) {
      const pixel = y * 216 + x;
      layer.variant.alpha[pixel] = rgba[pixel * 4 + 3] = 0;
    }
  });
  await w.until(() => w.read().state === 'completed');
  assert.deepEqual(flags(f, f.id, 'frame'),
    ['The top frame rail may have a gap along the approved opening. Inspect this edge or retry the frame.']);
  assert.deepEqual(await retryLayer(f, w, 'frame', 'extract'),
    ['Parts of the frame rails were restored automatically. Check all four edges against the concept or retry using Regenerate frame.']);
});

test('a build never flags a smooth or repaired background patch, and Regenerate entire background flags both', async t => {
  const f = await confirmed(t);
  // Grain everywhere except two flat patches where the props stood. The
  // right one also stands out, so the background retry repairs it.
  const w = worker(f, currentApproval, (rgba, width, { operation }) => {
    if (operation.kind !== 'inpaint') return;
    for (let y = 0; y < source.height; y++) for (let x = 0; x < width; x++) {
      const flat = y >= 84 && y < 164 && (x >= 6 && x < 46 ? 100 : x >= 274 && x < 314 ? 200 : 0);
      const i = (y * width + x) * 4;
      rgba.fill(flat || ((x + y) % 2 ? 80 : 120), i, i + 3);
    }
  });
  await w.until(() => w.read().state === 'completed');
  assert.deepEqual(flags(f, f.id, 'plate'), []);
  const last = f.state().chat.entries.at(-1)!.message;
  assert.ok(last.kind === 'summary');
  assert.equal(last.text, 'Scene ready for editing. Inspect the new background. Compare the assembly with the approved concept.');
  const found = await retryLayer(f, w, 'plate', 'inpaint');
  assert.deepEqual(w.calls.at(-1)!.workflow, { id: 'flux-empty', version: 'v2' });
  assert.deepEqual(found, [
    'Check this unusually smooth rectangle in the background. Compare with the surrounding scenery or Retry element.',
    'Check the repaired background texture for seams or repeated details.',
  ]);
});

// The build with a gap in its frame has saved its scene, but its last step hasn't run.
async function assembled(t: TestContext) {
  const f = await confirmed(t);
  const w = worker(f, currentApproval);
  damage(w, ({ rgba, layer }) => {
    if (!layer?.opening || !layer.variant) return;
    layer.variant.alpha.fill(0, 0, 8 * 216);
    rgba.fill(0, 0, 8 * 216 * 4);
  });
  await w.until(() => f.state().jobs.find(job => job.id === f.id)!.result?.kind === 'build');
  assert.equal(w.read().state, 'queued');
  return { f, w };
}

for (const [reason, text] of [
  ['missing_dependency', buildDependencyUnavailable + ' Review stopped. Keep editing and compare flagged regions.'],
  [undefined, 'Review incomplete. Keep editing and compare flagged regions.'],
] as const) {
  test('a build that stops after its scene is saved keeps the scene and says: ' + text, async t => {
    const { f, w } = await assembled(t);
    const before = w.scene();
    f.db.write(tx => {
      const now = Date.now();
      const claim = claimNext(tx, now)!;
      assert.equal(claim.id, f.id);
      settle(tx, claim, { kind: 'blocked', ...(reason && { reason }) }, w.handler, now);
    });
    assert.equal(w.read().state, 'blocked');
    assert.equal(before.state, 'built');
    assert.deepEqual(w.scene(), before);
    assert.equal(flags(f, f.id, 'frame').length, 1);
    const last = f.state().chat.entries.at(-1)!.message;
    assert.ok(last.kind === 'summary');
    assert.equal(last.text, text);
  });
}

test('cancelling after the scene is saved keeps it, and Chat adds the request but no summary or flags', async t => {
  const { f, w } = await assembled(t);
  const before = w.scene();
  const chat = f.state().chat.entries.length;
  f.db.write(tx => changeJob(tx, f.scope.projectId, f.id, { kind: 'cancel' }));
  assert.equal(await w.turn(), false);
  assert.equal(w.read().state, 'cancelled');
  assert.equal(before.state, 'built');
  assert.deepEqual(w.scene(), before);
  const { entries } = f.state().chat;
  assert.deepEqual(entries.slice(chat).map(entry => entry.message), [{ kind: 'action', action: { kind: 'cancel' } }]);
  // The frame's rail gap was never reported, neither with the scene nor after it.
  assert.deepEqual(entries.filter(entry => entry.jobId === f.id).map(entry => entry.message.kind), ['action', 'action']);
});
