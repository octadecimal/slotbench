import { execFileSync } from 'node:child_process';
import { mkdir, mkdtempDisposable, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { z } from 'zod';
import { ApprovedBreakdown, OperationInput, type Dimensions, type VariantRef } from '../../../libs/scenaria/contracts/index.ts';
import { checkGridFit } from '../../../libs/scenaria/scene/index.ts';
import { SplitMethod } from '../../../libs/scenaria/splits/index.ts';
import { assembleSplitScene, layerElement } from '../../../libs/scenaria/splits/scene.ts';
import { renderBuild } from '../worker/build-art.ts';
import { GuideFile, writeGuidePage } from './scenaria-guide-report.ts';
import { digest, json, list, record, save } from './scenaria-guide-local.ts';

const revision = 'e89c25659caee6a130c2890e376a1bda9c8ef8ad';
const Evidence = z.object({ input: OperationInput, checkpoint: z.hash('sha256').optional(), upload: GuideFile, pictures: z.array(GuideFile).min(1) });
const Split = z.object({ method: SplitMethod, conceptRequest: z.string().regex(/^[a-z0-9-]+$/),
  plan: ApprovedBreakdown, prompt: z.string(), picture: GuideFile });

export async function checkedPicture(folder: string, file: z.infer<typeof GuideFile>) {
  const bytes = await readFile(join(folder, file.file));
  if (digest(bytes) !== file.sha256) throw new Error('Checksum mismatch for ' + join(folder, file.file));
  const { data, info: { width, height } } = await sharp(bytes).toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { width, height, pixels: data };
}

export async function loadParked() {
  const cwd = fileURLToPath(new URL('../../../', import.meta.url));
  const actual = execFileSync('git', ['rev-parse', revision + '^{commit}'], { cwd, encoding: 'utf8' }).trim();
  if (actual !== revision) throw new Error('The pinned parked branch is unavailable: ' + revision);
  const cache = fileURLToPath(new URL('../node_modules/.cache/', import.meta.url));
  await mkdir(cache, { recursive: true });
  const temporary = await mkdtempDisposable(join(cache, 'scenaria-parked-'));
  try {
    const root = temporary.path;
    const archive = join(root, 'files.tar');
    execFileSync('git', ['archive', '--output=' + archive, actual, 'libs/scenaria', 'apps/scenaria/worker', 'apps/scenaria/package.json'], { cwd });
    execFileSync('tar', ['-xf', archive, '-C', root]);
    const from = (path: string) => pathToFileURL(join(root, path)).href;
    async function load<T>(path: string, ...names: (keyof T & string)[]) {
      const url = from(path);
      return z.custom<T>(value => !!value && typeof value === 'object' && names.every(name => typeof Reflect.get(value, name) === 'function'),
        'Missing parked exports in ' + url).parse(await import(url));
    }
    const stages = await load<typeof import('../../../libs/scenaria/splits/stages.ts')>('libs/scenaria/splits/stages.ts',
      'planStages', 'stagesLeft', 'withoutReels', 'startState', 'fitConcept', 'applyStage', 'assembleLayers');
    const assembly = await load<typeof import('../../../libs/scenaria/concept-layers/assembly.ts')>('libs/scenaria/concept-layers/assembly.ts', 'removalWords');
    const provider = await load<typeof import('../../../libs/scenaria/provider/layers.ts')>('libs/scenaria/provider/layers.ts', 'prepareLayer', 'ReelAreaRefused');
    const directions = await load<typeof import('../worker/directions.ts')>('apps/scenaria/worker/directions.ts', 'readDirection');
    return { stages, assembly, provider, directions, [Symbol.asyncDispose]: () => temporary.remove() };
  } catch (error) {
    await temporary.remove();
    throw error;
  }
}

export async function compareParked(out: string, parked: Omit<Awaited<ReturnType<typeof loadParked>>, typeof Symbol.asyncDispose>) {
  const { stages, assembly, provider, directions } = parked;
  for (const id of await list(out)) {
    if (!/^[a-z0-9-]+-v[345]-\d+-(combined|one-pass|step-by-step)-[01]$/.test(id)) continue;
    const path = join(out, id);
    async function finish(message: string, pictures: z.infer<typeof GuideFile>[] = []) {
      await record(join(path, 'parked.json'), { revision, message, pictures });
    }
    if (!(await list(path)).includes('result.json')) {
      await finish('Split job record missing. Finish or recover this split first.');
      continue;
    }
    const { method, conceptRequest, plan, prompt, picture } = Split.parse(await json(join(path, 'result.json')));
    const size = plan.source;
    const concept = (await checkedPicture(join(out, conceptRequest), picture)).pixels;
    const names = (await list(path)).filter(name => /^stage-\d+$/.test(name)).sort();
    let state = stages.startState(concept, size);
    let planned = stages.planStages(method, { ...assembly.removalWords(directions.readDirection(prompt)), concept: prompt });
    let stopped: string | undefined;
    const dispatches = new Map<string, { name: string; evidence: z.infer<typeof Evidence> }>();
    for (const name of names) {
      const folder = join(path, name);
      if (!(await list(folder)).includes('evidence.json')) continue;
      const evidence = Evidence.parse(await json(join(folder, 'evidence.json')));
      dispatches.set(evidence.checkpoint ?? name, { name, evidence });
    }
    for (const { name, evidence: { input, upload, pictures } } of dispatches.values()) {
      const folder = join(path, name);
      const next = planned[0];
      if (!next || next.kind !== input.operation.kind
        || ('prompt' in input.operation && input.operation.prompt !== next.prompt)) {
        stopped = 'Parked cutting needs a different stage at ' + name + '.';
        break;
      }
      const before = next.source === 'concept' ? concept : next.source === 'before' ? state.before : state.bare;
      const sent = await checkedPicture(folder, upload);
      const expected = before && (sent.width === size.width && sent.height === size.height
        ? before : await stages.fitConcept(before, size, sent));
      if (!expected || !Buffer.from(expected).equals(sent.pixels)) {
        stopped = 'The model input changed under parked cutting at ' + next.stage + '.';
        break;
      }
      const raw = await Promise.all(pictures.map(file => checkedPicture(folder, file)));
      if (next.stage === 'reels') {
        const prepared = await provider.prepareLayer(input, 'scenaria_replay', () => Promise.resolve({ source: expected }),
          new AbortController().signal);
        try {
          const { result } = await prepared.finish(raw[0]!.pixels);
          raw[0] = { ...result.dimensions, pixels: Buffer.from(result.rgba) };
        } catch (error) {
          if (!(error instanceof provider.ReelAreaRefused)) throw error;
          const fallback = stages.withoutReels(planned, state.before !== undefined);
          if (fallback) { planned = fallback; continue; }
          stopped = error.message;
          break;
        }
      }
      state = await stages.applyStage(state, next, concept, size, raw);
      planned = stages.stagesLeft(planned, state);
    }
    if (stopped || planned.length || !state.reel) {
      await finish(stopped ?? 'Saved picture missing for ' + (planned[0]?.stage ?? 'reel mask') + '.');
      continue;
    }
    const { input, layers } = stages.assembleLayers(state, concept, size);
    const files = new Map<string, { width: number; height: number; bytes: Buffer }>();
    const pictures: z.infer<typeof GuideFile>[] = [];
    async function pictureFile(name: string, pixels: Uint8Array, size: Dimensions, channels: 1 | 4) {
      const bytes = await sharp(pixels, { raw: { ...size, channels } }).png().toBuffer();
      files.set(name, { ...size, bytes });
      pictures.push(await save(path, 'parked-' + name + '.png', bytes));
    }
    await pictureFile('reel-mask', input.reelMask.pixels, size, 1);
    const variants: VariantRef[] = [];
    for (const layer of ['background', 'panel', 'frame', 'foreground'] as const) {
      const pixels = layers[layer];
      if (!pixels) continue;
      await pictureFile(layer, pixels, size, 4);
      const maskId = layer === 'background' ? undefined : layer + '-mask';
      if (maskId) await pictureFile(maskId, pixels.filter((_, channel) => channel % 4 === 3), size, 1);
      variants.push({ id: layer, assetId: layerElement(plan, layer), sourceId: plan.conceptId,
        ...(maskId && { maskId }),
        crop: { source: size, output: size, region: { x: 0, y: 0, ...size } },
        pivot: { x: size.width / 2, y: size.height / 2 } });
    }
    const fit = checkGridFit(plan.grid, size, input.reelMask.pixels);
    const scene = assembleSplitScene(fit.kind === 'misfit' && fit.opening
      ? { ...plan, grid: { ...plan.grid, opening: fit.opening } } : plan, variants, 'reel-mask');
    const { dimensions, rgba } = await renderBuild({ read: (_project, id) => {
      const file = files.get(id);
      if (!file) throw new Error('Missing rendered file ' + id);
      return Promise.resolve({ ...file, format: 'png', sha256: digest(file.bytes) });
    } }, scene);
    await pictureFile('reassembled', rgba, dimensions, 4);
    await finish('Parked stages completed with the saved pictures. App grid fit · ' + JSON.stringify(fit), pictures);
  }
  await writeGuidePage(out);
}

if (import.meta.main) {
  const out = process.argv[2];
  if (!out) throw new Error('Supply the existing trial output directory');
  await using parked = await loadParked();
  await compareParked(resolve(out), parked);
}
