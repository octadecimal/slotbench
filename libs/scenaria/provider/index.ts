import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import sharp from 'sharp';
import { z } from 'zod';
import { isConceptLayerOperation, OperationInput, OperationResult, Workflow, type ConceptLayerOperation,
  type Dimensions, type ImageOperations, type ReportOperationSteps, type WorkflowDependencies } from '../contracts/index.ts';
import { prepareLayer, readLayerSource, type LayerResolver } from './layers.ts';
import { observeSampler } from './progress.ts';
import {
  conceptGuideSpec, conceptGuideSvg, lookup, lookupConceptLayerStage, lookupLayer, outlineId, prepareConcept, ProviderError,
  segmenter, selectLayerWorkflow, type ConceptGuideSpec,
} from './workflows.ts';

export { ReelAreaRefused } from './layers.ts';
export { chooseKeyColor, findReelArea, keyColors, reelAreaLimits,
  type KeyColor, type ReelArea, type ReelAreaRefusal } from './reel-area.ts';
export {
  conceptGuideSpec, conceptGuideSvg, conceptInstructions, ConceptProvenance, guidedConceptWorkflow, ProviderError,
  selectConceptWorkflow, selectLayerWorkflow, selectRepairWorkflow, type ConceptGuideSpec,
} from './workflows.ts';

export async function conceptGuidePng(guide: ConceptGuideSpec = conceptGuideSpec, dimensions?: Dimensions) {
  if (dimensions && (dimensions.width !== guide.width || dimensions.height !== guide.height)) {
    throw new ProviderError('failed', `Concept guide requires ${guide.width}x${guide.height} dimensions`);
  }
  return sharp(Buffer.from(conceptGuideSvg(guide))).png().toBuffer();
}

const jsonLimit = 512 * 1024;
const pngLimit = 8 * 1024 * 1024;
const submission = z.object({ prompt_id: z.uuid() });
const history = z.object({
  prompt: z.tuple([z.number(), z.uuid(), z.unknown(), z.object({ client_id: z.string() }), z.array(z.string())]),
  status: z.object({ completed: z.boolean(), status_str: z.string() }),
  outputs: z.record(z.string(), z.unknown()),
});
const saved = z.object({
  images: z.array(z.object({ type: z.literal('output'), subfolder: z.literal(''), filename: z.string() })).min(1).max(4),
});
const nodeInfo = z.object({ input: z.object({ required: z.record(z.string(), z.unknown()) }) });
const choices = z.tuple([z.array(z.string())]).rest(z.unknown());

async function bounded(response: Response, format: 'png' | 'json', maxJson = jsonLimit) {
  const limit = format === 'png' ? pngLimit : maxJson;
  const tooLarge = () => new ProviderError(format === 'png' ? 'failed' : 'interrupted', 'Provider response too large');
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    if (format === 'png') {
      // A transient download failure must not spend another generation.
      const transient = response.status === 408 || response.status === 429 || response.status >= 500;
      if (transient) throw new ProviderError('interrupted', 'Concept download interrupted');
      throw new ProviderError('failed', 'ComfyUI refused the concept output');
    }
    throw new Error('Invalid provider response');
  }
  if (Number(response.headers.get('content-length')) > limit) {
    await response.body.cancel();
    throw tooLarge();
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const bytes of response.body) {
    size += bytes.byteLength;
    if (size > limit) throw tooLarge();
    chunks.push(bytes);
  }
  return Buffer.concat(chunks, size);
}

async function readJson(url: URL, signal: AbortSignal, body?: unknown, maxJson = jsonLimit): Promise<unknown> {
  const response = await fetch(url, {
    signal, redirect: 'error',
    ...(body ? { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } } : {}),
  });
  if (response.status === 404 && (url.pathname.startsWith('/object_info/') || url.pathname.startsWith('/models/'))) {
    await response.body?.cancel();
    throw new ProviderError('missing_dependency', 'Workflow discovery endpoint missing');
  }
  if (body && response.status === 400) {
    await response.body?.cancel();
    throw new ProviderError('failed', 'ComfyUI rejected the workflow');
  }
  return JSON.parse((await bounded(response, 'json', maxJson)).toString('utf8'));
}

async function decode(png: Buffer, { width, height }: Dimensions) {
  if (!png.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
    || png.readUInt32BE(16) !== width || png.readUInt32BE(20) !== height) {
    throw new ProviderError('failed', 'Unexpected workflow format or dimensions');
  }
  const image = sharp(png, { limitInputPixels: width * height, failOn: 'warning', ignoreIcc: true });
  const { data, info } = await image.timeout({ seconds: 5 }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  if (info.width !== width || info.height !== height || info.channels !== 4) {
    throw new ProviderError('failed', 'Unexpected decoded dimensions');
  }
  return new Uint8Array(data.buffer, data.byteOffset, data.length);
}

type Submission = Pick<ReturnType<typeof prepareConcept>, 'graph' | 'output'>;

async function waitForOutput(origin: URL, id: string, client: string, concept: Submission, count: number, signal: AbortSignal) {
  const url = new URL('/history/' + id, origin);
  for (;;) {
    const data = z.record(z.string(), z.unknown()).parse(await readJson(url, signal));
    if (Object.keys(data).length === 0) {
      await delay(500, undefined, { signal });
      continue;
    }
    const { prompt, status, outputs } = history.parse(data[id]);
    if (Object.keys(data).length !== 1 || prompt[1] !== id || prompt[3].client_id !== client
      || !isDeepStrictEqual(prompt[2], concept.graph) || !isDeepStrictEqual(prompt[4], [concept.output])) {
      throw new ProviderError('interrupted', 'Uncorrelated workflow reply');
    }
    if (status.status_str === 'error') throw new ProviderError('failed', 'Workflow execution failed');
    if (!status.completed || status.status_str !== 'success') {
      throw new ProviderError('interrupted', 'Unconfirmed workflow completion');
    }
    const result = saved.safeParse(outputs[concept.output]);
    const filename = new RegExp('^scenaria_' + client + '_[0-9]{5,}_[.]png$');
    if (!result.success || Object.keys(outputs).length !== 1 || result.data.images.length !== count
      || result.data.images.some(image => !filename.test(image.filename))
      || new Set(result.data.images.map(image => image.filename)).size !== count) {
      throw new ProviderError('failed', 'Unexpected workflow output');
    }
    return result.data.images;
  }
}

/** Worker configuration only. Never accept a service address from an operation. */
export function createComfyProvider(endpoint: string, {
  timeoutMs, resolve, localRedesign = false, localConceptLayers = false,
}: { timeoutMs?: number; resolve?: LayerResolver; localRedesign?: boolean | 'control';
  localConceptLayers?: boolean } = {}) {
  const origin = new URL(endpoint);
  if (!['http:', 'https:'].includes(origin.protocol) || origin.username || origin.password
    || origin.pathname !== '/' || origin.search || origin.hash) throw new Error('Expected a ComfyUI origin');
  z.int().positive().max(900_000).optional().parse(timeoutMs);

  /** A workflow without its grant is treated as one that doesn't exist. */
  function granted<T extends ReturnType<typeof lookup> | ReturnType<typeof lookupConceptLayerStage>>(workflow: Workflow, entry: T) {
    return (entry?.localRedesign && !allowsLocalRedesign(workflow))
      || (entry?.conceptLayers && !localConceptLayers) ? undefined : entry;
  }

  function allowsLocalRedesign(workflow: Workflow) {
    return localRedesign === true
      || (localRedesign === 'control' && (workflow.id === 'flux-control' || workflow.id === outlineId));
  }

  async function dependencies(workflow: Workflow, cancellation?: AbortSignal): Promise<WorkflowDependencies> {
    cancellation?.throwIfAborted();
    const parsed = Workflow.safeParse(workflow);
    const entry = parsed.success && granted(parsed.data, lookupConceptLayerStage(parsed.data) ?? lookup(parsed.data));
    if (!entry) return { status: 'unknown_workflow', missingFiles: [] };
    const deadline = AbortSignal.timeout(Math.min(timeoutMs ?? 5000, 5000));
    const signal = cancellation ? AbortSignal.any([deadline, cancellation]) : deadline;
    const missingFiles = new Set<string>();
    let missingNode = false;
    const modelFiles = entry.localRedesign ?? entry.conceptLayers;
    async function catalog(path: string, limit?: number) {
      try {
        return await readJson(new URL(path, origin), signal, undefined, limit);
      } catch (error) {
        if (error instanceof ProviderError && error.kind === 'missing_dependency') return undefined;
        throw error;
      }
    }
    try {
      for (const name of entry.nodes) {
        // LoadImage includes all filenames. Bound it independently of job replies.
        const limit = name === 'LoadImage' ? 16 * 1024 * 1024 : jsonLimit;
        const data = await catalog('/object_info/' + name, limit);
        if (data === undefined) {
          missingNode = true;
          continue;
        }
        const nodes = z.record(z.string(), z.unknown()).parse(data);
        const info = nodeInfo.safeParse(nodes[name]);
        if (!info.success) {
          missingNode = true;
          continue;
        }
        const { required } = info.data.input;
        const supports = (key: string, value: string) => choices.safeParse(required[key]).data?.[0].includes(value);
        const checkFile = (key: string, file: string) => {
          if (!supports(key, file)) missingFiles.add(file);
        };
        if (name === 'CheckpointLoaderSimple') checkFile('ckpt_name', modelFiles?.checkpoints ?? entry.model);
        if (name === 'ControlNetLoader') {
          const net = modelFiles?.controlnet ?? ('controlNet' in entry ? entry.controlNet : undefined);
          if (net) checkFile('control_net_name', net);
          else missingNode = true;
        }
        if (name === 'UNETLoader') {
          checkFile('unet_name', entry.model);
          if (!supports('weight_dtype', 'default')) missingNode = true;
        }
        if (name === 'CLIPLoader' && entry.conceptLayers?.text_encoders) checkFile('clip_name', entry.conceptLayers.text_encoders);
        if (name === 'VAELoader' && entry.conceptLayers?.vae) checkFile('vae_name', entry.conceptLayers.vae);
        if (name === 'KSampler' && (!supports('sampler_name', entry.settings.sampler)
          || !supports('scheduler', entry.settings.scheduler))) missingNode = true;
        if (name === 'BiRefNetRMBG') {
          if (!supports('model', segmenter)) missingNode = true;
          // A menu option alone can trigger an unwanted model download.
          const files = z.array(z.string()).parse(await catalog('/models/rmbg') ?? [])
            .map(path => path.replaceAll('\\', '/'));
          for (const name of [segmenter + '.safetensors', 'birefnet.py', 'BiRefNet_config.py', 'config.json']) {
            const file = 'BiRefNet/' + name;
            if (!files.includes(file)) missingFiles.add(file);
          }
        }
      }
      const allModelFiles: [string, string][] = Object.entries(modelFiles ?? {});
      if ('controlNet' in entry && entry.controlNet) allModelFiles.push(['controlnet', entry.controlNet]);
      for (const [folder, file] of allModelFiles) {
        const files = z.array(z.string()).parse(await catalog('/models/' + folder) ?? []);
        if (!files.includes(file)) missingFiles.add(file);
      }
      return { status: missingNode || missingFiles.size ? 'missing_dependency' : 'ready', missingFiles: [...missingFiles] };
    } catch {
      cancellation?.throwIfAborted();
      return { status: 'offline', missingFiles: [] };
    }
  }

  async function probe(workflow: Workflow, cancellation?: AbortSignal) {
    return (await dependencies(workflow, cancellation)).status;
  }

  async function available(workflow: Workflow) {
    return await probe(workflow) === 'ready';
  }

  async function execute(client: string, concept: Submission, size: Dimensions, cancellation: AbortSignal,
    upload?: { image: string; bytes: Buffer }, report?: ReportOperationSteps, count = 1, stageTimeout?: number) {
    cancellation.throwIfAborted();
    const signal = AbortSignal.any([cancellation, AbortSignal.timeout(timeoutMs ?? stageTimeout ?? 300_000)]);
    let dispatched = false;
    let decoding = false;
    let observer: ReturnType<typeof observeSampler>;
    try {
      if (upload) {
        const body = new FormData();
        body.set('image', new Blob([new Uint8Array(upload.bytes)], { type: 'image/png' }), upload.image);
        const response = await fetch(new URL('/upload/image', origin), {
          method: 'POST', body, signal, redirect: 'error',
        });
        if (!response.ok) {
          await response.body?.cancel();
          const transient = response.status >= 500 || response.status === 408 || response.status === 429;
          throw new ProviderError(transient ? 'unavailable' : 'failed', 'Upload rejected before submission');
        }
        const reply: unknown = JSON.parse((await bounded(response, 'json')).toString('utf8'));
        z.object({ name: z.literal(upload.image), subfolder: z.literal(''), type: z.literal('input') }).parse(reply);
      }
      // A dropped acknowledgement may still mean work started. Never POST twice.
      signal.throwIfAborted();
      const sampler = report && Object.keys(concept.graph).find(node => concept.graph[node]?.class_type === 'KSampler');
      if (sampler && report) observer = observeSampler(origin, client, sampler, signal, report);
      dispatched = true;
      const reply = await readJson(new URL('/prompt', origin), signal, { client_id: client, prompt: concept.graph });
      const { prompt_id } = submission.parse(reply);
      observer?.acknowledge(prompt_id);
      const files = await waitForOutput(origin, prompt_id, client, concept, count, signal);
      observer?.close();
      const pictures = [];
      for (const file of files) {
        const view = new URL('/view', origin);
        view.search = new URLSearchParams(file).toString();
        const response = await fetch(view, { signal, redirect: 'manual' });
        const png = await bounded(response, 'png');
        decoding = true;
        const rgba = await decode(png, size);
        decoding = false;
        signal.throwIfAborted();
        pictures.push({ rgba, png });
      }
      return { first: pictures[0]!, remaining: pictures.slice(1) };
    } catch (error) {
      cancellation.throwIfAborted();
      if (signal.aborted && (dispatched || stageTimeout !== undefined)) throw new ProviderError('interrupted', 'Workflow request timed out');
      if (!dispatched) {
        if (error instanceof ProviderError && error.kind !== 'interrupted') throw error;
        const invalid = error instanceof SyntaxError || error instanceof z.ZodError || error instanceof ProviderError;
        throw new ProviderError(invalid ? 'failed' : 'unavailable', 'Upload failed before submission');
      }
      if (error instanceof ProviderError) throw error;
      if (decoding) throw new ProviderError('failed', 'Invalid workflow image');
      throw new ProviderError('interrupted', 'Lost or invalid ComfyUI reply');
    } finally {
      observer?.close();
    }
  }

  async function runWithProvenance(raw: unknown, signal: AbortSignal, report?: ReportOperationSteps, guide?: ConceptGuideSpec) {
    signal.throwIfAborted();
    const client = randomUUID();
    const prefix = 'scenaria_' + client;
    const concept = prepareConcept(raw, prefix);
    const { provenance } = concept;
    const { requestId, provider, model, workflow, dimensions } = provenance;
    const upload = workflow.id === 'flux-concept' && workflow.version === 'v2'
      ? { image: prefix + '.png', bytes: await conceptGuidePng(guide ?? conceptGuideSpec, dimensions) }
      : undefined;
    const { first: { rgba, png } } = await execute(client, concept, dimensions, signal, upload, report);
    const result = OperationResult.parse({ requestId, provider, model, workflow, dimensions, rgba, png, provenance });
    return { result, provenance, png };
  }

  async function runLayer(raw: unknown, signal: AbortSignal) {
    signal.throwIfAborted();
    const client = randomUUID();
    const job = await prepareLayer(raw, 'scenaria_' + client, resolve, signal,
      id => granted(id, lookupLayer(id))).catch(error => {
      signal.throwIfAborted();
      if (error instanceof ProviderError && error.kind !== 'interrupted') throw error;
      throw new ProviderError('failed', 'Cannot prepare layer source');
    });
    const status = await probe(job.workflow, signal);
    if (status !== 'ready') {
      signal.throwIfAborted();
      throw new ProviderError(status === 'missing_dependency' ? status : 'unavailable', 'Layer workflow dependencies unavailable');
    }
    const { first: { rgba, png } } = await execute(client, job, job.size, signal, job.upload);
    try {
      const layer = await job.finish(rgba);
      signal.throwIfAborted();
      const { provenance, variant } = layer;
      const evidence = {
        original: png, variant, operation: provenance.operation, processing: provenance.processing,
        seed: provenance.seed, settings: provenance.settings,
        ...('crop' in provenance ? {
          render: provenance.render, segmenter: provenance.segmenter, opening: provenance.opening,
          lighting: provenance.lighting, lightingClearance: provenance.lightingClearance,
        } : {}),
      };
      const result = OperationResult.safeParse({ ...layer.result, layer: evidence });
      if (!result.success) throw new ProviderError('failed', 'Invalid layer evidence');
      return { ...layer, result: result.data, png };
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof ProviderError && error.kind === 'failed') throw error;
      throw new ProviderError('failed', 'Cannot process layer output');
    }
  }

  async function runStage(input: OperationInput, operation: ConceptLayerOperation, signal: AbortSignal, report?: ReportOperationSteps) {
    const { requestId, workflow, seed } = input;
    const sourceSize = operation.dimensions;
    const { width, height } = sourceSize;
    const { prompt } = operation;
    if (seed === undefined || width > 2048 || height > 2048 || width * height > 1_572_864 || prompt.length > 8192
      || (operation.kind !== 'splitImage' && (width % 16 || height % 16))) {
      throw new ProviderError('failed', 'Unsupported concept layer inputs');
    }
    selectLayerWorkflow(operation.kind, workflow);
    const stage = granted(workflow, lookupConceptLayerStage(workflow));
    if (stage?.kind !== operation.kind) throw new ProviderError('unavailable', 'Recorded layer workflow unavailable');
    const { status, missingFiles } = await dependencies(workflow, signal);
    if (status !== 'ready') {
      if (status !== 'missing_dependency') throw new ProviderError('unavailable', 'Layer workflow dependencies unavailable');
      throw new ProviderError(status, missingFiles.length ? 'Missing model files: ' + missingFiles.join(', ') : 'Layer workflow nodes unavailable');
    }
    const { source } = await readLayerSource(operation, resolve, signal);
    const dimensions = stage.size ?? sourceSize;
    const image = sharp(source, { raw: { ...sourceSize, channels: 4 } });
    if (stage.size) image.removeAlpha().resize({ ...stage.size, fit: 'fill', kernel: 'lanczos3' });
    const bytes = await image.png().toBuffer();
    const client = randomUUID();
    const prefix = 'scenaria_' + client;
    const graph = stage.graph({ seed, dimensions, prompt }, prefix);
    const { first, remaining } = await execute(client, { graph, output: '8' }, dimensions, signal,
      { image: prefix + '.png', bytes }, report, stage.pictures, stage.timeoutMs);
    return OperationResult.parse({ requestId, workflow, provider: 'comfyui', model: stage.model, dimensions, rgba: first.rgba,
      layer: { operation, original: first.png, seed, settings: stage.settings, processing: workflow.id + '-' + workflow.version,
        ...(remaining.length && { additionalPictures: remaining }) } });
  }

  const run: ImageOperations['run'] = async (input, signal, report) => {
    const parsed = OperationInput.safeParse(input);
    if (!parsed.success) throw new ProviderError('failed', 'Invalid operation');
    const { operation } = parsed.data;
    if (operation.kind === 'concept') return (await runWithProvenance(parsed.data, signal, report)).result;
    if (isConceptLayerOperation(operation)) return runStage(parsed.data, operation, signal, report);
    return (await runLayer(parsed.data, signal)).result;
  };
  return { probe, dependencies, available, run, runWithProvenance, runLayer };
}
