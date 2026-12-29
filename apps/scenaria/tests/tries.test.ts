import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { hash } from '@node-rs/argon2';
import sharp from 'sharp';
import { z } from 'zod';
import { artworkStore, findArtwork } from '../../../libs/scenaria/artwork/index.ts';
import {
  BuiltScene, GamePlan, JobPayload, JobResult, StepJob, TriesResult,
  type ImageOperations, type OperationInput,
} from '../../../libs/scenaria/contracts/index.ts';
import { appendChat, publishResult, readJob, requestMessage, submitJob } from '../../../libs/scenaria/jobs/index.ts';
import { appMigrations } from '../../../libs/scenaria/migrations/index.ts';
import { appendEvent, openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { createProject, insertAccount, projectMigrations } from '../../../libs/scenaria/projects/index.ts';
import { ProviderError } from '../../../libs/scenaria/provider/index.ts';
import { designGuide } from '../../../libs/scenaria/provider/design.ts';
import { prepareLayer, ReelAreaRefused } from '../../../libs/scenaria/provider/layers.ts';
import { controlJob, getJob, InvalidTransition } from '../../../libs/scenaria/queue/index.ts';
import { initializeFromPieces, openScene, RevisionMissing, WholeGameDisabled } from '../../../libs/scenaria/revisions/index.ts';
import 'tsx/esm';
import { backupPoint, RecoveryError, restorePoint, validateInventory, type PrivateStore } from '../hosted/recovery.ts';
import { creativeWorker } from '../worker/creative.ts';
import { runTurn } from '../worker/runner.ts';
import { stepResolver } from '../worker/tries.ts';

const { createApi } = await import('../api/http.ts');

function setupDb(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'scenaria-tries-'));
  const artRoot = join(dir, 'art');
  const db = openDatabase(join(dir, 'scenaria.sqlite'));
  db.migrate(projectMigrations);
  const ownerId = db.write(tx => insertAccount(tx, 'artist', 'unused'));
  const { projectId, sceneId } = db.write(tx =>
    createProject(tx, ownerId, { requestId: 'create-proj', name: 'Tries Test' }).project);
  db.migrate(appMigrations);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, artRoot, db, ownerId, projectId, sceneId };
}

function memoryStore(): PrivateStore {
  const objects = new Map<string, Buffer>();
  return {
    async put(key, source) { objects.set(key, await readFile(source)); },
    async get(key, destination) {
      const value = objects.get(key);
      if (!value) throw new Error(`Missing object: ${key}`);
      await writeFile(destination, value);
    },
  };
}

/** Builds a valid PNG with an injected tEXt chunk containing secret workflow metadata. */
async function pngWithWorkflowChunk(width: number, height: number, fill: [number, number, number, number], text: string) {
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = fill[0];
    rgba[i + 1] = fill[1];
    rgba[i + 2] = fill[2];
    rgba[i + 3] = fill[3];
  }
  const clean = await sharp(rgba, { raw: { width, height, channels: 4 } }).png().toBuffer();
  const keyword = Buffer.from('workflow\0' + text, 'latin1');
  const chunk = Buffer.alloc(12 + keyword.length);
  chunk.writeUInt32BE(keyword.length, 0);
  chunk.write('tEXt', 4, 4, 'latin1');
  keyword.copy(chunk, 8);
  // CRC32 over type + data
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[n] = c >>> 0;
  }
  let crc = 0xffffffff;
  for (let i = 4; i < 8 + keyword.length; i++) {
    crc = crcTable[(crc ^ chunk[i]!) & 0xff]! ^ (crc >>> 8);
  }
  chunk.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 8 + keyword.length);
  // Insert right before IEND (last 12 bytes)
  const iendStart = clean.length - 12;
  return {
    rgba,
    png: Buffer.concat([clean.subarray(0, iendStart), chunk, clean.subarray(iendStart)]),
  };
}

const samplePlan = {
  placeAndMood: 'Moonlit enchanted pond at dusk',
  title: 'Moonlit Pond',
  host: 'Copper lantern keeper',
  sidePiece: 'Stone frog',
  frame: 'Carved dark wood frame',
  grid: { columns: 5, rows: 3 },
  windows: 'single' as const,
  bonusLook: true,
  symbols: [
    { id: 'sym.lotus', name: 'Golden lotus' },
    { id: 'sym_koi', name: 'Koi fish' },
  ],
};

function conceptStepInput(plan: GamePlan = samplePlan): StepJob {
  return StepJob.parse({
    kind: 'step',
    step: 'concept',
    workflow: { id: 'flux-concept', version: 'v2' },
    operation: {
      kind: 'concept',
      prompt: 'Moonlit pond slot game',
      dimensions: { width: 64, height: 64 },
      references: [],
    },
    plan,
    areas: [{ id: 'frame', name: 'Frame', kind: 'frame', region: { x: 8, y: 8, width: 48, height: 48 } }],
  });
}

function fakeProvider(
  handler: (input: OperationInput, callIndex: number) => Promise<{ rgba: Uint8Array; png?: Buffer; dimensions?: { width: number; height: number } }>,
): ImageOperations {
  let calls = 0;
  return {
    available: () => Promise.resolve(true),
    async run(input) {
      calls++;
      const out = await handler(input, calls);
      const dimensions = out.dimensions ?? ('dimensions' in input.operation ? input.operation.dimensions : { width: 64, height: 64 });
      if (input.operation.kind === 'concept') {
        return {
          requestId: input.requestId,
          dimensions,
          workflow: input.workflow,
          provider: 'comfyui',
          model: 'test-model',
          rgba: new Uint8Array(out.rgba),
          ...(out.png && {
            png: new Uint8Array(out.png),
            provenance: {
              requestId: input.requestId,
              dimensions,
              workflow: input.workflow,
              provider: 'comfyui',
              model: 'test-model',
              seed: input.seed ?? 0,
              prompt: input.operation.prompt,
              ...(input.operation.instructions !== undefined && { instructions: input.operation.instructions }),
              references: input.operation.references,
              settings: {},
            },
          }),
        };
      }
      const isVariantOp = input.operation.kind === 'extract' || input.operation.kind === 'regenerate' || input.operation.kind === 'refine';
      return {
        requestId: input.requestId,
        dimensions,
        workflow: input.workflow,
        provider: 'comfyui',
        model: 'test-model',
        rgba: new Uint8Array(out.rgba),
        layer: {
          operation: input.operation,
          original: out.png ? new Uint8Array(out.png) : new Uint8Array([1]),
          processing: 'test',
          ...(input.seed !== undefined && { seed: input.seed }),
          settings: {},
          ...(isVariantOp && 'region' in input.operation && {
            lighting: 'test',
            lightingClearance: 'clear' as const,
            variant: {
              crop: { source: input.operation.dimensions, region: input.operation.region, output: dimensions },
              unmasked: new Uint8Array(out.rgba),
              alpha: new Uint8Array(dimensions.width * dimensions.height).fill(255),
              effects: { shadow: new Uint8Array(out.rgba.length), glow: new Uint8Array(out.rgba.length) },
            },
          }),
        },
      };
    },
  };
}

void test('all specified record shapes validate and reject invalid inputs', () => {
  assert.ok(GamePlan.parse(samplePlan));
  assert.ok(GamePlan.parse({ ...samplePlan, artStyle: 'Painterly gouache' }));
  assert.ok(GamePlan.parse({ ...samplePlan, colors: 'Deep indigo and warm gold' }));
  assert.ok(GamePlan.parse({ ...samplePlan, conceptSymbols: ['sym.lotus'] }));
  const sixSymbols = [
    { id: 's1', name: 'One' }, { id: 's2', name: 'Two' }, { id: 's3', name: 'Three' },
    { id: 's4', name: 'Four' }, { id: 's5', name: 'Five' }, { id: 's6', name: 'Six' },
    { id: 's7', name: 'Seven' },
  ];
  assert.ok(GamePlan.parse({
    ...samplePlan,
    artStyle: 'Painterly gouache',
    colors: 'Deep indigo and warm gold',
    symbols: sixSymbols,
    conceptSymbols: ['s1', 's2', 's3', 's4', 's5', 's6'],
  }));
  // Refuse 7 conceptSymbols, duplicate, unknown, empty, and blank artStyle/colors.
  assert.throws(() => GamePlan.parse({
    ...samplePlan,
    symbols: sixSymbols,
    conceptSymbols: ['s1', 's2', 's3', 's4', 's5', 's6', 's7'],
  }));
  assert.throws(() => GamePlan.parse({ ...samplePlan, conceptSymbols: ['sym.lotus', 'sym.lotus'] }));
  assert.throws(() => GamePlan.parse({ ...samplePlan, conceptSymbols: ['unknown_sym'] }));
  assert.throws(() => GamePlan.parse({ ...samplePlan, conceptSymbols: [] }));
  assert.throws(() => GamePlan.parse({ ...samplePlan, artStyle: '' }));
  assert.throws(() => GamePlan.parse({ ...samplePlan, artStyle: '   ' }));
  assert.throws(() => GamePlan.parse({ ...samplePlan, colors: '' }));
  assert.throws(() => GamePlan.parse({ ...samplePlan, colors: '   ' }));
  assert.throws(() => GamePlan.parse({
    ...samplePlan,
    symbols: [{ id: 'dup', name: 'A' }, { id: 'dup', name: 'B' }],
  }));
  assert.throws(() => GamePlan.parse({
    ...samplePlan,
    symbols: [{ id: 'bad id!', name: 'A' }],
  }));

  const stepPayload = JobPayload.parse(conceptStepInput());
  assert.equal(stepPayload.kind, 'step');
  assert.equal(stepPayload.count, 3);

  // Accepts count 1 on single-try enlargeBoard steps and rejects count 1/2 on concept steps, out-of-bounds operation, and out-of-bounds area.
  const sixSymbolPlan: GamePlan = {
    ...samplePlan,
    symbols: [
      { id: 'sym-1', name: 'Red gem' },
      { id: 'sym-2', name: 'Blue bell' },
      { id: 'sym-3', name: 'Green leaf' },
      { id: 'sym-4', name: 'Gold crown' },
      { id: 'sym-5', name: 'Purple orb' },
      { id: 'sym-6', name: 'Silver coin' },
    ],
  };
  assert.equal(
    StepJob.parse({
      ...conceptStepInput(sixSymbolPlan),
      operation: {
        kind: 'enlargeBoard',
        sourceId: 'art-1',
        dimensions: { width: 1152, height: 672 },
        region: { x: 312, y: 166, width: 528, height: 328 },
        outputDimensions: { width: 2112, height: 1312 },
        grid: { columns: 5, rows: 3 },
      },
      workflow: { id: 'ultrasharp-board', version: 'v1' },
      count: 1,
    }).count,
    1,
  );
  assert.throws(() => StepJob.parse({ ...conceptStepInput(), count: 1 }));
  assert.throws(() => StepJob.parse({ ...conceptStepInput(), count: 2 }));
  assert.throws(() => StepJob.parse({
    ...conceptStepInput(),
    step: 'inpaint',
    workflow: { id: 'flux-empty', version: 'v1' },
    operation: {
      kind: 'inpaint',
      sourceId: 'art-1',
      dimensions: { width: 64, height: 64 },
      regions: [{ x: 8, y: 8, width: 16, height: 16 }],
      prompt: 'empty',
    },
    count: 1,
  }));
  assert.equal(
    StepJob.parse({
      ...conceptStepInput(),
      step: 'inpaint',
      workflow: { id: 'flux-empty', version: 'v1' },
      operation: {
        kind: 'inpaint',
        sourceId: 'art-1',
        dimensions: { width: 64, height: 64 },
        regions: [{ x: 8, y: 8, width: 16, height: 16 }],
        prompt: 'empty',
      },
      count: 3,
    }).count,
    3,
  );
  assert.throws(() => StepJob.parse({
    kind: 'step',
    step: 'empty-bg',
    workflow: { id: 'flux-empty', version: 'v1' },
    operation: {
      kind: 'inpaint',
      sourceId: 'src-1',
      dimensions: { width: 32, height: 32 },
      regions: [{ x: 20, y: 20, width: 20, height: 20 }],
      prompt: 'out of bounds',
    },
  }));
  assert.throws(() => StepJob.parse({
    ...conceptStepInput(),
    areas: [{ id: 'bad', name: 'Bad', region: { x: 40, y: 40, width: 32, height: 32 } }],
  }));

  const result = JobResult.parse({
    kind: 'tries',
    step: 'concept',
    firstJobId: 'job-1',
    tries: [
      {
        index: 1,
        status: 'ready',
        variantId: 'var-1',
        seed: 42,
        measures: { outsideChange: 0.12, hardlyChanged: false, gridDistance: 2.5, openingSize: { width: 40, height: 30 }, windowOpenShare: { width: 0.82, height: 0.77 } },
        remadeReason: 'Made again: nothing bounded the reels at the bottom.',
      },
      { index: 2, status: 'failed', seed: 43, reason: 'The image model did not return a usable picture.' },
    ],
    pick: {
      requestId: 'pick-req-1',
      choice: { kind: 'try', jobId: 'job-1', variantId: 'var-1' },
      replaces: { kind: 'keep' },
      pickedAt: new Date().toISOString(),
    },
  });
  assert.equal(result.kind, 'tries');
});

void test('wholeGame off by default refuses step submission, worker execution, and piece initialization', async t => {
  const { db, artRoot, ownerId, projectId, sceneId } = setupDb(t);

  assert.throws(
    () => db.write(tx => submitJob(tx, projectId, 'req-off', conceptStepInput())),
    WholeGameDisabled,
  );

  // Even if a step job exists in the DB, a default worker (wholeGame: false) refuses it without calling provider.
  const job = db.write(tx => submitJob(tx, projectId, 'req-on', conceptStepInput(), null, undefined, { wholeGame: true }));
  let providerCalled = false;
  const worker = creativeWorker(db, artRoot); // wholeGame defaults to false
  const provider: ImageOperations = {
    available: () => Promise.resolve(true),
    run() {
      providerCalled = true;
      return Promise.reject(new Error('Should not run'));
    },
  };
  await runTurn(db, provider, worker.handler);
  assert.equal(providerCalled, false);
  const blocked = db.read(tx => readJob(tx, projectId, job.id));
  assert.equal(blocked.state, 'blocked');

  // initializeFromPieces is also gated off by default.
  const doc = BuiltScene.parse({
    schemaVersion: 1,
    state: 'built',
    projectId,
    sceneId,
    revisionId: 'rev-1',
    layouts: {
      landscape: {
        size: { width: 64, height: 64 },
        safeArea: { x: 0, y: 0, width: 64, height: 64 },
        placements: {
          bg: { position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, visible: true },
          reels: { position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, visible: true },
        },
      },
    },
    grid: { columns: 5, rows: 3, opening: { x: 8, y: 8, width: 48, height: 48 }, symbols: Array(15).fill('sun') },
    hierarchy: {
      roots: ['bg', 'reels'],
      elements: [
        { kind: 'background', id: 'bg', name: 'Background', assetId: 'a1', variantId: 'v1' },
        { kind: 'reels', id: 'reels', name: 'Reels' },
      ],
    },
    variants: [{ id: 'v1', assetId: 'a1', sourceId: 'v1', pivot: { x: 0, y: 0 }, crop: { source: { width: 64, height: 64 }, region: { x: 0, y: 0, width: 64, height: 64 }, output: { width: 64, height: 64 } } }],
  });
  assert.throws(
    () => db.write(tx => initializeFromPieces(tx, { ownerId, projectId }, {
      type: 'InitializeFromPieces',
      commandId: 'cmd-1',
      conceptJobId: job.id,
      plan: samplePlan,
      pieces: [{ elementId: 'bg', variantId: 'v1', stepJobId: job.id }],
      document: doc,
    }, 'prompt-1')),
    WholeGameDisabled,
  );
});

void test('stop after 1 try and after 2 tries, going on makes only the missing ones, and strips workflow metadata', async t => {
  const { db, artRoot, projectId } = setupDb(t);
  const job = db.write(tx => submitJob(tx, projectId, 'req-resume', conceptStepInput(), null, undefined, { wholeGame: true }));
  // Idempotent retry of submitJob
  const same = db.write(tx => submitJob(tx, projectId, 'req-resume', conceptStepInput(), null, undefined, { wholeGame: true }));
  assert.equal(same.id, job.id);

  const seenSeeds: number[] = [];
  const provider = fakeProvider(async (input, callIndex) => {
    seenSeeds.push(input.seed ?? -1);
    return pngWithWorkflowChunk(64, 64, [callIndex * 40, 100, 150, 255], '{"prompt":"secret-comfy-workflow"}');
  });

  // Run 1 try, then simulate worker stop/restart.
  const worker1 = creativeWorker(db, artRoot, { wholeGame: true });
  assert.equal(await runTurn(db, provider, worker1.handler), true);
  let current = db.read(tx => readJob(tx, projectId, job.id));
  assert.equal(current.state, 'queued');
  assert.equal(current.result?.kind, 'tries');
  assert.equal(current.result.tries.length, 1);

  // Run 2nd try with a fresh worker instance.
  const worker2 = creativeWorker(db, artRoot, { wholeGame: true });
  assert.equal(await runTurn(db, provider, worker2.handler), true);
  current = db.read(tx => readJob(tx, projectId, job.id));
  assert.equal(current.state, 'queued');
  assert.equal(current.result?.kind, 'tries');
  assert.equal(current.result.tries.length, 2);

  // Run 3rd try -> completes with only 3 total provider calls and distinct seeds.
  const worker3 = creativeWorker(db, artRoot, { wholeGame: true });
  assert.equal(await runTurn(db, provider, worker3.handler), true);
  assert.equal(await runTurn(db, provider, worker3.handler), false);

  current = db.read(tx => readJob(tx, projectId, job.id));
  assert.equal(current.state, 'completed');
  assert.equal(current.progress, 1);
  assert.equal(seenSeeds.length, 3);
  assert.equal(new Set(seenSeeds).size, 3);
  assert.equal(current.result?.kind, 'tries');
  assert.equal(current.result.tries.length, 3);

  // Verify saved PNG holds no workflow text.
  const store = artworkStore(db, artRoot);
  const firstTry = current.result.tries[0]!;
  assert.equal(firstTry.status, 'ready');
  const saved = await store.read(projectId, firstTry.variantId);
  assert.equal(saved.bytes.includes(Buffer.from('secret-comfy-workflow')), false);
  assert.equal(saved.bytes.includes(Buffer.from('workflow')), false);
});

void test('one rejected picture is sent once, recorded as failed, and job completes; all three fail', async t => {
  const { db, artRoot, projectId } = setupDb(t);
  const worker = creativeWorker(db, artRoot, { wholeGame: true });

  // Case A: 1st rejected, 2nd and 3rd succeed.
  const jobA = db.write(tx => submitJob(tx, projectId, 'req-one-fail', conceptStepInput(), null, undefined, { wholeGame: true }));
  let callsA = 0;
  const providerA = fakeProvider(async (_input, callIndex) => {
    callsA = callIndex;
    if (callIndex === 1) throw new ProviderError('failed', 'Rejected output');
    return pngWithWorkflowChunk(64, 64, [50, 120, 200, 255], 'secret');
  });
  for (let i = 0; i < 3; i++) assert.equal(await runTurn(db, providerA, worker.handler), true);
  assert.equal(callsA, 3);
  const viewA = db.read(tx => readJob(tx, projectId, jobA.id));
  assert.equal(viewA.state, 'completed');
  assert.equal(viewA.result?.kind, 'tries');
  assert.deepEqual(viewA.result.tries.map(x => x.status), ['failed', 'ready', 'ready']);

  // Case B: all 3 fail.
  const jobB = db.write(tx => submitJob(tx, projectId, 'req-all-fail', conceptStepInput(), null, undefined, { wholeGame: true }));
  let callsB = 0;
  const providerB = fakeProvider((_input, callIndex) => {
    callsB = callIndex;
    return Promise.reject(new ProviderError('failed', 'Rejected'));
  });
  for (let i = 0; i < 3; i++) assert.equal(await runTurn(db, providerB, worker.handler), true);
  assert.equal(callsB, 3);
  const viewB = db.read(tx => readJob(tx, projectId, jobB.id));
  assert.equal(viewB.state, 'completed');
  assert.equal(viewB.result?.kind, 'tries');
  assert.deepEqual(viewB.result.tries.map(x => x.status), ['failed', 'failed', 'failed']);
});

void test('cancel after two keeps both', async t => {
  const { db, artRoot, projectId } = setupDb(t);
  const worker = creativeWorker(db, artRoot, { wholeGame: true });
  const job = db.write(tx => submitJob(tx, projectId, 'req-cancel', conceptStepInput(), null, undefined, { wholeGame: true }));
  const provider = fakeProvider(async (_input, i) => pngWithWorkflowChunk(64, 64, [i * 50, 80, 90, 255], 'wf'));

  assert.equal(await runTurn(db, provider, worker.handler), true);
  assert.equal(await runTurn(db, provider, worker.handler), true);
  db.write(tx => controlJob(tx, projectId, job.id, { kind: 'cancel' }));

  const view = db.read(tx => readJob(tx, projectId, job.id));
  assert.equal(view.state, 'cancelled');
  assert.equal(view.result?.kind, 'tries');
  assert.equal(view.result.tries.length, 2);
  const store = artworkStore(db, artRoot);
  for (const entry of view.result.tries) {
    assert.equal(entry.status, 'ready');
    const file = await store.read(projectId, entry.variantId);
    assert.equal(file.width, 64);
  }
});

void test('inpaint step measures outsideChange and hardlyChanged', async t => {
  const { db, artRoot, projectId } = setupDb(t);
  const store = artworkStore(db, artRoot);
  const srcId = randomUUID();
  const { png: srcPng } = await pngWithWorkflowChunk(32, 32, [100, 100, 100, 255], 'src');
  await store.publish(projectId, {
    variant: {
      id: srcId, assetId: srcId, sourceId: srcId, pivot: { x: 16, y: 16 },
      crop: { source: { width: 32, height: 32 }, region: { x: 0, y: 0, width: 32, height: 32 }, output: { width: 32, height: 32 } },
    },
    prompt: 'source', provider: 'comfyui', model: 'test', workflow: { id: 'flux-concept', version: 'v1' },
    settings: {}, references: [], derivatives: [],
  }, [{ id: srcId, bytes: srcPng }]);

  const stepInput = StepJob.parse({
    kind: 'step',
    step: 'empty-bg',
    workflow: { id: 'flux-empty', version: 'v1' },
    operation: {
      kind: 'inpaint',
      sourceId: srcId,
      dimensions: { width: 32, height: 32 },
      regions: [{ x: 8, y: 8, width: 16, height: 16 }],
      prompt: 'empty background',
    },
  });
  const job = db.write(tx => submitJob(tx, projectId, 'req-measure', stepInput, null, undefined, { wholeGame: true }));
  const worker = creativeWorker(db, artRoot, { wholeGame: true });
  const provider = fakeProvider(async () => pngWithWorkflowChunk(32, 32, [100, 100, 100, 255], 'unchanged'));
  assert.equal(await runTurn(db, provider, worker.handler), true);

  const view = db.read(tx => readJob(tx, projectId, job.id));
  assert.equal(view.result?.kind, 'tries');
  const t1 = view.result.tries[0]!;
  assert.equal(t1.status, 'ready');
  assert.equal(t1.measures.hardlyChanged, true);
  assert.equal(t1.measures.outsideChange, 0);
});

void test('cropped extract step keeps region-sized output dimensions', async t => {
  const { db, artRoot, projectId } = setupDb(t);
  const store = artworkStore(db, artRoot);
  const srcId = randomUUID();
  const { png: srcPng } = await pngWithWorkflowChunk(64, 64, [100, 120, 140, 255], 'src');
  await store.publish(projectId, {
    variant: {
      id: srcId, assetId: srcId, sourceId: srcId, pivot: { x: 32, y: 32 },
      crop: { source: { width: 64, height: 64 }, region: { x: 0, y: 0, width: 64, height: 64 }, output: { width: 64, height: 64 } },
    },
    prompt: 'source', provider: 'comfyui', model: 'test', workflow: { id: 'flux-concept', version: 'v1' },
    settings: {}, references: [], derivatives: [],
  }, [{ id: srcId, bytes: srcPng }]);

  const extractStep = StepJob.parse({
    kind: 'step',
    step: 'cut-prop',
    workflow: { id: 'biref-cut', version: 'v4' },
    operation: {
      kind: 'extract',
      sourceId: srcId,
      dimensions: { width: 64, height: 64 },
      region: { x: 8, y: 8, width: 24, height: 32 },
    },
  });
  const job = db.write(tx => submitJob(tx, projectId, 'req-extract', extractStep, null, undefined, { wholeGame: true }));
  const worker = creativeWorker(db, artRoot, { wholeGame: true });
  const provider = fakeProvider(async () => {
    const out = await pngWithWorkflowChunk(24, 32, [200, 100, 50, 255], 'crop');
    return { ...out, dimensions: { width: 24, height: 32 } };
  });
  for (let i = 0; i < 3; i++) assert.equal(await runTurn(db, provider, worker.handler), true);
  const view = db.read(tx => readJob(tx, projectId, job.id));
  assert.equal(view.state, 'completed');
  assert.equal(view.result?.kind, 'tries');
  assert.deepEqual(view.result.tries.map(x => x.status), ['ready', 'ready', 'ready']);
  // Cropped try has measures computed against the cropped source region (not empty {}).
  const firstTry = view.result.tries[0]!;
  assert.equal(firstTry.status, 'ready');
  assert.equal(firstTry.measures.hardlyChanged, false);

  // Alpha-only change is not reported as hardlyChanged: true.
  const alphaOnlyStep = StepJob.parse({
    kind: 'step',
    step: 'cut-alpha',
    workflow: { id: 'biref-cut', version: 'v4' },
    operation: {
      kind: 'extract',
      sourceId: srcId,
      dimensions: { width: 64, height: 64 },
      region: { x: 8, y: 8, width: 24, height: 32 },
    },
  });
  const alphaJob = db.write(tx => submitJob(tx, projectId, 'req-alpha', alphaOnlyStep, null, undefined, { wholeGame: true }));
  const alphaProvider = fakeProvider(async () => {
    const out = await pngWithWorkflowChunk(24, 32, [100, 120, 140, 0], 'alpha-diff');
    return { ...out, dimensions: { width: 24, height: 32 } };
  });
  assert.equal(await runTurn(db, alphaProvider, worker.handler), true);
  const alphaView = db.read(tx => readJob(tx, projectId, alphaJob.id));
  assert.equal(alphaView.result?.kind, 'tries');
  assert.equal(alphaView.result.tries[0]!.status, 'ready');
  assert.equal(alphaView.result.tries[0]!.measures.hardlyChanged, false);
});

void test('regression: reelArea refusal records failed try, step checkpoints/plans/artwork provenance, and cancelled-first-job pick recovery', async t => {
  const { dir, db, artRoot, ownerId, projectId } = setupDb(t);
  const worker = creativeWorker(db, artRoot, { wholeGame: true });

  // 1. Fresh step submission with non-null checkpoint is refused.
  assert.throws(
    () => db.write(tx => submitJob(tx, projectId, 'req-bad-cp', conceptStepInput(), { tries: [] }, undefined, { wholeGame: true })),
    InvalidTransition,
  );

  // 2. ReelAreaRefused records a failed try and completes all 3.
  const reelJob = db.write(tx => submitJob(tx, projectId, 'req-reel-refused', conceptStepInput(), null, undefined, { wholeGame: true }));
  const reelProvider: ImageOperations = {
    available: () => Promise.resolve(true),
    run: () => Promise.reject(new ReelAreaRefused('missing', 'No reel area', new Uint8Array(4))),
  };
  for (let i = 0; i < 3; i++) assert.equal(await runTurn(db, reelProvider, worker.handler), true);
  const reelView = db.read(tx => readJob(tx, projectId, reelJob.id));
  assert.equal(reelView.state, 'completed');
  assert.equal(reelView.result?.kind, 'tries');
  assert.deepEqual(reelView.result.tries.map(x => x.status), ['failed', 'failed', 'failed']);

  // 3. Additional tries cannot change the frozen plan, and cancelled first job + pick on first job passes backup/recovery.
  const firstConcept = db.write(tx => submitJob(tx, projectId, 'req-c1', conceptStepInput(), null, undefined, { wholeGame: true }));
  db.write(tx => controlJob(tx, projectId, firstConcept.id, { kind: 'cancel' }));
  assert.throws(
    () => db.write(tx => submitJob(tx, projectId, 'req-c2-bad-plan', {
      ...conceptStepInput({ ...samplePlan, title: 'Different Title' }),
      firstJobId: firstConcept.id,
    }, null, undefined, { wholeGame: true })),
    InvalidTransition,
  );
  const secondConcept = db.write(tx => submitJob(tx, projectId, 'req-c2', {
    ...conceptStepInput(),
    firstJobId: firstConcept.id,
  }, null, undefined, { wholeGame: true }));
  const okProvider = fakeProvider(async (_input, i) => pngWithWorkflowChunk(64, 64, [i * 30, 90, 120, 255], 'wf'));
  for (let i = 0; i < 3; i++) assert.equal(await runTurn(db, okProvider, worker.handler), true);
  const secondView = db.read(tx => readJob(tx, projectId, secondConcept.id));
  assert.equal(secondView.result?.kind, 'tries');
  const chosen = secondView.result.tries[0]!;
  assert.equal(chosen.status, 'ready');

  // Unrelated artwork cannot be claimed by another step job.
  assert.throws(() => db.write(tx => {
    publishResult(tx, projectId, firstConcept.id, {
      kind: 'tries',
      step: 'concept',
      firstJobId: firstConcept.id,
      tries: [{ index: 1, status: 'ready', variantId: chosen.variantId, seed: 1, measures: {} }],
    });
  }), InvalidTransition);

  // Publish pick on cancelled first job (empty local tries) + matching chat action.
  const choice = { kind: 'try' as const, jobId: secondConcept.id, variantId: chosen.variantId };
  db.write(tx => {
    publishResult(tx, projectId, firstConcept.id, {
      kind: 'tries',
      step: 'concept',
      firstJobId: firstConcept.id,
      tries: [],
      pick: { requestId: 'pick-empty-1', choice, replaces: null, pickedAt: new Date().toISOString() },
    });
    appendChat(tx, projectId, firstConcept.id, {
      kind: 'action',
      action: { kind: 'pickTry', requestId: 'pick-empty-1', firstJobId: firstConcept.id, choice },
    });
  });

  // Backup and restore pass with empty-checkpoint + pick on cancelled first job.
  const store = memoryStore();
  const pointId = await backupPoint(dir, store);
  const restored = mkdtempSync(join(tmpdir(), 'scenaria-empty-pick-'));
  await restorePoint(pointId, restored, store);
  const restoredDb = openDatabase(join(restored, 'scenaria.sqlite'));
  t.after(() => {
    restoredDb.close();
    rmSync(restored, { recursive: true, force: true });
  });
  assert.equal(restoredDb.read(tx => readJob(tx, projectId, firstConcept.id).result?.kind), 'tries');

  // 4. flux-variant/v4 regeneration requires registered maskId at submission and resolves cropped RGBA alpha mask.
  const artStore = artworkStore(db, artRoot);
  const unmaskedId = randomUUID();
  const { png: srcPng } = await pngWithWorkflowChunk(64, 64, [80, 90, 100, 255], 'unmasked');
  await artStore.publish(projectId, {
    variant: {
      id: unmaskedId, assetId: unmaskedId, sourceId: unmaskedId, pivot: { x: 32, y: 32 },
      crop: { source: { width: 64, height: 64 }, region: { x: 0, y: 0, width: 64, height: 64 }, output: { width: 64, height: 64 } },
    },
    prompt: 'unmasked', provider: 'comfyui', model: 'test', workflow: { id: 'flux-concept', version: 'v1' },
    settings: {}, references: [], derivatives: [],
  }, [{ id: unmaskedId, bytes: srcPng }]);
  assert.throws(() => db.write(tx => submitJob(tx, projectId, 'req-regen-nomask', StepJob.parse({
    kind: 'step',
    step: 'regen-prop',
    workflow: { id: 'flux-variant', version: 'v4' },
    operation: {
      kind: 'regenerate',
      sourceId: unmaskedId,
      dimensions: { width: 64, height: 64 },
      region: { x: 8, y: 8, width: 24, height: 24 },
      prompt: 'new prop',
    },
  }), null, undefined, { wholeGame: true })), InvalidTransition);

  // With a cropped RGBA maskId (RGB=0, A=255), stepResolver extracts alpha channel (not RGB luminance) and designGuide accepts it.
  const maskedId = randomUUID();
  const maskId = randomUUID();
  const { png: maskPng } = await pngWithWorkflowChunk(24, 24, [0, 0, 0, 255], 'rgba-mask');
  await artStore.publish(projectId, {
    variant: {
      id: maskedId, assetId: maskedId, sourceId: unmaskedId, maskId, pivot: { x: 12, y: 12 },
      crop: { source: { width: 64, height: 64 }, region: { x: 8, y: 8, width: 24, height: 24 }, output: { width: 24, height: 24 } },
    },
    prompt: 'masked', provider: 'comfyui', model: 'test', workflow: { id: 'biref-cut', version: 'v4' },
    settings: {}, references: [], derivatives: [],
  }, [{ id: maskedId, bytes: (await pngWithWorkflowChunk(24, 24, [120, 140, 160, 255], 'crop')).png }, { id: maskId, bytes: maskPng }]);

  const regenJob = db.write(tx => submitJob(tx, projectId, 'req-regen-masked', StepJob.parse({
    kind: 'step',
    step: 'regen-prop',
    workflow: { id: 'flux-variant', version: 'v4' },
    operation: {
      kind: 'regenerate',
      sourceId: maskedId,
      dimensions: { width: 64, height: 64 },
      region: { x: 8, y: 8, width: 24, height: 24 },
      prompt: 'new prop',
    },
  }), null, undefined, { wholeGame: true }));
  const resolver = stepResolver(db, artRoot, true);
  const storedRegen = db.read(tx => getJob(tx, projectId, regenJob.id)!);
  const regenOp = StepJob.parse(storedRegen.payload).operation;
  assert.equal(regenOp.kind, 'regenerate');
  const resolved = await resolver(
    storedRegen,
    regenOp,
    new AbortController().signal,
  );
  assert.ok(resolved.prior);
  assert.equal(resolved.prior.alpha.every(v => v === 255), true);
  assert.doesNotThrow(() => designGuide(new Uint8Array(24 * 24 * 4).fill(128), maskedId, { x: 8, y: 8, width: 24, height: 24 }, resolved.prior));

  // Exercise real prepareLayer + full worker publication for cropped regeneration.
  const preparedRegen = await prepareLayer(
    { requestId: 'prep-regen', workflow: { id: 'flux-variant', version: 'v4' }, seed: 42, operation: regenOp },
    'tries-test',
    (op, sig) => resolver(storedRegen, op, sig),
    new AbortController().signal,
  );
  assert.ok(preparedRegen.upload);

  // Displaced design mask region (x: 36 instead of x: 8) is rejected by stepResolver before upload.
  const displacedJob = db.write(tx => submitJob(tx, projectId, 'req-regen-displaced', StepJob.parse({
    kind: 'step',
    step: 'regen-displaced',
    workflow: { id: 'flux-variant', version: 'v4' },
    operation: {
      kind: 'regenerate',
      sourceId: maskedId,
      dimensions: { width: 64, height: 64 },
      region: { x: 36, y: 8, width: 24, height: 24 },
      prompt: 'displaced prop',
    },
  }), null, undefined, { wholeGame: true }));
  const storedDisplaced = db.read(tx => getJob(tx, projectId, displacedJob.id)!);
  const displacedOp = StepJob.parse(storedDisplaced.payload).operation;
  assert.equal(displacedOp.kind, 'regenerate');
  await assert.rejects(() => resolver(storedDisplaced, displacedOp, new AbortController().signal), ProviderError);
  db.write(tx => controlJob(tx, projectId, displacedJob.id, { kind: 'cancel' }));

  // Run cropped regeneration through real worker.handler publication and verify saved pixels + sourceId.
  const regenProvider = fakeProvider(async () => {
    const out = await pngWithWorkflowChunk(24, 24, [180, 60, 90, 255], 'regen');
    return { ...out, dimensions: { width: 24, height: 24 } };
  });
  for (let i = 0; i < 3; i++) assert.equal(await runTurn(db, regenProvider, worker.handler), true);
  const regenView = db.read(tx => readJob(tx, projectId, regenJob.id));
  assert.equal(regenView.state, 'completed');
  assert.equal(regenView.result?.kind, 'tries');
  const regenTry1 = regenView.result.tries[0]!;
  assert.equal(regenTry1.status, 'ready');
  const regenArt = db.read(tx => findArtwork(tx, projectId, regenTry1.variantId)!);
  assert.equal(regenArt.variant.sourceId, unmaskedId);
  const regenSaved = await artStore.read(projectId, regenTry1.variantId);
  assert.equal(regenSaved.width, 24);
  assert.equal(regenSaved.height, 24);

  // 5. flux-variant/v1 cutout regeneration without maskId is allowed at submission and in stepResolver.
  const cutoutRegenJob = db.write(tx => submitJob(tx, projectId, 'req-cutout-regen', StepJob.parse({
    kind: 'step',
    step: 'regen-cutout',
    workflow: { id: 'flux-variant', version: 'v1' },
    operation: {
      kind: 'regenerate',
      sourceId: unmaskedId,
      dimensions: { width: 64, height: 64 },
      region: { x: 8, y: 8, width: 24, height: 24 },
      prompt: 'cutout prop',
    },
  }), null, undefined, { wholeGame: true }));
  const storedCutout = db.read(tx => getJob(tx, projectId, cutoutRegenJob.id)!);
  const cutoutOp = StepJob.parse(storedCutout.payload).operation;
  assert.equal(cutoutOp.kind, 'regenerate');
  const resolvedCutout = await resolver(storedCutout, cutoutOp, new AbortController().signal);
  assert.equal(resolvedCutout.prior, undefined);

  // 6. Refinement with full-size original sourceId + cropped maskId owned by maskedId preserves maskedId's crop.
  const refineJob = db.write(tx => submitJob(tx, projectId, 'req-refine-crop', StepJob.parse({
    kind: 'step',
    step: 'refine-prop',
    workflow: { id: 'guided-mask', version: 'v2' },
    operation: {
      kind: 'refine',
      sourceId: unmaskedId,
      dimensions: { width: 64, height: 64 },
      maskId,
      marks: [{ mode: 'keep', radius: 3, points: [{ x: 16, y: 16 }] }],
    },
  }), null, undefined, { wholeGame: true }));
  const storedRefine = db.read(tx => getJob(tx, projectId, refineJob.id)!);
  const refineOp = StepJob.parse(storedRefine.payload).operation;
  assert.equal(refineOp.kind, 'refine');
  const resolvedRefine = await resolver(storedRefine, refineOp, new AbortController().signal);
  assert.deepEqual(resolvedRefine.prior?.region, { x: 8, y: 8, width: 24, height: 24 });

  // 7. splitImage (qwen-image-layered/v1) at 768x448 with 4 pictures succeeds for 1152x672 source.
  const splitJob = db.write(tx => submitJob(tx, projectId, 'req-split-img', StepJob.parse({
    kind: 'step',
    step: 'split-concept',
    workflow: { id: 'qwen-image-layered', version: 'v1' },
    operation: {
      kind: 'splitImage',
      sourceId: unmaskedId,
      dimensions: { width: 1152, height: 672 },
      prompt: 'split layers',
    },
  }), null, undefined, { wholeGame: true }));
  const splitProvider: ImageOperations = {
    available: () => Promise.resolve(true),
    async run(input) {
      if (input.operation.kind === 'concept') throw new Error('Expected layer operation');
      const dim = { width: 768, height: 448 };
      const main = await pngWithWorkflowChunk(dim.width, dim.height, [40, 80, 120, 255], 'split-main');
      const l1 = await pngWithWorkflowChunk(dim.width, dim.height, [210, 10, 10, 255], 'split-l1');
      const l2 = await pngWithWorkflowChunk(dim.width, dim.height, [210, 20, 20, 255], 'split-l2');
      const l3 = await pngWithWorkflowChunk(dim.width, dim.height, [210, 30, 30, 255], 'split-l3');
      return {
        requestId: input.requestId,
        dimensions: dim,
        workflow: input.workflow,
        provider: 'comfyui',
        model: 'qwen-image-layered',
        rgba: new Uint8Array(main.rgba),
        layer: {
          operation: input.operation,
          original: new Uint8Array(main.png),
          processing: 'qwen-layered-v1',
          seed: input.seed ?? 0,
          settings: {},
          additionalPictures: [
            { rgba: new Uint8Array(l1.rgba), png: new Uint8Array(l1.png) },
            { rgba: new Uint8Array(l2.rgba), png: new Uint8Array(l2.png) },
            { rgba: new Uint8Array(l3.rgba), png: new Uint8Array(l3.png) },
          ],
        },
      };
    },
  };
  db.write(tx => {
    controlJob(tx, projectId, cutoutRegenJob.id, { kind: 'cancel' });
    controlJob(tx, projectId, refineJob.id, { kind: 'cancel' });
  });
  for (let i = 0; i < 3; i++) assert.equal(await runTurn(db, splitProvider, worker.handler), true);
  const splitView = db.read(tx => readJob(tx, projectId, splitJob.id));
  assert.equal(splitView.state, 'completed');
  assert.equal(splitView.result?.kind, 'tries');
  const splitTry1 = splitView.result.tries[0]!;
  assert.equal(splitTry1.status, 'ready');
  const splitArt = db.read(tx => findArtwork(tx, projectId, splitTry1.variantId)!);
  assert.equal(splitArt.derivatives.length, 3);
  for (const [idx, derivId] of splitArt.derivatives.entries()) {
    const file = await artStore.read(projectId, derivId);
    assert.equal(file.width, 768);
    assert.equal(file.height, 448);
    assert.equal(file.bytes.includes(Buffer.from('split-l')), false);
    const px = await sharp(file.bytes).raw().toBuffer();
    assert.equal(px[1], (idx + 1) * 10);
  }
  assert.doesNotThrow(() => validateInventory(db));

  // Byte-identical extraction from a repainted full-size variant measures against the repainted variant (not parent).
  const repaintedId = randomUUID();
  const { png: repaintedPng } = await pngWithWorkflowChunk(64, 64, [220, 200, 180, 255], 'repainted');
  await artStore.publish(projectId, {
    variant: {
      id: repaintedId, assetId: repaintedId, sourceId: unmaskedId, pivot: { x: 32, y: 32 },
      crop: { source: { width: 64, height: 64 }, region: { x: 0, y: 0, width: 64, height: 64 }, output: { width: 64, height: 64 } },
    },
    prompt: 'repainted', provider: 'comfyui', model: 'test', workflow: { id: 'flux-empty', version: 'v1' },
    settings: {}, references: [], derivatives: [],
  }, [{ id: repaintedId, bytes: repaintedPng }]);
  const extractRepainted = db.write(tx => submitJob(tx, projectId, 'req-extract-repainted', StepJob.parse({
    kind: 'step',
    step: 'cut-repainted',
    workflow: { id: 'biref-cut', version: 'v4' },
    operation: {
      kind: 'extract',
      sourceId: repaintedId,
      dimensions: { width: 64, height: 64 },
      region: { x: 8, y: 8, width: 24, height: 24 },
    },
  }), null, undefined, { wholeGame: true }));
  const sameExtractProvider = fakeProvider(async () => {
    const out = await pngWithWorkflowChunk(24, 24, [220, 200, 180, 255], 'same-extract');
    return { ...out, dimensions: { width: 24, height: 24 } };
  });
  assert.equal(await runTurn(db, sameExtractProvider, worker.handler), true);
  const extractRepaintedView = db.read(tx => readJob(tx, projectId, extractRepainted.id));
  assert.equal(extractRepaintedView.result?.kind, 'tries');
  assert.equal(extractRepaintedView.result.tries[0]!.status, 'ready');
  assert.equal(extractRepaintedView.result.tries[0]!.measures.hardlyChanged, true);

  // 8. Pick replay is idempotent (no duplicate journal event) and passes validateInventory; erasing pick is refused; first concept without plan is refused.
  assert.throws(() => db.write(tx => submitJob(tx, projectId, 'req-no-plan', StepJob.parse({
    kind: 'step',
    step: 'concept',
    workflow: { id: 'flux-concept', version: 'v2' },
    operation: { kind: 'concept', prompt: 'No plan', dimensions: { width: 64, height: 64 }, references: [] },
  }), null, undefined, { wholeGame: true })), InvalidTransition);

  const countBefore = db.read(tx => Number(tx.get('SELECT count(*) AS n FROM event_journal WHERE project=?', projectId)?.n));
  db.write(tx => {
    const existing = TriesResult.parse(readJob(tx, projectId, firstConcept.id).result);
    publishResult(tx, projectId, firstConcept.id, existing);
    appendChat(tx, projectId, firstConcept.id, {
      kind: 'action',
      action: { kind: 'pickTry', requestId: 'pick-empty-1', firstJobId: firstConcept.id, choice },
    });
  });
  const countAfter = db.read(tx => Number(tx.get('SELECT count(*) AS n FROM event_journal WHERE project=?', projectId)?.n));
  assert.equal(countAfter, countBefore);
  assert.doesNotThrow(() => validateInventory(db));

  // A -> B -> A pick sequence + stale replay of B leaves A intact, rejects conflicting reuse of B, and allows interleaved jobs.
  const choiceB = { kind: 'keep' as const };
  const secondChoice = secondView.result.tries[1]!;
  assert.equal(secondChoice.status, 'ready');
  const choiceA2 = { kind: 'try' as const, jobId: secondConcept.id, variantId: secondChoice.variantId };
  db.write(tx => {
    publishResult(tx, projectId, firstConcept.id, {
      kind: 'tries', step: 'concept', firstJobId: firstConcept.id, tries: [],
      pick: { requestId: 'pick-empty-2', choice: choiceB, replaces: choice, replacesRequestId: 'pick-empty-1', pickedAt: new Date().toISOString() },
    });
    appendChat(tx, projectId, firstConcept.id, {
      kind: 'action', action: { kind: 'pickTry', requestId: 'pick-empty-2', firstJobId: firstConcept.id, choice: choiceB },
    });
    publishResult(tx, projectId, firstConcept.id, {
      kind: 'tries', step: 'concept', firstJobId: firstConcept.id, tries: [],
      pick: { requestId: 'pick-empty-3', choice: choiceA2, replaces: choiceB, replacesRequestId: 'pick-empty-2', pickedAt: new Date().toISOString() },
    });
    appendChat(tx, projectId, firstConcept.id, {
      kind: 'action', action: { kind: 'pickTry', requestId: 'pick-empty-3', firstJobId: firstConcept.id, choice: choiceA2 },
    });
  });
  // Stale replay of B (full transaction: publishResult + appendChat, even with regenerated pickedAt) does not overwrite A2 or duplicate events.
  const beforeStale = db.read(tx => Number(tx.get('SELECT count(*) AS n FROM event_journal WHERE project=?', projectId)?.n));
  db.write(tx => {
    publishResult(tx, projectId, firstConcept.id, {
      kind: 'tries', step: 'concept', firstJobId: firstConcept.id, tries: [],
      pick: { requestId: 'pick-empty-2', choice: choiceB, replaces: choice, replacesRequestId: 'pick-empty-1', pickedAt: new Date(Date.now() + 1000).toISOString() },
    });
    appendChat(tx, projectId, firstConcept.id, {
      kind: 'action', action: { kind: 'pickTry', requestId: 'pick-empty-2', firstJobId: firstConcept.id, choice: choiceB },
    });
  });
  assert.equal(db.read(tx => Number(tx.get('SELECT count(*) AS n FROM event_journal WHERE project=?', projectId)?.n)), beforeStale);
  assert.deepEqual(
    db.read(tx => TriesResult.parse(readJob(tx, projectId, firstConcept.id).result).pick?.choice),
    choiceA2,
  );
  // Conflicting reuse of historical or current requestId (different choice OR different replaces) is refused.
  assert.throws(() => db.write(tx => {
    publishResult(tx, projectId, firstConcept.id, {
      kind: 'tries', step: 'concept', firstJobId: firstConcept.id, tries: [],
      pick: { requestId: 'pick-empty-2', choice: choiceA2, replaces: choice, pickedAt: new Date().toISOString() },
    });
  }), InvalidTransition);
  assert.throws(() => db.write(tx => {
    publishResult(tx, projectId, firstConcept.id, {
      kind: 'tries', step: 'concept', firstJobId: firstConcept.id, tries: [],
      pick: { requestId: 'pick-empty-2', choice: choiceB, replaces: null, pickedAt: new Date().toISOString() },
    });
  }), InvalidTransition);
  assert.throws(() => db.write(tx => {
    publishResult(tx, projectId, firstConcept.id, {
      kind: 'tries', step: 'concept', firstJobId: firstConcept.id, tries: [],
      pick: { requestId: 'pick-empty-3', choice: choiceA2, replaces: choice, pickedAt: new Date().toISOString() },
    });
  }), InvalidTransition);
  assert.doesNotThrow(() => validateInventory(db));

  // Interleaved pick on another step job passes per-job relative order validation.
  const otherStep = db.write(tx => submitJob(tx, projectId, 'req-other-step', StepJob.parse({
    kind: 'step', step: 'logo', workflow: { id: 'flux-concept', version: 'v2' },
    operation: { kind: 'concept', prompt: 'Logo', dimensions: { width: 64, height: 64 }, references: [] },
  }), null, undefined, { wholeGame: true }));
  db.write(tx => {
    publishResult(tx, projectId, otherStep.id, {
      kind: 'tries', step: 'logo', firstJobId: otherStep.id, tries: [],
      pick: { requestId: 'pick-logo-1', choice: { kind: 'keep' }, replaces: null, pickedAt: new Date().toISOString() },
    });
    appendChat(tx, projectId, otherStep.id, {
      kind: 'action', action: { kind: 'pickTry', requestId: 'pick-logo-1', firstJobId: otherStep.id, choice: { kind: 'keep' } },
    });
  });
  assert.doesNotThrow(() => validateInventory(db));

  // Contradictory relative order in chat vs results fails validateInventory.
  const savedChatRows = db.read(tx => tx.all('SELECT sequence, entry FROM project_chat WHERE project=? ORDER BY sequence', projectId))
    .map(r => ({ sequence: Number(r.sequence), entry: String(r.entry) }));
  db.write(tx => {
    const row2 = savedChatRows.find(r => r.entry.includes('pick-empty-2'))!;
    const row3 = savedChatRows.find(r => r.entry.includes('pick-empty-3'))!;
    tx.run('UPDATE project_chat SET entry=? WHERE project=? AND sequence=?', row3.entry, projectId, row2.sequence);
    tx.run('UPDATE project_chat SET entry=? WHERE project=? AND sequence=?', row2.entry, projectId, row3.sequence);
    tx.run('UPDATE event_journal SET payload=json_set(payload, \'$.message\', json(json_extract(?, \'$.message\'))) WHERE project=? AND sequence=?', row3.entry, projectId, row2.sequence);
    tx.run('UPDATE event_journal SET payload=json_set(payload, \'$.message\', json(json_extract(?, \'$.message\'))) WHERE project=? AND sequence=?', row2.entry, projectId, row3.sequence);
  });
  assert.throws(() => validateInventory(db), RecoveryError);
  db.write(tx => {
    for (const r of savedChatRows) {
      tx.run('UPDATE project_chat SET entry=? WHERE project=? AND sequence=?', r.entry, projectId, r.sequence);
      tx.run('UPDATE event_journal SET payload=json_set(payload, \'$.message\', json(json_extract(?, \'$.message\'))) WHERE project=? AND sequence=?', r.entry, projectId, r.sequence);
    }
  });

  assert.throws(() => db.write(tx => {
    publishResult(tx, projectId, firstConcept.id, {
      kind: 'tries', step: 'concept', firstJobId: firstConcept.id, tries: [],
    });
  }), InvalidTransition);

  void ownerId;
});

void test('backup and recovery check tries, pick, first job, and name a missing picture', async t => {
  const { dir, db, artRoot, ownerId, projectId, sceneId } = setupDb(t);
  const worker = creativeWorker(db, artRoot, { wholeGame: true });
  const provider = fakeProvider(async (_input, i) => pngWithWorkflowChunk(64, 64, [i * 30, 110, 180, 255], 'wf'));

  const firstJob = db.write(tx => submitJob(tx, projectId, 'req-first', conceptStepInput(), null, undefined, { wholeGame: true }));
  for (let i = 0; i < 3; i++) await runTurn(db, provider, worker.handler);

  const secondJob = db.write(tx => submitJob(tx, projectId, 'req-more', {
    ...conceptStepInput(),
    firstJobId: firstJob.id,
  }, null, undefined, { wholeGame: true }));
  for (let i = 0; i < 3; i++) await runTurn(db, provider, worker.handler);

  const secondView = db.read(tx => readJob(tx, projectId, secondJob.id));
  assert.equal(secondView.result?.kind, 'tries');
  const pickedTry = secondView.result.tries[0]!;
  assert.equal(pickedTry.status, 'ready');

  // Record a pick on the first job referencing the second job's try.
  db.write(tx => {
    const firstView = readJob(tx, projectId, firstJob.id);
    const firstResult = TriesResult.parse(firstView.result);
    const choice = { kind: 'try' as const, jobId: secondJob.id, variantId: pickedTry.variantId };
    publishResult(tx, projectId, firstJob.id, {
      ...firstResult,
      pick: { requestId: 'pick-1', choice, replaces: null, pickedAt: new Date().toISOString() },
    });
    appendChat(tx, projectId, firstJob.id, {
      kind: 'action',
      action: { kind: 'pickTry', requestId: 'pick-1', firstJobId: firstJob.id, choice },
    });
    const doc = BuiltScene.parse({
      schemaVersion: 1,
      state: 'built',
      projectId,
      sceneId,
      revisionId: 'rev-init',
      layouts: {
        landscape: {
          size: { width: 64, height: 64 },
          safeArea: { x: 0, y: 0, width: 64, height: 64 },
          placements: {
            bg: { position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, visible: true },
            frame1: { position: { x: 8, y: 8 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, visible: true },
            frameShadow: { position: { x: 10, y: 10 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 0.6, visible: true },
            frameGlow: { position: { x: 8, y: 8 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 0.7, visible: true },
            prop1: { position: { x: 10, y: 10 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, visible: true },
            prop1Art: { position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, visible: true },
            prop1Shadow: { position: { x: 12, y: 12 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 0.6, visible: true },
            prop1Glow: { position: { x: 10, y: 10 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 0.8, visible: true },
            reels: { position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, visible: true },
          },
        },
      },
      grid: { columns: 5, rows: 3, opening: { x: 8, y: 8, width: 48, height: 48 }, symbols: Array(15).fill('sun') },
      hierarchy: {
        roots: ['bg', 'frameShadow', 'frame1', 'frameGlow', 'prop1', 'reels'],
        elements: [
          { kind: 'background', id: 'bg', name: 'Background', assetId: pickedTry.variantId, variantId: pickedTry.variantId },
          { kind: 'shadow', id: 'frameShadow', name: 'Frame Shadow', tint: '#000000', assetId: pickedTry.variantId, variantId: pickedTry.variantId, castBy: 'frame1' },
          { kind: 'frame', id: 'frame1', name: 'Frame', assetId: pickedTry.variantId, variantId: pickedTry.variantId },
          { kind: 'glow', id: 'frameGlow', name: 'Frame Light', tint: '#ffe0a0', assetId: pickedTry.variantId, variantId: pickedTry.variantId, castBy: 'frame1' },
          { kind: 'prop', id: 'prop1', name: 'Lantern', children: ['prop1Art', 'prop1Shadow', 'prop1Glow'], assetId: pickedTry.variantId, variantId: pickedTry.variantId },
          { kind: 'artwork', id: 'prop1Art', name: 'Lantern Art' },
          { kind: 'shadow', id: 'prop1Shadow', name: 'Lantern Shadow', tint: '#000000', assetId: pickedTry.variantId, variantId: pickedTry.variantId },
          { kind: 'glow', id: 'prop1Glow', name: 'Lantern Glow', tint: '#ffaa00', assetId: pickedTry.variantId, variantId: pickedTry.variantId },
          { kind: 'reels', id: 'reels', name: 'Reels' },
        ],
      },
      variants: [{ id: pickedTry.variantId, assetId: pickedTry.variantId, sourceId: pickedTry.variantId, pivot: { x: 32, y: 32 }, crop: { source: { width: 64, height: 64 }, region: { x: 0, y: 0, width: 64, height: 64 }, output: { width: 64, height: 64 } } }],
    });
    // Missing conceptJobId or stepJobId is refused.
    assert.throws(() => initializeFromPieces(tx, { ownerId, projectId }, {
      type: 'InitializeFromPieces',
      commandId: 'init-bad',
      conceptJobId: 'missing-job',
      plan: samplePlan,
      pieces: [{ elementId: 'bg', variantId: pickedTry.variantId, stepJobId: secondJob.id }],
      document: doc,
    }, firstJob.id, { wholeGame: true }), RevisionMissing);

    initializeFromPieces(tx, { ownerId, projectId }, {
      type: 'InitializeFromPieces',
      commandId: 'init-pieces-1',
      conceptJobId: firstJob.id,
      plan: samplePlan,
      pieces: [
        { elementId: 'bg', variantId: pickedTry.variantId, stepJobId: secondJob.id },
        {
          elementId: 'frame1',
          variantId: pickedTry.variantId,
          stepJobId: secondJob.id,
          shadow: { elementId: 'frameShadow', variantId: pickedTry.variantId, stepJobId: secondJob.id },
          light: { elementId: 'frameGlow', variantId: pickedTry.variantId, stepJobId: secondJob.id },
        },
        {
          elementId: 'prop1',
          variantId: pickedTry.variantId,
          stepJobId: secondJob.id,
          shadow: { elementId: 'prop1Shadow', variantId: pickedTry.variantId, stepJobId: secondJob.id },
          light: { elementId: 'prop1Glow', variantId: pickedTry.variantId, stepJobId: secondJob.id },
        },
      ],
      document: doc,
    }, firstJob.id, { wholeGame: true });
  });

  // Full backup & restore pass.
  const store = memoryStore();
  const pointId = await backupPoint(dir, store);
  const restored = mkdtempSync(join(tmpdir(), 'scenaria-tries-restored-'));
  await restorePoint(pointId, restored, store);
  const restoredDb = openDatabase(join(restored, 'scenaria.sqlite'));
  t.after(() => {
    restoredDb.close();
    rmSync(restored, { recursive: true, force: true });
  });
  assert.equal(restoredDb.read(tx => openScene(tx, { ownerId, projectId }).scene.state), 'built');

  // Stale checkpoint differing from published tries fails validateInventory.
  const savedSecond = db.read(tx => getJob(tx, projectId, secondJob.id)!);
  db.write(tx => {
    tx.run('UPDATE worker_jobs SET job = json_set(job, \'$.checkpoint\', json(\'{"tries":[]}\')) WHERE id=?', secondJob.id);
  });
  assert.throws(() => validateInventory(db), RecoveryError);
  db.write(tx => {
    tx.run('UPDATE worker_jobs SET job = ? WHERE id=?', JSON.stringify(savedSecond), secondJob.id);
  });

  // Tampering with saved scene (e.g. changing frameShadow.castBy) so it disagrees with initialization receipt fails validateInventory.
  const savedDocStr = db.read(tx => String(tx.get('SELECT document FROM scene_revisions WHERE scene=? ORDER BY seq DESC LIMIT 1', sceneId)?.document));
  db.write(tx => {
    const tampered = BuiltScene.parse(JSON.parse(savedDocStr));
    const fs = tampered.hierarchy.elements.find(e => e.id === 'frameShadow');
    if (fs && 'castBy' in fs) fs.castBy = 'bg';
    tx.run('UPDATE scene_revisions SET document = ? WHERE scene=?', JSON.stringify(tampered), sceneId);
  });
  assert.throws(() => validateInventory(db));
  db.write(tx => {
    tx.run('UPDATE scene_revisions SET document = ? WHERE scene=?', savedDocStr, sceneId);
  });

  // Missing picture on an unpicked try (not in scene) fails backup/inventory with RecoveryError.
  const unpickedTry = secondView.result.tries[1]!;
  assert.equal(unpickedTry.status, 'ready');
  db.write(tx => {
    tx.run('DELETE FROM artwork_variants WHERE project=? AND id=?', projectId, unpickedTry.variantId);
  });
  assert.throws(() => validateInventory(db), RecoveryError);
});

void test('step job cannot reuse unsubmitted approval requestId and disabled API blocks retry/resume while allowing cancel/dismiss', async t => {
  const { db, artRoot, ownerId, projectId } = setupDb(t);

  // Reserved approval request-ID collision guard.
  db.write(tx => {
    const cid = randomUUID();
    tx.run('INSERT INTO artwork_files VALUES (?, ?, ?, 0, \'png\', 64, 64, ?)',
      projectId, cid, randomUUID(), '0'.repeat(64));
    tx.run('INSERT INTO artwork_variants VALUES (?, ?, ?)', projectId, cid, JSON.stringify({
      variant: { id: cid, assetId: cid, sourceId: cid, pivot: { x: 0, y: 0 }, crop: { source: { width: 64, height: 64 }, region: { x: 0, y: 0, width: 64, height: 64 }, output: { width: 64, height: 64 } } },
      prompt: 'p', provider: 'comfyui', model: 'm', workflow: { id: 'flux-concept', version: 'v1' }, settings: {}, references: [], derivatives: [],
    }));
    tx.run('INSERT INTO concept_drafts VALUES (?, ?, ?)', projectId, cid, JSON.stringify({
      jobId: 'legacy-j', references: [], uncertain: [],
      plan: { projectId, sceneId: 's', conceptId: cid, source: { width: 64, height: 64 }, approvalId: 'a1', planRevision: 1, grid: { opening: { x: 8, y: 8, width: 48, height: 48 }, columns: 5, rows: 3, symbols: Array(15).fill('sun') }, roots: ['bg', 'reels'], elements: [{ id: 'bg', name: 'Bg', kind: 'background', region: { x: 0, y: 0, width: 64, height: 64 } }, { id: 'reels', name: 'Reels' }] },
    }));
    tx.run('INSERT INTO concept_approvals VALUES (?, ?, ?, ?, ?, NULL, 0)',
      'a1', projectId, cid, 'reserved-approval-req', JSON.stringify({ kind: 'build', approval: { projectId, sceneId: 's', approvalId: 'a1', planRevision: 1, conceptId: cid, source: { width: 64, height: 64 }, grid: { opening: { x: 8, y: 8, width: 48, height: 48 }, columns: 5, rows: 3, symbols: Array(15).fill('sun') }, roots: ['bg', 'reels'], elements: [{ id: 'bg', name: 'Bg', kind: 'background', region: { x: 0, y: 0, width: 64, height: 64 } }, { id: 'reels', name: 'Reels' }] }, references: [] }));
  });
  assert.throws(
    () => db.write(tx => submitJob(tx, projectId, 'reserved-approval-req', conceptStepInput(), null, undefined, { wholeGame: true })),
  );

  // Disabled API refuses retry/resume on step jobs, allows cancel/dismiss.
  const pwHash = await hash('test');
  db.write(tx => tx.run('UPDATE accounts SET password_hash = ? WHERE id = ?', pwHash, ownerId));
  const pausedStep = db.write(tx => {
    const j = submitJob(tx, projectId, 'req-paused-step', conceptStepInput(), null, undefined, { wholeGame: true });
    return controlJob(tx, projectId, j.id, { kind: 'pause' });
  });
  const interruptedStep = db.write(tx => {
    const j = submitJob(tx, projectId, 'req-int-step', conceptStepInput(), null, undefined, { wholeGame: true });
    tx.run('UPDATE worker_jobs SET job = json_set(job, \'$.state\', \'interrupted\') WHERE id=?', j.id);
    return j;
  });
  const api = await createApi({
    db,
    origin: 'http://127.0.0.1:3000',
    key: randomBytes(32),
    artworkRoot: artRoot,
    wholeGame: false,
  });
  t.after(() => api.close());
  const csrfSchema = z.object({ csrfToken: z.string() });
  const sessionRes = await api.inject({ method: 'GET', url: '/session' });
  const guestCsrf = csrfSchema.parse(sessionRes.json()).csrfToken;
  const guestCookie = sessionRes.headers['set-cookie'];
  const guestCookieHeader = Array.isArray(guestCookie) ? guestCookie.map(c => c.split(';')[0]).join('; ') : String(guestCookie).split(';')[0]!;
  const signInRes = await api.inject({
    method: 'POST',
    url: '/session',
    headers: { origin: 'http://127.0.0.1:3000', 'x-csrf-token': guestCsrf, cookie: guestCookieHeader },
    payload: { username: 'artist', password: 'test' },
  });
  assert.equal(signInRes.statusCode, 200);
  const authedCsrf = csrfSchema.parse(signInRes.json()).csrfToken;
  const authedCookie = signInRes.headers['set-cookie'];
  const authedCookieHeader = Array.isArray(authedCookie) ? authedCookie.map(c => c.split(';')[0]).join('; ') : String(authedCookie).split(';')[0]!;
  const headers = { origin: 'http://127.0.0.1:3000', 'x-csrf-token': authedCsrf, cookie: authedCookieHeader };

  const resumeRes = await api.inject({
    method: 'POST', url: `/projects/${projectId}/jobs/${pausedStep.id}/control`,
    headers, payload: { kind: 'resume' },
  });
  assert.equal(resumeRes.statusCode, 403);

  const retryRes = await api.inject({
    method: 'POST', url: `/projects/${projectId}/jobs/${interruptedStep.id}/control`,
    headers, payload: { kind: 'retry', attempt: 1, acknowledged: true },
  });
  assert.equal(retryRes.statusCode, 403);

  const cancelRes = await api.inject({
    method: 'POST', url: `/projects/${projectId}/jobs/${pausedStep.id}/control`,
    headers, payload: { kind: 'cancel' },
  });
  assert.equal(cancelRes.statusCode, 200);

  const dismissRes = await api.inject({
    method: 'POST', url: `/projects/${projectId}/jobs/${interruptedStep.id}/control`,
    headers, payload: { kind: 'dismiss', attempt: 1 },
  });
  assert.equal(dismissRes.statusCode, 200);
});

void test('today concept jobs are still stored and retried up to 3 attempts on rejection', async t => {
  const { db, artRoot, projectId } = setupDb(t);
  const worker = creativeWorker(db, artRoot); // wholeGame off
  const job = db.write(tx => submitJob(tx, projectId, 'legacy-concept', {
    kind: 'concept',
    prompt: 'Legacy concept prompt',
    references: [],
    dimensions: { width: 64, height: 64 },
  }));

  let calls = 0;
  const provider = fakeProvider(async (_input, callIndex) => {
    calls = callIndex;
    if (callIndex < 3) throw new ProviderError('failed', 'Transient reject');
    return pngWithWorkflowChunk(64, 64, [10, 20, 30, 255], 'legacy');
  });

  assert.equal(await runTurn(db, provider, worker.handler), true);
  assert.equal(db.read(tx => getJob(tx, projectId, job.id)?.stepRetries), 1);
  assert.equal(await runTurn(db, provider, worker.handler), true);
  assert.equal(await runTurn(db, provider, worker.handler), true);
  assert.equal(calls, 3);
  assert.equal(db.read(tx => readJob(tx, projectId, job.id)).state, 'completed');
});

void test('GamePlan with art fields, reel columns, and verbatim idea backs up and restores with wholeGame off', async t => {
  const { dir, db, artRoot, ownerId, projectId, sceneId } = setupDb(t);
  const fullPlan = GamePlan.parse({
    ...samplePlan,
    artStyle: 'Crisp storybook watercolor',
    colors: 'Midnight teal and copper',
    conceptSymbols: ['sym.lotus', 'sym_koi'],
    windows: 'columns',
    idea: '  Lotus et koi\nau crépuscule  ',
  });
  const worker = creativeWorker(db, artRoot, { wholeGame: true });
  const provider = fakeProvider(async (_input, i) => pngWithWorkflowChunk(64, 64, [i * 30, 110, 180, 255], 'wf'));

  const firstJob = db.write(tx => submitJob(tx, projectId, 'req-full-plan', conceptStepInput(fullPlan), null, undefined, { wholeGame: true }));
  for (let i = 0; i < 3; i++) assert.equal(await runTurn(db, provider, worker.handler), true);
  const firstView = db.read(tx => readJob(tx, projectId, firstJob.id));
  assert.equal(firstView.result?.kind, 'tries');
  const chosen = firstView.result.tries[0]!;
  assert.equal(chosen.status, 'ready');

  db.write(tx => {
    const doc = BuiltScene.parse({
      schemaVersion: 1,
      state: 'built',
      projectId,
      sceneId,
      revisionId: 'rev-full-plan',
      layouts: {
        landscape: {
          size: { width: 64, height: 64 },
          safeArea: { x: 0, y: 0, width: 64, height: 64 },
          placements: {
            bg: { position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, visible: true },
            reels: { position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, visible: true },
          },
        },
      },
      grid: { columns: 5, rows: 3, opening: { x: 8, y: 8, width: 48, height: 48 }, symbols: Array(15).fill('sun') },
      hierarchy: {
        roots: ['bg', 'reels'],
        elements: [
          { kind: 'background', id: 'bg', name: 'Background', assetId: chosen.variantId, variantId: chosen.variantId },
          { kind: 'reels', id: 'reels', name: 'Reels' },
        ],
      },
      variants: [{ id: chosen.variantId, assetId: chosen.variantId, sourceId: chosen.variantId, pivot: { x: 32, y: 32 }, crop: { source: { width: 64, height: 64 }, region: { x: 0, y: 0, width: 64, height: 64 }, output: { width: 64, height: 64 } } }],
    });
    initializeFromPieces(tx, { ownerId, projectId }, {
      type: 'InitializeFromPieces',
      commandId: 'init-full-plan',
      conceptJobId: firstJob.id,
      plan: fullPlan,
      pieces: [{ elementId: 'bg', variantId: chosen.variantId, stepJobId: firstJob.id }],
      document: doc,
    }, firstJob.id, { wholeGame: true });
  });

  // Restore into an empty directory with default/off setting (jobs.disabled written by restorePoint).
  const store = memoryStore();
  const pointId = await backupPoint(dir, store);
  const restored = mkdtempSync(join(tmpdir(), 'scenaria-full-plan-restored-'));
  await restorePoint(pointId, restored, store);
  const restoredDb = openDatabase(join(restored, 'scenaria.sqlite'));
  t.after(() => {
    restoredDb.close();
    rmSync(restored, { recursive: true, force: true });
  });
  assert.equal(restoredDb.read(tx => openScene(tx, { ownerId, projectId }).scene.state), 'built');
  assert.deepEqual(
    StepJob.parse(restoredDb.read(tx => getJob(tx, projectId, firstJob.id)!).payload).plan,
    fullPlan,
  );
});

void test('Slice 13b: backup/restore preserves historical v1, unshaped v2, and shaped v2 plans/requests, and HTTP 409 preserves old-version more-tries guidance', async t => {
  const { dir, db, artRoot, ownerId, projectId } = setupDb(t);
  const store = artworkStore(db, artRoot);
  const {
    formatSymbolSheetPrompt, SYMBOL_SETTINGS_VERSION, SymbolLook,
  } = await import('../../../libs/scenaria/contracts/index.ts');
  const { localConceptWorkflowDefault, symbolSheetWorkflow } = await import('../../../libs/scenaria/provider/index.ts');

  const conceptId = randomUUID();
  const conceptBytes = await sharp({
    create: { width: 1152, height: 672, channels: 4, background: { r: 100, g: 120, b: 140, alpha: 1 } },
  }).png().toBuffer();
  await store.publish(projectId, {
    variant: {
      id: conceptId, assetId: conceptId, sourceId: conceptId,
      pivot: { x: 576, y: 336 },
      crop: { source: { width: 1152, height: 672 }, output: { width: 1152, height: 672 }, region: { x: 0, y: 0, width: 1152, height: 672 } },
    },
    prompt: 'concept', provider: 'comfyui', model: 'test', workflow: localConceptWorkflowDefault,
    settings: {}, references: [], derivatives: [],
  }, [{ id: conceptId, bytes: conceptBytes }]);

  const look = SymbolLook.parse({
    style: 'storybook cartoon style',
    line: 'thick dark ink outline around every symbol',
    form: 'rounded shapes with simple shading',
    material: 'smooth cartoon colors',
    light: 'clear warm daylight',
  });
  const baseSymbols = [
    { id: 'sym-1', name: 'gold ingot' },
    { id: 'sym-2', name: 'blue bottle' },
    { id: 'sym-3', name: 'green hat' },
    { id: 'sym-4', name: 'purple crown' },
    { id: 'sym-5', name: 'red crab' },
    { id: 'sym-6', name: 'copper bell' },
  ];
  const unshapedPlan = GamePlan.parse({
    placeAndMood: 'Open sandy quay, calm sea behind, morning sun',
    artStyle: 'storybook cartoon',
    colors: 'gold, navy, coral',
    title: 'Harbor',
    host: 'a small plump sailor in a navy coat, standing, facing the viewer',
    sidePiece: 'a separate wooden barrel',
    frame: 'carved wood surround',
    grid: { columns: 5, rows: 3 },
    windows: 'columns',
    bonusLook: false,
    symbols: baseSymbols,
    conceptSymbols: baseSymbols.map(s => s.id),
  });
  const shapedPlan = GamePlan.parse({
    ...unshapedPlan,
    symbols: baseSymbols.map((s, idx) => idx === 0 ? { ...s, shape: 'a long block with sloping sides' } : s),
  });

  // 1. Store historical v1, unshaped v2, and shaped v2 step jobs
  const v1JobId = randomUUID();
  const v1Payload = StepJob.parse({
    kind: 'step',
    step: 'symbol-sheet',
    workflow: symbolSheetWorkflow,
    operation: {
      kind: 'symbolSheet',
      sourceId: conceptId,
      dimensions: { width: 1152, height: 672 },
      outputDimensions: { width: 1152, height: 672 },
      promptVersion: 'v1',
      prompt: formatSymbolSheetPrompt({
        symbolNames: baseSymbols.map(s => s.name),
        look,
        boardState: 'empty_reels',
        hasFigure: true,
      }),
      look,
      symbolNames: baseSymbols.map(s => s.name),
      boardState: 'empty_reels',
      hasFigure: true,
    },
    count: 3,
    plan: unshapedPlan,
  });
  const v1ReqId = randomUUID();
  db.write(tx => {
    tx.run(
      `INSERT INTO worker_jobs(job, turn)
       VALUES (?, (SELECT COALESCE(MAX(turn), 0) + 1 FROM worker_jobs))`,
      JSON.stringify({
        id: v1JobId, projectId, requestId: v1ReqId, payload: v1Payload,
        state: 'blocked', progress: 0, checkpoint: null, attempt: 1, claim: null,
        reservedUntil: 0, pauseRequested: false, retries: 0, stepRetries: 0, probes: 0, readyAt: 0,
      }),
    );
    appendEvent(tx, projectId, JSON.stringify({ type: 'job', jobId: v1JobId, state: 'blocked', progress: 0 }));
    appendChat(tx, projectId, v1JobId, requestMessage(v1Payload, v1ReqId));
  });

  const v2UnshapedJob = db.write(tx => submitJob(tx, projectId, randomUUID(), StepJob.parse({
    kind: 'step',
    step: 'symbol-sheet',
    workflow: symbolSheetWorkflow,
    operation: {
      kind: 'symbolSheet',
      sourceId: conceptId,
      dimensions: { width: 1152, height: 672 },
      outputDimensions: { width: 1152, height: 672 },
      promptVersion: SYMBOL_SETTINGS_VERSION,
      prompt: formatSymbolSheetPrompt({
        symbolNames: baseSymbols.map(s => s.name),
        look,
        boardState: 'empty_reels',
        hasFigure: true,
      }),
      look,
      symbolNames: baseSymbols.map(s => s.name),
      boardState: 'empty_reels',
      hasFigure: true,
    },
    count: 3,
    plan: unshapedPlan,
  }), null, undefined, { wholeGame: true }));

  const v2ShapedJob = db.write(tx => submitJob(tx, projectId, randomUUID(), StepJob.parse({
    kind: 'step',
    step: 'symbol-sheet',
    workflow: symbolSheetWorkflow,
    operation: {
      kind: 'symbolSheet',
      sourceId: conceptId,
      dimensions: { width: 1152, height: 672 },
      outputDimensions: { width: 1152, height: 672 },
      promptVersion: SYMBOL_SETTINGS_VERSION,
      prompt: formatSymbolSheetPrompt({
        symbolNames: baseSymbols.map(s => s.name),
        symbolShapes: ['a long block with sloping sides', null, null, null, null, null],
        look,
        boardState: 'empty_reels',
        hasFigure: true,
      }),
      look,
      symbolNames: baseSymbols.map(s => s.name),
      symbolShapes: ['a long block with sloping sides', null, null, null, null, null],
      boardState: 'empty_reels',
      hasFigure: true,
    },
    count: 3,
    plan: shapedPlan,
  }), null, undefined, { wholeGame: true }));

  // 2. HTTP 409 integration check on POST /projects/:project/tries/:jobId/more
  const origin = 'http://127.0.0.1:4200';
  const username = 'artist';
  const password = await hash('test');
  db.write(tx => tx.run('UPDATE accounts SET password_hash = ? WHERE id = ?', password, ownerId));
  const api = await createApi({ db, origin, key: randomBytes(32), wholeGame: true });
  t.after(async () => { await api.close(); });
  const guest = await api.inject('/session');
  const csrf = z.object({ csrfToken: z.string() }).parse(guest.json()).csrfToken;
  const login = await api.inject({
    method: 'POST', url: '/session',
    cookies: { '__Host-scenaria-guest': guest.cookies[0]!.value },
    headers: { origin, 'x-csrf-token': csrf },
    payload: { username, password: 'test' },
  });
  assert.equal(login.statusCode, 200);
  const sessionCookie = login.cookies[0]!.value;
  const authedCsrf = z.object({ csrfToken: z.string() }).parse(
    (await api.inject({ url: '/session', cookies: { '__Host-scenaria': sessionCookie } })).json(),
  ).csrfToken;

  const oldMore = await api.inject({
    method: 'POST',
    url: `/projects/${projectId}/tries/${v1JobId}/more`,
    cookies: { '__Host-scenaria': sessionCookie },
    headers: { origin, 'x-csrf-token': authedCsrf },
    payload: { requestId: randomUUID() },
  });
  assert.equal(oldMore.statusCode, 409);
  assert.match(String(z.object({ message: z.string() }).parse(oldMore.json()).message), /older prompt version/i);

  // Generic InvalidTransition on the same endpoint (e.g., active unsettled v2 job) stays opaque 409 without leaking custom error text
  const genericMore = await api.inject({
    method: 'POST',
    url: `/projects/${projectId}/tries/${v2UnshapedJob.id}/more`,
    cookies: { '__Host-scenaria': sessionCookie },
    headers: { origin, 'x-csrf-token': authedCsrf },
    payload: { requestId: randomUUID() },
  });
  assert.equal(genericMore.statusCode, 409);
  assert.equal(z.object({ message: z.string() }).parse(genericMore.json()).message, 'Conflict');

  // 3. Real backupPoint / restorePoint round-trip preserves v1, unshaped v2, and shaped v2 plans & requests unchanged
  const backup = memoryStore();
  const pointId = await backupPoint(dir, backup);
  const restored = mkdtempSync(join(tmpdir(), 'scenaria-13b-restored-'));
  await restorePoint(pointId, restored, backup);
  const restoredDb = openDatabase(join(restored, 'scenaria.sqlite'));
  t.after(() => {
    restoredDb.close();
    rmSync(restored, { recursive: true, force: true });
  });

  const restoredV1 = StepJob.parse(restoredDb.read(tx => getJob(tx, projectId, v1JobId)!).payload);
  const restoredV2Unshaped = StepJob.parse(restoredDb.read(tx => getJob(tx, projectId, v2UnshapedJob.id)!).payload);
  const restoredV2Shaped = StepJob.parse(restoredDb.read(tx => getJob(tx, projectId, v2ShapedJob.id)!).payload);
  assert.deepEqual(restoredV1, v1Payload);
  assert.deepEqual(restoredV2Unshaped.plan, unshapedPlan);
  assert.deepEqual(restoredV2Shaped.plan, shapedPlan);
  assert.deepEqual(
    restoredV2Shaped.operation.kind === 'symbolSheet' ? restoredV2Shaped.operation.symbolShapes : undefined,
    ['a long block with sloping sides', null, null, null, null, null],
  );
});
