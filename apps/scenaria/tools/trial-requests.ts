// Compare ways to request a layer painting. Trial code: the app never imports it.
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import sharp from 'sharp';
import { z } from 'zod';
import { frameDirection, propDirection } from '../worker/directions.ts';
import { Dimensions, Region } from '../../../libs/scenaria/contracts/index.ts';
import { renderSize } from '../../../libs/scenaria/provider/design.ts';
import { registerFrame } from '../../../libs/scenaria/provider/frame-registration.ts';
import { lighting, punch } from '../../../libs/scenaria/provider/masks.ts';
import { validatePropSilhouette } from '../../../libs/scenaria/provider/prop-silhouette.ts';
import { restorePropSupport } from '../../../libs/scenaria/provider/prop-support.ts';
import { lookupLayer, selectLayerWorkflow, type Graph } from '../../../libs/scenaria/provider/workflows.ts';

export const Arm = z.enum(['today', 'style', 'room', 'kontext']);
export type Arm = z.infer<typeof Arm>;
const Rail = z.enum(['top', 'right', 'bottom', 'left']);
type Rail = z.infer<typeof Rail>;

/** The long side each arm paints at. Fitting brings every frame back to its approved region. */
export const longSides: Readonly<Record<Arm, number>> = Object.freeze({ today: 768, style: 768, room: 960, kontext: 1024 });

const lead = 'Paint one isolated, straight-on';
const placement = /In a \d+ by \d+ crop, place the opening \d+ pixels from the left and \d+ from the top\. Fit the rail thicknesses to the approved margins of \d+ top, \d+ right, \d+ bottom and \d+ left pixels\. /;

function list(words: string[]) {
  return words.length < 2 ? words.join('') : words.slice(0, -1).join(', ') + ' and ' + words.at(-1);
}

/**
 * The four frame requests. Each written arm adds one thing to the one before:
 * the concept's style, then room around the frame. Kontext describes what to
 * keep of the concept's own crop, and which rails that crop lacks.
 */
export function frameRequests(name: string, region: Region, opening: Region, artDirection: string, lacks: Rail[] = []) {
  const today = frameDirection(name, region, opening, artDirection);
  // Props already read the concept's style. Ask for a prop of the same name and keep only that reading.
  const medium = /^(.*?[Gg]ame asset illustration) of /s.exec(propDirection({ name, region }, artDirection, true))?.[1];
  if (!today.startsWith(lead) || !placement.test(today) || !medium) throw new Error('The app\'s frame or prop request has changed');
  const style = medium + ' of one isolated, straight-on' + today.slice(lead.length);
  const left = opening.x - region.x, top = opening.y - region.y;
  const right = region.width - left - opening.width, bottom = region.height - top - opening.height;
  const room = style.replace(placement, `On a frame ${region.width} wide and ${region.height} tall, make the rails ${top} thick at the top, `
    + `${right} on the right, ${bottom} at the bottom and ${left} on the left. `
    + 'Center the frame with clear empty backdrop between it and every edge of the image, about a tenth of the image on each side. ');
  const label = /[\p{L}\p{N}]/u.test(name) && !/^(reel )?frame$/i.test(name.trim())
    ? name.trim().replace(/[.!?]+$/, '').replace(/^(?:an?|the) /i, '').replace(/^\p{Lu}(?=\p{Ll})/u, first => first.toLowerCase())
    : 'frame';
  const kontext = `Replace everything around the ${label} with a plain flat light gray background, also inside its opening. `
    + `Keep the ${label} exactly as it is, with the same colors, shading and painted style.`
    + (lacks.length ? ` Add ${lacks.length > 1 ? `matching ${list(lacks)} rails` : `a matching ${lacks[0]} rail`} so the frame has four complete rails.` : '');
  return { today, style, room, kontext };
}

const Run = z.strictObject({
  name: z.string().regex(/^[a-z0-9-]+$/),
  kind: z.enum(['frame', 'prop']),
  workflow: z.enum(['flux-artwork', 'flux-kontext']),
  prompt: z.string().min(1).max(8192),
  seed: z.int().nonnegative(),
  /** Long side of the painting in pixels. */
  longSide: z.int().min(256).max(1536),
  region: Region,
  opening: Region.optional(),
  /** The part of the source picture that Kontext sees. Defaults to the region. */
  reference: Region.optional(),
});
export type Run = z.infer<typeof Run>;

type Layer = Run & { source?: { dimensions: Dimensions; rgba: Uint8Array } | undefined };

// Build the app's own graph at this run's size, then fit and cut the painting
// with the app's own functions. `flux-artwork` as the app prepares it uploads no
// picture and always paints at 768 px, so neither can go through `prepareLayer`.
export async function prepareRequest(input: Layer, prefix: string) {
  const { kind, prompt, seed, longSide, region, opening, source } = input;
  if ((kind === 'frame') !== !!opening) throw new Error('A frame needs an opening and a prop has none');
  // A prop is scaled straight to its region, so a view of another shape would squeeze it.
  if (kind === 'prop' && input.reference) throw new Error('A prop is painted from its own region');
  const workflow = selectLayerWorkflow('regenerate', { id: input.workflow, version: 'v1' }, 'latest');
  const entry = lookupLayer(workflow)!;
  const output = { width: region.width, height: region.height };
  const seen = input.reference ?? region;
  const size = renderSize(seen, longSide);
  let upload: { image: string; bytes: Buffer } | undefined;
  if (workflow.id === 'flux-kontext') {
    if (!source) throw new Error('Kontext needs the source picture');
    // The plain crop, without the mask and backdrop a prop redesign composites.
    const bytes = await sharp(source.rgba, { raw: { ...source.dimensions, channels: 4 } })
      .extract({ left: seen.x, top: seen.y, width: seen.width, height: seen.height })
      .resize({ ...size, fit: 'fill' }).png().toBuffer();
    upload = { image: prefix + '.png', bytes };
  } else if (input.reference) throw new Error('Only Kontext sees the source picture');
  const { model, settings } = entry;
  const graph: Graph = entry.graph({ seed, dimensions: size, model, settings, prompt }, prefix);
  return {
    workflow, graph, output: '8', size, upload,
    /** Takes the painting with the segmenter's coverage as its alpha. Throws when the app would reject it. */
    async finish(decoded: Uint8Array) {
      const coverage = decoded.filter((_, i) => i % 4 === 3);
      if (!opening) validatePropSilhouette(coverage, size);
      const registered = opening ? registerFrame(decoded, coverage, size, region, opening) : undefined;
      for (let i = 3; i < decoded.length; i += 4) decoded[i] = 255;
      const unmasked = registered?.unmasked ?? new Uint8Array(await sharp(decoded, { raw: { ...size, channels: 4 } })
        .resize({ ...output, fit: 'fill' }).raw().toBuffer());
      const alpha = registered?.alpha ?? new Uint8Array(await sharp(coverage, { raw: { ...size, channels: 1 } })
        .resize({ ...output, fit: 'fill' }).greyscale().raw().toBuffer());
      if (opening) punch(alpha, region, opening);
      else restorePropSupport(alpha, unmasked, output);
      const rgba = new Uint8Array(unmasked);
      for (let i = 0; i < alpha.length; i++) rgba[i * 4 + 3] = alpha[i]!;
      return {
        dimensions: output, rgba, effects: opening ? undefined : await lighting(alpha, output),
        // Where each output column and row sits on the painting, for marks traced there.
        fit: registered && { columns: Array.from(registered.columns), rows: Array.from(registered.rows) },
      };
    },
  };
}

const History = z.record(z.string(), z.object({
  status: z.object({ status_str: z.string(), messages: z.array(z.tuple([z.string(), z.record(z.string(), z.unknown())])).optional() }),
  outputs: z.record(z.string(), z.object({ images: z.array(z.record(z.string(), z.string())) })),
}));

/** Queues one prepared job and returns its first saved picture, all of them, and the seconds ComfyUI spent on it. */
export async function render(origin: string, job: Pick<Awaited<ReturnType<typeof prepareRequest>>, 'graph' | 'output' | 'upload'>, client: string) {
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
  for (;;) {
    const entry = History.parse(await (await call('/history/' + id)).json())[id];
    if (!entry) {
      await delay(500, undefined, { signal });
      continue;
    }
    const images = entry.outputs[job.output]?.images;
    if (entry.status.status_str !== 'success' || !images?.length) throw new Error('ComfyUI could not finish ' + client);
    // Waiting in the queue behind other work is not painting time.
    const at = (event: string) => entry.status.messages?.find(([name]) => name === event)?.[1].timestamp;
    const start = at('execution_start'), end = at('execution_success');
    const seconds = typeof start === 'number' && typeof end === 'number' ? (end - start) / 1000 : undefined;
    const pngs = await Promise.all(images.map(async image =>
      Buffer.from(await (await call('/view?' + new URLSearchParams(image))).arrayBuffer())));
    return { png: pngs[0]!, pngs, seconds };
  }
}

const Fixed = z.strictObject({
  /** The concept picture every region refers to, beside the inputs file. */
  source: z.string(),
  runs: z.array(Run),
});

async function main() {
  const { values } = parseArgs({ options: {
    comfy: { type: 'string' }, inputs: { type: 'string' }, out: { type: 'string' }, runs: { type: 'string' },
  } });
  const { comfy, inputs, out, runs } = values;
  if (!comfy || !/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(comfy) || !inputs || !out || !runs) {
    throw new Error('Supply --comfy http://127.0.0.1:PORT, --inputs FILE, --out DIRECTORY and --runs NAME,NAME.');
  }
  const bytes = await readFile(inputs);
  const fixed = Fixed.parse(JSON.parse(bytes.toString('utf8')));
  const inputsHash = createHash('sha256').update(bytes).digest('hex');
  const picture = await sharp(resolve(dirname(inputs), fixed.source)).toColourspace('srgb').ensureAlpha()
    .raw().toBuffer({ resolveWithObject: true });
  const source = { dimensions: { width: picture.info.width, height: picture.info.height }, rgba: new Uint8Array(picture.data) };
  await mkdir(out, { recursive: true });
  for (const name of runs.split(',')) {
    const run = fixed.runs.find(value => value.name === name);
    if (!run) throw new Error('Unknown run ' + name);
    const client = 'scenaria_requests_' + name;
    const job = await prepareRequest({ ...run, source }, client);
    const started = new Date();
    // One painting for each run, never a second try: the file must not exist yet.
    const { png, seconds } = await render(comfy, job, client);
    await writeFile(join(out, name + '-native.png'), png, { flag: 'wx' });
    const record = { name, kind: run.kind, workflow: job.workflow, seed: run.seed, size: job.size, region: run.region,
      opening: run.opening, reference: run.reference, prompt: run.prompt, inputsHash, started: started.toISOString(),
      seconds, waited: (Date.now() - started.getTime()) / 1000, graph: job.graph };
    // A rejected painting is a result. Keep it and say why it failed.
    let outcome: object;
    try {
      const { dimensions, rgba, effects, fit } = await job.finish(new Uint8Array(await sharp(png).ensureAlpha().raw().toBuffer()));
      const save = (suffix: string, pixels: Uint8Array) => sharp(pixels, { raw: { ...dimensions, channels: 4 } })
        .png().toFile(join(out, name + suffix));
      await save('-cutout.png', rgba);
      if (effects) {
        await save('-shadow.png', effects.shadow);
        await save('-glow.png', effects.glow);
      }
      outcome = { accepted: true, fit };
    } catch (error) {
      outcome = { rejected: error instanceof Error ? error.message : String(error) };
    }
    await writeFile(join(out, name + '.json'), JSON.stringify({ ...record, ...outcome }, null, 2));
    console.log(name, (seconds ?? NaN).toFixed(1) + ' s', 'rejected' in outcome ? outcome.rejected : 'accepted');
  }
}

if (import.meta.main) await main();
