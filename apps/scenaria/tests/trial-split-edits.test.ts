import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import { z } from 'zod';
import type { Dimensions, Region } from '../../../libs/scenaria/contracts/index.ts';
import { chooseKeyColor } from '../../../libs/scenaria/provider/reel-area.ts';
import {
  classifyReelAreaOutcome,
  evaluateSplitEdits,
  measureEditResult,
  MissingModelsError,
  openingRectForGrid,
  PART1_STEPS,
  preflightComfyModels,
  preflightNewCaseOpenings,
  PreflightError,
  renderComparisonPage,
  runCli,
  runSplitEditsTrial,
  SET1_MODELS,
  type HumanJudgments,
  type SplitEditCase,
  type SplitEditInputs,
} from '../tools/trial-split-edits.ts';

const SIZE: Dimensions = { width: 1152, height: 672 };

const POND_REGIONS = {
  frame: { x: 258, y: 10, width: 644, height: 496 },
  opening: { x: 357, y: 68, width: 451, height: 294 },
  left: { x: 122, y: 392, width: 106, height: 192 },
  right: { x: 928, y: 392, width: 106, height: 192 },
};

function fillRect(rgba: Uint8Array, size: Dimensions, rect: Region, r: number, g: number, b: number, a = 255) {
  const x0 = Math.max(0, rect.x);
  const y0 = Math.max(0, rect.y);
  const x1 = Math.min(size.width, rect.x + rect.width);
  const y1 = Math.min(size.height, rect.y + rect.height);
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * size.width + x) * 4;
      rgba[i] = r;
      rgba[i + 1] = g;
      rgba[i + 2] = b;
      rgba[i + 3] = a;
    }
  }
}

/** Synthetic concept with clear dark scenery, bright stone frame, interior panel, and two side props. */
function makeSyntheticConcept(
  size: Dimensions,
  regions: { frame: Region; opening: Region; left: Region; right: Region },
  openBottom = false,
): Uint8Array {
  const rgba = new Uint8Array(size.width * size.height * 4);
  for (let y = 0; y < size.height; y++) {
    for (let x = 0; x < size.width; x++) {
      const i = (y * size.width + x) * 4;
      rgba[i] = 42 + ((x * 3) % 16);
      rgba[i + 1] = 52 + ((y * 2) % 14);
      rgba[i + 2] = 68 + (((x + y) * 2) % 12);
      rgba[i + 3] = 255;
    }
  }
  // Frame with strong contrast against both scenery and dark opening.
  fillRect(rgba, size, regions.frame, 182, 146, 92);
  if (openBottom) {
    // Open-bottom frame (pond-like): interior continues below opening down to frame bottom.
    fillRect(rgba, size, {
      x: regions.opening.x,
      y: regions.opening.y,
      width: regions.opening.width,
      height: regions.frame.y + regions.frame.height - regions.opening.y,
    }, 28, 34, 44);
  } else {
    fillRect(rgba, size, regions.opening, 24, 28, 38);
  }
  // Side props.
  fillRect(rgba, size, regions.left, 210, 120, 48);
  fillRect(rgba, size, regions.right, 198, 110, 56);
  return rgba;
}

function paintKeyColor(source: Uint8Array, size: Dimensions, rect: Region, keyName: string): Uint8Array {
  const out = new Uint8Array(source);
  const rgb: Record<string, [number, number, number]> = {
    'bright green': [20, 235, 30],
    'bright magenta': [235, 20, 225],
    'bright blue': [20, 90, 240],
    'bright yellow': [240, 225, 20],
  };
  const [r, g, b] = rgb[keyName] ?? [20, 235, 30];
  fillRect(out, size, rect, r, g, b);
  return out;
}

function rgbaToPng(rgba: Uint8Array, size: Dimensions): Promise<Buffer> {
  return sharp(rgba, { raw: { ...size, channels: 4 } }).png().toBuffer();
}

function pngToRgba(bytes: Buffer): Promise<{ rgba: Uint8Array; width: number; height: number }> {
  return sharp(bytes)
    .toColourspace('srgb')
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
    .then(({ data, info }) => ({ rgba: new Uint8Array(data), width: info.width, height: info.height }));
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

type ObjectInfoSpec = {
  input?: {
    required?: Record<string, unknown[]>;
    optional?: Record<string, unknown[]>;
  };
  output?: string[];
};

function makeStandardObjectInfo(options?: {
  omitModels?: readonly string[];
  omitNodes?: readonly string[];
  extraModels?: Partial<Record<'checkpoints' | 'diffusion_models' | 'text_encoders' | 'vae' | 'model_patches', readonly string[]>>;
}): Record<string, ObjectInfoSpec> {
  const omitted = new Set(options?.omitModels ?? []);
  const filter = (list: readonly string[]) => list.filter(item => !omitted.has(item));
  const checkpoints = filter(['flux1-dev-fp8.safetensors', ...(options?.extraModels?.checkpoints ?? [])]);
  const diffusionModels = filter([
    'flux1-dev-kontext_fp8_scaled.safetensors',
    SET1_MODELS.editUnet,
    SET1_MODELS.fillUnet,
    ...(options?.extraModels?.diffusion_models ?? []),
  ]);
  const textEncoders = filter([
    SET1_MODELS.editClip,
    SET1_MODELS.fillClip,
    ...(options?.extraModels?.text_encoders ?? []),
  ]);
  const vaes = filter([
    SET1_MODELS.editVae,
    SET1_MODELS.fillVae,
    ...(options?.extraModels?.vae ?? []),
  ]);
  const modelPatches = filter([
    SET1_MODELS.fillControlPatch,
    ...(options?.extraModels?.model_patches ?? []),
  ]);

  const info: Record<string, ObjectInfoSpec> = {
    CheckpointLoaderSimple: { input: { required: { ckpt_name: [checkpoints] } }, output: ['MODEL', 'CLIP', 'VAE'] },
    UNETLoader: { input: { required: { unet_name: [diffusionModels], weight_dtype: [['default', 'fp8_e4m3fn']] } }, output: ['MODEL'] },
    CLIPLoader: { input: { required: { clip_name: [textEncoders], type: [['flux2', 'lumina2', 'qwen_image']], device: [['default', 'cpu']] } }, output: ['CLIP'] },
    VAELoader: { input: { required: { vae_name: [vaes] } }, output: ['VAE'] },
    ModelPatchLoader: { input: { required: { name: [modelPatches] } }, output: ['MODEL_PATCH'] },
    CLIPTextEncode: { input: { required: { clip: ['CLIP'], text: ['STRING'] } }, output: ['CONDITIONING'] },
    FluxGuidance: { input: { required: { conditioning: ['CONDITIONING'], guidance: ['FLOAT'] } }, output: ['CONDITIONING'] },
    EmptySD3LatentImage: { input: { required: { width: ['INT'], height: ['INT'], batch_size: ['INT'] } }, output: ['LATENT'] },
    EmptyFlux2LatentImage: { input: { required: { width: ['INT'], height: ['INT'], batch_size: ['INT'] } }, output: ['LATENT'] },
    LoadImage: { input: { required: { image: ['STRING'] } }, output: ['IMAGE', 'MASK'] },
    VAEEncode: { input: { required: { pixels: ['IMAGE'], vae: ['VAE'] } }, output: ['LATENT'] },
    VAEDecode: { input: { required: { samples: ['LATENT'], vae: ['VAE'] } }, output: ['IMAGE'] },
    SetLatentNoiseMask: { input: { required: { samples: ['LATENT'], mask: ['MASK'] } }, output: ['LATENT'] },
    ReferenceLatent: { input: { required: { conditioning: ['CONDITIONING'], latent: ['LATENT'] } }, output: ['CONDITIONING'] },
    Flux2Scheduler: { input: { required: { steps: ['INT'], width: ['INT'], height: ['INT'] } }, output: ['SIGMAS'] },
    KSamplerSelect: { input: { required: { sampler_name: [['euler', 'res_multistep']] } }, output: ['SAMPLER'] },
    RandomNoise: { input: { required: { noise_seed: ['INT'] } }, output: ['NOISE'] },
    CFGGuider: { input: { required: { model: ['MODEL'], positive: ['CONDITIONING'], negative: ['CONDITIONING'], cfg: ['FLOAT'] } }, output: ['GUIDER'] },
    SamplerCustomAdvanced: { input: { required: { noise: ['NOISE'], guider: ['GUIDER'], sampler: ['SAMPLER'], sigmas: ['SIGMAS'], latent_image: ['LATENT'] } }, output: ['LATENT', 'LATENT'] },
    ZImageFunControlnet: { input: { required: { model: ['MODEL'], model_patch: ['MODEL_PATCH'], vae: ['VAE'], strength: ['FLOAT'] }, optional: { inpaint_image: ['IMAGE'], mask: ['MASK'] } }, output: ['MODEL'] },
    ModelSamplingAuraFlow: { input: { required: { model: ['MODEL'], shift: ['FLOAT'] } }, output: ['MODEL'] },
    KSampler: { input: { required: { model: ['MODEL'], positive: ['CONDITIONING'], negative: ['CONDITIONING'], latent_image: ['LATENT'], seed: ['INT'], steps: ['INT'], cfg: ['FLOAT'], sampler_name: [['euler', 'res_multistep']], scheduler: [['simple']], denoise: ['FLOAT'] } }, output: ['LATENT'] },
    SaveImage: { input: { required: { images: ['IMAGE'], filename_prefix: ['STRING'] } }, output: [] },
  };
  for (const node of options?.omitNodes ?? []) {
    delete info[node];
  }
  return info;
}

type PromptNode = { class_type: string; inputs: Record<string, unknown> };
type SubmittedPrompt = {
  id: string;
  clientId: string;
  graph: Record<string, PromptNode>;
  uploadedName?: string;
  uploadedBytes?: Buffer;
};

type StandInBehavior = {
  objectInfo?: Record<string, ObjectInfoSpec>;
  /** Always append ` (1)` on upload to simulate ComfyUI 0.25.0 filename collision renaming. */
  renameUploads?: boolean;
  /** Number of `/history/<id>` requests that return HTTP 500 before succeeding. */
  history500Count?: number;
  /** Queue busy state returned by `/queue`. */
  queueBusy?: boolean;
  /** Produce output PNG or error for a submitted prompt. */
  produce?: (submitted: SubmittedPrompt) => Promise<
    | { png: Buffer; seconds?: number }
    | { error: { type: string; message: string } }
  >;
};

const PromptRequestSchema = z.object({
  client_id: z.string().optional(),
  prompt: z.record(z.string(), z.object({
    class_type: z.string(),
    inputs: z.record(z.string(), z.unknown()),
  })),
});

async function startStandInComfy(t: test.TestContext, behavior: StandInBehavior = {}) {
  const objectInfo = behavior.objectInfo ?? makeStandardObjectInfo();
  const uploads = new Map<string, Buffer>();
  const history = new Map<string, unknown>();
  const outputs = new Map<string, Buffer>();
  const prompts: SubmittedPrompt[] = [];
  let promptSeq = 0;
  let history500Left = behavior.history500Count ?? 0;

  const readBody = (req: IncomingMessage) => new Promise<Buffer>((resolveBody, rejectBody) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer | string) => chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk));
    req.on('end', () => resolveBody(Buffer.concat(chunks)));
    req.on('error', rejectBody);
  });

  const validateGraph = (graph: Record<string, PromptNode>): string | null => {
    for (const [nodeId, node] of Object.entries(graph)) {
      const spec = objectInfo[node.class_type];
      if (!spec) return `Unknown node class_type ${node.class_type} at ${nodeId}`;
      const required = spec.input?.required ?? {};
      const optional = spec.input?.optional ?? {};
      for (const [key, def] of Object.entries(required)) {
        if (!(key in node.inputs)) return `Missing required input ${key} on ${node.class_type} (${nodeId})`;
        const val = node.inputs[key];
        if (Array.isArray(def[0]) && typeof val === 'string' && !def[0].includes(val)) {
          return `Invalid combo value ${val} for ${node.class_type}.${key}`;
        }
        if (Array.isArray(val) && val.length === 2 && typeof val[0] === 'string' && typeof val[1] === 'number') {
          const src = graph[val[0]];
          if (!src) return `Broken link ${val[0]} on ${node.class_type}.${key}`;
          const srcSpec = objectInfo[src.class_type];
          const outType = srcSpec?.output?.[val[1]];
          if (!outType) return `Invalid output slot ${val[1]} on ${src.class_type} (${val[0]})`;
          if (typeof def[0] === 'string' && def[0] !== outType) {
            return `Type mismatch on ${node.class_type}.${key}: expected ${def[0]}, got ${outType}`;
          }
        }
      }
      for (const [key, val] of Object.entries(node.inputs)) {
        if (key in optional && Array.isArray(val) && val.length === 2 && typeof val[0] === 'string' && typeof val[1] === 'number') {
          const src = graph[val[0]];
          const srcSpec = src ? objectInfo[src.class_type] : undefined;
          const outType = srcSpec?.output?.[val[1]];
          const expected = optional[key]?.[0];
          if (!outType || (typeof expected === 'string' && expected !== outType)) {
            return `Optional link type mismatch on ${node.class_type}.${key}`;
          }
        }
      }
      if (node.class_type === 'LoadImage') {
        const imageName = node.inputs.image;
        if (typeof imageName !== 'string' || !uploads.has(imageName)) {
          return `LoadImage references unknown or unrenamed file: ${String(imageName)}`;
        }
      }
    }
    return null;
  };

  const handleRequest = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/object_info') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(objectInfo));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/queue') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        queue_running: behavior.queueBusy ? [['other-job']] : [],
        queue_pending: [],
      }));
      return;
    }
    if (req.method === 'POST' && url.pathname === '/upload/image') {
      const raw = await readBody(req);
      const contentType = req.headers['content-type'] ?? '';
      const request = new Request('http://127.0.0.1/upload/image', {
        method: 'POST',
        headers: { 'content-type': contentType },
        body: new Uint8Array(raw),
      });
      const form = await request.formData();
      const file = form.get('image');
      if (!(file instanceof File)) {
        res.writeHead(400);
        res.end('missing image');
        return;
      }
      const bytes = Buffer.from(await file.arrayBuffer());
      let storedName = file.name;
      if (behavior.renameUploads || uploads.has(storedName)) {
        const dot = storedName.lastIndexOf('.');
        const stem = dot >= 0 ? storedName.slice(0, dot) : storedName;
        const ext = dot >= 0 ? storedName.slice(dot) : '';
        let n = 1;
        while (uploads.has(`${stem} (${n})${ext}`)) n++;
        storedName = `${stem} (${n})${ext}`;
      }
      uploads.set(storedName, bytes);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ name: storedName, subfolder: '', type: 'input' }));
      return;
    }
    if (req.method === 'POST' && url.pathname === '/prompt') {
      const body = PromptRequestSchema.parse(JSON.parse((await readBody(req)).toString('utf8')));
      const error = validateGraph(body.prompt);
      if (error) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: error } }));
        return;
      }
      promptSeq++;
      const id = `00000000-0000-4000-8000-${String(promptSeq).padStart(12, '0')}`;
      const loadNode = Object.values(body.prompt).find(n => n.class_type === 'LoadImage');
      const uploadedName = typeof loadNode?.inputs.image === 'string' ? loadNode.inputs.image : undefined;
      const uploadedBytes = uploadedName ? uploads.get(uploadedName) : undefined;
      const submitted: SubmittedPrompt = {
        id,
        clientId: body.client_id ?? '',
        graph: body.prompt,
        ...(uploadedName ? { uploadedName } : {}),
        ...(uploadedBytes ? { uploadedBytes } : {}),
      };
      prompts.push(submitted);

      const produced = behavior.produce
        ? await behavior.produce(submitted)
        : { png: uploadedBytes ?? (await rgbaToPng(new Uint8Array(SIZE.width * SIZE.height * 4).fill(128), SIZE)), seconds: 1.5 };

      const saveNodeId = Object.entries(body.prompt).find(([, n]) => n.class_type === 'SaveImage')?.[0] ?? '8';
      if ('error' in produced) {
        history.set(id, {
          status: {
            status_str: 'error',
            messages: [
              ['execution_start', { timestamp: 1000 }],
              ['execution_error', {
                exception_type: produced.error.type,
                exception_message: produced.error.message,
              }],
            ],
          },
          outputs: {},
        });
      } else {
        const filename = `out_${promptSeq}.png`;
        outputs.set(filename, produced.png);
        const ms = Math.round((produced.seconds ?? 1.5) * 1000);
        history.set(id, {
          status: {
            status_str: 'success',
            messages: [
              ['execution_start', { timestamp: 1000 }],
              ['execution_success', { timestamp: 1000 + ms }],
            ],
          },
          outputs: {
            [saveNodeId]: { images: [{ filename, subfolder: '', type: 'output' }] },
          },
        });
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ prompt_id: id }));
      return;
    }
    if (req.method === 'GET' && url.pathname.startsWith('/history/')) {
      if (history500Left > 0) {
        history500Left--;
        res.writeHead(500);
        res.end('temporary history failure');
        return;
      }
      const id = url.pathname.slice('/history/'.length);
      const entry = history.get(id);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(entry ? { [id]: entry } : {}));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/view') {
      const filename = url.searchParams.get('filename') ?? '';
      const bytes = outputs.get(filename);
      if (!bytes) {
        res.writeHead(404);
        res.end('not found');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end(bytes);
      return;
    }
    res.writeHead(404);
    res.end('not found');
  };

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void handleRequest(req, res);
  });

  await new Promise<void>(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const url = `http://127.0.0.1:${address.port}`;
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { url, prompts, uploads, setQueueBusy: (busy: boolean) => { behavior.queueBusy = busy; } };
}

void test('closed-opening preflight accepts 5-column and 6-column new cases, rejects 3-column, and skips pond', () => {
  const validCases: SplitEditCase[] = [
    { name: 'dark-realistic', text: 'A moonlit vault with a bronze frame.', grid: { columns: 5, rows: 3 } },
    { name: 'cartoon-large', text: 'A bright orchard with a timber frame.', grid: { columns: 6, rows: 5 } },
    { name: 'mid-style', text: 'A sunken library with an inlaid frame.', grid: { columns: 5, rows: 3 } },
    { name: 'pond', text: 'A synthetic twilight pond with one bronze lantern on each side.', grid: { columns: 5, rows: 3 }, isPond: true },
  ];
  assert.doesNotThrow(() => preflightNewCaseOpenings(validCases, SIZE));

  const badThreeCol: SplitEditCase[] = [
    { name: 'narrow-3col', text: 'A small shrine with a carved frame.', grid: { columns: 3, rows: 3 } },
  ];
  assert.throws(() => preflightNewCaseOpenings(badThreeCol, SIZE), PreflightError);
});

void test('pond reel-area scoring enforces planner ruling on 362, 363, 384, wrong left edge, and sideways offset', () => {
  const pondRgba = makeSyntheticConcept(SIZE, POND_REGIONS, true);
  const key = chooseKeyColor(pondRgba);

  // 1. Pond painted down to recorded bottom y=362 (height 294) -> vertical-offset-only position limit refusal.
  const painted362 = paintKeyColor(pondRgba, SIZE, { x: 357, y: 68, width: 451, height: 294 }, key.name);
  const r362 = classifyReelAreaOutcome(pondRgba, painted362, SIZE, key, {
    isPond: true,
    recordedOpening: POND_REGIONS.opening,
  });
  assert.equal(r362.status, 'position_limit_refused');
  assert.equal(r362.reason, "refused by the app's position limit");

  // 2. Pond painted one row further to y=363 (height 295) -> accepted by app's findReelArea.
  const painted363 = paintKeyColor(pondRgba, SIZE, { x: 357, y: 68, width: 451, height: 295 }, key.name);
  const r363 = classifyReelAreaOutcome(pondRgba, painted363, SIZE, key, {
    isPond: true,
    recordedOpening: POND_REGIONS.opening,
  });
  assert.equal(r363.status, 'accepted');

  // 3. Pond painted to wooden posts' ends y=384 (height 316) -> accepted cleanly.
  const painted384 = paintKeyColor(pondRgba, SIZE, { x: 357, y: 68, width: 451, height: 316 }, key.name);
  const r384 = classifyReelAreaOutcome(pondRgba, painted384, SIZE, key, {
    isPond: true,
    recordedOpening: POND_REGIONS.opening,
  });
  assert.equal(r384.status, 'accepted');

  // 4. Pond painted to y=362 with left edge shifted 17px (exceeds 8px tolerance) -> ordinary failure.
  const paintedWrongLeft = paintKeyColor(pondRgba, SIZE, { x: 340, y: 68, width: 468, height: 294 }, key.name);
  const rWrongLeft = classifyReelAreaOutcome(pondRgba, paintedWrongLeft, SIZE, key, {
    isPond: true,
    recordedOpening: POND_REGIONS.opening,
  });
  assert.equal(rWrongLeft.status, 'failed');

  // 5. Sideways offset (> 0.12) is an ordinary failure, never position_limit_refused.
  const shiftedConcept = makeSyntheticConcept(SIZE, {
    frame: { x: 60, y: 10, width: 644, height: 496 },
    opening: { x: 150, y: 68, width: 451, height: 294 },
    left: { x: 10, y: 392, width: 40, height: 192 },
    right: { x: 928, y: 392, width: 106, height: 192 },
  }, true);
  const shiftedKey = chooseKeyColor(shiftedConcept);
  const paintedSideways = paintKeyColor(shiftedConcept, SIZE, { x: 150, y: 68, width: 451, height: 294 }, shiftedKey.name);
  const rSideways = classifyReelAreaOutcome(shiftedConcept, paintedSideways, SIZE, shiftedKey, {
    isPond: true,
    recordedOpening: { x: 150, y: 68, width: 451, height: 294 },
  });
  assert.equal(rSideways.status, 'failed');
});

void test('honest edit measurements give low error for clean edit, explicit failure for unchanged edit and pure noise, and omit unmeasured masks', () => {
  const concept = makeSyntheticConcept(SIZE, POND_REGIONS, true);
  const targetMask = new Uint8Array(SIZE.width * SIZE.height);
  for (const rect of [POND_REGIONS.left, POND_REGIONS.right]) {
    for (let y = rect.y; y < rect.y + rect.height; y++) {
      targetMask.fill(1, y * SIZE.width + rect.x, y * SIZE.width + rect.x + rect.width);
    }
  }

  // Clean edit: removes left and right props into background color, leaves everything outside identical.
  const cleanEdit = new Uint8Array(concept);
  fillRect(cleanEdit, SIZE, POND_REGIONS.left, 46, 56, 72);
  fillRect(cleanEdit, SIZE, POND_REGIONS.right, 46, 56, 72);
  const cleanMeasures = measureEditResult({
    step: 'remove-foreground',
    inputRgba: concept,
    rawOutputRgba: cleanEdit,
    size: SIZE,
    targetMask,
    conceptRgba: concept,
  });
  assert.equal(cleanMeasures.automatedFailure, null);
  assert.ok(cleanMeasures.reassemblyDiff !== null && cleanMeasures.reassemblyDiff <= 0.5);
  assert.ok(cleanMeasures.outsideMaskMeanDiff !== null && cleanMeasures.outsideMaskMeanDiff <= 0.5);

  // Unchanged edit: identical to input -> explicit failure.
  const unchangedMeasures = measureEditResult({
    step: 'remove-foreground',
    inputRgba: concept,
    rawOutputRgba: new Uint8Array(concept),
    size: SIZE,
    targetMask,
    conceptRgba: concept,
  });
  assert.ok(unchangedMeasures.automatedFailure !== null);
  assert.match(unchangedMeasures.automatedFailure, /unchanged/i);

  // Pure noise everywhere: deterministic high-amplitude noise -> clearly high error and explicit failure!
  const noise = new Uint8Array(concept.length);
  for (let i = 0; i < noise.length; i += 4) {
    noise[i] = (i * 73) & 255;
    noise[i + 1] = (i * 151 + 40) & 255;
    noise[i + 2] = (i * 223 + 90) & 255;
    noise[i + 3] = 255;
  }
  const noiseMeasures = measureEditResult({
    step: 'remove-foreground',
    inputRgba: concept,
    rawOutputRgba: noise,
    size: SIZE,
    targetMask,
    conceptRgba: concept,
  });
  assert.ok(noiseMeasures.automatedFailure !== null);
  assert.ok(noiseMeasures.outsideMaskMeanDiff !== null && noiseMeasures.outsideMaskMeanDiff > 40);
  assert.ok(noiseMeasures.reassemblyDiff !== null && noiseMeasures.reassemblyDiff > 30);

  // Without targetMask: outsideMaskMeanDiff and reassemblyDiff are omitted (null), NEVER guessed from fake boxes,
  // yet pure noise and unchanged edit STILL explicitly fail!
  const unmaskedClean = measureEditResult({
    step: 'remove-foreground',
    inputRgba: concept,
    rawOutputRgba: cleanEdit,
    size: SIZE,
  });
  assert.equal(unmaskedClean.outsideMaskMeanDiff, null);
  assert.equal(unmaskedClean.reassemblyDiff, null);
  assert.equal(unmaskedClean.automatedFailure, null);

  const unmaskedNoise = measureEditResult({
    step: 'remove-foreground',
    inputRgba: concept,
    rawOutputRgba: noise,
    size: SIZE,
  });
  assert.equal(unmaskedNoise.outsideMaskMeanDiff, null);
  assert.ok(unmaskedNoise.automatedFailure !== null);
});

void test('preflight refuses missing models/nodes and missing pond concept before queueing any job', async t => {
  const workDir = await mkdtemp(join(tmpdir(), 'scenaria-part1-preflight-'));
  t.after(() => rm(workDir, { recursive: true, force: true }));

  const standIn = await startStandInComfy(t, {
    objectInfo: makeStandardObjectInfo({ omitModels: [SET1_MODELS.fillControlPatch] }),
  });

  const pondPng = await rgbaToPng(makeSyntheticConcept(SIZE, POND_REGIONS, true), SIZE);
  const pondPath = join(workDir, 'pond.png');
  await writeFile(pondPath, pondPng);

  const inputs: SplitEditInputs = {
    seeds: [101],
    cases: [
      {
        name: 'pond',
        text: 'A synthetic twilight pond with one bronze lantern on each side.',
        grid: { columns: 5, rows: 3 },
        isPond: true,
        conceptPicturePath: pondPath,
        conceptSha256: sha256Hex(pondPng),
        regions: POND_REGIONS,
      },
    ],
  };

  await assert.rejects(
    () => runSplitEditsTrial({ comfyUrl: standIn.url, inputs, outDir: join(workDir, 'out'), sets: ['baseline', 'set1'] }),
    (err: unknown) => {
      assert.ok(err instanceof MissingModelsError);
      assert.ok(err.missing.some(m => m.includes(SET1_MODELS.fillControlPatch)));
      return true;
    },
  );
  assert.equal(standIn.prompts.length, 0);

  // Missing pond concept path or wrong SHA-256 refuses before any prompt is queued.
  const fullStandIn = await startStandInComfy(t);
  await assert.rejects(
    () => runSplitEditsTrial({
      comfyUrl: fullStandIn.url,
      inputs: {
        seeds: [101],
        cases: [{ name: 'pond', text: 'A synthetic twilight pond.', grid: { columns: 5, rows: 3 }, isPond: true }],
      },
      outDir: join(workDir, 'out-bad-pond'),
      sets: ['baseline'],
    }),
    PreflightError,
  );
  await assert.rejects(
    () => runSplitEditsTrial({
      comfyUrl: fullStandIn.url,
      inputs: {
        seeds: [101],
        cases: [{
          name: 'pond',
          text: 'A synthetic twilight pond.',
          grid: { columns: 5, rows: 3 },
          isPond: true,
          conceptPicturePath: pondPath,
          conceptSha256: '0'.repeat(64),
        }],
      },
      outDir: join(workDir, 'out-bad-sha'),
      sets: ['baseline'],
    }),
    PreflightError,
  );
  assert.equal(fullStandIn.prompts.length, 0);

  // --check-only --part set2 fails closed when set2 templates are not configured.
  const inputsPath = join(workDir, 'inputs.json');
  await writeFile(inputsPath, JSON.stringify(inputs, null, 2));
  await assert.rejects(
    () => runCli(['--comfy', fullStandIn.url, '--inputs', inputsPath, '--out', join(workDir, 'out-set2'), '--part', 'set2', '--check-only']),
    MissingModelsError,
  );
  assert.equal(fullStandIn.prompts.length, 0);
});

void test('end-to-end adversarial stand-in verifies upload renaming, real app split inputs, pond needs-a-decision, resume, judgments, Set 2 hash isolation, and comparison page', async t => {
  const workDir = await mkdtemp(join(tmpdir(), 'scenaria-part1-e2e-'));
  t.after(() => rm(workDir, { recursive: true, force: true }));

  const newOpening = openingRectForGrid(5, 3, SIZE);
  const newRegions = {
    frame: { x: newOpening.x - 40, y: newOpening.y - 36, width: newOpening.width + 80, height: newOpening.height + 72 },
    opening: newOpening,
    left: { x: 72, y: 380, width: 112, height: 200 },
    right: { x: 968, y: 380, width: 112, height: 200 },
  };
  const newConceptRgba = makeSyntheticConcept(SIZE, newRegions, false);
  const pondConceptRgba = makeSyntheticConcept(SIZE, POND_REGIONS, true);
  const newConceptPng = await rgbaToPng(newConceptRgba, SIZE);
  const pondConceptPng = await rgbaToPng(pondConceptRgba, SIZE);

  const newPath = join(workDir, 'dark-realistic.png');
  const pondPath = join(workDir, 'pond.png');
  await writeFile(newPath, newConceptPng);
  await writeFile(pondPath, pondConceptPng);

  let sawTransparentLayerFillGuide = false;
  let sawBareForRemoveFrame = false;

  const standIn = await startStandInComfy(t, {
    renameUploads: true,
    objectInfo: makeStandardObjectInfo({
      extraModels: { diffusion_models: ['qwen_image_edit_2511_test.safetensors'] },
    }),
    produce: async submitted => {
      assert.ok(submitted.uploadedName && submitted.uploadedName.includes('(1)'), 'must use ComfyUI renamed upload filename');
      assert.ok(submitted.uploadedBytes, 'uploaded image bytes must exist');
      const decoded = await pngToRgba(submitted.uploadedBytes);
      const isPond = submitted.clientId.includes('_pond_');
      const regions = isPond ? POND_REGIONS : newRegions;

      // Inspect prompts to see which step is running.
      const texts = Object.values(submitted.graph)
        .filter(n => n.class_type === 'CLIPTextEncode' && typeof n.inputs.text === 'string')
        .map(n => String(n.inputs.text));
      const positiveText = texts.find(txt => txt.length > 0) ?? '';

      if (submitted.clientId.includes('_reel-area_')) {
        // Key color is mentioned in prompt.
        const keyName = ['bright green', 'bright magenta', 'bright blue', 'bright yellow'].find(c => positiveText.includes(c)) ?? 'bright green';
        // Pond paints down to y=362 (height 294) -> triggers position_limit_refused -> "needs a decision".
        const painted = paintKeyColor(decoded.rgba, SIZE, regions.opening, keyName);
        return { png: await rgbaToPng(painted, SIZE), seconds: 1.2 };
      }

      if (submitted.clientId.includes('_layer-fill_')) {
        // Verify real lightingGuide input: must have transparent mask pixels (alpha === 0) inside hidden regions,
        // and RGB inside those regions must already be pre-filled (not the original orange side prop!).
        let zeroAlphaCount = 0;
        for (let i = 3; i < decoded.rgba.length; i += 4) {
          if (decoded.rgba[i] === 0) zeroAlphaCount++;
        }
        assert.ok(zeroAlphaCount > 1000, `layer-fill upload must carry real alpha=0 mask (got ${zeroAlphaCount})`);
        sawTransparentLayerFillGuide = true;
        // Fill masked pixels smoothly with background tone and make opaque.
        const out = new Uint8Array(decoded.rgba);
        for (let i = 0; i < out.length; i += 4) {
          if (out[i + 3] === 0) {
            out[i] = 48;
            out[i + 1] = 58;
            out[i + 2] = 74;
          }
          out[i + 3] = 255;
        }
        return { png: await rgbaToPng(out, SIZE), seconds: 1.4 };
      }

      if (submitted.clientId.includes('_remove-frame_')) {
        // Verify input is frozen bare (side props already removed, NOT original bright orange props!).
        const leftCenter = ((regions.left.y + 40) * SIZE.width + (regions.left.x + 40)) * 4;
        assert.ok(decoded.rgba[leftCenter]! < 100, `remove-frame must receive frozen bare, not full concept (red=${decoded.rgba[leftCenter]})`);
        sawBareForRemoveFrame = true;
        const out = new Uint8Array(decoded.rgba);
        fillRect(out, SIZE, regions.frame, 46, 56, 72);
        return { png: await rgbaToPng(out, SIZE), seconds: 1.6 };
      }

      // remove-foreground (left or right).
      const out = new Uint8Array(decoded.rgba);
      if (positiveText.includes('on the left')) {
        fillRect(out, SIZE, regions.left, 46, 56, 72);
      } else if (positiveText.includes('on the right')) {
        fillRect(out, SIZE, regions.right, 46, 56, 72);
      } else {
        fillRect(out, SIZE, regions.left, 46, 56, 72);
        fillRect(out, SIZE, regions.right, 46, 56, 72);
      }
      return { png: await rgbaToPng(out, SIZE), seconds: 1.1 };
    },
  });

  const inputs: SplitEditInputs = {
    seeds: [101, 202, 303],
    cases: [
      {
        name: 'dark-realistic',
        text: 'A moonlit vault with a bronze frame, an iron lantern on the left and a brass lantern on the right.',
        grid: { columns: 5, rows: 3 },
        conceptPicturePath: newPath,
        conceptSha256: sha256Hex(newConceptPng),
        regions: newRegions,
      },
      {
        name: 'pond',
        text: 'A synthetic twilight pond with one bronze lantern on each side.',
        grid: { columns: 5, rows: 3 },
        isPond: true,
        conceptPicturePath: pondPath,
        conceptSha256: sha256Hex(pondConceptPng),
        regions: POND_REGIONS,
      },
    ],
  };

  const outDir = join(workDir, 'out');
  const turnDir = join(workDir, 'card-turn');
  const summary1 = await runSplitEditsTrial({
    comfyUrl: standIn.url,
    inputs,
    outDir,
    sets: ['baseline', 'set1'],
    turnDir,
    owner: 'part1-test',
  });

  assert.ok(sawTransparentLayerFillGuide, 'layer-fill must upload frozen lightingGuide with alpha=0 mask');
  assert.ok(sawBareForRemoveFrame, 'remove-frame must receive frozen bare');
  assert.equal(existsSync(turnDir), false, 'cardTurn lock must be released after run');
  assert.equal(summary1.executedTries, 2 * 3 * 4 * 2); // 2 cases x 3 seeds x 4 steps x 2 sets = 48 tries

  const promptsAfterFirstRun = standIn.prompts.length;
  // Re-running must repeat ZERO finished tries!
  const summary2 = await runSplitEditsTrial({
    comfyUrl: standIn.url,
    inputs,
    outDir,
    sets: ['baseline', 'set1'],
  });
  assert.equal(summary2.executedTries, 0);
  assert.equal(standIn.prompts.length, promptsAfterFirstRun);

  // Check pond reel-area "needs a decision" and Set 2 NOT triggered for reel-area!
  const reportPending = await evaluateSplitEdits(outDir, inputs);
  const reelGate = reportPending.steps['reel-area'].set1;
  assert.equal(reelGate.status, 'pass');
  assert.equal(reelGate.pondDecisionNeeded, true);
  assert.equal(reelGate.excludedPositionLimitTries.baseline, 3);
  assert.equal(reelGate.excludedPositionLimitTries.candidate, 3);
  assert.ok(!reportPending.set2NeededSteps.includes('reel-area'));
  // Human-judged steps stay pending_judgment and NEVER trigger Set 2!
  assert.equal(reportPending.steps['remove-foreground'].set1.status, 'pending');
  assert.equal(reportPending.set2NeededSteps.length, 0);

  // Test required null judgment field stays pending_judgment.
  const partialJudgments: HumanJudgments = {};
  for (const c of inputs.cases) {
    for (const set of ['baseline', 'set1'] as const) {
      for (const step of ['remove-foreground', 'remove-frame', 'layer-fill'] as const) {
        for (const seed of inputs.seeds) {
          partialJudgments[`${c.name}/${set}/${step}/${seed}`] = {
            overallUsable: true,
            // Explicitly null on remove-foreground -> must stay pending_judgment!
            emptiedBackgroundUsable: step === 'remove-foreground' ? null : true,
          };
        }
      }
    }
  }
  const reportWithNull = await evaluateSplitEdits(outDir, inputs, partialJudgments);
  assert.equal(reportWithNull.steps['remove-foreground'].set1.status, 'pending');
  assert.equal(reportWithNull.steps['remove-frame'].set1.status, 'pass');
  assert.equal(reportWithNull.steps['layer-fill'].set1.status, 'pass');

  // Complete judgments where Set 1 fails remove-foreground -> triggers Set 2 ONLY for remove-foreground.
  const finalJudgments: HumanJudgments = { ...partialJudgments };
  for (const c of inputs.cases) {
    for (const seed of inputs.seeds) {
      finalJudgments[`${c.name}/baseline/remove-foreground/${seed}`] = { overallUsable: true, emptiedBackgroundUsable: true };
      finalJudgments[`${c.name}/set1/remove-foreground/${seed}`] = { overallUsable: false, emptiedBackgroundUsable: false };
    }
  }
  await writeFile(join(outDir, 'judgments.json'), JSON.stringify(finalJudgments, null, 2));

  // Verify Set 2 template can be added to inputs WITHOUT triggering InputMismatchError on baseline/set1,
  // AND that a non-empty negative prompt is preserved verbatim!
  const set2Template = {
    '1': { class_type: 'UNETLoader', inputs: { unet_name: 'qwen_image_edit_2511_test.safetensors', weight_dtype: 'default' } },
    '2': { class_type: 'CLIPLoader', inputs: { clip_name: SET1_MODELS.editClip, type: 'flux2', device: 'default' } },
    '3': { class_type: 'VAELoader', inputs: { vae_name: SET1_MODELS.editVae } },
    '4': { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 0], text: '__PROMPT__' } },
    '5': { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 0], text: 'KEEP_THIS_NEGATIVE_PROMPT' } },
    '9': { class_type: 'LoadImage', inputs: { image: '__INPUT__' } },
    '10': { class_type: 'VAEEncode', inputs: { pixels: ['9', 0], vae: ['3', 0] } },
    '11': { class_type: 'ReferenceLatent', inputs: { conditioning: ['4', 0], latent: ['10', 0] } },
    '12': { class_type: 'ReferenceLatent', inputs: { conditioning: ['5', 0], latent: ['10', 0] } },
    '13': { class_type: 'EmptyFlux2LatentImage', inputs: { width: 1152, height: 672, batch_size: 1 } },
    '14': { class_type: 'Flux2Scheduler', inputs: { steps: 4, width: 1152, height: 672 } },
    '15': { class_type: 'KSamplerSelect', inputs: { sampler_name: 'euler' } },
    '16': { class_type: 'RandomNoise', inputs: { noise_seed: 0 } },
    '17': { class_type: 'CFGGuider', inputs: { model: ['1', 0], positive: ['11', 0], negative: ['12', 0], cfg: 1 } },
    '18': { class_type: 'SamplerCustomAdvanced', inputs: { noise: ['16', 0], guider: ['17', 0], sampler: ['15', 0], sigmas: ['14', 0], latent_image: ['13', 0] } },
    '7': { class_type: 'VAEDecode', inputs: { samples: ['18', 0], vae: ['3', 0] } },
    '8': { class_type: 'SaveImage', inputs: { images: ['7', 0], filename_prefix: '__PREFIX__' } },
  };
  const inputsWithSet2: SplitEditInputs = {
    ...inputs,
    workflowTemplates: { 'set2:remove-foreground': set2Template },
  };

  await runSplitEditsTrial({
    comfyUrl: standIn.url,
    inputs: inputsWithSet2,
    outDir,
    sets: ['set2'],
    steps: ['remove-foreground'],
  });
  const set2Prompt = standIn.prompts.at(-1);
  assert.ok(set2Prompt);
  assert.equal(set2Prompt.graph['5']?.inputs.text, 'KEEP_THIS_NEGATIVE_PROMPT', 'negative prompt must not be overwritten');
  assert.notEqual(set2Prompt.graph['4']?.inputs.text, '__PROMPT__', 'positive prompt must be injected');

  // Verify --part page automatically loads <outDir>/judgments.json and renders comparison.html.
  const inputsFile = join(workDir, 'inputs-set2.json');
  await writeFile(inputsFile, JSON.stringify(inputsWithSet2, null, 2));
  await runCli(['--inputs', inputsFile, '--out', outDir, '--part', 'page']);
  const html = await readFile(join(outDir, 'comparison.html'), 'utf8');
  assert.match(html, /data:image\/jpeg;base64,/);
  assert.match(html, /href="[^"]+\.png"/);
  assert.match(html, /needs a decision/i);
  assert.match(html, /Baseline/);
  assert.match(html, /Set 1/);
  assert.match(html, /Set 2/);
  assert.match(html, /not measured/i);
  assert.match(html, /excluded/i);
});

void test('safe pending resume survives /history 500 without double-painting, exact OOM detection ignores "throne room", and busy queue stops cleanly', async t => {
  const workDir = await mkdtemp(join(tmpdir(), 'scenaria-part1-resume-'));
  t.after(() => rm(workDir, { recursive: true, force: true }));

  const opening = openingRectForGrid(5, 3, SIZE);
  const regions = {
    frame: { x: opening.x - 40, y: opening.y - 36, width: opening.width + 80, height: opening.height + 72 },
    opening,
    left: { x: 72, y: 380, width: 112, height: 200 },
    right: { x: 968, y: 380, width: 112, height: 200 },
  };
  const conceptRgba = makeSyntheticConcept(SIZE, regions, false);
  const conceptPng = await rgbaToPng(conceptRgba, SIZE);
  const conceptPath = join(workDir, 'vault.png');
  await writeFile(conceptPath, conceptPng);

  const inputs: SplitEditInputs = {
    seeds: [101],
    cases: [{
      name: 'vault',
      text: 'A throne room vault with an ornate frame, a torch on the left and a chalice on the right.',
      grid: { columns: 5, rows: 3 },
      conceptPicturePath: conceptPath,
      conceptSha256: sha256Hex(conceptPng),
      regions,
    }],
  };

  // 1. Transient /history 500 leaves .pending.json intact and resumes WITHOUT re-submitting /prompt.
  const standIn500 = await startStandInComfy(t, {
    history500Count: 1,
    produce: async submitted => {
      const decoded = await pngToRgba(submitted.uploadedBytes!);
      const keyName = ['bright green', 'bright magenta', 'bright blue', 'bright yellow'].find(c =>
        Object.values(submitted.graph).some(n => typeof n.inputs.text === 'string' && n.inputs.text.includes(c)),
      ) ?? 'bright green';
      return { png: await rgbaToPng(paintKeyColor(decoded.rgba, SIZE, opening, keyName), SIZE) };
    },
  });
  const out500 = join(workDir, 'out-500');
  await assert.rejects(() => runSplitEditsTrial({
    comfyUrl: standIn500.url,
    inputs,
    outDir: out500,
    sets: ['baseline'],
    steps: ['reel-area'],
  }));
  assert.equal(standIn500.prompts.length, 1);
  // Resume: must poll the existing prompt_id and NOT queue a second prompt!
  await runSplitEditsTrial({
    comfyUrl: standIn500.url,
    inputs,
    outDir: out500,
    sets: ['baseline'],
    steps: ['reel-area'],
  });
  assert.equal(standIn500.prompts.length, 1, 'resuming after /history 500 must not double-paint');

  // 2. "throne room" error is NOT OOM; torch.OutOfMemoryError IS OOM and fails gate.
  const standInThrone = await startStandInComfy(t, {
    produce: () => Promise.resolve({ error: { type: 'ValueError', message: 'Failed while parsing throne room prompt' } }),
  });
  const outThrone = join(workDir, 'out-throne');
  await assert.rejects(() => runSplitEditsTrial({
    comfyUrl: standInThrone.url,
    inputs,
    outDir: outThrone,
    sets: ['baseline'],
    steps: ['reel-area'],
  }));
  // Non-OOM execution error stops cleanly without recording oom: true.
  const throneFiles = existsSync(join(outThrone, 'vault', 'baseline', 'reel-area'))
    ? await readdir(join(outThrone, 'vault', 'baseline', 'reel-area'))
    : [];
  assert.ok(!throneFiles.includes('101.json'), 'non-OOM execution error should not be recorded as permanent OOM failure');

  const standInOom = await startStandInComfy(t, {
    produce: () => Promise.resolve({ error: { type: 'torch.OutOfMemoryError', message: 'CUDA out of memory. Tried to allocate 2.00 GiB' } }),
  });
  const outOom = join(workDir, 'out-oom');
  await runSplitEditsTrial({
    comfyUrl: standInOom.url,
    inputs,
    outDir: outOom,
    sets: ['set1'],
    steps: ['reel-area'],
  });
  const oomReport = await evaluateSplitEdits(outOom, inputs);
  assert.equal(oomReport.steps['reel-area'].set1.status, 'fail');
  assert.match(oomReport.steps['reel-area'].set1.reason, /out of memory/i);

  // 3. Busy /queue stops cleanly without queueing or marking failed.
  const standInBusy = await startStandInComfy(t, { queueBusy: true });
  await assert.rejects(() => runSplitEditsTrial({
    comfyUrl: standInBusy.url,
    inputs,
    outDir: join(workDir, 'out-busy'),
    sets: ['baseline'],
    steps: ['reel-area'],
  }));
  assert.equal(standInBusy.prompts.length, 0);

  // 4. Bare step template key never overrides baseline/set1, and raw outside-mask corruption in multi-object
  // remove-foreground is caught even after applyStage masking!
  const standInCorrupt = await startStandInComfy(t, {
    produce: async submitted => {
      // Bare template had a bogus model name; verify it was NOT used for set1.
      assert.ok(
        !Object.values(submitted.graph).some(n => n.inputs.unet_name === 'bogus_bare_override.safetensors'),
        'bare step template key must never override set1',
      );
      const decoded = await pngToRgba(submitted.uploadedBytes!);
      const out = new Uint8Array(decoded.rgba);
      // Remove left/right cleanly AND corrupt a large background patch outside the target mask.
      fillRect(out, SIZE, regions.left, 46, 56, 72);
      fillRect(out, SIZE, regions.right, 46, 56, 72);
      fillRect(out, SIZE, { x: 400, y: 20, width: 320, height: 180 }, 240, 20, 200);
      return { png: await rgbaToPng(out, SIZE) };
    },
  });
  const inputsWithBareKey: SplitEditInputs = {
    ...inputs,
    workflowTemplates: {
      'remove-foreground': {
        '1': { class_type: 'UNETLoader', inputs: { unet_name: 'bogus_bare_override.safetensors', weight_dtype: 'default' } },
      },
    },
  };
  const outCorrupt = join(workDir, 'out-corrupt');
  await runSplitEditsTrial({
    comfyUrl: standInCorrupt.url,
    inputs: inputsWithBareKey,
    outDir: outCorrupt,
    sets: ['set1'],
    steps: ['remove-foreground'],
  });
  const corruptReport = await evaluateSplitEdits(outCorrupt, inputsWithBareKey, {
    'vault/set1/remove-foreground/101': { overallUsable: true, emptiedBackgroundUsable: true },
  });
  const corruptTry = corruptReport.tries['vault/set1/remove-foreground/101']!;
  assert.equal(corruptTry.verdict, 'failed', 'raw outside-mask corruption must fail automated reconstruction check');
  assert.ok(corruptTry.record?.reassemblyDiff !== null && corruptTry.record!.reassemblyDiff > 3.1);
});

void test('Part 1 tool stays isolated from app code and has zero Part 2 imports or steps', async () => {
  assert.deepEqual([...PART1_STEPS], ['remove-foreground', 'reel-area', 'remove-frame', 'layer-fill']);
  const toolSource = await readFile(resolve(import.meta.dirname, '../tools/trial-split-edits.ts'), 'utf8');
  assert.doesNotMatch(toolSource, /trial-whole-game/);
  assert.doesNotMatch(toolSource, /part2|upscale|symbol-sheet|bonus-background|upright-background|hidden-part|thinner-bars/);
  // Confirm no production file in apps/scenaria/{api,hosted,studio,worker} imports trial-split-edits.
  for (const dir of ['api', 'hosted', 'studio', 'worker']) {
    const entries = await readdir(resolve(import.meta.dirname, '..', dir), { recursive: true });
    for (const entry of entries) {
      if (!entry.endsWith('.ts') && !entry.endsWith('.tsx')) continue;
      const content = await readFile(resolve(import.meta.dirname, '..', dir, entry), 'utf8');
      assert.doesNotMatch(content, /trial-split-edits/, `${dir}/${entry} must never import trial-split-edits`);
    }
  }
  // Confirm renderComparisonPage is exported and usable directly.
  assert.equal(typeof renderComparisonPage, 'function');
  assert.equal(typeof preflightComfyModels, 'function');
});
