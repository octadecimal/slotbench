// Isolated synthetic preview of whole-game and legacy scenes in the real editor, with no image host.
// Run after `corepack pnpm exec nx run scenaria:build`:
//   node --import tsx tests/whole-game-preview.ts [port]
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hash } from '@node-rs/argon2';
import sharp from 'sharp';
import { preview } from 'vite';
import { z } from 'zod';
import { createApi } from '../api/http.ts';
import { artworkStore, type Artwork } from '../../../libs/scenaria/artwork/index.ts';
import { BuiltScene, ComparisonReceipt, ShapeDrawing, type ApprovedBreakdown } from '../../../libs/scenaria/contracts/index.ts';
import { publishResult, reportIssue, submitJob } from '../../../libs/scenaria/jobs/index.ts';
import { appMigrations } from '../../../libs/scenaria/migrations/index.ts';
import { appendEvent, openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { createProject, insertAccount, projectMigrations } from '../../../libs/scenaria/projects/index.ts';
import { claimNext, settle } from '../../../libs/scenaria/queue/index.ts';
import { initialize } from '../../../libs/scenaria/revisions/index.ts';
import { layeredSlot, layeredSlotImages, layeredSlotPictures, slotMaskId, slotSize } from './slot-fixture.ts';

const fixturePath = (name: string) => fileURLToPath(import.meta.resolve('@slotbench/scene/fixtures/' + name));
const [port = '0'] = process.argv.slice(2).filter(arg => !arg.startsWith('--'));
const sceneLighting = process.argv.includes('--scene-lighting');
const portraitRows = process.argv.includes('--portrait-rows');
const dir = mkdtempSync(join(tmpdir(), 'whole-game-preview-'));
const db = openDatabase(join(dir, 'demo.sqlite'));
db.migrate(projectMigrations);
const origin = 'http://127.0.0.1:4173';
const digest = await hash('test');
const ownerId = db.write(tx => insertAccount(tx, 'test', digest));
db.migrate(appMigrations);

const store = artworkStore(db, join(dir, 'art'));
const baseScene = BuiltScene.parse(JSON.parse(readFileSync(fixturePath('whole-game.json'), 'utf8')));
const files = z.record(z.string(), z.string()).parse(JSON.parse(readFileSync(fixturePath('whole-game-images.json'), 'utf8')));
const rawPng = async (id: string, bw = false) => {
  const file = files[id];
  if (!file) throw new Error(`Missing fixture image for ${id}`);
  const img = sharp(fixturePath(file)).toColourspace('srgb').ensureAlpha();
  if (!bw) return img.png().toBuffer();
  const { data, info } = await img.raw().toBuffer({ resolveWithObject: true });
  const gray = new Uint8Array(info.width * info.height);
  for (let i = 0; i < gray.length; i++) gray[i] = data[i * 4]!;
  return sharp(gray, { raw: { width: info.width, height: info.height, channels: 1 } }).toColourspace('b-w').png().toBuffer();
};

async function seedWholeGameProject(name: string, customize?: (scene: BuiltScene) => void,
  history?: 'comparisons' | 'standalone') {
  const withSavedHostHistory = history === 'comparisons';
  const { projectId, sceneId } = db.write(tx => createProject(tx, ownerId, {
    requestId: 'wg-' + randomBytes(6).toString('hex'), name,
  }).project);
  const scene: BuiltScene = structuredClone(baseScene);
  scene.projectId = projectId;
  scene.sceneId = sceneId;
  scene.revisionId = 'rev-' + randomBytes(4).toString('hex');
  customize?.(scene);
  BuiltScene.parse(scene);

  const published = new Set<string>();
  for (const variant of scene.variants) {
    const pack: { id: string; bytes: Buffer }[] = [];
    if (!published.has(variant.id)) {
      published.add(variant.id);
      pack.push({ id: variant.id, bytes: await rawPng(variant.id) });
    }
    if (variant.sourceId !== variant.id && !published.has(variant.sourceId)) {
      published.add(variant.sourceId);
      pack.push({ id: variant.sourceId, bytes: await rawPng(variant.sourceId) });
    }
    if (variant.maskId && !published.has(variant.maskId)) {
      published.add(variant.maskId);
      pack.push({ id: variant.maskId, bytes: await rawPng(variant.maskId, true) });
    }
    if (variant.effects) {
      for (const eid of [variant.effects.shadow, variant.effects.glow]) {
        if (!published.has(eid)) {
          published.add(eid);
          pack.push({ id: eid, bytes: await rawPng(eid) });
        }
      }
    }
    await store.publish(projectId, {
      variant,
      prompt: 'Whole game fixture',
      provider: 'fixture',
      model: 'test',
      workflow: { id: 'test', version: '1' },
      settings: {},
      references: [],
      derivatives: [],
    }, pack);
  }

  const extraIds = Object.keys(files).filter(id => !published.has(id));
  if (extraIds.length) {
    const carrier = { ...scene.variants[0]!, id: 'wg-extra-carrier', assetId: 'wg-extra-carrier' };
    const pack: { id: string; bytes: Buffer }[] = [{ id: carrier.id, bytes: await rawPng(scene.variants[0]!.id) }];
    for (const id of extraIds) {
      published.add(id);
      pack.push({ id, bytes: await rawPng(id, id === scene.grid.maskId) });
    }
    await store.publish(projectId, {
      variant: carrier,
      prompt: 'Whole game extra pictures',
      provider: 'fixture',
      model: 'test',
      workflow: { id: 'test', version: '1' },
      settings: {},
      references: [],
      derivatives: extraIds,
    }, pack);
  }

  if (withSavedHostHistory) {
    const hostVariant = scene.variants.find(v => v.id === 'host-1')!;
    const oldHost = { ...hostVariant, id: 'host-old', sourceId: 'host-1' };
    scene.variants.push(oldHost);
    await store.publish(projectId, {
      variant: oldHost,
      prompt: 'Original host',
      provider: 'fixture',
      model: 'test',
      workflow: { id: 'test', version: '1' },
      settings: {},
      references: [],
      derivatives: [],
    }, [{ id: oldHost.id, bytes: await rawPng('host-1') }]);

    const logoVariant = scene.variants.find(v => v.id === 'logo-1')!;
    const oldLogo = { ...logoVariant, id: 'logo-old', sourceId: 'logo-1' };
    scene.variants.push(oldLogo);
    await store.publish(projectId, {
      variant: oldLogo,
      prompt: 'Original logo',
      provider: 'fixture',
      model: 'test',
      workflow: { id: 'test', version: '1' },
      settings: {},
      references: [],
      derivatives: [],
    }, [{ id: oldLogo.id, bytes: await rawPng('logo-1') }]);
  }

  db.write(tx => {
    const approval: ApprovedBreakdown = {
      projectId, sceneId, approvalId: 'app-1', planRevision: 1, conceptId: scene.variants[0]!.sourceId,
      source: scene.layouts.landscape.size,
      grid: {
        columns: scene.grid.columns, rows: scene.grid.rows, opening: scene.grid.opening,
        symbols: Array<'sun'>(scene.grid.columns * scene.grid.rows).fill('sun'),
      },
      roots: ['bg', 'reels'],
      elements: [
        { id: 'bg', name: 'Background', kind: 'background', region: { x: 0, y: 0, width: 10, height: 10 } },
        { id: 'reels', name: 'Reels', kind: 'reels' },
      ],
    };
    const initCmd = { type: 'InitializeScene', commandId: 'init-1', approvalId: 'app-1', planRevision: 1, document: scene };
    if (withSavedHostHistory) {
      const priorScene = structuredClone(scene);
      priorScene.revisionId = 'wg-0';
      const priorHost = priorScene.hierarchy.elements.find(e => e.id === 'host');
      if (priorHost && 'variantId' in priorHost) priorHost.variantId = 'host-old';
      const priorLogo = priorScene.hierarchy.elements.find(e => e.id === 'logo');
      if (priorLogo && 'variantId' in priorLogo) priorLogo.variantId = 'logo-old';
      tx.run('INSERT INTO scene_revisions(scene, id, document) VALUES (?, ?, ?)',
        sceneId, priorScene.revisionId, JSON.stringify(priorScene));
    }
    tx.run('INSERT INTO scene_revisions(scene, id, document) VALUES (?, ?, ?)',
      sceneId, scene.revisionId, JSON.stringify(scene));
    tx.run(`INSERT INTO scene_receipts(scene, command, revision, account, request, point, inverse)
      VALUES (?, ?, ?, ?, ?, ?, NULL)`,
    sceneId, 'init-1', scene.revisionId, ownerId,
    JSON.stringify({ approval, command: initCmd, promptId: 'prompt-1' }),
    JSON.stringify({ commandId: 'init-1', revisionId: scene.revisionId, at: 1, actor: 'director', changes: [], kind: 'prompt', promptId: 'prompt-1' }));
    appendEvent(tx, projectId, JSON.stringify({ type: 'revision', sceneId, revisionId: scene.revisionId }));

    const now = Date.now();
    if (history) {
      const buildJob = submitJob(tx, projectId, 'req-build-' + projectId, {
        kind: 'build', approval, references: [],
      });
      settle(tx, claimNext(tx, now)!, { kind: 'advance', progress: 1, checkpoint: null }, {
        canPublish: () => true,
        publish(tx) {
          publishResult(tx, projectId, buildJob.id, {
            kind: 'build', revisionId: scene.revisionId, previews: scene.variants.map(v => v.id),
          });
        },
      }, now);
    }

    if (withSavedHostHistory) {
      const hostVariant = scene.variants.find(v => v.id === 'host-1')!;
      const actionId2 = 'cmp-host-2';
      const pausedJob = submitJob(tx, projectId, 'req-cmp-control-2', {
        kind: 'refine', revisionId: 'wg-0', elementId: 'host', variantId: 'host-old',
        change: { kind: 'prompt', prompt: 'Give the host a cape' },
      }, null, actionId2);
      tx.run("UPDATE worker_jobs SET job = json_set(job, '$.state', 'paused') WHERE id = ?", pausedJob.id);
      const interruptedJob = submitJob(tx, projectId, 'req-cmp-kontext-2', {
        kind: 'refine', revisionId: 'wg-0', elementId: 'host', variantId: 'host-old',
        change: { kind: 'prompt', prompt: 'Give the host a cape' },
      }, null, actionId2);
      settle(tx, claimNext(tx, now)!, { kind: 'interrupted' }, {
        canPublish: () => true,
        publish() {},
      }, now);
      const receipt2 = ComparisonReceipt.parse({
        request: {
          actionId: actionId2, revisionId: 'wg-0', intent: 'appearance',
          elementId: 'host', variantId: 'host-old', prompt: 'Give the host a cape',
        },
        members: [
          { jobId: pausedJob.id, requestId: 'req-cmp-control-2', workflow: { id: 'flux-control', version: 'v1' } },
          { jobId: interruptedJob.id, requestId: 'req-cmp-kontext-2', workflow: { id: 'flux-kontext', version: 'v1' } },
        ],
      });
      tx.run('INSERT INTO comparison_groups(project, action, receipt, seed) VALUES (?, ?, ?, ?)',
        projectId, actionId2, JSON.stringify(receipt2), 12346);

      const actionId = 'cmp-host-1';
      const controlJob = submitJob(tx, projectId, 'req-cmp-control-1', {
        kind: 'refine', revisionId: 'wg-0', elementId: 'host', variantId: 'host-old',
        change: { kind: 'prompt', prompt: 'Give the host a lantern' },
      }, null, actionId);
      settle(tx, claimNext(tx, now)!, { kind: 'advance', progress: 1, checkpoint: null }, {
        canPublish: () => true,
        publish() {},
      }, now);
      const kontextJob = submitJob(tx, projectId, 'req-cmp-kontext-1', {
        kind: 'refine', revisionId: 'wg-0', elementId: 'host', variantId: 'host-old',
        change: { kind: 'prompt', prompt: 'Give the host a lantern' },
      }, null, actionId);
      settle(tx, claimNext(tx, now)!, { kind: 'advance', progress: 1, checkpoint: null }, {
        canPublish: () => true,
        publish(tx) {
          publishResult(tx, projectId, kontextJob.id, {
            kind: 'candidate', elementId: 'host', variantId: 'host-1',
          });
        },
      }, now);
      const receipt = ComparisonReceipt.parse({
        request: {
          actionId, revisionId: 'wg-0', intent: 'appearance',
          elementId: 'host', variantId: 'host-old', prompt: 'Give the host a lantern',
        },
        members: [
          { jobId: controlJob.id, requestId: 'req-cmp-control-1', workflow: { id: 'flux-control', version: 'v1' } },
          { jobId: kontextJob.id, requestId: 'req-cmp-kontext-1', workflow: { id: 'flux-kontext', version: 'v1' } },
        ],
      });
      tx.run('INSERT INTO comparison_groups(project, action, receipt, seed) VALUES (?, ?, ?, ?)',
        projectId, actionId, JSON.stringify(receipt), 12345);

      const candidateIssueJob = submitJob(tx, projectId, 'req-cand-issue-host', {
        kind: 'refine', revisionId: 'wg-0', elementId: 'host', variantId: 'host-old',
        change: { kind: 'prompt', prompt: 'Add a crown' },
      });
      settle(tx, claimNext(tx, now)!, { kind: 'advance', progress: 1, checkpoint: null }, {
        canPublish: () => true,
        publish(tx) {
          publishResult(tx, projectId, candidateIssueJob.id, {
            kind: 'candidate', elementId: 'host', variantId: 'host-old',
          });
          reportIssue(tx, projectId, candidateIssueJob.id, {
            elementId: 'host', text: 'Check the host edge.',
          });
        },
      }, now);

      const logoVariant = scene.variants.find(v => v.id === 'logo-1')!;
      const logoRequest = {
        kind: 'refine' as const, revisionId: scene.revisionId, elementId: 'logo', variantId: logoVariant.id,
        change: { kind: 'prompt' as const, prompt: 'Brighten the logo' },
      };
      const logoCandidateIssueJob = submitJob(tx, projectId, 'req-cand-issue-logo', logoRequest);
      const logoSpec = {
        elementId: 'logo', revisionId: scene.revisionId, role: 'prop',
        parent: logoVariant, grid: scene.grid,
        workflow: { id: 'flux-control', version: 'v1' },
        operation: {
          kind: 'regenerate', sourceId: logoVariant.sourceId, dimensions: logoVariant.crop.source,
          region: logoVariant.crop.region, prompt: 'Brighten the logo',
        },
      };
      tx.run('INSERT INTO refinements(project, job, request, spec, candidate) VALUES (?, ?, ?, ?, ?)',
        projectId, logoCandidateIssueJob.id, JSON.stringify({ requestId: 'req-cand-issue-logo', payload: logoRequest }),
        JSON.stringify(logoSpec), 'logo-old');
      settle(tx, claimNext(tx, now)!, { kind: 'advance', progress: 1, checkpoint: null }, {
        canPublish: () => true,
        publish(tx) {
          publishResult(tx, projectId, logoCandidateIssueJob.id, {
            kind: 'candidate', elementId: 'logo', variantId: 'logo-old',
          });
          reportIssue(tx, projectId, logoCandidateIssueJob.id, {
            elementId: 'logo', text: 'Check the logo edge.',
          });
        },
      }, now);

      const blockedRequest = {
        kind: 'refine' as const, revisionId: scene.revisionId, elementId: 'host', variantId: 'host-1',
        change: { kind: 'prompt' as const, prompt: 'Widen the host' },
      };
      const blockedJob = submitJob(tx, projectId, 'req-blocked-host-1', blockedRequest);
      const blockedSpec = {
        elementId: 'host', revisionId: scene.revisionId, role: 'prop',
        parent: hostVariant, grid: scene.grid,
        workflow: { id: 'flux-control', version: 'v1' },
        operation: {
          kind: 'regenerate', sourceId: hostVariant.sourceId, dimensions: hostVariant.crop.source,
          region: hostVariant.crop.region, prompt: 'Widen the host',
          drawing: ShapeDrawing.parse({
            room: hostVariant.crop.region,
            ops: [{
              tool: 'brush',
              color: '#ffffff',
              size: 4,
              points: [
                { x: hostVariant.crop.region.x + 10, y: hostVariant.crop.region.y + 10 },
                { x: hostVariant.crop.region.x + 20, y: hostVariant.crop.region.y + 20 },
              ],
            }],
          }),
        },
      };
      tx.run('INSERT INTO refinements(project, job, request, spec) VALUES (?, ?, ?, ?)',
        projectId, blockedJob.id, JSON.stringify({ requestId: 'req-blocked-host-1', payload: blockedRequest }),
        JSON.stringify(blockedSpec));
      settle(tx, claimNext(tx, now)!, { kind: 'blocked', reason: 'rejected_output', message: 'Output rejected.' }, {
        canPublish: () => true, publish() {},
      }, now);
    }
    if (history === 'standalone') {
      for (const elementId of ['host', 'logo']) {
        const target = {
          kind: 'refine' as const, revisionId: scene.revisionId, elementId, variantId: elementId + '-1',
          change: { kind: 'prompt' as const, prompt: 'Refresh the colors' },
        };
        const paused = submitJob(tx, projectId, 'paused-' + elementId, target);
        tx.run("UPDATE worker_jobs SET job = json_set(job, '$.state', 'paused') WHERE id = ?", paused.id);
        submitJob(tx, projectId, 'interrupted-' + elementId, target);
        settle(tx, claimNext(tx, now)!, { kind: 'interrupted' }, { canPublish: () => true, publish() {} }, now);
      }
    }
  });
}

await seedWholeGameProject('Whole Game', sceneLighting ? scene => {
  const frame = scene.variants.find(v => v.id === 'frame-1')!;
  for (const id of ['frame-portrait', 'frame-bonus']) {
    scene.variants.push({ ...frame, id });
    files[id] = files[frame.id]!;
  }
  (scene.layouts.portrait!.pictures ??= {}).frame = 'frame-portrait';
  (scene.looks![0]!.pictures ??= {}).frame = 'frame-bonus';
} : undefined, 'comparisons');
await seedWholeGameProject('Standalone refinements', undefined, 'standalone');
await seedWholeGameProject('Whole Game · misfit opening', scene => { scene.grid.opening.x = 85; });
if (portraitRows) {
  await seedWholeGameProject('Whole Game · Portrait rows', scene => {
    scene.grid.opening.height = 105;
    scene.layouts.portrait!.rowScale = 1.25;
  });
}
await seedWholeGameProject('Portrait only', scene => {
  delete scene.symbols;
  delete scene.looks;
  const keep = new Set([
    'bg-land-1', 'bg-port-1', 'frame-1', 'frame-shadow-1', 'overlay-1',
    'host-1', 'host-shadow-land-1', 'host-shadow-port-1', 'logo-1', 'spin-1',
  ]);
  scene.variants = scene.variants.filter(v => keep.has(v.id));
  scene.grid.symbols = Array<'sun'>(scene.grid.columns * scene.grid.rows).fill('sun');
  scene.layouts.landscape.placements.host!.scaleX = 0.45;
  scene.layouts.landscape.placements.host!.scaleY = 0.45;
});

{
  const { projectId, sceneId } = db.write(tx => createProject(tx, ownerId, {
    requestId: 'three-layer-no-splits', name: 'Three-layer · no split jobs',
  }).project);
  const pictures = await layeredSlotPictures('ornate');
  const { document, plan } = layeredSlot(pictures, { x: 400, y: 240, width: 325, height: 200 }, slotSize);
  document.projectId = projectId;
  document.sceneId = sceneId;
  const images = layeredSlotImages(pictures);
  const png = (bytes: Uint8Array, channels: 1 | 4 = 4) => {
    const image = sharp(bytes, { raw: { ...slotSize, channels } });
    return (channels === 1 ? image.toColourspace('b-w') : image).png().toBuffer();
  };
  const bgEl = document.hierarchy.elements.find(e => e.kind === 'background')!;
  const bgAsset = 'assetId' in bgEl ? bgEl.assetId : bgEl.id;
  const order = [...document.variants].sort((a, b) => Number(b.assetId === bgAsset) - Number(a.assetId === bgAsset));
  for (const variant of order) {
    const plate = variant.assetId === bgAsset;
    const pack = [{ id: variant.id, bytes: await png(images.get(variant.id)!) }];
    if (variant.maskId) {
      const alpha = images.get(variant.id)!.filter((_, i) => i % 4 === 3);
      pack.push({ id: variant.maskId, bytes: await png(alpha, 1) });
    }
    if (plate) {
      pack.push(
        { id: variant.sourceId, bytes: await png(images.get(variant.id)!) },
        { id: slotMaskId, bytes: await png(images.get(slotMaskId)!.filter((_, i) => i % 4 === 0), 1) },
      );
    }
    const record: Artwork = {
      variant, prompt: 'Three-layer', provider: 'fixture', model: 'test', workflow: { id: 'test', version: '1' },
      settings: {}, references: [], derivatives: plate ? [slotMaskId] : [],
    };
    await store.publish(projectId, record, pack);
  }
  db.write(tx => {
    const job = submitJob(tx, projectId, 'build', { kind: 'build', approval: { ...plan, projectId, sceneId }, references: [] });
    const now = Date.now();
    settle(tx, claimNext(tx, now)!, { kind: 'advance', progress: 1, checkpoint: null }, {
      canPublish: () => true,
      publish(tx) {
        const { scene } = initialize(tx, { ownerId, projectId }, { ...plan, projectId, sceneId }, {
          type: 'InitializeScene', commandId: 'build', approvalId: plan.approvalId,
          planRevision: plan.planRevision, document,
        }, 'Build', { verifiedMaskId: slotMaskId });
        publishResult(tx, projectId, job.id, {
          kind: 'build', revisionId: scene.revisionId, previews: scene.variants.map(v => v.id),
        });
      },
    }, now);
  });
}

const app = await createApi({
  db, origin, key: randomBytes(32), artworkRoot: join(dir, 'art'),
  wholeGame: sceneLighting || portraitRows, sceneLighting,
  buildEnabled: true,
  localComparison: true,
  localMaterialRouting: true,
  splitConcepts: true,
  checkModels: () => Promise.resolve({ status: 'offline', missingFiles: [] }),
});
await app.listen(0, '127.0.0.1');

const prefix = 'wg' + randomBytes(6).toString('hex');
const server = await preview({
  configFile: false, build: { outDir: 'dist/harness' },
  preview: {
    host: '127.0.0.1', port: Number(port), strictPort: true, cors: false,
    proxy: {
      '^/(projects|session|concepts)(/|$)': {
        target: await app.getUrl(),
        configure(proxy) {
          proxy.on('proxyReq', (out, req) => {
            out.setHeader('origin', origin);
            const cookies = (req.headers.cookie ?? '').split('; ').filter(cookie => cookie.startsWith(prefix));
            out.setHeader('cookie', cookies.map(cookie => cookie.replace(prefix, '__Host-scenaria')).join('; '));
          });
          proxy.on('proxyRes', incoming => {
            const cookies = incoming.headers['set-cookie'];
            if (cookies) incoming.headers['set-cookie'] = cookies.map(cookie => cookie.replace('__Host-scenaria', prefix));
          });
        },
      },
    },
  },
});
const url = server.resolvedUrls!.local[0]!;
const stopFile = join(dir, 'stop');
console.log({ url, stopFile, pid: process.pid, account: 'test', password: 'test' });
let closing = false;
async function close() {
  if (closing) return;
  closing = true;
  clearInterval(timer);
  await app.close();
  await server.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
}
const timer = setInterval(() => { if (existsSync(stopFile)) void close(); }, 500);
process.once('SIGINT', () => { void close(); });
process.once('SIGTERM', () => { void close(); });
if (process.send) {
  process.once('disconnect', () => { void close(); });
  process.send(url);
}
