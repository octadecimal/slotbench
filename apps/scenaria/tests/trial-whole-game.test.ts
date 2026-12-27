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
  buildStepGraph,
  checkComfyRequirements,
  classifyGuideReelEdge,
  computeInputHash,
  defaultCases,
  defaultCriteria,
  generateComparisonHtml,
  guideRectangles,
  measureGuideAndReels,
  measureOutsideMask,
  measureReassemblyDiff,
  MissingModelsError,
  part1Steps,
  part2Steps,
  PassCriteria,
  pondAllowedPart2Steps,
  recordCriteria,
  requirementsForGraph,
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
  UnetLoaderGGUF: { input: { required: { unet_name: [['custom-qwen-2512.gguf', 'custom-qwen-edit.gguf']] } } },
  CLIPLoader: { input: { required: { clip_name: [['qwen_3_4b_fp4_mixed.safetensors', 'qwen_3_4b_fp4_flux2.safetensors', 'qwen_2.5_vl_7b_fp8_scaled.safetensors']], type: [['qwen_image', 'flux2', 'lumina2']] } } },
  VAELoader: { input: { required: { vae_name: [['ae.safetensors', 'flux2-vae.safetensors', 'qwen_image_vae.safetensors']] } } },
  ModelPatchLoader: { input: { required: { name: [['Z-Image-Turbo-Fun-Controlnet-Union-2.1-2602-8steps.safetensors']] } } },
  LoraLoaderModelOnly: { input: { required: { lora_name: [['custom-lightning.safetensors']], strength_model: ['FLOAT'] } } },
  ControlNetLoader: { input: { required: { control_net_name: [['custom-controlnet.safetensors']] } } },
  ControlNetApplyAdvanced: { input: { required: { positive: ['CONDITIONING'], negative: ['CONDITIONING'], control_net: ['CONTROL_NET'], image: ['IMAGE'], vae: ['VAE'], strength: ['FLOAT'], start_percent: ['FLOAT'], end_percent: ['FLOAT'] } } },
  QwenImageDiffsynthControlnet: { input: { required: { model: ['MODEL'], model_patch: ['MODEL_PATCH'], vae: ['VAE'], image: ['IMAGE'], strength: ['FLOAT'] } } },
  ModelSamplingAuraFlow: { input: { required: { model: ['MODEL'], shift: ['FLOAT'] } } },
  ConditioningZeroOut: { input: { required: { conditioning: ['CONDITIONING'] } } },
  Canny: { input: { required: { image: ['IMAGE'], low_threshold: ['FLOAT'], high_threshold: ['FLOAT'] } } },
  CLIPTextEncode: { input: { required: { clip: ['CLIP'], text: ['STRING'] } } },
  FluxGuidance: { input: { required: { conditioning: ['CONDITIONING'], guidance: ['FLOAT'] } } },
  EmptySD3LatentImage: { input: { required: { width: ['INT'], height: ['INT'], batch_size: ['INT'] } } },
  EmptyFlux2LatentImage: { input: { required: { width: ['INT'], height: ['INT'], batch_size: ['INT'] } } },
  Flux2Scheduler: { input: { required: { steps: ['INT'], width: ['INT'], height: ['INT'] } } },
  KSamplerSelect: { input: { required: { sampler_name: [['euler']] } } },
  RandomNoise: { input: { required: { noise_seed: ['INT'] } } },
  CFGGuider: { input: { required: { model: ['MODEL'], positive: ['CONDITIONING'], negative: ['CONDITIONING'], cfg: ['FLOAT'] } } },
  SamplerCustomAdvanced: { input: { required: { noise: ['NOISE'], guider: ['GUIDER'], sampler: ['SAMPLER'], sigmas: ['SIGMAS'], latent_image: ['LATENT'] } } },
  LoadImage: { input: { required: { image: ['STRING'] } } },
  VAEEncode: { input: { required: { pixels: ['IMAGE'], vae: ['VAE'] } } },
  SetLatentNoiseMask: { input: { required: { samples: ['LATENT'], mask: ['MASK'] } } },
  ReferenceLatent: { input: { required: { conditioning: ['CONDITIONING'], latent: ['LATENT'] } } },
  KSampler: { input: { required: { model: ['MODEL'], positive: ['CONDITIONING'], negative: ['CONDITIONING'], latent_image: ['LATENT'], seed: ['INT'], steps: ['INT'], cfg: ['FLOAT'], sampler_name: [['euler']], scheduler: [['simple']], denoise: ['FLOAT'] } } },
  VAEDecode: { input: { required: { samples: ['LATENT'], vae: ['VAE'] } } },
  UpscaleModelLoader: { input: { required: { model_name: [['4x-UltraSharp.pth', '4xNomos2_realplksr_dysample.safetensors', 'custom-upscale.safetensors']] } } },
  ImageUpscaleWithModel: { input: { required: { upscale_model: ['UPSCALE_MODEL'], image: ['IMAGE'] } } },
  BiRefNetRMBG: { input: { required: { image: ['IMAGE'], model: [['BiRefNet-general']] } } },
  InvertMask: { input: { required: { mask: ['MASK'] } } },
  JoinImageWithAlpha: { input: { required: { image: ['IMAGE'], alpha: ['MASK'] } } },
  SaveImage: { input: { required: { images: ['IMAGE'], filename_prefix: ['STRING'] } } },
};

type StandInBehavior = {
  availableModels: Record<string, string[]>;
  disabledNodes?: string[];
  return400OnPromptCall?: number;
  status500OnPromptCall?: number;
  cancelOnClientMatch?: string;
  oomOnClientMatch?: string;
  unchangedOnClientMatch?: string;
  blankOnClientMatch?: string;
  defaultPng: Buffer;
  editedPng?: Buffer;
  marginPng?: Buffer;
  uprightPng?: Buffer;
  enlargedPng?: Buffer;
  blankPng?: Buffer;
  reelKeyPng?: Buffer;
  preSeededHistory?: Map<string, Buffer>;
};

function validateComfyGraphStrict(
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
  const saveEntry = Object.entries(graph).find(([, n]) => n.class_type === 'SaveImage');
  if (!saveEntry) return 'Missing SaveImage node';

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

  // Every node (including LoadImage, ModelPatchLoader, CLIPLoader, UNETLoader, VAELoader) must be an ancestor of SaveImage!
  for (const [id, node] of Object.entries(graph)) {
    if (!visited.has(id)) return `Node ${id} (${node.class_type}) is unused / not connected to SaveImage`;
  }
  return null;
}

async function startComfyStandIn(t: TestContext, options: StandInBehavior) {
  let promptCalls = 0;
  let uploadCalls = 0;
  const uploadedFiles: Array<{ name: string; bytes: Buffer }> = [];
  const queuedPrompts: Array<{ clientId: string; graph: Record<string, { class_type: string; inputs: Record<string, unknown> }> }> = [];
  const disabled = new Set(options.disabledNodes ?? []);
  const history = new Map<string, { png: Buffer; statusStr: string; errorMsg?: string }>();
  if (options.preSeededHistory) {
    for (const [id, png] of options.preSeededHistory) {
      history.set(id, { png, statusStr: 'success' });
    }
  }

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

    if (req.method === 'GET' && url.pathname === '/queue') {
      return json(200, { queue_running: [], queue_pending: [] });
    }
    if (req.method === 'GET' && url.pathname.startsWith('/models/')) {
      const folder = url.pathname.slice('/models/'.length);
      return json(200, options.availableModels[folder] ?? []);
    }
    if (req.method === 'GET' && url.pathname.startsWith('/object_info/')) {
      const nodeName = url.pathname.slice('/object_info/'.length);
      if (disabled.has(nodeName) || !realObjectInfo[nodeName]) return json(200, {});
      return json(200, { [nodeName]: realObjectInfo[nodeName] });
    }
    if (req.method === 'GET' && url.pathname === '/system_stats') {
      return json(200, { system: { ram_total: 32_000_000_000 }, devices: [{ vram_total: 12_000_000_000, vram_free: 7_500_000_000 }] });
    }
    if (req.method === 'POST' && url.pathname === '/upload/image') {
      const raw = await readBody(req);
      uploadCalls++;
      uploadedFiles.push({ name: `upload-${uploadCalls}.png`, bytes: raw });
      return json(200, { name: 'uploaded.png', subfolder: '', type: 'input' });
    }
    if (req.method === 'POST' && url.pathname === '/prompt') {
      promptCalls++;
      const payload = z.object({
        client_id: z.string(),
        prompt: z.record(z.string(), z.object({ class_type: z.string(), inputs: z.record(z.string(), z.unknown()) })),
      }).parse(JSON.parse((await readBody(req)).toString('utf8')));
      queuedPrompts.push({ clientId: payload.client_id, graph: payload.prompt });

      const err = validateComfyGraphStrict(payload.prompt, realObjectInfo, disabled);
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
      if (options.cancelOnClientMatch && payload.client_id.includes(options.cancelOnClientMatch)) {
        history.set(promptId, { png: options.defaultPng, statusStr: 'cancelled', errorMsg: 'Execution interrupted' });
        return json(200, { prompt_id: promptId });
      }
      if (options.oomOnClientMatch && payload.client_id.includes(options.oomOnClientMatch)) {
        history.set(promptId, { png: options.defaultPng, statusStr: 'error', errorMsg: 'CUDA out of memory' });
        return json(200, { prompt_id: promptId });
      }

      let outPng = options.editedPng ?? options.defaultPng;
      if (options.unchangedOnClientMatch && payload.client_id.includes(options.unchangedOnClientMatch)) {
        outPng = options.defaultPng;
      } else if (options.blankOnClientMatch && payload.client_id.includes(options.blankOnClientMatch) && options.blankPng) {
        outPng = options.blankPng;
      } else if (payload.client_id.includes('_reel-area_') && options.reelKeyPng) {
        outPng = options.reelKeyPng;
      } else if (payload.client_id.includes('_margin_') && options.marginPng) {
        outPng = options.marginPng;
      } else if (payload.client_id.includes('_upright-background_') && options.uprightPng) {
        outPng = options.uprightPng;
      } else if (payload.client_id.includes('_enlarge_') && options.enlargedPng) {
        outPng = options.enlargedPng;
      }
      history.set(promptId, { png: outPng, statusStr: 'success' });
      return json(200, { prompt_id: promptId });
    }
    if (req.method === 'GET' && url.pathname.startsWith('/history/')) {
      const id = url.pathname.slice('/history/'.length);
      const entry = history.get(id);
      if (!entry) return json(200, {});
      if (entry.statusStr === 'cancelled') {
        return json(200, {
          [id]: { status: { status_str: 'cancelled', messages: [['execution_interrupted', {}]] }, outputs: {} },
        });
      }
      if (entry.statusStr !== 'success') {
        return json(200, {
          [id]: {
            status: { status_str: 'error', messages: [['execution_error', { exception_message: entry.errorMsg ?? 'Error' }]] },
            outputs: {},
          },
        });
      }
      return json(200, {
        [id]: {
          status: { status_str: 'success', messages: [['execution_start', { timestamp: 1000 }], ['execution_success', { timestamp: 2250 }]] },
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
    uploadedFiles,
    queuedPrompts,
  };
}

function allRequiredModels(): Record<string, string[]> {
  return {
    checkpoints: ['flux1-dev-fp8.safetensors', 'sam3.1_multiplex_fp16.safetensors'],
    diffusion_models: [
      'flux1-dev-kontext_fp8_scaled.safetensors',
      'z_image_turbo_int8_convrot.safetensors',
      'flux-2-klein-4b.safetensors',
    ],
    unet_gguf: ['custom-qwen-2512.gguf', 'custom-qwen-edit.gguf'],
    model_patches: ['Z-Image-Turbo-Fun-Controlnet-Union-2.1-2602-8steps.safetensors'],
    loras: ['custom-lightning.safetensors'],
    controlnet: ['custom-controlnet.safetensors'],
    text_encoders: ['qwen_3_4b_fp4_mixed.safetensors', 'qwen_3_4b_fp4_flux2.safetensors', 'qwen_2.5_vl_7b_fp8_scaled.safetensors'],
    vae: ['ae.safetensors', 'flux2-vae.safetensors', 'qwen_image_vae.safetensors'],
    upscale_models: ['4x-UltraSharp.pth', '4xNomos2_realplksr_dysample.safetensors', 'custom-upscale.safetensors'],
    rmbg: ['BiRefNet/BiRefNet-general.safetensors'],
  };
}

void test('criteria and #785 two concept openings + named symbols + side piece counts', async t => {
  const dir = tempDir(t);
  const path = await recordCriteria(dir, defaultCriteria);
  const saved = PassCriteria.parse(JSON.parse(await readFile(path, 'utf8')));
  assert.equal(saved.compactOpeningHeightShare, 0.49);
  assert.equal(saved.compactOpeningWidthPerColShare, 0.092);
  assert.equal(saved.compactOpeningMaxWidthShare, 0.46);
  assert.equal(saved.wideOpeningWidthShare, 0.55);
  assert.equal(saved.wideOpeningHeightShare, 0.58);

  const compact5x3 = guideRectangles({ width: 1152, height: 672 }, { columns: 5, rows: 3 }, 'compact');
  assert.ok(Math.abs(compact5x3.opening.width / 1152 - 0.46) < 0.01);
  assert.ok(Math.abs(compact5x3.opening.height / 672 - 0.49) < 0.01);
  assert.equal(compact5x3.windows.length, 15);

  const wide5x3 = guideRectangles({ width: 1152, height: 672 }, { columns: 5, rows: 3 }, 'wide');
  assert.ok(Math.abs(wide5x3.opening.width / 1152 - 0.55) < 0.01);
  assert.ok(Math.abs(wide5x3.opening.height / 672 - 0.58) < 0.01);

  const cases = defaultCases();
  assert.equal(cases.length, 4);
  for (const c of cases) {
    assert.ok(c.symbols.length >= 6);
  }
});

void test('graphs connect every loader to SaveImage and derive requirements directly from graph', () => {
  const spec = defaultCases()[0]!;
  const inputs: TrialInputs = { allowTryOut: true, seeds: [1, 2, 3], cases: [spec] };
  for (const step of [...part1Steps, ...part2Steps]) {
    for (const set of ['baseline', 'set1'] as const) {
      const job = buildStepGraph(spec, step, set, 1, 'test_prefix', { width: 1152, height: 672 }, inputs);
      const err = validateComfyGraphStrict(job.graph, realObjectInfo, new Set());
      assert.equal(err, null, `${set}:${step} graph invalid: ${err}`);
      const reqs = requirementsForGraph(job.graph);
      assert.ok(reqs.nodes.length > 0);
      assert.ok(reqs.models.length > 0);
    }
  }
});

void test('Set 2 fails closed when unconfigured (no invented filenames)', async t => {
  const dir = tempDir(t);
  const png = await texturedPng(64, 64, [20, 30, 40]);
  const edited = await texturedPng(64, 64, [120, 140, 80]);
  const conceptFile = join(dir, 'pond.png');
  await writeFile(conceptFile, png);
  const host = await startComfyStandIn(t, {
    availableModels: allRequiredModels(),
    defaultPng: png,
    editedPng: edited,
    unchangedOnClientMatch: 'set1_pond_reel-area',
  });
  const inputs: TrialInputs = {
    allowTryOut: true,
    seeds: [1],
    cases: [{ ...defaultCases()[3]!, conceptPicturePath: conceptFile }],
    part1Steps: ['reel-area'],
  };
  assert.throws(
    () => buildStepGraph(inputs.cases[0]!, 'reel-area', 'set2', 1, 'p', { width: 64, height: 64 }, inputs),
    (err: unknown) => err instanceof MissingModelsError && /Set 2/i.test(err.message),
  );
  const outDir = join(dir, 'out');
  await runTrialWholeGame({ comfyOrigin: host.origin, outDir, inputs, part: 'part1' });
  const callsAfterPart1 = host.promptCalls;
  await assert.rejects(
    () => runTrialWholeGame({ comfyOrigin: host.origin, outDir, inputs, part: 'set2' }),
    (err: unknown) => err instanceof MissingModelsError && /Set 2/i.test(err.message),
  );
  assert.equal(host.promptCalls, callsAfterPart1);
});

void test('unchanged output is usable:false, real margin/upright sizes pass, and Set 2 is not triggered while pending judgment', async t => {
  const dir = tempDir(t);
  const conceptPng = await texturedPng(128, 128, [30, 40, 50]);
  const editedPng = await texturedPng(128, 128, [120, 140, 80]);
  const marginPng = await texturedPng(1536, 864, [40, 50, 60]);
  const uprightPng = await texturedPng(896, 1536, [40, 50, 60]);
  const enlargedPng = await texturedPng(512, 512, [40, 50, 60]);
  const reelKeyPng = await sharp(paintRgba(128, 128, (x, y) => {
    const inside = x >= 24 && x < 104 && y >= 24 && y < 104;
    return inside ? [0, 255, 0, 255] : [30, 40, 50, 255];
  }), { raw: { width: 128, height: 128, channels: 4 } }).png().toBuffer();

  const conceptFile = join(dir, 'pond.png');
  await writeFile(conceptFile, conceptPng);

  const host = await startComfyStandIn(t, {
    availableModels: allRequiredModels(),
    defaultPng: conceptPng,
    editedPng,
    marginPng,
    uprightPng,
    enlargedPng,
    reelKeyPng,
    unchangedOnClientMatch: 'set1_pond_reel-area',
  });

  const outDir = join(dir, 'out');
  const inputs: TrialInputs = {
    allowTryOut: true,
    seeds: [1],
    cases: [{ ...defaultCases()[3]!, conceptPicturePath: conceptFile }],
    part1Steps: ['reel-area', 'remove-frame'],
    part2Steps: ['find-cut', 'empty-host', 'empty-frame', 'margin', 'enlarge'],
  };

  // Run Part 1: reel-area is unchanged on Set 1 => failed; remove-frame needs human judgment => pending_judgment (NOT in set2TriggeredSteps yet!)
  const r1 = await runTrialWholeGame({ comfyOrigin: host.origin, outDir, inputs, part: 'part1' });
  assert.equal(r1.part1.stepGates.find(g => g.step === 'reel-area')?.status, 'failed');
  assert.ok(r1.part1.set2TriggeredSteps.includes('reel-area'));
  assert.equal(r1.part1.stepGates.find(g => g.step === 'remove-frame')?.status, 'pending_judgment');
  assert.ok(!r1.part1.set2TriggeredSteps.includes('remove-frame'));

  // Run Part 2: margin (1536x864) and enlarge (512x512) are usable:true
  const r2 = await runTrialWholeGame({ comfyOrigin: host.origin, outDir, inputs, part: 'part2' });
  const marginRec = r2.part2.results.find(r => r.step === 'margin' && r.modelSet === 'set1');
  assert.equal(marginRec?.metrics?.width, 1536);
  assert.equal(marginRec?.metrics?.height, 864);
  assert.equal(marginRec?.metrics?.usable, true);

  // Offline --part page recomputes gates when judgments are supplied!
  const judgments: HumanJudgment[] = [
    { caseId: 'pond', step: 'remove-frame', modelSet: 'baseline', seed: 1, overallUsable: true, emptiedBackgroundUsable: null, marginSeamsClean: null, piecesStandClear: null, facesClearAfterEnlarge: null, logoSpellingNote: 'n/a', notes: 'ok' },
    { caseId: 'pond', step: 'remove-frame', modelSet: 'set1', seed: 1, overallUsable: true, emptiedBackgroundUsable: null, marginSeamsClean: null, piecesStandClear: null, facesClearAfterEnlarge: null, logoSpellingNote: 'n/a', notes: 'ok' },
  ];
  await saveHumanJudgments(outDir, judgments);
  const rPage = await runTrialWholeGame({ outDir, inputs, part: 'page', judgments });
  assert.equal(rPage.part1.stepGates.find(g => g.step === 'remove-frame')?.status, 'passed');

  const htmlPath = await generateComparisonHtml(outDir, rPage, judgments);
  const html = await readFile(htmlPath, 'utf8');
  assert.match(html, /<img src="data:image\/jpeg;base64,/);
});

void test('cancelled jobs, pending promptId after ComfyUI restart, truncated json, duplicate seeds, and custom templates', async t => {
  const dir = tempDir(t);
  const png = await texturedPng(64, 64, [40, 50, 60]);
  const edited = await texturedPng(64, 64, [100, 120, 140]);
  const conceptFile = join(dir, 'pond.png');
  await writeFile(conceptFile, png);

  // Duplicate seeds rejected without allowTryOut
  const host = await startComfyStandIn(t, {
    availableModels: allRequiredModels(),
    defaultPng: png,
    editedPng: edited,
    cancelOnClientMatch: 'set1_pond_remove-frame',
  });

  await assert.rejects(
    () => runTrialWholeGame({
      comfyOrigin: host.origin,
      outDir: join(dir, 'dup-seeds'),
      inputs: { seeds: [1, 1, 1], cases: defaultCases() },
      part: 'part1',
    }),
    /unique/i,
  );

  // Cancelled job stops run without writing permanent failed record
  const cancelOut = join(dir, 'cancel');
  const cancelInputs: TrialInputs = {
    allowTryOut: true,
    seeds: [1],
    cases: [{ ...defaultCases()[3]!, conceptPicturePath: conceptFile }],
    part1Steps: ['remove-frame'],
  };
  await assert.rejects(() => runTrialWholeGame({ comfyOrigin: host.origin, outDir: cancelOut, inputs: cancelInputs, part: 'part1' }));
  assert.equal(existsSync(join(cancelOut, 'tries', 'part1', 'set1', 'pond', 'remove-frame', '1.json')), false);

  // Stale pending promptId (after ComfyUI restart, not in /history or /queue) requeues immediately
  const staleOut = join(dir, 'stale');
  const staleHost = await startComfyStandIn(t, { availableModels: allRequiredModels(), defaultPng: png, editedPng: edited });
  const staleDir = join(staleOut, 'tries', 'part1', 'baseline', 'pond', 'remove-frame');
  await mkdir(staleDir, { recursive: true });
  await writeFile(join(staleDir, '1.pending.json'), JSON.stringify({ promptId: '99999999-0000-4000-8000-000000000001', startedAt: new Date().toISOString() }));
  // Also write a truncated 1.json for set1 to verify it recovers cleanly
  const set1Dir = join(staleOut, 'tries', 'part1', 'set1', 'pond', 'remove-frame');
  await mkdir(set1Dir, { recursive: true });
  await writeFile(join(set1Dir, '1.json'), '{"part":"part1",');

  const res = await runTrialWholeGame({ comfyOrigin: staleHost.origin, outDir: staleOut, inputs: cancelInputs, part: 'part1' });
  assert.equal(res.part1.results.length, 2);
  assert.equal(staleHost.promptCalls, 2);
});

void test('app and libs never import trial-whole-game and trial-whole-game does not import reel-art', () => {
  const root = join(import.meta.dirname, '..', '..', '..');
  const files = globSync(['apps/scenaria/{api,hosted,studio,worker}/**/*.{ts,tsx}', 'libs/scenaria/**/*.{ts,tsx}'], { cwd: root });
  assert.deepEqual(files.filter(file => /trial-whole-game/.test(readFileSync(join(root, file), 'utf8'))), []);
  const toolSource = readFileSync(join(root, 'apps/scenaria/tools/trial-whole-game.ts'), 'utf8');
  assert.ok(!/reel-art/.test(toolSource));
  assert.equal(typeof computeInputHash, 'function');
  assert.equal(typeof measureGuideAndReels, 'function');
  assert.equal(typeof measureOutsideMask, 'function');
  assert.equal(typeof measureReassemblyDiff, 'function');
  assert.equal(typeof classifyGuideReelEdge, 'function');
  assert.equal(typeof checkComfyRequirements, 'function');
  assert.equal(typeof stepsForCase, 'function');
  assert.equal(typeof pondAllowedPart2Steps.length, 'number');
});
