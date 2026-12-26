// Compare ways to change a prop's shape. Trial code: the app never imports it.
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import sharp from 'sharp';
import { z } from 'zod';
import { Dimensions, Region } from '../../../libs/scenaria/contracts/index.ts';
import { prepareLayer } from '../../../libs/scenaria/provider/layers.ts';
import { lookupLayer, selectLayerWorkflow, type Graph } from '../../../libs/scenaria/provider/workflows.ts';
import { propPivot } from '../../../libs/scenaria/scene/index.ts';
import { regions } from '../tests/shape-scoring.ts';

export const Method = z.enum(['variant', 'fresh', 'outline']);
export type Method = z.infer<typeof Method>;

type Shape = {
  method: Method; prompt: string; seed: number; denoise?: number | undefined;
  region: Region; dimensions: Dimensions; source: Uint8Array; mask: Uint8Array;
};

/** Let the altered picture supply the starting colors as well as the edges. */
export function startFromPicture(graph: Graph, denoise: number): Graph {
  const next = structuredClone(graph);
  const sampler = next['6'];
  if (sampler?.class_type !== 'KSampler' || next['9']?.class_type !== 'LoadImage' || next['14']?.class_type !== 'Canny') {
    throw new Error('Expected the Structure Control graph');
  }
  next['5'] = { class_type: 'VAEEncode', inputs: { pixels: ['9', 0], vae: ['1', 2] } };
  sampler.inputs.denoise = denoise;
  return next;
}

// Each method keeps its app preparation and cutout. Only the redrawn outline
// changes the graph, and its source and mask are the altered picture's.
export async function prepareShape(input: Shape, prefix: string) {
  const { method, prompt, seed, region, dimensions, source, mask } = input;
  const id = { variant: 'flux-variant', fresh: 'flux-artwork', outline: 'flux-control' }[method];
  const workflow = selectLayerWorkflow('regenerate', { id, version: 'v1' }, 'latest');
  const job = await prepareLayer({
    requestId: prefix, workflow, seed,
    operation: { kind: 'regenerate', sourceId: 'picture', dimensions, region, prompt },
  }, prefix, async () => ({ source, prior: { maskId: 'mask', sourceId: 'picture', region, alpha: mask } }),
  new AbortController().signal);
  if (method !== 'outline') return job;
  const denoise = input.denoise ?? lookupLayer(selectLayerWorkflow('regenerate'))!.settings.denoise;
  return { ...job, graph: startFromPicture(job.graph, denoise),
    // Record the denoise that ran, not Structure Control's own.
    async finish(decoded: Uint8Array) {
      const done = await job.finish(decoded);
      return { ...done, provenance: { ...done.provenance, settings: { ...done.provenance.settings, denoise } } };
    } };
}

// A redesign stays at the original contact point. A fresh design has no shared
// registration, so its main object also takes the original prop's height.
export function placeShape(method: Method, size: Dimensions, rgba: Uint8Array, originalHeight: number) {
  const parts = regions({ ...size, alpha: rgba.filter((_, i) => i % 4 === 3) }, true);
  if (!parts.length) throw new Error('The cutout has no solid object');
  const { top, bottom } = parts.reduce((main, part) => part.area > main.area ? part : main);
  return { pivot: propPivot(size, rgba), scale: method === 'fresh' ? originalHeight / (bottom - top) : 1 };
}

const Fixed = z.strictObject({
  dimensions: Dimensions,
  runs: z.array(z.strictObject({
    name: z.string().regex(/^[a-z0-9-]+$/), method: Method, prompt: z.string().min(1), seed: z.int().nonnegative(),
    denoise: z.number().positive().max(1).optional(),
    region: Region, source: z.string(), mask: z.string(), originalHeight: z.int().positive(),
  })),
});

async function render(origin: string, job: Awaited<ReturnType<typeof prepareShape>>, client: string) {
  const signal = AbortSignal.timeout(900_000);
  const call = async (path: string, init?: RequestInit) => {
    const response = await fetch(new URL(path, origin), { ...init, signal, redirect: 'error' });
    if (!response.ok) throw new Error(`ComfyUI ${path}: ${response.status} ${await response.text()}`);
    return response;
  };
  if (job.upload) {
    const body = new FormData();
    body.set('image', new Blob([new Uint8Array(job.upload.bytes)], { type: 'image/png' }), job.upload.image);
    await call('/upload/image', { method: 'POST', body });
  }
  const queued = await call('/prompt', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_id: client, prompt: job.graph }) });
  const { prompt_id: id } = z.object({ prompt_id: z.uuid() }).parse(await queued.json());
  const History = z.record(z.string(), z.object({
    status: z.object({ status_str: z.string() }),
    outputs: z.record(z.string(), z.object({ images: z.array(z.record(z.string(), z.string())) })),
  }));
  for (;;) {
    const entry = History.parse(await (await call('/history/' + id)).json())[id];
    if (!entry) {
      await delay(500, undefined, { signal });
      continue;
    }
    const image = entry.outputs[job.output]?.images[0];
    if (entry.status.status_str !== 'success' || !image) throw new Error('ComfyUI could not finish ' + client);
    return Buffer.from(await (await call('/view?' + new URLSearchParams(image))).arrayBuffer());
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    comfy: { type: 'string' }, inputs: { type: 'string' }, out: { type: 'string' }, runs: { type: 'string' },
  } });
  const { comfy, inputs, out, runs } = values;
  if (!comfy || !/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(comfy) || !inputs || !out || !runs) {
    throw new Error('Supply --comfy http://127.0.0.1:PORT, --inputs FILE, --out DIRECTORY and --runs NAME,NAME.');
  }
  const bytes = await readFile(inputs);
  const { dimensions, runs: fixed } = Fixed.parse(JSON.parse(bytes.toString('utf8')));
  const inputsHash = createHash('sha256').update(bytes).digest('hex');
  await mkdir(out, { recursive: true });
  for (const name of runs.split(',')) {
    const run = fixed.find(value => value.name === name);
    if (!run) throw new Error('Unknown run ' + name);
    const picture = (file: string) => sharp(resolve(dirname(inputs), file));
    const source = await picture(run.source).toColourspace('srgb').ensureAlpha().raw().toBuffer();
    const mask = await picture(run.mask).greyscale().raw().toBuffer();
    const client = 'scenaria_shapes_' + name;
    const job = await prepareShape({ ...run, dimensions, source, mask }, client);
    const started = new Date();
    const png = await render(comfy, job, client);
    const seconds = (Date.now() - started.getTime()) / 1000;
    await writeFile(join(out, name + '-native.png'), png);
    const record = { name, method: run.method, workflow: job.workflow, seed: run.seed, size: job.size,
      region: run.region, inputsHash, started: started.toISOString(), seconds, graph: job.graph };
    // A rejected cutout is a result. Keep its painting and say why it failed.
    let outcome: object;
    try {
      const { result, variant, provenance } = await job.finish(await sharp(png).ensureAlpha().raw().toBuffer());
      const size = result.dimensions;
      const save = (suffix: string, pixels: Uint8Array) => sharp(pixels, { raw: { ...size, channels: 4 } })
        .png().toFile(join(out, name + suffix));
      await save('-cutout.png', result.rgba);
      await save('-shadow.png', variant!.effects!.shadow);
      await save('-glow.png', variant!.effects!.glow);
      outcome = { ...placeShape(run.method, size, result.rgba, run.originalHeight), settings: provenance.settings };
    } catch (error) {
      outcome = { rejected: error instanceof Error ? error.message : String(error) };
    }
    await writeFile(join(out, name + '.json'), JSON.stringify({ ...record, ...outcome }, null, 2));
    console.log(name, seconds.toFixed(1) + ' s', 'rejected' in outcome ? outcome.rejected : 'finished');
  }
}

if (import.meta.main) await main();
