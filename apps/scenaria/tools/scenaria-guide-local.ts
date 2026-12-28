import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { hash } from '@node-rs/argon2';
import { z } from 'zod';
import { artworkStore } from '../../../libs/scenaria/artwork/index.ts';
import { ChatPage, JobView, type Workflow } from '../../../libs/scenaria/contracts/index.ts';
import { credentials, insertAccount } from '../../../libs/scenaria/projects/index.ts';
import { getJob, retryMissingDependency, runningClaim, settle } from '../../../libs/scenaria/queue/index.ts';
import { openApiDatabase } from '../api/database.ts';
import { creativeWorker } from '../worker/creative.ts';
import { runTurn } from '../worker/runner.ts';

export const digest = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
export const json = async (file: string): Promise<unknown> => JSON.parse(await readFile(file, 'utf8'));
export async function readRecord<T>(file: string, schema: z.ZodType<T>) {
  try { return schema.parse(await json(file)); } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
  }
}
export const DependencyRecovery = z.object({ through: z.int().nonnegative(), reason: z.literal('missing_dependency') });
export class GuideStopped extends Error {}
export function checkStop(out: string) {
  if (existsSync(join(out, 'STOP'))) throw new GuideStopped('Stopped between pictures. Remove STOP to continue.');
}
export const list = (folder: string): Promise<string[]> => readdir(folder).catch((error: NodeJS.ErrnoException): string[] => {
  if (error.code !== 'ENOENT') throw error;
  return [];
});
export async function record(file: string, value: unknown) {
  await writeFile(file + '.tmp', JSON.stringify(value, null, 2) + '\n');
  await rename(file + '.tmp', file);
}
export async function save(folder: string, file: string, bytes: Uint8Array) {
  await writeFile(join(folder, file), bytes);
  return { file, sha256: digest(bytes) };
}

type GuideApp = {
  db: Awaited<ReturnType<typeof openApiDatabase>>;
  store: ReturnType<typeof artworkStore>;
  request: (url: string, body?: object) => Promise<{ status: number; body: unknown }>;
  run: (project: string, initial: JobView) => Promise<JobView>;
};

export async function withGuideApp(out: string, endpoint: string, pins: ReadonlyMap<string, number>,
  workflow: ReadonlyMap<string, Workflow>, work: (app: GuideApp) => Promise<void>,
  recovery?: { requestId: string; attempt: number }, afterTurn?: () => void) {
  const { createApi } = await import('../api/http.ts');
  const root = join(out, 'artwork');
  const db = await openApiDatabase(join(out, 'scenaria.sqlite'));
  const store = artworkStore(db, root);
  const worker = creativeWorker(db, root, { splitConcepts: true, localTrial: {
    seed: id => pins.get(id),
    async capture(input, pictures, upload) {
      const claim = db.read(tx => runningClaim(tx, input.requestId));
      if (!claim) throw new Error('The trial claim ended before capture');
      const parent = join(out, claim.requestId);
      const sequence = String((await list(parent)).filter(file => /^stage-/.test(file)).length).padStart(2, '0');
      const folder = join(parent, 'stage-' + sequence);
      await mkdir(folder, { recursive: true });
      await record(join(folder, 'evidence.json'), {
        input, checkpoint: digest(JSON.stringify(claim.checkpoint)),
        upload: upload && await save(folder, 'upload.png', upload),
        pictures: await Promise.all(pictures.map((bytes, i) => save(folder, String(i) + '.png', bytes))),
      });
    },
  } });
  const provider = worker.provider(endpoint);
  const origin = 'http://127.0.0.1:4311';
  let api: Awaited<ReturnType<typeof createApi>> | undefined;
  try {
    api = await createApi({ db, origin, key: randomBytes(32), artworkRoot: root, buildEnabled: true,
      splitConcepts: true, checkModels: (...args) => provider.dependencies(...args), localConceptWorkflow: id => workflow.get(id) });
    const app = api;
    const headers = { origin, cookie: '', 'x-csrf-token': '' };
    const session = async (body?: object) => {
      const response = await app.inject({ url: '/session', headers, ...(body && { method: 'POST', payload: body }) });
      if (response.statusCode >= 300) throw new Error(response.body);
      const cookie = String(response.headers['set-cookie']).split(';')[0];
      if (!cookie) throw new Error('Scenaria did not set a session cookie');
      headers.cookie = cookie;
      headers['x-csrf-token'] = z.object({ csrfToken: z.string() }).parse(response.json()).csrfToken;
    };
    if (!db.read(tx => credentials(tx, 'test'))) {
      const password = await hash('test');
      db.write(tx => insertAccount(tx, 'test', password));
    }
    await session();
    await session({ username: 'test', password: 'test' });
    async function request(url: string, body?: object) {
      const response = await app.inject({ url, headers, ...(body && { method: 'POST', payload: body }) });
      return { status: response.statusCode, body: JSON.parse(response.body) as unknown };
    }
    async function run(project: string, initial: JobView) {
      let job = initial;
      const refresh = async () => JobView.parse((await request(project + '/jobs/' + job.id)).body);
      const internal = () => db.read(tx => getJob(tx, project.slice('/projects/'.length), job.id));
      const before = internal();
      checkStop(out);
      if (before?.state === 'blocked' && before.blockedReason === 'missing_dependency') {
        const { entries } = ChatPage.parse((await request(project + '/chat')).body);
        await record(join(out, before.requestId, 'dependency-recovery.json'), {
          through: Math.max(0, ...entries.filter(entry => entry.jobId === job.id).map(entry => entry.sequence)),
          reason: before.blockedReason,
        });
        db.write(tx => retryMissingDependency(tx, before.projectId, before.id));
        job = await refresh();
      }
      if (before && recovery?.requestId === job.requestId && recovery.attempt === job.attempt
        && (job.state === 'running' || job.state === 'interrupted')) {
        if (before.state === 'running' && before.claim) {
          const claim = before.claim;
          db.write(tx => settle(tx, { ...before, claim }, { kind: 'interrupted' },
            { canPublish: () => false, publish: () => undefined }, Date.now()));
        }
        const reply = await request(project + '/jobs/' + job.id + '/control', {
          kind: 'retry', acknowledged: true, attempt: recovery.attempt,
        });
        if (reply.status !== 200) throw new Error('Scenaria refused recovery: ' + JSON.stringify(reply.body));
        job = await refresh();
      }
      while (job.state === 'queued' || job.state === 'waiting') {
        checkStop(out);
        if (await runTurn(db, provider, worker.handler)) afterTurn?.();
        else await delay(Math.min(500, Math.max(50, (internal()?.readyAt ?? 0) - Date.now())));
        job = await refresh();
      }
      if (job.state === 'running' || job.state === 'interrupted' || job.state === 'paused') {
        throw new Error('Scenaria needs recovery for ' + job.requestId + ' at attempt ' + job.attempt);
      }
      return job;
    }
    await work({ db, store, request, run });
  } finally {
    try { await api?.close(); } finally { db.close(); }
  }
}
