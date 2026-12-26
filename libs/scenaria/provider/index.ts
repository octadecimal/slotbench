import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import sharp from 'sharp';
import { z } from 'zod';
import { OperationInput, OperationResult, Workflow, type Dimensions, type ImageOperations, type ProbeResult, type ReportOperationSteps } from '../contracts/index.ts';
import { prepareLayer, type LayerResolver } from './layers.ts';
import { observeSampler } from './progress.ts';
import { lookup, lookupLayer, outlineId, prepareConcept, ProviderError, segmenter } from './workflows.ts';

export { ReelAreaRefused } from './layers.ts';
export { chooseKeyColor, findReelArea, keyColors, reelAreaLimits,
  type KeyColor, type ReelArea, type ReelAreaRefusal } from './reel-area.ts';
export { ConceptProvenance, ProviderError, selectConceptWorkflow, selectLayerWorkflow, selectRepairWorkflow } from './workflows.ts';

const jsonLimit = 512 * 1024;
const pngLimit = 8 * 1024 * 1024;
const submission = z.object({ prompt_id: z.uuid() });
const history = z.object({
  prompt: z.tuple([z.number(), z.uuid(), z.unknown(), z.object({ client_id: z.string() }), z.array(z.string())]),
  status: z.object({ completed: z.boolean(), status_str: z.string() }),
  outputs: z.record(z.string(), z.unknown()),
});
const saved = z.object({
  images: z.tuple([z.object({ type: z.literal('output'), subfolder: z.literal(''), filename: z.string() })]),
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

async function waitForOutput(origin: URL, id: string, client: string, concept: Submission, signal: AbortSignal) {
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
    if (!result.success || Object.keys(outputs).length !== 1
      || !new RegExp('^scenaria_' + client + '_[0-9]{5,}_[.]png$').test(result.data.images[0].filename)) {
      throw new ProviderError('failed', 'Unexpected workflow output');
    }
    return result.data.images[0];
  }
}

/** Worker configuration only. Never accept a service address from an operation. */
export function createComfyProvider(endpoint: string, {
  timeoutMs = 300_000, resolve, localRedesign = false, localConceptLayers = false,
}: { timeoutMs?: number; resolve?: LayerResolver; localRedesign?: boolean | 'control';
  localConceptLayers?: boolean } = {}) {
  const origin = new URL(endpoint);
  if (!['http:', 'https:'].includes(origin.protocol) || origin.username || origin.password
    || origin.pathname !== '/' || origin.search || origin.hash) throw new Error('Expected a ComfyUI origin');
  z.int().positive().max(900_000).parse(timeoutMs);

  /** A workflow without its grant is treated as one that doesn't exist. */
  function granted<T extends ReturnType<typeof lookup>>(workflow: Workflow, entry: T) {
    return (entry?.localRedesign && !allowsLocalRedesign(workflow))
      || (entry?.conceptLayers && !localConceptLayers) ? undefined : entry;
  }

  function allowsLocalRedesign(workflow: Workflow) {
    return localRedesign === true
      || (localRedesign === 'control' && (workflow.id === 'flux-control' || workflow.id === outlineId));
  }

  async function probe(workflow: Workflow, cancellation?: AbortSignal): Promise<ProbeResult> {
    cancellation?.throwIfAborted();
    const parsed = Workflow.safeParse(workflow);
    const entry = parsed.success && granted(parsed.data, lookup(parsed.data));
    if (!entry) return 'unknown_workflow';
    const deadline = AbortSignal.timeout(Math.min(timeoutMs, 5000));
    const signal = cancellation ? AbortSignal.any([deadline, cancellation]) : deadline;
    try {
      for (const name of entry.nodes) {
        // LoadImage includes all filenames. Bound it independently of job replies.
        const limit = name === 'LoadImage' ? 16 * 1024 * 1024 : jsonLimit;
        const data = await readJson(new URL('/object_info/' + name, origin), signal, undefined, limit);
        const nodes = z.record(z.string(), z.unknown()).parse(data);
        const info = nodeInfo.safeParse(nodes[name]);
        if (!info.success) return 'missing_dependency';
        const { required } = info.data.input;
        const supports = (key: string, value: string) => choices.safeParse(required[key]).data?.[0].includes(value);
        const files = entry.localRedesign ?? entry.conceptLayers;
        if (name === 'CheckpointLoaderSimple' && !supports('ckpt_name', files?.checkpoints ?? entry.model)) {
          return 'missing_dependency';
        }
        const controlnet = entry.localRedesign?.controlnet;
        if (name === 'ControlNetLoader' && (!controlnet || !supports('control_net_name', controlnet))) {
          return 'missing_dependency';
        }
        if (name === 'UNETLoader' && (!supports('unet_name', entry.model) || !supports('weight_dtype', 'default'))) {
          return 'missing_dependency';
        }
        if (name === 'KSampler' && (!supports('sampler_name', entry.settings.sampler)
          || !supports('scheduler', entry.settings.scheduler))) return 'missing_dependency';
        if (name === 'BiRefNetRMBG') {
          if (!supports('model', segmenter)) return 'missing_dependency';
          // A menu option alone can trigger an unwanted model download.
          const files = z.array(z.string()).parse(await readJson(new URL('/models/rmbg', origin), signal))
            .map(path => path.replaceAll('\\', '/'));
          if (![segmenter + '.safetensors', 'birefnet.py', 'BiRefNet_config.py', 'config.json']
            .every(file => files.includes('BiRefNet/' + file))) return 'missing_dependency';
        }
      }
      for (const [folder, file] of Object.entries(entry.localRedesign ?? entry.conceptLayers ?? {})) {
        const files = z.array(z.string()).parse(await readJson(new URL('/models/' + folder, origin), signal));
        if (!files.includes(file)) return 'missing_dependency';
      }
      return 'ready';
    } catch (error) {
      cancellation?.throwIfAborted();
      if (error instanceof ProviderError && error.kind === 'missing_dependency') return 'missing_dependency';
      return 'offline';
    }
  }

  async function available(workflow: Workflow) {
    return await probe(workflow) === 'ready';
  }

  async function execute(client: string, concept: Submission, size: Dimensions, cancellation: AbortSignal,
    upload?: { image: string; bytes: Buffer }, report?: ReportOperationSteps) {
    cancellation.throwIfAborted();
    const signal = AbortSignal.any([cancellation, AbortSignal.timeout(timeoutMs)]);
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
        const reply = JSON.parse((await bounded(response, 'json')).toString('utf8'));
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
      const file = await waitForOutput(origin, prompt_id, client, concept, signal);
      observer?.close();
      const view = new URL('/view', origin);
      view.search = new URLSearchParams(file).toString();
      const response = await fetch(view, { signal, redirect: 'manual' });
      const png = await bounded(response, 'png');
      decoding = true;
      const rgba = await decode(png, size);
      signal.throwIfAborted();
      return { rgba, png };
    } catch (error) {
      cancellation.throwIfAborted();
      if (!dispatched) {
        if (error instanceof ProviderError && error.kind !== 'interrupted') throw error;
        const invalid = error instanceof SyntaxError || error instanceof z.ZodError || error instanceof ProviderError;
        throw new ProviderError(invalid ? 'failed' : 'unavailable', 'Upload failed before submission');
      }
      if (signal.aborted) throw new ProviderError('interrupted', 'Workflow request timed out');
      if (error instanceof ProviderError) throw error;
      if (decoding) throw new ProviderError('failed', 'Invalid workflow image');
      throw new ProviderError('interrupted', 'Lost or invalid ComfyUI reply');
    } finally {
      observer?.close();
    }
  }

  async function runWithProvenance(raw: unknown, signal: AbortSignal, report?: ReportOperationSteps) {
    signal.throwIfAborted();
    const client = randomUUID();
    const concept = prepareConcept(raw, 'scenaria_' + client);
    const { provenance } = concept;
    const { requestId, provider, model, workflow, dimensions } = provenance;
    const { rgba, png } = await execute(client, concept, dimensions, signal, undefined, report);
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
    const { rgba, png } = await execute(client, job, job.size, signal, job.upload);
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

  const run: ImageOperations['run'] = async (input, signal, report) => {
    const parsed = OperationInput.safeParse(input);
    if (!parsed.success) throw new ProviderError('failed', 'Invalid operation');
    return parsed.data.operation.kind === 'concept'
      ? (await runWithProvenance(parsed.data, signal, report)).result
      : (await runLayer(parsed.data, signal)).result;
  };
  return { probe, available, run, runWithProvenance, runLayer };
}
