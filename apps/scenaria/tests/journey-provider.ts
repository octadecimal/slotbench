import sharp from 'sharp';
import { isDeepStrictEqual } from 'node:util';
import type { JobLayerResolver } from '../worker/layer-provider.ts';
import { JobPayload, OperationResult, type Dimensions, type ImageOperations } from '../../../libs/scenaria/contracts/index.ts';
import type { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { prepareLayer } from '../../../libs/scenaria/provider/layers.ts';
import { projectJobs, runningClaim } from '../../../libs/scenaria/queue/index.ts';
import { promiseOf } from '../../../libs/scenaria/testing/async.ts';

export const themes = [
  { prompt: 'Copper lanterns in a tidal courtyard', plate: [23, 55, 77], prop: [223, 103, 47] },
  { prompt: 'Coral lamps in a violet observatory', plate: [68, 35, 81], prop: [232, 122, 134] },
] as const;
export const ornamentRedesignPrompt = 'Redesign this ornament in cobalt blue with a stepped base.';
const gold = [242, 191, 75];
const cobalt = [43, 145, 247];

function raster({ width, height }: Dimensions, pixel: (x: number, y: number) => readonly number[]) {
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const color = pixel(x / width, y / height);
      rgba[i] = color[0]!;
      rgba[i + 1] = color[1]!;
      rgba[i + 2] = color[2]!;
      rgba[i + 3] = color[3] ?? 255;
    }
  }
  return rgba;
}

export function png(rgba: Uint8Array, size: Dimensions) {
  return sharp(rgba, { raw: { ...size, channels: 4 } }).png().toBuffer();
}

export function paintConcept(size: Dimensions, theme: typeof themes[number]) {
  return raster(size, (x, y) => {
    if (y > .51 && y < .86 && ((x > .055 && x < .14) || (x > .86 && x < .945))) return theme.prop;
    if (x > .155 && x < .845 && y > .115 && y < .885 &&
        (x < .214 || x > .786 || y < .202 || y > .798)) return gold;
    return theme.plate;
  });
}

type Sample = 'concept' | 'plate' | 'frame' | 'prop' | 'studio-frame' | 'studio-prop' | 'studio-accent' | 'marks' | 'variant';
export async function paintSample(kind: Sample, size: Dimensions, theme: typeof themes[number], upload?: Buffer) {
  if (kind === 'concept') return paintConcept(size, theme);
  if (kind === 'plate') return raster(size, () => theme.plate);
  if (kind === 'studio-frame') return raster(size, (x, y) => {
    const rail = x >= .04 && x < .96 && y >= .06 && y < .94 &&
      (x < .15 || x >= .85 || y < .2 || y >= .8);
    return rail ? gold : [42, 48, 59, 0];
  });
  if (kind === 'studio-prop' || kind === 'studio-accent') {
    // The right accent reaches low enough for the real lighting assessment
    // to report a crop issue that the journey can check after reopen.
    const bottom = kind === 'studio-accent' ? .92 : .77;
    return raster(size, (x, y) => x > .29 && x < .7 && y > .18 && y < bottom
      ? theme.prop : [91, 79, 69, 0]);
  }
  if (kind === 'variant') return raster(size, (x, y) => (x > .27 && x < .69 && y > .17 && y < .76)
    ? cobalt : [0, 0, 0, 0]);
  if (!upload) throw new Error('Expected image input for ' + kind);
  const pixels = await sharp(upload).ensureAlpha().raw().toBuffer();
  const ink = kind === 'frame' ? gold : theme.prop;
  return raster(size, (x, y) => {
    const i = (Math.round(y * size.height) * size.width + Math.round(x * size.width)) * 4;
    const coverage = kind === 'marks' ? pixels[i + 2] ? 0 : Math.max(pixels[i]!, pixels[i + 1]!)
      : ink.every((value, c) => pixels[i + c] === value) ? 255 : 0;
    return [coverage, coverage, coverage];
  });
}

export function journeyProvider(db: ReturnType<typeof openDatabase>, resolve: JobLayerResolver) {
  let online = true;
  const calls: { project: string; operation: string; workflow: string }[] = [];
  let holdBuild: Promise<void> | undefined;
  const provider: ImageOperations = {
    available() { return promiseOf(() => { return online; }); },
    async run(input, signal) {
      const job = db.read(tx => runningClaim(tx, input.requestId));
      if (!job) throw new Error('Expected a running fixture claim');
      const { projectId: project } = job;
      const { operation, requestId, workflow } = input;
      calls.push({ project, operation: operation.kind, workflow: workflow.id + '/' + workflow.version });
      const prompts = db.read(tx => projectJobs(tx, project).map(j => JobPayload.parse(j.payload)));
      const first = prompts.find(p => p.kind === 'concept');
      const theme = themes.find(t => t.prompt === first?.prompt) ?? themes[0];
      if (operation.kind === 'concept') {
        const { dimensions, prompt, instructions, references } = operation;
        const rgba = paintConcept(dimensions, theme);
        const identity = { requestId, workflow, dimensions, provider: 'synthetic', model: 'creative-fixture-v1' };
        return OperationResult.parse({ ...identity, rgba, png: await png(rgba, dimensions),
          provenance: { ...identity, seed: 123, prompt, instructions, references, settings: {} } });
      }

      if (operation.kind === 'inpaint' && holdBuild) {
        await holdBuild;
      }
      const layer = await prepareLayer({ ...input, seed: input.seed ?? 123 }, 'fixture',
        (op, abort) => resolve(job, op, abort), signal);
      const { size } = layer;
      const payload = JobPayload.parse(job.payload);
      let kind: Sample;
      switch (operation.kind) {
        case 'inpaint': kind = 'plate'; break;
        case 'reelArea':
        case 'removeForeground':
        case 'removeFrame':
        case 'splitImage':
        case 'symbolSheet':
        case 'enlargeBoard': throw new Error('No journey processes concept layers yet');
        case 'refine': kind = 'marks'; break;
        case 'extract': kind = operation.region.width > operation.dimensions.width / 2 ? 'frame' : 'prop'; break;
        case 'regenerate': {
          kind = 'variant';
          if (workflow.id === 'flux-artwork' && payload.kind === 'build') {
            const element = payload.approval.elements.find(element =>
              'region' in element && isDeepStrictEqual(element.region, operation.region));
            kind = element?.kind === 'frame' ? 'studio-frame' : element?.id === 'right' ? 'studio-accent' : 'studio-prop';
          }
          break;
        }
      }
      const decoded = await paintSample(kind, size, theme, layer.upload?.bytes);
      const original = await png(decoded, size);
      const { result, provenance, variant } = await layer.finish(decoded);
      const { processing, seed, settings } = provenance;
      return OperationResult.parse({ ...result, provider: 'synthetic', layer: {
        operation, processing, original, variant, seed, settings,
        ...('crop' in provenance ? { render: provenance.render, segmenter: provenance.segmenter,
          opening: provenance.opening, lighting: provenance.lighting,
          lightingClearance: provenance.lightingClearance } : {}),
      } });
    },
  };
  return { provider, calls, setOnline: (value: boolean) => { online = value; },
    holdNextPlate() {
      const held = Promise.withResolvers<void>();
      holdBuild = held.promise;
      return () => { holdBuild = undefined; held.resolve(); };
    },
  };
}
