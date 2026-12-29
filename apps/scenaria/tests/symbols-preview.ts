import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { hash } from '@node-rs/argon2';
import sharp from 'sharp';
import { preview } from 'vite';
import { artworkStore } from '../../../libs/scenaria/artwork/index.ts';
import { GamePlan, SymbolLook, SYMBOL_SETTINGS_VERSION, type TryEntry } from '../../../libs/scenaria/contracts/index.ts';
import { publishResult, submitJob } from '../../../libs/scenaria/jobs/index.ts';
import { createProject, insertAccount } from '../../../libs/scenaria/projects/index.ts';
import { claimNext, settle } from '../../../libs/scenaria/queue/index.ts';
import { ApprovedBreakdown, BuiltScene } from '../../../libs/scenaria/contracts/index.ts';
import { trySeed } from '../../../libs/scenaria/tries/index.ts';
import { startSymbolSheetStep } from '../../../libs/scenaria/tries/steps.ts';
import { migrateApiDatabase, openApiDatabase } from '../api/database.ts';
import { createApi } from '../api/http.ts';
import { freePort } from './scenaria-test-port.ts';

async function solidPng(width: number, height: number, fill: [number, number, number, number]) {
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = fill[0];
    rgba[i + 1] = fill[1];
    rgba[i + 2] = fill[2];
    rgba[i + 3] = fill[3];
  }
  return sharp(rgba, { raw: { width, height, channels: 4 } }).png().toBuffer();
}

const wholeGame = !process.argv.includes('--hosted');
const dir = mkdtempSync(join(tmpdir(), 'scenaria-21a-e2e-'));
const artworkRoot = join(dir, 'art');
const db = await openApiDatabase(join(dir, 'db.sqlite'));
await migrateApiDatabase(db);
const ownerId = db.write(tx => insertAccount(tx, 'test', 'unused'));
const passwordHash = await hash('test');
db.write(tx => { tx.run('UPDATE accounts SET password_hash = ? WHERE id = ?', passwordHash, ownerId); });

const { project } = db.write(tx => createProject(tx, ownerId, { name: 'Lantern Cove', requestId: randomUUID() }));

const bgId = randomUUID();
const frameId = randomUUID();
const maskId = randomUUID();
const conceptId = randomUUID();

const bgBytes = await solidPng(1152, 672, [40, 52, 74, 255]);
const frameBytes = await solidPng(1152, 672, [0, 0, 0, 0]);
const maskBytes = await solidPng(1152, 672, [255, 255, 255, 255]);
const conceptBytes = await solidPng(1152, 672, [55, 68, 92, 255]);

const store = artworkStore(db, artworkRoot);
async function stageVariant(id: string, bytes: Buffer, workflowId: string) {
  const fn = await store.stagePublication(project.projectId, {
    variant: {
      id,
      assetId: id === maskId ? 'reel-mask' : id,
      sourceId: conceptId,
      pivot: { x: 576, y: 336 },
      crop: { source: { width: 1152, height: 672 }, output: { width: 1152, height: 672 }, region: { x: 0, y: 0, width: 1152, height: 672 } },
    },
    prompt: 'Harbor at dusk',
    provider: 'comfyui',
    model: 'flux-dev',
    workflow: { id: workflowId, version: 'v2' },
    references: [],
    derivatives: [],
    settings: {},
  }, [{ id, bytes }]);
  db.write(tx => fn(tx));
}

await stageVariant(conceptId, conceptBytes, 'flux-concept');
await stageVariant(bgId, bgBytes, 'flux-split');
await stageVariant(frameId, frameBytes, 'flux-split');
await stageVariant(maskId, maskBytes, 'flux-split');

const built = BuiltScene.parse({
  schemaVersion: 1,
  state: 'built',
  projectId: project.projectId,
  sceneId: project.sceneId,
  revisionId: randomUUID(),
  layouts: {
    landscape: {
      size: { width: 1152, height: 672 },
      safeArea: { x: 0, y: 0, width: 1152, height: 672 },
      placements: {
        bg: { position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, visible: true },
        reels: { position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, visible: true },
        frame: { position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, visible: true },
      },
    },
  },
  grid: {
    columns: 5,
    rows: 3,
    opening: { x: 330, y: 158, width: 492, height: 396 },
    maskId,
    symbols: Array<string>(15).fill('sun'),
  },
  hierarchy: {
    roots: ['bg', 'reels', 'frame'],
    elements: [
      { id: 'bg', kind: 'background', name: 'Background', assetId: bgId, variantId: bgId },
      { id: 'reels', kind: 'reels', name: 'Runtime reels' },
      { id: 'frame', kind: 'frame', name: 'Frame', assetId: frameId, variantId: frameId },
    ],
  },
  variants: [
    { id: bgId, assetId: bgId, sourceId: conceptId, pivot: { x: 576, y: 336 }, crop: { source: { width: 1152, height: 672 }, output: { width: 1152, height: 672 }, region: { x: 0, y: 0, width: 1152, height: 672 } } },
    { id: frameId, assetId: frameId, sourceId: conceptId, pivot: { x: 576, y: 336 }, crop: { source: { width: 1152, height: 672 }, output: { width: 1152, height: 672 }, region: { x: 0, y: 0, width: 1152, height: 672 } } },
  ],
});

db.write(tx => {
  const approval: ApprovedBreakdown = {
    projectId: project.projectId,
    sceneId: project.sceneId,
    approvalId: 'app-1',
    planRevision: 1,
    conceptId,
    source: { width: 1152, height: 672 },
    grid: {
      columns: 5,
      rows: 3,
      opening: { x: 330, y: 158, width: 492, height: 396 },
      symbols: Array<'sun'>(15).fill('sun'),
    },
    roots: ['bg', 'reels', 'frame'],
    elements: [
      { id: 'bg', name: 'Background', kind: 'background', region: { x: 0, y: 0, width: 1152, height: 672 } },
      { id: 'reels', name: 'Runtime reels', kind: 'reels' },
      { id: 'frame', name: 'Frame', kind: 'frame', region: { x: 300, y: 128, width: 552, height: 456 } },
    ],
  };
  const initCmd = { type: 'InitializeScene', commandId: 'init-1', approvalId: 'app-1', planRevision: 1, document: built };
  tx.run('INSERT INTO scene_revisions(scene, id, document) VALUES (?, ?, ?)', project.sceneId, built.revisionId, JSON.stringify(built));
  tx.run(`INSERT INTO scene_receipts(scene, command, revision, account, request, point, inverse)
    VALUES (?, ?, ?, ?, ?, ?, NULL)`,
  project.sceneId, 'init-1', built.revisionId, ownerId,
  JSON.stringify({ approval, command: initCmd, promptId: 'prompt-1' }),
  JSON.stringify({ commandId: 'init-1', revisionId: built.revisionId, at: 1, actor: 'director', changes: [], kind: 'prompt', promptId: 'prompt-1' }));

  const now = Date.now();
  const buildJob = submitJob(tx, project.projectId, 'req-build-' + project.projectId, {
    kind: 'build', approval, references: [],
  });
  settle(tx, claimNext(tx, now)!, { kind: 'advance', progress: 1, checkpoint: null }, {
    canPublish: () => true,
    publish(innerTx) {
      publishResult(innerTx, project.projectId, buildJob.id, {
        kind: 'build', revisionId: built.revisionId, previews: built.variants.map(v => v.id),
      });
    },
  }, now);
});

if (wholeGame) {
  const plan = GamePlan.parse({
    placeAndMood: 'Harbor at dusk',
    title: 'Lantern Cove',
    grid: { columns: 5, rows: 3 },
    windows: 'columns',
    bonusLook: false,
    symbols: [
      { id: 'lantern', name: 'Brass lantern' },
      { id: 'wheel', name: "Ship's wheel" },
      { id: 'anchor', name: 'Blue anchor' },
      { id: 'shell', name: 'Pink shell', shape: 'a wide fan with ridges' },
      { id: 'fish', name: 'Green fish' },
      { id: 'bell', name: 'Golden bell' },
    ],
    conceptSymbols: ['lantern', 'wheel', 'anchor', 'shell', 'fish', 'bell'],
  });
  const look = SymbolLook.parse({
    style: 'Storybook cartoon',
    line: 'Bold and dark',
    form: 'A little rounded',
    material: 'Matte paint, worn brass',
    light: 'Dusk, warm lantern light',
  });

  const job = db.write(tx => startSymbolSheetStep(tx, project.projectId, {
    requestId: randomUUID(),
    sourceId: conceptId,
    plan,
    look,
    boardState: 'empty_reels',
    hasFigure: true,
  }, { wholeGame: true }));

  const makePieces = async (colors: [number, number, number][]) => {
    const records = [];
    const files = [];
    for (let i = 0; i < colors.length; i++) {
      const rawId = randomUUID();
      const finishedId = randomUUID();
      const shadowId = randomUUID();
      const bytes = await solidPng(128, 128, [...colors[i]!, 255]);
      const shadowBytes = await solidPng(128, 128, [0, 0, 0, 120]);
      files.push({ id: rawId, bytes }, { id: finishedId, bytes }, { id: shadowId, bytes: shadowBytes });
      records.push({
        index: i,
        rawId,
        finishedId,
        shadowId,
        region: { x: (i % 3) * 140, y: Math.floor(i / 3) * 140, width: 128, height: 128 },
      });
    }
    return { records, files };
  };

  const set1 = await makePieces([[255, 200, 80], [180, 120, 60], [80, 160, 210], [240, 130, 150], [90, 200, 160], [255, 190, 70]]);
  const set2 = await makePieces([[245, 190, 70], [170, 110, 50], [70, 150, 200], [230, 120, 140], [80, 190, 150], [245, 180, 60]]);
  const set3 = await makePieces([[235, 180, 60], [160, 100, 40], [60, 140, 190], [220, 110, 130], [70, 180, 140], [160, 100, 40], [160, 100, 40]]);

  const triesEntries: TryEntry[] = [];
  for (const [idx, s] of [set1, set2, set3].entries()) {
    const variantId = randomUUID();
    const sheetBytes = await solidPng(1152, 672, [20, 20, 24, 255]);
    const stg = await store.stagePublication(project.projectId, {
      variant: {
        id: variantId,
        assetId: variantId,
        sourceId: conceptId,
        pivot: { x: 576, y: 336 },
        crop: { source: { width: 1152, height: 672 }, output: { width: 1152, height: 672 }, region: { x: 0, y: 0, width: 1152, height: 672 } },
      },
      prompt: 'symbol-sheet',
      provider: 'comfyui',
      model: 'flux-kontext',
      workflow: { id: 'flux-symbol-sheet', version: 'v1' },
      references: [conceptId],
      derivatives: s.files.map(f => f.id),
      settings: {
        step: 'symbol-sheet',
        tryIndex: idx + 1,
        seed: trySeed(job.id, idx + 1),
        settingsVersion: SYMBOL_SETTINGS_VERSION,
        look,
        symbolNames: plan.symbols.map(sym => sym.name),
        pieces: s.records,
      },
    }, [{ id: variantId, bytes: sheetBytes }, ...s.files]);
    db.write(tx => stg(tx));
    triesEntries.push({
      index: idx + 1,
      status: 'ready',
      variantId,
      seed: trySeed(job.id, idx + 1),
      measures: { symbolCount: s.records.length, settingsVersion: SYMBOL_SETTINGS_VERSION },
    });
  }

  db.write(tx => {
    publishResult(tx, project.projectId, job.id, {
      kind: 'tries',
      step: 'symbol-sheet',
      firstJobId: job.id,
      tries: triesEntries,
    });
    tx.run("UPDATE worker_jobs SET job = json_set(job, '$.state', 'completed', '$.progress', 1) WHERE id = ?", job.id);
  });
}

const port = await freePort();
const origin = `http://127.0.0.1:${port}`;
const app = await createApi({ db, origin, key: randomBytes(32), artworkRoot, wholeGame });
await app.listen(0, '127.0.0.1');
const apiUrl = await app.getUrl();
const server = await preview({
  configFile: false,
  build: { outDir: resolve(import.meta.dirname, '../dist/harness') },
  preview: {
    host: '127.0.0.1',
    port,
    strictPort: true,
    cors: false,
    proxy: { '^/(projects|session|concepts|plan-idea)(/|$)': { target: apiUrl } },
  },
});
const url = server.resolvedUrls!.local[0]!;
process.send?.(url);

const shutdown = async () => {
  await server.close();
  await app.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
  process.exit(0);
};
process.once('disconnect', () => { void shutdown(); });
process.once('SIGINT', () => { void shutdown(); });
process.once('SIGTERM', () => { void shutdown(); });
