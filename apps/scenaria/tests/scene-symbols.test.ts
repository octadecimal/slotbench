import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import sharp from 'sharp';
import { z } from 'zod';
import { artworkStore, getArtwork } from '../../../libs/scenaria/artwork/index.ts';
import {
  GamePlan, JobResult, OperationInput, StepJob, SymbolLook,
} from '../../../libs/scenaria/contracts/index.ts';
import { submitJob } from '../../../libs/scenaria/jobs/index.ts';
import { appMigrations } from '../../../libs/scenaria/migrations/index.ts';
import { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { rules as planningRules } from '../../../libs/scenaria/planning/idea.ts';
import { createProject, insertAccount, projectMigrations } from '../../../libs/scenaria/projects/index.ts';
import {
  createComfyProvider, enlargeBoardWorkflow, enlargerModel, ProviderError, symbolSheetWorkflow,
} from '../../../libs/scenaria/provider/index.ts';
import { lookupModelLicense } from '../../../libs/scenaria/provider/licenses.ts';
import { requestMoreTries } from '../../../libs/scenaria/tries/steps.ts';
import {
  applySymbolFinish, buildSymbolConceptInstructions, buildSymbolSheetPrompt, computeMatchedFinish,
  createSymbolShadow, DEFAULT_FINISH_LIMITS, evaluateSymbolSelection, extractBoardPlaces,
  fitSymbolToCell, measureScene, measureSymbolSet, mergeSymbolPicks, separateSheetSymbols,
  SYMBOL_SETTINGS_VERSION,
} from '../../../libs/scenaria/symbols/index.ts';
import { creativeWorker } from '../worker/creative.ts';
import { runTurn } from '../worker/runner.ts';

function setupDb(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'scenaria-slice13-'));
  const artRoot = join(dir, 'art');
  const db = openDatabase(join(dir, 'scenaria.sqlite'));
  db.migrate(projectMigrations);
  const ownerId = db.write(tx => insertAccount(tx, 'artist', 'unused'));
  const { projectId } = db.write(tx =>
    createProject(tx, ownerId, { requestId: 'proj-1', name: 'Slice 13' }).project);
  db.migrate(appMigrations);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, artRoot, db, ownerId, projectId };
}

function makeSolidRgba(width: number, height: number, r: number, g: number, b: number, a = 255) {
  const out = new Uint8Array(width * height * 4);
  for (let i = 0; i < out.length; i += 4) {
    out[i] = r;
    out[i + 1] = g;
    out[i + 2] = b;
    out[i + 3] = a;
  }
  return out;
}

function fillRect(
  rgba: Uint8Array,
  width: number,
  x: number,
  y: number,
  w: number,
  h: number,
  color: readonly [number, number, number, number],
) {
  for (let dy = 0; dy < h; dy++) {
    for (let dx = 0; dx < w; dx++) {
      const i = ((y + dy) * width + (x + dx)) * 4;
      rgba[i] = color[0];
      rgba[i + 1] = color[1];
      rgba[i + 2] = color[2];
      rgba[i + 3] = color[3];
    }
  }
}

const sampleLook = SymbolLook.parse({
  style: 'bold cartoon style',
  line: 'thick black outline all around every symbol',
  form: 'flat cartoon colors with simple shading',
  material: 'painted wood and enamel',
  light: 'clear warm afternoon light',
});

const noOutlineLook = SymbolLook.parse({
  style: 'richly painted realism',
  line: 'no outline around any symbol',
  form: 'rounded forms with rich shading',
  material: 'carved jade and gold',
  light: 'soft lantern light',
});

const samplePlan = GamePlan.parse({
  placeAndMood: 'Open stone terrace, distant hills, clear warm afternoon light',
  artStyle: 'Bold cartoon illustration',
  colors: 'Cobalt, gold and terracotta',
  title: 'Terrace Treasures',
  host: 'a small stout badger in a cobalt vest, standing, facing the viewer',
  sidePiece: 'a separate terracotta amphora',
  frame: 'carved stone surround',
  grid: { columns: 5, rows: 3 },
  windows: 'columns',
  bonusLook: false,
  symbols: [
    { id: 'sym-1', name: 'gold crown' },
    { id: 'sym-2', name: 'red ruby' },
    { id: 'sym-3', name: 'blue chalice' },
    { id: 'sym-4', name: 'green emerald' },
    { id: 'sym-5', name: 'purple ring' },
    { id: 'sym-6', name: 'orange lantern' },
  ],
  conceptSymbols: ['sym-1', 'sym-2', 'sym-3', 'sym-4', 'sym-5', 'sym-6'],
});

async function startComfyDouble(
  t: TestContext,
  options: {
    missingModel?: string;
    badSize?: { width: number; height: number };
    emptyImage?: boolean;
    dropConnection?: boolean;
    outputSize: { width: number; height: number };
  },
) {
  const promptId = '11111111-1111-4111-8111-111111111111';
  const PromptBody = z.object({
    client_id: z.string(),
    prompt: z.record(z.string(), z.object({
      class_type: z.string(),
      inputs: z.record(z.string(), z.unknown()).optional(),
    })),
  });
  let lastSubmission: z.infer<typeof PromptBody> | undefined;
  const handle = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    const url = req.url ?? '/';
    if (req.method === 'GET' && (url === '/object_info' || url.startsWith('/object_info/'))) {
      const models = [
        'flux1-dev-fp8.safetensors',
        'flux1-dev-kontext_fp8_scaled.safetensors',
        'flux1-dev-controlnet-union-pro-2.0.safetensors',
        enlargerModel,
      ].filter(m => m !== options.missingModel);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        CheckpointLoaderSimple: { input: { required: { ckpt_name: [models] } } },
        UNETLoader: { input: { required: { unet_name: [models], weight_dtype: [['default']] } } },
        UpscaleModelLoader: { input: { required: { model_name: [models] } } },
        CLIPTextEncode: { input: { required: {} } },
        FluxGuidance: { input: { required: {} } },
        EmptySD3LatentImage: { input: { required: {} } },
        KSampler: { input: { required: { sampler_name: [['euler']], scheduler: [['simple']] } } },
        VAEDecode: { input: { required: {} } },
        SaveImage: { input: { required: {} } },
        LoadImage: { input: { required: {} } },
        VAEEncode: { input: { required: {} } },
        ReferenceLatent: { input: { required: {} } },
        Canny: { input: { required: {} } },
        ControlNetLoader: { input: { required: { control_net_name: [models] } } },
        ControlNetApplyAdvanced: { input: { required: {} } },
        ImageUpscaleWithModel: { input: { required: {} } },
        ImageBatch: { input: { required: {} } },
        BiRefNetRMBG: { input: { required: { model: [['BiRefNet-general']] } } },
        InvertMask: { input: { required: {} } },
        JoinImageWithAlpha: { input: { required: {} } },
      }));
      return;
    }
    if (req.method === 'GET' && url.startsWith('/models/')) {
      const folder = url.split('/').at(-1)!;
      const files: Record<string, string[]> = {
        checkpoints: ['flux1-dev-fp8.safetensors'],
        diffusion_models: ['flux1-dev-kontext_fp8_scaled.safetensors'],
        controlnet: ['flux1-dev-controlnet-union-pro-2.0.safetensors'],
        upscale_models: [enlargerModel],
        rmbg: [
          'BiRefNet/BiRefNet-general.safetensors',
          'BiRefNet/birefnet.py',
          'BiRefNet/BiRefNet_config.py',
          'BiRefNet/config.json',
        ],
      };
      const list = (files[folder] ?? []).filter(f => f !== options.missingModel);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(list));
      return;
    }
    if (req.method === 'POST' && url === '/upload/image') {
      const chunks: Uint8Array[] = [];
      for await (const chunk of req) {
        if (chunk instanceof Uint8Array) chunks.push(chunk);
      }
      const body = Buffer.concat(chunks).toString('latin1');
      const match = /filename="([^"]+)"/.exec(body);
      const name = match?.[1] ?? 'scenaria_upload.png';
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ name, subfolder: '', type: 'input' }));
      return;
    }
    if (req.method === 'POST' && url === '/prompt') {
      const chunks: Uint8Array[] = [];
      for await (const chunk of req) {
        if (chunk instanceof Uint8Array) chunks.push(chunk);
      }
      lastSubmission = PromptBody.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ prompt_id: promptId }));
      return;
    }
    if (req.method === 'GET' && url === `/history/${promptId}`) {
      if (options.dropConnection) {
        req.socket.destroy();
        return;
      }
      const submission = lastSubmission;
      const saveNodes = submission
        ? Object.keys(submission.prompt).filter(k => submission.prompt[k]?.class_type === 'SaveImage')
        : ['8'];
      const outputs = Object.fromEntries(saveNodes.map(n => {
        const rawPrefix = submission?.prompt[n]?.inputs?.filename_prefix;
        const prefix = typeof rawPrefix === 'string' ? rawPrefix : 'scenaria_';
        const hasBatch = submission && Object.values(submission.prompt).some(node => node.class_type === 'ImageBatch');
        const images = hasBatch
          ? [
            { filename: `${prefix}_00001_.png`, subfolder: '', type: 'output' },
            { filename: `${prefix}_00002_.png`, subfolder: '', type: 'output' },
          ]
          : [{ filename: `${prefix}_00001_.png`, subfolder: '', type: 'output' }];
        return [n, { images }];
      }));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        [promptId]: {
          prompt: [1, promptId, submission?.prompt ?? {}, { client_id: submission?.client_id ?? '' }, saveNodes],
          outputs,
          status: { completed: true, status_str: 'success' },
        },
      }));
      return;
    }
    if (req.method === 'GET' && url.startsWith('/view?')) {
      if (options.emptyImage) {
        res.writeHead(200, { 'content-type': 'image/png' });
        res.end(Buffer.alloc(0));
        return;
      }
      const size = options.badSize ?? options.outputSize;
      const buf = await sharp(makeSolidRgba(size.width, size.height, 100, 120, 140, 255), {
        raw: { width: size.width, height: size.height, channels: 4 },
      }).png().toBuffer();
      res.writeHead(200, { 'content-type': 'image/png' });
      res.end(buf);
      return;
    }
    res.writeHead(404);
    res.end();
  };
  const server = http.createServer((req, res) => { void handle(req, res); });

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  return `http://127.0.0.1:${addr.port}`;
}

void test('SymbolLook rejects missing fields and bare "none" for line, and prompts reflect boardState and look', () => {
  for (const field of ['style', 'line', 'form', 'material', 'light'] as const) {
    const partial = { ...sampleLook };
    delete (partial as Record<string, unknown>)[field];
    const res = SymbolLook.safeParse(partial);
    assert.equal(res.success, false);
    assert.equal(res.error.issues[0]?.path[0], field);
  }
  const bareNone = SymbolLook.safeParse({ ...sampleLook, line: 'none' });
  assert.equal(bareNone.success, false);
  assert.equal(bareNone.error.issues[0]?.path[0], 'line');

  const names = samplePlan.symbols.map(s => s.name);
  const emptyPrompt = buildSymbolSheetPrompt({
    symbolNames: names,
    look: noOutlineLook,
    boardState: 'empty_reels',
    hasFigure: true,
  });
  assert.match(emptyPrompt, /as the character in this picture:/);
  assert.match(emptyPrompt, /no outline around any symbol/);
  assert.doesNotMatch(emptyPrompt, /the symbols and the character/);

  const withSymbolsPrompt = buildSymbolSheetPrompt({
    symbolNames: names,
    look: sampleLook,
    boardState: 'with_symbols',
    hasFigure: true,
  });
  assert.match(withSymbolsPrompt, /as the symbols and the character in this picture:/);

  const noFigurePrompt = buildSymbolSheetPrompt({
    symbolNames: names,
    look: sampleLook,
    boardState: 'empty_reels',
    hasFigure: false,
  });
  assert.match(noFigurePrompt, /as the frame in this picture:/);

  const conceptPrompt = buildSymbolConceptInstructions(samplePlan, sampleLook);
  assert.match(conceptPrompt, /against the dark reel behind it\. Every symbol is drawn in the same bold cartoon style as the character:/);
});

void test('sheet separation handles 5, 6, 7, touching, holes, edge-touching, and cell fit', async () => {
  const w = 120;
  const h = 80;
  // 6 separated pieces, one with an interior hole, one touching top-left edge
  const rgba6 = makeSolidRgba(w, h, 0, 0, 0, 0);
  fillRect(rgba6, w, 0, 0, 14, 14, [255, 0, 0, 255]); // touches edge (0,0)
  fillRect(rgba6, w, 40, 6, 14, 14, [0, 255, 0, 255]);
  // Ring with hole inside
  fillRect(rgba6, w, 80, 6, 16, 16, [0, 0, 255, 255]);
  fillRect(rgba6, w, 84, 10, 8, 8, [0, 0, 0, 0]);
  fillRect(rgba6, w, 6, 46, 14, 14, [255, 255, 0, 255]);
  fillRect(rgba6, w, 40, 46, 14, 14, [255, 0, 255, 255]);
  fillRect(rgba6, w, 80, 46, 14, 14, [0, 255, 255, 255]);

  const sep6 = separateSheetSymbols(rgba6, { width: w, height: h });
  assert.equal(sep6.countStatus, 'ok');
  assert.equal(sep6.pieces.length, 6);
  assert.equal(sep6.pieces[0]?.touchesEdge, true);
  assert.equal(sep6.pieces[1]?.touchesEdge, false);
  // Hole stays open in piece 2
  const ring = sep6.pieces[2]!;
  const centerIdx = (Math.floor(ring.dimensions.height / 2) * ring.dimensions.width + Math.floor(ring.dimensions.width / 2)) * 4;
  assert.equal(ring.rgba[centerIdx + 3], 0);

  // 5 pieces (or two touching)
  const rgba5 = new Uint8Array(rgba6);
  fillRect(rgba5, w, 80, 46, 14, 14, [0, 0, 0, 0]);
  const sep5 = separateSheetSymbols(rgba5, { width: w, height: h });
  assert.equal(sep5.countStatus, 'fewer_than_six');
  assert.match(sep5.warning ?? '', /5 pieces instead of 6/);

  // 7 pieces
  const rgba7 = new Uint8Array(rgba6);
  fillRect(rgba7, w, 102, 46, 10, 10, [200, 100, 50, 255]);
  const sep7 = separateSheetSymbols(rgba7, { width: w, height: h });
  assert.equal(sep7.countStatus, 'more_than_six');
  assert.match(sep7.warning ?? '', /7 pieces instead of 6/);

  // Very long symbol fits inside cell without cropping
  const longSym = makeSolidRgba(400, 40, 220, 180, 50, 255);
  const fitted = await fitSymbolToCell(longSym, { width: 400, height: 40 }, { width: 100, height: 100 });
  assert.ok(fitted.dimensions.width <= 90);
  assert.ok(fitted.dimensions.height <= 90);
  assert.ok(fitted.dimensions.width > fitted.dimensions.height);

  // Shadow keeps symbol dimensions
  const shadow = createSymbolShadow(fitted.rgba, fitted.dimensions);
  assert.equal(shadow.length, fitted.rgba.length);
});

void test('lifted board marks empty, multipart, and tile places, refuses < 6 usable, and checks missing symbols', () => {
  const cols = 5;
  const rows = 3;
  const cellW = 40;
  const cellH = 40;
  const w = cols * cellW;
  const h = rows * cellH;

  // Build a board with:
  // place 0: empty
  // place 1: multipart (two separated blocks)
  // place 2: tile (>90% filled)
  // places 3..7: 5 usable places -> total 5 usable -> refused!
  const rgba5 = makeSolidRgba(w, h, 0, 0, 0, 0);
  // place 1: multipart
  fillRect(rgba5, w, 44, 4, 10, 10, [255, 0, 0, 255]);
  fillRect(rgba5, w, 62, 22, 10, 10, [255, 0, 0, 255]);
  // place 2: tile
  fillRect(rgba5, w, 80, 0, 40, 40, [120, 120, 120, 255]);
  // places 3..7: usable
  for (let p = 3; p <= 7; p++) {
    const cx = (p % cols) * cellW;
    const cy = Math.floor(p / cols) * cellH;
    fillRect(rgba5, w, cx + 10, cy + 10, 18, 18, [0, 200, 100, 255]);
  }

  const ext5 = extractBoardPlaces(rgba5, { width: w, height: h }, { columns: cols, rows });
  assert.equal(ext5.places[0]?.status, 'empty');
  assert.equal(ext5.places[1]?.status, 'multipart');
  assert.equal(ext5.places[2]?.status, 'tile');
  assert.equal(ext5.usableCount, 5);
  assert.equal(ext5.canLift, false);

  // Add 10 more usable places -> 15 usable places, but assigned only 5 symbol IDs
  const rgba15 = makeSolidRgba(w, h, 0, 0, 0, 0);
  for (let p = 0; p < 15; p++) {
    const cx = (p % cols) * cellW;
    const cy = Math.floor(p / cols) * cellH;
    fillRect(rgba15, w, cx + 10, cy + 10, 18, 18, [0, 200, 100, 255]);
  }
  const ext15 = extractBoardPlaces(rgba15, { width: w, height: h }, { columns: cols, rows });
  assert.equal(ext15.usableCount, 15);
  assert.equal(ext15.canLift, true);

  const expected = ['sym-1', 'sym-2', 'sym-3', 'sym-4', 'sym-5', 'sym-6'];
  const assignments = ext15.places.map((p, i) => ({
    pieceIndex: p.index,
    symbolId: expected[i % 5]!, // sym-6 is missing!
    usable: p.status === 'usable',
  }));
  const check = evaluateSymbolSelection(expected, assignments);
  assert.equal(check.canTakeSet, false);
  assert.deepEqual(check.missing, ['sym-6']);
  assert.ok(check.duplicates.includes('sym-1'));

  // Merging new picks preserves existing picks untouched
  const existing = new Map<string, string>([
    ['sym-1', 'v1'], ['sym-2', 'v2'], ['sym-3', 'v3'], ['sym-4', 'v4'], ['sym-5', 'v5'],
  ]);
  const incoming = new Map<string, string>([['sym-1', 'new-v1'], ['sym-6', 'new-v6']]);
  const merged = mergeSymbolPicks(existing, incoming);
  assert.equal(merged.get('sym-1'), 'v1');
  assert.equal(merged.get('sym-6'), 'new-v6');
});

void test('matched finish: identity, limits, dark black < 30, single-symbol parity, and none', () => {
  // Evenly lit neutral scene without color cast, set matches scene -> factors = 1, pixels unchanged
  const sceneEven = makeSolidRgba(40, 20, 150, 150, 150, 255);
  const symEven = makeSolidRgba(10, 10, 150, 150, 150, 255);
  const sceneStats = measureScene(sceneEven, { width: 40, height: 20 }, { x: 10, y: 5, width: 10, height: 10 });
  const setStats = measureSymbolSet([{ rgba: symEven, dimensions: { width: 10, height: 10 } }]);
  const planEven = computeMatchedFinish(sceneStats, setStats);
  assert.equal(planEven.factors.saturation, 1);
  assert.equal(planEven.factors.contrast, 1);
  assert.equal(planEven.factors.gain, 1);
  assert.equal(planEven.factors.sideAmount, 0);
  assert.deepEqual(planEven.factors.tint, [1, 1, 1]);
  const outEven = applySymbolFinish(symEven, { width: 10, height: 10 }, planEven);
  assert.deepEqual(outEven, symEven);

  // Deterministic: same input gives same pixels twice
  const outEven2 = applySymbolFinish(symEven, { width: 10, height: 10 }, planEven);
  assert.deepEqual(outEven2, outEven);

  // Black stays below 30 of 255 at lowest contrast (0.88) and highest gain (1.15) in set mean 170
  const darkBlackTestPlan = computeMatchedFinish(
    { bright: 240, spread: 10, sat: 0.5, light: [1, 1, 1], side: 'left', sideBy: 10 },
    { bright: 170, spread: 50, sat: 0.5 },
  );
  assert.equal(darkBlackTestPlan.factors.contrast, 0.88);
  assert.equal(darkBlackTestPlan.factors.gain, 1.15);
  assert.ok(darkBlackTestPlan.limitsReached.includes('contrast.min'));
  assert.ok(darkBlackTestPlan.limitsReached.includes('gain.max'));
  const blackPixel = new Uint8Array([0, 0, 0, 255]);
  const finishedBlack = applySymbolFinish(blackPixel, { width: 1, height: 1 }, darkBlackTestPlan);
  assert.ok(finishedBlack[0]! < 30);

  // Very dark scene respects gain floor (105) and gain.min (0.9), very bright respects gain.max (1.15)
  const veryDark = computeMatchedFinish(
    { bright: 20, spread: 5, sat: 0.1, light: [1, 1, 1], side: 'left', sideBy: 0 },
    { bright: 200, spread: 40, sat: 0.8 },
  );
  assert.equal(veryDark.factors.gain, 0.9);
  assert.ok(veryDark.limitsReached.includes('gain.min'));
  assert.ok(veryDark.limitsReached.includes('saturation.min'));

  // Custom limits are followed
  const customLimits = { ...DEFAULT_FINISH_LIMITS, gain: [0.5, 2.0] as [number, number] };
  const customPlan = computeMatchedFinish(
    { bright: 20, spread: 5, sat: 0.1, light: [1, 1, 1], side: 'left', sideBy: 0 },
    { bright: 200, spread: 40, sat: 0.8 },
    customLimits,
    'v2-test',
  );
  assert.equal(customPlan.settingsVersion, 'v2-test');
  assert.equal(customPlan.factors.gain, 105 / 200);

  // None changes no color
  const colored = makeSolidRgba(4, 4, 42, 128, 210, 255);
  const untouched = applySymbolFinish(colored, { width: 4, height: 4 }, { mode: 'none' });
  assert.deepEqual(untouched, colored);
});

void test('size limits, licenses, planning rules, and hosted worker refusals', async t => {
  assert.equal(lookupModelLicense(enlargerModel).commercialUse, 'no');
  assert.match(planningRules, /From Slice 13:/);

  // Concept above 2048x2048 / 1,572,864 px is still refused, while enlargeBoard up to 3072x2048 is accepted
  const badConcept = OperationInput.safeParse({
    requestId: randomUUID(),
    workflow: { id: 'flux-concept', version: 'v5' },
    operation: {
      kind: 'concept',
      prompt: 'test',
      dimensions: { width: 2560, height: 1440 },
      references: [],
    },
  });
  assert.equal(badConcept.success, true); // OperationInput accepts, StepJob/prepareConcept/ConceptRequest refuse
  const goodEnlarge = OperationInput.safeParse({
    requestId: randomUUID(),
    workflow: enlargeBoardWorkflow,
    operation: {
      kind: 'enlargeBoard',
      sourceId: randomUUID(),
      dimensions: { width: 1152, height: 672 },
      region: { x: 192, y: 80, width: 768, height: 512 },
      outputDimensions: { width: 3072, height: 2048 },
      grid: { columns: 5, rows: 3 },
    },
  });
  assert.equal(goodEnlarge.success, true);

  // Hosted worker (wholeGame: false) refuses symbol workflows and step jobs
  const { artRoot, db, projectId } = setupDb(t);
  const hosted = creativeWorker(db, artRoot, { wholeGame: false });
  const hostedProvider = hosted.provider('http://127.0.0.1:8188');
  assert.equal(await hostedProvider.probe(symbolSheetWorkflow), 'unknown_workflow');
  assert.equal(await hostedProvider.probe(enlargeBoardWorkflow), 'unknown_workflow');

  const store = artworkStore(db, artRoot);
  const conceptId = randomUUID();
  const conceptBytes = await sharp(makeSolidRgba(64, 64, 150, 150, 150, 255), {
    raw: { width: 64, height: 64, channels: 4 },
  }).png().toBuffer();
  await store.publish(projectId, {
    variant: {
      id: conceptId, assetId: conceptId, sourceId: conceptId,
      pivot: { x: 32, y: 32 }, crop: { source: { width: 64, height: 64 }, output: { width: 64, height: 64 }, region: { x: 0, y: 0, width: 64, height: 64 } },
    },
    prompt: 'concept', provider: 'comfyui', model: 'test', workflow: { id: 'flux-concept', version: 'v5' },
    settings: {}, references: [], derivatives: [],
  }, [{ id: conceptId, bytes: conceptBytes }]);

  const validPrompt = buildSymbolSheetPrompt({
    symbolNames: samplePlan.symbols.map(s => s.name),
    look: sampleLook,
    boardState: 'empty_reels',
    hasFigure: true,
  });

  const job = db.write(tx => submitJob(tx, projectId, randomUUID(), StepJob.parse({
    kind: 'step',
    step: 'symbol-sheet',
    workflow: symbolSheetWorkflow,
    operation: {
      kind: 'symbolSheet',
      sourceId: conceptId,
      dimensions: { width: 64, height: 64 },
      outputDimensions: { width: 1152, height: 672 },
      prompt: validPrompt,
      look: sampleLook,
      symbolNames: samplePlan.symbols.map(s => s.name),
      boardState: 'empty_reels',
      hasFigure: true,
    },
    count: 3,
    plan: samplePlan,
  }), null, undefined, { wholeGame: true }));
  await runTurn(db, hostedProvider, hosted.handler);
  const hostedJob = db.read(tx => tx.get('SELECT job FROM worker_jobs WHERE id = ?', job.id));
  const parsedHosted = z.object({ state: z.string() }).parse(JSON.parse(String(hostedJob!.job)));
  assert.equal(parsedHosted.state, 'blocked');
});

void test('stand-in host: missing dependency, wrong size, empty picture, dropped host, and retry preserving picks', async t => {
  // 1. Missing model
  const missingEndpoint = await startComfyDouble(t, {
    missingModel: enlargerModel,
    outputSize: { width: 64, height: 64 },
  });
  const provMissing = createComfyProvider(missingEndpoint, { wholeGame: true });
  const deps = await provMissing.dependencies(enlargeBoardWorkflow);
  assert.equal(deps.status, 'missing_dependency');
  assert.ok(deps.missingFiles.some(f => f.includes(enlargerModel)));

  // 2. Wrong size, empty picture, dropped connection
  const { artRoot, db, projectId } = setupDb(t);
  const store = artworkStore(db, artRoot);
  const conceptId = randomUUID();
  const conceptRgba = makeSolidRgba(64, 64, 150, 150, 150, 255);
  const conceptBytes = await sharp(conceptRgba, {
    raw: { width: 64, height: 64, channels: 4 },
  }).png().toBuffer();
  await store.publish(projectId, {
    variant: {
      id: conceptId, assetId: conceptId, sourceId: conceptId,
      pivot: { x: 32, y: 32 }, crop: { source: { width: 64, height: 64 }, output: { width: 64, height: 64 }, region: { x: 0, y: 0, width: 64, height: 64 } },
    },
    prompt: 'concept', provider: 'comfyui', model: 'test', workflow: { id: 'flux-concept', version: 'v5' },
    settings: {}, references: [], derivatives: [],
  }, [{ id: conceptId, bytes: conceptBytes }]);

  const validPrompt = buildSymbolSheetPrompt({
    symbolNames: samplePlan.symbols.map(s => s.name),
    look: sampleLook,
    boardState: 'empty_reels',
    hasFigure: true,
  });
  const wrongSizeEndpoint = await startComfyDouble(t, {
    outputSize: { width: 1152, height: 672 },
    badSize: { width: 32, height: 32 },
  });
  const resolveSource = () => Promise.resolve({ source: conceptRgba });
  await assert.rejects(
    () => createComfyProvider(wrongSizeEndpoint, { wholeGame: true, resolve: resolveSource }).run({
      requestId: randomUUID(),
      workflow: symbolSheetWorkflow,
      operation: {
        kind: 'symbolSheet',
        sourceId: conceptId,
        dimensions: { width: 64, height: 64 },
        outputDimensions: { width: 1152, height: 672 },
        promptVersion: SYMBOL_SETTINGS_VERSION,
        prompt: validPrompt,
        look: sampleLook,
        symbolNames: samplePlan.symbols.map(s => s.name),
        boardState: 'empty_reels',
        hasFigure: true,
      },
    }, AbortSignal.timeout(5000)),
    (err: unknown) => err instanceof ProviderError && err.kind === 'failed',
  );

  const emptyEndpoint = await startComfyDouble(t, {
    outputSize: { width: 1152, height: 672 },
    emptyImage: true,
  });
  await assert.rejects(
    () => createComfyProvider(emptyEndpoint, { wholeGame: true, resolve: resolveSource }).run({
      requestId: randomUUID(),
      workflow: symbolSheetWorkflow,
      operation: {
        kind: 'symbolSheet',
        sourceId: conceptId,
        dimensions: { width: 64, height: 64 },
        outputDimensions: { width: 1152, height: 672 },
        promptVersion: SYMBOL_SETTINGS_VERSION,
        prompt: validPrompt,
        look: sampleLook,
        symbolNames: samplePlan.symbols.map(s => s.name),
        boardState: 'empty_reels',
        hasFigure: true,
      },
    }, AbortSignal.timeout(5000)),
    (err: unknown) => err instanceof ProviderError && err.kind === 'failed',
  );

  const dropEndpoint = await startComfyDouble(t, {
    outputSize: { width: 1152, height: 672 },
    dropConnection: true,
  });
  await assert.rejects(
    () => createComfyProvider(dropEndpoint, { wholeGame: true, resolve: resolveSource }).run({
      requestId: randomUUID(),
      workflow: symbolSheetWorkflow,
      operation: {
        kind: 'symbolSheet',
        sourceId: conceptId,
        dimensions: { width: 64, height: 64 },
        outputDimensions: { width: 1152, height: 672 },
        promptVersion: SYMBOL_SETTINGS_VERSION,
        prompt: validPrompt,
        look: sampleLook,
        symbolNames: samplePlan.symbols.map(s => s.name),
        boardState: 'empty_reels',
        hasFigure: true,
      },
    }, AbortSignal.timeout(5000)),
    (err: unknown) => err instanceof ProviderError && (err.kind === 'interrupted' || err.kind === 'unavailable'),
  );

  // 3. One of three tries fails and the others stay; more tries keep same words and new seeds
  const worker = creativeWorker(db, artRoot, { wholeGame: true });
  const goodEndpoint = await startComfyDouble(t, { outputSize: { width: 1152, height: 672 } });
  let call = 0;
  const flakyOps = worker.provider(goodEndpoint);
  const customOps = {
    ...flakyOps,
    async run(input: OperationInput, signal: AbortSignal) {
      call++;
      if (call === 2) throw new ProviderError('failed', 'simulated try 2 failure');
      return flakyOps.run(input, signal);
    },
  };
  const stepJob = db.write(tx => submitJob(tx, projectId, randomUUID(), StepJob.parse({
    kind: 'step',
    step: 'symbol-sheet',
    workflow: symbolSheetWorkflow,
    operation: {
      kind: 'symbolSheet',
      sourceId: conceptId,
      dimensions: { width: 64, height: 64 },
      outputDimensions: { width: 1152, height: 672 },
      prompt: validPrompt,
      look: sampleLook,
      symbolNames: samplePlan.symbols.map(s => s.name),
      boardState: 'empty_reels',
      hasFigure: true,
    },
    count: 3,
    plan: samplePlan,
  }), null, undefined, { wholeGame: true }));

  await runTurn(db, customOps, worker.handler);
  await runTurn(db, customOps, worker.handler);
  await runTurn(db, customOps, worker.handler);

  const resultRow = db.read(tx => tx.get('SELECT result FROM job_results WHERE project = ? AND job = ?', projectId, stepJob.id));
  const parsedResult = JobResult.parse(JSON.parse(String(resultRow!.result)));
  assert.equal(parsedResult.kind, 'tries');
  assert.equal(parsedResult.tries.length, 3);
  assert.equal(parsedResult.tries[0]?.status, 'ready', JSON.stringify(parsedResult.tries[0]));
  assert.equal(parsedResult.tries[1]?.status, 'failed');
  assert.equal(parsedResult.tries[2]?.status, 'ready');
  assert.equal(parsedResult.tries[0]?.measures.settingsVersion, SYMBOL_SETTINGS_VERSION);

  // Request more tries for missing symbol: same words, new seeds
  const more = db.write(tx => requestMoreTries(tx, projectId, stepJob.id, { requestId: randomUUID() }, { wholeGame: true }));
  assert.equal(more.id !== stepJob.id, true);
});

void test('blocker invariants: workflow/count/dimensions/source/prompt/retry and selection bounds', async t => {
  const { artRoot, db, projectId } = setupDb(t);
  const store = artworkStore(db, artRoot);
  const conceptId = randomUUID();
  // Publish a 672x1152 portrait picture
  const wrongDimsBytes = await sharp(makeSolidRgba(672, 1152, 120, 120, 120, 255), {
    raw: { width: 672, height: 1152, channels: 4 },
  }).png().toBuffer();
  await store.publish(projectId, {
    variant: {
      id: conceptId, assetId: conceptId, sourceId: conceptId,
      pivot: { x: 336, y: 576 },
      crop: { source: { width: 672, height: 1152 }, output: { width: 672, height: 1152 }, region: { x: 0, y: 0, width: 672, height: 1152 } },
    },
    prompt: 'concept', provider: 'comfyui', model: 'test', workflow: { id: 'flux-concept', version: 'v5' },
    settings: {}, references: [], derivatives: [],
  }, [{ id: conceptId, bytes: wrongDimsBytes }]);

  const validSheetPrompt = buildSymbolSheetPrompt({
    symbolNames: samplePlan.symbols.map(s => s.name),
    look: sampleLook,
    boardState: 'empty_reels',
    hasFigure: true,
  });

  // 1. Reject 1-try sheet
  // Finding 3a: unknown promptVersion is rejected
  assert.throws(() => StepJob.parse({
    kind: 'step',
    step: 'sheet',
    workflow: symbolSheetWorkflow,
    operation: {
      kind: 'symbolSheet',
      sourceId: conceptId,
      dimensions: { width: 1152, height: 672 },
      outputDimensions: { width: 1152, height: 672 },
      prompt: validSheetPrompt,
      look: sampleLook,
      symbolNames: samplePlan.symbols.map(s => s.name),
      boardState: 'empty_reels',
      hasFigure: true,
    },
    count: 1,
  }));

  // 2. Reject 3-try lift
  // Finding 3a: unknown promptVersion is rejected
  assert.throws(() => StepJob.parse({
    kind: 'step',
    step: 'lift',
    workflow: enlargeBoardWorkflow,
    operation: {
      kind: 'enlargeBoard',
      sourceId: conceptId,
      dimensions: { width: 1152, height: 672 },
      region: { x: 312, y: 166, width: 528, height: 328 },
      outputDimensions: { width: 2112, height: 1312 },
      grid: { columns: 5, rows: 3 },
    },
    count: 3,
  }));

  // 3. Reject mismatched workflow for symbolSheet
  // Finding 3a: unknown promptVersion is rejected
  assert.throws(() => StepJob.parse({
    kind: 'step',
    step: 'sheet',
    workflow: enlargeBoardWorkflow,
    operation: {
      kind: 'symbolSheet',
      sourceId: conceptId,
      dimensions: { width: 1152, height: 672 },
      outputDimensions: { width: 1152, height: 672 },
      prompt: validSheetPrompt,
      look: sampleLook,
      symbolNames: samplePlan.symbols.map(s => s.name),
      boardState: 'empty_reels',
      hasFigure: true,
    },
    count: 3,
  }));

  // 4. Reject empty-reel referenceRegion crop
  // Finding 3a: unknown promptVersion is rejected
  assert.throws(() => StepJob.parse({
    kind: 'step',
    step: 'sheet',
    workflow: symbolSheetWorkflow,
    operation: {
      kind: 'symbolSheet',
      sourceId: conceptId,
      dimensions: { width: 1152, height: 672 },
      referenceRegion: { x: 0, y: 0, width: 128, height: 128 },
      outputDimensions: { width: 1152, height: 672 },
      prompt: validSheetPrompt,
      look: sampleLook,
      symbolNames: samplePlan.symbols.map(s => s.name),
      boardState: 'empty_reels',
      hasFigure: true,
    },
    count: 3,
  }));

  // 5. Reject unrelated prompt text that contradicts look
  // Finding 3a: unknown promptVersion is rejected
  assert.throws(() => StepJob.parse({
    kind: 'step',
    step: 'sheet',
    workflow: symbolSheetWorkflow,
    operation: {
      kind: 'symbolSheet',
      sourceId: conceptId,
      dimensions: { width: 1152, height: 672 },
      outputDimensions: { width: 1152, height: 672 },
      prompt: 'unrelated text',
      look: sampleLook,
      symbolNames: samplePlan.symbols.map(s => s.name),
      boardState: 'empty_reels',
      hasFigure: true,
    },
    count: 3,
  }));

  // 6. Reject 2560x1440 concept in StepJob
  // Finding 3a: unknown promptVersion is rejected
  assert.throws(() => StepJob.parse({
    kind: 'step',
    step: 'concept',
    workflow: { id: 'flux-concept', version: 'v5' },
    operation: {
      kind: 'concept',
      prompt: 'test',
      dimensions: { width: 2560, height: 1440 },
      references: [],
    },
    count: 3,
    plan: samplePlan,
  }));

  // 7. Reject source with mismatched dimensions (672x1152 vs 1152x672) at submitJob
  assert.throws(() => db.write(tx => submitJob(tx, projectId, randomUUID(), StepJob.parse({
    kind: 'step',
    step: 'sheet',
    workflow: symbolSheetWorkflow,
    operation: {
      kind: 'symbolSheet',
      sourceId: conceptId,
      dimensions: { width: 1152, height: 672 },
      outputDimensions: { width: 1152, height: 672 },
      prompt: validSheetPrompt,
      look: sampleLook,
      symbolNames: samplePlan.symbols.map(s => s.name),
      boardState: 'empty_reels',
      hasFigure: true,
    },
    count: 3,
  }), null, undefined, { wholeGame: true })));

  // 8. Reject nonexistent pieceIndex 999 in evaluateSymbolSelection
  const check999 = evaluateSymbolSelection(
    ['sym-1', 'sym-2', 'sym-3', 'sym-4', 'sym-5', 'sym-6'],
    [
      { pieceIndex: 999, symbolId: 'sym-1', usable: true },
      { pieceIndex: 999, symbolId: 'sym-2', usable: true },
      { pieceIndex: 999, symbolId: 'sym-3', usable: true },
      { pieceIndex: 999, symbolId: 'sym-4', usable: true },
      { pieceIndex: 999, symbolId: 'sym-5', usable: true },
      { pieceIndex: 999, symbolId: 'sym-6', usable: true },
    ],
    new Set([0, 1, 2, 3, 4, 5]),
  );
  assert.equal(check999.canTakeSet, false);

  // 9. MatchedFinishRecord includes limits
  const fin = computeMatchedFinish(
    { bright: 150, spread: 30, sat: 0.5, light: [1, 1, 1], side: 'left', sideBy: 0 },
    { bright: 150, spread: 30, sat: 0.5 },
  );
  assert.deepEqual(fin.limits, DEFAULT_FINISH_LIMITS);
});

void test('second-review regressions: concept source eligibility, unique 6-piece selection, independent boardOpening, retry/count guards, empty sheet, and historical prompt', async t => {
  const { artRoot, db, projectId } = setupDb(t);
  const store = artworkStore(db, artRoot);
  const validSheetPrompt = buildSymbolSheetPrompt({
    symbolNames: samplePlan.symbols.map(s => s.name),
    look: sampleLook,
    boardState: 'empty_reels',
    hasFigure: true,
  });

  // 1. Oversized 2560x1440 or non-concept workflow source is rejected by StepJob / submitJob
  const nonConceptId = randomUUID();
  const nonConceptBytes = await sharp(makeSolidRgba(1152, 672, 120, 120, 120, 255), {
    raw: { width: 1152, height: 672, channels: 4 },
  }).png().toBuffer();
  await store.publish(projectId, {
    variant: {
      id: nonConceptId, assetId: nonConceptId, sourceId: nonConceptId,
      pivot: { x: 576, y: 336 },
      crop: { source: { width: 1152, height: 672 }, output: { width: 1152, height: 672 }, region: { x: 0, y: 0, width: 1152, height: 672 } },
    },
    prompt: 'plate', provider: 'comfyui', model: 'test', workflow: { id: 'flux-plate', version: 'v6' },
    settings: {}, references: [], derivatives: [],
  }, [{ id: nonConceptId, bytes: nonConceptBytes }]);

  assert.throws(() => db.write(tx => submitJob(tx, projectId, randomUUID(), StepJob.parse({
    kind: 'step',
    step: 'sheet',
    workflow: symbolSheetWorkflow,
    operation: {
      kind: 'symbolSheet',
      sourceId: nonConceptId,
      dimensions: { width: 1152, height: 672 },
      outputDimensions: { width: 1152, height: 672 },
      prompt: validSheetPrompt,
      look: sampleLook,
      symbolNames: samplePlan.symbols.map(s => s.name),
      boardState: 'empty_reels',
      hasFigure: true,
    },
    count: 3,
  }), null, undefined, { wholeGame: true })));

  // Oversized 2560x1440 symbolSheet dimensions rejected by OperationInput/StepJob
  // Finding 3a: unknown promptVersion is rejected
  assert.throws(() => StepJob.parse({
    kind: 'step',
    step: 'sheet',
    workflow: symbolSheetWorkflow,
    operation: {
      kind: 'symbolSheet',
      sourceId: nonConceptId,
      dimensions: { width: 2560, height: 1440 },
      outputDimensions: { width: 1152, height: 672 },
      prompt: validSheetPrompt,
      look: sampleLook,
      symbolNames: samplePlan.symbols.map(s => s.name),
      boardState: 'empty_reels',
      hasFigure: true,
    },
    count: 3,
  }));

  // 2. evaluateSymbolSelection rejects 1-symbol list and rejects reusing 1 pieceIndex for all 6 symbols
  const shortCheck = evaluateSymbolSelection(['sym-1'], [{ pieceIndex: 0, symbolId: 'sym-1', usable: true }]);
  assert.equal(shortCheck.canTakeSet, false);

  const reusedCheck = evaluateSymbolSelection(
    ['sym-1', 'sym-2', 'sym-3', 'sym-4', 'sym-5', 'sym-6'],
    [
      { pieceIndex: 0, symbolId: 'sym-1', usable: true },
      { pieceIndex: 0, symbolId: 'sym-2', usable: true },
      { pieceIndex: 0, symbolId: 'sym-3', usable: true },
      { pieceIndex: 0, symbolId: 'sym-4', usable: true },
      { pieceIndex: 0, symbolId: 'sym-5', usable: true },
      { pieceIndex: 0, symbolId: 'sym-6', usable: true },
    ],
    new Set([0, 1, 2, 3, 4, 5]),
  );
  assert.equal(reusedCheck.canTakeSet, false);

  // 3. One-try concept with sheet workflow is rejected by StepJob
  // Finding 3a: unknown promptVersion is rejected
  assert.throws(() => StepJob.parse({
    kind: 'step',
    step: 'arbitrary-label',
    workflow: symbolSheetWorkflow,
    operation: {
      kind: 'concept',
      prompt: 'test',
      dimensions: { width: 1152, height: 672 },
      references: [],
    },
    count: 1,
    plan: samplePlan,
  }));

  // 4. Child retry of a completed deterministic lift is rejected by submitJob
  const conceptId = randomUUID();
  await store.publish(projectId, {
    variant: {
      id: conceptId, assetId: conceptId, sourceId: conceptId,
      pivot: { x: 576, y: 336 },
      crop: { source: { width: 1152, height: 672 }, output: { width: 1152, height: 672 }, region: { x: 0, y: 0, width: 1152, height: 672 } },
    },
    prompt: 'concept', provider: 'comfyui', model: 'test', workflow: { id: 'flux-concept', version: 'v5' },
    settings: {}, references: [], derivatives: [],
  }, [{ id: conceptId, bytes: nonConceptBytes }]);

  const liftOp = {
    kind: 'enlargeBoard' as const,
    sourceId: conceptId,
    dimensions: { width: 1152, height: 672 },
    region: { x: 312, y: 166, width: 528, height: 328 },
    outputDimensions: { width: 2112, height: 1312 },
    grid: { columns: 5, rows: 3 },
  };
  const liftJob = db.write(tx => submitJob(tx, projectId, randomUUID(), StepJob.parse({
    kind: 'step',
    step: 'lift-board',
    workflow: enlargeBoardWorkflow,
    operation: liftOp,
    count: 1,
    plan: samplePlan,
  }), null, undefined, { wholeGame: true }));
  db.write(tx => {
    tx.run(`UPDATE worker_jobs SET job = json_set(job, '$.state', 'completed') WHERE id = ?`, liftJob.id);
  });
  assert.throws(() => db.write(tx => submitJob(tx, projectId, randomUUID(), StepJob.parse({
    kind: 'step',
    step: 'lift-board',
    firstJobId: liftJob.id,
    workflow: enlargeBoardWorkflow,
    operation: liftOp,
    count: 1,
    plan: samplePlan,
  }), null, undefined, { wholeGame: true })));

  // 5. Fully transparent (0-piece) sheet PNG fails the try instead of succeeding with 0 pieces
  const emptyPng = await sharp(makeSolidRgba(1152, 672, 0, 0, 0, 0), {
    raw: { width: 1152, height: 672, channels: 4 },
  }).png().toBuffer();
  const emptySheetEndpoint = await startComfyDouble(t, { outputSize: { width: 1152, height: 672 } });
  const worker = creativeWorker(db, artRoot, { wholeGame: true });
  const ops = worker.provider(emptySheetEndpoint);
  const fakeEmptyOps = {
    ...ops,
    async run(input: OperationInput, signal: AbortSignal) {
      const res = await ops.run(input, signal);
      return {
        ...res,
        rgba: makeSolidRgba(1152, 672, 0, 0, 0, 0),
        layer: res.layer ? { ...res.layer, original: new Uint8Array(emptyPng) } : undefined,
      };
    },
  };
  const emptySheetJob = db.write(tx => submitJob(tx, projectId, randomUUID(), StepJob.parse({
    kind: 'step',
    step: 'sheet',
    workflow: symbolSheetWorkflow,
    operation: {
      kind: 'symbolSheet',
      sourceId: conceptId,
      dimensions: { width: 1152, height: 672 },
      outputDimensions: { width: 1152, height: 672 },
      prompt: validSheetPrompt,
      look: sampleLook,
      symbolNames: samplePlan.symbols.map(s => s.name),
      boardState: 'empty_reels',
      hasFigure: true,
    },
    count: 3,
    plan: samplePlan,
  }), null, undefined, { wholeGame: true }));
  await runTurn(db, fakeEmptyOps, worker.handler);
  await runTurn(db, fakeEmptyOps, worker.handler);
  await runTurn(db, fakeEmptyOps, worker.handler);
  const emptySheetRow = db.read(tx => tx.get('SELECT result FROM job_results WHERE project = ? AND job = ?', projectId, emptySheetJob.id));
  const emptySheetRes = JobResult.parse(JSON.parse(String(emptySheetRow!.result)));
  assert.equal(emptySheetRes.kind, 'tries');
  assert.equal(emptySheetRes.tries[0]?.status, 'failed');

  // 6. Historical promptVersion != 'v1' still parses in StepJob (stored records), while OperationInput (executable) rejects it
  const historicalOp = {
    kind: 'symbolSheet' as const,
    sourceId: conceptId,
    dimensions: { width: 1152, height: 672 },
    outputDimensions: { width: 1152, height: 672 },
    promptVersion: 'v0-historical' as const,
    prompt: 'Earlier historical wording from v0',
    look: sampleLook,
    symbolNames: samplePlan.symbols.map(s => s.name),
    boardState: 'empty_reels' as const,
    hasFigure: true,
  };
  assert.equal(StepJob.safeParse({
    kind: 'step',
    step: 'sheet-historical',
    workflow: symbolSheetWorkflow,
    operation: historicalOp,
    count: 3,
    plan: samplePlan,
  }).success, true);
  assert.equal(OperationInput.safeParse({
    requestId: randomUUID(),
    workflow: symbolSheetWorkflow,
    operation: historicalOp,
  }).success, false);

  // 7. referenceRegion crop does not change boardOpening fitting or matched finish
  const sheetJobA = db.write(tx => submitJob(tx, projectId, randomUUID(), StepJob.parse({
    kind: 'step',
    step: 'sheet-ref-a',
    workflow: symbolSheetWorkflow,
    operation: {
      kind: 'symbolSheet',
      sourceId: conceptId,
      dimensions: { width: 1152, height: 672 },
      referenceRegion: { x: 0, y: 0, width: 860, height: 510 },
      boardOpening: { x: 312, y: 166, width: 528, height: 328 },
      outputDimensions: { width: 1152, height: 672 },
      prompt: buildSymbolSheetPrompt({
        symbolNames: samplePlan.symbols.map(s => s.name),
        look: sampleLook,
        boardState: 'with_symbols',
        hasFigure: true,
      }),
      look: sampleLook,
      symbolNames: samplePlan.symbols.map(s => s.name),
      boardState: 'with_symbols',
      hasFigure: true,
    },
    count: 3,
    plan: samplePlan,
  }), null, undefined, { wholeGame: true }));
  const sheetJobB = db.write(tx => submitJob(tx, projectId, randomUUID(), StepJob.parse({
    kind: 'step',
    step: 'sheet-ref-b',
    workflow: symbolSheetWorkflow,
    operation: {
      kind: 'symbolSheet',
      sourceId: conceptId,
      dimensions: { width: 1152, height: 672 },
      boardOpening: { x: 312, y: 166, width: 528, height: 328 },
      outputDimensions: { width: 1152, height: 672 },
      prompt: buildSymbolSheetPrompt({
        symbolNames: samplePlan.symbols.map(s => s.name),
        look: sampleLook,
        boardState: 'with_symbols',
        hasFigure: true,
      }),
      look: sampleLook,
      symbolNames: samplePlan.symbols.map(s => s.name),
      boardState: 'with_symbols',
      hasFigure: true,
    },
    count: 3,
    plan: samplePlan,
  }), null, undefined, { wholeGame: true }));

  const pieceSheetRgba = makeSolidRgba(1152, 672, 0, 0, 0, 0);
  fillRect(pieceSheetRgba, 1152, 100, 100, 220, 220, [200, 100, 50, 255]);
  const pieceSheetPng = await sharp(pieceSheetRgba, { raw: { width: 1152, height: 672, channels: 4 } }).png().toBuffer();
  const fakeSheetOps = {
    ...ops,
    async run(input: OperationInput, signal: AbortSignal) {
      const res = await ops.run(input, signal);
      return {
        ...res,
        rgba: pieceSheetRgba,
        layer: res.layer ? { ...res.layer, original: new Uint8Array(pieceSheetPng) } : undefined,
      };
    },
  };
  await runTurn(db, fakeSheetOps, worker.handler);
  await runTurn(db, fakeSheetOps, worker.handler);
  const resA = JobResult.parse(JSON.parse(String(db.read(tx => tx.get('SELECT result FROM job_results WHERE project = ? AND job = ?', projectId, sheetJobA.id))!.result)));
  const resB = JobResult.parse(JSON.parse(String(db.read(tx => tx.get('SELECT result FROM job_results WHERE project = ? AND job = ?', projectId, sheetJobB.id))!.result)));
  const SheetSettingsSchema = z.object({
    finishPlan: z.unknown(),
    pieces: z.array(z.object({ finishedId: z.string() })),
  });
  assert.equal(resA.kind, 'tries');
  assert.equal(resB.kind, 'tries');
  const tryA = resA.tries[0];
  const tryB = resB.tries[0];
  assert.equal(tryA?.status, 'ready');
  assert.equal(tryB?.status, 'ready');
  const artA = SheetSettingsSchema.parse(db.read(tx => getArtwork(tx, projectId, tryA.variantId)).settings);
  const artB = SheetSettingsSchema.parse(db.read(tx => getArtwork(tx, projectId, tryB.variantId)).settings);
  assert.deepEqual(artA.finishPlan, artB.finishPlan);
  const finImgA = await store.read(projectId, artA.pieces[0]!.finishedId);
  const finImgB = await store.read(projectId, artB.pieces[0]!.finishedId);
  assert.equal(finImgA.width, finImgB.width);
  assert.equal(finImgA.height, finImgB.height);
});

void test('third-review regressions: shared-boundary pick validation, promptVersion/guided-concept binding, retry look/version, empty concept, failed-lift artifacts, crop overlap, and ultrasharp node diagnostic', async t => {
  const { db, artRoot, projectId } = setupDb(t);
  const store = artworkStore(db, artRoot);
  const endpoint = await startComfyDouble(t, { outputSize: { width: 1152, height: 672 } });
  const worker = creativeWorker(db, artRoot, { wholeGame: true });
  const ops = worker.provider(endpoint);
  const { localConceptWorkflowDefault } = await import('../../../libs/scenaria/provider/index.ts');
  const { validateResult } = await import('../hosted/links.ts');
  const { pickStepTry } = await import('../../../libs/scenaria/tries/steps.ts');
  const { missingNames } = await import('../../../libs/scenaria/splits/models.ts');

  // Extra model diagnostic: missing nodes for ultrasharp-board must name 4x-UltraSharp, not Kontext
  const missingNodeNames = missingNames(enlargeBoardWorkflow, []);
  assert.ok(missingNodeNames.some(n => n.includes('4x-UltraSharp')), `Expected 4x-UltraSharp in ${missingNodeNames.join(', ')}`);

  // Publish a valid concept source
  const conceptId = randomUUID();
  const conceptBytes = await sharp(makeSolidRgba(1152, 672, 120, 140, 160, 255), {
    raw: { width: 1152, height: 672, channels: 4 },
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
  // Finding 3a: unknown promptVersion is rejected
  assert.throws(() => StepJob.parse({
    kind: 'step',
    step: 'sheet-bogus',
    workflow: symbolSheetWorkflow,
    operation: {
      kind: 'symbolSheet',
      sourceId: conceptId,
      dimensions: { width: 1152, height: 672 },
      outputDimensions: { width: 1152, height: 672 },
      promptVersion: 'bogus',
      prompt: 'unrelated text',
      look: sampleLook,
      symbolNames: samplePlan.symbols.map(s => s.name),
      boardState: 'empty_reels',
      hasFigure: true,
    },
    count: 3,
    plan: samplePlan,
  }));

  // Extra crop detail: referenceRegion completely outside boardOpening is rejected
  // Finding 3a: unknown promptVersion is rejected
  assert.throws(() => StepJob.parse({
    kind: 'step',
    step: 'sheet-outside-crop',
    workflow: symbolSheetWorkflow,
    operation: {
      kind: 'symbolSheet',
      sourceId: conceptId,
      dimensions: { width: 1152, height: 672 },
      referenceRegion: { x: 0, y: 0, width: 100, height: 100 },
      boardOpening: { x: 312, y: 166, width: 528, height: 328 },
      outputDimensions: { width: 1152, height: 672 },
      prompt: buildSymbolSheetPrompt({
        symbolNames: samplePlan.symbols.map(s => s.name),
        look: sampleLook,
        boardState: 'with_symbols',
        hasFigure: true,
      }),
      look: sampleLook,
      symbolNames: samplePlan.symbols.map(s => s.name),
      boardState: 'with_symbols',
      hasFigure: true,
    },
    count: 3,
    plan: samplePlan,
  }));

  // Finding 3b: symbol-concept rejects unguided v1 workflow or arbitrary prompt
  assert.throws(() => db.write(tx => submitJob(tx, projectId, randomUUID(), StepJob.parse({
    kind: 'step',
    step: 'symbol-concept',
    workflow: { id: 'flux-concept', version: 'v1' },
    operation: {
      kind: 'concept',
      prompt: 'arbitrary prompt',
      dimensions: { width: 1152, height: 672 },
      references: [],
    },
    count: 3,
    plan: samplePlan,
    look: sampleLook,
    settingsVersion: SYMBOL_SETTINGS_VERSION,
  }), null, undefined, { wholeGame: true })));

  // Finding 4: symbol-concept retry preserves look & settingsVersion
  const conceptJob = db.write(tx => submitJob(tx, projectId, randomUUID(), StepJob.parse({
    kind: 'step',
    step: 'symbol-concept',
    workflow: localConceptWorkflowDefault,
    operation: {
      kind: 'concept',
      prompt: buildSymbolConceptInstructions(samplePlan, sampleLook),
      dimensions: { width: 1152, height: 672 },
      references: [],
    },
    count: 3,
    plan: samplePlan,
    look: sampleLook,
    settingsVersion: SYMBOL_SETTINGS_VERSION,
  }), null, undefined, { wholeGame: true }));
  await runTurn(db, ops, worker.handler);
  await runTurn(db, ops, worker.handler);
  await runTurn(db, ops, worker.handler);
  const moreConcept = db.write(tx => requestMoreTries(tx, projectId, conceptJob.id, { requestId: randomUUID() }, { wholeGame: true }));
  const { getJob } = await import('../../../libs/scenaria/queue/index.ts');
  const morePayload = StepJob.parse(db.read(tx => getJob(tx, projectId, moreConcept.id))!.payload);
  assert.deepEqual(morePayload.look, sampleLook);
  assert.equal(morePayload.settingsVersion, SYMBOL_SETTINGS_VERSION);
  await runTurn(db, ops, worker.handler);
  const moreConceptRow = db.read(tx => tx.get('SELECT result FROM job_results WHERE project = ? AND job = ?', projectId, moreConcept.id));
  const moreConceptRes = JobResult.parse(JSON.parse(String(moreConceptRow!.result)));
  assert.equal(moreConceptRes.kind, 'tries');
  const firstMoreTry = moreConceptRes.tries[0];
  assert.equal(firstMoreTry?.status, 'ready');
  const moreArt = db.read(tx => getArtwork(tx, projectId, firstMoreTry.variantId));
  assert.deepEqual((moreArt.settings as Record<string, unknown>).look, sampleLook);
  assert.equal((moreArt.settings as Record<string, unknown>).settingsVersion, SYMBOL_SETTINGS_VERSION);

  // Finding 5: fully transparent concept PNG is rejected before publication
  const transparentConceptJob = db.write(tx => submitJob(tx, projectId, randomUUID(), StepJob.parse({
    kind: 'step',
    step: 'symbol-concept',
    workflow: localConceptWorkflowDefault,
    operation: {
      kind: 'concept',
      prompt: buildSymbolConceptInstructions(samplePlan, sampleLook),
      dimensions: { width: 1152, height: 672 },
      references: [],
    },
    count: 3,
    plan: samplePlan,
    look: sampleLook,
    settingsVersion: SYMBOL_SETTINGS_VERSION,
  }), null, undefined, { wholeGame: true }));
  const transparentRgba = makeSolidRgba(1152, 672, 0, 0, 0, 0);
  const transparentPng = await sharp(transparentRgba, { raw: { width: 1152, height: 672, channels: 4 } }).png().toBuffer();
  await runTurn(db, {
    ...ops,
    async run(input, signal) {
      const res = await ops.run(input, signal);
      return { ...res, rgba: transparentRgba, png: new Uint8Array(transparentPng) };
    },
  }, worker.handler, { jobId: transparentConceptJob.id });
  const transparentRes = JobResult.parse(JSON.parse(String(db.read(tx => tx.get('SELECT result FROM job_results WHERE project = ? AND job = ?', projectId, transparentConceptJob.id))!.result)));
  assert.equal(transparentRes.kind, 'tries');
  assert.equal(transparentRes.tries[0]?.status, 'failed');

  // Finding 1: invalid six-piece picks fail at shared pickStepTry / publishResult boundary
  const sheetJob = db.write(tx => submitJob(tx, projectId, randomUUID(), StepJob.parse({
    kind: 'step',
    step: 'sheet-pick-guard',
    workflow: symbolSheetWorkflow,
    operation: {
      kind: 'symbolSheet',
      sourceId: conceptId,
      dimensions: { width: 1152, height: 672 },
      outputDimensions: { width: 1152, height: 672 },
      prompt: buildSymbolSheetPrompt({
        symbolNames: samplePlan.symbols.map(s => s.name),
        look: sampleLook,
        boardState: 'empty_reels',
        hasFigure: true,
      }),
      look: sampleLook,
      symbolNames: samplePlan.symbols.map(s => s.name),
      boardState: 'empty_reels',
      hasFigure: true,
    },
    count: 3,
    plan: samplePlan,
  }), null, undefined, { wholeGame: true }));
  const sixPieceRgba = makeSolidRgba(1152, 672, 0, 0, 0, 0);
  for (let i = 0; i < 6; i++) {
    const col = i % 3;
    const row = Math.floor(i / 3);
    fillRect(sixPieceRgba, 1152, 80 + col * 360, 60 + row * 300, 160, 160, [200, 100 + i * 20, 60, 255]);
  }
  const sixPiecePng = await sharp(sixPieceRgba, { raw: { width: 1152, height: 672, channels: 4 } }).png().toBuffer();
  await runTurn(db, {
    ...ops,
    async run(input, signal) {
      const res = await ops.run(input, signal);
      return { ...res, rgba: sixPieceRgba, layer: res.layer ? { ...res.layer, original: new Uint8Array(sixPiecePng) } : undefined };
    },
  }, worker.handler, { jobId: sheetJob.id });
  const sheetRes = JobResult.parse(JSON.parse(String(db.read(tx => tx.get('SELECT result FROM job_results WHERE project = ? AND job = ?', projectId, sheetJob.id))!.result)));
  assert.equal(sheetRes.kind, 'tries');
  assert.equal(sheetRes.tries[0]?.status, 'ready');
  const readyVarId = sheetRes.tries[0].variantId;
  const readyArt = db.read(tx => getArtwork(tx, projectId, readyVarId));
  const readyPieces = z.object({
    pieces: z.array(z.object({ index: z.number(), finishedId: z.string(), shadowId: z.string() })),
  }).parse(readyArt.settings).pieces;
  await runTurn(db, ops, worker.handler, { jobId: sheetJob.id });
  await runTurn(db, ops, worker.handler, { jobId: sheetJob.id });

  // Reject pick with missing symbols / nonexistent piece 999 / reused piece
  assert.throws(() => db.write(tx => pickStepTry(tx, projectId, sheetJob.id, {
    requestId: randomUUID(),
    choice: { kind: 'try', jobId: sheetJob.id, variantId: readyVarId },
    replaces: null,
  }, { wholeGame: true })));
  assert.throws(() => db.write(tx => pickStepTry(tx, projectId, sheetJob.id, {
    requestId: randomUUID(),
    choice: {
      kind: 'try',
      jobId: sheetJob.id,
      variantId: readyVarId,
      symbols: Object.fromEntries(samplePlan.symbols.map(s => [s.id, {
        jobId: sheetJob.id,
        variantId: readyVarId,
        pieceIndex: 999,
        finishedId: readyPieces[0]!.finishedId,
        shadowId: readyPieces[0]!.shadowId,
      }])),
    },
    replaces: null,
  }, { wholeGame: true })));
  assert.throws(() => db.write(tx => pickStepTry(tx, projectId, sheetJob.id, {
    requestId: randomUUID(),
    choice: {
      kind: 'try',
      jobId: sheetJob.id,
      variantId: readyVarId,
      symbols: Object.fromEntries(samplePlan.symbols.map(s => [s.id, {
        jobId: sheetJob.id,
        variantId: readyVarId,
        pieceIndex: readyPieces[0]!.index,
        finishedId: readyPieces[0]!.finishedId,
        shadowId: readyPieces[0]!.shadowId,
      }])),
    },
    replaces: null,
  }, { wholeGame: true })));

  // Valid 6-piece pick passes and survives validateJournal
  db.write(tx => pickStepTry(tx, projectId, sheetJob.id, {
    requestId: randomUUID(),
    choice: {
      kind: 'try',
      jobId: sheetJob.id,
      variantId: readyVarId,
      symbols: Object.fromEntries(samplePlan.symbols.map((s, i) => [s.id, {
        jobId: sheetJob.id,
        variantId: readyVarId,
        pieceIndex: readyPieces[i]!.index,
        finishedId: readyPieces[i]!.finishedId,
        shadowId: readyPieces[i]!.shadowId,
      }])),
    },
    replaces: null,
  }, { wholeGame: true }));
  const pickedResult = JobResult.parse(JSON.parse(String(db.read(tx => tx.get('SELECT result FROM job_results WHERE project = ? AND job = ?', projectId, sheetJob.id))!.result)));
  const sheetDbJob = db.read(tx => getJob(tx, projectId, sheetJob.id))!;
  db.read(tx => validateResult(tx, projectId, pickedResult, new Map(), sheetDbJob));

  // Finding 6: 5-usable-place lift preserves enlarged board, cutout, and surviving pieces on failed try
  const liftJob = db.write(tx => submitJob(tx, projectId, randomUUID(), StepJob.parse({
    kind: 'step',
    step: 'lift-five-usable',
    workflow: enlargeBoardWorkflow,
    operation: {
      kind: 'enlargeBoard',
      sourceId: conceptId,
      dimensions: { width: 1152, height: 672 },
      region: { x: 312, y: 166, width: 528, height: 328 },
      outputDimensions: { width: 2112, height: 1312 },
      grid: { columns: 5, rows: 3 },
      finishMode: 'matched',
    },
    count: 1,
    plan: samplePlan,
  }), null, undefined, { wholeGame: true }));
  const fivePlaceRgba = makeSolidRgba(2112, 1312, 0, 0, 0, 0);
  const cw = Math.floor(2112 / 5);
  for (let p = 0; p < 5; p++) {
    fillRect(fivePlaceRgba, 2112, p * cw + 60, 60, 120, 120, [210, 120, 70, 255]);
  }
  const fivePlacePng = await sharp(fivePlaceRgba, { raw: { width: 2112, height: 1312, channels: 4 } }).png().toBuffer();
  const liftEndpoint = await startComfyDouble(t, { outputSize: { width: 2112, height: 1312 } });
  const liftOps = worker.provider(liftEndpoint);
  await runTurn(db, {
    ...liftOps,
    async run(input, signal) {
      const res = await liftOps.run(input, signal);
      return {
        ...res,
        rgba: fivePlaceRgba,
        layer: res.layer ? { ...res.layer, original: new Uint8Array(fivePlacePng), unmasked: new Uint8Array(fivePlacePng) } : undefined,
      };
    },
  }, worker.handler, { jobId: liftJob.id });
  const liftRes = JobResult.parse(JSON.parse(String(db.read(tx => tx.get('SELECT result FROM job_results WHERE project = ? AND job = ?', projectId, liftJob.id))!.result)));
  assert.equal(liftRes.kind, 'tries');
  assert.equal(liftRes.tries[0]?.status, 'failed');
  assert.ok(liftRes.tries[0].variantId, `failed lift should preserve variantId: ${JSON.stringify(liftRes.tries[0])}`);
  const failedLiftArt = db.read(tx => getArtwork(tx, projectId, liftRes.tries[0]!.variantId!));
  const failedSettings = failedLiftArt.settings as { unmaskedId?: string; pieces?: unknown[]; places?: unknown[] };
  assert.ok(failedSettings.unmaskedId);
  assert.equal(failedSettings.pieces?.length, 5);
  assert.equal(failedSettings.places?.length, 15);
  const liftDbJob = db.read(tx => getJob(tx, projectId, liftJob.id))!;
  db.read(tx => validateResult(tx, projectId, liftRes, new Map(), liftDbJob));
});

void test('fourth-review regressions: 6-distinct plan binding, cross-cell bands, concept instructions, partial crop, and failed-lift lineage', async t => {
  const { db, artRoot, projectId } = setupDb(t);
  const store = artworkStore(db, artRoot);
  const { localConceptWorkflowDefault } = await import('../../../libs/scenaria/provider/index.ts');
  const { validateResult } = await import('../hosted/links.ts');
  const { publishResult } = await import('../../../libs/scenaria/jobs/index.ts');
  const { getJob } = await import('../../../libs/scenaria/queue/index.ts');

  const conceptId = randomUUID();
  const conceptBytes = await sharp(makeSolidRgba(1152, 672, 120, 140, 160, 255), {
    raw: { width: 1152, height: 672, channels: 4 },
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

  // Finding 2: planless lift, 1-ID conceptSymbols lift, duplicate-name 6-ID plan, mismatched sheet names, mismatched lift grid all rejected
  assert.throws(() => StepJob.parse({
    kind: 'step',
    step: 'lift-planless',
    workflow: enlargeBoardWorkflow,
    operation: {
      kind: 'enlargeBoard',
      sourceId: conceptId,
      dimensions: { width: 1152, height: 672 },
      region: { x: 312, y: 166, width: 528, height: 328 },
      outputDimensions: { width: 2112, height: 1312 },
      grid: { columns: 5, rows: 3 },
    },
    count: 1,
  }));
  assert.throws(() => StepJob.parse({
    kind: 'step',
    step: 'lift-one-id',
    workflow: enlargeBoardWorkflow,
    operation: {
      kind: 'enlargeBoard',
      sourceId: conceptId,
      dimensions: { width: 1152, height: 672 },
      region: { x: 312, y: 166, width: 528, height: 328 },
      outputDimensions: { width: 2112, height: 1312 },
      grid: { columns: 5, rows: 3 },
    },
    count: 1,
    plan: { ...samplePlan, conceptSymbols: ['sym-1'] },
  }));
  const dupNamePlan = {
    ...samplePlan,
    symbols: samplePlan.symbols.map(s => ({ id: s.id, name: 'Same Red Gem' })),
  };
  assert.throws(() => StepJob.parse({
    kind: 'step',
    step: 'lift-dup-names',
    workflow: enlargeBoardWorkflow,
    operation: {
      kind: 'enlargeBoard',
      sourceId: conceptId,
      dimensions: { width: 1152, height: 672 },
      region: { x: 312, y: 166, width: 528, height: 328 },
      outputDimensions: { width: 2112, height: 1312 },
      grid: { columns: 5, rows: 3 },
    },
    count: 1,
    plan: dupNamePlan,
  }));
  assert.throws(() => StepJob.parse({
    kind: 'step',
    step: 'lift-wrong-grid',
    workflow: enlargeBoardWorkflow,
    operation: {
      kind: 'enlargeBoard',
      sourceId: conceptId,
      dimensions: { width: 1152, height: 672 },
      region: { x: 312, y: 166, width: 528, height: 328 },
      outputDimensions: { width: 2112, height: 1312 },
      grid: { columns: 4, rows: 3 },
    },
    count: 1,
    plan: samplePlan,
  }));
  const badNames = ['A', 'B', 'C', 'D', 'E', 'F'];
  assert.throws(() => StepJob.parse({
    kind: 'step',
    step: 'sheet-wrong-names',
    workflow: symbolSheetWorkflow,
    operation: {
      kind: 'symbolSheet',
      sourceId: conceptId,
      dimensions: { width: 1152, height: 672 },
      outputDimensions: { width: 1152, height: 672 },
      prompt: buildSymbolSheetPrompt({
        symbolNames: badNames,
        look: sampleLook,
        boardState: 'empty_reels',
        hasFigure: true,
      }),
      look: sampleLook,
      symbolNames: badNames,
      boardState: 'empty_reels',
      hasFigure: true,
    },
    count: 3,
    plan: samplePlan,
  }));

  // Finding 3: 3 opaque horizontal bands spanning all 5 columns on 500x300 board are not 15 usable pieces
  const bandRgba = makeSolidRgba(500, 300, 0, 0, 0, 0);
  for (let row = 0; row < 3; row++) {
    fillRect(bandRgba, 500, 10, row * 100 + 25, 480, 50, [220, 140, 60, 255]);
  }
  const bandExtraction = extractBoardPlaces(bandRgba, { width: 500, height: 300 }, { columns: 5, rows: 3 });
  assert.equal(bandExtraction.usableCount, 0);
  assert.equal(bandExtraction.canLift, false);

  // Finding 4: symbol-concept rejects operation.instructions; symbolSheet rejects 2x2 partial-overlap crop
  assert.throws(() => db.write(tx => submitJob(tx, projectId, randomUUID(), StepJob.parse({
    kind: 'step',
    step: 'symbol-concept',
    workflow: localConceptWorkflowDefault,
    operation: {
      kind: 'concept',
      prompt: buildSymbolConceptInstructions(samplePlan, sampleLook),
      instructions: 'No symbols. Empty reels.',
      dimensions: { width: 1152, height: 672 },
      references: [],
    },
    count: 3,
    plan: samplePlan,
    look: sampleLook,
    settingsVersion: SYMBOL_SETTINGS_VERSION,
  }), null, undefined, { wholeGame: true })));

  assert.throws(() => StepJob.parse({
    kind: 'step',
    step: 'sheet-partial-crop',
    workflow: symbolSheetWorkflow,
    operation: {
      kind: 'symbolSheet',
      sourceId: conceptId,
      dimensions: { width: 1152, height: 672 },
      referenceRegion: { x: 311, y: 165, width: 2, height: 2 },
      boardOpening: { x: 312, y: 166, width: 528, height: 328 },
      outputDimensions: { width: 1152, height: 672 },
      prompt: buildSymbolSheetPrompt({
        symbolNames: samplePlan.symbols.map(s => s.name),
        look: sampleLook,
        boardState: 'with_symbols',
        hasFigure: true,
      }),
      look: sampleLook,
      symbolNames: samplePlan.symbols.map(s => s.name),
      boardState: 'with_symbols',
      hasFigure: true,
    },
    count: 3,
    plan: samplePlan,
  }));

  // Finding 5: failed lift try with variantId pointing to original concept is rejected by publishResult & validateResult
  const liftJob = db.write(tx => submitJob(tx, projectId, randomUUID(), StepJob.parse({
    kind: 'step',
    step: 'lift-bad-lineage',
    workflow: enlargeBoardWorkflow,
    operation: {
      kind: 'enlargeBoard',
      sourceId: conceptId,
      dimensions: { width: 1152, height: 672 },
      region: { x: 312, y: 166, width: 528, height: 328 },
      outputDimensions: { width: 2112, height: 1312 },
      grid: { columns: 5, rows: 3 },
    },
    count: 1,
    plan: samplePlan,
  }), null, undefined, { wholeGame: true }));
  const badResult: JobResult = {
    kind: 'tries',
    step: 'lift-bad-lineage',
    firstJobId: liftJob.id,
    tries: [{
      index: 1,
      status: 'failed',
      seed: 1,
      reason: 'bad lineage',
      variantId: conceptId,
    }],
  };
  assert.throws(() => db.write(tx => publishResult(tx, projectId, liftJob.id, badResult)));
  const liftDbJob = db.read(tx => getJob(tx, projectId, liftJob.id))!;
  assert.throws(() => db.read(tx => validateResult(tx, projectId, badResult, new Map(), liftDbJob)));
});

void test('fifth-review regressions: offset crop containment, omitted boardOpening, and v2 settings change preserving historical v1', async t => {
  const { db, artRoot, projectId } = setupDb(t);
  const store = artworkStore(db, artRoot);
  const { localConceptWorkflowDefault } = await import('../../../libs/scenaria/provider/index.ts');

  const conceptId = randomUUID();
  const conceptBytes = await sharp(makeSolidRgba(1152, 672, 120, 140, 160, 255), {
    raw: { width: 1152, height: 672, channels: 4 },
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

  const validSheetPrompt = buildSymbolSheetPrompt({
    symbolNames: samplePlan.symbols.map(s => s.name),
    look: sampleLook,
    boardState: 'with_symbols',
    hasFigure: true,
  });

  // Finding 3: offset crop containment (200,80,800,500 contains 312,166,528,328 -> valid; 300,178,850,494 excludes top 12px -> invalid)
  const validCrop = StepJob.safeParse({
    kind: 'step',
    step: 'sheet-valid-offset-crop',
    workflow: symbolSheetWorkflow,
    operation: {
      kind: 'symbolSheet',
      sourceId: conceptId,
      dimensions: { width: 1152, height: 672 },
      referenceRegion: { x: 200, y: 80, width: 800, height: 500 },
      boardOpening: { x: 312, y: 166, width: 528, height: 328 },
      outputDimensions: { width: 1152, height: 672 },
      prompt: validSheetPrompt,
      look: sampleLook,
      symbolNames: samplePlan.symbols.map(s => s.name),
      boardState: 'with_symbols',
      hasFigure: true,
    },
    count: 3,
    plan: samplePlan,
  });
  assert.equal(validCrop.success, true);

  const invalidTopEdgeCrop = StepJob.safeParse({
    kind: 'step',
    step: 'sheet-invalid-top-crop',
    workflow: symbolSheetWorkflow,
    operation: {
      kind: 'symbolSheet',
      sourceId: conceptId,
      dimensions: { width: 1152, height: 672 },
      referenceRegion: { x: 300, y: 178, width: 850, height: 494 },
      boardOpening: { x: 312, y: 166, width: 528, height: 328 },
      outputDimensions: { width: 1152, height: 672 },
      prompt: validSheetPrompt,
      look: sampleLook,
      symbolNames: samplePlan.symbols.map(s => s.name),
      boardState: 'with_symbols',
      hasFigure: true,
    },
    count: 3,
    plan: samplePlan,
  });
  assert.equal(invalidTopEdgeCrop.success, false);

  // Finding 3b: omitted boardOpening validates against effective default opening (312,166,528,328)
  const omittedOpeningInvalid = StepJob.safeParse({
    kind: 'step',
    step: 'sheet-omitted-opening-bad',
    workflow: symbolSheetWorkflow,
    operation: {
      kind: 'symbolSheet',
      sourceId: conceptId,
      dimensions: { width: 1152, height: 672 },
      referenceRegion: { x: 300, y: 178, width: 850, height: 494 },
      outputDimensions: { width: 1152, height: 672 },
      prompt: validSheetPrompt,
      look: sampleLook,
      symbolNames: samplePlan.symbols.map(s => s.name),
      boardState: 'with_symbols',
      hasFigure: true,
    },
    count: 3,
    plan: samplePlan,
  });
  assert.equal(omittedOpeningInvalid.success, false);

  const omittedOpeningValid = StepJob.safeParse({
    kind: 'step',
    step: 'sheet-omitted-opening-good',
    workflow: symbolSheetWorkflow,
    operation: {
      kind: 'symbolSheet',
      sourceId: conceptId,
      dimensions: { width: 1152, height: 672 },
      referenceRegion: { x: 200, y: 80, width: 800, height: 500 },
      outputDimensions: { width: 1152, height: 672 },
      prompt: validSheetPrompt,
      look: sampleLook,
      symbolNames: samplePlan.symbols.map(s => s.name),
      boardState: 'with_symbols',
      hasFigure: true,
    },
    count: 3,
    plan: samplePlan,
  });
  assert.equal(omittedOpeningValid.success, true);

  // Finding 4: executable paths strictly enforce canonical current version & prompt equality, rejecting v2/v999/arbitrary text today,
  // while createSymbolSettings simulates a real version+wording change and stored v1 remains readable
  const { createSymbolSettings, validExecutableSymbolSheet } = await import('../../../libs/scenaria/symbols/index.ts');

  const currentJob = db.write(tx => submitJob(tx, projectId, randomUUID(), StepJob.parse({
    kind: 'step',
    step: 'sheet-current',
    workflow: symbolSheetWorkflow,
    operation: {
      kind: 'symbolSheet',
      sourceId: conceptId,
      dimensions: { width: 1152, height: 672 },
      outputDimensions: { width: 1152, height: 672 },
      promptVersion: SYMBOL_SETTINGS_VERSION,
      prompt: validSheetPrompt,
      look: sampleLook,
      symbolNames: samplePlan.symbols.map(s => s.name),
      boardState: 'with_symbols',
      hasFigure: true,
    },
    count: 3,
    plan: samplePlan,
  }), null, undefined, { wholeGame: true }));
  assert.ok(currentJob.id);

  // Stored historical v1 job remains readable
  const historicalV1JobId = randomUUID();
  const historicalV1Payload = StepJob.parse({
    kind: 'step',
    step: 'sheet-v1-historical',
    workflow: symbolSheetWorkflow,
    operation: {
      kind: 'symbolSheet',
      sourceId: conceptId,
      dimensions: { width: 1152, height: 672 },
      outputDimensions: { width: 1152, height: 672 },
      promptVersion: 'v1',
      prompt: validSheetPrompt,
      look: sampleLook,
      symbolNames: samplePlan.symbols.map(s => s.name),
      boardState: 'with_symbols',
      hasFigure: true,
    },
    count: 3,
    plan: samplePlan,
  });
  db.write(tx => tx.run(
    `INSERT INTO worker_jobs(job, turn)
     VALUES (?, (SELECT COALESCE(MAX(turn), 0) + 1 FROM worker_jobs))`,
    JSON.stringify({
      id: historicalV1JobId,
      projectId,
      requestId: randomUUID(),
      payload: historicalV1Payload,
      state: 'queued',
      progress: 0,
      checkpoint: null,
      attempt: 1,
      claim: null,
      reservedUntil: 0,
      pauseRequested: false,
      retries: 0,
      stepRetries: 0,
      probes: 0,
      readyAt: 0,
    }),
  ));

  // Unsupported numeric versions (v1, v3, v999) and arbitrary text are rejected by OperationInput and submitJob today
  for (const badVersion of ['v1', 'v3', 'v999', 'bogus', 'v0-historical']) {
    const badOp = {
      kind: 'symbolSheet' as const,
      sourceId: conceptId,
      dimensions: { width: 1152, height: 672 },
      outputDimensions: { width: 1152, height: 672 },
      promptVersion: badVersion,
      prompt: 'unrelated text',
      look: sampleLook,
      symbolNames: samplePlan.symbols.map(s => s.name),
      boardState: 'with_symbols' as const,
      hasFigure: true,
    };
    assert.equal(OperationInput.safeParse({
      requestId: randomUUID(),
      workflow: symbolSheetWorkflow,
      operation: badOp,
    }).success, false, `OperationInput should reject promptVersion=${badVersion}`);
    assert.throws(() => db.write(tx => submitJob(tx, projectId, randomUUID(), StepJob.parse({
      kind: 'step',
      step: `sheet-bad-${badVersion}`,
      workflow: symbolSheetWorkflow,
      operation: badOp,
      count: 3,
      plan: samplePlan,
    }), null, undefined, { wholeGame: true })));
  }

  // Also reject 'unrelated text' at current v1
  assert.equal(OperationInput.safeParse({
    requestId: randomUUID(),
    workflow: symbolSheetWorkflow,
    operation: {
      kind: 'symbolSheet',
      sourceId: conceptId,
      dimensions: { width: 1152, height: 672 },
      outputDimensions: { width: 1152, height: 672 },
      promptVersion: SYMBOL_SETTINGS_VERSION,
      prompt: 'unrelated text',
      look: sampleLook,
      symbolNames: samplePlan.symbols.map(s => s.name),
      boardState: 'with_symbols',
      hasFigure: true,
    },
  }).success, false);

  // Simulate an actual version+wording+defaults change via createSymbolSettings
  const v2Settings = createSymbolSettings({
    version: 'v2',
    defaultBoardOpening: { x: 250, y: 120, width: 600, height: 360 },
    sheetPrompt: ({ symbolNames, look }) => `V2 symbols (${look.style}): ${symbolNames.join(', ')}`,
  });
  const v2Op = {
    kind: 'symbolSheet' as const,
    sourceId: conceptId,
    dimensions: { width: 1152, height: 672 },
    outputDimensions: { width: 1152, height: 672 },
    promptVersion: v2Settings.version,
    prompt: v2Settings.sheetPrompt({
      symbolNames: samplePlan.symbols.map(s => s.name),
      look: sampleLook,
      boardState: 'with_symbols',
      hasFigure: true,
    }),
    look: sampleLook,
    symbolNames: samplePlan.symbols.map(s => s.name),
    boardState: 'with_symbols' as const,
    hasFigure: true,
  };
  assert.equal(validExecutableSymbolSheet(v2Op, v2Settings), true);
  assert.equal(validExecutableSymbolSheet({ ...v2Op, prompt: 'unrelated text' }, v2Settings), false);
  assert.equal(validExecutableSymbolSheet({ ...v2Op, promptVersion: 'v1', prompt: validSheetPrompt }, v2Settings), false);
  assert.equal(
    validExecutableSymbolSheet({ ...v2Op, referenceRegion: { x: 200, y: 80, width: 800, height: 500 } }, v2Settings),
    true,
  );
  assert.equal(
    validExecutableSymbolSheet({ ...v2Op, referenceRegion: { x: 300, y: 150, width: 800, height: 500 } }, v2Settings),
    false,
  );

  // Stored v1 job remains readable
  const { getJob } = await import('../../../libs/scenaria/queue/index.ts');
  const storedV1 = StepJob.parse(db.read(tx => getJob(tx, projectId, historicalV1JobId))!.payload);
  assert.equal(storedV1.operation.kind, 'symbolSheet');
  assert.equal(storedV1.operation.promptVersion, 'v1');
});

void test('sixth-review regressions: nonthrowing safeParse, crop equal to opening rejected, and worker uses settings opening', async t => {
  const { db, artRoot, projectId } = setupDb(t);
  const store = artworkStore(db, artRoot);
  const { localConceptWorkflowDefault } = await import('../../../libs/scenaria/provider/index.ts');

  const conceptId = randomUUID();
  const conceptBytes = await sharp(makeSolidRgba(1152, 672, 120, 140, 160, 255), {
    raw: { width: 1152, height: 672, channels: 4 },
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

  // Suggestion 2: OperationInput.safeParse must return { success: false } (never throw) on 5 names or bare 'none'
  const fiveNamesRes = OperationInput.safeParse({
    requestId: randomUUID(),
    workflow: symbolSheetWorkflow,
    operation: {
      kind: 'symbolSheet',
      sourceId: conceptId,
      dimensions: { width: 1152, height: 672 },
      outputDimensions: { width: 1152, height: 672 },
      prompt: 'anything',
      look: sampleLook,
      symbolNames: samplePlan.symbols.slice(0, 5).map(s => s.name),
      boardState: 'empty_reels',
      hasFigure: true,
    },
  });
  assert.equal(fiveNamesRes.success, false);

  const bareNoneRes = OperationInput.safeParse({
    requestId: randomUUID(),
    workflow: symbolSheetWorkflow,
    operation: {
      kind: 'symbolSheet',
      sourceId: conceptId,
      dimensions: { width: 1152, height: 672 },
      outputDimensions: { width: 1152, height: 672 },
      prompt: 'anything',
      look: { ...sampleLook, line: 'none' },
      symbolNames: samplePlan.symbols.map(s => s.name),
      boardState: 'empty_reels',
      hasFigure: true,
    },
  });
  assert.equal(bareNoneRes.success, false);

  // Suggestion 1: character-following referenceRegion equal to reel opening (312,166,528,328) is rejected
  const equalCropRes = OperationInput.safeParse({
    requestId: randomUUID(),
    workflow: symbolSheetWorkflow,
    operation: {
      kind: 'symbolSheet',
      sourceId: conceptId,
      dimensions: { width: 1152, height: 672 },
      referenceRegion: { x: 312, y: 166, width: 528, height: 328 },
      boardOpening: { x: 312, y: 166, width: 528, height: 328 },
      outputDimensions: { width: 1152, height: 672 },
      prompt: buildSymbolSheetPrompt({
        symbolNames: samplePlan.symbols.map(s => s.name),
        look: sampleLook,
        boardState: 'with_symbols',
        hasFigure: true,
      }),
      look: sampleLook,
      symbolNames: samplePlan.symbols.map(s => s.name),
      boardState: 'with_symbols',
      hasFigure: true,
    },
  });
  assert.equal(equalCropRes.success, false);
});

void test('eighth-review regressions: 8 MiB concept cap in resolver/prepare/store and localConceptWorkflowDefault on named concepts', async t => {
  const { db, artRoot, projectId } = setupDb(t);
  const store = artworkStore(db, artRoot);
  const endpoint = await startComfyDouble(t, { outputSize: { width: 1152, height: 672 } });
  const worker = creativeWorker(db, artRoot, { wholeGame: true });
  const ops = worker.provider(endpoint);
  const { localConceptWorkflowDefault, guidedConceptWorkflow, SCENARIA_PNG_LIMIT } = await import('../../../libs/scenaria/provider/index.ts');
  const { getJob } = await import('../../../libs/scenaria/queue/index.ts');

  // Gap 2: named concept rejects guidedConceptWorkflow (v2, cells) and accepts localConceptWorkflowDefault (v5, strips)
  assert.throws(() => db.write(tx => submitJob(tx, projectId, randomUUID(), StepJob.parse({
    kind: 'step',
    step: 'symbol-concept',
    workflow: guidedConceptWorkflow,
    operation: {
      kind: 'concept',
      prompt: buildSymbolConceptInstructions(samplePlan, sampleLook),
      dimensions: { width: 1152, height: 672 },
      references: [],
    },
    count: 3,
    plan: samplePlan,
    look: sampleLook,
    settingsVersion: SYMBOL_SETTINGS_VERSION,
  }), null, undefined, { wholeGame: true })));

  // Gap 1a: provider double returning > 8 MiB concept PNG is rejected before publication
  const oversizedConceptJob = db.write(tx => submitJob(tx, projectId, randomUUID(), StepJob.parse({
    kind: 'step',
    step: 'symbol-concept',
    workflow: localConceptWorkflowDefault,
    operation: {
      kind: 'concept',
      prompt: buildSymbolConceptInstructions(samplePlan, sampleLook),
      dimensions: { width: 1152, height: 672 },
      references: [],
    },
    count: 3,
    plan: samplePlan,
    look: sampleLook,
    settingsVersion: SYMBOL_SETTINGS_VERSION,
  }), null, undefined, { wholeGame: true }));
  const okConceptRgba = makeSolidRgba(1152, 672, 100, 120, 140, 255);
  const okConceptPng = await sharp(okConceptRgba, { raw: { width: 1152, height: 672, channels: 4 } }).png().toBuffer();
  const oversizedPng = new Uint8Array(SCENARIA_PNG_LIMIT + 1024);
  oversizedPng.set(okConceptPng, 0);
  await runTurn(db, {
    ...ops,
    async run(input, signal) {
      const res = await ops.run(input, signal);
      return { ...res, rgba: okConceptRgba, png: oversizedPng };
    },
  }, worker.handler, { jobId: oversizedConceptJob.id });
  const dbOverJob = db.read(tx => getJob(tx, projectId, oversizedConceptJob.id))!;
  const overCheckpoint = z.object({
    tries: z.array(z.object({ status: z.literal('failed') })).length(1),
  }).parse(dbOverJob.checkpoint);
  assert.equal(overCheckpoint.tries[0]?.status, 'failed');

  // Gap 1b: stored > 8 MiB concept source is rejected by stepResolver before decoding
  const oversizedSourceId = randomUUID();
  await assert.rejects(() => store.publish(projectId, {
    variant: {
      id: oversizedSourceId, assetId: oversizedSourceId, sourceId: oversizedSourceId,
      pivot: { x: 576, y: 336 },
      crop: { source: { width: 1152, height: 672 }, output: { width: 1152, height: 672 }, region: { x: 0, y: 0, width: 1152, height: 672 } },
    },
    prompt: 'concept', provider: 'comfyui', model: 'test', workflow: localConceptWorkflowDefault,
    settings: {}, references: [], derivatives: [],
  }, [{ id: oversizedSourceId, bytes: Buffer.from(oversizedPng) }]), /8 MiB|exceeds|limit/i);

  // Gap 1c: direct regression for historical oversized (> 8 MiB) stored concept source reaching stepResolver
  const { createHash } = await import('node:crypto');
  const { writeFileSync } = await import('node:fs');
  const { stepResolver } = await import('../worker/tries.ts');
  const histId = randomUUID();
  await store.publish(projectId, {
    variant: {
      id: histId, assetId: histId, sourceId: histId,
      pivot: { x: 576, y: 336 },
      crop: { source: { width: 1152, height: 672 }, output: { width: 1152, height: 672 }, region: { x: 0, y: 0, width: 1152, height: 672 } },
    },
    prompt: 'concept', provider: 'comfyui', model: 'test', workflow: localConceptWorkflowDefault,
    settings: {}, references: [], derivatives: [],
  }, [{ id: histId, bytes: okConceptPng }]);
  const fileRow = db.read(tx => tx.get(
    'SELECT batch, slot FROM artwork_files WHERE project = ? AND id = ?',
    projectId, histId,
  ))!;
  const oversizedBuf = Buffer.from(oversizedPng);
  const digest = createHash('sha256').update(oversizedBuf).digest('hex');
  writeFileSync(join(artRoot, String(fileRow.batch), String(fileRow.slot)), oversizedBuf);
  db.write(tx => tx.run(
    'UPDATE artwork_files SET sha256 = ? WHERE project = ? AND id = ?',
    digest, projectId, histId,
  ));
  const sheetFromHist = db.write(tx => submitJob(tx, projectId, randomUUID(), StepJob.parse({
    kind: 'step',
    step: 'sheet-hist-over',
    workflow: symbolSheetWorkflow,
    operation: {
      kind: 'symbolSheet',
      sourceId: histId,
      dimensions: { width: 1152, height: 672 },
      outputDimensions: { width: 1152, height: 672 },
      prompt: buildSymbolSheetPrompt({
        symbolNames: samplePlan.symbols.map(s => s.name),
        look: sampleLook,
        boardState: 'empty_reels',
        hasFigure: true,
      }),
      look: sampleLook,
      symbolNames: samplePlan.symbols.map(s => s.name),
      boardState: 'empty_reels',
      hasFigure: true,
    },
    count: 3,
    plan: samplePlan,
  }), null, undefined, { wholeGame: true }));
  const resolver = stepResolver(db, artRoot, true);
  const histDbJob = db.read(tx => getJob(tx, projectId, sheetFromHist.id))!;
  const parsedHist = StepJob.parse(histDbJob.payload);
  assert.equal(parsedHist.operation.kind, 'symbolSheet');
  if (parsedHist.operation.kind !== 'symbolSheet') {
    throw new Error('expected symbolSheet operation');
  }
  const histOperation = parsedHist.operation;
  await assert.rejects(
    () => resolver(histDbJob, histOperation, new AbortController().signal),
    /8 MiB/,
  );
});

void test('Slice 13b: optional symbol shape, prompt parity, v2 version, blocking waiting v1 steps, and refusing v1 more', async t => {
  const { GamePlan, GamePlanSymbol } = await import('../../../libs/scenaria/contracts/tries.ts');
  const { buildSymbolConceptInstructions, formatSymbolSheetPrompt, SYMBOL_SETTINGS_VERSION } = await import('../../../libs/scenaria/contracts/symbol-settings.ts');
  const { requestMoreTries } = await import('../../../libs/scenaria/tries/steps.ts');
  const { localConceptWorkflowDefault } = await import('../../../libs/scenaria/provider/index.ts');
  const { runTurn } = await import('../worker/runner.ts');
  const { triesHandler } = await import('../worker/tries.ts');
  const { getJob } = await import('../../../libs/scenaria/queue/index.ts');

  assert.equal(SYMBOL_SETTINGS_VERSION, 'v2');

  // 1. GamePlanSymbol shape validation: trimmed, non-empty, <=120, no , ; : . or newline, error names symbol
  assert.deepEqual(
    GamePlanSymbol.parse({ id: 'sym-1', name: 'gold ingot', shape: '  a long block with sloping sides  ' }),
    { id: 'sym-1', name: 'gold ingot', shape: 'a long block with sloping sides' },
  );
  for (const badShape of [
    '', '   ', 'a'.repeat(121), 'a, b', 'a; b', 'a: b', 'a. b',
    'line1\nline2', 'line1\rline2', 'line1\u2028line2', 'line1\u2029line2',
    'line1\u0085line2', 'line1\vline2', 'line1\fline2', 'trailing\u0085', 'trailing\v', 'trailing\f',
  ]) {
    const parsed = GamePlanSymbol.safeParse({ id: 'sym-1', name: 'gold ingot', shape: badShape });
    assert.equal(parsed.success, false, `Expected shape ${JSON.stringify(badShape)} to be refused`);
    if (!parsed.success) {
      assert.match(parsed.error.issues[0]?.message ?? '', /gold ingot/);
    }
  }

  // 1b. OperationInput & StepJob refuse U+2028/U+2029/U+0085/\v/\f and commas in symbolShapes and name the plain symbol
  for (const badSheetShape of [
    'a, b', 'line1\u2028line2', 'line1\u2029line2',
    'line1\u0085line2', 'line1\vline2', 'line1\fline2', 'trailing\u0085', 'trailing\v', 'trailing\f',
  ]) {
    const badSheetOp = OperationInput.safeParse({
      requestId: randomUUID(),
      workflow: symbolSheetWorkflow,
      operation: {
        kind: 'symbolSheet',
        sourceId: randomUUID(),
        dimensions: { width: 1152, height: 672 },
        outputDimensions: { width: 1152, height: 672 },
        promptVersion: SYMBOL_SETTINGS_VERSION,
        prompt: 'unused',
        look: sampleLook,
        symbolNames: samplePlan.symbols.slice(0, 6).map(s => s.name),
        symbolShapes: [badSheetShape, null, null, null, null, null],
        boardState: 'empty_reels',
        hasFigure: true,
      },
    });
    assert.equal(badSheetOp.success, false);
    if (!badSheetOp.success) {
      assert.ok(badSheetOp.error.issues.some(i => i.message.includes(samplePlan.symbols[0]!.name)));
    }
  }

  // 2. Exact unshaped prompt parity + 1 shape + all 6 shapes in reversed selection order
  const names = samplePlan.symbols.slice(0, 6).map(s => s.name);
  const baseSheetPrompt = formatSymbolSheetPrompt({
    symbolNames: names,
    look: sampleLook,
    boardState: 'empty_reels',
    hasFigure: true,
  });
  assert.equal(
    baseSheetPrompt,
    `A sheet of six large game symbols in two rows of three on a plain flat dark ground, evenly spaced and not touching: ${names.join(', ')}. Draw them in exactly the same ${sampleLook.style} as the character in this picture: ${sampleLook.form}, ${sampleLook.material}, ${sampleLook.light}, and ${sampleLook.line}. Each symbol is large and complete. No frame, no board, no scenery, no text.`,
  );
  const oneShapeSheet = formatSymbolSheetPrompt({
    symbolNames: names,
    symbolShapes: ['a long block with sloping sides', null, undefined, null, null, null],
    look: sampleLook,
    boardState: 'empty_reels',
    hasFigure: true,
  });
  assert.ok(oneShapeSheet.includes(`${names[0]} shaped like a long block with sloping sides, ${names[1]}`));

  const shapedPlan = GamePlan.parse({
    ...samplePlan,
    symbols: samplePlan.symbols.map((s, idx) => idx === 0 ? { ...s, shape: 'a long block with sloping sides' } : s),
  });
  const baseConceptPrompt = buildSymbolConceptInstructions(samplePlan, sampleLook);
  assert.equal(
    baseConceptPrompt,
    `${samplePlan.placeAndMood}, ${samplePlan.artStyle}, ${samplePlan.colors}. Straight-on landscape slot game illustration. Keep all three pieces fully within the picture, each freestanding with a visible gap around it and completely separate. Nothing overlaps them or obscures their feet or edges. The two side pieces are small, shorter than the board, each shown whole from top to base, standing on the ground beside the board with open ground between it and the board, never in front of the board and never at the picture edge. Place ${samplePlan.host} on the left, the ${samplePlan.frame} in the center, and ${samplePlan.sidePiece} on the right. The center is a wide flat dark reel window holding exactly five tall reel strips side by side, separated only by thin vertical dividers, with no horizontal dividers and no boxes around the symbols. Each reel shows three symbols stacked one above another with even spacing, so the symbols line up in three even rows: five symbols across and three down. The symbols repeat ${names.join(', ')}. Every symbol is bright and clearly lit against the dark reel behind it. Every symbol is drawn in the same ${sampleLook.style} as the character: ${sampleLook.form}, ${sampleLook.material}, ${sampleLook.light}, and ${sampleLook.line}. Leave clear open scenery above the board. No logo, text, letters or numbers anywhere.`,
  );
  const shapedConceptPrompt = buildSymbolConceptInstructions(shapedPlan, sampleLook);
  assert.ok(shapedConceptPrompt.includes(`${names[0]} shaped like a long block with sloping sides, ${names[1]}`));

  const reversedShapes = [
    'shape six', 'shape five', 'shape four', 'shape three', 'shape two', 'shape one',
  ];
  const reversedPlan = GamePlan.parse({
    ...samplePlan,
    symbols: samplePlan.symbols.slice(0, 6).map((s, idx) => ({ ...s, shape: `shape ${['one', 'two', 'three', 'four', 'five', 'six'][idx]}` })),
    conceptSymbols: samplePlan.symbols.slice(0, 6).map(s => s.id).reverse(),
  });
  const reversedNames = [...names].reverse();
  const expectedReversedList = reversedNames.map((n, idx) => `${n} shaped like ${reversedShapes[idx]}`).join(', ');
  assert.ok(
    formatSymbolSheetPrompt({
      symbolNames: reversedNames,
      symbolShapes: reversedShapes,
      look: sampleLook,
      boardState: 'empty_reels',
      hasFigure: true,
    }).includes(`evenly spaced and not touching: ${expectedReversedList}.`),
  );
  assert.ok(
    buildSymbolConceptInstructions(reversedPlan, sampleLook).includes(`The symbols repeat ${expectedReversedList}.`),
  );

  // 3. StepJob refuses sheet whose symbolShapes differ from plan
  const { db, artRoot, projectId } = setupDb(t);
  const store = artworkStore(db, artRoot);
  const conceptId = randomUUID();
  const conceptBytes = await sharp(makeSolidRgba(1152, 672, 120, 140, 160, 255), {
    raw: { width: 1152, height: 672, channels: 4 },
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

  assert.equal(StepJob.safeParse({
    kind: 'step',
    step: 'symbol-sheet',
    workflow: symbolSheetWorkflow,
    operation: {
      kind: 'symbolSheet',
      sourceId: conceptId,
      dimensions: { width: 1152, height: 672 },
      outputDimensions: { width: 1152, height: 672 },
      promptVersion: SYMBOL_SETTINGS_VERSION,
      prompt: oneShapeSheet,
      look: sampleLook,
      symbolNames: names,
      symbolShapes: ['a long block with sloping sides', null, null, null, null, null],
      boardState: 'empty_reels',
      hasFigure: true,
    },
    count: 3,
    plan: samplePlan, // plan has NO shapes!
  }).success, false);

  // 3b. Padded plan and sheet shapes normalize without mutating caller input and bind in StepJob
  const callerShapes = ['  a long block with sloping sides  ', null, null, null, null, null] as const;
  const callerShapesCopy = [...callerShapes];
  const paddedPlanInput = {
    ...samplePlan,
    symbols: samplePlan.symbols.map((s, idx) => idx === 0 ? { ...s, shape: '  a long block with sloping sides  ' } : s),
  };
  const paddedStep = StepJob.parse({
    kind: 'step',
    step: 'symbol-sheet',
    workflow: symbolSheetWorkflow,
    operation: {
      kind: 'symbolSheet',
      sourceId: conceptId,
      dimensions: { width: 1152, height: 672 },
      outputDimensions: { width: 1152, height: 672 },
      promptVersion: SYMBOL_SETTINGS_VERSION,
      prompt: oneShapeSheet,
      look: sampleLook,
      symbolNames: names,
      symbolShapes: callerShapesCopy,
      boardState: 'empty_reels',
      hasFigure: true,
    },
    count: 3,
    plan: paddedPlanInput,
  });
  assert.deepEqual(callerShapesCopy, [...callerShapes]);
  assert.equal(
    paddedStep.operation.kind === 'symbolSheet' ? paddedStep.operation.symbolShapes?.[0] : undefined,
    'a long block with sloping sides',
  );

  // 4. Waiting v1 sheet AND waiting v1 named concept end as blocked with Chat message, worker continues, and more is refused
  const oldSheetId = randomUUID();
  const oldConceptId = randomUUID();
  const oldSheetPayload = StepJob.parse({
    kind: 'step',
    step: 'symbol-sheet',
    workflow: symbolSheetWorkflow,
    operation: {
      kind: 'symbolSheet',
      sourceId: conceptId,
      dimensions: { width: 1152, height: 672 },
      outputDimensions: { width: 1152, height: 672 },
      promptVersion: 'v1',
      prompt: baseSheetPrompt,
      look: sampleLook,
      symbolNames: names,
      boardState: 'empty_reels',
      hasFigure: true,
    },
    count: 3,
    plan: samplePlan,
  });
  const oldConceptPayload = StepJob.parse({
    kind: 'step',
    step: 'symbol-concept',
    workflow: localConceptWorkflowDefault,
    operation: {
      kind: 'concept',
      prompt: baseConceptPrompt,
      dimensions: { width: 1152, height: 672 },
      references: [],
    },
    count: 3,
    plan: samplePlan,
    look: sampleLook,
    settingsVersion: 'v1',
  });
  db.write(tx => {
    for (const [id, payload] of [[oldSheetId, oldSheetPayload], [oldConceptId, oldConceptPayload]] as const) {
      tx.run(
        `INSERT INTO worker_jobs(job, turn)
         VALUES (?, (SELECT COALESCE(MAX(turn), 0) + 1 FROM worker_jobs))`,
        JSON.stringify({
          id,
          projectId,
          requestId: randomUUID(),
          payload,
          state: 'queued',
          progress: 0,
          checkpoint: null,
          attempt: 1,
          claim: null,
          reservedUntil: 0,
          pauseRequested: false,
          retries: 0,
          stepRetries: 0,
          probes: 0,
          readyAt: 0,
        }),
      );
    }
  });

  // Asking for more tries on either v1 step is refused
  assert.throws(() => db.write(tx => requestMoreTries(tx, projectId, oldSheetId, { requestId: randomUUID() }, { wholeGame: true })), /older prompt version/);
  assert.throws(() => db.write(tx => requestMoreTries(tx, projectId, oldConceptId, { requestId: randomUUID() }, { wholeGame: true })), /older prompt version/);

  // Enqueue a valid v2 job after the two v1 jobs to prove worker does not stop and continues
  const v2Job = db.write(tx => submitJob(tx, projectId, randomUUID(), StepJob.parse({
    kind: 'step',
    step: 'symbol-sheet',
    workflow: symbolSheetWorkflow,
    operation: {
      kind: 'symbolSheet',
      sourceId: conceptId,
      dimensions: { width: 1152, height: 672 },
      outputDimensions: { width: 1152, height: 672 },
      promptVersion: SYMBOL_SETTINGS_VERSION,
      prompt: oneShapeSheet,
      look: sampleLook,
      symbolNames: names,
      symbolShapes: ['a long block with sloping sides', null, null, null, null, null],
      boardState: 'empty_reels',
      hasFigure: true,
    },
    count: 3,
    plan: shapedPlan,
  }), null, undefined, { wholeGame: true }));

  const workerHandler = triesHandler(db, artRoot, true);
  // Process oldSheetId -> blocked with Chat message
  assert.equal(await runTurn(db, undefined, workerHandler), true);
  assert.equal(db.read(tx => getJob(tx, projectId, oldSheetId))?.state, 'blocked');
  // Process oldConceptId -> blocked with Chat message
  assert.equal(await runTurn(db, undefined, workerHandler), true);
  assert.equal(db.read(tx => getJob(tx, projectId, oldConceptId))?.state, 'blocked');
  for (const blockedId of [oldSheetId, oldConceptId]) {
    const chat = db.read(tx => tx.get(
      `SELECT entry FROM project_chat WHERE project = ? AND entry ->> '$.jobId' = ? ORDER BY rowid DESC LIMIT 1`,
      projectId, blockedId,
    ));
    assert.match(String(chat?.entry ?? ''), /older prompt version/);
  }
  // Worker continues to v2Job (offline without provider -> reserves & transitions to waiting, proving v1 jobs did not stall the worker)
  assert.equal(await runTurn(db, undefined, workerHandler), true);
  assert.equal(db.read(tx => getJob(tx, projectId, v2Job.id))?.state, 'waiting');

  // Hosted worker still refuses symbolSheet
  const hostedHandler = triesHandler(db, artRoot, false);
  const hostedJob = db.read(tx => getJob(tx, projectId, v2Job.id))!;
  const hostedInput = hostedHandler.input(hostedJob);
  assert.ok('local' in hostedInput);
  assert.equal((await hostedInput.local()).kind, 'blocked');
});
