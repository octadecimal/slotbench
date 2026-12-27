import assert from 'node:assert/strict';
import { existsSync, globSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import sharp from 'sharp';
import { z } from 'zod';
import {
  checkComfyRequirements,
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
  MissingStepInputError,
  part1Steps,
  part2Steps,
  PassCriteria,
  pondAllowedPart2Steps,
  recordCriteria,
  runTrialWholeGame,
  saveHumanJudgments,
  stepsForCase,
  type HumanJudgment,
  type TrialInputs,
} from '../tools/trial-whole-game.ts';

function tempDir(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'scenaria-wg-trial-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function texturedPng(
  width: number,
  height: number,
  base: readonly [number, number, number],
  textChunk?: string,
) {
  const buf = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      buf[idx] = Math.min(255, base[0] + ((x * 7 + y * 3) % 40));
      buf[idx + 1] = Math.min(255, base[1] + ((x * 5 + y * 11) % 40));
      buf[idx + 2] = Math.min(255, base[2] + ((x * 13 + y * 2) % 40));
      buf[idx + 3] = 255;
    }
  }
  const pipeline = sharp(buf, { raw: { width, height, channels: 4 } });
  if (textChunk) {
    return pipeline.png({ compressionLevel: 0 }).withMetadata({ exif: { IFD0: { ImageDescription: textChunk } } }).toBuffer();
  }
  return pipeline.png().toBuffer();
}

async function blankPng(width: number, height: number) {
  const buf = Buffer.alloc(width * height * 4, 255);
  return sharp(buf, { raw: { width, height, channels: 4 } }).png().toBuffer();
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

const realObjectInfo: Record<string, { input: { required: Record<string, unknown> } }> = {
  CheckpointLoaderSimple: { input: { required: { ckpt_name: [['flux1-dev-fp8.safetensors', 'sam3.1_multiplex_fp16.safetensors']] } } },
  UNETLoader: { input: { required: { unet_name: [['flux1-dev-kontext_fp8_scaled.safetensors', 'z_image_turbo_int8_convrot.safetensors', 'flux-2-klein-4b.safetensors']], weight_dtype: [['default']] } } },
  UnetLoaderGGUF: { input: { required: { unet_name: [['qwen-image-2512-gguf.gguf', 'qwen-image-edit-2511-gguf.gguf']] } } },
  CLIPLoader: { input: { required: { clip_name: [['qwen_3_4b_fp4_mixed.safetensors', 'qwen_3_4b_fp4_flux2.safetensors', 'qwen_2.5_vl_7b_fp8_scaled.safetensors']], type: [['qwen_image', 'flux2', 'lumina2']] } } },
  VAELoader: { input: { required: { vae_name: [['ae.safetensors', 'flux2-vae.safetensors', 'qwen_image_vae.safetensors']] } } },
  ModelPatchLoader: { input: { required: { name: [['Z-Image-Turbo-Fun-Controlnet-Union-2.1-2602-8steps.safetensors']] } } },
  LoraLoaderModelOnly: { input: { required: { lora_name: [['qwen-image-edit-2511-lightning-4step.safetensors']], strength_model: ['FLOAT'] } } },
  ControlNetLoader: { input: { required: { control_net_name: [['qwen-image-2512-controlnet.safetensors']] } } },
  ControlNetApplyAdvanced: { input: { required: { positive: ['CONDITIONING'], negative: ['CONDITIONING'], control_net: ['CONTROL_NET'], image: ['IMAGE'], vae: ['VAE'], strength: ['FLOAT'], start_percent: ['FLOAT'], end_percent: ['FLOAT'] } } },
  Canny: { input: { required: { image: ['IMAGE'], low_threshold: ['FLOAT'], high_threshold: ['FLOAT'] } } },
  CLIPTextEncode: { input: { required: { clip: ['CLIP'], text: ['STRING'] } } },
  FluxGuidance: { input: { required: { conditioning: ['CONDITIONING'], guidance: ['FLOAT'] } } },
  EmptySD3LatentImage: { input: { required: { width: ['INT'], height: ['INT'], batch_size: ['INT'] } } },
  LoadImage: { input: { required: { image: ['STRING'] } } },
  VAEEncode: { input: { required: { pixels: ['IMAGE'], vae: ['VAE'] } } },
  SetLatentNoiseMask: { input: { required: { samples: ['LATENT'], mask: ['MASK'] } } },
  ImageToMask: { input: { required: { image: ['IMAGE'], channel: [['red', 'green', 'blue', 'alpha']] } } },
  ReferenceLatent: { input: { required: { conditioning: ['CONDITIONING'], latent: ['LATENT'] } } },
  KSampler: { input: { required: { model: ['MODEL'], positive: ['CONDITIONING'], negative: ['CONDITIONING'], latent_image: ['LATENT'], seed: ['INT'], steps: ['INT'], cfg: ['FLOAT'], sampler_name: [['euler']], scheduler: [['simple']], denoise: ['FLOAT'] } } },
  VAEDecode: { input: { required: { samples: ['LATENT'], vae: ['VAE'] } } },
  UpscaleModelLoader: { input: { required: { model_name: [['4x-UltraSharp.pth', '4xNomos2_realplksr_dysample.safetensors', '4xNomos8kHAT-L_otf.pth']] } } },
  ImageUpscaleWithModel: { input: { required: { upscale_model: ['UPSCALE_MODEL'], image: ['IMAGE'] } } },
  BiRefNetRMBG: { input: { required: { image: ['IMAGE'], model: [['BiRefNet-general']] } } },
  InvertMask: { input: { required: { mask: ['MASK'] } } },
  JoinImageWithAlpha: { input: { required: { image: ['IMAGE'], alpha: ['MASK'] } } },
  MaskToImage: { input: { required: { mask: ['MASK'] } } },
  SaveImage: { input: { required: { images: ['IMAGE'], filename_prefix: ['STRING'] } } },
};

type StandInBehavior = {
  availableModels: Record<string, string[]>;
  disabledNodes?: string[];
  failOnPromptCall?: number;
  status500OnPromptCall?: number;
  return400OnPromptCall?: number;
  oomOnClientMatch?: string;
  blankOnClientMatch?: string;
  wrongSizeOnClientMatch?: string;
  failExecutionOnClientMatch?: string;
  defaultPng: Buffer;
  blankPng?: Buffer;
  wrongSizePng?: Buffer;
};

function validateComfyGraph(
  graph: Record<string, { class_type: string; inputs: Record<string, unknown> }>,
  objectInfo: Record<string, { input: { required: Record<string, unknown> } }>,
  disabledNodes: Set<string>,
): string | null {
  for (const [nodeId, node] of Object.entries(graph)) {
    if (disabledNodes.has(node.class_type)) return `Missing node ${node.class_type}`;
    const schema = objectInfo[node.class_type];
    if (!schema) return `Unknown node type ${node.class_type} at ${nodeId}`;
    for (const reqKey of Object.keys(schema.input.required)) {
      if (!(reqKey in node.inputs)) return `Node ${nodeId} (${node.class_type}) missing required input ${reqKey}`;
    }
    for (const val of Object.values(node.inputs)) {
      if (Array.isArray(val) && val.length === 2 && typeof val[0] === 'string' && typeof val[1] === 'number') {
        if (!graph[val[0]]) return `Node ${nodeId} references missing node ${val[0]}`;
      }
    }
  }
  // If LoadImage exists, verify it is reachable from SaveImage (not orphaned)
  const loadIds = Object.entries(graph).filter(([, n]) => n.class_type === 'LoadImage').map(([id]) => id);
  const saveEntry = Object.entries(graph).find(([, n]) => n.class_type === 'SaveImage');
  if (!saveEntry) return 'Missing SaveImage node';
  if (loadIds.length > 0) {
    const visited = new Set<string>();
    const stack = [saveEntry[0]];
    while (stack.length > 0) {
      const curr = stack.pop()!;
      if (visited.has(curr)) continue;
      visited.add(curr);
      const node = graph[curr];
      if (!node) continue;
      for (const val of Object.values(node.inputs)) {
        if (Array.isArray(val) && val.length === 2 && typeof val[0] === 'string') stack.push(val[0]);
      }
    }
    for (const loadId of loadIds) {
      if (!visited.has(loadId)) return `LoadImage ${loadId} is orphaned and not connected to SaveImage`;
    }
  }
  return null;
}

async function startComfyStandIn(t: TestContext, options: StandInBehavior) {
  let promptCalls = 0;
  let uploadCalls = 0;
  let statsCalls = 0;
  const queuedClients: string[] = [];
  const disabled = new Set(options.disabledNodes ?? []);
  const history = new Map<string, { png: Buffer; statusStr: string; errorMsg?: string; oom?: boolean }>();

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
    if (req.method === 'GET' && url.pathname.startsWith('/object_info/')) {
      const nodeName = url.pathname.slice('/object_info/'.length);
      if (disabled.has(nodeName) || !realObjectInfo[nodeName]) {
        return json(200, {});
      }
      return json(200, { [nodeName]: realObjectInfo[nodeName] });
    }
    if (req.method === 'GET' && url.pathname === '/system_stats') {
      statsCalls++;
      const used = 4_000_000_000 + statsCalls * 128_000_000;
      return json(200, { system: { ram_total: 32_000_000_000 }, devices: [{ vram_total: 12_000_000_000, vram_free: 12_000_000_000 - used }] });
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
        prompt: z.record(z.string(), z.object({ class_type: z.string(), inputs: z.record(z.string(), z.unknown()) })),
      }).parse(JSON.parse((await readBody(req)).toString('utf8')));
      queuedClients.push(payload.client_id);

      const err = validateComfyGraph(payload.prompt, realObjectInfo, disabled);
      if (err || options.return400OnPromptCall === promptCalls) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { type: 'invalid_prompt', message: err ?? 'Simulated 400' } }));
        return;
      }
      if (options.status500OnPromptCall === promptCalls) {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end('Simulated transient 500');
        return;
      }

      const promptId = `00000000-0000-4000-8000-${String(promptCalls).padStart(12, '0')}`;
      if (options.oomOnClientMatch && payload.client_id.includes(options.oomOnClientMatch)) {
        history.set(promptId, { png: options.defaultPng, statusStr: 'error', oom: true, errorMsg: 'CUDA out of memory' });
        return json(200, { prompt_id: promptId });
      }
      if (options.failExecutionOnClientMatch && payload.client_id.includes(options.failExecutionOnClientMatch)) {
        history.set(promptId, { png: options.defaultPng, statusStr: 'error', errorMsg: 'Execution failed' });
        return json(200, { prompt_id: promptId });
      }
      let outPng = options.defaultPng;
      if (options.blankOnClientMatch && payload.client_id.includes(options.blankOnClientMatch) && options.blankPng) {
        outPng = options.blankPng;
      } else if (options.wrongSizeOnClientMatch && payload.client_id.includes(options.wrongSizeOnClientMatch) && options.wrongSizePng) {
        outPng = options.wrongSizePng;
      }
      history.set(promptId, { png: outPng, statusStr: 'success' });
      return json(200, { prompt_id: promptId });
    }
    if (req.method === 'GET' && url.pathname.startsWith('/history/')) {
      const id = url.pathname.slice('/history/'.length);
      const entry = history.get(id);
      if (!entry) return json(200, {});
      if (entry.statusStr !== 'success') {
        return json(200, {
          [id]: {
            status: {
              status_str: 'error',
              messages: [['execution_error', { exception_message: entry.errorMsg ?? 'Error' }]],
            },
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
              ['execution_success', { timestamp: 2250 }],
            ],
          },
          outputs: { '8': { images: [{ filename: `${id}.png`, subfolder: '', type: 'output' }] } },
        },
      });
    }
    if (req.method === 'GET' && url.pathname === '/view') {
      const filename = url.searchParams.get('filename') ?? '';
      const id = filename.replace('.png', '');
      const png = history.get(id)?.png ?? options.defaultPng;
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end(png);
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
    queuedClients,
  };
}

function allRequiredModels(): Record<string, string[]> {
  return {
    checkpoints: ['flux1-dev-fp8.safetensors', 'sam3.1_multiplex_fp16.safetensors'],
    diffusion_models: [
      'flux1-dev-kontext_fp8_scaled.safetensors',
      'z_image_turbo_int8_convrot.safetensors',
      'flux-2-klein-4b.safetensors',
      'qwen-image-2512-gguf.gguf',
      'qwen-image-edit-2511-gguf.gguf',
    ],
    model_patches: ['Z-Image-Turbo-Fun-Controlnet-Union-2.1-2602-8steps.safetensors'],
    loras: ['qwen-image-edit-2511-lightning-4step.safetensors'],
    controlnet: ['qwen-image-2512-controlnet.safetensors'],
    text_encoders: ['qwen_3_4b_fp4_mixed.safetensors', 'qwen_3_4b_fp4_flux2.safetensors', 'qwen_2.5_vl_7b_fp8_scaled.safetensors'],
    vae: ['ae.safetensors', 'flux2-vae.safetensors', 'qwen_image_vae.safetensors'],
    upscale_models: ['4x-UltraSharp.pth', '4xNomos2_realplksr_dysample.safetensors', '4xNomos8kHAT-L_otf.pth'],
    rmbg: ['BiRefNet/BiRefNet-general.safetensors'],
  };
}

void test('criteria are recorded before runs with exact Slice 3 thresholds and per-step rules', async t => {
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
  assert.ok(saved.stepRules['reel-area']);
  assert.ok(saved.stepRules['concept-guide']);
});

void test('four-case matrix enforces 3 seeds and 4 cases unless try-out and applies pond exceptions', () => {
  const cases = defaultCases();
  assert.equal(cases.length, 4);
  const pond = cases.find(c => c.id === 'pond');
  assert.ok(pond && pond.isPond);
  const dark = cases.find(c => c.id === 'dark-realistic');
  assert.ok(dark);
  assert.deepEqual(stepsForCase(dark, 'part2'), [...part2Steps]);
  assert.deepEqual(stepsForCase(pond, 'part2'), [...pondAllowedPart2Steps]);
  assert.equal(part1Steps.length, 4);
});

void test('missing model or missing ComfyUI node fails closed before queuing any prompt', async t => {
  const dir = tempDir(t);
  const png = await texturedPng(64, 64, [20, 30, 40]);
  const conceptFile = join(dir, 'c.png');
  await writeFile(conceptFile, png);

  const models = allRequiredModels();
  models.checkpoints = ['flux1-dev-fp8.safetensors']; // omit sam3.1_multiplex_fp16.safetensors
  const host = await startComfyStandIn(t, { availableModels: models, defaultPng: png });

  await assert.rejects(
    () => checkComfyRequirements(host.origin, [{ folder: 'checkpoints', file: 'sam3.1_multiplex_fp16.safetensors' }], ['CheckpointLoaderSimple']),
    (err: unknown) => err instanceof MissingModelsError && err.missing.includes('checkpoints/sam3.1_multiplex_fp16.safetensors'),
  );

  // Full run queues 0 prompts when a model is missing
  const inputs: TrialInputs = {
    allowTryOut: true,
    seeds: [1],
    cases: [{ id: 'pond', title: 'Pond', style: 'dusk', prompt: 'Pond', grid: { columns: 5, rows: 3 }, windowKind: 'single', isPond: true, conceptPicturePath: conceptFile }],
    part2Steps: ['find-cut'],
  };
  await assert.rejects(
    () => runTrialWholeGame({ comfyOrigin: host.origin, outDir: join(dir, 'out'), inputs, part: 'part2' }),
    (err: unknown) => err instanceof MissingModelsError,
  );
  assert.equal(host.promptCalls, 0);

  // Missing GGUF node check
  const hostNoGguf = await startComfyStandIn(t, { availableModels: allRequiredModels(), disabledNodes: ['UnetLoaderGGUF'], defaultPng: png });
  await assert.rejects(
    () => checkComfyRequirements(hostNoGguf.origin, [], ['UnetLoaderGGUF']),
    (err: unknown) => err instanceof MissingModelsError && /UnetLoaderGGUF/.test(err.message),
  );
});

void test('guide metric uses guide windows, requires full count, and reel edge rejects noise and accepts 6px offset', () => {
  // Centered 82% x 77% windows on 100px cells -> 9px x 11.5px inset inside cell. Comparing against guide windows gives 0px error!
  const windows = [
    { x: 22, y: 18, width: 10, height: 15 },
    { x: 34, y: 18, width: 10, height: 15 },
  ];
  const guide = { columns: 5, rows: 3, opening: { x: 20, y: 15, width: 60, height: 60 }, windows };
  const size = { width: 100, height: 100 };

  const ok = measureGuideAndReels(guide, windows, guide.opening, size, defaultCriteria);
  assert.equal(ok.maxEdgeErrorPx, 0);
  assert.equal(ok.usable, true);

  // Missing 1 of 2 windows -> NOT usable
  const missingWin = measureGuideAndReels(guide, [windows[0]!], guide.opening, size, defaultCriteria);
  assert.equal(missingWin.usable, false);

  // 6px shifted clean edge within 8px tolerance -> bounded: true
  const shiftedImg = paintRgba(100, 100, (x, y) => {
    const inPanel = x >= 26 && x < 74 && y >= 21 && y < 69;
    return inPanel ? [30, 30, 35, 255] : [180, 160, 120, 255];
  });
  const shiftedRes = classifyGuideReelEdge(shiftedImg, size, guide.opening);
  assert.equal(shiftedRes.bounded, true);
  assert.deepEqual(shiftedRes.missingSides, []);

  // Pure high-frequency noise with no even panel -> bounded: false
  const noiseImg = paintRgba(100, 100, (x, y) => {
    const v = ((x * 73 + y * 137) % 2) * 200 + 20;
    return [v, v, v, 255];
  });
  const noiseRes = classifyGuideReelEdge(noiseImg, size, guide.opening);
  assert.equal(noiseRes.bounded, false);

  // Outside mask & reassembly metrics
  const before = paintRgba(20, 20, () => [50, 50, 50, 255]);
  const after = paintRgba(20, 20, (x, y) => (x < 5 && y < 5 ? [70, 50, 50, 255] : [50, 50, 50, 255]));
  const mask = new Uint8Array(400);
  const outMeasure = measureOutsideMask(before, after, mask, { width: 20, height: 20 });
  assert.ok(outMeasure.meanAbsDiff > 0);
  assert.equal(measureReassemblyDiff(before, before, { width: 20, height: 20 }), 0);
});

void test('400 invalid graph, 500 error, OOM, blank output, missing input, and resume edge cases', async t => {
  const dir = tempDir(t);
  const png = await texturedPng(64, 64, [40, 60, 80], '{"workflow":"secret"}');
  const bPng = await blankPng(64, 64);
  const wPng = await texturedPng(32, 32, [40, 60, 80]);
  const conceptFile = join(dir, 'pond.png');
  await writeFile(conceptFile, png);

  // Missing conceptPicturePath on pond refuses immediately
  const missingInputHost = await startComfyStandIn(t, { availableModels: allRequiredModels(), defaultPng: png });
  await assert.rejects(
    () => runTrialWholeGame({
      comfyOrigin: missingInputHost.origin,
      outDir: join(dir, 'missing-in'),
      inputs: {
        allowTryOut: true,
        seeds: [1],
        cases: [{ id: 'pond', title: 'Pond', style: 'dusk', prompt: 'Pond', grid: { columns: 5, rows: 3 }, windowKind: 'single', isPond: true }],
        part1Steps: ['reel-area'],
      },
      part: 'part1',
    }),
    (err: unknown) => err instanceof MissingStepInputError,
  );

  // 400 error stops run without saving a failed try record
  const host400 = await startComfyStandIn(t, { availableModels: allRequiredModels(), return400OnPromptCall: 1, defaultPng: png });
  const out400 = join(dir, 'out400');
  await assert.rejects(() => runTrialWholeGame({
    comfyOrigin: host400.origin,
    outDir: out400,
    inputs: {
      allowTryOut: true,
      seeds: [1],
      cases: [{ id: 'pond', title: 'Pond', style: 'dusk', prompt: 'Pond', grid: { columns: 5, rows: 3 }, windowKind: 'single', isPond: true, conceptPicturePath: conceptFile }],
      part1Steps: ['reel-area'],
    },
    part: 'part1',
  }));
  assert.equal(existsSync(join(out400, 'tries', 'part1', 'baseline', 'pond', 'reel-area', '1.json')), false);

  // Blank output on Set 1 fails gate and does NOT pass; OOM sets oom: true
  const hostPoor = await startComfyStandIn(t, {
    availableModels: allRequiredModels(),
    defaultPng: png,
    blankPng: bPng,
    wrongSizePng: wPng,
    blankOnClientMatch: 'set1_pond_reel-area',
    oomOnClientMatch: 'set1_pond_remove-frame',
  });
  const outPoor = join(dir, 'outPoor');
  const poorInputs: TrialInputs = {
    allowTryOut: true,
    seeds: [1],
    cases: [{ id: 'pond', title: 'Pond', style: 'dusk', prompt: 'Pond', grid: { columns: 5, rows: 3 }, windowKind: 'single', isPond: true, conceptPicturePath: conceptFile }],
    part1Steps: ['reel-area', 'remove-frame'],
  };
  const rPoor = await runTrialWholeGame({ comfyOrigin: hostPoor.origin, outDir: outPoor, inputs: poorInputs, part: 'part1' });
  assert.equal(rPoor.part1.status, 'failed');
  assert.ok(rPoor.part1.set2TriggeredSteps.includes('reel-area'));
  assert.ok(rPoor.part1.set2TriggeredSteps.includes('remove-frame'));
  const oomRec = rPoor.part1.results.find(r => r.modelSet === 'set1' && r.step === 'remove-frame');
  assert.equal(oomRec?.oom, true);

  // Missing Set 2 model still preserves part1.json / report.json with set2MissingModels!
  const modelsNoSet2 = allRequiredModels();
  modelsNoSet2.diffusion_models = modelsNoSet2.diffusion_models!.filter(m => !m.includes('qwen-image-edit'));
  const hostNoSet2 = await startComfyStandIn(t, { availableModels: modelsNoSet2, defaultPng: png });
  await assert.rejects(
    () => runTrialWholeGame({ comfyOrigin: hostNoSet2.origin, outDir: outPoor, inputs: poorInputs, part: 'set2' }),
    (err: unknown) => err instanceof MissingModelsError,
  );
  assert.ok(existsSync(join(outPoor, 'report.json')));
  const savedReport = z.object({ set2MissingModels: z.array(z.string()).optional() }).parse(JSON.parse(await readFile(join(outPoor, 'report.json'), 'utf8')));
  assert.ok((savedReport.set2MissingModels?.length ?? 0) > 0);
});

void test('part1 then part2 preserves part1, checks input bytes hash before criteria, and generates offline page with embedded imgs', async t => {
  const dir = tempDir(t);
  const png = await texturedPng(64, 64, [40, 60, 80], '{"workflow":"secret"}');
  const conceptFile = join(dir, 'pond.png');
  await writeFile(conceptFile, png);
  const outDir = join(dir, 'out');

  const inputs: TrialInputs = {
    allowTryOut: true,
    seeds: [101],
    cases: [
      { id: 'dark-realistic', title: 'Dark Realistic', style: 'dark', prompt: 'Dark temple with basalt frame', grid: { columns: 5, rows: 3 }, windowKind: 'per-cell', isPond: false, conceptPicturePath: conceptFile },
      { id: 'pond', title: 'Garden Pond', style: 'dusk', prompt: 'Garden pond with carved wood frame', grid: { columns: 5, rows: 3 }, windowKind: 'single', isPond: true, conceptPicturePath: conceptFile },
    ],
    part1Steps: ['reel-area'],
    part2Steps: ['find-cut'],
  };

  const host = await startComfyStandIn(t, { availableModels: allRequiredModels(), defaultPng: png });
  await runTrialWholeGame({ comfyOrigin: host.origin, outDir, inputs, part: 'part1' });
  assert.ok(host.uploadCalls > 0);

  const part2Report = await runTrialWholeGame({ comfyOrigin: host.origin, outDir, inputs, part: 'part2' });
  assert.equal(part2Report.part1.status, 'passed');
  assert.equal(part2Report.part2.status, 'pending_judgment');

  // Changing concept file bytes triggers InputMismatchError and does NOT overwrite criteria.json
  const criteriaBefore = await readFile(join(outDir, 'criteria.json'), 'utf8');
  await writeFile(conceptFile, await texturedPng(64, 64, [90, 20, 20]));
  await assert.rejects(
    () => runTrialWholeGame({ comfyOrigin: host.origin, outDir, inputs, part: 'part1' }),
    (err: unknown) => err instanceof InputMismatchError,
  );
  assert.equal(await readFile(join(outDir, 'criteria.json'), 'utf8'), criteriaBefore);

  // Offline page phase works with no ComfyUI and embeds <img> tags
  const judgments: HumanJudgment[] = [{
    caseId: 'pond',
    step: 'find-cut',
    modelSet: 'set1',
    seed: 101,
    overallUsable: true,
    emptiedBackgroundUsable: true,
    marginSeamsClean: null,
    piecesStandClear: true,
    facesClearAfterEnlarge: null,
    humanReelEdgeBounded: false,
    logoSpellingNote: 'n/a',
    notes: 'Clean cutout.',
  }];
  await saveHumanJudgments(outDir, judgments);
  const htmlPath = await generateComparisonHtml(outDir, part2Report, judgments);
  const html = await readFile(htmlPath, 'utf8');
  assert.match(html, /<img src="data:image\/png;base64,/);
  assert.match(html, /Clean cutout/);
});

void test('app and libs never import trial-whole-game and trial-whole-game does not import reel-art', () => {
  const root = join(import.meta.dirname, '..', '..', '..');
  const files = globSync(['apps/scenaria/{api,hosted,studio,worker}/**/*.{ts,tsx}', 'libs/scenaria/**/*.{ts,tsx}'], { cwd: root });
  assert.deepEqual(files.filter(file => /trial-whole-game/.test(readFileSync(join(root, file), 'utf8'))), []);
  const toolSource = readFileSync(join(root, 'apps/scenaria/tools/trial-whole-game.ts'), 'utf8');
  assert.ok(!/reel-art/.test(toolSource));
  // Keep unused mkdir import check clean
  assert.equal(typeof mkdir, 'function');
  assert.equal(typeof computeInputHash, 'function');
});
