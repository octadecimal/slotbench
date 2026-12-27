// Runs a fixed list of jobs on the local ComfyUI and keeps what each one was given and gave back. It never judges
// a result. Trial code: the app never imports it.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import sharp from 'sharp';
import { z } from 'zod';
import type { Dimensions } from '../../../libs/scenaria/contracts/index.ts';
import type { Graph } from '../../../libs/scenaria/provider/workflows.ts';
import { JobFailed, Unfinished, type RunJob } from './trial-layers.ts';

export const sha256 = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex');
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

// ---------------------------------------------------------------- jobs

export type Shown = { label: string; size: Dimensions; /** RGBA, or one channel for a mask. */ pixels: Uint8Array };
export type Outcome<T> = {
  /** What later jobs start from. */
  made: T;
  pictures: Shown[];
  /** Null where it can't be measured. */
  numbers: Record<string, number | null>;
  notes: string[];
};
/** Stored beside every picture. `version` says which models or which words made it. */
export type Identity = { role: string; version: string; game: string; seed: number };
/** The job can't be done because of what an earlier step gave. */
export class Skipped extends Error {}

/** Asks the models under a name for each request, and uses what the jobs it needs made. */
type Make<T> = (ask: RunJob, given: <U>(job: Job<U>) => Promise<U>) => Promise<Outcome<T>>;

export class Job<T = unknown> {
  readonly id: string;
  readonly identity: Identity;
  readonly needs: readonly Job[];
  readonly #make: Make<T>;
  #made: Promise<T> | undefined;

  constructor(identity: Identity, needs: readonly Job[], make: Make<T>) {
    const { version, role, game, seed } = identity;
    this.id = [version, role, game, seed].join('/');
    if (!/^(?:[a-z0-9-]+\/){3}\d+$/.test(this.id)) throw new Error('Unusable job name ' + this.id);
    this.identity = identity;
    this.needs = needs;
    this.#make = make;
  }

  async run(askFor: (job: Job) => RunJob) {
    const outcome = await this.#make(askFor(this), job => job.value(askFor));
    this.#made = Promise.resolve(outcome.made);
    return outcome;
  }

  /** What the job made, worked out again from its saved pictures when it was finished in an earlier run. */
  value(askFor: (job: Job) => RunJob): Promise<T> {
    return this.#made ??= this.run(askFor).then(({ made }) => made);
  }
}

export type JobList = {
  name: string;
  title: string;
  /** How people judge the results, shown on the page before the first job. */
  criteria: string;
  /** Identifies everything the list was built from, so two lists never share a folder. */
  inputs: string;
  games: { name: string; about: string; concept?: Uint8Array }[];
  /** One graph of each kind that the list sends, to check for its models before anything is queued. */
  probes: { label: string; graph: Graph }[];
  /** In the order they run. */
  jobs: Job[];
};

// ---------------------------------------------------------------- ComfyUI

async function call(origin: string, path: string, init?: RequestInit) {
  const response = await fetch(new URL(path, origin), { ...init, redirect: 'error', signal: AbortSignal.timeout(60_000) })
    .catch((error: unknown) => { throw new Unfinished(`ComfyUI didn't answer ${path}: ${message(error)}`, { cause: error }); });
  // Its answer to a workflow that it can't run. Any other refusal says nothing about the models.
  if (response.status === 400 && path === '/prompt') throw new JobFailed('ComfyUI refused the workflow: ' + (await response.text()).slice(0, 2000));
  if (!response.ok) throw new Unfinished(`ComfyUI ${path}: ${response.status}`);
  return response;
}
const read = async <T>(schema: z.ZodType<T>, origin: string, path: string, init?: RequestInit) => {
  const { data, error } = schema.safeParse(await (await call(origin, path, init)).json());
  if (error) throw new Unfinished(`ComfyUI ${path} gave an unknown answer`, { cause: error });
  return data;
};

const Input = z.record(z.string(), z.tuple([z.unknown()]).rest(z.unknown())).optional();
const Nodes = z.record(z.string(), z.object({ input: z.object({ required: Input, optional: Input }), output: z.array(z.unknown()) }));
const Stats = z.object({ devices: z.array(z.object({ vram_total: z.number(), vram_free: z.number() })) });
const Combo = z.object({ options: z.array(z.unknown()) });

/** Reads what this ComfyUI has, and starts nothing. `missing` holds model files and `faults` anything else a graph can't run with. */
export async function check({ probes }: Pick<JobList, 'probes'>, origin: string) {
  const nodes = await read(Nodes, origin, '/object_info');
  await read(Stats, origin, '/system_stats');
  const found = new Set<string>(), missing = new Set<string>(), faults = new Set<string>();
  for (const { label, graph } of probes) for (const { class_type: type, inputs } of Object.values(graph)) {
    const node = nodes[type], known = { ...node?.input.required, ...node?.input.optional };
    if (!node) faults.add(`${label}: no node ${type}`);
    else for (const name of Object.keys(node.input.required ?? {})) if (!(name in inputs)) faults.add(`${label}: ${type} needs ${name}`);
    if (node) for (const [name, value] of Object.entries(inputs)) {
      const [kind, more] = known[name] ?? [];
      const choices = Array.isArray(kind) ? kind : Combo.safeParse(more).data?.options;
      if (Array.isArray(value)) {
        const from = nodes[graph[String(value[0])]?.class_type ?? ''];
        if (from && from.output[Number(value[1])] !== kind) faults.add(`${label}: ${type} takes no such ${name}`);
      } else if (typeof value === 'string' && /\.(safetensors|pth|ckpt)$/.test(value)) (choices?.includes(value) ? found : missing).add(value);
      // The list of LoadImage holds the pictures uploaded so far.
      else if (!known[name] || (choices && type !== 'LoadImage' && !choices.includes(value))) faults.add(`${label}: ${type} doesn't know ${name} ${String(value)}`);
    }
  }
  return { found: [...found], missing: [...missing], faults: [...faults] };
}

const History = z.record(z.string(), z.object({
  status: z.object({ status_str: z.string(), messages: z.array(z.tuple([z.string(), z.record(z.string(), z.unknown())])).default([]) }),
  outputs: z.record(z.string(), z.object({ images: z.array(z.record(z.string(), z.string())).default([]) })),
}));
const Queue = z.object({ queue_running: z.array(z.array(z.unknown())), queue_pending: z.array(z.array(z.unknown())) });
const Pending = z.object({ id: z.uuid(), request: z.string() });
export type Prepared = Awaited<ReturnType<Parameters<RunJob>[1]>>;

/** Queues one request and waits for its pictures. `file` remembers the request, so that a run cut off here waits for it and never paints it twice. */
async function paint(origin: string, { graph, output, upload }: Prepared, request: string, file: string, poll: number) {
  // In this order, because a finished request leaves the queue and enters the history at once.
  const look = async (id: string) => {
    const queue = await read(Queue, origin, '/queue');
    const waiting = [...queue.queue_running, ...queue.queue_pending].some(entry => entry[1] === id);
    return { waiting, entry: (await read(History, origin, '/history/' + id))[id] };
  };
  const before = await recordOf(Pending, file), sent = before?.request === request && await look(before.id);
  const resumed = sent && (sent.waiting || sent.entry !== undefined), id = resumed ? before.id : randomUUID();
  if (!resumed) {
    const prompt = structuredClone(graph);
    if (upload) {
      // A name that no other picture can have. ComfyUI may still store it under another one.
      const body = new FormData();
      body.set('image', new Blob([new Uint8Array(upload.bytes)], { type: 'image/png' }), upload.image.replace('.png', `-${sha256(upload.bytes).slice(0, 12)}.png`));
      const { name } = await read(z.object({ name: z.string().min(1), subfolder: z.literal('') }), origin, '/upload/image', { method: 'POST', body });
      for (const node of Object.values(prompt)) if (node.class_type === 'LoadImage') node.inputs.image = name;
    }
    await writeFile(file, JSON.stringify({ id, request }));
    await read(z.object({ prompt_id: z.literal(id) }), origin, '/prompt',
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ client_id: id, prompt_id: id, prompt }) });
  }
  let peak: number | null = null;
  for (const end = Date.now() + 30 * 60_000; ; await delay(poll)) {
    const { devices: [card] } = await read(Stats, origin, '/system_stats');
    if (card && !resumed) peak = Math.max(peak ?? 0, card.vram_total - card.vram_free);
    const { waiting, entry } = await look(id);
    if (!entry && !waiting) throw new Unfinished('ComfyUI no longer knows a request. Run again to send it once more.');
    if (!entry && Date.now() > end) throw new Unfinished('ComfyUI has not finished a request in 30 minutes. Run again to go on waiting.');
    if (!entry) continue;
    const event = (name: string) => entry.status.messages.find(([found]) => found === name)?.[1];
    const error = event('execution_error'), images = entry.outputs[output]?.images ?? [], finished = entry.status.status_str === 'success';
    // The next run sends a failed request again instead of reading the same answer.
    if (!finished || !images.length) await rm(file);
    if (event('execution_interrupted')) throw new Unfinished('Somebody stopped a request in ComfyUI. Run again to send it once more.');
    if (!finished) throw new JobFailed(error ? `${String(error.exception_type)}: ${String(error.exception_message)}` : 'ComfyUI could not finish the request');
    if (!images.length) throw new JobFailed('ComfyUI returned no picture');
    const start = event('execution_start')?.timestamp, done = event('execution_success')?.timestamp;
    const pngs = await Promise.all(images.map(async image => Buffer.from(await (await call(origin, '/view?' + new URLSearchParams(image).toString())).arrayBuffer())));
    return { pngs, peak, seconds: typeof start === 'number' && typeof done === 'number' ? (done - start) / 1000 : null };
  }
}

// ---------------------------------------------------------------- what is kept

const File = z.object({ label: z.string(), file: z.string(), sha256: z.string() });
const Step = z.object({ step: z.string(), request: z.string(), input: File.optional(), raw: z.array(File), seconds: z.number().nullable(), peak: z.number().nullable() });
export const Result = z.object({
  state: z.enum(['done', 'failed', 'skipped']), reason: z.string().optional(),
  /** Why earlier tries of this job failed. */
  earlier: z.array(z.string()),
  steps: z.array(Step), numbers: z.record(z.string(), z.number().nullable()), notes: z.array(z.string()), pictures: z.array(File),
});
export type Result = z.infer<typeof Result>;

/** Replaces the file at once, so a run cut off here leaves the old one or the new one. */
async function save(file: string, data: Uint8Array | string) {
  await writeFile(file + '.part', data);
  await rename(file + '.part', file);
}
/** Saves a picture under its path in the folder, and describes it for a record. */
async function keep(out: string, label: string, file: string, bytes: Uint8Array) {
  await save(join(out, file), bytes);
  return { label, file, sha256: sha256(bytes) };
}
const recordOf = async <T>(schema: z.ZodType<T>, file: string) => existsSync(file) ? schema.parse(JSON.parse(await readFile(file, 'utf8'))) : undefined;
export const readResult = (out: string, { id }: Job) => recordOf(Result, join(out, id, 'result.json'));

/** Answers a job's requests from its folder. `send` gets what is not there yet, for the job whose turn it is. `used` collects them. */
function saved(list: JobList, out: string, job: Job, used: z.infer<typeof Step>[], send?: (job: Prepared, request: string, pending: string) => ReturnType<typeof paint>): RunJob {
  return async (step, prepare) => {
    const at = (name: string) => `${job.id}/${name}`, record = join(out, at(step + '.json')), pending = join(out, at(step + '.pending'));
    const prepared = await prepare('scenaria_trial_' + sha256([list.inputs, job.id, step].join()).slice(0, 24));
    const { graph, upload } = prepared, request = sha256(JSON.stringify(graph) + (upload ? sha256(upload.bytes) : ''));
    let made = await recordOf(Step, record);
    if (!made) {
      if (!send) throw new Skipped(job.id + ' isn’t done.');
      const input = upload && await keep(out, 'Given to the model', at(step + '-input.png'), upload.bytes);
      const { pngs, seconds, peak } = await send(prepared, request, pending);
      const raw = [];
      for (const [i, bytes] of pngs.entries()) raw.push(await keep(out, 'As the model gave it', at(`${step}-raw-${i}.png`), bytes));
      made = { step, request, ...(input && { input }), raw, seconds, peak };
      await save(record, JSON.stringify({ list: list.name, job: job.id, ...job.identity, ...made, graph }, null, 1));
      await rm(pending);
    }
    if (made.request !== request) throw new Unfinished(`${at(step)} was made by another request. Use a new folder.`);
    used.push(made);
    return { seconds: made.seconds ?? undefined, pictures: await Promise.all(made.raw.map(async ({ file, sha256: sum }) => {
      const bytes = await readFile(join(out, file));
      if (sha256(bytes) !== sum) throw new Unfinished(file + ' has changed since it was made');
      return new Uint8Array(await sharp(bytes).toColourspace('srgb').ensureAlpha().raw().toBuffer());
    })) };
  };
}

/**
 * Runs what is not done yet, in the order of the list. `show` draws the page: once before anything is queued, and
 * after every job. A job that fails is recorded and the run goes on. It stops only when ComfyUI or the disk does.
 */
export async function runJobs(list: JobList, origin: string, out: string, show: (list: JobList, out: string) => Promise<void>,
  { poll = 500, say = console.log }: { poll?: number; say?: (line: string) => void } = {}) {
  const { missing, faults } = await check(list, origin);
  if (missing.length || faults.length) throw new Unfinished('Nothing was queued. Missing: ' + [...missing, ...faults].join('; '));
  await mkdir(join(out, 'concepts'), { recursive: true });
  const same = await recordOf(z.object({ inputs: z.string() }), join(out, 'list.json'));
  if (same && same.inputs !== list.inputs) throw new Unfinished('This folder holds another list. Use a new folder.');
  await save(join(out, 'list.json'), JSON.stringify({ name: list.name, inputs: list.inputs, jobs: list.jobs.map(({ id }) => id) }, null, 1));
  for (const { name, concept } of list.games) if (concept) await save(join(out, 'concepts', name + '.png'), concept);
  await show(list, out);
  const done = new Set<Job>();
  for (const job of list.jobs) {
    const before = await readResult(out, job);
    if (before?.state === 'done') {
      done.add(job);
      continue;
    }
    const folder = join(out, job.id), steps: Result['steps'] = [];
    await mkdir(folder, { recursive: true });
    let result: Pick<Result, 'state' | 'reason'> & Partial<Result>;
    try {
      const lost = job.needs.find(needed => !done.has(needed));
      if (lost) throw new Skipped(`Its input is missing, because ${lost.id} isn’t done.`);
      const { pictures, numbers, notes } = await job.run(other => other !== job ? saved(list, out, other, [])
        : saved(list, out, job, steps, (...asked) => paint(origin, ...asked, poll)));
      const files = [];
      for (const [i, { label, pixels, size }] of pictures.entries()) {
        const image = sharp(pixels, { raw: { ...size, channels: pixels.length === size.width * size.height ? 1 : 4 } });
        files.push(await keep(out, label, `${job.id}/kept-${i}.png`, await image.png().toBuffer()));
      }
      result = { state: 'done', numbers, notes, pictures: files };
      done.add(job);
    } catch (error) {
      if (error instanceof Unfinished || (error instanceof Error && 'syscall' in error)) throw error;
      result = { state: error instanceof Skipped ? 'skipped' : 'failed', reason: message(error) };
    }
    const earlier = [...before?.earlier ?? [], ...(before?.state === 'failed' && before.reason ? [before.reason] : [])];
    await save(join(folder, 'result.json'), JSON.stringify({ list: list.name, job: job.id, ...job.identity,
      earlier, steps, numbers: {}, notes: [], pictures: [], ...result }, null, 1));
    say(`${job.id} ${result.state}${result.reason ? ': ' + result.reason : ''}`);
    await show(list, out);
  }
}

/** Reads a file that the inputs name with its checksum. A missing or different one stops the run. */
export async function readListed(inputs: string, { file, sha256: sum }: { file: string; sha256: string }, purpose: string) {
  const bytes = await readFile(resolve(dirname(inputs), file))
    .catch((error: unknown) => { throw new Error(`Can't open ${file}, needed for ${purpose}`, { cause: error }); });
  if (sha256(bytes) !== sum.toLowerCase()) throw new Error(`${file}, needed for ${purpose}, doesn't match its checksum`);
  return bytes;
}
