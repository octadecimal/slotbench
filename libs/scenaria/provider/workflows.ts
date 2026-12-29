import { randomInt } from 'node:crypto';
import {
  BACKGROUND_REMOVAL_MODEL,
  backgroundRemovalNode,
  backgroundRemovalSegmentRequirements,
  buildBackgroundRemovalGraph,
  type ImageHostGraph,
  type ImageHostMenuCheck,
  type ImageHostModelFile,
  type ImageHostRequirements,
} from '@slotbench/image-host';
import { z } from 'zod';
import { GenerationProvenance, OperationInput, Workflow, type ConceptLayerOperation, type Dimensions } from '../contracts/index.ts';
import { outlineDenoise } from '../shapes/index.ts';

export class ProviderError extends Error {
  readonly kind: 'unavailable' | 'missing_dependency' | 'failed' | 'interrupted';

  constructor(kind: ProviderError['kind'], message: string) {
    super(message);
    this.name = 'ProviderError';
    this.kind = kind;
  }
}

const model = 'flux1-dev-fp8.safetensors';
const settings = { steps: 20, guidance: 3.5, cfg: 1, sampler: 'euler', scheduler: 'simple', denoise: 1 };
const latest = { id: 'flux-concept', version: 'v1' };
const side = z.int().min(16).max(2048).multipleOf(16);
const dimensions = z.strictObject({ width: side, height: side })
  .refine(size => size.width * size.height <= 1_572_864);
const text = z.string().max(8192);

export const ConceptProvenance = GenerationProvenance.extend({
  provider: z.literal('comfyui'), dimensions, prompt: text.regex(/\S/),
  instructions: text.optional(), references: z.array(z.never()).length(0),
  settings: z.strictObject({
    steps: z.int().positive(), guidance: z.number(), cfg: z.number(),
    sampler: z.string().min(1), scheduler: z.string().min(1), denoise: z.number().min(0).max(1),
  }),
});
export type ConceptProvenance = z.infer<typeof ConceptProvenance>;

// Only this module defines graph structure. Text is always a literal input.
type FluxInputs = Pick<ConceptProvenance, 'prompt' | 'instructions' | 'seed' | 'dimensions' | 'settings' | 'model'>;
function fluxV1(record: FluxInputs, prefix: string): Graph {
  const { prompt, instructions, seed, dimensions, settings } = record;
  return {
    '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: record.model } },
    '2': { class_type: 'CLIPTextEncode', inputs: {
      clip: ['1', 1], text: instructions ? prompt + '\n' + instructions : prompt,
    } },
    '3': { class_type: 'FluxGuidance', inputs: { conditioning: ['2', 0], guidance: settings.guidance } },
    '4': { class_type: 'CLIPTextEncode', inputs: { clip: ['1', 1], text: '' } },
    '5': { class_type: 'EmptySD3LatentImage', inputs: { ...dimensions, batch_size: 1 } },
    '6': { class_type: 'KSampler', inputs: {
      model: ['1', 0], positive: ['3', 0], negative: ['4', 0], latent_image: ['5', 0],
      seed, steps: settings.steps, cfg: settings.cfg, sampler_name: settings.sampler,
      scheduler: settings.scheduler, denoise: settings.denoise,
    } },
    '7': { class_type: 'VAEDecode', inputs: { samples: ['6', 0], vae: ['1', 2] } },
    '8': { class_type: 'SaveImage', inputs: { images: ['7', 0], filename_prefix: prefix } },
  };
}

export type Graph = Record<string, { class_type: string; inputs: Record<string, unknown> }>;
const fluxNodes = ['CheckpointLoaderSimple', 'CLIPTextEncode', 'FluxGuidance', 'KSampler', 'VAEDecode', 'SaveImage'];
export const segmenter = BACKGROUND_REMOVAL_MODEL;
const layerIds = { extract: 'biref-cut', refine: 'guided-mask', regenerate: 'flux-variant',
  inpaint: 'flux-empty', reconstruct: 'flux-plate', reelArea: 'flux-reel-area',
  removeForeground: 'flux-remove-foreground', removeFrame: 'flux-remove-frame', splitImage: 'qwen-image-layered',
  symbolSheet: 'flux-symbol-sheet', enlargeBoard: 'ultrasharp-board' } as const;
const sceneryId = 'flux-scenery';
// These fill hidden areas of a split's layers. Local fill paints the Background and the Panel, and Kontext completes a Frame.
const layerFillId = 'flux-layer-fill', frameFillId = 'flux-frame-fill';
const artworkId = 'flux-artwork';
const controlId = 'flux-control';
const kontextId = 'flux-kontext';
// The redrawn outline (D41). Its own family, so a new version never takes
// over material requests or their upgrades.
export const outlineId = 'flux-outline';

/** Local design families. Each needs the local grant and a saved seed. */
export function isTrialDesign(id: unknown): id is typeof controlId | typeof kontextId | typeof outlineId {
  return id === controlId || id === kontextId || id === outlineId;
}

export function selectLayerWorkflow(kind: keyof typeof layerIds, recorded?: Workflow, choice?: 'latest'): Workflow {
  const parsed = Workflow.optional().safeParse(recorded);
  if (!Object.hasOwn(layerIds, kind) || !parsed.success || (choice !== undefined && choice !== 'latest')) {
    throw new ProviderError('failed', 'Invalid layer workflow or upgrade choice');
  }
  const recordedId = parsed.data?.id;
  let id: string = layerIds[kind];
  if (kind === 'inpaint' && recordedId && [layerIds.reconstruct, sceneryId, layerFillId, frameFillId].includes(recordedId)) id = recordedId;
  if (kind === 'regenerate' && (recordedId === artworkId || isTrialDesign(recordedId))) {
    id = recordedId;
  }
  if (parsed.data && parsed.data.id !== id) {
    throw new ProviderError('failed', 'Mismatched layer workflow');
  }
  if (parsed.data && choice !== 'latest') return parsed.data;
  if ([sceneryId, layerFillId, frameFillId, controlId, kontextId, outlineId, layerIds.reelArea,
    layerIds.removeForeground, layerIds.removeFrame, layerIds.splitImage,
    layerIds.symbolSheet, layerIds.enlargeBoard].includes(id)) return { id, version: 'v1' };
  if (id === 'biref-cut' || id === 'flux-variant') return { id, version: 'v4' };
  const version = id === 'flux-plate' ? 'v6' : 'v2';
  return { id, version };
}

/** The workflow that paints a hidden area of a split's layer. */
export function selectFillWorkflow(frame: boolean) {
  return selectLayerWorkflow('inpaint', { id: frame ? frameFillId : layerFillId, version: 'v1' }, 'latest');
}

export const isFillWorkflow = ({ id }: Workflow) => id === layerFillId || id === frameFillId;

// Automatic repairs and strategy changes use preservation prompts.
// Keep full reference color unless the artist requests the latest graph.
export function selectRepairWorkflow(choice?: 'latest') {
  return selectLayerWorkflow('regenerate', { id: 'flux-variant', version: 'v1' }, choice);
}

export const guidedConceptWorkflow = Object.freeze({ id: 'flux-concept', version: 'v2' } as const);
/** What a new concept in the local app gets, unless its setting turns the guide off. */
export const localConceptWorkflowDefault = Object.freeze({ id: 'flux-concept', version: 'v5' } as const);

export type ConceptGuideSpec = {
  readonly width: number;
  readonly height: number;
  readonly frame: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly opening: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly columns: number;
  readonly rows: number;
};

export const conceptGuideSpec: ConceptGuideSpec = Object.freeze({
  width: 1152, height: 672,
  frame: Object.freeze({ x: 296, y: 150, width: 560, height: 360 }),
  opening: Object.freeze({ x: 312, y: 166, width: 528, height: 328 }),
  columns: 5, rows: 3,
});

export function isGuidedConcept(workflow: Workflow) {
  return workflow.id === latest.id && ['v2', 'v3', 'v4', 'v5'].includes(workflow.version);
}

export function conceptGuideKind(workflow: Workflow): 'cells' | 'strips' {
  return ['v3', 'v4', 'v5'].includes(workflow.version) ? 'strips' : 'cells';
}

export function conceptGuideSpecFor(workflow: Workflow): ConceptGuideSpec {
  return conceptGuideKind(workflow) === 'strips'
    ? Object.freeze({ ...conceptGuideSpec, rows: 1 })
    : conceptGuideSpec;
}

export function conceptGuideSvg(kind: 'cells' | 'strips' = 'cells') {
  const { width, height, frame, opening, columns } = conceptGuideSpec;
  const rows = kind === 'strips' ? 1 : conceptGuideSpec.rows;
  const rect = (r: { x: number; y: number; width: number; height: number }, fill: string) =>
    `<rect x="${r.x}" y="${r.y}" width="${r.width}" height="${r.height}" fill="${fill}"/>`;
  const cells = Array.from({ length: columns * rows }, (_, i) => {
    const x = Math.round(opening.x + (i % columns) * opening.width / columns);
    const y = Math.round(opening.y + Math.floor(i / columns) * opening.height / rows);
    const w = Math.round(opening.width / columns);
    const h = Math.round(opening.height / rows);
    return rect({ x: x + 1, y: y + 1, width: w - 2, height: h - 2 }, '#707070');
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">`
    + `${rect({ x: 0, y: 0, width, height }, '#444')}${rect(frame, '#aaa')}${rect(opening, '#222')}${cells}</svg>`;
}

const conceptInstructionsByVersion = {
  v1: 'Landscape game painting, straight-on view. Center a large ornate rectangular frame '
    + 'around a 5 by 3 reel opening. Put one distinct foreground object at each lower side. No text.',
  v2: 'Straight-on landscape slot game illustration. The frame stands in the center with one side piece to its left and one to its right. '
    + 'Keep all three pieces fully within the picture, each freestanding with a visible gap around it and completely separate. '
    + 'Nothing overlaps them or obscures their feet or edges. '
    + 'The two side pieces are small, shorter than the board, each shown whole from top to base, standing on the ground beside the board with open ground between it and the board, never in front of the board and never at the picture edge. '
    + 'The center is a wide flat dark board with exactly 5 columns and 3 rows of straight, evenly spaced cells: five across and three down. '
    + 'Every cell is plain, dark and empty. Leave clear open scenery above the board. '
    + 'No logo, text, letters or numbers anywhere.',
  v3: 'Straight-on landscape slot game illustration. The frame stands in the center with one side piece to its left and one to its right. '
    + 'Keep all three pieces fully within the picture, each freestanding with a visible gap around it and completely separate. '
    + 'Nothing overlaps them or obscures their feet or edges. '
    + 'The two side pieces are small, shorter than the board, each shown whole from top to base, standing on the ground beside the board with open ground between it and the board, never in front of the board and never at the picture edge. '
    + 'The center is a wide flat dark reel window holding exactly five tall reel strips side by side, separated only by thin vertical dividers, with no horizontal dividers. '
    + 'Every reel is plain, dark and empty from top to bottom. Leave clear open scenery above the board. '
    + 'No logo, text, letters or numbers anywhere.',
  v4: 'Straight-on landscape slot game illustration. The picture has three parts side by side. '
    + 'In the left part, alone on open ground: one side piece, small, shorter than the board, shown whole from top to base. '
    + 'In the middle part: the frame, around a wide flat dark reel window. '
    + 'In the right part, alone on open ground: the other side piece, small, shorter than the board, shown whole from top to base. '
    + 'Open ground lies between each side piece and the board, and nothing overlaps the three pieces or hides their feet or edges. '
    + 'The reel window holds exactly five tall reel strips side by side, separated only by thin vertical dividers, with no horizontal dividers. '
    + 'Every reel is plain, dark and empty from top to bottom. Leave clear open scenery above the board. '
    + 'No logo, text, letters or numbers anywhere.',
} as const;

export function conceptInstructions(workflow: Workflow) {
  if (workflow.version === 'v5') {
    return conceptInstructionsByVersion.v3.replace(
      'The frame stands in the center with one side piece to its left and one to its right.',
      'An ornate surround, richly carved from one solid material of the scene and with decorated corners, stands in the center with one side piece to its left and one to its right.',
    );
  }
  return workflow.version === 'v4'
    ? conceptInstructionsByVersion.v4
    : workflow.version === 'v3'
      ? conceptInstructionsByVersion.v3
      : workflow.version === 'v2'
        ? conceptInstructionsByVersion.v2
        : conceptInstructionsByVersion.v1;
}

type Entry = {
  model: string;
  settings: typeof settings;
  controlNet?: string;
  localRedesign?: { checkpoints: string; controlnet?: string; diffusion_models?: string };
  /** Model files of the concept-layer workflows, which have their own grant. */
  conceptLayers?: Readonly<Record<string, string>>;
  nodes: string[];
  graph: (input: FluxInputs, prefix: string) => Graph;
};
export type CutoutProcessing = 'cutout-v1' | 'cutout-v2' | 'cutout-v4' | 'cutout-v6' | 'design-v2' | 'artwork-v2'
  | 'design-control-v1' | 'design-kontext-v1' | 'design-outline-v1';
type LocalProcessing =
  | { processing: 'plate-v4' | 'plate-v8' | 'scenery-v1' | 'reel-area-v1' | 'layer-fill-v1' | 'frame-fill-v1' }
  | { processing: CutoutProcessing; lighting: 'silhouette-v1' };

const reconstruct: Entry = {
  model, settings: { ...settings, denoise: 0.48 },
  nodes: [...fluxNodes, 'LoadImage', 'VAEEncode', 'SetLatentNoiseMask'],
  graph: (record, prefix) => referenceGraph(record, prefix, true),
};
const refine: Entry = {
  model: 'mask-composite', settings, nodes: ['LoadImage', 'ImageToMask', 'MaskComposite', 'MaskToImage', 'SaveImage'],
  graph: (_, prefix) => maskGraph(prefix, true),
};
const concept: Entry = { model, settings, graph: fluxV1, nodes: [...fluxNodes, 'EmptySD3LatentImage'] };
const empty: Entry = {
  model, settings: { ...settings, denoise: 0.78 }, nodes: [...fluxNodes, 'LoadImage', 'VAEEncode'],
  graph: (record, prefix) => referenceGraph(record, prefix, false),
};
const extract: Entry = {
  model: segmenter, settings, nodes: ['LoadImage', 'BiRefNetRMBG', 'MaskToImage', 'SaveImage'],
  graph: (_, prefix) => maskGraph(prefix, false),
};
const segmentNodes = ['BiRefNetRMBG', 'InvertMask', 'JoinImageWithAlpha'];
const isolatedArtwork: Entry = {
  ...concept, nodes: [...concept.nodes, ...segmentNodes],
  graph: (record, prefix) => segmentOutput(fluxV1(record, prefix)),
};
const variant: Entry = {
  model, settings: { ...settings, denoise: 0.68 }, graph: variantGraph,
  nodes: [...fluxNodes, 'LoadImage', 'VAEEncode', ...segmentNodes],
};
const guidedVariant = { ...variant, settings: { ...settings, guidance: 4, denoise: 0.74 } };

const control = {
  ...settings, guidance: 4, checkpoint: model, controlNet: 'flux1-dev-controlnet-union-pro-2.0.safetensors',
  lowThreshold: 0.1, highThreshold: 0.3, strength: 0.7, startPercent: 0, endPercent: 0.8,
};
const conceptV2: Entry = {
  model,
  settings: { ...settings, guidance: 4 },
  controlNet: control.controlNet,
  nodes: [...concept.nodes, 'LoadImage', 'Canny', 'ControlNetLoader', 'ControlNetApplyAdvanced'],
  graph: (record, prefix) => {
    const graph = fluxV1(record, prefix);
    graph['9'] = { class_type: 'LoadImage', inputs: { image: prefix + '.png' } };
    graph['13'] = { class_type: 'ControlNetLoader', inputs: { control_net_name: control.controlNet } };
    graph['14'] = { class_type: 'Canny', inputs: {
      image: ['9', 0], low_threshold: control.lowThreshold, high_threshold: control.highThreshold,
    } };
    graph['15'] = { class_type: 'ControlNetApplyAdvanced', inputs: {
      positive: ['3', 0], negative: ['4', 0], control_net: ['13', 0], image: ['14', 0], vae: ['1', 2],
      strength: 0.45, start_percent: 0, end_percent: 0.5,
    } };
    graph['6']!.inputs.positive = ['15', 0];
    graph['6']!.inputs.negative = ['15', 1];
    return graph;
  },
};
const kontext = {
  ...settings, guidance: 2.5, checkpoint: model, unet: 'flux1-dev-kontext_fp8_scaled.safetensors', weightDtype: 'default',
};
const kontextFiles = { checkpoints: model, diffusion_models: kontext.unet };
const kontextNodes = [...concept.nodes, 'LoadImage', 'UNETLoader', 'VAEEncode', 'ReferenceLatent'];
const redesignNodes = [...isolatedArtwork.nodes, 'LoadImage'];

/** Local fill's words for scenery. */
export function fillWords(prompt: string) {
  return 'Continuous empty background scenery. Extend the surrounding surfaces, lighting, horizon and fine texture. '
    + prompt.replace(/^Empty scenery only, no props, frame, reels or symbols\. /, '');
}

const localFill: Entry = {
  ...reconstruct,
  graph: (record, prefix) => referenceGraph({ ...record, prompt: fillWords(record.prompt) }, prefix, true),
};

// Workflow versions pin both the remote graph and the local pixel algorithms.
const layers = new Map<string, Entry & LocalProcessing>([
  [sceneryId + '/v1', { ...concept, processing: 'scenery-v1' }],
  [layerIds.reelArea + '/v1', {
    model: kontext.unet, settings: kontext, processing: 'reel-area-v1', graph: kontextEdit,
    conceptLayers: kontextFiles, nodes: kontextNodes,
  }],
  [artworkId + '/v2', { ...isolatedArtwork, processing: 'artwork-v2', lighting: 'silhouette-v1' }],
  ['flux-plate/v6', { ...localFill, processing: 'plate-v8' }],
  [layerFillId + '/v1', { ...reconstruct, processing: 'layer-fill-v1' }],
  [frameFillId + '/v1', {
    model: kontext.unet, settings: kontext, processing: 'frame-fill-v1', graph: kontextEdit,
    conceptLayers: kontextFiles, nodes: kontextNodes,
  }],
  ['flux-empty/v2', { ...empty, processing: 'plate-v4' }],
  ['biref-cut/v4', { ...extract, processing: 'cutout-v6', lighting: 'silhouette-v1' }],
  ['guided-mask/v2', { ...refine, processing: 'cutout-v2', lighting: 'silhouette-v1' }],
  ['flux-variant/v1', { ...variant, processing: 'cutout-v1', lighting: 'silhouette-v1' }],
  ['flux-variant/v2', { ...guidedVariant, processing: 'cutout-v4', lighting: 'silhouette-v1' }],
  ['flux-variant/v4', { ...guidedVariant, processing: 'design-v2', lighting: 'silhouette-v1' }],
  [controlId + '/v1', {
    model, settings: control, processing: 'design-control-v1', lighting: 'silhouette-v1', graph: controlGraph,
    localRedesign: { checkpoints: model, controlnet: control.controlNet },
    nodes: [...redesignNodes, 'Canny', 'ControlNetLoader', 'ControlNetApplyAdvanced'],
  }],
  // The drawing sets the denoise that runs. The entry holds the one for a drawing without a brush stroke.
  [outlineId + '/v1', {
    model, settings: { ...control, denoise: outlineDenoise.stretched }, processing: 'design-outline-v1',
    lighting: 'silhouette-v1', graph: outlineGraph, localRedesign: { checkpoints: model, controlnet: control.controlNet },
    nodes: [...redesignNodes, 'Canny', 'ControlNetLoader', 'ControlNetApplyAdvanced', 'VAEEncode'],
  }],
  [kontextId + '/v1', {
    model: kontext.unet, settings: kontext, processing: 'design-kontext-v1', lighting: 'silhouette-v1', graph: kontextGraph,
    localRedesign: { checkpoints: model, diffusion_models: kontext.unet },
    nodes: [...redesignNodes, 'UNETLoader', 'VAEEncode', 'ReferenceLatent'],
  }],
]);

export function lookupLayer(workflow: Workflow) {
  return layers.get(workflow.id + '/' + workflow.version);
}

type StageInputs = Pick<FluxInputs, 'prompt' | 'seed' | 'dimensions'>;
type ConceptLayerStage = Pick<Entry, 'model' | 'nodes' | 'localRedesign'> & {
  kind: ConceptLayerOperation['kind'];
  conceptLayers: Readonly<Record<string, string>>;
  settings: Pick<FluxInputs['settings'], 'sampler' | 'scheduler'> & Record<string, z.JSONType>;
  graph: (input: StageInputs, prefix: string) => Graph;
  timeoutMs: number;
  size?: Dimensions;
  pictures: 1 | 4;
};

const removal = {
  model: kontext.unet, nodes: kontextNodes, conceptLayers: kontextFiles, settings: kontext,
  graph: (input: StageInputs, prefix: string) => kontextEdit({ ...input, model: kontext.unet, settings: kontext }, prefix),
  timeoutMs: 300_000, pictures: 1,
} as const;
const splitSize = Object.freeze({ width: 768, height: 448 });
const splitFiles = {
  diffusion_models: 'qwen_image_layered_fp8mixed.safetensors',
  text_encoders: 'qwen_2.5_vl_7b_fp8_scaled.safetensors',
  vae: 'qwen_image_layered_vae.safetensors',
};
const splitSettings = { layers: 3, steps: 20, cfg: 2.5, shift: 1, sampler: 'euler', scheduler: 'simple', denoise: 1 };

function splitImageGraph({ prompt, seed }: StageInputs, prefix: string): Graph {
  const { layers, steps, cfg, shift, sampler, scheduler, denoise } = splitSettings;
  return {
    '1': { class_type: 'UNETLoader', inputs: { unet_name: splitFiles.diffusion_models, weight_dtype: 'default' } },
    '2': { class_type: 'CLIPLoader', inputs: { clip_name: splitFiles.text_encoders, type: 'qwen_image', device: 'default' } },
    '3': { class_type: 'VAELoader', inputs: { vae_name: splitFiles.vae } },
    '4': { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 0], text: prompt } },
    '5': { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 0], text: '' } },
    '9': { class_type: 'LoadImage', inputs: { image: prefix + '.png' } },
    '10': { class_type: 'VAEEncode', inputs: { pixels: ['9', 0], vae: ['3', 0] } },
    '11': { class_type: 'ReferenceLatent', inputs: { conditioning: ['4', 0], latent: ['10', 0] } },
    '12': { class_type: 'ReferenceLatent', inputs: { conditioning: ['5', 0], latent: ['10', 0] } },
    '13': { class_type: 'ModelSamplingAuraFlow', inputs: { model: ['1', 0], shift } },
    '14': { class_type: 'EmptyQwenImageLayeredLatentImage', inputs: { ...splitSize, layers, batch_size: 1 } },
    '6': { class_type: 'KSampler', inputs: { model: ['13', 0], positive: ['11', 0], negative: ['12', 0], latent_image: ['14', 0],
      seed, steps, cfg, sampler_name: sampler, scheduler, denoise } },
    '15': { class_type: 'LatentCutToBatch', inputs: { samples: ['6', 0], dim: 't', slice_size: 1 } },
    '7': { class_type: 'VAEDecode', inputs: { samples: ['15', 0], vae: ['3', 0] } },
    '8': { class_type: 'SaveImage', inputs: { images: ['7', 0], filename_prefix: prefix } },
  };
}

const stages = new Map<string, ConceptLayerStage>([
  [layerIds.removeForeground + '/v1', { ...removal, kind: 'removeForeground' }],
  [layerIds.removeFrame + '/v1', { ...removal, kind: 'removeFrame' }],
  [layerIds.splitImage + '/v1', {
    kind: 'splitImage', model: splitFiles.diffusion_models, conceptLayers: splitFiles,
    graph: splitImageGraph, settings: splitSettings, size: splitSize, pictures: 4, timeoutMs: 600_000,
    nodes: [...new Set(Object.values(splitImageGraph({ prompt: '', seed: 0, dimensions: splitSize }, 'probe'))
      .map(node => node.class_type))],
  }],
]);

export function lookupConceptLayerStage(workflow: Workflow) {
  return stages.get(workflow.id + '/' + workflow.version);
}

/** Single place naming the enlarger model so another can take over later. */
export const enlargerModel = '4x-UltraSharp.pth';
export const symbolSheetWorkflow = Object.freeze({ id: 'flux-symbol-sheet', version: 'v1' } as const);
export const enlargeBoardWorkflow = Object.freeze({ id: 'ultrasharp-board', version: 'v1' } as const);

export type SymbolStage = {
  kind: 'symbolSheet' | 'enlargeBoard';
  model: string;
  nodes: string[];
  wholeGame: true;
  conceptLayers?: Readonly<Record<string, string>>;
  upscaleModel?: string;
  settings: Record<string, z.JSONType>;
  graph: (input: StageInputs, prefix: string) => Graph;
  timeoutMs: number;
  maxFileBytes: number;
  localRedesign?: undefined;
  controlNet?: undefined;
};

function enlargeBoardGraph(prefix: string): Graph {
  return {
    '1': { class_type: 'LoadImage', inputs: { image: prefix + '.png' } },
    '2': { class_type: 'UpscaleModelLoader', inputs: { model_name: enlargerModel } },
    '3': { class_type: 'ImageUpscaleWithModel', inputs: { upscale_model: ['2', 0], image: ['1', 0] } },
    '4': { class_type: 'BiRefNetRMBG', inputs: { image: ['3', 0], ...backgroundRemovalNode('3').inputs } },
    '5': { class_type: 'InvertMask', inputs: { mask: ['4', 1] } },
    '6': { class_type: 'JoinImageWithAlpha', inputs: { image: ['3', 0], alpha: ['5', 0] } },
    '8': { class_type: 'ImageBatch', inputs: { image1: ['3', 0], image2: ['6', 0] } },
    '7': { class_type: 'SaveImage', inputs: { images: ['8', 0], filename_prefix: prefix } },
  };
}

function symbolSheetGraph(record: FluxInputs, prefix: string): Graph {
  const graph = kontextGraph(record, prefix);
  graph['16'] = { class_type: 'ImageBatch', inputs: { image1: ['7', 0], image2: ['12', 0] } };
  graph['8']!.inputs.images = ['16', 0];
  return graph;
}

const symbolStages = new Map<string, SymbolStage>([
  [symbolSheetWorkflow.id + '/' + symbolSheetWorkflow.version, {
    kind: 'symbolSheet',
    model: kontext.unet,
    nodes: [...kontextNodes, ...segmentNodes, 'ImageBatch'],
    wholeGame: true,
    conceptLayers: kontextFiles,
    settings: kontext,
    graph: (input, prefix) => symbolSheetGraph({ ...input, model: kontext.unet, settings: kontext }, prefix),
    timeoutMs: 300_000,
    maxFileBytes: 8 * 1024 * 1024,
  }],
  [enlargeBoardWorkflow.id + '/' + enlargeBoardWorkflow.version, {
    kind: 'enlargeBoard',
    model: enlargerModel,
    nodes: ['LoadImage', 'UpscaleModelLoader', 'ImageUpscaleWithModel', 'BiRefNetRMBG', 'InvertMask', 'JoinImageWithAlpha', 'ImageBatch', 'SaveImage'],
    wholeGame: true,
    upscaleModel: enlargerModel,
    settings: { upscaleModel: enlargerModel, segmenter },
    graph: (_input, prefix) => enlargeBoardGraph(prefix),
    timeoutMs: 300_000,
    maxFileBytes: 32 * 1024 * 1024,
  }],
]);

export function lookupSymbolStage(workflow: Workflow) {
  return symbolStages.get(workflow.id + '/' + workflow.version);
}

function segment(id: string) {
  const node = backgroundRemovalNode(id);
  return { class_type: node.class_type, inputs: { ...node.inputs } };
}

function maskGraph(prefix: string, refine: boolean): Graph {
  if (!refine) {
    const graph = buildBackgroundRemovalGraph(prefix);
    return Object.fromEntries(
      Object.entries(graph).map(([id, node]) => [id, { class_type: node.class_type, inputs: { ...node.inputs } }]),
    );
  }
  const channel = (channel: string) => ({ class_type: 'ImageToMask', inputs: { image: ['1', 0], channel } });
  const combine = (operation: string, a: string, b: string) => ({ class_type: 'MaskComposite',
    inputs: { operation, destination: [a, 0], source: [b, 0], x: 0, y: 0 } });
  return {
    '1': { class_type: 'LoadImage', inputs: { image: prefix + '.png' } },
    '2': channel('red'), '3': channel('green'), '4': channel('blue'),
    '5': combine('add', '2', '3'), '6': combine('subtract', '5', '4'),
    '7': { class_type: 'MaskToImage', inputs: { mask: ['6', 0] } },
    '8': { class_type: 'SaveImage', inputs: { images: ['7', 0], filename_prefix: prefix } },
  };
}

function variantGraph(record: FluxInputs, prefix: string) {
  return segmentOutput(referenceGraph(record, prefix, false));
}

function controlGraph(record: FluxInputs, prefix: string) {
  const graph = fluxV1(record, prefix);
  graph['9'] = { class_type: 'LoadImage', inputs: { image: prefix + '.png' } };
  graph['13'] = { class_type: 'ControlNetLoader', inputs: { control_net_name: control.controlNet } };
  graph['14'] = { class_type: 'Canny', inputs: {
    image: ['9', 0], low_threshold: control.lowThreshold, high_threshold: control.highThreshold,
  } };
  graph['15'] = { class_type: 'ControlNetApplyAdvanced', inputs: {
    positive: ['3', 0], negative: ['4', 0], control_net: ['13', 0], image: ['14', 0], vae: ['1', 2],
    strength: control.strength, start_percent: control.startPercent, end_percent: control.endPercent,
  } };
  graph['6']!.inputs.positive = ['15', 0];
  graph['6']!.inputs.negative = ['15', 1];
  return segmentOutput(graph);
}

// The altered picture supplies the edges and the starting colors.
function outlineGraph(record: FluxInputs, prefix: string) {
  const graph = controlGraph(record, prefix);
  graph['5'] = { class_type: 'VAEEncode', inputs: { pixels: ['9', 0], vae: ['1', 2] } };
  return graph;
}

function kontextGraph(record: FluxInputs, prefix: string) {
  return segmentOutput(kontextEdit(record, prefix));
}

// Kontext edits the whole uploaded picture as the prompt asks.
function kontextEdit(record: FluxInputs, prefix: string) {
  // The trial checkpoint supplies CLIP and VAE only. Sample with the separate Kontext UNET.
  const graph = fluxV1({ ...record, model: kontext.checkpoint }, prefix);
  graph['9'] = { class_type: 'LoadImage', inputs: { image: prefix + '.png' } };
  graph['13'] = { class_type: 'UNETLoader', inputs: { unet_name: kontext.unet, weight_dtype: kontext.weightDtype } };
  graph['14'] = { class_type: 'VAEEncode', inputs: { pixels: ['9', 0], vae: ['1', 2] } };
  graph['15'] = { class_type: 'ReferenceLatent', inputs: { conditioning: ['3', 0], latent: ['14', 0] } };
  graph['6']!.inputs.model = ['13', 0];
  graph['6']!.inputs.positive = ['15', 0];
  return graph;
}

/** Fixed wording. Only the key color varies, and nothing is named from the concept. */
export function reelAreaPrompt(color: string) {
  return 'Fill the whole area inside the frame in the middle of the picture, where the reels of a slot machine '
    + `would show, with one flat solid ${color} color, right up to the inner edge of the frame on every side. `
    + 'Keep the frame itself and everything outside it exactly as it is, in the same place and at the same size, '
    + 'with the same colors, lighting and painted style.';
}

function segmentOutput(graph: Graph) {
  graph['10'] = segment('7');
  graph['11'] = { class_type: 'InvertMask', inputs: { mask: ['10', 1] } };
  graph['12'] = { class_type: 'JoinImageWithAlpha', inputs: { image: ['7', 0], alpha: ['11', 0] } };
  graph['8']!.inputs.images = ['12', 0];
  return graph;
}

function referenceGraph(record: FluxInputs, prefix: string, masked: boolean) {
  const graph = fluxV1(record, prefix);
  graph['9'] = { class_type: 'LoadImage', inputs: { image: prefix + '.png' } };
  graph['5'] = { class_type: 'VAEEncode', inputs: { pixels: ['9', 0], vae: ['1', 2] } };
  if (masked) {
    graph['10'] = { class_type: 'SetLatentNoiseMask', inputs: { samples: ['5', 0], mask: ['9', 1] } };
    graph['6']!.inputs.latent_image = ['10', 0];
  }
  return graph;
}

export function lookup(workflow: Workflow) {
  if (workflow.id === latest.id) {
    return workflow.version === 'v1' ? concept : isGuidedConcept(workflow) ? conceptV2 : undefined;
  }
  return lookupLayer(workflow);
}

export function selectConceptWorkflow(recorded?: Workflow, choice?: 'latest'): Workflow {
  const parsed = Workflow.optional().safeParse(recorded);
  if (!parsed.success || (choice !== undefined && choice !== 'latest')) {
    throw new ProviderError('failed', 'Invalid recorded workflow or upgrade choice');
  }
  if (parsed.data && parsed.data.id !== latest.id) {
    throw new ProviderError('unavailable', 'Unknown concept workflow');
  }
  return !parsed.data || choice === 'latest' ? { ...latest } : parsed.data;
}

export function prepareConcept(raw: unknown, prefix: string) {
  const parsed = OperationInput.safeParse(raw);
  if (!parsed.success || parsed.data.operation.kind !== 'concept') {
    throw new ProviderError('failed', 'Invalid concept request');
  }
  const { requestId, workflow, operation, seed } = parsed.data;
  const entry = lookup(workflow);
  if (entry && workflow.id !== latest.id) throw new ProviderError('failed', 'Mismatched concept workflow');
  if (!entry) {
    throw new ProviderError('unavailable', 'Recorded workflow unavailable. Choose latest explicitly to upgrade.');
  }
  if (isGuidedConcept(workflow)
    && (operation.dimensions.width !== conceptGuideSpec.width || operation.dimensions.height !== conceptGuideSpec.height)) {
    throw new ProviderError('failed', `Guided concept workflow requires ${conceptGuideSpec.width}x${conceptGuideSpec.height} dimensions`);
  }
  const record = ConceptProvenance.safeParse({
    requestId, workflow, provider: 'comfyui', model: entry.model, settings: entry.settings,
    seed: seed ?? randomInt(2 ** 32), prompt: operation.prompt, instructions: operation.instructions,
    dimensions: operation.dimensions, references: operation.references,
  });
  if (!record.success) throw new ProviderError('failed', 'Unsupported concept inputs');
  const graphFor = (runPrefix: string): ImageHostGraph => entry.graph(record.data, runPrefix);
  let cachedGraph: Graph | undefined;
  return {
    provenance: record.data,
    get graph() {
      return (cachedGraph ??= entry.graph(record.data, prefix));
    },
    graphFor,
    output: '8',
  };
}

type RequirementSource = {
  model: string;
  nodes: string[];
  controlNet?: string | undefined;
  localRedesign?: Entry['localRedesign'] | undefined;
  conceptLayers?: Entry['conceptLayers'] | undefined;
  upscaleModel?: string | undefined;
  settings: Record<string, unknown>;
};

export function workflowRequirements(entry: RequirementSource): ImageHostRequirements {
  const modelFiles = entry.localRedesign ?? entry.conceptLayers;
  const controlNet = modelFiles?.controlnet ?? entry.controlNet;
  const menuChecks: ImageHostMenuCheck[] = [];
  const files: ImageHostModelFile[] = [];
  for (const name of entry.nodes) {
    if (name === 'CheckpointLoaderSimple') {
      menuChecks.push({ node: name, input: 'ckpt_name', value: modelFiles?.checkpoints ?? entry.model, kind: 'file' });
    }
    if (name === 'ControlNetLoader' && controlNet) {
      menuChecks.push({ node: name, input: 'control_net_name', value: controlNet, kind: 'file' });
    }
    if (name === 'UNETLoader') {
      menuChecks.push({ node: name, input: 'unet_name', value: entry.model, kind: 'file' });
      menuChecks.push({ node: name, input: 'weight_dtype', value: 'default', kind: 'option' });
    }
    if (name === 'CLIPLoader' && entry.conceptLayers?.text_encoders) {
      menuChecks.push({ node: name, input: 'clip_name', value: entry.conceptLayers.text_encoders, kind: 'file' });
    }
    if (name === 'VAELoader' && entry.conceptLayers?.vae) {
      menuChecks.push({ node: name, input: 'vae_name', value: entry.conceptLayers.vae, kind: 'file' });
    }
    if (name === 'UpscaleModelLoader' && entry.upscaleModel) {
      menuChecks.push({ node: name, input: 'model_name', value: entry.upscaleModel, kind: 'file' });
      files.push({ folder: 'upscale_models', file: entry.upscaleModel });
    }
    if (name === 'KSampler') {
      menuChecks.push({ node: name, input: 'sampler_name', value: String(entry.settings.sampler), kind: 'option' });
      menuChecks.push({ node: name, input: 'scheduler', value: String(entry.settings.scheduler), kind: 'option' });
    }
    if (name === 'BiRefNetRMBG') {
      menuChecks.push(...(backgroundRemovalSegmentRequirements.menuChecks ?? []));
      files.push(...(backgroundRemovalSegmentRequirements.modelFiles ?? []));
    }
  }
  for (const [folder, file] of Object.entries(modelFiles ?? {})) {
    files.push({ folder, file });
  }
  if (entry.controlNet && !modelFiles?.controlnet) {
    files.push({ folder: 'controlnet', file: entry.controlNet });
  }
  return { nodes: entry.nodes, menuChecks, modelFiles: files };
}
