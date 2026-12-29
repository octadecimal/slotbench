import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { hash } from '@node-rs/argon2';
import sharp from 'sharp';
import { preview } from 'vite';
import { z } from 'zod';
import { artworkStore } from '../../../libs/scenaria/artwork/index.ts';
import {
  ApprovedBreakdown, BuiltScene, GamePlan, SymbolLook, SYMBOL_SETTINGS_VERSION, type TryEntry,
} from '../../../libs/scenaria/contracts/index.ts';
import { publishResult, submitJob } from '../../../libs/scenaria/jobs/index.ts';
import { createProject, insertAccount } from '../../../libs/scenaria/projects/index.ts';
import { claimNext, settle } from '../../../libs/scenaria/queue/index.ts';
import { trySeed } from '../../../libs/scenaria/tries/index.ts';
import { startSymbolSheetStep } from '../../../libs/scenaria/tries/steps.ts';
import { migrateApiDatabase, openApiDatabase } from '../api/database.ts';
import { createApi } from '../api/http.ts';
import { freePort } from './scenaria-test-port.ts';

async function svgPng(width: number, height: number, body: string): Promise<Buffer> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${body}</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

const SYMBOL_SVGS: Record<string, (tint: string) => string> = {
  lantern: tint => `<g transform="translate(64 64) scale(1.15)">
    <path d="M-14-36h28l6 10h-40z" fill="#8a5a2b"/><path d="M-20-24h40v48h-40z" fill="${tint}"/>
    <path d="M-20-24h40v48h-40zM-7-24v48M7-24v48" fill="none" stroke="#6f4520" stroke-width="5"/>
    <path d="M-26 24h52v11h-52z" fill="#8a5a2b"/><circle cy="2" r="9" fill="#fff6d8"/></g>`,
  wheel: tint => `<g transform="translate(64 64) scale(1.15)">
    <g stroke="#8d5524" stroke-width="7" stroke-linecap="round"><path d="M0-42V42M-42 0H42M-30-30 30 30M30-30-30 30"/></g>
    <circle r="27" fill="none" stroke="${tint}" stroke-width="9"/><circle r="9" fill="#ffd27a" stroke="#8d5524" stroke-width="4"/></g>`,
  anchor: tint => `<g transform="translate(64 64) scale(1.15)" fill="none" stroke="${tint}" stroke-width="9" stroke-linecap="round" stroke-linejoin="round">
    <path d="M0-20V36M-17-6H17M-36 10C-30 34-12 40 0 40S30 34 36 10"/><circle cy="-30" r="9"/></g>`,
  shell: tint => `<g transform="translate(64 64) scale(1.15)">
    <path d="M0 36C-46 20-42-34 0-36 42-34 46 20 0 36Z" fill="${tint}"/>
    <path d="M0 34V-34M0 34-22-24M0 34 22-24M0 34-36-4M0 34 36-4" stroke="#b9506a" stroke-width="4" fill="none"/></g>`,
  fish: tint => `<g transform="translate(60 64) scale(1.0)">
    <path d="M-34 0C-20-28 16-28 30 0 16 28-20 28-34 0Z" fill="${tint}"/>
    <path d="M26 0 44-18V18Z" fill="#3f9c86"/><circle cx="-18" cy="-6" r="5" fill="#123"/>
    <path d="M-4-18C4-6 4 6-4 18" stroke="#3f9c86" stroke-width="4" fill="none"/></g>`,
  bell: tint => `<g transform="translate(64 64) scale(1.15)">
    <path d="M-30 22C-22 8-24-34 0-36 24-34 22 8 30 22Z" fill="${tint}"/>
    <path d="M-34 22h68v9h-68z" fill="#c9822b"/><circle cy="37" r="7" fill="#8d5524"/></g>`,
};

const BG_SVG = `<defs><linearGradient id="sky" x2="0" y2="1"><stop stop-color="#2b3a66"/><stop offset=".5" stop-color="#8b5f7d"/><stop offset=".8" stop-color="#ee9a62"/></linearGradient></defs>
  <rect width="1152" height="672" fill="url(#sky)"/>
  <circle cx="1002" cy="134" r="50" fill="#fff0cf"/>
  <path d="M0 470H1152V672H0Z" fill="#6c4f6c"/>
  <path d="M0 564H1152V672H0Z" fill="#6d4a34"/>
  <rect x="330" y="158" width="492" height="396" fill="#553459"/>`;

const FRAME_SVG = `<path fill-rule="evenodd" d="M296 124h560v464h-560zM330 158v396h492v-396z" fill="#8a5a2b"/>
  <rect x="296" y="124" width="560" height="464" rx="6" fill="none" stroke="#40250f" stroke-width="5"/>
  <rect x="327" y="155" width="498" height="402" fill="none" stroke="#e0bf83" stroke-width="6"/>`;

const MASK_SVG = `<rect width="1152" height="672" fill="#000"/><rect x="330" y="158" width="492" height="396" fill="#fff"/>`;

const wholeGame = !process.argv.includes('--hosted');
const dir = mkdtempSync(join(tmpdir(), 'scenaria-21a-e2e-'));
const artworkRoot = join(dir, 'art');
const db = await openApiDatabase(join(dir, 'db.sqlite'));
await migrateApiDatabase(db);
const ownerId = db.write(tx => insertAccount(tx, 'test', 'unused'));
const passwordHash = await hash('test');
db.write(tx => { tx.run('UPDATE accounts SET password_hash = ? WHERE id = ?', passwordHash, ownerId); });

const store = artworkStore(db, artworkRoot);
const bgBytes = await svgPng(1152, 672, BG_SVG);
const frameBytes = await svgPng(1152, 672, FRAME_SVG);
const maskBytes = await svgPng(1152, 672, MASK_SVG);
const conceptBytes = await svgPng(1152, 672, BG_SVG + FRAME_SVG);
const shadowBytes = await svgPng(128, 128, '<ellipse cx="66" cy="70" rx="34" ry="26" fill="rgba(0,0,0,0.45)"/>');

async function seedProject(name: string, mode: 'completed' | 'painting' | 'failed' | 'none') {
  const { project } = db.write(tx => createProject(tx, ownerId, { name, requestId: randomUUID() }));
  const bgId = randomUUID();
  const frameId = randomUUID();
  const maskId = randomUUID();
  const conceptId = randomUUID();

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
          bg: { position: { x: 576, y: 336 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, visible: true },
          reels: { position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, visible: true },
          frame: { position: { x: 576, y: 336 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, visible: true },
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
      roots: ['frame', 'reels', 'bg'],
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
      roots: ['frame', 'reels', 'bg'],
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

  if (mode === 'none') return;

  const plan = GamePlan.parse({
    placeAndMood: 'Harbor at dusk',
    title: name,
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

  async function makePieces(keys: [string, string][]) {
    const records = [];
    const files = [];
    const registers: Awaited<ReturnType<typeof store.stagePublication>>[] = [];
    const pieceCrop = {
      source: { width: 128, height: 128 },
      output: { width: 128, height: 128 },
      region: { x: 0, y: 0, width: 128, height: 128 },
    };
    const piecePivot = { x: 64, y: 64 };
    for (let i = 0; i < keys.length; i++) {
      const [key, color] = keys[i]!;
      const rawId = randomUUID();
      const finishedId = randomUUID();
      const shadowId = randomUUID();
      const bytes = await svgPng(128, 128, SYMBOL_SVGS[key]!(color));
      files.push({ id: rawId, bytes });
      registers.push(
        await store.stagePublication(project.projectId, {
          variant: { id: finishedId, assetId: finishedId, sourceId: finishedId, pivot: piecePivot, crop: pieceCrop },
          prompt: 'symbol-sheet',
          provider: 'comfyui',
          model: 'flux-kontext',
          workflow: { id: 'flux-symbol-sheet', version: 'v1' },
          references: [conceptId],
          derivatives: [],
          settings: { step: 'symbol-sheet', pieceIndex: i, role: 'finished' },
        }, [{ id: finishedId, bytes }]),
        await store.stagePublication(project.projectId, {
          variant: { id: shadowId, assetId: shadowId, sourceId: shadowId, pivot: piecePivot, crop: pieceCrop },
          prompt: 'symbol-sheet',
          provider: 'comfyui',
          model: 'flux-kontext',
          workflow: { id: 'flux-symbol-sheet', version: 'v1' },
          references: [conceptId],
          derivatives: [],
          settings: { step: 'symbol-sheet', pieceIndex: i, role: 'shadow' },
        }, [{ id: shadowId, bytes: shadowBytes }]),
      );
      records.push({
        index: i,
        rawId,
        finishedId,
        shadowId,
        region: { x: (i % 3) * 140, y: Math.floor(i / 3) * 140, width: 128, height: 128 },
      });
    }
    return { records, files, registers };
  }

  const set1Spec: [string, string][] = [['lantern', '#ffd27a'], ['wheel', '#c98843'], ['anchor', '#5fa8c9'], ['shell', '#f08a9c'], ['fish', '#6fd0b5'], ['bell', '#ffbf4a']];
  const set2Spec: [string, string][] = [['lantern', '#ffe3a3'], ['wheel', '#d99b56'], ['anchor', '#7ec0e0'], ['shell', '#f7a3b2'], ['fish', '#8be0c8'], ['bell', '#ffd26e']];
  const set3Spec: [string, string][] = [['lantern', '#e8ba62'], ['wheel', '#b57435'], ['anchor', '#4c94b5'], ['shell', '#e0788a'], ['fish', '#5ab89e']];

  const specs = mode === 'painting' ? [set1Spec] : mode === 'failed' ? [set1Spec, null, set3Spec] : [set1Spec, set2Spec, set3Spec];
  const triesEntries: TryEntry[] = [];
  for (let idx = 0; idx < specs.length; idx++) {
    const spec = specs[idx];
    if (!spec) {
      triesEntries.push({
        index: idx + 1,
        status: 'failed',
        seed: trySeed(job.id, idx + 1),
        reason: 'The image host stopped answering. The other sets are safe.',
      });
      continue;
    }
    const variantId = randomUUID();
    const s = await makePieces(spec);
    const sheetBytes = await svgPng(1152, 672, '<rect width="1152" height="672" fill="#1d1a19"/>');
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
    db.write(tx => {
      stg(tx);
      for (const reg of s.registers) reg(tx);
    });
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
    const nextState = mode === 'painting' ? 'running' : 'completed';
    const nextProgress = mode === 'painting' ? 1 / 3 : 1;
    tx.run(
      "UPDATE worker_jobs SET job = json_set(job, '$.state', ?, '$.progress', ?, '$.checkpoint', json(?)) WHERE id = ?",
      nextState,
      nextProgress,
      JSON.stringify({ tries: triesEntries }),
      job.id,
    );
  });
}

await seedProject('Lantern Cove', wholeGame ? 'completed' : 'none');
if (wholeGame) {
  await seedProject('Harbor Painting', 'painting');
  await seedProject('Harbor Failed', 'failed');
}

const planSources = wholeGame ? {
  subscription: {
    model: 'synthetic-preview',
    supportsImages: false,
    enabled: true,
    installed: () => true,
    ask(data: string) {
      if (data.includes('Mode: look')) {
        return Promise.resolve(JSON.stringify({
          style: 'Storybook cartoon',
          line: 'Bold and dark',
          form: 'A little rounded',
          material: 'Matte paint, worn brass',
          light: 'Dusk, warm lantern light',
        }));
      }
      if (data.includes('Mode: suggest')) {
        return Promise.resolve(JSON.stringify({
          symbols: [
            { name: 'Brass lantern' },
            { name: "Ship's wheel" },
            { name: 'Blue anchor' },
            { name: 'Pink shell', shape: 'a wide fan with ridges' },
            { name: 'Green fish' },
            { name: 'Golden bell' },
          ],
        }));
      }
      return Promise.resolve(JSON.stringify({
        notes: [
          { id: 'shell', shape: 'a wide fan with ridges' },
          { id: 'fish', why: 'Two words can confuse the painter.', better: 'Green fish' },
        ],
      }));
    },
  },
  openrouter: {
    model: 'openai/gpt-6.1-terra',
    supportsImages: true,
    hasKey: () => false,
    estimatedCostUsd: 0.001,
    ask: () => Promise.resolve('{}'),
  },
} : undefined;

const port = await freePort();
const origin = `http://127.0.0.1:${port}`;
const app = await createApi({ db, origin, key: randomBytes(32), artworkRoot, wholeGame, ...(planSources && { planSources }) });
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
const delayArg = process.argv.find(a => a.startsWith('--complete-delay='));
const completeDelayMs = delayArg ? Number(delayArg.split('=')[1]) : 0;
const firstSeenAt = new Map<string, number>();
const autoCompleteTimer = process.argv.includes('--complete-queued')
  ? setInterval(() => {
    void (async () => {
      const queued = z.array(z.object({ id: z.string(), project: z.string(), requestId: z.string(), payload: z.string() })).parse(
        db.read(tx => tx.all(`
          SELECT id, project, json_extract(job, '$.requestId') AS requestId, json_extract(job, '$.payload') AS payload
          FROM worker_jobs
          WHERE json_extract(job, '$.state') = 'queued'
            AND json_extract(job, '$.payload.step') = 'symbol-sheet'
        `)),
      );
      for (const row of queued) {
        if (completeDelayMs > 0) {
          const seen = firstSeenAt.get(row.id) ?? Date.now();
          if (!firstSeenAt.has(row.id)) firstSeenAt.set(row.id, seen);
          if (Date.now() - seen < completeDelayMs) continue;
        }
        const isSingleSetRetry = row.requestId.startsWith('retrySet__');
        const tryCount = isSingleSetRetry ? 1 : 3;
        const payload = z.object({
          firstJobId: z.string().optional(),
          operation: z.object({
            sourceId: z.string(),
            look: SymbolLook,
            symbolNames: z.array(z.string()),
          }),
        }).parse(JSON.parse(row.payload));
        const specs: [string, string][] = [
          ['lantern', '#ffe8a3'], ['wheel', '#d99b56'], ['anchor', '#3fd4ff'],
          ['shell', '#f7a3b2'], ['fish', '#8be0c8'], ['bell', '#ffd26e'],
        ];
        const triesEntries: TryEntry[] = [];
        for (let idx = 0; idx < tryCount; idx++) {
          const variantId = randomUUID();
          const records = [];
          const rawFiles = [];
          const registers: Awaited<ReturnType<typeof store.stagePublication>>[] = [];
          const pieceCrop = {
            source: { width: 128, height: 128 },
            output: { width: 128, height: 128 },
            region: { x: 0, y: 0, width: 128, height: 128 },
          };
          const piecePivot = { x: 64, y: 64 };
          for (let i = 0; i < specs.length; i++) {
            const [key, color] = specs[i]!;
            const rawId = randomUUID();
            const finishedId = randomUUID();
            const shadowId = randomUUID();
            const bytes = await svgPng(128, 128, SYMBOL_SVGS[key]!(color));
            rawFiles.push({ id: rawId, bytes });
            registers.push(
              await store.stagePublication(row.project, {
                variant: { id: finishedId, assetId: finishedId, sourceId: finishedId, pivot: piecePivot, crop: pieceCrop },
                prompt: 'symbol-sheet',
                provider: 'comfyui',
                model: 'flux-kontext',
                workflow: { id: 'flux-symbol-sheet', version: 'v1' },
                references: [payload.operation.sourceId],
                derivatives: [],
                settings: { step: 'symbol-sheet', pieceIndex: i, role: 'finished' },
              }, [{ id: finishedId, bytes }]),
              await store.stagePublication(row.project, {
                variant: { id: shadowId, assetId: shadowId, sourceId: shadowId, pivot: piecePivot, crop: pieceCrop },
                prompt: 'symbol-sheet',
                provider: 'comfyui',
                model: 'flux-kontext',
                workflow: { id: 'flux-symbol-sheet', version: 'v1' },
                references: [payload.operation.sourceId],
                derivatives: [],
                settings: { step: 'symbol-sheet', pieceIndex: i, role: 'shadow' },
              }, [{ id: shadowId, bytes: shadowBytes }]),
            );
            records.push({
              index: i,
              rawId,
              finishedId,
              shadowId,
              region: { x: (i % 3) * 140, y: Math.floor(i / 3) * 140, width: 128, height: 128 },
            });
          }
          const sheetBytes = await svgPng(1152, 672, '<rect width="1152" height="672" fill="#1d1a19"/>');
          const stg = await store.stagePublication(row.project, {
            variant: {
              id: variantId,
              assetId: variantId,
              sourceId: payload.operation.sourceId,
              pivot: { x: 576, y: 336 },
              crop: { source: { width: 1152, height: 672 }, output: { width: 1152, height: 672 }, region: { x: 0, y: 0, width: 1152, height: 672 } },
            },
            prompt: 'symbol-sheet',
            provider: 'comfyui',
            model: 'flux-kontext',
            workflow: { id: 'flux-symbol-sheet', version: 'v1' },
            references: [payload.operation.sourceId],
            derivatives: rawFiles.map(f => f.id),
            settings: {
              step: 'symbol-sheet',
              tryIndex: idx + 1,
              seed: trySeed(row.id, idx + 1),
              settingsVersion: SYMBOL_SETTINGS_VERSION,
              look: payload.operation.look,
              symbolNames: payload.operation.symbolNames,
              pieces: records,
            },
          }, [{ id: variantId, bytes: sheetBytes }, ...rawFiles]);
          db.write(tx => {
            stg(tx);
            for (const reg of registers) reg(tx);
          });
          triesEntries.push({
            index: idx + 1,
            status: 'ready',
            variantId,
            seed: trySeed(row.id, idx + 1),
            measures: { symbolCount: records.length, settingsVersion: SYMBOL_SETTINGS_VERSION },
          });
        }
        db.write(tx => {
          publishResult(tx, row.project, row.id, {
            kind: 'tries',
            step: 'symbol-sheet',
            firstJobId: payload.firstJobId ?? row.id,
            tries: triesEntries,
          });
          tx.run(
            "UPDATE worker_jobs SET job = json_set(job, '$.state', ?, '$.progress', ?, '$.checkpoint', ?) WHERE id = ?",
            isSingleSetRetry ? 'cancelled' : 'completed',
            isSingleSetRetry ? 1 / 3 : 1,
            JSON.stringify({ tries: triesEntries }),
            row.id,
          );
        });
      }
    })();
  }, 200)
  : undefined;
process.send?.(url);

const shutdown = async () => {
  if (autoCompleteTimer) clearInterval(autoCompleteTimer);
  await server.close();
  await app.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
  process.exit(0);
};
process.once('disconnect', () => { void shutdown(); });
process.once('SIGINT', () => { void shutdown(); });
process.once('SIGTERM', () => { void shutdown(); });
