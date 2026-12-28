import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { backup, DatabaseSync } from 'node:sqlite';
import sharp from 'sharp';
import { z } from 'zod';
import { artworkStore, findArtwork, getArtwork, hasFile } from '../../../libs/scenaria/artwork/index.ts';
import { JobPayload, JobResult } from '../../../libs/scenaria/contracts/jobs.ts';
import { appMigrations } from '../../../libs/scenaria/migrations/index.ts';
import { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { controlJob, getJob, settle } from '../../../libs/scenaria/queue/index.ts';
import { openRevision, RevisionMissing, validateHistory, validatePiecesProvenance } from '../../../libs/scenaria/revisions/index.ts';
import { InitializeFromPieces } from '../../../libs/scenaria/scene/index.ts';
import { parseTriesCheckpoint } from '../../../libs/scenaria/tries/index.ts';
import { RecoveryError, validateConcepts, validateJournal, validateRepair, validateResult } from './links.ts';
import { validateRefinements } from './refinements.ts';
export { RecoveryError } from './links.ts';

export interface PrivateStore {
  put(key: string, source: string): Promise<void>;
  get(key: string, destination: string): Promise<void>;
}

const database = 'scenaria.sqlite';
const jobKinds = new Set<string>(JobPayload.options.map(option => option.shape.kind.value));
const Point = z.strictObject({
  version: z.literal(1), id: z.uuidv4(), captured: z.iso.datetime(),
  sha256: z.hash('sha256'), files: z.int().nonnegative(),
});
const File = z.object({
  project: z.string(), id: z.string(), batch: z.uuidv4(), slot: z.int().nonnegative(),
});

async function digest(path: string) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) {
    if (!Buffer.isBuffer(chunk)) throw new TypeError('Expected a binary file chunk');
    hash.update(chunk);
  }
  return hash.digest('hex');
}

// The database is the manifest, including inactive files, sources, masks and effects.
// Validate paths before creating anything from downloaded data.
export function validateInventory(db: ReturnType<typeof openDatabase>) {
  return db.read(tx => {
    const integrity = tx.all('PRAGMA integrity_check');
    if (integrity.length !== 1 || integrity[0]?.integrity_check !== 'ok' || tx.get('PRAGMA foreign_key_check')) {
      throw new RecoveryError('Invalid database');
    }
    const projects = new Map(tx.all('SELECT s.project_id, s.id FROM scenes s JOIN projects p ON p.id=s.project_id')
      .map(row => [String(row.project_id), String(row.id)]));
    const revisions = new Map<string, string>();
    for (const row of tx.all(`SELECT p.id AS project, p.owner_id AS owner, r.id
      FROM scene_revisions r JOIN scenes s ON s.id=r.scene JOIN projects p ON p.id=s.project_id`)) {
      const scope = { ownerId: String(row.owner), projectId: String(row.project) };
      const scene = openRevision(tx, scope, String(row.id));
      if (scene.revisionId !== row.id) throw new RecoveryError('Revision mismatch');
      revisions.set(scene.revisionId, scope.projectId);
    }
    validateHistory(tx, revisions);
    const files = File.array().parse(tx.all('SELECT project,id,batch,slot FROM artwork_files'));
    if (files.some(file => !projects.has(file.project))) {
      throw new RecoveryError('Artwork file has no owning project');
    }
    for (const row of tx.all('SELECT project,id FROM artwork_variants')) {
      const project = String(row.project);
      const { variant, references, derivatives } = getArtwork(tx, project, String(row.id));
      const links = [variant.sourceId, variant.maskId, variant.effects?.shadow, variant.effects?.glow,
        ...references, ...derivatives];
      if (variant.id !== row.id || links.some(id => id && !hasFile(tx, project, id))) {
        throw new RecoveryError('Incomplete artwork record');
      }
    }
    for (const row of tx.all('SELECT project,id FROM worker_jobs')) {
      const project = String(row.project);
      if (!projects.has(project)) throw new RecoveryError('Job has no owning project');
      const job = getJob(tx, project, String(row.id))!;
      // Unknown local steps are opaque, but a malformed application job is not.
      const payload = JobPayload.safeParse(job.payload).data;
      if (!payload && job.payload && typeof job.payload === 'object' && 'kind' in job.payload
        && typeof job.payload.kind === 'string' && jobKinds.has(job.payload.kind)) {
        throw new RecoveryError('Invalid application job payload');
      }
      if ((payload?.kind === 'refine' || payload?.kind === 'repairSplit') && revisions.get(payload.revisionId) !== project) {
        throw new RecoveryError('Refinement revision missing from job project');
      }
      if (payload?.kind === 'build' && (payload.approval.projectId !== project
        || payload.approval.sceneId !== projects.get(project))) {
        throw new RecoveryError('Build approval does not belong to job project');
      }
      if (payload?.kind === 'splitAgain') {
        const approved = tx.get(`SELECT frozen -> '$.approval' AS approval FROM concept_approvals WHERE project=? AND id=? AND superseded=0`,
          project, payload.approval.approvalId);
        if (!approved || !isDeepStrictEqual(JSON.parse(String(approved.approval)), payload.approval)) {
          throw new RecoveryError('Split does not belong to the approved concept');
        }
      }
      if (payload?.kind === 'retryElement') {
        if (!getJob(tx, project, payload.jobId)) throw new RecoveryError('Retry source job missing from project');
        if (!tx.get(`SELECT 1 FROM project_chat WHERE project=? AND issue=?
          AND entry ->> '$.jobId'=? AND entry ->> '$.message.elementId'=?`,
        project, payload.issueId, payload.jobId, payload.elementId)) {
          throw new RecoveryError('Retry job has no matching issue report');
        }
      }
      if (payload?.kind === 'step') {
        if (payload.step === 'concept' && payload.firstJobId === undefined && payload.plan === undefined) {
          throw new RecoveryError('First concept step missing plan');
        }
        if (payload.firstJobId) {
          const first = getJob(tx, project, payload.firstJobId);
          const firstPayload = first && JobPayload.safeParse(first.payload).data;
          if (!first || firstPayload?.kind !== 'step' || firstPayload.step !== payload.step || firstPayload.firstJobId !== undefined
            || (payload.plan !== undefined && !isDeepStrictEqual(payload.plan, firstPayload.plan))) {
            throw new RecoveryError('Step job missing first job in project');
          }
        }
        let tries;
        try {
          tries = parseTriesCheckpoint(job.checkpoint).tries;
        } catch {
          throw new RecoveryError('Invalid step checkpoint');
        }
        if (tries.length > payload.count
          || tries.some((entry, index) => entry.index !== index + 1)
          || Math.abs(job.progress - (tries.length / payload.count)) > 1e-9
          || (job.state === 'completed') !== (tries.length === payload.count)) {
          throw new RecoveryError('Inconsistent step checkpoint progress');
        }
        for (const entry of tries) {
          if (entry.status === 'ready' && (!hasFile(tx, project, entry.variantId) || !findArtwork(tx, project, entry.variantId))) {
            throw new RecoveryError('Missing checkpoint try artwork');
          }
        }
        const resultRow = tx.get('SELECT result FROM job_results WHERE project=? AND job=?', project, job.id);
        if (tries.length === 0) {
          if (resultRow) {
            const emptyResult = JobResult.parse(JSON.parse(String(resultRow.result)));
            if (emptyResult.kind !== 'tries' || emptyResult.firstJobId !== job.id
              || emptyResult.tries.length !== 0 || !emptyResult.pick) {
              throw new RecoveryError('Unexpected result for empty step checkpoint');
            }
          }
        } else {
          if (!resultRow) throw new RecoveryError('Missing result for step checkpoint');
          const result = JobResult.parse(JSON.parse(String(resultRow.result)));
          if (result.kind !== 'tries' || !isDeepStrictEqual(result.tries, tries)) {
            throw new RecoveryError('Step checkpoint differs from published tries');
          }
        }
      }
      const links = payload?.kind === 'concept' ? payload.references
        : payload?.kind === 'build' ? [payload.approval.conceptId, ...payload.references]
        : payload?.kind === 'splitAgain' ? [payload.approval.conceptId]
        : payload?.kind === 'refine' ? [payload.variantId]
        : payload?.kind === 'step' ? [
          ...('sourceId' in payload.operation ? [payload.operation.sourceId] : []),
          ...('maskId' in payload.operation ? [payload.operation.maskId] : []),
          ...('references' in payload.operation ? payload.operation.references : []),
        ] : [];
      if (links.some(id => !hasFile(tx, project, id))) throw new RecoveryError('Missing job input');
    }
    for (const row of tx.all('SELECT project,job,result FROM job_results')) {
      const project = String(row.project), job = getJob(tx, project, String(row.job));
      if (!job) throw new RecoveryError('Result has no job in its project');
      const result = JobResult.parse(JSON.parse(String(row.result)));
      validateResult(tx, project, result, revisions, job);
      if (result.kind === 'repair') validateRepair(tx, job, result);
    }
    validateConcepts(tx, projects);
    validateJournal(tx, projects, revisions);
    validateRefinements(tx);
    for (const row of tx.all(`SELECT s.project_id AS project, r.request FROM scene_receipts r
      JOIN scenes s ON s.id=r.scene WHERE r.request ->> '$.command.type' = 'InitializeFromPieces'`)) {
      const project = String(row.project);
      const parsed = z.strictObject({ command: InitializeFromPieces, promptId: z.string() }).parse(JSON.parse(String(row.request)));
      try {
        validatePiecesProvenance(tx, project, parsed.command);
      } catch (error) {
        if (error instanceof RevisionMissing) {
          throw new RecoveryError('Piece initialization provenance mismatch');
        }
        throw error;
      }
    }
    return files;
  });
}

function inventory(db: ReturnType<typeof openDatabase>) {
  db.migrate(appMigrations);
  return validateInventory(db);
}

export interface DisabledJob {
  readonly projectId: string;
  readonly jobId: string;
  readonly requestId: string;
  readonly from: 'queued' | 'waiting' | 'running';
  readonly to: 'paused' | 'interrupted';
}

export function disableJobs(db: ReturnType<typeof openDatabase>): DisabledJob[] {
  return db.write(tx => {
    const changed: DisabledJob[] = [];
    for (const row of tx.all("SELECT project,id FROM worker_jobs WHERE state IN ('queued','waiting','running') ORDER BY turn, id")) {
      const job = getJob(tx, String(row.project), String(row.id))!;
      if (job.state === 'running') {
        // A dispatch may already have reached the provider. Never automatically retry it.
        if (!job.claim || !settle(tx, { ...job, claim: job.claim }, { kind: 'interrupted' }, {
          canPublish: () => false, publish: () => undefined,
        }, Date.now())) throw new RecoveryError('Invalid active job');
        changed.push({
          projectId: job.projectId,
          jobId: job.id,
          requestId: job.requestId,
          from: 'running',
          to: 'interrupted',
        });
      } else if (job.state === 'queued' || job.state === 'waiting') {
        controlJob(tx, job.projectId, job.id, { kind: 'pause' });
        changed.push({
          projectId: job.projectId,
          jobId: job.id,
          requestId: job.requestId,
          from: job.state,
          to: 'paused',
        });
      }
    }
    return changed;
  });
}

async function recover(point: z.infer<typeof Point>, stage: string, store: PrivateStore) {
  const path = join(stage, database);
  await store.get(point.id + '/' + database, path);
  if (await digest(path) !== point.sha256) throw new RecoveryError('Database digest mismatch');
  const db = openDatabase(path);
  try {
    const files = inventory(db);
    if (files.length !== point.files) throw new RecoveryError('Incomplete inventory');
    const root = join(stage, 'art');
    await mkdir(root);
    const art = artworkStore(db, root);
    for (const { project, id, batch, slot } of files) {
      await mkdir(join(root, batch), { recursive: true });
      await store.get(`${point.id}/art/${batch}/${slot}`, join(root, batch, String(slot)));
      const file = await art.read(project, id);
      const { info } = await sharp(file.bytes, { limitInputPixels: 16_777_216, failOn: 'warning' })
        .raw().toBuffer({ resolveWithObject: true });
      if (info.width !== file.width || info.height !== file.height) throw new RecoveryError('Invalid artwork size');
    }
    disableJobs(db);
  } finally { db.close(); }
}

export async function backupPoint(root: string, store: PrivateStore) {
  const work = await mkdtemp(join(tmpdir(), 'scenaria-point-'));
  try {
    const path = join(work, database);
    const live = new DatabaseSync(join(root, database), { readOnly: true });
    try {
      if (!live.prepare('SELECT 1 FROM schema_migrations').get()) throw new RecoveryError('Uninitialized database');
      await backup(live, path);
    } finally { live.close(); }
    const id = randomUUID();
    const captured = new Date().toISOString();
    const db = openDatabase(path);
    let files;
    try { files = inventory(db); } finally { db.close(); }
    const point = { version: 1, id, captured, sha256: await digest(path), files: files.length } as const;
    await store.put(id + '/' + database, path);
    const source = join(work, 'upload');
    const snapshot = openDatabase(path);
    try {
      const art = artworkStore(snapshot, join(root, 'art'));
      for (const { project, id: fileId, batch, slot } of files) {
        await writeFile(source, (await art.read(project, fileId)).bytes);
        await store.put(`${id}/art/${batch}/${slot}`, source);
      }
    } finally { snapshot.close(); }
    // Publish the record last, only after a full read-back from private storage.
    await recover(point, await mkdtemp(join(work, 'check-')), store);
    const marker = join(work, 'point.json');
    await writeFile(marker, JSON.stringify(point));
    await store.put(id + '/point.json', marker);
    return id;
  } finally { await rm(work, { recursive: true, force: true }); }
}

export async function restorePoint(id: string, target: string, store: PrivateStore) {
  if (!z.uuidv4().safeParse(id).success) throw new RecoveryError('Invalid recovery point ID');
  if (!(await lstat(target)).isDirectory() || (await readdir(target)).length) {
    throw new RecoveryError('Restore requires an empty private directory');
  }
  const stage = await mkdtemp(join(target, '.restore-'));
  try {
    const marker = join(stage, 'point.json');
    await store.get(id + '/point.json', marker);
    const point = Point.parse(JSON.parse(await readFile(marker, 'utf8')));
    if (point.id !== id) throw new RecoveryError('Wrong recovery point');
    await recover(point, stage, store);
    await writeFile(join(target, 'jobs.disabled'), id, { flag: 'wx' });
    await rename(join(stage, 'art'), join(target, 'art'));
    await rename(join(stage, database), join(target, database));
  } finally { await rm(stage, { recursive: true, force: true }); }
}
