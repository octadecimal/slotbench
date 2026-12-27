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
  detectConceptGuideLayout,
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
  type CaseSpec,
  type HumanJudgment,
  type TrialInputs,
} from '../tools/trial-whole-game.ts';

function tempDir(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'scenaria-wg-trial-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

type NodeSchema = {
  input: {
    required: Record<string, readonly [string | readonly string[], ...unknown[]]>;
    optional?: Record<string, readonly [string | readonly string[], ...unknown[]]>;
  };
  output: readonly string[];
};

/** Exact ComfyUI 0.25.0 node contracts derived from installed Python source and bundled templates. */
const realObjectInfo: Record<string, NodeSchema> = {
  CheckpointLoaderSimple: {
    input: { required: { ckpt_name: [['flux1-dev-fp8.safetensors', 'sam3.1_multiplex_fp16.safetensors']] } },
    output: ['MODEL', 'CLIP', 'VAE'],
  },
  UNETLoader: {
    input: {
      required: {
        unet_name: [['flux1-dev-kontext_fp8_scaled.safetensors', 'z_image_turbo_int8_convrot.safetensors', 'flux-2-klein-4b.safetensors']],
        weight_dtype: [['default', 'fp8_e4m3fn', 'fp8_e4m3fn_fast', 'fp8_e5m2']],
      },
    },
    output: ['MODEL'],
  },
  UnetLoaderGGUF: {
    input: { required: { unet_name: [['custom-qwen-2512.gguf', 'custom-qwen-edit.gguf']] } },
    output: ['MODEL'],
  },
  CLIPLoader: {
    input: {
      required: {
        clip_name: [['qwen_3_4b_fp4_mixed.safetensors', 'qwen_3_4b_fp4_flux2.safetensors', 'qwen_2.5_vl_7b_fp8_scaled.safetensors']],
        type: [['qwen_image', 'flux2', 'lumina2']],
      },
      optional: { device: [['default', 'cpu']] },
    },
    output: ['CLIP'],
  },
  VAELoader: {
    input: { required: { vae_name: [['ae.safetensors', 'flux2-vae.safetensors', 'qwen_image_vae.safetensors']] } },
    output: ['VAE'],
  },
  ModelPatchLoader: {
    input: { required: { name: [['Z-Image-Turbo-Fun-Controlnet-Union-2.1-2602-8steps.safetensors']] } },
    output: ['MODEL_PATCH'],
  },
  LoraLoaderModelOnly: {
    input: { required: { model: ['MODEL'], lora_name: [['custom-lightning.safetensors']], strength_model: ['FLOAT'] } },
    output: ['MODEL'],
  },
  ControlNetLoader: {
    input: { required: { control_net_name: [['flux1-dev-controlnet-union-pro-2.0.safetensors', 'custom-controlnet.safetensors']] } },
    output: ['CONTROL_NET'],
  },
  ControlNetApplyAdvanced: {
    input: {
      required: {
        positive: ['CONDITIONING'],
        negative: ['CONDITIONING'],
        control_net: ['CONTROL_NET'],
        image: ['IMAGE'],
        strength: ['FLOAT'],
        start_percent: ['FLOAT'],
        end_percent: ['FLOAT'],
      },
      optional: { vae: ['VAE'] },
    },
    output: ['CONDITIONING', 'CONDITIONING'],
  },
  QwenImageDiffsynthControlnet: {
    input: {
      required: { model: ['MODEL'], model_patch: ['MODEL_PATCH'], vae: ['VAE'], image: ['IMAGE'], strength: ['FLOAT'] },
      optional: { mask: ['MASK'] },
    },
    output: ['MODEL'],
  },
  ZImageFunControlnet: {
    input: {
      required: { model: ['MODEL'], model_patch: ['MODEL_PATCH'], vae: ['VAE'], strength: ['FLOAT'] },
      optional: { image: ['IMAGE'], inpaint_image: ['IMAGE'], mask: ['MASK'] },
    },
    output: ['MODEL'],
  },
  ModelSamplingAuraFlow: {
    input: { required: { model: ['MODEL'], shift: ['FLOAT'] } },
    output: ['MODEL'],
  },
  CFGNorm: {
    input: { required: { model: ['MODEL'], strength: ['FLOAT'] }, optional: { pre_cfg: ['BOOLEAN'] } },
    output: ['MODEL'],
  },
  TextEncodeQwenImageEditPlus: {
    input: {
      required: { clip: ['CLIP'], prompt: ['STRING'] },
      optional: { vae: ['VAE'], image1: ['IMAGE'], image2: ['IMAGE'], image3: ['IMAGE'] },
    },
    output: ['CONDITIONING'],
  },
  FluxKontextMultiReferenceLatentMethod: {
    input: {
      required: {
        conditioning: ['CONDITIONING'],
        reference_latents_method: [['offset', 'index', 'uxo/uno', 'index_timestep_zero']],
      },
    },
    output: ['CONDITIONING'],
  },
  FluxKontextImageScale: {
    input: { required: { image: ['IMAGE'] } },
    output: ['IMAGE'],
  },
  ConditioningZeroOut: {
    input: { required: { conditioning: ['CONDITIONING'] } },
    output: ['CONDITIONING'],
  },
  Canny: {
    input: { required: { image: ['IMAGE'], low_threshold: ['FLOAT'], high_threshold: ['FLOAT'] } },
    output: ['IMAGE'],
  },
  CLIPTextEncode: {
    input: { required: { clip: ['CLIP'], text: ['STRING'] } },
    output: ['CONDITIONING'],
  },
  FluxGuidance: {
    input: { required: { conditioning: ['CONDITIONING'], guidance: ['FLOAT'] } },
    output: ['CONDITIONING'],
  },
  EmptySD3LatentImage: {
    input: { required: { width: ['INT'], height: ['INT'], batch_size: ['INT'] } },
    output: ['LATENT'],
  },
  EmptyFlux2LatentImage: {
    input: { required: { width: ['INT'], height: ['INT'], batch_size: ['INT'] } },
    output: ['LATENT'],
  },
  Flux2Scheduler: {
    input: { required: { steps: ['INT'], width: ['INT'], height: ['INT'] } },
    output: ['SIGMAS'],
  },
  KSamplerSelect: {
    input: { required: { sampler_name: [['euler', 'res_multistep']] } },
    output: ['SAMPLER'],
  },
  RandomNoise: {
    input: { required: { noise_seed: ['INT'] } },
    output: ['NOISE'],
  },
  CFGGuider: {
    input: { required: { model: ['MODEL'], positive: ['CONDITIONING'], negative: ['CONDITIONING'], cfg: ['FLOAT'] } },
    output: ['GUIDER'],
  },
  SamplerCustomAdvanced: {
    input: { required: { noise: ['NOISE'], guider: ['GUIDER'], sampler: ['SAMPLER'], sigmas: ['SIGMAS'], latent_image: ['LATENT'] } },
    output: ['LATENT', 'LATENT'],
  },
  LoadImage: {
    input: { required: { image: ['STRING'] } },
    output: ['IMAGE', 'MASK'],
  },
  VAEEncode: {
    input: { required: { pixels: ['IMAGE'], vae: ['VAE'] } },
    output: ['LATENT'],
  },
  SetLatentNoiseMask: {
    input: { required: { samples: ['LATENT'], mask: ['MASK'] } },
    output: ['LATENT'],
  },
  ReferenceLatent: {
    input: { required: { conditioning: ['CONDITIONING'] }, optional: { latent: ['LATENT'] } },
    output: ['CONDITIONING'],
  },
  KSampler: {
    input: {
      required: {
        model: ['MODEL'],
        positive: ['CONDITIONING'],
        negative: ['CONDITIONING'],
        latent_image: ['LATENT'],
        seed: ['INT'],
        steps: ['INT'],
        cfg: ['FLOAT'],
        sampler_name: [['euler', 'res_multistep']],
        scheduler: [['simple', 'normal']],
        denoise: ['FLOAT'],
      },
    },
    output: ['LATENT'],
  },
  VAEDecode: {
    input: { required: { samples: ['LATENT'], vae: ['VAE'] } },
    output: ['IMAGE'],
  },
  UpscaleModelLoader: {
    input: { required: { model_name: [['4x-UltraSharp.pth', '4xNomos2_realplksr_dysample.safetensors', 'custom-upscale.safetensors']] } },
    output: ['UPSCALE_MODEL'],
  },
  ImageUpscaleWithModel: {
    input: { required: { upscale_model: ['UPSCALE_MODEL'], image: ['IMAGE'] } },
    output: ['IMAGE'],
  },
  SAM3_Detect: {
    input: {
      required: {
        model: ['MODEL'],
        image: ['IMAGE'],
        threshold: ['FLOAT'],
        refine_iterations: ['INT'],
        individual_masks: ['BOOLEAN'],
      },
      optional: {
        conditioning: ['CONDITIONING'],
        bboxes: ['BBOX'],
        positive_coords: ['STRING'],
        negative_coords: ['STRING'],
      },
    },
    output: ['MASK', 'BBOX'],
  },
  BiRefNetRMBG: {
    input: {
      required: { image: ['IMAGE'], model: [['BiRefNet-general']] },
      optional: {
        mask_blur: ['INT'],
        mask_offset: ['INT'],
        invert_output: ['BOOLEAN'],
        refine_foreground: ['BOOLEAN'],
        background: [['Alpha', 'Color']],
        background_color: ['COLORCODE'],
      },
    },
    output: ['IMAGE', 'MASK'],
  },
  MaskToImage: {
    input: { required: { mask: ['MASK'] } },
    output: ['IMAGE'],
  },
  InvertMask: {
    input: { required: { mask: ['MASK'] } },
    output: ['MASK'],
  },
  JoinImageWithAlpha: {
    input: { required: { image: ['IMAGE'], alpha: ['MASK'] } },
    output: ['IMAGE'],
  },
  SaveImage: {
    input: { required: { images: ['IMAGE'], filename_prefix: ['STRING'] } },
    output: [],
  },
};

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
    controlnet: ['flux1-dev-controlnet-union-pro-2.0.safetensors', 'custom-controlnet.safetensors'],
    text_encoders: ['qwen_3_4b_fp4_mixed.safetensors', 'qwen_3_4b_fp4_flux2.safetensors', 'qwen_2.5_vl_7b_fp8_scaled.safetensors'],
    vae: ['ae.safetensors', 'flux2-vae.safetensors', 'qwen_image_vae.safetensors'],
    upscale_models: ['4x-UltraSharp.pth', '4xNomos2_realplksr_dysample.safetensors', 'custom-upscale.safetensors'],
    rmbg: ['BiRefNet/BiRefNet-general.safetensors'],
  };
}

function validateComfyGraphStrict(
  graph: Record<string, { class_type: string; inputs: Record<string, unknown> }>,
  objectInfo: Record<string, NodeSchema>,
  disabledNodes: Set<string>,
  availableModels: Record<string, string[]>,
  uploadedFilenames?: Set<string>,
): string | null {
  const modelFieldFolder: Record<string, Record<string, string>> = {
    CheckpointLoaderSimple: { ckpt_name: 'checkpoints' },
    UNETLoader: { unet_name: 'diffusion_models' },
    UnetLoaderGGUF: { unet_name: 'unet_gguf' },
    CLIPLoader: { clip_name: 'text_encoders' },
    VAELoader: { vae_name: 'vae' },
    ModelPatchLoader: { name: 'model_patches' },
    LoraLoaderModelOnly: { lora_name: 'loras' },
    ControlNetLoader: { control_net_name: 'controlnet' },
    UpscaleModelLoader: { model_name: 'upscale_models' },
  };

  for (const [nodeId, node] of Object.entries(graph)) {
    if (disabledNodes.has(node.class_type)) return `Missing node ${node.class_type}`;
    const schema = objectInfo[node.class_type];
    if (!schema) return `Unknown node type ${node.class_type} at ${nodeId}`;
    const allInputs = { ...schema.input.required, ...(schema.input.optional ?? {}) };

    for (const reqKey of Object.keys(schema.input.required)) {
      if (!(reqKey in node.inputs)) return `Node ${nodeId} (${node.class_type}) missing required input ${reqKey}`;
    }

    for (const [key, val] of Object.entries(node.inputs)) {
      const spec = allInputs[key];
      if (!spec) return `Node ${nodeId} (${node.class_type}) received unknown input ${key}`;
      const expectedType = spec[0];
      if (Array.isArray(val) && val.length === 2 && typeof val[0] === 'string' && typeof val[1] === 'number') {
        const src = graph[val[0]];
        if (!src) return `Node ${nodeId} references missing node ${val[0]}`;
        const srcSchema = objectInfo[src.class_type];
        if (!srcSchema) return `Unknown source node type ${src.class_type}`;
        const actualType = srcSchema.output[val[1]];
        if (!actualType) return `Node ${nodeId}.${key} references invalid slot ${val[1]} on ${val[0]} (${src.class_type})`;
        if (typeof expectedType === 'string' && actualType !== expectedType) {
          return `Type mismatch at ${nodeId}.${key}: expected ${expectedType}, got ${actualType} from ${val[0]}[${val[1]}]`;
        }
      } else if (Array.isArray(expectedType)) {
        if (typeof val !== 'string' || !expectedType.includes(val)) {
          return `Invalid combo value at ${nodeId} (${node.class_type}).${key}: ${JSON.stringify(val)}`;
        }
      } else if (typeof expectedType === 'string') {
        if (['MODEL', 'CLIP', 'VAE', 'CONDITIONING', 'LATENT', 'IMAGE', 'MASK', 'CONTROL_NET', 'MODEL_PATCH', 'NOISE', 'GUIDER', 'SAMPLER', 'SIGMAS', 'UPSCALE_MODEL', 'BBOX'].includes(expectedType)) {
          return `Node ${nodeId} (${node.class_type}).${key} requires linked ${expectedType}, got literal`;
        }
      }

      const folder = modelFieldFolder[node.class_type]?.[key];
      if (folder && typeof val === 'string') {
        if (!(availableModels[folder] ?? []).includes(val)) {
          return `Model ${folder}/${val} not available on host`;
        }
      }
      if (node.class_type === 'LoadImage' && key === 'image' && uploadedFilenames && typeof val === 'string') {
        if (!uploadedFilenames.has(val)) {
          return `LoadImage ${nodeId} references image "${val}" that was never uploaded`;
        }
      }
    }
  }

  const saveEntries = Object.entries(graph).filter(([, n]) => n.class_type === 'SaveImage');
  if (saveEntries.length !== 1) return `Expected exactly 1 SaveImage node, found ${saveEntries.length}`;

  const visited = new Set<string>();
  const stack = [saveEntries[0]![0]];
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

  for (const [id, node] of Object.entries(graph)) {
    if (!visited.has(id)) return `Node ${id} (${node.class_type}) is unused / not connected to SaveImage`;
  }
  return null;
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

/** Synthesizes a realistic framed concept with dark bounded panel, crisp frame rails, and left/right props. */
async function makeConceptScenePng(
  width: number,
  height: number,
  options?: {
    grid?: { columns: number; rows: number };
    openingKind?: 'compact' | 'wide';
    shiftOpeningX?: number;
    openBottom?: boolean;
    withSymbols?: boolean;
    textChunk?: string;
    seedOffset?: number;
  },
): Promise<Buffer> {
  const grid = options?.grid ?? { columns: 5, rows: 3 };
  const guide = guideRectangles({ width, height }, grid, options?.openingKind ?? 'compact');
  const shiftX = options?.shiftOpeningX ?? 0;
  const open = {
    x: guide.opening.x + shiftX,
    y: guide.opening.y,
    width: guide.opening.width,
    height: guide.opening.height,
  };
  const framePad = 12;
  const sOff = options?.seedOffset ?? 0;

  const rgba = paintRgba(width, height, (x, y) => {
    const inOpening = x >= open.x && x < open.x + open.width && y >= open.y && y < open.y + open.height;
    const inFrame = x >= open.x - framePad && x < open.x + open.width + framePad
      && y >= open.y - framePad && y < open.y + open.height + (options?.openBottom ? 0 : framePad);
    if (inOpening) {
      if (options?.withSymbols) {
        const cellW = open.width / grid.columns;
        const cellH = open.height / grid.rows;
        const cx = (x - open.x) % cellW;
        const cy = (y - open.y) % cellH;
        const nearBorder = cx < cellW * 0.08 || cx > cellW * 0.92 || cy < cellH * 0.1 || cy > cellH * 0.9;
        if (!nearBorder) {
          const dist = Math.hypot(cx - cellW / 2, cy - cellH / 2);
          if (dist < Math.min(cellW, cellH) * 0.25) return [210, 155, 45, 255];
        }
      }
      return [18, 22, 28, 255];
    }
    if (inFrame) {
      return [185, 145, 70, 255];
    }
    // Left prop
    if (x >= Math.floor(width * 0.05) && x < Math.floor(width * 0.19) && y >= Math.floor(height * 0.42) && y < Math.floor(height * 0.92)) {
      return [190, 95, 45, 255];
    }
    // Right prop
    if (x >= Math.floor(width * 0.81) && x < Math.floor(width * 0.95) && y >= Math.floor(height * 0.42) && y < Math.floor(height * 0.92)) {
      return [55, 130, 185, 255];
    }
    // Textured background scenery
    return [
      Math.min(255, 35 + ((x * 3 + y * 2 + sOff) % 24)),
      Math.min(255, 50 + ((x * 2 + y * 5 + sOff) % 24)),
      Math.min(255, 72 + ((x * 5 + y * 3 + sOff) % 24)),
      255,
    ];
  });

  const pipeline = sharp(rgba, { raw: { width, height, channels: 4 } });
  if (options?.textChunk) {
    return pipeline.png({ compressionLevel: 0 }).withMetadata({ exif: { IFD0: { ImageDescription: options.textChunk } } }).toBuffer();
  }
  return pipeline.png().toBuffer();
}

/** Synthesizes a valid key-colored reel area edit of a concept scene so `findReelArea` accepts it. */
async function makeKeyColoredReelPng(conceptPng: Buffer, opening: { x: number; y: number; width: number; height: number }, rgb: readonly [number, number, number]): Promise<Buffer> {
  const { data, info } = await sharp(conceptPng).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const out = Buffer.from(data);
  for (let y = opening.y; y < opening.y + opening.height; y++) {
    for (let x = opening.x; x < opening.x + opening.width; x++) {
      const idx = (y * info.width + x) * 4;
      out[idx] = rgb[0];
      out[idx + 1] = rgb[1];
      out[idx + 2] = rgb[2];
      out[idx + 3] = 255;
    }
  }
  return sharp(out, { raw: { width: info.width, height: info.height, channels: 4 } }).png().toBuffer();
}

/** Synthesizes an edit that cleanly replaces ONLY pixels inside `rect` with scenery colors. */
async function makeMaskedRegionEditPng(
  sourcePng: Buffer,
  rects: ReadonlyArray<{ x: number; y: number; width: number; height: number }>,
  options?: { outsideShift?: number; haloDiff?: number; haloRadius?: number },
): Promise<Buffer> {
  const { data, info } = await sharp(sourcePng).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const out = Buffer.from(data);
  const outsideShift = options?.outsideShift ?? 0;
  const haloDiff = options?.haloDiff ?? 0;
  const haloRadius = options?.haloRadius ?? 0;

  const inRect = (x: number, y: number, pad: number) => rects.some(r =>
    x >= r.x - pad && x < r.x + r.width + pad && y >= r.y - pad && y < r.y + r.height + pad,
  );

  for (let y = 0; y < info.height; y++) {
    for (let x = 0; x < info.width; x++) {
      const idx = (y * info.width + x) * 4;
      if (inRect(x, y, 0)) {
        out[idx] = Math.min(255, 42 + ((x * 3 + y * 2) % 20));
        out[idx + 1] = Math.min(255, 58 + ((x * 2 + y * 5) % 20));
        out[idx + 2] = Math.min(255, 80 + ((x * 5 + y * 3) % 20));
        out[idx + 3] = 255;
      } else if (haloRadius > 0 && inRect(x, y, haloRadius)) {
        out[idx] = Math.min(255, out[idx]! + haloDiff);
        out[idx + 1] = Math.min(255, out[idx + 1]! + haloDiff);
        out[idx + 2] = Math.min(255, out[idx + 2]! + haloDiff);
        out[idx + 3] = 255;
      } else if (outsideShift !== 0) {
        out[idx] = Math.min(255, Math.max(0, out[idx]! + outsideShift));
        out[idx + 1] = Math.min(255, Math.max(0, out[idx + 1]! + outsideShift));
        out[idx + 2] = Math.min(255, Math.max(0, out[idx + 2]! + outsideShift));
        out[idx + 3] = 255;
      } else {
        out[idx + 3] = 255;
      }
    }
  }
  return sharp(out, { raw: { width: info.width, height: info.height, channels: 4 } }).png().toBuffer();
}

/** Synthesizes a white-on-black mask PNG for `SAM3_Detect` or `BiRefNetRMBG` -> `MaskToImage`. */
async function makeMaskPng(width: number, height: number, rect: { x: number; y: number; width: number; height: number }): Promise<Buffer> {
  const rgba = paintRgba(width, height, (x, y) => {
    const inside = x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;
    return inside ? [255, 255, 255, 255] : [0, 0, 0, 255];
  });
  return sharp(rgba, { raw: { width, height, channels: 4 } }).png().toBuffer();
}

type UploadedEntry = { filename: string; bytes: Buffer };

type StandInBehavior = {
  availableModels: Record<string, string[]>;
  disabledNodes?: string[];
  busyQueue?: boolean;
  return400OnPromptCall?: number;
  status500OnPromptCall?: number;
  cancelOnClientMatch?: string;
  oomOnClientMatch?: string;
  respond?: (
    clientId: string,
    graph: Record<string, { class_type: string; inputs: Record<string, unknown> }>,
    uploads: ReadonlyMap<string, Buffer>,
  ) => Promise<Buffer>;
  defaultPng: Buffer;
};

async function startComfyStandIn(t: TestContext, options: StandInBehavior) {
  let promptCalls = 0;
  let uploadCalls = 0;
  const uploads = new Map<string, Buffer>();
  const uploadedList: UploadedEntry[] = [];
  const queuedPrompts: Array<{ clientId: string; graph: Record<string, { class_type: string; inputs: Record<string, unknown> }> }> = [];
  const disabled = new Set(options.disabledNodes ?? []);
  const history = new Map<string, { png: Buffer; statusStr: string; errorMsg?: string }>();

  const readBody = (req: IncomingMessage) => new Promise<Buffer>((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    req.on('data', (chunk: Uint8Array) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });

  const parseMultipartImage = (raw: Buffer, contentType: string): { filename: string; bytes: Buffer } => {
    const boundaryMatch = /boundary=([^\s;]+)/i.exec(contentType);
    if (!boundaryMatch) return { filename: 'uploaded.png', bytes: raw };
    const boundary = Buffer.from(`--${boundaryMatch[1]}`);
    const headerEnd = raw.indexOf(Buffer.from('\r\n\r\n'));
    if (headerEnd < 0) return { filename: 'uploaded.png', bytes: raw };
    const headerText = raw.subarray(0, headerEnd).toString('utf8');
    const nameMatch = /filename="([^"]+)"/.exec(headerText);
    const filename = nameMatch?.[1] ?? 'uploaded.png';
    const bodyStart = headerEnd + 4;
    const endIdx = raw.indexOf(boundary, bodyStart);
    const bytes = endIdx > bodyStart ? raw.subarray(bodyStart, endIdx - 2) : raw.subarray(bodyStart);
    return { filename, bytes: Buffer.from(bytes) };
  };

  const handleRequest = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const json = (status: number, data: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };

    if (req.method === 'GET' && url.pathname === '/queue') {
      return json(200, options.busyQueue
        ? { queue_running: [['busy-job']], queue_pending: [] }
        : { queue_running: [], queue_pending: [] });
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
      return json(200, { system: { ram_total: 32_000_000_000 }, devices: [{ vram_total: 12_000_000_000, vram_free: 7_200_000_000 }] });
    }
    if (req.method === 'POST' && url.pathname === '/upload/image') {
      const raw = await readBody(req);
      const parsed = parseMultipartImage(raw, req.headers['content-type'] ?? '');
      uploadCalls++;
      uploads.set(parsed.filename, parsed.bytes);
      uploadedList.push(parsed);
      return json(200, { name: parsed.filename, subfolder: '', type: 'input' });
    }
    if (req.method === 'POST' && url.pathname === '/prompt') {
      promptCalls++;
      const payload = z.object({
        client_id: z.string(),
        prompt: z.record(z.string(), z.object({ class_type: z.string(), inputs: z.record(z.string(), z.unknown()) })),
      }).parse(JSON.parse((await readBody(req)).toString('utf8')));
      queuedPrompts.push({ clientId: payload.client_id, graph: payload.prompt });

      const err = validateComfyGraphStrict(payload.prompt, realObjectInfo, disabled, options.availableModels, new Set(uploads.keys()));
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

      const outPng = options.respond
        ? await options.respond(payload.client_id, payload.prompt, uploads)
        : options.defaultPng;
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
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return {
    origin: `http://127.0.0.1:${address.port}`,
    get promptCalls() { return promptCalls; },
    get uploadCalls() { return uploadCalls; },
    uploads,
    uploadedList,
    queuedPrompts,
  };
}

// ---------------------------------------------------------------- 1. Strict graph contracts & real model routing

void test('every Part 1 and Part 2 graph passes strict typed ComfyUI 0.25.0 validation with real masks, guides, and model families', () => {
  const spec = defaultCases()[0]!;
  const inputs: TrialInputs = { allowTryOut: true, seeds: [1, 2, 3], cases: [spec] };
  const avail = allRequiredModels();

  // Part 2 MUST include paired #785 openings: compact (46x49%) and wide (55x58%)
  assert.ok(part2Steps.includes('concept-guide-compact'), 'part2Steps must include concept-guide-compact');
  assert.ok(part2Steps.includes('concept-guide-wide'), 'part2Steps must include concept-guide-wide');

  for (const step of [...part1Steps, ...part2Steps]) {
    for (const set of ['baseline', 'set1'] as const) {
      const job = buildStepGraph(spec, step, set, 1, 'test_prefix', { width: 1152, height: 672 }, inputs);
      const err = validateComfyGraphStrict(job.graph, realObjectInfo, new Set(), avail);
      assert.equal(err, null, `${set}:${step} graph invalid: ${err}`);
      const reqs = requirementsForGraph(job.graph);
      assert.ok(reqs.nodes.length > 0);
      assert.ok(reqs.models.length > 0);
    }
  }

  // Set 1 layer-fill MUST use ZImageFunControlnet with inpaint_image + mask + SetLatentNoiseMask (NOT guide-only QwenImageDiffsynthControlnet!)
  const set1Fill = buildStepGraph(spec, 'layer-fill', 'set1', 1, 'p', { width: 1152, height: 672 }, inputs).graph;
  const zInpaintNodes = Object.values(set1Fill).filter(n => n.class_type === 'ZImageFunControlnet');
  assert.equal(zInpaintNodes.length, 1, 'Set 1 layer-fill must use ZImageFunControlnet');
  assert.ok('inpaint_image' in zInpaintNodes[0]!.inputs, 'ZImageFunControlnet must wire inpaint_image');
  assert.ok('mask' in zInpaintNodes[0]!.inputs, 'ZImageFunControlnet must wire mask');
  assert.ok(Object.values(set1Fill).some(n => n.class_type === 'SetLatentNoiseMask'), 'Set 1 layer-fill must wire SetLatentNoiseMask');

  // Set 1 edit-by-instruction steps (e.g. reel-area, remove-frame, symbol-sheet, logo, bonus-background, upright-background) use Klein with ReferenceLatent on BOTH positive and negative
  for (const editStep of ['reel-area', 'remove-foreground', 'remove-frame', 'symbol-sheet', 'logo', 'bonus-background', 'upright-background'] as const) {
    const g = buildStepGraph(spec, editStep, 'set1', 1, 'p', { width: 1152, height: 672 }, inputs).graph;
    const refNodes = Object.values(g).filter(n => n.class_type === 'ReferenceLatent');
    assert.equal(refNodes.length, 2, `Set 1 ${editStep} Klein graph must apply ReferenceLatent to both positive and negative`);
    assert.ok(Object.values(g).some(n => n.class_type === 'UNETLoader' && n.inputs.unet_name === 'flux-2-klein-4b.safetensors'),
      `Set 1 ${editStep} must load FLUX.2 klein 4B`);
  }

  // Baseline concept-guide MUST actually use flux-control/v1 with Canny + ControlNetApplyAdvanced (NOT unguided flux-concept!)
  const baseGuide = buildStepGraph(spec, 'concept-guide-compact', 'baseline', 1, 'p', { width: 1152, height: 672 }, inputs).graph;
  assert.ok(Object.values(baseGuide).some(n => n.class_type === 'ControlNetLoader'), 'Baseline concept-guide must load ControlNet');
  assert.ok(Object.values(baseGuide).some(n => n.class_type === 'Canny'), 'Baseline concept-guide must apply Canny to the drawn guide');

  // Set 1 concept-guide MUST apply Canny + QwenImageDiffsynthControlnet + res_multistep sampler (matching ComfyUI template)
  const set1Guide = buildStepGraph(spec, 'concept-guide-compact', 'set1', 1, 'p', { width: 1152, height: 672 }, inputs).graph;
  assert.ok(Object.values(set1Guide).some(n => n.class_type === 'Canny'), 'Set 1 concept-guide must pass guide through Canny');
  assert.ok(Object.values(set1Guide).some(n => n.class_type === 'KSampler' && n.inputs.sampler_name === 'res_multistep'),
    'Set 1 concept-guide must use res_multistep sampler per template');

  // find-cut MUST include SAM3_Detect in its find stage (not BiRefNet-only)
  const findGraph = buildStepGraph(spec, 'find-cut', 'set1', 1, 'p', { width: 1152, height: 672 }, inputs).graph;
  assert.ok(Object.values(findGraph).some(n => n.class_type === 'SAM3_Detect'), 'find-cut must actually use SAM3_Detect');
});

// ---------------------------------------------------------------- 2. Part 1 end-to-end adversarial proof (all 4 split edits)

void test('Part 1 four split edits run end-to-end with real masks, target change, composited reassembly <=3.1, and strict gates', async t => {
  const dir = tempDir(t);
  const W = 256;
  const H = 160;
  const conceptPng = await makeConceptScenePng(W, H, { textChunk: 'SECRET_WORKFLOW_PROMPT' });
  const conceptFile = join(dir, 'pond.png');
  await writeFile(conceptFile, conceptPng);

  const guide = guideRectangles({ width: W, height: H }, { columns: 5, rows: 3 }, 'compact');
  const regions = {
    frame: { x: guide.opening.x - 12, y: guide.opening.y - 12, width: guide.opening.width + 24, height: guide.opening.height + 24 },
    opening: guide.opening,
    left: { x: Math.floor(W * 0.05), y: Math.floor(H * 0.42), width: Math.floor(W * 0.14), height: Math.floor(H * 0.5) },
    right: { x: Math.floor(W * 0.81), y: Math.floor(H * 0.42), width: Math.floor(W * 0.14), height: Math.floor(H * 0.5) },
    fill: { x: Math.floor(W * 0.05), y: Math.floor(H * 0.42), width: Math.floor(W * 0.14), height: Math.floor(H * 0.5) },
  };

  const host = await startComfyStandIn(t, {
    availableModels: allRequiredModels(),
    defaultPng: conceptPng,
    respond: async (clientId, _graph, uploads) => {
      if (clientId.includes('_reel-area_')) {
        // Choose bright green key color inside opening
        return makeKeyColoredReelPng(conceptPng, regions.opening, [0, 255, 0]);
      }
      if (clientId.includes('_remove-foreground_')) {
        // Adversarial: on set1 seed 2, inject a huge halo outside the target region so reassemblyDiff > 3.1!
        if (clientId.includes('_set1_') && clientId.includes('_2')) {
          return makeMaskedRegionEditPng(conceptPng, [regions.left, regions.right], { haloDiff: 180, haloRadius: 12, outsideShift: 40 });
        }
        // Clean removal inside left/right target regions
        const target = clientId.endsWith('_right') ? [regions.right] : clientId.endsWith('_left') ? [regions.left] : [regions.left, regions.right];
        const uploadedName = `${clientId}.png`;
        const base = uploads.get(uploadedName) ?? conceptPng;
        return makeMaskedRegionEditPng(base, target);
      }
      if (clientId.includes('_remove-frame_')) {
        // Adversarial: on set1 seed 3, leave the frame target UNCHANGED while shifting only outer sky!
        if (clientId.includes('_set1_') && clientId.endsWith('_3')) {
          const { data, info } = await sharp(conceptPng).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
          const out = Buffer.from(data);
          for (let y = 0; y < 16; y++) {
            for (let x = 0; x < info.width; x++) {
              const idx = (y * info.width + x) * 4;
              out[idx] = 240;
              out[idx + 1] = 240;
              out[idx + 2] = 240;
            }
          }
          return sharp(out, { raw: { width: info.width, height: info.height, channels: 4 } }).png().toBuffer();
        }
        return makeMaskedRegionEditPng(conceptPng, [regions.frame]);
      }
      if (clientId.includes('_layer-fill_')) {
        // Verify uploaded PNG actually has alpha=0 in `regions.fill` (NOT a synthetic 25-75% center box!)
        const uploaded = uploads.get(`${clientId}.png`);
        assert.ok(uploaded, 'layer-fill must upload a masked PNG');
        const { data, info } = await sharp(uploaded).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
        const fillCenterAlpha = data[((regions.fill.y + 10) * info.width + (regions.fill.x + 10)) * 4 + 3];
        const imageCenterAlpha = data[(Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2)) * 4 + 3];
        assert.equal(fillCenterAlpha, 0, 'layer-fill upload must mask the real fill region (alpha=0)');
        assert.equal(imageCenterAlpha, 255, 'layer-fill upload must NOT mask a synthetic center box');
        return makeMaskedRegionEditPng(conceptPng, [regions.fill]);
      }
      return conceptPng;
    },
  });

  const pondCase: CaseSpec = {
    ...defaultCases()[3]!,
    conceptPicturePath: conceptFile,
    regions,
  };
  const inputs: TrialInputs = {
    allowTryOut: true,
    seeds: [1, 2, 3],
    cases: [pondCase],
  };

  const outDir = join(dir, 'part1-out');
  const report = await runTrialWholeGame({ comfyOrigin: host.origin, outDir, inputs, part: 'part1' });

  // 1. Metadata stripped from saved PNGs
  const savedReelPng = await readFile(join(outDir, 'tries', 'part1', 'set1', 'pond', 'reel-area', '1-0.png'));
  assert.ok(!savedReelPng.toString('latin1').includes('SECRET_WORKFLOW_PROMPT'));

  // 2. reassemblyDiff is ACTUALLY COMPUTED (non-null!) and enforces <= 3.1/255!
  const goodFg = report.part1.results.find(r => r.modelSet === 'set1' && r.step === 'remove-foreground' && r.seed === 1);
  const goodFgDiff = goodFg?.metrics?.reassemblyDiff;
  assert.ok(typeof goodFgDiff === 'number', 'reassemblyDiff must be computed, not null');
  assert.ok(goodFgDiff <= 3.1, `Expected clean reassembly <= 3.1, got ${goodFgDiff}`);
  assert.equal(goodFg?.metrics?.usable, true);

  const badHaloFg = report.part1.results.find(r => r.modelSet === 'set1' && r.step === 'remove-foreground' && r.seed === 2);
  const badHaloDiff = badHaloFg?.metrics?.reassemblyDiff;
  assert.ok(typeof badHaloDiff === 'number' && badHaloDiff > 3.1,
    `Expected bad halo reassembly > 3.1, got ${String(badHaloDiff)}`);
  assert.equal(badHaloFg?.metrics?.usable, false, 'Try with reassemblyDiff > 3.1 must be marked unusable');
  assert.ok((badHaloFg?.metrics?.outsideMaskMeanDiff ?? 0) > 20, 'outsideMaskMeanDiff must measure outside the real target mask');

  // 3. Adversarial unchanged target with sky shift MUST fail targetChange check!
  const badUnchangedFrame = report.part1.results.find(r => r.modelSet === 'set1' && r.step === 'remove-frame' && r.seed === 3);
  assert.equal(badUnchangedFrame?.metrics?.usable, false, 'Edit leaving target unchanged while shifting outer sky must be unusable');

  // 4. remove-foreground with both left and right objects queued BOTH sides
  const fgPrompts = host.queuedPrompts.filter(q => q.clientId.includes('_set1_pond_remove-foreground_1'));
  assert.equal(fgPrompts.length, 2, 'remove-foreground with both left and right objects must remove both sides');

  // 5. Before human judgments: reel-area passed automatically via findReelArea; the other 3 are pending_judgment and NOT Set 2 eligible!
  assert.equal(report.part1.stepGates.find(g => g.step === 'reel-area')?.status, 'passed');
  for (const s of ['remove-foreground', 'remove-frame', 'layer-fill'] as const) {
    assert.equal(report.part1.stepGates.find(g => g.step === s)?.status, 'pending_judgment');
    assert.ok(!report.part1.set2TriggeredSteps.includes(s), `${s} must not be Set 2 eligible while pending_judgment`);
  }

  // 6. Supply human judgments: Set 1 passes when usable count is within 1 of fully judged baseline (2 of 3 vs 3 of 3)
  const judgments: HumanJudgment[] = [];
  for (const step of ['remove-foreground', 'remove-frame', 'layer-fill'] as const) {
    for (const modelSet of ['baseline', 'set1'] as const) {
      for (const seed of [1, 2, 3]) {
        judgments.push({
          caseId: 'pond',
          step,
          modelSet,
          seed,
          overallUsable: true,
          emptiedBackgroundUsable: step === 'layer-fill' ? null : true,
          marginSeamsClean: null,
          piecesStandClear: null,
          facesClearAfterEnlarge: null,
          logoSpellingNote: 'n/a',
          notes: 'ok',
        });
      }
    }
  }
  await saveHumanJudgments(outDir, judgments);
  const judged = await runTrialWholeGame({ outDir, inputs, part: 'page', judgments });
  assert.equal(judged.part1.status, 'passed');
  assert.equal(judged.part1.stepGates.find(g => g.step === 'remove-foreground')?.set1Usable, 2);
  assert.equal(judged.part1.stepGates.find(g => g.step === 'remove-foreground')?.baselineUsable, 3);
  assert.equal(judged.part1.stepGates.find(g => g.step === 'remove-foreground')?.proposedSet, 'set1');
});

// ---------------------------------------------------------------- 3. Part 2 paired openings, real guide detection, frozen inputs, enlarge both, and separate side counts

void test('Part 2 enforces paired #785 openings, real guide detection, human-pending 4-sided edge, separate side counts, frozen inputs, and enlarge of background+pieces', async t => {
  const dir = tempDir(t);
  const W = 256;
  const H = 160;
  const conceptBase = await makeConceptScenePng(W, H, { openingKind: 'compact', withSymbols: true });
  const goodCompact = await makeConceptScenePng(1152, 672, { openingKind: 'compact', withSymbols: true });
  const shiftedCompact = await makeConceptScenePng(1152, 672, { openingKind: 'compact', shiftOpeningX: 20, withSymbols: true });
  const goodWide = await makeConceptScenePng(1152, 672, { openingKind: 'wide', withSymbols: true });
  const guideCompactFull = guideRectangles({ width: 1152, height: 672 }, { columns: 5, rows: 3 }, 'compact');
  const guideCompact = guideRectangles({ width: W, height: H }, { columns: 5, rows: 3 }, 'compact');

  // Verify classifyGuideReelEdge accepts a cleanly bounded panel WITH symbols inside cells, and rejects pure noise!
  const rawWithSymbols = new Uint8Array(await sharp(goodCompact).ensureAlpha().raw().toBuffer());
  const edgeWithSymbols = classifyGuideReelEdge(rawWithSymbols, { width: 1152, height: 672 }, guideCompactFull.opening);
  assert.equal(edgeWithSymbols.bounded, true, 'Cleanly bounded panel with symbols inside cells must classify bounded=true');

  const pureNoise = paintRgba(W, H, (x, y) => {
    const v = ((x * 73 + y * 137 + x * y * 17) % 255);
    return [v, (v * 3) % 255, (v * 7) % 255, 255];
  });
  const edgeNoise = classifyGuideReelEdge(pureNoise, { width: W, height: H }, guideCompact.opening);
  assert.equal(edgeNoise.bounded, false, 'Pure noise must classify bounded=false');

  const conceptFile = join(dir, 'dark.png');
  await writeFile(conceptFile, conceptBase);

  const regions = {
    frame: { x: guideCompact.opening.x - 12, y: guideCompact.opening.y - 12, width: guideCompact.opening.width + 24, height: guideCompact.opening.height + 24 },
    opening: guideCompact.opening,
    left: { x: Math.floor(W * 0.05), y: Math.floor(H * 0.42), width: Math.floor(W * 0.14), height: Math.floor(H * 0.5) },
    right: { x: Math.floor(W * 0.81), y: Math.floor(H * 0.42), width: Math.floor(W * 0.14), height: Math.floor(H * 0.5) },
  };

  const marginPng = await sharp({
    create: { width: 1536, height: 864, channels: 4, background: { r: 60, g: 80, b: 95, alpha: 255 } },
  }).composite([{ input: await sharp(conceptBase).resize(1152, 672).png().toBuffer(), left: 192, top: 96 }]).png().toBuffer();

  const uprightPng = await sharp({
    create: { width: 896, height: 1536, channels: 4, background: { r: 70, g: 90, b: 110, alpha: 255 } },
  }).composite([{ input: await sharp(conceptBase).resize(896, 523).png().toBuffer(), left: 0, top: 506 }]).png().toBuffer();

  const sheetPng = await makeConceptScenePng(1152, 768, { seedOffset: 33 });
  const enlargeBgPng = await makeConceptScenePng(W * 4, H * 4, { seedOffset: 7 });
  const enlargePiecesPng = await makeConceptScenePng(W * 4, H * 4, { seedOffset: 19 });

  const uploadedEmptyFrameHashes = new Map<string, string>();

  const host = await startComfyStandIn(t, {
    availableModels: allRequiredModels(),
    defaultPng: conceptBase,
    respond: async (clientId, graph, uploads) => {
      // SAM3 find step returns mask for piece
      if (Object.values(graph).some(n => n.class_type === 'SAM3_Detect')) {
        const rect = clientId.includes('_left') ? regions.left : clientId.includes('_right') ? regions.right : regions.frame;
        return makeMaskPng(W, H, rect);
      }
      // BiRefNet cut step returns mask sized to uploaded crop
      if (Object.values(graph).some(n => n.class_type === 'BiRefNetRMBG')) {
        const up = uploads.get(`${clientId}.png`);
        const meta = up ? await sharp(up).metadata() : { width: W, height: H };
        const cw = meta.width ?? W;
        const ch = meta.height ?? H;
        return makeMaskPng(cw, ch, { x: 2, y: 2, width: Math.max(1, cw - 4), height: Math.max(1, ch - 4) });
      }
      if (clientId.includes('_concept-guide-compact_')) {
        // Adversarial: on set1 seed 2, return opening shifted by 20px (>8px limit!)
        if (clientId.includes('_set1_') && clientId.endsWith('_2')) return shiftedCompact;
        return goodCompact;
      }
      if (clientId.includes('_concept-guide-wide_')) {
        return goodWide;
      }
      if (clientId.includes('_empty-host_')) {
        const base = uploads.get(`${clientId}.png`) ?? conceptBase;
        const target = clientId.endsWith('_right') ? [regions.right] : clientId.endsWith('_left') ? [regions.left] : [regions.left, regions.right];
        return makeMaskedRegionEditPng(base, target);
      }
      if (clientId.includes('_empty-frame_')) {
        const up = uploads.get(`${clientId}.png`)!;
        const setKey = clientId.includes('_baseline_') ? 'baseline' : 'set1';
        uploadedEmptyFrameHashes.set(setKey, up.toString('base64'));
        return makeMaskedRegionEditPng(up, [regions.frame]);
      }
      if (clientId.includes('_margin_')) return marginPng;
      if (clientId.includes('_upright-background_')) return uprightPng;
      if (clientId.includes('_symbol-sheet_')) {
        const up = uploads.get(`${clientId}.png`)!;
        const meta = await sharp(up).metadata();
        assert.equal(meta.width, 1152);
        assert.equal(meta.height, 768);
        return sheetPng;
      }
      if (clientId.includes('_enlarge_')) {
        return clientId.endsWith('_pieces') ? enlargePiecesPng : enlargeBgPng;
      }
      const up = uploads.get(`${clientId}.png`) ?? conceptBase;
      return makeMaskedRegionEditPng(up, [regions.frame]);
    },
  });

  const gameCase: CaseSpec = { ...defaultCases()[0]!, conceptPicturePath: conceptFile, regions };
  const inputs: TrialInputs = {
    allowTryOut: true,
    seeds: [1, 2],
    cases: [gameCase],
    part2Steps: [
      'concept-guide-compact',
      'concept-guide-wide',
      'find-cut',
      'empty-host',
      'empty-frame',
      'margin',
      'symbol-sheet',
      'bonus-background',
      'upright-background',
      'enlarge',
    ],
  };

  const outDir = join(dir, 'part2-out');
  const report = await runTrialWholeGame({ comfyOrigin: host.origin, outDir, inputs, part: 'part2' });

  // 1. Shifted compact opening (>8px) MUST be caught by REAL pixel detection (NOT mocked guide.windows)!
  const shiftedRec = report.part2.results.find(r => r.modelSet === 'set1' && r.step === 'concept-guide-compact' && r.seed === 2);
  assert.ok((shiftedRec?.metrics?.guideMaxEdgeErrorPx ?? 0) > 8, `Expected edge error > 8px, got ${shiftedRec?.metrics?.guideMaxEdgeErrorPx}`);
  assert.equal(shiftedRec?.metrics?.guideUsable, false);
  assert.equal(shiftedRec?.metrics?.usable, false);

  // 2. concept-guide-* stays pending_judgment until human judges 4-sided reel edge (Slice 2b not built yet)!
  assert.equal(report.part2.stepGates.find(g => g.step === 'concept-guide-compact')?.status, 'pending_judgment');
  assert.equal(report.part2.stepGates.find(g => g.step === 'concept-guide-wide')?.status, 'pending_judgment');
  assert.ok(!report.part2.set2TriggeredSteps.includes('concept-guide-compact'));
  assert.ok(!report.part2.set2TriggeredSteps.includes('concept-guide-wide'));

  // 3. Fair frozen shared input: baseline and set1 edited the EXACT SAME frozen emptied-host for empty-frame!
  assert.ok(uploadedEmptyFrameHashes.has('baseline') && uploadedEmptyFrameHashes.has('set1'));
  assert.equal(uploadedEmptyFrameHashes.get('baseline'), uploadedEmptyFrameHashes.get('set1'),
    'baseline and set1 must receive the exact same frozen upstream input');

  // 4. enlarge outputs BOTH enlarged background and enlarged pieces (pictures === 2)
  const enlargeRec = report.part2.results.find(r => r.modelSet === 'set1' && r.step === 'enlarge' && r.seed === 1);
  assert.equal(enlargeRec?.pictures, 2, 'enlarge must produce both enlarged background and enlarged pieces');
  assert.equal(enlargeRec?.metrics?.usable, true);

  // 5. empty-frame computes real full multi-piece composited reassemblyDiff <= 3.1/255
  const efRec = report.part2.results.find(r => r.modelSet === 'set1' && r.step === 'empty-frame' && r.seed === 1);
  const efDiff = efRec?.metrics?.reassemblyDiff;
  assert.ok(typeof efDiff === 'number' && efDiff <= 3.1);

  // 6. Separate side-piece whole counts for compact vs wide openings + offline page rendering
  const judgments: HumanJudgment[] = [
    { caseId: 'dark-realistic', step: 'concept-guide-compact', modelSet: 'baseline', seed: 1, overallUsable: true, emptiedBackgroundUsable: null, marginSeamsClean: null, piecesStandClear: true, facesClearAfterEnlarge: null, humanReelEdgeBounded: true, bothSidePiecesWholeAndClear: true, openingKind: 'compact', logoSpellingNote: 'n/a', notes: '' },
    { caseId: 'dark-realistic', step: 'concept-guide-compact', modelSet: 'baseline', seed: 2, overallUsable: true, emptiedBackgroundUsable: null, marginSeamsClean: null, piecesStandClear: true, facesClearAfterEnlarge: null, humanReelEdgeBounded: true, bothSidePiecesWholeAndClear: true, openingKind: 'compact', logoSpellingNote: 'n/a', notes: '' },
    { caseId: 'dark-realistic', step: 'concept-guide-compact', modelSet: 'set1', seed: 1, overallUsable: true, emptiedBackgroundUsable: null, marginSeamsClean: null, piecesStandClear: true, facesClearAfterEnlarge: null, humanReelEdgeBounded: true, bothSidePiecesWholeAndClear: true, openingKind: 'compact', logoSpellingNote: 'n/a', notes: '' },
    { caseId: 'dark-realistic', step: 'concept-guide-compact', modelSet: 'set1', seed: 2, overallUsable: false, emptiedBackgroundUsable: null, marginSeamsClean: null, piecesStandClear: false, facesClearAfterEnlarge: null, humanReelEdgeBounded: false, bothSidePiecesWholeAndClear: false, openingKind: 'compact', logoSpellingNote: 'n/a', notes: '' },
    { caseId: 'dark-realistic', step: 'concept-guide-wide', modelSet: 'baseline', seed: 1, overallUsable: true, emptiedBackgroundUsable: null, marginSeamsClean: null, piecesStandClear: true, facesClearAfterEnlarge: null, humanReelEdgeBounded: true, bothSidePiecesWholeAndClear: true, openingKind: 'wide', logoSpellingNote: 'n/a', notes: '' },
    { caseId: 'dark-realistic', step: 'concept-guide-wide', modelSet: 'baseline', seed: 2, overallUsable: true, emptiedBackgroundUsable: null, marginSeamsClean: null, piecesStandClear: true, facesClearAfterEnlarge: null, humanReelEdgeBounded: true, bothSidePiecesWholeAndClear: false, openingKind: 'wide', logoSpellingNote: 'n/a', notes: '' },
    { caseId: 'dark-realistic', step: 'concept-guide-wide', modelSet: 'set1', seed: 1, overallUsable: true, emptiedBackgroundUsable: null, marginSeamsClean: null, piecesStandClear: true, facesClearAfterEnlarge: null, humanReelEdgeBounded: true, bothSidePiecesWholeAndClear: true, openingKind: 'wide', logoSpellingNote: 'n/a', notes: '' },
    { caseId: 'dark-realistic', step: 'concept-guide-wide', modelSet: 'set1', seed: 2, overallUsable: true, emptiedBackgroundUsable: null, marginSeamsClean: null, piecesStandClear: true, facesClearAfterEnlarge: null, humanReelEdgeBounded: true, bothSidePiecesWholeAndClear: false, openingKind: 'wide', logoSpellingNote: 'n/a', notes: '' },
  ];
  await saveHumanJudgments(outDir, judgments);
  const pageReport = await runTrialWholeGame({ outDir, inputs, part: 'page', judgments });
  assert.equal(pageReport.part2.openingComparison?.compactWholeSideCount, 3);
  assert.equal(pageReport.part2.openingComparison?.wideWholeSideCount, 2);
  assert.equal(pageReport.part2.openingComparison?.wideMatchesCompact, false);

  const htmlPath = await generateComparisonHtml(outDir, pageReport, judgments);
  const html = await readFile(htmlPath, 'utf8');
  assert.match(html, /<img src="data:image\/jpeg;base64,/);
  assert.match(html, /compact/i);
  assert.match(html, /wide/i);
  assert.match(html, /reassembly/i);
});

// ---------------------------------------------------------------- 4. No Set 2 eligibility for pending, infra, cancel, or missing data; OOM & genuine failure DO trigger Set 2

void test('no Set 2 eligibility for pending, infrastructure, busy queue, cancellation, or missing data; genuine OOM triggers Set 2 and fails closed without Set 2 templates', async t => {
  const dir = tempDir(t);
  const conceptPng = await makeConceptScenePng(128, 80);
  const conceptFile = join(dir, 'pond.png');
  await writeFile(conceptFile, conceptPng);

  const inputs: TrialInputs = {
    allowTryOut: true,
    seeds: [1],
    cases: [{ ...defaultCases()[3]!, conceptPicturePath: conceptFile }],
    part1Steps: ['remove-frame'],
  };

  // Busy queue stops run before queueing anything (infrastructure error, NOT Set 2 eligible)
  const busyHost = await startComfyStandIn(t, { availableModels: allRequiredModels(), defaultPng: conceptPng, busyQueue: true });
  await assert.rejects(() => runTrialWholeGame({ comfyOrigin: busyHost.origin, outDir: join(dir, 'busy'), inputs, part: 'part1' }), /queue is busy/i);
  assert.equal(busyHost.promptCalls, 0);

  // Cancelled job stops run without writing a permanent failed record
  const cancelHost = await startComfyStandIn(t, {
    availableModels: allRequiredModels(),
    defaultPng: conceptPng,
    cancelOnClientMatch: '_set1_pond_remove-frame_',
  });
  const cancelOut = join(dir, 'cancel');
  await assert.rejects(() => runTrialWholeGame({ comfyOrigin: cancelHost.origin, outDir: cancelOut, inputs, part: 'part1' }));
  assert.equal(existsSync(join(cancelOut, 'tries', 'part1', 'set1', 'pond', 'remove-frame', '1.json')), false);

  // OOM on Set 1 IS a genuine model failure once baseline is judged, triggering Set 2 (which fails closed without configured Set 2 templates)
  const oomHost = await startComfyStandIn(t, {
    availableModels: allRequiredModels(),
    defaultPng: conceptPng,
    oomOnClientMatch: '_set1_pond_remove-frame_',
    respond: async () => makeMaskedRegionEditPng(conceptPng, [{ x: 20, y: 12, width: 88, height: 56 }]),
  });
  const oomOut = join(dir, 'oom');
  const oomBeforeJudge = await runTrialWholeGame({ comfyOrigin: oomHost.origin, outDir: oomOut, inputs, part: 'part1' });
  // Baseline is still unjudged => NOT Set 2 eligible yet!
  assert.deepEqual(oomBeforeJudge.part1.set2TriggeredSteps, [], 'Set 2 must not trigger before baseline is judged');

  // Judge baseline usable => NOW Set 1 OOM triggers Set 2!
  const judgments: HumanJudgment[] = [
    { caseId: 'pond', step: 'remove-frame', modelSet: 'baseline', seed: 1, overallUsable: true, emptiedBackgroundUsable: true, marginSeamsClean: null, piecesStandClear: null, facesClearAfterEnlarge: null, logoSpellingNote: 'n/a', notes: '' },
  ];
  const oomAfterJudge = await runTrialWholeGame({ outDir: oomOut, inputs, part: 'page', judgments });
  assert.deepEqual(oomAfterJudge.part1.set2TriggeredSteps, ['remove-frame']);

  // Running --part set2 without explicit Set 2 templates fails closed (no invented pins) and preserves report.json with set2MissingModels
  await assert.rejects(
    () => runTrialWholeGame({ comfyOrigin: oomHost.origin, outDir: oomOut, inputs, part: 'set2', judgments }),
    (err: unknown) => err instanceof MissingModelsError && /Set 2/i.test(err.message),
  );
  const savedReport = z.object({ set2MissingModels: z.array(z.string()).optional() }).parse(
    JSON.parse(await readFile(join(oomOut, 'report.json'), 'utf8')),
  );
  assert.ok((savedReport.set2MissingModels?.length ?? 0) > 0);
});

// ---------------------------------------------------------------- 5. Safe resume, input mismatch preserving criteria.json, and custom Qwen Edit template

void test('resume catches changed concept bytes without overwriting criteria.json, recovers stale pending/truncated records, and fills custom Qwen Edit template', async t => {
  const dir = tempDir(t);
  const pngA = await makeConceptScenePng(128, 80, { seedOffset: 1 });
  const pngB = await makeConceptScenePng(128, 80, { seedOffset: 50 });
  const conceptFile = join(dir, 'pond.png');
  await writeFile(conceptFile, pngA);

  const inputs: TrialInputs = {
    allowTryOut: true,
    seeds: [1],
    cases: [{ ...defaultCases()[3]!, conceptPicturePath: conceptFile }],
    part1Steps: ['remove-frame'],
  };

  const host = await startComfyStandIn(t, {
    availableModels: allRequiredModels(),
    defaultPng: pngA,
    respond: async () => makeMaskedRegionEditPng(pngA, [{ x: 20, y: 12, width: 88, height: 56 }]),
  });

  const outDir = join(dir, 'resume-out');
  const staleDir = join(outDir, 'tries', 'part1', 'baseline', 'pond', 'remove-frame');
  await mkdir(staleDir, { recursive: true });
  await writeFile(join(staleDir, '1.pending.json'), JSON.stringify({ promptId: '99999999-0000-4000-8000-000000000001', startedAt: new Date().toISOString() }));
  const set1Dir = join(outDir, 'tries', 'part1', 'set1', 'pond', 'remove-frame');
  await mkdir(set1Dir, { recursive: true });
  await writeFile(join(set1Dir, '1.json'), '{"corrupt":');

  const first = await runTrialWholeGame({ comfyOrigin: host.origin, outDir, inputs, part: 'part1' });
  assert.equal(first.part1.results.length, 2);
  const criteriaBefore = await readFile(join(outDir, 'criteria.json'), 'utf8');

  // Mutate concept bytes => InputMismatchError and criteria.json untouched!
  await writeFile(conceptFile, pngB);
  await assert.rejects(() => runTrialWholeGame({ comfyOrigin: host.origin, outDir, inputs, part: 'part1' }), /mismatch/i);
  assert.equal(await readFile(join(outDir, 'criteria.json'), 'utf8'), criteriaBefore);

  // Custom Set 2 Qwen Edit 2511 template receives prompt, seed, and image parameters
  const qwenInputs: TrialInputs = {
    allowTryOut: true,
    seeds: [42],
    cases: [{ ...defaultCases()[3]!, conceptPicturePath: conceptFile }],
    part1Steps: ['remove-frame'],
    workflowTemplates: {
      'set2:remove-frame': {
        outputNode: '8',
        models: [
          { folder: 'unet_gguf', file: 'custom-qwen-edit.gguf' },
          { folder: 'text_encoders', file: 'qwen_2.5_vl_7b_fp8_scaled.safetensors' },
          { folder: 'vae', file: 'qwen_image_vae.safetensors' },
          { folder: 'loras', file: 'custom-lightning.safetensors' },
        ],
        graph: {
          '1': { class_type: 'UnetLoaderGGUF', inputs: { unet_name: 'custom-qwen-edit.gguf' } },
          '2': { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen_2.5_vl_7b_fp8_scaled.safetensors', type: 'qwen_image', device: 'default' } },
          '3': { class_type: 'VAELoader', inputs: { vae_name: 'qwen_image_vae.safetensors' } },
          '4': { class_type: 'LoadImage', inputs: { image: 'placeholder.png' } },
          '5': { class_type: 'FluxKontextImageScale', inputs: { image: ['4', 0] } },
          '6': { class_type: 'TextEncodeQwenImageEditPlus', inputs: { clip: ['2', 0], vae: ['3', 0], image1: ['5', 0], prompt: 'PLACEHOLDER' } },
          '7': { class_type: 'TextEncodeQwenImageEditPlus', inputs: { clip: ['2', 0], vae: ['3', 0], image1: ['5', 0], prompt: '' } },
          '9': { class_type: 'FluxKontextMultiReferenceLatentMethod', inputs: { conditioning: ['6', 0], reference_latents_method: 'index_timestep_zero' } },
          '10': { class_type: 'FluxKontextMultiReferenceLatentMethod', inputs: { conditioning: ['7', 0], reference_latents_method: 'index_timestep_zero' } },
          '11': { class_type: 'ModelSamplingAuraFlow', inputs: { model: ['1', 0], shift: 3.1 } },
          '12': { class_type: 'CFGNorm', inputs: { model: ['11', 0], strength: 1 } },
          '13': { class_type: 'LoraLoaderModelOnly', inputs: { model: ['12', 0], lora_name: 'custom-lightning.safetensors', strength_model: 1 } },
          '14': { class_type: 'VAEEncode', inputs: { pixels: ['5', 0], vae: ['3', 0] } },
          '15': { class_type: 'KSampler', inputs: { model: ['13', 0], positive: ['9', 0], negative: ['10', 0], latent_image: ['14', 0], seed: 0, steps: 4, cfg: 1, sampler_name: 'euler', scheduler: 'simple', denoise: 1 } },
          '16': { class_type: 'VAEDecode', inputs: { samples: ['15', 0], vae: ['3', 0] } },
          '8': { class_type: 'SaveImage', inputs: { images: ['16', 0], filename_prefix: 'placeholder' } },
        },
      },
    },
  };
  const builtQwen = buildStepGraph(qwenInputs.cases[0]!, 'remove-frame', 'set2', 42, 'qwen_pfx', { width: 128, height: 80 }, qwenInputs);
  assert.equal(validateComfyGraphStrict(builtQwen.graph, realObjectInfo, new Set(), allRequiredModels()), null);
  assert.equal(builtQwen.graph['4']!.inputs.image, 'qwen_pfx.png');
  assert.equal(builtQwen.graph['15']!.inputs.seed, 42);
  assert.notEqual(builtQwen.graph['6']!.inputs.prompt, 'PLACEHOLDER');
  assert.equal(builtQwen.graph['7']!.inputs.prompt, '');
  assert.equal(builtQwen.graph['8']!.inputs.filename_prefix, 'qwen_pfx');
});

// ---------------------------------------------------------------- 6. Isolation, rules, and pure metric invariants

void test('isolation, pond subset, criteria schema, and pure metric checks hold', async t => {
  const dir = tempDir(t);
  const path = await recordCriteria(dir, defaultCriteria);
  const saved = PassCriteria.parse(JSON.parse(await readFile(path, 'utf8')));
  assert.equal(saved.compactOpeningHeightShare, 0.49);
  assert.equal(saved.compactOpeningWidthPerColShare, 0.092);
  assert.equal(saved.compactOpeningMaxWidthShare, 0.46);
  assert.equal(saved.wideOpeningWidthShare, 0.55);
  assert.equal(saved.wideOpeningHeightShare, 0.58);
  assert.equal(saved.maxReassembledDiff, 3.1);

  // Pond never runs concept-guide-compact or concept-guide-wide
  const pond = defaultCases()[3]!;
  assert.ok(!stepsForCase(pond, 'part2').includes('concept-guide-compact'));
  assert.ok(!stepsForCase(pond, 'part2').includes('concept-guide-wide'));
  assert.deepEqual(stepsForCase(pond, 'part2'), [...pondAllowedPart2Steps]);

  // App/libs never import trial-whole-game; trial-whole-game never imports reel-art
  const root = join(import.meta.dirname, '..', '..', '..');
  const files = globSync(['apps/scenaria/{api,hosted,studio,worker}/**/*.{ts,tsx}', 'libs/scenaria/**/*.{ts,tsx}'], { cwd: root });
  assert.deepEqual(files.filter(file => /trial-whole-game/.test(readFileSync(join(root, file), 'utf8'))), []);
  const toolSource = readFileSync(join(root, 'apps/scenaria/tools/trial-whole-game.ts'), 'utf8');
  assert.ok(!/reel-art/.test(toolSource));

  // Missing model stops full run before queueing anything
  const conceptPng = await makeConceptScenePng(128, 80);
  const conceptFile = join(dir, 'pond.png');
  await writeFile(conceptFile, conceptPng);
  const missingHost = await startComfyStandIn(t, {
    availableModels: { ...allRequiredModels(), model_patches: [] },
    defaultPng: conceptPng,
  });
  await assert.rejects(
    () => runTrialWholeGame({
      comfyOrigin: missingHost.origin,
      outDir: join(dir, 'missing-out'),
      inputs: { allowTryOut: true, seeds: [1], cases: [{ ...pond, conceptPicturePath: conceptFile }], part1Steps: ['layer-fill'] },
      part: 'part1',
    }),
    MissingModelsError,
  );
  assert.equal(missingHost.promptCalls, 0);

  // Pure helper exports still work as expected
  assert.equal(typeof computeInputHash, 'function');
  assert.equal(typeof measureGuideAndReels, 'function');
  assert.equal(typeof measureOutsideMask, 'function');
  assert.equal(typeof measureReassemblyDiff, 'function');
  assert.equal(typeof checkComfyRequirements, 'function');
});

// ---------------------------------------------------------------- 7. Additional adversarial checks: Part 1 preserved after Part 2, missing upstream input, multi-case gates, 400/500 infra errors, thick per-cell bezels, and zeroed cutout RGB

void test('Part 1 preserved across Part 2, missing upstream input blocks Set 2, multi-case per-case/aggregate gates, HTTP 400/500 infra stops, thick bezels rejected, and zeroed cutout RGB', async t => {
  const dir = tempDir(t);
  const W = 256;
  const H = 160;
  const conceptA = await makeConceptScenePng(W, H, { seedOffset: 2 });
  const conceptB = await makeConceptScenePng(W, H, { seedOffset: 11 });
  const fileA = join(dir, 'a.png');
  const fileB = join(dir, 'b.png');
  await writeFile(fileA, conceptA);
  await writeFile(fileB, conceptB);

  // 1. Thick per-cell bezels (<80%x75% open share) are caught by detectConceptGuideLayout + measureGuideAndReels
  const fullGuide = guideRectangles({ width: 1152, height: 672 }, { columns: 5, rows: 3 }, 'compact');
  const open = fullGuide.opening;
  const cellW = open.width / 5;
  const cellH = open.height / 3;
  const thickBezelRgba = paintRgba(1152, 672, (x, y) => {
    const inOpen = x >= open.x && x < open.x + open.width && y >= open.y && y < open.y + open.height;
    const inFrame = x >= open.x - 12 && x < open.x + open.width + 12 && y >= open.y - 12 && y < open.y + open.height + 12;
    if (inOpen) {
      const cx = (x - open.x) % cellW;
      const cy = (y - open.y) % cellH;
      // Leave only a tiny 50%x50% dark window inside each cell, surrounded by bright frame bezel
      if (cx >= cellW * 0.25 && cx < cellW * 0.75 && cy >= cellH * 0.25 && cy < cellH * 0.75) {
        return [18, 22, 28, 255];
      }
      // Keep outermost 2px of opening dark so outer opening boundary is still cleanly detected at guide.opening
      if (x < open.x + 3 && y < open.y + 3) return [18, 22, 28, 255];
      return [185, 145, 70, 255];
    }
    if (inFrame) return [185, 145, 70, 255];
    return [40, 55, 75, 255];
  });
  const detectedThick = detectConceptGuideLayout(thickBezelRgba, { width: 1152, height: 672 }, fullGuide);
  const measuredThick = measureGuideAndReels(fullGuide, detectedThick.windows, detectedThick.opening, { width: 1152, height: 672 }, defaultCriteria, 'compact');
  assert.equal(measuredThick.usable, false, 'Thick per-cell bezels (<80%x75% open) must fail guide usability');

  // 2. HTTP 400 and 500 stop the run without saving a permanent failed record
  const regions = {
    frame: { x: 60, y: 30, width: 136, height: 100 },
    opening: { x: 72, y: 42, width: 112, height: 76 },
    left: { x: 12, y: 66, width: 36, height: 80 },
    right: { x: 208, y: 66, width: 36, height: 80 },
    fill: { x: 12, y: 66, width: 36, height: 80 },
    hiddenPart: { x: 60, y: 108, width: 136, height: 22 },
  };
  const singleInput: TrialInputs = {
    allowTryOut: true,
    seeds: [1],
    cases: [{ ...defaultCases()[3]!, conceptPicturePath: fileA, regions }],
    part1Steps: ['remove-frame'],
  };
  const host400 = await startComfyStandIn(t, { availableModels: allRequiredModels(), defaultPng: conceptA, return400OnPromptCall: 1 });
  const out400 = join(dir, 'err400');
  await assert.rejects(() => runTrialWholeGame({ comfyOrigin: host400.origin, outDir: out400, inputs: singleInput, part: 'part1' }), /400/);
  assert.equal(existsSync(join(out400, 'tries', 'part1', 'baseline', 'pond', 'remove-frame', '1.json')), false);

  const host500 = await startComfyStandIn(t, { availableModels: allRequiredModels(), defaultPng: conceptA, status500OnPromptCall: 1 });
  const out500 = join(dir, 'err500');
  await assert.rejects(() => runTrialWholeGame({ comfyOrigin: host500.origin, outDir: out500, inputs: singleInput, part: 'part1' }), /500/);
  assert.equal(existsSync(join(out500, 'tries', 'part1', 'baseline', 'pond', 'remove-frame', '1.json')), false);

  // 3. Part 1 preserved after Part 2 + missing upstream input marks incomplete and NEVER triggers Set 2 + find-cut zeroes transparent RGB
  const combinedInputs: TrialInputs = {
    allowTryOut: true,
    seeds: [1],
    cases: [{ ...defaultCases()[0]!, conceptPicturePath: fileA, regions }],
    part1Steps: ['remove-frame'],
    part2Steps: ['find-cut', 'thin-frame', 'symbols-from-frame', 'hidden-part', 'logo', 'bonus-piece', 'margin'],
  };
  const combinedHost = await startComfyStandIn(t, {
    availableModels: allRequiredModels(),
    defaultPng: conceptA,
    respond: async (clientId, graph, uploads) => {
      if (Object.values(graph).some(n => n.class_type === 'SAM3_Detect')) {
        const rect = clientId.includes('_left') ? regions.left : clientId.includes('_right') ? regions.right : regions.frame;
        return makeMaskPng(W, H, rect);
      }
      if (Object.values(graph).some(n => n.class_type === 'BiRefNetRMBG')) {
        const up = uploads.get(`${clientId}.png`);
        const meta = up ? await sharp(up).metadata() : { width: W, height: H };
        const cw = meta.width ?? W;
        const ch = meta.height ?? H;
        // Leave outer 4px border transparent so we can verify RGB is zeroed where alpha === 0!
        return makeMaskPng(cw, ch, { x: 4, y: 4, width: Math.max(1, cw - 8), height: Math.max(1, ch - 8) });
      }
      if (clientId.includes('_hidden-part_')) {
        const up = uploads.get(`${clientId}.png`)!;
        const { data, info } = await sharp(up).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
        assert.equal(data[((regions.hiddenPart.y + 4) * info.width + (regions.hiddenPart.x + 10)) * 4 + 3], 0, 'hidden-part must mask hiddenPart region');
        return makeMaskedRegionEditPng(conceptA, [regions.hiddenPart]);
      }
      const up = uploads.get(`${clientId}.png`) ?? conceptA;
      return makeMaskedRegionEditPng(up, [regions.frame, regions.left, { x: 40, y: 8, width: 176, height: 32 }]);
    },
  });
  const combinedOut = join(dir, 'combined');
  await runTrialWholeGame({ comfyOrigin: combinedHost.origin, outDir: combinedOut, inputs: combinedInputs, part: 'part1' });
  const afterPart2 = await runTrialWholeGame({ comfyOrigin: combinedHost.origin, outDir: combinedOut, inputs: combinedInputs, part: 'part2' });
  assert.equal(afterPart2.part1.results.length, 2, 'Part 1 results must stay preserved when Part 2 runs');
  assert.equal(afterPart2.part1.status, 'pending_judgment');

  // margin had no empty-frame upstream => missing_input => incomplete, NOT Set 2 eligible!
  const marginRec = afterPart2.part2.results.find(r => r.step === 'margin' && r.modelSet === 'set1');
  assert.equal(marginRec?.status, 'missing_input');
  assert.equal(afterPart2.part2.stepGates.find(g => g.step === 'margin')?.status, 'incomplete');
  assert.ok(!afterPart2.part2.set2TriggeredSteps.includes('margin'), 'missing_input must never make a step Set 2 eligible');

  // Verify find-cut zeroed transparent RGB
  const savedCut = await readFile(join(combinedOut, 'tries', 'part2', 'set1', 'dark-realistic', 'find-cut', '1-cut-frame.png'));
  const cutRaw = await sharp(savedCut).ensureAlpha().raw().toBuffer();
  for (let i = 0; i < cutRaw.length; i += 4) {
    if (cutRaw[i + 3] === 0) {
      assert.equal(cutRaw[i], 0);
      assert.equal(cutRaw[i + 1], 0);
      assert.equal(cutRaw[i + 2], 0);
    }
  }

  // 4. Multi-case per-case (>=1 per case) AND aggregate (>= baseline - 1) gate rules
  const multiInputs: TrialInputs = {
    allowTryOut: true,
    seeds: [1, 2],
    cases: [
      { ...defaultCases()[0]!, id: 'case-a', conceptPicturePath: fileA, regions },
      { ...defaultCases()[1]!, id: 'case-b', conceptPicturePath: fileB, regions },
    ],
    part1Steps: ['remove-frame'],
  };
  const multiHost = await startComfyStandIn(t, {
    availableModels: allRequiredModels(),
    defaultPng: conceptA,
    respond: async clientId => makeMaskedRegionEditPng(clientId.includes('case-b') ? conceptB : conceptA, [regions.frame]),
  });
  const multiOut = join(dir, 'multi');
  await runTrialWholeGame({ comfyOrigin: multiHost.origin, outDir: multiOut, inputs: multiInputs, part: 'part1' });

  // Case A: base=2, set1=2; Case B: base=1, set1=0 => aggregate 2 vs 3 (within 1!), BUT case-b has 0 < 1 => MUST FAIL and trigger Set 2!
  const perCaseFailJudgments: HumanJudgment[] = [
    { caseId: 'case-a', step: 'remove-frame', modelSet: 'baseline', seed: 1, overallUsable: true, emptiedBackgroundUsable: true, marginSeamsClean: null, piecesStandClear: null, facesClearAfterEnlarge: null, logoSpellingNote: 'n/a', notes: '' },
    { caseId: 'case-a', step: 'remove-frame', modelSet: 'baseline', seed: 2, overallUsable: true, emptiedBackgroundUsable: true, marginSeamsClean: null, piecesStandClear: null, facesClearAfterEnlarge: null, logoSpellingNote: 'n/a', notes: '' },
    { caseId: 'case-b', step: 'remove-frame', modelSet: 'baseline', seed: 1, overallUsable: true, emptiedBackgroundUsable: true, marginSeamsClean: null, piecesStandClear: null, facesClearAfterEnlarge: null, logoSpellingNote: 'n/a', notes: '' },
    { caseId: 'case-b', step: 'remove-frame', modelSet: 'baseline', seed: 2, overallUsable: false, emptiedBackgroundUsable: false, marginSeamsClean: null, piecesStandClear: null, facesClearAfterEnlarge: null, logoSpellingNote: 'n/a', notes: '' },
    { caseId: 'case-a', step: 'remove-frame', modelSet: 'set1', seed: 1, overallUsable: true, emptiedBackgroundUsable: true, marginSeamsClean: null, piecesStandClear: null, facesClearAfterEnlarge: null, logoSpellingNote: 'n/a', notes: '' },
    { caseId: 'case-a', step: 'remove-frame', modelSet: 'set1', seed: 2, overallUsable: true, emptiedBackgroundUsable: true, marginSeamsClean: null, piecesStandClear: null, facesClearAfterEnlarge: null, logoSpellingNote: 'n/a', notes: '' },
    { caseId: 'case-b', step: 'remove-frame', modelSet: 'set1', seed: 1, overallUsable: false, emptiedBackgroundUsable: false, marginSeamsClean: null, piecesStandClear: null, facesClearAfterEnlarge: null, logoSpellingNote: 'n/a', notes: '' },
    { caseId: 'case-b', step: 'remove-frame', modelSet: 'set1', seed: 2, overallUsable: false, emptiedBackgroundUsable: false, marginSeamsClean: null, piecesStandClear: null, facesClearAfterEnlarge: null, logoSpellingNote: 'n/a', notes: '' },
  ];
  const perCaseFail = await runTrialWholeGame({ outDir: multiOut, inputs: multiInputs, part: 'page', judgments: perCaseFailJudgments });
  assert.equal(perCaseFail.part1.stepGates[0]?.status, 'failed');
  assert.deepEqual(perCaseFail.part1.set2TriggeredSteps, ['remove-frame']);

  // Case A: base=2, set1=1; Case B: base=2, set1=1 => every case has >= 1, BUT aggregate 2 vs 4 (drop of 2 > 1!) => MUST FAIL and trigger Set 2!
  const aggFailJudgments: HumanJudgment[] = [
    { caseId: 'case-a', step: 'remove-frame', modelSet: 'baseline', seed: 1, overallUsable: true, emptiedBackgroundUsable: true, marginSeamsClean: null, piecesStandClear: null, facesClearAfterEnlarge: null, logoSpellingNote: 'n/a', notes: '' },
    { caseId: 'case-a', step: 'remove-frame', modelSet: 'baseline', seed: 2, overallUsable: true, emptiedBackgroundUsable: true, marginSeamsClean: null, piecesStandClear: null, facesClearAfterEnlarge: null, logoSpellingNote: 'n/a', notes: '' },
    { caseId: 'case-b', step: 'remove-frame', modelSet: 'baseline', seed: 1, overallUsable: true, emptiedBackgroundUsable: true, marginSeamsClean: null, piecesStandClear: null, facesClearAfterEnlarge: null, logoSpellingNote: 'n/a', notes: '' },
    { caseId: 'case-b', step: 'remove-frame', modelSet: 'baseline', seed: 2, overallUsable: true, emptiedBackgroundUsable: true, marginSeamsClean: null, piecesStandClear: null, facesClearAfterEnlarge: null, logoSpellingNote: 'n/a', notes: '' },
    { caseId: 'case-a', step: 'remove-frame', modelSet: 'set1', seed: 1, overallUsable: true, emptiedBackgroundUsable: true, marginSeamsClean: null, piecesStandClear: null, facesClearAfterEnlarge: null, logoSpellingNote: 'n/a', notes: '' },
    { caseId: 'case-a', step: 'remove-frame', modelSet: 'set1', seed: 2, overallUsable: false, emptiedBackgroundUsable: false, marginSeamsClean: null, piecesStandClear: null, facesClearAfterEnlarge: null, logoSpellingNote: 'n/a', notes: '' },
    { caseId: 'case-b', step: 'remove-frame', modelSet: 'set1', seed: 1, overallUsable: true, emptiedBackgroundUsable: true, marginSeamsClean: null, piecesStandClear: null, facesClearAfterEnlarge: null, logoSpellingNote: 'n/a', notes: '' },
    { caseId: 'case-b', step: 'remove-frame', modelSet: 'set1', seed: 2, overallUsable: false, emptiedBackgroundUsable: false, marginSeamsClean: null, piecesStandClear: null, facesClearAfterEnlarge: null, logoSpellingNote: 'n/a', notes: '' },
  ];
  const aggFail = await runTrialWholeGame({ outDir: multiOut, inputs: multiInputs, part: 'page', judgments: aggFailJudgments });
  assert.equal(aggFail.part1.stepGates[0]?.status, 'failed');
  assert.deepEqual(aggFail.part1.set2TriggeredSteps, ['remove-frame']);
});
