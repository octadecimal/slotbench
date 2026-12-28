import sharp from 'sharp';
import type { JobLayerResolver } from '../worker/layer-provider.ts';
import { OperationResult, type Dimensions, type ImageOperations, type OperationInput, type WorkflowDependencies } from '../../../libs/scenaria/contracts/index.ts';
import type { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { prepareLayer } from '../../../libs/scenaria/provider/layers.ts';
import { chooseKeyColor } from '../../../libs/scenaria/provider/reel-area.ts';
import { runningClaim } from '../../../libs/scenaria/queue/index.ts';

// A picture made from known layers, in fractions of its size, so that each part of a split has one right answer.
type Box = readonly [left: number, top: number, right: number, bottom: number];
type Color = readonly number[];
const outer: Box = [.2, .15, .8, .84], inner: Box = [.245, .225, .755, .76];
const objects: readonly { box: Box; color: Color }[] = [
  { box: [.08, .49, .235, .95], color: [40, 170, 90] }, { box: [.765, .5, .92, .95], color: [190, 60, 60] },
];
const rail: Color = [196, 150, 60], panel: Color = [66, 44, 40];
const within = (x: number, y: number, [left, top, right, bottom]: Box) => x >= left && x < right && y >= top && y < bottom;
const scenery = (x: number, y: number): Color => [40 + Math.floor(x * 96), 70 + Math.floor(y * 84), 150];
const framed = (x: number, y: number, opening = inner) => within(x, y, opening) ? panel : within(x, y, outer) ? rail : scenery(x, y);
const objectAt = (x: number, y: number) => objects.findIndex(({ box }) => within(x, y, box));

export const splitScene = { rail, panel, scenery, framed, objects, outer, inner };

export function paintSplit({ width, height }: Dimensions, at: (x: number, y: number) => Color) {
  const pixels = new Uint8Array(width * height * 4).fill(255);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) pixels.set(at((x + .5) / width, (y + .5) / height), (y * width + x) * 4);
  return pixels;
}

export type SplitModelOptions = {
  /** The splitting model returns the frame as a layer of its own. */
  splitsFrame?: boolean;
  /** The concept has no frame, so no reel area either. */
  frameless?: boolean;
  /** Asked to take the frame off, the model leaves it. */
  keepsFrame?: boolean;
  /** The opening in the frame, when it isn't the usual one. */
  opening?: Box;
  /** Where the reels go, when it isn't the whole opening. */
  area?: Box;
  /** Exact pixel predicate for where the reels go. */
  areaMask?: (px: number, py: number, size: Dimensions) => boolean;
  /** Objects that the splitting model leaves in the background, 0 for the left one and 1 for the right one. */
  leaves?: readonly number[];
  /** Of those, the ones it also returns as a layer. */
  copies?: readonly number[];
  /** Asked to take an object off, the model gives the picture back. */
  keepsObjects?: boolean;
  /** Finds the reels only while an object is still in the picture. */
  needsObjects?: boolean;
  /** The color that a fill paints, everywhere or by place, when it isn't what belongs there. */
  fills?: Color | ((x: number, y: number) => Color);
};

export const near = (a: ArrayLike<number>, b: readonly number[], by = 8) => b.every((value, i) => Math.abs(a[i]! - value) <= by);
const png = (rgba: Uint8Array, size: Dimensions) => sharp(rgba, { raw: { ...size, channels: 4 } }).png().toBuffer();
const splitterSize = { width: 768, height: 448 };

/** Plays models that make no mistakes. `missing` holds the files each workflow lacks. */
export function splitModel(db: ReturnType<typeof openDatabase>, resolve: JobLayerResolver, options: SplitModelOptions = {}) {
  const calls: OperationInput[] = [];
  const missing = new Map<string, string[]>();
  const state = { online: true };
  const opening = options.opening ?? inner;
  const base = () => options.frameless ? scenery : (x: number, y: number) => framed(x, y, opening);
  const whole = (x: number, y: number) => objects[objectAt(x, y)]?.color ?? base()(x, y);
  const { leaves = [], copies = [] } = options;
  const paintConcept = (size: Dimensions) => paintSplit(size, whole);

  function dependencies({ id }: { id: string }): Promise<WorkflowDependencies> {
    const missingFiles = missing.get(id) ?? [];
    return Promise.resolve({ status: !state.online ? 'offline' : missing.has(id) ? 'missing_dependency' : 'ready', missingFiles });
  }

  async function layers(input: OperationInput, signal: AbortSignal): Promise<OperationResult> {
    const { operation, requestId, workflow, seed } = input;
    const job = db.read(tx => runningClaim(tx, requestId));
    if (!job || operation.kind === 'concept') throw new Error('Expected a running layer claim');
    if (operation.kind === 'reelArea') {
      const layer = await prepareLayer(input, 'fixture', (op, abort) => resolve(job, op, abort), signal);
      const source = new Uint8Array(await sharp(layer.upload!.bytes).ensureAlpha().raw().toBuffer());
      const { width, height } = layer.size;
      const hues = { 'bright green': [0, 255, 0], 'bright magenta': [255, 0, 255], 'bright blue': [0, 80, 255], 'bright yellow': [255, 240, 0] };
      const key = hues[chooseKeyColor(source).name];
      const at = (x: number, y: number) => source.subarray((Math.floor(y * height) * width + Math.floor(x * width)) * 4);
      const cleared = options.needsObjects && [[.15, .7], [.85, .8]].every(([x, y]) => near(at(x!, y!), base()(x!, y!)));
      const inArea = (x: number, y: number) => options.areaMask
        ? options.areaMask(Math.floor(x * width), Math.floor(y * height), layer.size)
        : within(x, y, options.area ?? opening);
      const painted = options.frameless || cleared ? source : paintSplit(layer.size, (x, y) => inArea(x, y) ? key
        : [...source.subarray((Math.floor(y * height) * width + Math.floor(x * width)) * 4).subarray(0, 3)]);
      const { result, provenance } = await layer.finish(painted);
      return OperationResult.parse({ ...result, provider: 'synthetic', layer: { operation, processing: provenance.processing,
        original: await png(painted, layer.size), seed: provenance.seed, settings: provenance.settings } });
    }
    const { source } = await resolve(job, operation, signal);
    const evidence = { operation, seed, processing: workflow.id + '-' + workflow.version, settings: {} };
    const identity = { requestId, workflow, provider: 'synthetic', model: 'split-fixture' };
    const picture = async (rgba: Uint8Array, size: Dimensions) => ({ rgba, png: await png(rgba, size) });
    if (operation.kind === 'splitImage') {
      const layer = (at: (x: number, y: number) => Color | undefined) =>
        paintSplit(splitterSize, (x, y) => [...at(x, y) ?? [0, 0, 0], at(x, y) ? 255 : 12]);
      const separate = options.splitsFrame && !options.frameless;
      const [first, ...rest] = await Promise.all([paintSplit(splitterSize, whole), paintSplit(splitterSize, (x, y) => leaves.includes(objectAt(x, y)) ? whole(x, y) : (separate ? scenery : base())(x, y)),
        layer((x, y) => separate && within(x, y, outer) && !within(x, y, opening) ? rail : undefined),
        layer((x, y) => leaves.includes(objectAt(x, y)) && !copies.includes(objectAt(x, y)) ? undefined : objects[objectAt(x, y)]?.color)].map(rgba => picture(rgba, splitterSize)));
      return OperationResult.parse({ ...identity, dimensions: splitterSize, rgba: first!.rgba,
        layer: { ...evidence, original: first!.png, additionalPictures: rest } });
    }
    const size = operation.dimensions;
    if (operation.kind === 'inpaint') {
      const { prompt, regions } = operation;
      const { fills } = options;
      const at = fills ? typeof fills === 'function' ? fills : () => fills : prompt.startsWith('Complete ') ? (x: number, y: number) => within(x, y, outer) && !within(x, y, opening) ? rail : [128, 128, 128]
        : prompt.includes('panel surface') ? () => panel : prompt.includes(' in it run on ') ? base() : scenery;
      const painted = new Uint8Array(source), whole = paintSplit(size, at);
      for (const { x, y, width, height } of regions) for (let row = y; row < y + height; row++) {
        const from = (row * size.width + x) * 4;
        painted.set(whole.subarray(from, from + width * 4), from);
      }
      const made = await picture(painted, size);
      return OperationResult.parse({ ...identity, dimensions: size, rgba: made.rgba, layer: { ...evidence, original: made.png } });
    }
    // An edit takes the object on the side it names, or else all of them.
    const side = operation.kind === 'removeForeground' ? ['left', 'right'].findIndex(name => operation.prompt.includes(` on the ${name},`)) : -1;
    const painted = operation.kind === 'removeFrame' ? options.keepsFrame ? new Uint8Array(source) : paintSplit(size, scenery)
      : options.keepsObjects ? new Uint8Array(source) : paintSplit(size, (x, y) => {
        const index = objectAt(x, y);
        return index < 0 || (side >= 0 && index !== side)
          ? [...source.subarray((Math.floor(y * size.height) * size.width + Math.floor(x * size.width)) * 4).subarray(0, 3)] : base()(x, y);
      });
    const made = await picture(painted, size);
    return OperationResult.parse({ ...identity, dimensions: size, rgba: made.rgba, layer: { ...evidence, original: made.png } });
  }

  const provider: ImageOperations = {
    available: async workflow => (await dependencies(workflow)).status === 'ready',
    probe: async workflow => (await dependencies(workflow)).status,
    dependencies,
    async run(input, signal) {
      const { operation, requestId, workflow } = input;
      calls.push(input);
      if (operation.kind !== 'concept') return layers(input, signal);
      const { dimensions, prompt, instructions, references } = operation;
      const rgba = paintConcept(dimensions);
      const identity = { requestId, workflow, dimensions, provider: 'synthetic', model: 'split-fixture' };
      return OperationResult.parse({ ...identity, rgba, png: await png(rgba, dimensions),
        provenance: { ...identity, seed: 123, prompt, instructions, references, settings: {} } });
    },
  };
  return { provider, calls, missing, options, state, dependencies, paintConcept,
    stages: () => calls.filter(({ operation: { kind } }) => kind !== 'concept').map(({ operation: { kind } }) => kind) };
}
