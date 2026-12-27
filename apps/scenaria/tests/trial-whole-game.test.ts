import assert from 'node:assert/strict';
import { existsSync, globSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import sharp from 'sharp';
import { z } from 'zod';
import {
  checkComfyModels,
  classifyGuideReelEdge,
  computeInputHash,
  defaultCases,
  defaultCriteria,
  generateComparisonHtml,
  InputMismatchError,
  measureGuideAndReels,
  measureOutsideMask,
  measureReassemblyDiff,
  MissingModelsError,
  PassCriteria,
  part1Steps,
  part2Steps,
  pondAllowedPart2Steps,
  recordCriteria,
  runTrialWholeGame,
  saveHumanJudgments,
  stepsForCase,
  type CaseSpec,
  type HumanJudgment,
  type TrialInputs,
} from '../tools/trial-whole-game.ts';

function tempDir(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'scenaria-wg-trial-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function solidPng(width: number, height: number, rgba: readonly [number, number, number, number], textChunk?: string) {
  const buf = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    buf[i * 4] = rgba[0];
    buf[i * 4 + 1] = rgba[1];
    buf[i * 4 + 2] = rgba[2];
    buf[i * 4 + 3] = rgba[3];
  }
  const pipeline = sharp(buf, { raw: { width, height, channels: 4 } });
  if (textChunk) {
    return pipeline.png({ compressionLevel: 0 }).withMetadata({ exif: { IFD0: { ImageDescription: textChunk } } }).toBuffer();
  }
  return pipeline.png().toBuffer();
}

function paintRgba(width: number, height: number, at: (x: number, y: number) => readonly [number, number, number, number]) {
  const out = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const [r, g, b, a] = at(x, y);
      out[idx] = r;
      out[idx + 1] = g;
      out[idx + 2] = b;
      out[idx + 3] = a;
    }
  }
  return out;
}

type StandInOptions = {
  availableModels: Record<string, string[]>;
  failOnPromptCall?: number;
  failStepForSet1?: string;
  pngBuffer: Buffer;
};

async function startComfyStandIn(t: TestContext, options: StandInOptions) {
  let promptCalls = 0;
  let uploadCalls = 0;
  const queuedPrompts: Array<{ clientId: string; graph: Record<string, unknown> }> = [];
  const history = new Map<string, { png: Buffer; seconds: number }>();

  const readBody = (req: IncomingMessage) => new Promise<Buffer>((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    req.on('data', (chunk: Uint8Array) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });

  const handleRequest = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const json = (status: number, data: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };

    if (req.method === 'GET' && url.pathname.startsWith('/models/')) {
      const folder = url.pathname.slice('/models/'.length);
      return json(200, options.availableModels[folder] ?? []);
    }
    if (req.method === 'GET' && url.pathname === '/system_stats') {
      return json(200, { system: { ram_total: 32_000_000_000 }, devices: [{ vram_total: 12_000_000_000, vram_free: 4_500_000_000 }] });
    }
    if (req.method === 'POST' && url.pathname === '/upload/image') {
      await readBody(req);
      uploadCalls++;
      return json(200, { name: 'uploaded.png', subfolder: '', type: 'input' });
    }
    if (req.method === 'POST' && url.pathname === '/prompt') {
      promptCalls++;
      const payload = z.object({
        client_id: z.string(),
        prompt: z.record(z.string(), z.unknown()),
      }).parse(JSON.parse((await readBody(req)).toString('utf8')));
      queuedPrompts.push({ clientId: payload.client_id, graph: payload.prompt });
      if (options.failOnPromptCall && promptCalls === options.failOnPromptCall) {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end('Simulated transient host interruption');
        return;
      }
      const promptId = `00000000-0000-4000-8000-${String(promptCalls).padStart(12, '0')}`;
      const shouldFail = options.failStepForSet1 && payload.client_id.includes(options.failStepForSet1) && payload.client_id.includes('_set1_');
      if (shouldFail) {
        history.set(promptId, { png: options.pngBuffer, seconds: 0 });
        return json(200, { prompt_id: promptId });
      }
      history.set(promptId, { png: options.pngBuffer, seconds: 1.25 });
      return json(200, { prompt_id: promptId });
    }
    if (req.method === 'GET' && url.pathname.startsWith('/history/')) {
      const id = url.pathname.slice('/history/'.length);
      const entry = history.get(id);
      if (!entry) return json(200, {});
      if (entry.seconds === 0) {
        return json(200, {
          [id]: {
            status: { status_str: 'error', messages: [] },
            outputs: {},
          },
        });
      }
      return json(200, {
        [id]: {
          status: {
            status_str: 'success',
            messages: [
              ['execution_start', { timestamp: 1000 }],
              ['execution_success', { timestamp: 1000 + entry.seconds * 1000 }],
            ],
          },
          outputs: {
            '8': { images: [{ filename: `${id}.png`, subfolder: '', type: 'output' }] },
          },
        },
      });
    }
    if (req.method === 'GET' && url.pathname === '/view') {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end(options.pngBuffer);
      return;
    }
    res.writeHead(404);
    res.end('Not found');
  };

  const server = createServer((req, res) => {
    void handleRequest(req, res);
  });

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return {
    origin: `http://127.0.0.1:${address.port}`,
    get promptCalls() { return promptCalls; },
    get uploadCalls() { return uploadCalls; },
    queuedPrompts,
  };
}

function allRequiredModels(): Record<string, string[]> {
  return {
    checkpoints: ['flux1-dev-fp8.safetensors'],
    diffusion_models: [
      'flux1-dev-kontext_fp8_scaled.safetensors',
      'z-image-turbo-fp8.safetensors',
      'z-image-turbo-fun-controlnet.safetensors',
      'flux2-klein-4b.safetensors',
      'qwen-image-2512-gguf.gguf',
      'qwen-image-edit-2511-gguf.gguf',
      'qwen-image-edit-2511-lightning-4step.safetensors',
    ],
    text_encoders: ['t5xxl_fp8_e4m3fn.safetensors', 'qwen_2.5_vl_7b_fp8_scaled.safetensors'],
    vae: ['ae.safetensors', 'qwen_image_vae.safetensors'],
    upscale_models: ['4x-UltraSharp.pth', '4xNomos2_realplksr_dysample.pth', '4xNomos8kHAT-L_otf.pth'],
    rmbg: ['BiRefNet/BiRefNet-general.safetensors'],
    sams: ['sam3.1.pt'],
  };
}

void test('criteria are recorded before runs with exact Slice 3 thresholds', async t => {
  const dir = tempDir(t);
  const path = await recordCriteria(dir, defaultCriteria);
  assert.ok(existsSync(path));
  const saved = PassCriteria.parse(JSON.parse(await readFile(path, 'utf8')));
  assert.equal(saved.maxWindowEdgeErrorPx, 8);
  assert.equal(saved.minWindowOpenWidthShare, 0.8);
  assert.equal(saved.minWindowOpenHeightShare, 0.75);
  assert.equal(saved.minOpeningHeightShare, 0.58);
  assert.equal(saved.minOpeningWidthPerColShare, 0.11);
  assert.equal(saved.maxOpeningWidthShare, 0.55);
  assert.equal(saved.maxReassembledDiff, 3.1);
  assert.equal(saved.minUsableTriesPerCase, 1);
  assert.equal(saved.maxUsableDropVsBaseline, 1);
  assert.equal(saved.logoSpellingIsPassMark, false);
});

void test('four-case matrix applies pond exceptions and matches seeds/words across sets', () => {
  const cases = defaultCases();
  assert.equal(cases.length, 4);
  const pond = cases.find(c => c.id === 'pond');
  assert.ok(pond);
  assert.equal(pond.isPond, true);

  const dark = cases.find(c => c.id === 'dark-realistic');
  assert.ok(dark);
  assert.deepEqual(stepsForCase(dark, 'part2'), [...part2Steps]);
  assert.deepEqual(stepsForCase(pond, 'part2'), [...pondAllowedPart2Steps]);
  assert.ok(!stepsForCase(pond, 'part2').includes('concept-guide'));
  assert.ok(!stepsForCase(pond, 'part2').includes('symbol-sheet'));
  assert.ok(stepsForCase(pond, 'part2').includes('hidden-part'));
  assert.ok(stepsForCase(pond, 'part2').includes('enlarge'));
  assert.equal(part1Steps.length, 4);
});

void test('missing models are named explicitly without triggering downloads or prompts', async t => {
  const png = await solidPng(64, 64, [20, 30, 40, 255]);
  const models = allRequiredModels();
  models.upscale_models = ['4x-UltraSharp.pth']; // omit 4xNomos2_realplksr_dysample.pth
  const host = await startComfyStandIn(t, { availableModels: models, pngBuffer: png });

  await assert.rejects(
    () => checkComfyModels(host.origin, ['4xNomos2_realplksr_dysample.pth', 'flux2-klein-4b.safetensors']),
    (err: unknown) => {
      assert.ok(err instanceof MissingModelsError);
      assert.deepEqual(err.missing, ['4xNomos2_realplksr_dysample.pth']);
      assert.match(err.message, /4xNomos2_realplksr_dysample\.pth/);
      return true;
    },
  );
  assert.equal(host.promptCalls, 0);
});

void test('synthetic metrics compute exact known answers including guide reel edge classification', () => {
  const size = { width: 100, height: 100 };
  const before = paintRgba(100, 100, () => [50, 50, 50, 255]);
  const after = paintRgba(100, 100, (x, y) => (x < 10 && y < 10 ? [70, 50, 50, 255] : [50, 50, 50, 255]));
  const mask = new Uint8Array(100 * 100);
  // Mask covers x < 5, y < 10 (50 pixels); altered outside mask is x in [5..9], y < 10 (50 pixels with +20 on R = 20/3 per pixel).
  for (let y = 0; y < 10; y++) {
    for (let x = 0; x < 5; x++) mask[y * 100 + x] = 255;
  }
  const outside = measureOutsideMask(before, after, mask, size);
  assert.equal(outside.outsidePixels, 9950);
  assert.equal(outside.changedPixels, 50);
  assert.ok(Math.abs(outside.meanAbsDiff - (50 * (20 / 3)) / 9950) < 1e-6);

  const reassembledGood = paintRgba(100, 100, () => [52, 50, 50, 255]);
  const diffGood = measureReassemblyDiff(before, reassembledGood, size);
  assert.ok(Math.abs(diffGood - 2 / 3) < 1e-6);
  assert.ok(diffGood <= defaultCriteria.maxReassembledDiff);

  const guide = {
    columns: 5,
    rows: 3,
    opening: { x: 20, y: 15, width: 60, height: 60 },
    cells: [{ x: 20, y: 15, width: 12, height: 20 }],
  };
  const measured = measureGuideAndReels(guide, [{ x: 21, y: 16, width: 10, height: 18 }], guide.opening, size, defaultCriteria);
  assert.equal(measured.maxEdgeErrorPx, 1);
  assert.ok(measured.openingMeetsStartSize);
  assert.ok(measured.windowsMeetsOpenShare);
  assert.ok(measured.usable);

  // Synthetic bounded vs bottom-unbounded concept around guideOpening [20..80, 15..75]
  const boundedImg = paintRgba(100, 100, (x, y) => {
    const inPanel = x >= 20 && x < 80 && y >= 15 && y < 75;
    return inPanel ? [25, 25, 30, 255] : [180, 160, 120, 255];
  });
  const boundedRes = classifyGuideReelEdge(boundedImg, size, guide.opening);
  assert.equal(boundedRes.bounded, true);
  assert.deepEqual(boundedRes.missingSides, []);

  const openBottomImg = paintRgba(100, 100, (x, y) => {
    const inPanelOrOpenBottom = x >= 20 && x < 80 && y >= 15;
    return inPanelOrOpenBottom ? [25, 25, 30, 255] : [180, 160, 120, 255];
  });
  const openBottomRes = classifyGuideReelEdge(openBottomImg, size, guide.opening);
  assert.equal(openBottomRes.bounded, false);
  assert.ok(openBottomRes.missingSides.includes('bottom'));
});

void test('host integration runs against stand-in, strips metadata, gates set 2 conditionally, and resumes durably', async t => {
  const dir = tempDir(t);
  const pngWithMeta = await solidPng(64, 64, [40, 60, 80, 255], '{"workflow":"private_secret"}');
  const conceptFile = join(dir, 'pond.png');
  await writeFile(conceptFile, pngWithMeta);

  const testCases: CaseSpec[] = [
    {
      id: 'dark-realistic',
      title: 'Dark Realistic',
      style: 'dark realistic',
      prompt: 'Dark temple ruins with stone frame',
      grid: { columns: 5, rows: 3 },
      windowKind: 'per-cell',
      isPond: false,
    },
    {
      id: 'pond',
      title: 'Garden Pond',
      style: 'garden pond',
      prompt: 'Carved wood frame over garden pond',
      grid: { columns: 5, rows: 3 },
      windowKind: 'single',
      isPond: true,
      conceptPicturePath: conceptFile,
    },
  ];

  const inputs: TrialInputs = {
    seeds: [101],
    cases: testCases,
    part1Steps: ['reel-area', 'remove-frame'],
    part2Steps: ['concept-guide', 'find-cut'],
  };

  // First run: fail transiently on prompt call #3 to test resumability, and fail Set 1 on remove-frame to trigger conditional Set 2.
  const host1 = await startComfyStandIn(t, {
    availableModels: allRequiredModels(),
    failOnPromptCall: 3,
    failStepForSet1: 'remove-frame',
    pngBuffer: pngWithMeta,
  });

  const outDir = join(dir, 'out');
  await assert.rejects(() => runTrialWholeGame({ comfyOrigin: host1.origin, outDir, inputs, part: 'part1' }));
  const callsBeforeResume = host1.promptCalls;
  assert.equal(callsBeforeResume, 3);

  // Resume on a healthy host: should NOT repeat the 2 already-completed tries!
  const host2 = await startComfyStandIn(t, {
    availableModels: allRequiredModels(),
    failStepForSet1: 'remove-frame',
    pngBuffer: pngWithMeta,
  });

  const report1 = await runTrialWholeGame({ comfyOrigin: host2.origin, outDir, inputs, part: 'part1' });
  // Part 1 has 2 cases * 2 steps * 1 seed: baseline + set1 = 8 tries, plus conditional set2 ONLY for remove-frame (2 cases * 1 step * 1 seed = 2 tries) => 10 total tries.
  // 2 completed in run 1, so run 2 should make 8 prompt calls.
  assert.equal(host2.promptCalls, 8);
  assert.equal(report1.part1.set2TriggeredSteps.includes('remove-frame'), true);
  assert.equal(report1.part1.set2TriggeredSteps.includes('reel-area'), false);

  // Verify PNG metadata was stripped from saved try
  const savedPngPath = join(outDir, 'tries', 'part1', 'baseline', 'dark-realistic', 'reel-area', '101-0.png');
  assert.ok(existsSync(savedPngPath));
  const savedText = (await readFile(savedPngPath)).toString('latin1');
  assert.ok(!savedText.includes('private_secret'));

  // Verify input identity mismatch refuses to mix runs
  const alteredInputs: TrialInputs = { ...inputs, seeds: [999] };
  assert.notEqual(computeInputHash(inputs), computeInputHash(alteredInputs));
  await assert.rejects(
    () => runTrialWholeGame({ comfyOrigin: host2.origin, outDir, inputs: alteredInputs, part: 'part1' }),
    (err: unknown) => err instanceof InputMismatchError,
  );

  // Run Part 2 and verify pond skips concept-guide
  const report2 = await runTrialWholeGame({ comfyOrigin: host2.origin, outDir, inputs, part: 'all' });
  const pondConceptTries = report2.part2.results.filter(r => r.caseId === 'pond' && r.step === 'concept-guide');
  assert.equal(pondConceptTries.length, 0);

  // Record independent human judgments and generate private comparison page
  const judgments: HumanJudgment[] = [
    {
      caseId: 'dark-realistic',
      step: 'empty-host',
      modelSet: 'set1',
      seed: 101,
      emptiedBackgroundUsable: true,
      marginSeamsClean: true,
      piecesStandClear: true,
      facesClearAfterEnlarge: true,
      logoSpellingNote: 'n/a',
      notes: 'Clean empty panel behind frame.',
    },
  ];
  await saveHumanJudgments(outDir, judgments);
  const htmlPath = await generateComparisonHtml(outDir, report2, judgments);
  assert.ok(existsSync(htmlPath));
  const html = await readFile(htmlPath, 'utf8');
  assert.match(html, /Slice 12/);
  assert.match(html, /Dark Realistic/);
  assert.match(html, /Garden Pond/);
  assert.match(html, /Clean empty panel behind frame/);
});

void test('app and libs never import trial-whole-game and trial-whole-game does not import reel-art', () => {
  const root = join(import.meta.dirname, '..', '..', '..');
  const files = globSync(['apps/scenaria/{api,hosted,studio,worker}/**/*.{ts,tsx}', 'libs/scenaria/**/*.{ts,tsx}'], { cwd: root });
  assert.deepEqual(files.filter(file => /trial-whole-game/.test(readFileSync(join(root, file), 'utf8'))), []);
  const toolSource = readFileSync(join(root, 'apps/scenaria/tools/trial-whole-game.ts'), 'utf8');
  assert.ok(!/reel-art/.test(toolSource));
});
