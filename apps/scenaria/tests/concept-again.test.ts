import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { copyFile, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import fsPromises from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import sharp from 'sharp';
import { z } from 'zod';
import { artworkStore, getArtwork } from '../../../libs/scenaria/artwork/index.ts';
import { concepts, currentApproval } from '../../../libs/scenaria/concepts/index.ts';
import {
  ConceptDraft, ConceptState, JobSnapshot, StartedConcept, type ImageOperations,
} from '../../../libs/scenaria/contracts/index.ts';
import { replay, snapshot } from '../../../libs/scenaria/jobs/index.ts';
import { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { listProjects } from '../../../libs/scenaria/projects/index.ts';
import { claimNext } from '../../../libs/scenaria/queue/index.ts';
import { initialize } from '../../../libs/scenaria/revisions/index.ts';
import { isSplitPlan } from '../../../libs/scenaria/splits/saved.ts';
import { promiseOf } from '../../../libs/scenaria/testing/async.ts';
import { backupPoint, restorePoint, validateInventory, type PrivateStore } from '../hosted/recovery.ts';
import { conceptHandler } from '../worker/concepts.ts';
import { runTurn } from '../worker/runner.ts';
import { conceptFixture } from './concept-fixture.ts';
import { bodyOf, ProjectBody } from './response.ts';
import { seedArtwork } from './revision-fixture.ts';

const prompt = '  A garden pond\n at dusk.  ';
const dimensions = { width: 320, height: 192 };
const conceptPayload = { kind: 'concept' as const, prompt, dimensions, references: [] };

const provider: ImageOperations = {
  available(workflow) { return promiseOf(() => workflow.id === 'flux-concept' && workflow.version === 'v1'); },
  async run({ requestId, workflow, operation }) {
    assert.equal(operation.kind, 'concept');
    const rgba = new Uint8Array(operation.dimensions.width * operation.dimensions.height * 4).fill(180);
    const png = await sharp(rgba, { raw: { ...operation.dimensions, channels: 4 } }).png().toBuffer();
    const ids = { requestId, workflow, dimensions: operation.dimensions, provider: 'fixture', model: 'test' };
    return { ...ids, rgba, png, provenance: { ...ids, prompt: operation.prompt, references: operation.references, instructions: operation.instructions, seed: 7, settings: {} } };
  },
};

function memoryStore(dir: string): PrivateStore {
  return {
    async put(key, source) {
      const target = join(dir, key);
      await mkdir(join(target, '..'), { recursive: true });
      await copyFile(source, target);
    },
    async get(key, destination) {
      await copyFile(join(dir, key), destination);
    },
  };
}

async function setup(t: TestContext, splitEnabled = true) {
  const f = await conceptFixture(true, splitEnabled ? () => Promise.resolve({ status: 'ready', missingFiles: [] }) : undefined);
  t.after(() => f.close());
  const started = bodyOf(await f.request('/concepts', { requestId: 'seed-concept', payload: conceptPayload }), StartedConcept);
  await runTurn(f.worker, provider, conceptHandler(f.worker, f.artworkRoot, splitEnabled));
  const state = bodyOf(await f.request(`/projects/${started.project.projectId}/concepts`), ConceptState);
  const conceptId = state.directions[0]!.plan.conceptId;
  return { ...f, source: started.project, conceptId };
}

void test('creates a new project from a concept with three-layer plan, preserved prompt, exact pixels, and finished job shape', async t => {
  const f = await setup(t, true);
  const beforeFiles = await readdir(f.artworkRoot);
  const created = await f.request(`/projects/${f.source.projectId}/concepts/project`, {
    requestId: 'again-1', conceptId: f.conceptId,
  });
  assert.equal(created.statusCode, 201);
  const { project, job } = bodyOf(created, StartedConcept);
  assert.notEqual(project.projectId, f.source.projectId);
  assert.notEqual(project.sceneId, f.source.sceneId);
  assert.equal(project.name, 'A garden pond at dusk.');
  assert.equal(job.state, 'completed');
  assert.equal(job.progress, 1);
  assert.equal(job.result?.kind, 'concept');

  const newConcepts = bodyOf(await f.request(`/projects/${project.projectId}/concepts`), ConceptState);
  assert.equal(newConcepts.current, null);
  assert.equal(newConcepts.directions.length, 1);
  const draft = newConcepts.directions[0]!;
  assert.ok(isSplitPlan(draft.plan));
  assert.deepEqual(draft.uncertain, ['reels']);
  assert.deepEqual(draft.plan.source, dimensions);
  assert.notEqual(draft.plan.conceptId, f.conceptId);

  const jobs = bodyOf(await f.request(`/projects/${project.projectId}/jobs`), JobSnapshot);
  assert.equal(jobs.jobs.length, 1);
  assert.equal(jobs.chat.entries.length, 1);
  assert.deepEqual(jobs.chat.entries[0]?.message, { kind: 'prompt', prompt });

  // Server-only new project ID: client-supplied projectId is rejected.
  assert.equal((await f.request(`/projects/${f.source.projectId}/concepts/project`, {
    requestId: 'reject-id', conceptId: f.conceptId, projectId: '00000000-0000-4000-8000-000000000099',
  })).statusCode, 400);

  // Event journal records standard job/chat/result events matching enqueueCompleted for older readers.
  const events = f.worker.read(tx => replay(tx, project.projectId, 0));
  assert.deepEqual(events?.map(e => e.event), [
    { type: 'job', jobId: job.id, state: 'completed', progress: 1 },
    { type: 'chat', jobId: job.id, requestId: 'again-1', attempt: 1, message: { kind: 'prompt', prompt } },
    { type: 'result', jobId: job.id, result: { kind: 'concept', conceptId: draft.plan.conceptId } },
  ]);

  const oldBytes = (await f.request(`/projects/${f.source.projectId}/files/${f.conceptId}`)).rawPayload;
  const newBytes = (await f.request(`/projects/${project.projectId}/files/${draft.plan.conceptId}`)).rawPayload;
  assert.deepEqual(newBytes, oldBytes);

  const afterFiles = await readdir(f.artworkRoot);
  assert.equal(afterFiles.length, beforeFiles.length + 1);
  assert.ok(afterFiles.every(name => !name.startsWith('quarantine-')));
  assert.equal(bodyOf(await f.request('/projects'), z.array(ProjectBody)).length, 2);
});

void test('works from a finished scene and leaves the original scene untouched', async t => {
  const f = await setup(t, false);
  const state = bodyOf(await f.request(`/projects/${f.source.projectId}/concepts`), ConceptState);
  const draft = state.directions[0]!;
  const seeded = await seedArtwork(f.worker, f.dir, f.source.projectId, f.source.sceneId);
  const saved = bodyOf(await f.request(`/projects/${f.source.projectId}/concepts/draft`, {
    ...draft, plan: { ...draft.plan, roots: seeded.plan.roots, elements: seeded.plan.elements, grid: seeded.plan.grid },
  }), ConceptDraft);
  await f.request(`/projects/${f.source.projectId}/concepts/confirm`, {
    requestId: 'confirm-scene', conceptId: f.conceptId, planRevision: saved.plan.planRevision, source: saved.plan.source,
  });
  const attempt = f.worker.write(tx => claimNext(tx, Date.now()))!;
  f.worker.write(tx => {
    const current = currentApproval(tx, attempt)!;
    const document = seeded.command.document;
    document.layouts.landscape.size = saved.plan.source;
    initialize(tx, { ownerId: f.owner, projectId: f.source.projectId }, current.approval,
      { ...seeded.command, approvalId: saved.plan.approvalId, planRevision: saved.plan.planRevision, document }, 'scene');
  });
  const reconnect = await f.disconnect();
  await reconnect(true, true);

  const created = await f.request(`/projects/${f.source.projectId}/concepts/project`, {
    requestId: 'from-scene', conceptId: f.conceptId,
  });
  assert.equal(created.statusCode, 201);
  const { project } = bodyOf(created, StartedConcept);
  const newConcepts = bodyOf(await f.request(`/projects/${project.projectId}/concepts`), ConceptState);
  assert.ok(isSplitPlan(newConcepts.directions[0]!.plan));
  assert.equal(newConcepts.directions[0]!.jobId, bodyOf(created, StartedConcept).job.id);
});

void test('deduplicates concurrent and sequential retries before file creation and rejects conflicting reuse', async t => {
  const f = await setup(t, true);
  const beforeFiles = await readdir(f.artworkRoot);
  const [first, second] = await Promise.all([
    f.request(`/projects/${f.source.projectId}/concepts/project`, { requestId: 'dup-req', conceptId: f.conceptId }),
    f.request(`/projects/${f.source.projectId}/concepts/project`, { requestId: 'dup-req', conceptId: f.conceptId }),
  ]);
  assert.equal(first.statusCode, 201);
  assert.equal(second.statusCode, 201);
  assert.deepEqual(first.json(), second.json());

  const sequential = await f.request(`/projects/${f.source.projectId}/concepts/project`, {
    requestId: 'dup-req', conceptId: f.conceptId,
  });
  assert.equal(sequential.statusCode, 201);
  assert.deepEqual(sequential.json(), first.json());

  const afterFiles = await readdir(f.artworkRoot);
  assert.equal(afterFiles.length, beforeFiles.length + 1);
  assert.ok(afterFiles.every(name => !name.startsWith('quarantine-')));
  assert.equal(f.worker.read(tx => listProjects(tx, f.owner)).length, 2);

  // Reusing the same requestId for another concept or project creation conflicts,
  // even when prompt and dimensions match.
  const samePromptConcept = bodyOf(await f.request('/concepts', {
    requestId: 'other-seed', payload: conceptPayload,
  }), StartedConcept);
  await runTurn(f.worker, provider, conceptHandler(f.worker, f.artworkRoot, true));
  const otherState = bodyOf(await f.request(`/projects/${samePromptConcept.project.projectId}/concepts`), ConceptState);
  const otherConceptId = otherState.directions[0]!.plan.conceptId;
  assert.equal((await f.request(`/projects/${samePromptConcept.project.projectId}/concepts/project`, {
    requestId: 'dup-req', conceptId: otherConceptId,
  })).statusCode, 409);

  // Reusing a requestId from normal POST /concepts (with matching prompt and dimensions) also conflicts.
  assert.equal((await f.request(`/projects/${f.source.projectId}/concepts/project`, {
    requestId: 'other-seed', conceptId: f.conceptId,
  })).statusCode, 409);

  // Concurrent requests with the same requestId but different source concepts: one succeeds, the other conflicts.
  const [c1, c2] = await Promise.all([
    f.request(`/projects/${f.source.projectId}/concepts/project`, { requestId: 'race-diff', conceptId: f.conceptId }),
    f.request(`/projects/${samePromptConcept.project.projectId}/concepts/project`, { requestId: 'race-diff', conceptId: otherConceptId }),
  ]);
  assert.deepEqual([c1.statusCode, c2.statusCode].sort(), [201, 409]);

  // Identical retry after server restart still deduplicates without creating files.
  const reconnect = await f.disconnect();
  await reconnect(true, true);
  const afterRestartFiles = await readdir(f.artworkRoot);
  const afterRestart = await f.request(`/projects/${f.source.projectId}/concepts/project`, {
    requestId: 'dup-req', conceptId: f.conceptId,
  });
  assert.equal(afterRestart.statusCode, 201);
  assert.deepEqual(afterRestart.json(), first.json());
  assert.deepEqual(await readdir(f.artworkRoot), afterRestartFiles);
});

void test('denies unauthenticated, cross-account, and split-disabled requests without side effects', async t => {
  const f = await setup(t, true);
  const guest = await f.guest();
  assert.equal((await guest(`/projects/${f.source.projectId}/concepts/project`, {
    requestId: 'guest-req', conceptId: f.conceptId,
  })).statusCode, 401);

  const other = await f.signIn('other-user');
  assert.equal((await other.request(`/projects/${f.source.projectId}/concepts/project`, {
    requestId: 'cross-req', conceptId: f.conceptId,
  })).statusCode, 404);
  assert.equal(f.worker.read(tx => listProjects(tx, other.owner)).length, 0);

  // Disable splitting and verify refusal.
  const reconnect = await f.disconnect();
  await reconnect(true, false);
  const beforeFiles = await readdir(f.artworkRoot);
  const refused = await f.request(`/projects/${f.source.projectId}/concepts/project`, {
    requestId: 'off-req', conceptId: f.conceptId,
  });
  assert.equal(refused.statusCode, 400);
  assert.deepEqual(await readdir(f.artworkRoot), beforeFiles);
  assert.equal(f.worker.read(tx => listProjects(tx, f.owner)).length, 1);
});

void test('session revocation during staging aborts with 401 and publishes no project', async t => {
  const f = await setup(t, true);
  const row = f.worker.read(tx => tx.get('SELECT batch, slot FROM artwork_files WHERE project = ? AND id = ?',
    f.source.projectId, f.conceptId))!;
  const filePath = join(f.artworkRoot, String(row.batch), String(row.slot));
  const originalReadFile = fsPromises.readFile;
  let revoked = false;
  Reflect.set(fsPromises, 'readFile', async (
    path: Parameters<typeof originalReadFile>[0],
    options?: Parameters<typeof originalReadFile>[1],
  ) => {
    const result = options === undefined ? await originalReadFile(path) : await originalReadFile(path, options);
    if (!revoked && path === filePath) {
      revoked = true;
      f.worker.write(tx => tx.run('DELETE FROM sessions'));
    }
    return result;
  });
  t.after(() => { Reflect.set(fsPromises, 'readFile', originalReadFile); });

  const response = await f.request(`/projects/${f.source.projectId}/concepts/project`, {
    requestId: 'revoked-during-stage', conceptId: f.conceptId,
  });
  assert.equal(revoked, true);
  assert.equal(response.statusCode, 401);
  assert.equal(f.worker.read(tx => listProjects(tx, f.owner)).length, 1);
});

void test('private-dev enforces generation user (503), splitConcepts off (400), and splitConcepts on (201)', async t => {
  const { randomBytes } = await import('node:crypto');
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const { hash } = await import('@node-rs/argon2');
  const { insertAccount } = await import('../../../libs/scenaria/projects/index.ts');
  const { createApi } = await import('../api/http.ts');
  const { SessionToken } = await import('./response.ts');

  const dir = mkdtempSync(join(tmpdir(), 'scenaria-pd-again-'));
  const db = openDatabase(join(dir, 'db.sqlite'));
  const artworkRoot = join(dir, 'art');
  const editor = join(dir, 'dist/harness');
  mkdirSync(join(editor, 'assets'), { recursive: true });
  writeFileSync(join(dir, 'REVISION'), '0123456789abcdef0123456789abcdef01234567\n');
  writeFileSync(join(editor, 'index.html'), '<script type="module" src="/assets/app-Bz57_P9-.js"></script>');
  writeFileSync(join(editor, 'assets/app-Bz57_P9-.js'), 'export {}');

  const origin = 'https://dev.example';
  const key = randomBytes(32);
  let app = await createApi({
    db, origin, key, artworkRoot,
    privateDevRoot: dir, privateDevGenerationUser: 'editor', splitConcepts: true,
  });
  t.after(async () => {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const passwordHash = await hash('test');
  const artistId = db.write(tx => insertAccount(tx, 'artist', passwordHash));
  db.write(tx => insertAccount(tx, 'editor', passwordHash));

  async function loginAs(username: string) {
    const guest = await app.inject('/session');
    const login = await app.inject({
      url: '/session', method: 'POST',
      headers: { origin, cookie: String(guest.headers['set-cookie']).split(';')[0]!, 'x-csrf-token': bodyOf(guest, SessionToken).csrfToken },
      payload: { username, password: 'test' },
    });
    assert.equal(login.statusCode, 200);
    return { origin, cookie: String(login.headers['set-cookie']).split(';')[0]!, 'x-csrf-token': bodyOf(login, SessionToken).csrfToken };
  }

  const editorHeaders = await loginAs('editor');
  const started = bodyOf(await app.inject({
    url: '/concepts', method: 'POST', headers: editorHeaders,
    payload: { requestId: 'pd-seed', payload: conceptPayload },
  }), StartedConcept);
  await runTurn(db, provider, conceptHandler(db, artworkRoot, true));
  const state = ConceptState.parse((await app.inject({
    url: `/projects/${started.project.projectId}/concepts`, headers: editorHeaders,
  })).json());
  const pdConceptId = state.directions[0]!.plan.conceptId;

  // Disabled account gets 503.
  const artistHeaders = await loginAs('artist');
  const blocked = await app.inject({
    url: `/projects/${started.project.projectId}/concepts/project`, method: 'POST',
    headers: artistHeaders, payload: { requestId: 'pd-off', conceptId: pdConceptId },
  });
  assert.equal(blocked.statusCode, 503);
  assert.equal(db.read(tx => listProjects(tx, artistId)).length, 0);

  // Allowed account with splitConcepts on gets 201.
  const allowed = await app.inject({
    url: `/projects/${started.project.projectId}/concepts/project`, method: 'POST',
    headers: editorHeaders, payload: { requestId: 'pd-on', conceptId: pdConceptId },
  });
  assert.equal(allowed.statusCode, 201);

  // Allowed account with splitConcepts off gets 400.
  await app.close();
  app = await createApi({
    db, origin, key, artworkRoot,
    privateDevRoot: dir, privateDevGenerationUser: 'editor', splitConcepts: false,
  });
  const editorOffHeaders = await loginAs('editor');
  const refused = await app.inject({
    url: `/projects/${started.project.projectId}/concepts/project`, method: 'POST',
    headers: editorOffHeaders, payload: { requestId: 'pd-split-off', conceptId: pdConceptId },
  });
  assert.equal(refused.statusCode, 400);
});

void test('missing or damaged picture writes nothing and failed commit quarantines staged files with no partial project', async t => {
  const f = await setup(t, true);
  const row = f.worker.read(tx => tx.get('SELECT batch, slot FROM artwork_files WHERE project = ? AND id = ?',
    f.source.projectId, f.conceptId))!;
  const filePath = join(f.artworkRoot, String(row.batch), String(row.slot));
  const originalBytes = (await f.request(`/projects/${f.source.projectId}/files/${f.conceptId}`)).rawPayload;

  // 1. Corrupt bytes -> digest mismatch -> refused before any file creation.
  await writeFile(filePath, Buffer.from('corrupt'));
  const beforeCorrupt = await readdir(f.artworkRoot);
  assert.equal((await f.request(`/projects/${f.source.projectId}/concepts/project`, {
    requestId: 'corrupt-req', conceptId: f.conceptId,
  })).statusCode, 400);
  assert.deepEqual(await readdir(f.artworkRoot), beforeCorrupt);
  assert.equal(f.worker.read(tx => listProjects(tx, f.owner)).length, 1);

  // 2. Missing file -> refused before any file creation.
  await rm(filePath);
  assert.equal((await f.request(`/projects/${f.source.projectId}/concepts/project`, {
    requestId: 'missing-req', conceptId: f.conceptId,
  })).statusCode, 400);
  assert.deepEqual(await readdir(f.artworkRoot), beforeCorrupt);
  assert.equal(f.worker.read(tx => listProjects(tx, f.owner)).length, 1);

  // Restore valid file, then test failed DB commit.
  await writeFile(filePath, originalBytes);
  f.worker.write(tx => tx.run(`CREATE TRIGGER fail_draft BEFORE INSERT ON concept_drafts
    BEGIN SELECT RAISE(ABORT, 'injected failure'); END`));
  assert.equal((await f.request(`/projects/${f.source.projectId}/concepts/project`, {
    requestId: 'abort-req', conceptId: f.conceptId,
  })).statusCode, 500);
  assert.equal(f.worker.read(tx => listProjects(tx, f.owner)).length, 1);
  assert.equal(await artworkStore(f.worker, f.artworkRoot).quarantineOrphans(), 0);
  f.worker.write(tx => tx.run('DROP TRIGGER fail_draft'));
});

void test('deleting the original project preserves the new one and backup/restore succeeds', async t => {
  const f = await setup(t, true);
  const created = await f.request(`/projects/${f.source.projectId}/concepts/project`, {
    requestId: 'backup-req', conceptId: f.conceptId,
  });
  assert.equal(created.statusCode, 201);
  const { project } = bodyOf(created, StartedConcept);
  const newConcepts = bodyOf(await f.request(`/projects/${project.projectId}/concepts`), ConceptState);
  const newConceptId = newConcepts.directions[0]!.plan.conceptId;

  // Delete all DB rows and artwork batch of the original project.
  const oldBatch = String(f.worker.read(tx => tx.get('SELECT batch FROM artwork_files WHERE project = ? AND id = ?',
    f.source.projectId, f.conceptId))!.batch);
  f.worker.write(tx => {
    tx.run('DELETE FROM project_chat WHERE project = ?', f.source.projectId);
    tx.run('DELETE FROM event_journal WHERE project = ?', f.source.projectId);
    tx.run('DELETE FROM job_results WHERE project = ?', f.source.projectId);
    tx.run('DELETE FROM concept_drafts WHERE project = ?', f.source.projectId);
    tx.run('DELETE FROM concept_requests WHERE job IN (SELECT id FROM worker_jobs WHERE project = ?)', f.source.projectId);
    tx.run('DELETE FROM worker_jobs WHERE project = ?', f.source.projectId);
    tx.run('DELETE FROM artwork_variants WHERE project = ?', f.source.projectId);
    tx.run('DELETE FROM artwork_files WHERE project = ?', f.source.projectId);
    tx.run('DELETE FROM scenes WHERE project_id = ?', f.source.projectId);
    tx.run('DELETE FROM projects WHERE id = ?', f.source.projectId);
  });
  await rm(join(f.artworkRoot, oldBatch), { recursive: true, force: true });

  // New project is still whole and readable.
  validateInventory(f.worker);
  const newArt = f.worker.read(tx => getArtwork(tx, project.projectId, newConceptId));
  assert.equal(newArt.prompt, prompt);

  // Backup and restore round-trip.
  const backupDir = mkdtempSync(join(tmpdir(), 'scenaria-backup-'));
  const restoreDir = mkdtempSync(join(tmpdir(), 'scenaria-restore-'));
  const liveDir = mkdtempSync(join(tmpdir(), 'scenaria-live-'));
  t.after(() => {
    rmSync(backupDir, { recursive: true, force: true });
    rmSync(restoreDir, { recursive: true, force: true });
    rmSync(liveDir, { recursive: true, force: true });
  });
  await mkdir(join(liveDir, 'art'), { recursive: true });
  // Copy db and art to liveDir for backupPoint
  const { backup } = await import('node:sqlite');
  const reconnect = await f.disconnect();
  const { DatabaseSync } = await import('node:sqlite');
  const liveDb = new DatabaseSync(join(f.dir, 'db.sqlite'), { readOnly: true });
  try { await backup(liveDb, join(liveDir, 'scenaria.sqlite')); } finally { liveDb.close(); }
  await (await import('node:fs/promises')).cp(f.artworkRoot, join(liveDir, 'art'), { recursive: true });
  await reconnect(true, true);

  const store = memoryStore(backupDir);
  const pointId = await backupPoint(liveDir, store);
  await restorePoint(pointId, restoreDir, store);
  const restoredDb = openDatabase(join(restoreDir, 'scenaria.sqlite'));
  try {
    validateInventory(restoredDb);
    const restoredArt = await artworkStore(restoredDb, join(restoreDir, 'art')).read(project.projectId, newConceptId);
    assert.ok(restoredArt.bytes.length > 0);
    const restoredEvents = restoredDb.read(tx => replay(tx, project.projectId, 0));
    assert.deepEqual(restoredEvents?.map(e => e.event), [
      { type: 'job', jobId: bodyOf(created, StartedConcept).job.id, state: 'completed', progress: 1 },
      { type: 'chat', jobId: bodyOf(created, StartedConcept).job.id, requestId: 'backup-req', attempt: 1, message: { kind: 'prompt', prompt } },
      { type: 'result', jobId: bodyOf(created, StartedConcept).job.id, result: { kind: 'concept', conceptId: newConceptId } },
    ]);
    const restoredConcepts = restoredDb.read(tx => concepts(tx, project.projectId));
    assert.equal(restoredConcepts.directions.length, 1);
    const restoredSnap = restoredDb.read(tx => snapshot(tx, project.projectId));
    assert.equal(restoredSnap.jobs.length, 1);
    assert.equal(restoredSnap.jobs[0]!.state, 'completed');
  } finally {
    restoredDb.close();
  }
});
