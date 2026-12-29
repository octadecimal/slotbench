import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import sharp from 'sharp';
import { z } from 'zod';
import { artworkStore, getArtwork } from '../../../libs/scenaria/artwork/index.ts';
import { GamePlan, SymbolLook } from '../../../libs/scenaria/contracts/index.ts';
import { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { enlargerModel } from '../../../libs/scenaria/provider/index.ts';
import { runSymbolsCli } from '../tools/symbols-run.ts';

function makeSolidRgba(width: number, height: number, r: number, g: number, b: number, a = 255): Uint8Array {
  const out = new Uint8Array(width * height * 4);
  for (let i = 0; i < out.length; i += 4) {
    out[i] = r;
    out[i + 1] = g;
    out[i + 2] = b;
    out[i + 3] = a;
  }
  return out;
}

const sampleLook = SymbolLook.parse({
  style: 'bold cartoon style',
  line: 'thick black outline all around every symbol',
  form: 'flat cartoon colors with simple shading',
  material: 'painted wood and enamel',
  light: 'clear warm afternoon light',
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

async function startCliComfyDouble(t: TestContext, options: { missingModel?: string; viewPng?: Buffer } = {}) {
  const promptId = '11111111-1111-4111-8111-111111111111';
  const PromptBody = z.object({
    client_id: z.string(),
    prompt: z.record(z.string(), z.object({
      class_type: z.string(),
      inputs: z.record(z.string(), z.unknown()).optional(),
    })),
  });
  let lastSubmission: z.infer<typeof PromptBody> | undefined;
  let submissions = 0;

  const handle = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    const url = req.url ?? '/';
    if (req.method === 'GET' && (url === '/object_info' || url.startsWith('/object_info/'))) {
      const models = ['flux1-dev-fp8.safetensors', 'flux1-dev-kontext_fp8_scaled.safetensors', enlargerModel]
        .filter(m => m !== options.missingModel);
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
        ControlNetLoader: { input: { required: { control_net_name: [['flux1-dev-controlnet-union-pro-2.0.safetensors']] } } },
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
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify((files[folder] ?? []).filter(f => f !== options.missingModel)));
      return;
    }
    if (req.method === 'POST' && url === '/upload/image') {
      const chunks: Uint8Array[] = [];
      for await (const chunk of req) {
        if (chunk instanceof Uint8Array) chunks.push(chunk);
      }
      const match = /filename="([^"]+)"/.exec(Buffer.concat(chunks).toString('latin1'));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ name: match?.[1] ?? 'scenaria_upload.png', subfolder: '', type: 'input' }));
      return;
    }
    if (req.method === 'POST' && url === '/prompt') {
      submissions++;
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
      const hasUpscale = lastSubmission && Object.values(lastSubmission.prompt).some(node => node.class_type === 'UpscaleModelLoader');
      const buf = hasUpscale
        ? await (async () => {
          const cols = 5, rows = 3, cellW = 100, cellH = 100;
          const board = makeSolidRgba(cols * cellW, rows * cellH, 0, 0, 0, 0);
          for (let p = 0; p < 15; p++) {
            const cx = (p % cols) * cellW;
            const cy = Math.floor(p / cols) * cellH;
            for (let dy = 20; dy < 80; dy++) {
              for (let dx = 20; dx < 80; dx++) {
                const i = ((cy + dy) * (cols * cellW) + (cx + dx)) * 4;
                board[i] = 200;
                board[i + 1] = 150;
                board[i + 2] = 60;
                board[i + 3] = 255;
              }
            }
          }
          return sharp(board, { raw: { width: cols * cellW, height: rows * cellH, channels: 4 } }).png().toBuffer();
        })()
        : options.viewPng ?? await sharp(makeSolidRgba(1152, 672, 120, 140, 160, 255), {
          raw: { width: 1152, height: 672, channels: 4 },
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
  return { endpoint: `http://127.0.0.1:${addr.port}`, getSubmissions: () => submissions };
}

void test('CLI fails explicitly on offline host or missing dependency and never prints success', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'scenaria-cli-fail-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const inputPath = join(dir, 'input.json');
  writeFileSync(inputPath, JSON.stringify({ plan: samplePlan, look: sampleLook }));

  // Offline host must reject / fail explicitly (also verify real subprocess exit code != 0)
  const proc = spawnSync(process.execPath, [
    '--import', 'tsx',
    'tools/symbols-run.ts',
    '--mode', 'concept',
    '--input', inputPath,
    '--out', join(dir, 'out-offline-proc'),
    '--comfy', 'http://127.0.0.1:1',
  ], { encoding: 'utf8', timeout: 10_000 });
  assert.notEqual(proc.status, 0);

  await assert.rejects(() => runSymbolsCli([
    '--mode', 'concept',
    '--input', inputPath,
    '--out', join(dir, 'out-offline'),
    '--comfy', 'http://127.0.0.1:1',
  ]));

  // Missing enlarger model must fail explicitly
  const { endpoint, getSubmissions } = await startCliComfyDouble(t, { missingModel: enlargerModel });
  const conceptPng = join(dir, 'concept.png');
  await sharp(makeSolidRgba(1152, 672, 100, 120, 140, 255), {
    raw: { width: 1152, height: 672, channels: 4 },
  }).png().toFile(conceptPng);

  await assert.rejects(() => runSymbolsCli([
    '--mode', 'lift',
    '--input', inputPath,
    '--concept', conceptPng,
    '--out', join(dir, 'out-missing'),
    '--comfy', endpoint,
  ]));
  assert.equal(getSubmissions(), 0);
  const missingSummary = readFileSync(join(dir, 'out-missing', 'lift-summary.json'), 'utf8');
  assert.match(missingSummary, /4x-UltraSharp\.pth/);
});

void test('CLI exports concept PNGs, rejects invalid finish on sheet, and persists DB across runs', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'scenaria-cli-ok-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const inputPath = join(dir, 'input.json');
  writeFileSync(inputPath, JSON.stringify({ plan: samplePlan, look: sampleLook }));

  const sixRgba = makeSolidRgba(1152, 672, 0, 0, 0, 0);
  for (let i = 0; i < 6; i++) {
    const col = i % 3;
    const row = Math.floor(i / 3);
    for (let y = 60 + row * 300; y < 220 + row * 300; y++) {
      for (let x = 80 + col * 360; x < 240 + col * 360; x++) {
        const idx = (y * 1152 + x) * 4;
        sixRgba[idx] = 200;
        sixRgba[idx + 1] = 100 + i * 20;
        sixRgba[idx + 2] = 60;
        sixRgba[idx + 3] = 255;
      }
    }
  }
  const sixPng = await sharp(sixRgba, { raw: { width: 1152, height: 672, channels: 4 } }).png().toBuffer();
  const { endpoint } = await startCliComfyDouble(t, { viewPng: sixPng });
  const outDir = join(dir, 'out-concept');
  await runSymbolsCli([
    '--mode', 'concept',
    '--input', inputPath,
    '--out', outDir,
    '--comfy', endpoint,
  ]);
  assert.equal(existsSync(join(outDir, 'try-1', 'concept.png')), true);
  assert.equal(existsSync(join(outDir, 'try-2', 'concept.png')), true);
  assert.equal(existsSync(join(outDir, 'try-3', 'concept.png')), true);
  assert.equal(existsSync(join(outDir, 'scenaria.sqlite')), true);

  // Reject --finish none on --mode sheet
  const conceptPng = join(outDir, 'try-1', 'concept.png');
  await assert.rejects(() => runSymbolsCli([
    '--mode', 'sheet',
    '--input', inputPath,
    '--concept', conceptPng,
    '--finish', 'none',
    '--out', join(dir, 'out-sheet-none'),
    '--comfy', endpoint,
  ]));

  const summary = z.object({ jobId: z.string() }).parse(JSON.parse(readFileSync(join(outDir, 'concept-summary.json'), 'utf8')));
  assert.ok(summary.jobId);
});

void test('CLI sheet -> pick (missing) -> more -> pick (preserving picks) -> lift exports full artifacts', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'scenaria-cli-e2e-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const inputPath = join(dir, 'input.json');
  writeFileSync(inputPath, JSON.stringify({ plan: samplePlan, look: sampleLook }));

  // Build a 1152x672 sheet image with 6 distinct separated pieces
  const sheetRgba = makeSolidRgba(1152, 672, 0, 0, 0, 0);
  const paintBlock = (x: number, y: number, w: number, h: number, r: number, g: number, b: number) => {
    for (let dy = 0; dy < h; dy++) {
      for (let dx = 0; dx < w; dx++) {
        const i = ((y + dy) * 1152 + (x + dx)) * 4;
        sheetRgba[i] = r;
        sheetRgba[i + 1] = g;
        sheetRgba[i + 2] = b;
        sheetRgba[i + 3] = 255;
      }
    }
  };
  paintBlock(100, 100, 100, 100, 220, 40, 40);
  paintBlock(450, 100, 100, 100, 40, 220, 40);
  paintBlock(800, 100, 100, 100, 40, 40, 220);
  paintBlock(100, 400, 100, 100, 220, 220, 40);
  paintBlock(450, 400, 100, 100, 220, 40, 220);
  paintBlock(800, 400, 100, 100, 40, 220, 220);
  const sheetPng = await sharp(sheetRgba, { raw: { width: 1152, height: 672, channels: 4 } }).png().toBuffer();

  const { endpoint } = await startCliComfyDouble(t, { viewPng: sheetPng });
  const conceptPng = join(dir, 'concept.png');
  await sharp(makeSolidRgba(1152, 672, 120, 140, 160, 255), {
    raw: { width: 1152, height: 672, channels: 4 },
  }).png().toFile(conceptPng);
  const dbPath = join(dir, 'scenaria.sqlite');
  const artDir = join(dir, 'art');
  const sheetOut = join(dir, 'sheet-out');

  await runSymbolsCli([
    '--mode', 'sheet',
    '--input', inputPath,
    '--concept', conceptPng,
    '--out', sheetOut,
    '--db', dbPath,
    '--artwork', artDir,
    '--comfy', endpoint,
  ]);

  assert.equal(existsSync(join(sheetOut, 'try-1', 'sheet-unsegmented.png')), true);
  assert.equal(existsSync(join(sheetOut, 'try-1', 'sheet-cut.png')), true);
  assert.equal(existsSync(join(sheetOut, 'try-1', 'finish.json')), true);

  const TriesSummarySchema = z.object({
    jobId: z.string(),
    result: z.object({ tries: z.array(z.object({ index: z.number(), status: z.string(), variantId: z.string() })) }),
  });
  const sheetSummary = TriesSummarySchema.parse(JSON.parse(readFileSync(join(sheetOut, 'sheet-summary.json'), 'utf8')));
  const firstVariantId = sheetSummary.result.tries[0]!.variantId;

  // Negative pick cases: nonexistent pieceIndex 999, unknown symbolId, mismatched plan, wrong job/variant
  const badAssign999 = join(dir, 'assign-bad-999.json');
  writeFileSync(badAssign999, JSON.stringify({
    tryJobId: sheetSummary.jobId,
    tryVariantId: firstVariantId,
    assignments: [{ pieceIndex: 999, symbolId: 'sym-6' }],
  }));
  await assert.rejects(() => runSymbolsCli([
    '--mode', 'pick', '--input', inputPath, '--job', sheetSummary.jobId,
    '--assignments', badAssign999, '--out', sheetOut, '--db', dbPath, '--artwork', artDir, '--comfy', endpoint,
  ]));

  const badAssignSym = join(dir, 'assign-bad-sym.json');
  writeFileSync(badAssignSym, JSON.stringify({
    tryJobId: sheetSummary.jobId,
    tryVariantId: firstVariantId,
    assignments: [{ pieceIndex: 0, symbolId: 'sym-unknown' }],
  }));
  await assert.rejects(() => runSymbolsCli([
    '--mode', 'pick', '--input', inputPath, '--job', sheetSummary.jobId,
    '--assignments', badAssignSym, '--out', sheetOut, '--db', dbPath, '--artwork', artDir, '--comfy', endpoint,
  ]));

  const badInputPath = join(dir, 'bad-input.json');
  writeFileSync(badInputPath, JSON.stringify({
    plan: { ...samplePlan, title: 'Different Title' },
    look: sampleLook,
  }));
  const assignValid1 = join(dir, 'assign1.json');
  writeFileSync(assignValid1, JSON.stringify({
    tryJobId: sheetSummary.jobId,
    tryVariantId: firstVariantId,
    assignments: [
      { pieceIndex: 0, symbolId: 'sym-1' },
      { pieceIndex: 1, symbolId: 'sym-2' },
      { pieceIndex: 2, symbolId: 'sym-3' },
      { pieceIndex: 3, symbolId: 'sym-4' },
      { pieceIndex: 4, symbolId: 'sym-5' },
    ],
  }));
  await assert.rejects(() => runSymbolsCli([
    '--mode', 'pick', '--input', badInputPath, '--job', sheetSummary.jobId,
    '--assignments', assignValid1, '--out', sheetOut, '--db', dbPath, '--artwork', artDir, '--comfy', endpoint,
  ]));

  const badVariantAssign = join(dir, 'assign-bad-var.json');
  writeFileSync(badVariantAssign, JSON.stringify({
    tryJobId: sheetSummary.jobId,
    tryVariantId: '00000000-0000-4000-8000-000000000999',
    assignments: [{ pieceIndex: 0, symbolId: 'sym-1' }],
  }));
  await assert.rejects(() => runSymbolsCli([
    '--mode', 'pick', '--input', inputPath, '--job', sheetSummary.jobId,
    '--assignments', badVariantAssign, '--out', sheetOut, '--db', dbPath, '--artwork', artDir, '--comfy', endpoint,
  ]));

  // Pick 5 symbols (sym-6 missing) using the same input file with boardState and hasFigure
  const sheetInputPath = join(dir, 'sheet-input.json');
  writeFileSync(sheetInputPath, JSON.stringify({
    plan: samplePlan,
    look: sampleLook,
    boardState: 'empty_reels',
    hasFigure: true,
  }));
  await runSymbolsCli([
    '--mode', 'pick',
    '--input', sheetInputPath,
    '--job', sheetSummary.jobId,
    '--assignments', assignValid1,
    '--out', sheetOut,
    '--db', dbPath,
    '--artwork', artDir,
    '--comfy', endpoint,
  ]);
  // Reusing piece 0 from the same variant for sym-6 must be refused
  const dupPieceAssign = join(dir, 'assign-dup-piece.json');
  writeFileSync(dupPieceAssign, JSON.stringify({
    tryJobId: sheetSummary.jobId,
    tryVariantId: firstVariantId,
    assignments: [{ pieceIndex: 0, symbolId: 'sym-6' }],
  }));
  await assert.rejects(() => runSymbolsCli([
    '--mode', 'pick', '--input', inputPath, '--job', sheetSummary.jobId,
    '--assignments', dupPieceAssign, '--out', sheetOut, '--db', dbPath, '--artwork', artDir, '--comfy', endpoint,
  ]));
  const StatusSchema = z.object({ complete: z.boolean(), missing: z.array(z.string()) });
  const PicksSchema = z.record(z.string(), z.object({ finishedId: z.string(), shadowId: z.string() }));
  const status1 = StatusSchema.parse(JSON.parse(readFileSync(join(sheetOut, 'pick-status.json'), 'utf8')));
  assert.equal(status1.complete, false);
  assert.deepEqual(status1.missing, ['sym-6']);
  const picksBefore = PicksSchema.parse(JSON.parse(readFileSync(join(sheetOut, 'picks.json'), 'utf8')));

  // Request 3 more tries via --mode more
  await runSymbolsCli([
    '--mode', 'more',
    '--job', sheetSummary.jobId,
    '--out', sheetOut,
    '--db', dbPath,
    '--artwork', artDir,
    '--comfy', endpoint,
  ]);
  assert.equal(existsSync(join(sheetOut, 'more-summary.json')), true);
  const moreSummary = TriesSummarySchema.parse(JSON.parse(readFileSync(join(sheetOut, 'more-summary.json'), 'utf8')));
  const moreVariantId = moreSummary.result.tries[0]!.variantId;

  // Pick the 6th symbol from the new tries and confirm first 5 stay identical
  const assign2 = join(dir, 'assign2.json');
  writeFileSync(assign2, JSON.stringify({
    tryJobId: moreSummary.jobId,
    tryVariantId: moreVariantId,
    assignments: [
      { pieceIndex: 0, symbolId: 'sym-1' }, // already picked -> must NOT overwrite
      { pieceIndex: 5, symbolId: 'sym-6' },
    ],
  }));
  await runSymbolsCli([
    '--mode', 'pick',
    '--input', inputPath,
    '--job', sheetSummary.jobId,
    '--assignments', assign2,
    '--out', sheetOut,
    '--db', dbPath,
    '--artwork', artDir,
    '--comfy', endpoint,
  ]);
  const status2 = StatusSchema.parse(JSON.parse(readFileSync(join(sheetOut, 'pick-status.json'), 'utf8')));
  assert.equal(status2.complete, true);
  assert.deepEqual(status2.missing, []);
  const picksAfter = PicksSchema.parse(JSON.parse(readFileSync(join(sheetOut, 'picks.json'), 'utf8')));
  for (const id of ['sym-1', 'sym-2', 'sym-3', 'sym-4', 'sym-5']) {
    assert.deepEqual(picksAfter[id], picksBefore[id]);
  }
  assert.ok(picksAfter['sym-6']);

  // Lift board with 125x75 region -> 500x300 enlarged output, verify all artifacts + shadows + lineage
  const liftOut = join(dir, 'lift-out');
  await runSymbolsCli([
    '--mode', 'lift',
    '--input', inputPath,
    '--concept', conceptPng,
    '--board-region', '100,100,125,75',
    '--out', liftOut,
    '--db', dbPath,
    '--artwork', artDir,
    '--comfy', endpoint,
  ]);
  assert.equal(existsSync(join(liftOut, 'board-enlarged.png')), true);
  assert.equal(existsSync(join(liftOut, 'board-cut.png')), true);
  assert.equal(existsSync(join(liftOut, 'lift-finish.json')), true);
  assert.equal(existsSync(join(liftOut, 'place-0-raw.png')), true);
  assert.equal(existsSync(join(liftOut, 'place-0-finished.png')), true);
  assert.equal(existsSync(join(liftOut, 'place-0-shadow.png')), true);

  const liftSummary = z.object({
    result: z.object({ tries: z.array(z.object({ variantId: z.string() })) }),
  }).parse(JSON.parse(readFileSync(join(liftOut, 'lift-summary.json'), 'utf8')));
  const liftVariantId = liftSummary.result.tries[0]!.variantId;
  const checkDb = openDatabase(dbPath);
  try {
    const projRow = checkDb.read(tx => tx.get('SELECT id FROM projects LIMIT 1'));
    const liftArt = checkDb.read(tx => getArtwork(tx, String(projRow!.id), liftVariantId));
    assert.equal(liftArt.references.length, 1);
    assert.ok(liftArt.derivatives.length >= 1 + 15 * 3); // unmaskedId + 15 * (raw, finished, shadow)
    const storeCheck = artworkStore(checkDb, artDir);
    const shadowFile = await storeCheck.read(String(projRow!.id), liftArt.derivatives[3]!);
    assert.ok(shadowFile.bytes.length > 0);
  } finally {
    checkDb.close();
  }

  // Lift board with --finish none: verify persisted finishedId matches exported pixels & mode=none
  const liftNoneOut = join(dir, 'lift-none-out');
  await runSymbolsCli([
    '--mode', 'lift',
    '--input', inputPath,
    '--concept', conceptPng,
    '--board-region', '100,100,125,75',
    '--finish', 'none',
    '--out', liftNoneOut,
    '--db', dbPath,
    '--artwork', artDir,
    '--comfy', endpoint,
  ]);
  const liftNoneFinish = z.object({
    finishMode: z.literal('none'),
    pieces: z.array(z.object({ index: z.number(), finishedId: z.string() })),
  }).parse(JSON.parse(readFileSync(join(liftNoneOut, 'lift-finish.json'), 'utf8')));
  const checkDb2 = openDatabase(dbPath);
  try {
    const projRow = checkDb2.read(tx => tx.get('SELECT id FROM projects LIMIT 1'));
    const storeNone = artworkStore(checkDb2, artDir);
    const storedFin = await storeNone.read(String(projRow!.id), liftNoneFinish.pieces[0]!.finishedId);
    const exportedFin = readFileSync(join(liftNoneOut, 'place-0-finished.png'));
    assert.deepEqual(exportedFin, storedFin.bytes);
  } finally {
    checkDb2.close();
  }
});

void test('CLI scopes dispatch to intended job, exports concept retries as concept.png, and reports duplicate/missing picks', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'scenaria-cli-r3-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, 'scenaria.sqlite');
  const artDir = join(dir, 'art');
  const inputPath = join(dir, 'input.json');
  writeFileSync(inputPath, JSON.stringify({ plan: samplePlan, look: sampleLook }));

  const conceptPng = join(dir, 'concept.png');
  const conceptBytes = await sharp({
    create: { width: 1152, height: 672, channels: 4, background: { r: 60, g: 80, b: 120, alpha: 1 } },
  }).png().toBuffer();
  writeFileSync(conceptPng, conceptBytes);

  // 1. Offline sheet run leaves an old queued job; subsequent online sheet rerun must only dispatch the new job
  const sheetOut = join(dir, 'sheet-out');
  await assert.rejects(() => runSymbolsCli([
    '--mode', 'sheet',
    '--input', inputPath,
    '--concept', conceptPng,
    '--out', sheetOut,
    '--db', dbPath,
    '--artwork', artDir,
    '--comfy', 'http://127.0.0.1:1',
  ]));

  const sixRgba = makeSolidRgba(1152, 672, 0, 0, 0, 0);
  for (let i = 0; i < 6; i++) {
    const col = i % 3;
    const row = Math.floor(i / 3);
    for (let y = 60 + row * 300; y < 220 + row * 300; y++) {
      for (let x = 80 + col * 360; x < 240 + col * 360; x++) {
        const idx = (y * 1152 + x) * 4;
        sixRgba[idx] = 200;
        sixRgba[idx + 1] = 100 + i * 20;
        sixRgba[idx + 2] = 60;
        sixRgba[idx + 3] = 255;
      }
    }
  }
  const sixPng = await sharp(sixRgba, { raw: { width: 1152, height: 672, channels: 4 } }).png().toBuffer();
  const { endpoint } = await startCliComfyDouble(t, { viewPng: sixPng });
  const sheetOut2 = join(dir, 'sheet-out-2');
  await runSymbolsCli([
    '--mode', 'sheet',
    '--input', inputPath,
    '--concept', conceptPng,
    '--out', sheetOut2,
    '--db', dbPath,
    '--artwork', artDir,
    '--comfy', endpoint,
  ]);
  const sheetSummary = z.object({
    jobId: z.string(),
    state: z.literal('completed'),
    result: z.object({ tries: z.array(z.object({ status: z.string(), variantId: z.string().optional() })).length(3) }),
  }).parse(JSON.parse(readFileSync(join(sheetOut2, 'sheet-summary.json'), 'utf8')));
  assert.ok(sheetSummary.result.tries.every(tr => tr.status === 'ready'));

  // 2. Duplicate symbol assignment in pick writes missing/duplicates status instead of throwing
  const firstVariantId = sheetSummary.result.tries[0]!.variantId!;
  const dupAssign = join(dir, 'dup-assign.json');
  writeFileSync(dupAssign, JSON.stringify({
    tryJobId: sheetSummary.jobId,
    tryVariantId: firstVariantId,
    assignments: [
      { pieceIndex: 0, symbolId: 'sym-1' },
      { pieceIndex: 1, symbolId: 'sym-1' },
      { pieceIndex: 2, symbolId: 'sym-2' },
      { pieceIndex: 3, symbolId: 'sym-3' },
      { pieceIndex: 4, symbolId: 'sym-4' },
      { pieceIndex: 5, symbolId: 'sym-5' },
    ],
  }));
  await runSymbolsCli([
    '--mode', 'pick',
    '--job', sheetSummary.jobId,
    '--assignments', dupAssign,
    '--input', inputPath,
    '--out', sheetOut2,
    '--db', dbPath,
    '--artwork', artDir,
  ]);
  const pickStatus = z.object({
    complete: z.literal(false),
    missing: z.array(z.string()),
    duplicates: z.array(z.string()),
  }).parse(JSON.parse(readFileSync(join(sheetOut2, 'pick-status.json'), 'utf8')));
  assert.deepEqual(pickStatus.missing, ['sym-6']);
  assert.deepEqual(pickStatus.duplicates, ['sym-1']);

  // 3. Concept more exports concept.png (not sheet-cut.png) and surfaces blockedMessage on missing model
  const conceptOut = join(dir, 'concept-out');
  await runSymbolsCli([
    '--mode', 'concept',
    '--input', inputPath,
    '--out', conceptOut,
    '--db', dbPath,
    '--artwork', artDir,
    '--comfy', endpoint,
  ]);
  const conceptSummary = z.object({ jobId: z.string() }).parse(
    JSON.parse(readFileSync(join(conceptOut, 'concept-summary.json'), 'utf8')),
  );
  await runSymbolsCli([
    '--mode', 'more',
    '--job', conceptSummary.jobId,
    '--out', conceptOut,
    '--db', dbPath,
    '--artwork', artDir,
    '--comfy', endpoint,
  ]);
  const moreSummary = z.object({ jobId: z.string(), state: z.literal('completed') }).parse(
    JSON.parse(readFileSync(join(conceptOut, 'more-summary.json'), 'utf8')),
  );
  assert.equal(existsSync(join(conceptOut, `more-${moreSummary.jobId}-try-1`, 'concept.png')), true);
  assert.equal(existsSync(join(conceptOut, `more-${moreSummary.jobId}-try-1`, 'sheet-cut.png')), false);

  // 4. Lift rejects a 1-name plan
  const oneSymbolInput = join(dir, 'one-symbol.json');
  writeFileSync(oneSymbolInput, JSON.stringify({
    plan: { ...samplePlan, conceptSymbols: ['sym-1'] },
    look: sampleLook,
  }));
  await assert.rejects(() => runSymbolsCli([
    '--mode', 'lift',
    '--input', oneSymbolInput,
    '--concept', conceptPng,
    '--out', join(dir, 'lift-1-out'),
    '--db', dbPath,
    '--artwork', artDir,
    '--comfy', endpoint,
  ]), /6 distinct/);

  // 5. --check-only succeeds when ComfyUI returns modern COMBO format for UpscaleModelLoader
  let serveMissingModel = false;
  const comboServer = http.createServer((req, res) => {
    const url = req.url ?? '/';
    const models = serveMissingModel
      ? ['flux1-dev-fp8.safetensors', 'flux1-dev-kontext_fp8_scaled.safetensors']
      : ['flux1-dev-fp8.safetensors', 'flux1-dev-kontext_fp8_scaled.safetensors', '4x-UltraSharp.pth'];
    if (url.startsWith('/object_info/UpscaleModelLoader')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        UpscaleModelLoader: {
          input: {
            required: {
              model_name: ['COMBO', { multiselect: false, options: serveMissingModel ? [] : ['4x-UltraSharp.pth'] }],
            },
          },
        },
      }));
      return;
    }
    if (url.startsWith('/object_info/')) {
      const node = url.slice('/object_info/'.length);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        [node]: {
          input: {
            required: {
              ckpt_name: [models],
              unet_name: [models],
              control_net_name: [['flux1-dev-controlnet-union-pro-2.0.safetensors']],
              model: [['BiRefNet-general']],
              weight_dtype: [['default']],
              sampler_name: [['euler']],
              scheduler: [['simple']],
            },
          },
        },
      }));
      return;
    }
    if (url.startsWith('/models/')) {
      const folder = url.split('/').at(-1)!;
      const files: Record<string, string[]> = {
        checkpoints: ['flux1-dev-fp8.safetensors'],
        diffusion_models: ['flux1-dev-kontext_fp8_scaled.safetensors'],
        controlnet: ['flux1-dev-controlnet-union-pro-2.0.safetensors'],
        upscale_models: serveMissingModel ? [] : ['4x-UltraSharp.pth'],
        rmbg: [
          'BiRefNet/BiRefNet-general.safetensors',
          'BiRefNet/birefnet.py',
          'BiRefNet/BiRefNet_config.py',
          'BiRefNet/config.json',
        ],
      };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(files[folder] ?? []));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>(resolve => comboServer.listen(0, '127.0.0.1', resolve));
  const comboAddr = comboServer.address();
  assert.ok(comboAddr && typeof comboAddr === 'object');
  const comboEndpoint = `http://127.0.0.1:${comboAddr.port}`;
  try {
    await runSymbolsCli([
      '--check-only',
      '--db', dbPath,
      '--comfy', comboEndpoint,
    ]);
    serveMissingModel = true;
    await assert.rejects(() => runSymbolsCli([
      '--check-only',
      '--db', dbPath,
      '--comfy', comboEndpoint,
    ]), /not ready/);
  } finally {
    comboServer.closeAllConnections();
    comboServer.close();
  }
});

void test('CLI refuses reused output destinations, preserves unrelated files, and makes exact pick replay idempotent', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'scenaria-cli-r4-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, 'scenaria.sqlite');
  const artDir = join(dir, 'art');
  const inputPath = join(dir, 'input.json');
  writeFileSync(inputPath, JSON.stringify({ plan: samplePlan, look: sampleLook }));

  const conceptPng = join(dir, 'concept.png');
  const conceptBytes = await sharp({
    create: { width: 1152, height: 672, channels: 4, background: { r: 60, g: 80, b: 120, alpha: 1 } },
  }).png().toBuffer();
  writeFileSync(conceptPng, conceptBytes);

  const sixRgba = makeSolidRgba(1152, 672, 0, 0, 0, 0);
  for (let i = 0; i < 6; i++) {
    const col = i % 3;
    const row = Math.floor(i / 3);
    for (let y = 60 + row * 300; y < 220 + row * 300; y++) {
      for (let x = 80 + col * 360; x < 240 + col * 360; x++) {
        const idx = (y * 1152 + x) * 4;
        sixRgba[idx] = 200;
        sixRgba[idx + 1] = 100 + i * 20;
        sixRgba[idx + 2] = 60;
        sixRgba[idx + 3] = 255;
      }
    }
  }
  const sixPng = await sharp(sixRgba, { raw: { width: 1152, height: 672, channels: 4 } }).png().toBuffer();
  const { endpoint } = await startCliComfyDouble(t, { viewPng: sixPng });

  // Finding 1: unrelated files in outDir are preserved and reusing outDir for sheet/lift/concept is refused
  const sheetOut = join(dir, 'sheet-out');
  const unrelatedDir = join(sheetOut, 'board-notes');
  mkdirSync(unrelatedDir, { recursive: true });
  writeFileSync(join(unrelatedDir, 'unrelated.txt'), 'keep me');

  await runSymbolsCli([
    '--mode', 'sheet',
    '--input', inputPath,
    '--concept', conceptPng,
    '--out', sheetOut,
    '--db', dbPath,
    '--artwork', artDir,
    '--comfy', endpoint,
  ]);
  assert.equal(readFileSync(join(unrelatedDir, 'unrelated.txt'), 'utf8'), 'keep me');

  await assert.rejects(() => runSymbolsCli([
    '--mode', 'sheet',
    '--input', inputPath,
    '--concept', conceptPng,
    '--out', sheetOut,
    '--db', dbPath,
    '--artwork', artDir,
    '--comfy', endpoint,
  ]), /already contains/);
  assert.equal(readFileSync(join(unrelatedDir, 'unrelated.txt'), 'utf8'), 'keep me');

  // Finding 6: exact replay of completed 6-piece pick succeeds idempotently; conflicting pick rejects without overwriting picks.json
  const sheetSummary = z.object({
    jobId: z.string(),
    result: z.object({ tries: z.array(z.object({ variantId: z.string() })) }),
  }).parse(JSON.parse(readFileSync(join(sheetOut, 'sheet-summary.json'), 'utf8')));
  const varId = sheetSummary.result.tries[0]!.variantId;
  const assignPath = join(dir, 'assign.json');
  writeFileSync(assignPath, JSON.stringify({
    tryJobId: sheetSummary.jobId,
    tryVariantId: varId,
    assignments: samplePlan.symbols.map((s, idx) => ({ pieceIndex: idx, symbolId: s.id })),
  }));
  await runSymbolsCli([
    '--mode', 'pick',
    '--job', sheetSummary.jobId,
    '--assignments', assignPath,
    '--input', inputPath,
    '--out', sheetOut,
    '--db', dbPath,
    '--artwork', artDir,
  ]);
  const picksBefore = readFileSync(join(sheetOut, 'picks.json'), 'utf8');

  // Exact replay
  await runSymbolsCli([
    '--mode', 'pick',
    '--job', sheetSummary.jobId,
    '--assignments', assignPath,
    '--input', inputPath,
    '--out', sheetOut,
    '--db', dbPath,
    '--artwork', artDir,
  ]);
  assert.equal(readFileSync(join(sheetOut, 'picks.json'), 'utf8'), picksBefore);

  // Conflicting replacement rejected cleanly before writing picks.json
  const varId2 = sheetSummary.result.tries[1]!.variantId;
  const conflictAssign = join(dir, 'conflict-assign.json');
  writeFileSync(conflictAssign, JSON.stringify({
    tryJobId: sheetSummary.jobId,
    tryVariantId: varId2,
    assignments: samplePlan.symbols.map((s, idx) => ({ pieceIndex: idx, symbolId: s.id })),
  }));
  await assert.rejects(() => runSymbolsCli([
    '--mode', 'pick',
    '--job', sheetSummary.jobId,
    '--assignments', conflictAssign,
    '--input', inputPath,
    '--out', sheetOut,
    '--db', dbPath,
    '--artwork', artDir,
  ]), /already has a.*pick|conflict/i);
  assert.equal(readFileSync(join(sheetOut, 'picks.json'), 'utf8'), picksBefore);
});

void test('CLI rejects full/partial conflicts on completed picks (with or without picks.json), allows partial replay, and protects files on refused pick', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'scenaria-cli-r5-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, 'scenaria.sqlite');
  const artDir = join(dir, 'art');
  const inputPath = join(dir, 'input.json');
  writeFileSync(inputPath, JSON.stringify({ plan: samplePlan, look: sampleLook }));

  const conceptPng = join(dir, 'concept.png');
  const conceptBytes = await sharp({
    create: { width: 1152, height: 672, channels: 4, background: { r: 60, g: 80, b: 120, alpha: 1 } },
  }).png().toBuffer();
  writeFileSync(conceptPng, conceptBytes);

  const sixRgba = makeSolidRgba(1152, 672, 0, 0, 0, 0);
  for (let i = 0; i < 6; i++) {
    const col = i % 3;
    const row = Math.floor(i / 3);
    for (let y = 60 + row * 300; y < 220 + row * 300; y++) {
      for (let x = 80 + col * 360; x < 240 + col * 360; x++) {
        const idx = (y * 1152 + x) * 4;
        sixRgba[idx] = 200;
        sixRgba[idx + 1] = 100 + i * 20;
        sixRgba[idx + 2] = 60;
        sixRgba[idx + 3] = 255;
      }
    }
  }
  const sixPng = await sharp(sixRgba, { raw: { width: 1152, height: 672, channels: 4 } }).png().toBuffer();
  const { endpoint } = await startCliComfyDouble(t, { viewPng: sixPng });

  const sheetOut = join(dir, 'sheet-out');
  await runSymbolsCli([
    '--mode', 'sheet',
    '--input', inputPath,
    '--concept', conceptPng,
    '--out', sheetOut,
    '--db', dbPath,
    '--artwork', artDir,
    '--comfy', endpoint,
  ]);
  const sheetSummary = z.object({
    jobId: z.string(),
    result: z.object({ tries: z.array(z.object({ variantId: z.string() })) }),
  }).parse(JSON.parse(readFileSync(join(sheetOut, 'sheet-summary.json'), 'utf8')));
  const varId = sheetSummary.result.tries[0]!.variantId;

  // Finding 2: Pick 5, request more offline (queued retry), then try to pick 6th -> refused before changing picks.json or pick-status.json
  const fiveAssign = join(dir, 'five-assign.json');
  writeFileSync(fiveAssign, JSON.stringify({
    tryJobId: sheetSummary.jobId,
    tryVariantId: varId,
    assignments: samplePlan.symbols.slice(0, 5).map((s, idx) => ({ pieceIndex: idx, symbolId: s.id })),
  }));
  await runSymbolsCli([
    '--mode', 'pick',
    '--job', sheetSummary.jobId,
    '--assignments', fiveAssign,
    '--input', inputPath,
    '--out', sheetOut,
    '--db', dbPath,
    '--artwork', artDir,
  ]);
  const picksFive = readFileSync(join(sheetOut, 'picks.json'), 'utf8');
  const statusFive = readFileSync(join(sheetOut, 'pick-status.json'), 'utf8');

  await assert.rejects(() => runSymbolsCli([
    '--mode', 'more',
    '--job', sheetSummary.jobId,
    '--out', sheetOut,
    '--db', dbPath,
    '--artwork', artDir,
    '--comfy', 'http://127.0.0.1:1',
  ]));

  const sixthAssign = join(dir, 'sixth-assign.json');
  writeFileSync(sixthAssign, JSON.stringify({
    tryJobId: sheetSummary.jobId,
    tryVariantId: varId,
    assignments: [{ pieceIndex: 5, symbolId: samplePlan.symbols[5]!.id }],
  }));
  await assert.rejects(() => runSymbolsCli([
    '--mode', 'pick',
    '--job', sheetSummary.jobId,
    '--assignments', sixthAssign,
    '--input', inputPath,
    '--out', sheetOut,
    '--db', dbPath,
    '--artwork', artDir,
  ]), /active job|settled/i);
  assert.equal(readFileSync(join(sheetOut, 'picks.json'), 'utf8'), picksFive);
  assert.equal(readFileSync(join(sheetOut, 'pick-status.json'), 'utf8'), statusFive);

  // Use a fresh settled sheet job for Finding 1 conflict/replay matrix
  const sheetOut2 = join(dir, 'sheet-out-2');
  await runSymbolsCli([
    '--mode', 'sheet',
    '--input', inputPath,
    '--concept', conceptPng,
    '--out', sheetOut2,
    '--db', dbPath,
    '--artwork', artDir,
    '--comfy', endpoint,
  ]);
  const sheet2 = z.object({
    jobId: z.string(),
    result: z.object({ tries: z.array(z.object({ variantId: z.string() })) }),
  }).parse(JSON.parse(readFileSync(join(sheetOut2, 'sheet-summary.json'), 'utf8')));
  const var2 = sheet2.result.tries[0]!.variantId;

  const fullAssign = join(dir, 'full2.json');
  writeFileSync(fullAssign, JSON.stringify({
    tryJobId: sheet2.jobId,
    tryVariantId: var2,
    assignments: samplePlan.symbols.map((s, idx) => ({ pieceIndex: idx, symbolId: s.id })),
  }));
  await runSymbolsCli([
    '--mode', 'pick',
    '--job', sheet2.jobId,
    '--assignments', fullAssign,
    '--input', inputPath,
    '--out', sheetOut2,
    '--db', dbPath,
    '--artwork', artDir,
  ]);
  const picksFull = readFileSync(join(sheetOut2, 'picks.json'), 'utf8');

  // Same-variant full swap (0 <-> 1) with existing picks.json -> must reject
  const swapAssign = join(dir, 'swap2.json');
  writeFileSync(swapAssign, JSON.stringify({
    tryJobId: sheet2.jobId,
    tryVariantId: var2,
    assignments: [
      { pieceIndex: 1, symbolId: samplePlan.symbols[0]!.id },
      { pieceIndex: 0, symbolId: samplePlan.symbols[1]!.id },
      { pieceIndex: 2, symbolId: samplePlan.symbols[2]!.id },
      { pieceIndex: 3, symbolId: samplePlan.symbols[3]!.id },
      { pieceIndex: 4, symbolId: samplePlan.symbols[4]!.id },
      { pieceIndex: 5, symbolId: samplePlan.symbols[5]!.id },
    ],
  }));
  await assert.rejects(() => runSymbolsCli([
    '--mode', 'pick',
    '--job', sheet2.jobId,
    '--assignments', swapAssign,
    '--input', inputPath,
    '--out', sheetOut2,
    '--db', dbPath,
    '--artwork', artDir,
  ]), /conflict|already assigned/i);
  assert.equal(readFileSync(join(sheetOut2, 'picks.json'), 'utf8'), picksFull);

  // Same-variant partial conflict (piece 1 -> sym-1 alone) with existing picks.json -> must reject
  const partialConflict = join(dir, 'partial-conflict.json');
  writeFileSync(partialConflict, JSON.stringify({
    tryJobId: sheet2.jobId,
    tryVariantId: var2,
    assignments: [{ pieceIndex: 1, symbolId: samplePlan.symbols[0]!.id }],
  }));
  await assert.rejects(() => runSymbolsCli([
    '--mode', 'pick',
    '--job', sheet2.jobId,
    '--assignments', partialConflict,
    '--input', inputPath,
    '--out', sheetOut2,
    '--db', dbPath,
    '--artwork', artDir,
  ]), /conflict|already assigned/i);

  // Exact partial replay with existing picks.json -> succeeds and preserves 6 picks
  const partialMatch = join(dir, 'partial-match.json');
  writeFileSync(partialMatch, JSON.stringify({
    tryJobId: sheet2.jobId,
    tryVariantId: var2,
    assignments: [{ pieceIndex: 0, symbolId: samplePlan.symbols[0]!.id }],
  }));
  await runSymbolsCli([
    '--mode', 'pick',
    '--job', sheet2.jobId,
    '--assignments', partialMatch,
    '--input', inputPath,
    '--out', sheetOut2,
    '--db', dbPath,
    '--artwork', artDir,
  ]);
  assert.equal(readFileSync(join(sheetOut2, 'picks.json'), 'utf8'), picksFull);

  // Fresh outDir without picks.json: full swap & partial conflict must reject; exact partial replay succeeds
  const freshPickOut = join(dir, 'fresh-pick-out');
  await assert.rejects(() => runSymbolsCli([
    '--mode', 'pick',
    '--job', sheet2.jobId,
    '--assignments', swapAssign,
    '--input', inputPath,
    '--out', freshPickOut,
    '--db', dbPath,
    '--artwork', artDir,
  ]), /conflict|already assigned/i);
  await assert.rejects(() => runSymbolsCli([
    '--mode', 'pick',
    '--job', sheet2.jobId,
    '--assignments', partialConflict,
    '--input', inputPath,
    '--out', freshPickOut,
    '--db', dbPath,
    '--artwork', artDir,
  ]), /conflict|already assigned/i);
  await runSymbolsCli([
    '--mode', 'pick',
    '--job', sheet2.jobId,
    '--assignments', partialMatch,
    '--input', inputPath,
    '--out', freshPickOut,
    '--db', dbPath,
    '--artwork', artDir,
  ]);
  const freshStatus = z.object({ complete: z.literal(true), pickedCount: z.literal(6) }).parse(
    JSON.parse(readFileSync(join(freshPickOut, 'pick-status.json'), 'utf8')),
  );
  assert.equal(freshStatus.pickedCount, 6);
});

void test('CLI restores 6 picks on cross-variant replay, allows exact cross-variant replay, blocks unsettled partial picks, and uses settings defaults', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'scenaria-cli-r6-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, 'scenaria.sqlite');
  const artDir = join(dir, 'art');
  const inputPath = join(dir, 'input.json');
  writeFileSync(inputPath, JSON.stringify({ plan: samplePlan, look: sampleLook }));

  const conceptPng = join(dir, 'concept.png');
  const conceptBytes = await sharp({
    create: { width: 1152, height: 672, channels: 4, background: { r: 60, g: 80, b: 120, alpha: 1 } },
  }).png().toBuffer();
  writeFileSync(conceptPng, conceptBytes);

  const sixRgba = makeSolidRgba(1152, 672, 0, 0, 0, 0);
  for (let i = 0; i < 6; i++) {
    const col = i % 3;
    const row = Math.floor(i / 3);
    for (let y = 60 + row * 300; y < 220 + row * 300; y++) {
      for (let x = 80 + col * 360; x < 240 + col * 360; x++) {
        const idx = (y * 1152 + x) * 4;
        sixRgba[idx] = 200;
        sixRgba[idx + 1] = 100 + i * 20;
        sixRgba[idx + 2] = 60;
        sixRgba[idx + 3] = 255;
      }
    }
  }
  const sixPng = await sharp(sixRgba, { raw: { width: 1152, height: 672, channels: 4 } }).png().toBuffer();
  const { endpoint } = await startCliComfyDouble(t, { viewPng: sixPng });

  const sheetOut = join(dir, 'sheet-out');
  await runSymbolsCli([
    '--mode', 'sheet',
    '--input', inputPath,
    '--concept', conceptPng,
    '--out', sheetOut,
    '--db', dbPath,
    '--artwork', artDir,
    '--comfy', endpoint,
  ]);
  const sheetSummary = z.object({
    jobId: z.string(),
    result: z.object({ tries: z.array(z.object({ variantId: z.string() })) }),
  }).parse(JSON.parse(readFileSync(join(sheetOut, 'sheet-summary.json'), 'utf8')));
  const varA = sheetSummary.result.tries[0]!.variantId;

  // Blocker 3: Pick 4, request more offline (queued retry), then try to pick 5 -> refused before modifying picks.json or pick-status.json
  const fourAssign = join(dir, 'four-assign.json');
  writeFileSync(fourAssign, JSON.stringify({
    tryJobId: sheetSummary.jobId,
    tryVariantId: varA,
    assignments: samplePlan.symbols.slice(0, 4).map((s, idx) => ({ pieceIndex: idx, symbolId: s.id })),
  }));
  await runSymbolsCli([
    '--mode', 'pick',
    '--job', sheetSummary.jobId,
    '--assignments', fourAssign,
    '--input', inputPath,
    '--out', sheetOut,
    '--db', dbPath,
    '--artwork', artDir,
  ]);
  const picksFour = readFileSync(join(sheetOut, 'picks.json'), 'utf8');
  const statusFour = readFileSync(join(sheetOut, 'pick-status.json'), 'utf8');

  await assert.rejects(() => runSymbolsCli([
    '--mode', 'more',
    '--job', sheetSummary.jobId,
    '--out', sheetOut,
    '--db', dbPath,
    '--artwork', artDir,
    '--comfy', 'http://127.0.0.1:1',
  ]));

  const fiveAssign = join(dir, 'five-assign.json');
  writeFileSync(fiveAssign, JSON.stringify({
    tryJobId: sheetSummary.jobId,
    tryVariantId: varA,
    assignments: [{ pieceIndex: 4, symbolId: samplePlan.symbols[4]!.id }],
  }));
  await assert.rejects(() => runSymbolsCli([
    '--mode', 'pick',
    '--job', sheetSummary.jobId,
    '--assignments', fiveAssign,
    '--input', inputPath,
    '--out', sheetOut,
    '--db', dbPath,
    '--artwork', artDir,
  ]), /active job|settled/i);
  assert.equal(readFileSync(join(sheetOut, 'picks.json'), 'utf8'), picksFour);
  assert.equal(readFileSync(join(sheetOut, 'pick-status.json'), 'utf8'), statusFour);

  // Fresh settled sheet for Blockers 1 & 2: pick 1-5 from A, complete with 1 & 6 from B, then replay B on 5-pick outDir and fresh outDir
  const sheetOut2 = join(dir, 'sheet-out-2');
  await runSymbolsCli([
    '--mode', 'sheet',
    '--input', inputPath,
    '--concept', conceptPng,
    '--out', sheetOut2,
    '--db', dbPath,
    '--artwork', artDir,
    '--comfy', endpoint,
  ]);
  const sheet2 = z.object({
    jobId: z.string(),
    result: z.object({ tries: z.array(z.object({ variantId: z.string() })) }),
  }).parse(JSON.parse(readFileSync(join(sheetOut2, 'sheet-summary.json'), 'utf8')));
  const s2A = sheet2.result.tries[0]!.variantId;
  const s2B = sheet2.result.tries[1]!.variantId;

  const fiveOut = join(dir, 'five-only-out');
  mkdirSync(fiveOut, { recursive: true });
  const assignA5 = join(dir, 'assign-a5.json');
  writeFileSync(assignA5, JSON.stringify({
    tryJobId: sheet2.jobId,
    tryVariantId: s2A,
    assignments: samplePlan.symbols.slice(0, 5).map((s, idx) => ({ pieceIndex: idx, symbolId: s.id })),
  }));
  await runSymbolsCli([
    '--mode', 'pick',
    '--job', sheet2.jobId,
    '--assignments', assignA5,
    '--input', inputPath,
    '--out', fiveOut,
    '--db', dbPath,
    '--artwork', artDir,
  ]);
  const fivePicksSnapshot = readFileSync(join(fiveOut, 'picks.json'), 'utf8');

  const completeOut = join(dir, 'complete-out');
  writeFileSync(join(dir, 'temp.txt'), '');
  mkdirSync(completeOut, { recursive: true });
  writeFileSync(join(completeOut, 'picks.json'), fivePicksSnapshot);
  const assignB16 = join(dir, 'assign-b16.json');
  writeFileSync(assignB16, JSON.stringify({
    tryJobId: sheet2.jobId,
    tryVariantId: s2B,
    assignments: [
      { pieceIndex: 0, symbolId: samplePlan.symbols[0]!.id },
      { pieceIndex: 5, symbolId: samplePlan.symbols[5]!.id },
    ],
  }));
  await runSymbolsCli([
    '--mode', 'pick',
    '--job', sheet2.jobId,
    '--assignments', assignB16,
    '--input', inputPath,
    '--out', completeOut,
    '--db', dbPath,
    '--artwork', artDir,
  ]);

  // Blocker 1 & 2: Replay B16 against fiveOut (which only had 5 picks) -> must succeed AND restore 6 picks to fiveOut/picks.json
  await runSymbolsCli([
    '--mode', 'pick',
    '--job', sheet2.jobId,
    '--assignments', assignB16,
    '--input', inputPath,
    '--out', fiveOut,
    '--db', dbPath,
    '--artwork', artDir,
  ]);
  const restoredFiveOut = z.record(z.string(), z.unknown()).parse(JSON.parse(readFileSync(join(fiveOut, 'picks.json'), 'utf8')));
  assert.equal(Object.keys(restoredFiveOut).length, 6);

  // Blocker 1 & 2: Replay B16 against fresh dir -> must succeed AND write picks.json with 6 entries
  const freshReplayOut = join(dir, 'fresh-replay-out');
  await runSymbolsCli([
    '--mode', 'pick',
    '--job', sheet2.jobId,
    '--assignments', assignB16,
    '--input', inputPath,
    '--out', freshReplayOut,
    '--db', dbPath,
    '--artwork', artDir,
  ]);
  const freshPicks = z.record(z.string(), z.unknown()).parse(JSON.parse(readFileSync(join(freshReplayOut, 'picks.json'), 'utf8')));
  assert.equal(Object.keys(freshPicks).length, 6);

  // Blocker 4: custom settings with defaultSource: 'lifted', defaultFinish: 'none' governs CLI defaults without --mode or --finish
  const { createSymbolSettings } = await import('../../../libs/scenaria/symbols/index.ts');
  const liftedSettings = createSymbolSettings({ defaultSource: 'lifted', defaultFinish: 'none' });
  const liftedOut = join(dir, 'settings-lifted-out');
  await runSymbolsCli([
    '--input', inputPath,
    '--concept', conceptPng,
    '--board-region', '100,100,125,75',
    '--out', liftedOut,
    '--db', dbPath,
    '--artwork', artDir,
    '--comfy', endpoint,
  ], liftedSettings);
  assert.equal(existsSync(join(liftedOut, 'lift-finish.json')), true);
  const liftedFinish = z.object({ finishMode: z.literal('none') }).parse(
    JSON.parse(readFileSync(join(liftedOut, 'lift-finish.json'), 'utf8')),
  );
  assert.equal(liftedFinish.finishMode, 'none');

  // Settings follow-up: explicit --mode sheet with liftedSettings (defaultFinish: 'none') succeeds without --finish matched
  const sheetWithLiftedSettingsOut = join(dir, 'settings-sheet-override-out');
  await runSymbolsCli([
    '--mode', 'sheet',
    '--input', inputPath,
    '--concept', conceptPng,
    '--out', sheetWithLiftedSettingsOut,
    '--db', dbPath,
    '--artwork', artDir,
    '--comfy', endpoint,
  ], liftedSettings);
  assert.equal(existsSync(join(sheetWithLiftedSettingsOut, 'sheet-summary.json')), true);
});

void test('CLI blocks case-insensitive output collisions, rejects duplicate piece ownership regardless of picks.json, and enforces 8 MiB concept byte cap', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'scenaria-cli-r7-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, 'scenaria.sqlite');
  const artDir = join(dir, 'art');
  const inputPath = join(dir, 'input.json');
  writeFileSync(inputPath, JSON.stringify({ plan: samplePlan, look: sampleLook }));

  const conceptPng = join(dir, 'concept.png');
  const conceptBytes = await sharp({
    create: { width: 1152, height: 672, channels: 4, background: { r: 60, g: 80, b: 120, alpha: 1 } },
  }).png().toBuffer();
  writeFileSync(conceptPng, conceptBytes);

  const sixRgba = makeSolidRgba(1152, 672, 0, 0, 0, 0);
  for (let i = 0; i < 6; i++) {
    const col = i % 3;
    const row = Math.floor(i / 3);
    for (let y = 60 + row * 300; y < 220 + row * 300; y++) {
      for (let x = 80 + col * 360; x < 240 + col * 360; x++) {
        const idx = (y * 1152 + x) * 4;
        sixRgba[idx] = 200;
        sixRgba[idx + 1] = 100 + i * 20;
        sixRgba[idx + 2] = 60;
        sixRgba[idx + 3] = 255;
      }
    }
  }
  const sixPng = await sharp(sixRgba, { raw: { width: 1152, height: 672, channels: 4 } }).png().toBuffer();
  const { endpoint } = await startCliComfyDouble(t, { viewPng: sixPng });

  // Blocker 1: Case-insensitive collision guard protects pre-existing TRY-1/sheet-cut.png
  const collisionOut = join(dir, 'collision-out');
  mkdirSync(join(collisionOut, 'TRY-1'), { recursive: true });
  writeFileSync(join(collisionOut, 'TRY-1', 'sheet-cut.png'), 'do-not-overwrite');
  await assert.rejects(() => runSymbolsCli([
    '--mode', 'sheet',
    '--input', inputPath,
    '--concept', conceptPng,
    '--out', collisionOut,
    '--db', dbPath,
    '--artwork', artDir,
    '--comfy', endpoint,
  ]), /already contains/);
  assert.equal(readFileSync(join(collisionOut, 'TRY-1', 'sheet-cut.png'), 'utf8'), 'do-not-overwrite');

  // Blocker 3: Concept file > 8 MiB is rejected before decoding/publication
  const bigConceptPng = join(dir, 'big-concept.png');
  writeFileSync(bigConceptPng, Buffer.concat([conceptBytes, Buffer.alloc(8 * 1024 * 1024)]));
  await assert.rejects(() => runSymbolsCli([
    '--mode', 'sheet',
    '--input', inputPath,
    '--concept', bigConceptPng,
    '--out', join(dir, 'big-out'),
    '--db', dbPath,
    '--artwork', artDir,
    '--comfy', endpoint,
  ]), /8 MiB/);

  // Blocker 2: Assigning one piece index to two symbols in the same request is rejected both during completion and replay regardless of picks.json
  const sheetOut = join(dir, 'sheet-out');
  await runSymbolsCli([
    '--mode', 'sheet',
    '--input', inputPath,
    '--concept', conceptPng,
    '--out', sheetOut,
    '--db', dbPath,
    '--artwork', artDir,
    '--comfy', endpoint,
  ]);
  const sheetSummary = z.object({
    jobId: z.string(),
    result: z.object({ tries: z.array(z.object({ variantId: z.string() })) }),
  }).parse(JSON.parse(readFileSync(join(sheetOut, 'sheet-summary.json'), 'utf8')));
  const varA = sheetSummary.result.tries[0]!.variantId;
  const varB = sheetSummary.result.tries[1]!.variantId;

  const assignA5 = join(dir, 'a5.json');
  writeFileSync(assignA5, JSON.stringify({
    tryJobId: sheetSummary.jobId,
    tryVariantId: varA,
    assignments: samplePlan.symbols.slice(0, 5).map((s, idx) => ({ pieceIndex: idx, symbolId: s.id })),
  }));
  await runSymbolsCli([
    '--mode', 'pick',
    '--job', sheetSummary.jobId,
    '--assignments', assignA5,
    '--input', inputPath,
    '--out', sheetOut,
    '--db', dbPath,
    '--artwork', artDir,
  ]);

  // Conflict: B piece 5 assigned to both sym-1 and sym-6 during completion -> must reject
  const conflictB5Both = join(dir, 'conflict-b5-both.json');
  writeFileSync(conflictB5Both, JSON.stringify({
    tryJobId: sheetSummary.jobId,
    tryVariantId: varB,
    assignments: [
      { pieceIndex: 5, symbolId: samplePlan.symbols[0]!.id },
      { pieceIndex: 5, symbolId: samplePlan.symbols[5]!.id },
    ],
  }));
  await assert.rejects(() => runSymbolsCli([
    '--mode', 'pick',
    '--job', sheetSummary.jobId,
    '--assignments', conflictB5Both,
    '--input', inputPath,
    '--out', sheetOut,
    '--db', dbPath,
    '--artwork', artDir,
  ]), /already assigned/i);

  // Complete validly with B1 + B6, then replay conflictB5Both with picks.json present -> must ALSO reject!
  const validB16 = join(dir, 'valid-b16.json');
  writeFileSync(validB16, JSON.stringify({
    tryJobId: sheetSummary.jobId,
    tryVariantId: varB,
    assignments: [
      { pieceIndex: 0, symbolId: samplePlan.symbols[0]!.id },
      { pieceIndex: 5, symbolId: samplePlan.symbols[5]!.id },
    ],
  }));
  await runSymbolsCli([
    '--mode', 'pick',
    '--job', sheetSummary.jobId,
    '--assignments', validB16,
    '--input', inputPath,
    '--out', sheetOut,
    '--db', dbPath,
    '--artwork', artDir,
  ]);
  await assert.rejects(() => runSymbolsCli([
    '--mode', 'pick',
    '--job', sheetSummary.jobId,
    '--assignments', conflictB5Both,
    '--input', inputPath,
    '--out', sheetOut,
    '--db', dbPath,
    '--artwork', artDir,
  ]), /already assigned/i);

  // Also test 7-piece variant A: partial sym1..5 = A0..4, then same-variant sym1 = A6 (unused) + sym6 = A5 -> must reject
  const sevenRgba = makeSolidRgba(1152, 672, 0, 0, 0, 0);
  for (let i = 0; i < 7; i++) {
    const col = i % 4;
    const row = Math.floor(i / 4);
    for (let y = 60 + row * 300; y < 200 + row * 300; y++) {
      for (let x = 40 + col * 270; x < 180 + col * 270; x++) {
        const idx = (y * 1152 + x) * 4;
        sevenRgba[idx] = 200;
        sevenRgba[idx + 1] = 80 + i * 20;
        sevenRgba[idx + 2] = 60;
        sevenRgba[idx + 3] = 255;
      }
    }
  }
  const sevenPng = await sharp(sevenRgba, { raw: { width: 1152, height: 672, channels: 4 } }).png().toBuffer();
  const { endpoint: sevenEndpoint } = await startCliComfyDouble(t, { viewPng: sevenPng });
  const sevenOut = join(dir, 'seven-out');
  await runSymbolsCli([
    '--mode', 'sheet',
    '--input', inputPath,
    '--concept', conceptPng,
    '--out', sevenOut,
    '--db', dbPath,
    '--artwork', artDir,
    '--comfy', sevenEndpoint,
  ]);
  const sevenSummary = z.object({
    jobId: z.string(),
    result: z.object({ tries: z.array(z.object({ variantId: z.string() })) }),
  }).parse(JSON.parse(readFileSync(join(sevenOut, 'sheet-summary.json'), 'utf8')));
  const sevenVarA = sevenSummary.result.tries[0]!.variantId;
  const sevenA5 = join(dir, 'seven-a5.json');
  writeFileSync(sevenA5, JSON.stringify({
    tryJobId: sevenSummary.jobId,
    tryVariantId: sevenVarA,
    assignments: samplePlan.symbols.slice(0, 5).map((s, idx) => ({ pieceIndex: idx, symbolId: s.id })),
  }));
  await runSymbolsCli([
    '--mode', 'pick',
    '--job', sevenSummary.jobId,
    '--assignments', sevenA5,
    '--input', inputPath,
    '--out', sevenOut,
    '--db', dbPath,
    '--artwork', artDir,
  ]);
  const sevenConflict = join(dir, 'seven-conflict.json');
  writeFileSync(sevenConflict, JSON.stringify({
    tryJobId: sevenSummary.jobId,
    tryVariantId: sevenVarA,
    assignments: [
      { pieceIndex: 6, symbolId: samplePlan.symbols[0]!.id },
      { pieceIndex: 5, symbolId: samplePlan.symbols[5]!.id },
    ],
  }));
  await assert.rejects(() => runSymbolsCli([
    '--mode', 'pick',
    '--job', sevenSummary.jobId,
    '--assignments', sevenConflict,
    '--input', inputPath,
    '--out', sevenOut,
    '--db', dbPath,
    '--artwork', artDir,
  ]), /already picked/i);

  // 9. Shaped plan reports plain missingNames alongside IDs without shape text
  const shapedDir = mkdtempSync(join(tmpdir(), 'scenaria-cli-shaped-'));
  t.after(() => rmSync(shapedDir, { recursive: true, force: true }));
  const shapedInputPath = join(shapedDir, 'shaped-input.json');
  const shapedPlan = {
    ...samplePlan,
    symbols: samplePlan.symbols.map((s, idx) => idx === 5 ? { ...s, shape: 'a curved shell with ridges' } : s),
  };
  writeFileSync(shapedInputPath, JSON.stringify({ plan: shapedPlan, look: sampleLook, boardState: 'empty_reels', hasFigure: true }));
  const shapedOut = join(shapedDir, 'sheet-out');
  await runSymbolsCli([
    '--mode', 'sheet',
    '--comfy', endpoint,
    '--input', shapedInputPath,
    '--concept', conceptPng,
    '--out', shapedOut,
    '--db', join(shapedDir, 'db.sqlite'),
    '--artwork', join(shapedDir, 'art'),
  ]);
  const shapedSummary = z.object({
    jobId: z.string(),
    prompt: z.string(),
    result: z.object({ tries: z.array(z.object({ variantId: z.string() })) }),
  }).parse(JSON.parse(readFileSync(join(shapedOut, 'sheet-summary.json'), 'utf8')));
  assert.match(shapedSummary.prompt, /shaped like a curved shell with ridges/);
  const shapedAssign = join(shapedDir, 'assign-5.json');
  writeFileSync(shapedAssign, JSON.stringify({
    tryJobId: shapedSummary.jobId,
    tryVariantId: shapedSummary.result.tries[0]!.variantId,
    assignments: shapedPlan.symbols.slice(0, 5).map((s, idx) => ({ pieceIndex: idx, symbolId: s.id })),
  }));
  await runSymbolsCli([
    '--mode', 'pick',
    '--job', shapedSummary.jobId,
    '--assignments', shapedAssign,
    '--input', shapedInputPath,
    '--out', shapedOut,
    '--db', join(shapedDir, 'db.sqlite'),
    '--artwork', join(shapedDir, 'art'),
  ]);
  const shapedStatus = z.object({
    complete: z.boolean(),
    missing: z.array(z.string()),
    missingNames: z.array(z.string()),
  }).parse(JSON.parse(readFileSync(join(shapedOut, 'pick-status.json'), 'utf8')));
  assert.equal(shapedStatus.complete, false);
  assert.deepEqual(shapedStatus.missing, [shapedPlan.symbols[5]!.id]);
  assert.deepEqual(shapedStatus.missingNames, [shapedPlan.symbols[5]!.name]);
  assert.equal(shapedStatus.missingNames[0]!.includes('shaped like'), false);
});
