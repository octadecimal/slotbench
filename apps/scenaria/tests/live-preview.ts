// Only synthetic data. Vite proxies to an isolated Nest listener, including real SSE.
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { hash } from '@node-rs/argon2';
import { preview } from 'vite';
import { createApi } from '../api/http.ts';
import { buildHandler, buildResolver } from '../worker/build.ts';
import { conceptHandler } from '../worker/concepts.ts';
import { runTurn, type Handler } from '../worker/runner.ts';
import { refinementHandler, refinementResolver } from '../worker/refinements.ts';
import { selectLayerWorkflow } from '../../../libs/scenaria/provider/index.ts';
import { liveProvider } from './live-provider.ts';
import { lanternImages } from '../studio/scene/fixture.ts';
import { currentApproval } from '../../../libs/scenaria/concepts/index.ts';
import { JobPayload, type ImageOperations } from '../../../libs/scenaria/contracts/index.ts';
import { appendChat, publishResult, reportIssue, submitJob } from '../../../libs/scenaria/jobs/index.ts';
import { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { createProject, insertAccount } from '../../../libs/scenaria/projects/index.ts';
import { claimNext, jobByRequest, settle } from '../../../libs/scenaria/queue/index.ts';
import { editScene, initialize, openScene } from '../../../libs/scenaria/revisions/index.ts';
import { archivedBuild, seedArtwork } from './revision-fixture.ts';

const dir = mkdtempSync(join(tmpdir(), 'live-preview-'));
const db = openDatabase(join(dir, 'demo.sqlite'));
const origin = 'https://fixture.example';
const plateFirst = process.argv.includes('--plate-first');
const app = await createApi({ db, origin, key: randomBytes(32), artworkRoot: join(dir, 'art'), buildEnabled: plateFirst });
const digest = await hash('test');
const ownerId = db.write(tx => insertAccount(tx, 'artist', digest));
db.write(tx => insertAccount(tx, 'other', digest));
const { projectId, sceneId } = db.write(tx => createProject(tx, ownerId, {
  requestId: 'demo', name: 'Lantern garden',
}).project);
const scope = { ownerId, projectId };
const images = lanternImages();
const archive = process.argv.includes('--archive');
if (archive) images.set('archived', images.get('left-1')!.map((value, i) => i % 4 === 3 ? value : 255 - value));
const missingRail = process.argv.includes('--missing-rail');
const plateWarning = process.argv.includes('--plate-warning');
if (missingRail) images.get('frame-1')!.fill(0, 0, 8 * 216 * 4);
const { plan, command, alternate } = await seedArtwork(db, dir, projectId, sceneId, archive ? 'archived' : 'left-2', images, record => {
  const { crop, sourceId } = record.variant;
  if (plateWarning && record.variant.assetId === 'plate') {
    record.workflow = selectLayerWorkflow('reconstruct');
    record.settings.operation = { kind: 'inpaint', sourceId, dimensions: crop.source,
      regions: [{ x: 52, y: 22, width: 216, height: 136 }], prompt: 'Empty garden' };
    return;
  }
  record.workflow = selectLayerWorkflow('extract');
  record.settings.operation = { kind: 'extract', sourceId, dimensions: crop.source, region: crop.region };
});
const root = join(dir, 'art');
db.write(tx => {
  const job = submitJob(tx, projectId, 'build', { kind: 'build', approval: plan, references: [] });
  const now = Date.now();
  settle(tx, claimNext(tx, now)!, { kind: 'advance', progress: 1, checkpoint: null }, {
    canPublish: () => true,
    publish(tx) {
      const { scene } = archive ? archivedBuild(ownerId, { plan, command, alternate }).start(tx)
        : initialize(tx, scope, plan, command, 'Build');
      publishResult(tx, projectId, job.id, { kind: 'build', revisionId: scene.revisionId,
        previews: scene.variants.map(variant => variant.id) });
      reportIssue(tx, projectId, job.id, { elementId: 'left', text: 'Check the left edge.' });
      if (missingRail) reportIssue(tx, projectId, job.id, { elementId: 'frame',
        text: 'Check the missing top rail.', region: { x: 60, y: 22, width: 200, height: 8 } });
      if (plateWarning) reportIssue(tx, projectId, job.id, { elementId: 'plate',
        text: 'Check the repaired texture.', region: { x: 52, y: 22, width: 216, height: 136 } });
      appendChat(tx, projectId, job.id, { kind: 'summary', text: 'Both lanterns are ready. Inspect the left edge.' });
    },
  }, now);
});
const resolveBuild = buildResolver(db, root, currentApproval);
const resolveRefinement = refinementResolver(db, root);
const synthetic = liveProvider(db, (job, operation, signal) =>
  (JobPayload.parse(job.payload).kind === 'build' ? resolveBuild : resolveRefinement)(job, operation, signal));
const showConceptProgress = process.argv.includes('--concept-progress');
const conceptSteps = Array.from({ length: 3 }, () => Promise.withResolvers<void>());
const provider: ImageOperations = {
  ...synthetic,
  async run(input, signal, report) {
    if (showConceptProgress && input.operation.kind === 'concept') {
      for (const [index, step] of [3, 7, 10].entries()) {
        await (process.send ? conceptSteps[index]!.promise : delay(2500, undefined, { signal }));
        signal.throwIfAborted();
        report?.({ step, total: 10 });
      }
    }
    return synthetic.run(input, signal);
  },
};
const refinements = refinementHandler(db, root);
const build = buildHandler(db, root, currentApproval);
const concepts = conceptHandler(db, root);
const route = (job: Parameters<Handler['input']>[0]) => {
  if (plateFirst) {
    const { kind } = JobPayload.parse(job.payload);
    if (kind === 'build') return build;
    if (kind === 'concept') return concepts;
  }
  return refinements;
};
const handler: Handler = {
  input(job) {
    if (plateFirst || job.projectId === projectId) return route(job).input(job);
    // This fixture supplies synthetic refinement rasters only.
    return { async local() { return { kind: 'blocked', reason: 'missing_dependency' }; } };
  },
  prepare: (job, result) => route(job).prepare(job, result),
  canPublish: (tx, job, step) => route(job).canPublish(tx, job, step),
  publish: (tx, job, step) => route(job).publish(tx, job, step),
  exhausted: job => route(job).exhausted?.(job),
  stopped: (tx, job, now, reason) => route(job).stopped?.(tx, job, now, reason),
};
let work: Promise<unknown> | undefined;
function finish() {
  work ??= runTurn(db, provider, handler).finally(() => { work = undefined; });
}
// In tests, the parent releases one operation at a time to exercise edits
// while a result is in flight. Standalone previews advance automatically.
const worker = process.send && !plateFirst ? undefined : setInterval(finish, plateFirst ? 200 : 900);
process.on('message', message => {
  if (message === 'concept-step-1') return conceptSteps[0]!.resolve();
  if (message === 'concept-step-2') return conceptSteps[1]!.resolve();
  if (message === 'concept-finish') return conceptSteps[2]!.resolve();
  if (message === 'finish') return finish();
  if (message === 'summary') {
    db.write(tx => appendChat(tx, projectId, jobByRequest(tx, projectId, 'build')!.id,
      { kind: 'summary', text: 'Review notes updated.' }));
    return;
  }
  if (message === 'fail-job') {
    db.write(tx => {
      const now = Date.now();
      for (let i = 0; i < 3; i++) settle(tx, claimNext(tx, now)!, { kind: 'reject' }, {
        canPublish: () => false, publish: () => undefined,
      }, now);
    });
    process.send?.('failed');
    return;
  }
  if (message === 'block-old') {
    // Simulate reopening a project after a workflow version was retired.
    db.write(tx => {
      const now = Date.now();
      const claim = claimNext(tx, now)!;
      tx.run("UPDATE refinements SET spec=json_set(spec,'$.workflow.version','retired') WHERE project=? AND job=?",
        projectId, claim.id);
      settle(tx, claim, { kind: 'blocked', reason: 'unknown_workflow' }, {
        canPublish: () => false, publish: () => undefined,
      }, now);
      for (let i = 0; i < 51; i++) appendChat(tx, projectId, claim.id, { kind: 'summary', text: 'Later message ' + i });
    });
    process.send?.('blocked');
    return;
  }
  if (message !== 'automatic') return;
  db.write(tx => {
    const { scene } = openScene(tx, scope);
    if (scene.state !== 'built') throw new Error();
    editScene(tx, scope, { commandId: randomUUID(), expectedRevision: scene.revisionId,
      target: 'left', edit: { type: 'SelectVariant', variantId: alternate.id, variant: alternate } },
    { actor: 'director', promptId: 'Blue' });
  });
  process.send?.('automatic');
});
await app.listen(0, '127.0.0.1');
const prefix = 'live' + randomBytes(6).toString('hex');
const server = await preview({
  configFile: false, build: { outDir: 'dist/harness' },
  preview: { host: '127.0.0.1', port: Number(process.argv[2] ?? 0), strictPort: true, cors: false,
    proxy: { '^/(projects|session|concepts)(/|$)': {
      target: await app.getUrl(),
      configure(proxy) {
        proxy.on('proxyReq', (out, req) => {
          out.setHeader('origin', origin);
          const cookies = (req.headers.cookie ?? '').split('; ').filter(c => c.startsWith(prefix));
          out.setHeader('cookie', cookies.map(c => c.replace(prefix, '__Host-scenaria')).join('; '));
        });
        proxy.on('proxyRes', incoming => {
          const cookies = incoming.headers['set-cookie'];
          if (cookies) incoming.headers['set-cookie'] = cookies.map(c => c.replace('__Host-scenaria', prefix));
        });
      },
    } },
  },
});
const url = server.resolvedUrls!.local[0]!;
const stopFile = join(dir, 'stop');
console.log({ url, stopFile, pid: process.pid });
let closing = false;
async function close() {
  if (closing) return;
  closing = true;
  clearInterval(timer);
  clearInterval(worker);
  for (const { resolve } of conceptSteps) resolve();
  await work;
  await app.close();
  await server.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
}
const timer = setInterval(() => { if (existsSync(stopFile)) void close(); }, 500);
process.once('SIGINT', close);
process.once('SIGTERM', close);
if (process.send) {
  process.once('disconnect', close);
  process.send(url);
}
