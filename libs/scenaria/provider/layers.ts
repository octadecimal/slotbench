import { randomInt } from 'node:crypto';
import sharp from 'sharp';
import { OperationInput, OperationResult, Region, contains, isConceptLayerOperation, isSymbolStageOperation } from '../contracts/index.ts';
import { expandCrop, guidance, lighting, lightingClearance, punch, type PriorMask } from './masks.ts';
import { lookupLayer, ProviderError, reelAreaPrompt, segmenter, selectLayerWorkflow } from './workflows.ts';
import { recoverRails } from './rails.ts';
import { recoverMolding } from './molding.ts';
import { boundaryPlate } from './boundary-plate.ts';
import { lightingGuide } from './lighting-plate.ts';
import { clearInterior } from './plate-opening.ts';
import { designGuide, designPrompt, designReferenceSaturation, drawOutline, isDesignProcessing, isOutlineProcessing,
  renderSize } from './design.ts';
import { drawingDenoise } from '../shapes/index.ts';
import { repairFlatRegions, sceneryGuide } from './scenery.ts';
import { recoverSupport } from './support.ts';
import { registerFrame } from './frame-registration.ts';
import { validatePropSilhouette } from './prop-silhouette.ts';
import { chooseKeyColor, findReelArea, type ReelAreaRefusal } from './reel-area.ts';
import { restorePropSupport } from './prop-support.ts';

type Layer = Exclude<OperationInput['operation'], { kind: 'concept' }>;
export type LayerResolver = (operation: Layer, signal: AbortSignal) => Promise<{
  source: Uint8Array;
  prior?: PriorMask;
  opening?: Region;
}>;

function reject(message: string): never {
  throw new ProviderError('failed', message);
}

// Match the async finishers' promise contract, including rejection on invalid pixels.
function finishSynchronously<T>(finish: (pixels: Uint8Array) => T) {
  return (pixels: Uint8Array): Promise<T> => new Promise(resolve => resolve(finish(pixels)));
}

export class InvalidLayerArtwork extends ProviderError {
  constructor() { super('failed', 'Missing or damaged layer artwork'); }
}

/** The check found no reel area. `painted` is the RGBA picture it judged. */
export class ReelAreaRefused extends ProviderError {
  readonly refusal: ReelAreaRefusal;
  readonly painted: Uint8Array;

  constructor(refusal: ReelAreaRefusal, message: string, painted: Uint8Array) {
    super('failed', message);
    this.refusal = refusal;
    this.painted = painted;
  }
}

export async function readLayerSource(operation: Layer, resolve: LayerResolver | undefined, signal: AbortSignal) {
  if (typeof resolve !== 'function') reject('Missing layer source resolver');
  let resolved: Awaited<ReturnType<LayerResolver>>;
  try {
    resolved = await resolve(structuredClone(operation), signal);
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof InvalidLayerArtwork) throw error;
    if (error instanceof ProviderError && error.kind === 'failed') reject('Invalid layer source');
    throw new ProviderError('unavailable', 'Layer source unavailable');
  }
  const { source } = resolved;
  const { width, height } = operation.dimensions;
  if (!(source instanceof Uint8Array) || source.length !== width * height * 4
    || source.some((v, i) => i % 4 === 3 && v !== 255)) reject('Expected an opaque source');
  signal.throwIfAborted();
  return resolved;
}

export async function prepareLayer(raw: unknown, prefix: string, resolve: LayerResolver | undefined, signal: AbortSignal,
  find: typeof lookupLayer = lookupLayer) {
  const parsed = OperationInput.safeParse(raw);
  if (!parsed.success || parsed.data.operation.kind === 'concept' || isConceptLayerOperation(parsed.data.operation)
    || isSymbolStageOperation(parsed.data.operation)) {
    reject('Invalid layer request');
  }
  const { workflow, operation, requestId } = parsed.data;
  selectLayerWorkflow(operation.kind, workflow);
  const entry = find(workflow);
  if (!entry) throw new ProviderError('unavailable', 'Recorded layer workflow unavailable');
  const size = operation.dimensions;
  const { width, height } = size;
  if (width > 2048 || height > 2048 || width * height > 1_572_864
    || ('prompt' in operation && operation.prompt.length > 8192)
    || (operation.kind === 'inpaint' && (width % 16 || height % 16 || operation.regions.length > 64))
    || (operation.kind === 'reelArea' && (width % 16 || height % 16))
    || (operation.kind === 'refine' && operation.marks.reduce((n, m) => n + m.points.length, 0) > 16384)) {
    reject('Unsupported layer inputs');
  }
  const resolved = await readLayerSource(operation, resolve, signal);
  const { source, opening } = resolved;
  let { prior } = resolved;
  const seed = parsed.data.seed ?? randomInt(2 ** 32);
  const { model, processing } = entry;
  const drawing = operation.kind === 'regenerate' ? operation.drawing : undefined;
  const outline = isOutlineProcessing(processing);
  // Only the redrawn outline paints from a drawing, and it always needs one.
  if (outline !== !!drawing) reject('Expected a drawing with the redrawn outline only');
  const settings = drawing ? { ...entry.settings, denoise: drawingDenoise(drawing) } : entry.settings;
  const base = { requestId, workflow, provider: 'comfyui', model };
  const image = prefix + '.png';
  if (operation.kind === 'reelArea') {
    const key = chooseKeyColor(source);
    const prompt = reelAreaPrompt(key.name);
    const graphFor = (runPrefix: string) => entry.graph({ seed, dimensions: size, model, settings, prompt }, runPrefix);
    let cachedGraph: ReturnType<typeof graphFor> | undefined;
    const bytes = await sharp(source, { raw: { ...size, channels: 4 } }).png().toBuffer();
    return {
      workflow,
      get graph() { return (cachedGraph ??= graphFor(prefix)); },
      graphFor, output: '8', size, upload: { image, bytes },
      finish: finishSynchronously(painted => {
        const area = findReelArea(source, painted, size, key);
        if (!area.mask) throw new ReelAreaRefused(area.refusal, area.message, painted);
        const rgba = new Uint8Array(source.length).fill(255);
        for (let i = 0; i < area.mask.length; i++) rgba.fill(area.mask[i]!, i * 4, i * 4 + 3);
        return {
          result: OperationResult.parse({ ...base, dimensions: size, rgba }),
          provenance: { ...base, operation, seed, settings: { ...settings, keyColor: key.name, prompt }, processing },
          variant: undefined,
        };
      }),
    };
  }
  if (operation.kind === 'inpaint' && processing === 'scenery-v1') {
    const graphFor = (runPrefix: string) => entry.graph({ seed, dimensions: size, model, settings, prompt: operation.prompt }, runPrefix);
    let cachedGraph: ReturnType<typeof graphFor> | undefined;
    return {
      workflow,
      get graph() { return (cachedGraph ??= graphFor(prefix)); },
      graphFor, output: '8', size, upload: undefined,
      finish: finishSynchronously(rgba => {
        if (rgba.some((v, i) => i % 4 === 3 && v !== 255)) reject('Expected opaque scenery');
        return {
          result: OperationResult.parse({ ...base, dimensions: size, rgba }),
          provenance: { ...base, operation, seed, settings, processing },
          variant: undefined,
        };
      }),
    };
  }
  if (operation.kind !== 'inpaint') {
    if (!('lighting' in entry)) reject('Expected cutout processing');
    const region = operation.kind === 'refine' ? expandCrop(operation, prior) : operation.region;
    const output = { width: region.width, height: region.height };
    if (opening && (!Region.safeParse(opening).success || opening.x < region.x || opening.y < region.y
      || !contains(output, { ...opening, x: opening.x - region.x, y: opening.y - region.y }))) {
      reject('Opening must fit inside the crop');
    }
    const crop = { source: size, region, output };
    const sampling = operation.kind === 'regenerate';
    const independent = processing === 'artwork-v2';
    const design = isDesignProcessing(processing);
    if (design && (!sampling || opening)) reject('Expected a prop redesign');
    let original: Uint8Array<ArrayBuffer> | undefined = independent ? undefined : await sharp(source, { raw: { ...size, channels: 4 } })
      .extract({ ...output, left: region.x, top: region.y }).raw().toBuffer();
    if (outline) {
      const drawn = drawOutline(source, size, region, drawing, operation.sourceId, prior);
      original = drawn.rgba;
      prior = drawn.prior;
    }
    const guide = design ? designGuide(original!, operation.sourceId, region, prior) : undefined;
    const render = sampling ? renderSize(output, design || independent ? 768 : 512) : output;
    const referenceSaturation = design ? designReferenceSaturation
      : processing === 'cutout-v4' ? 0.25 : undefined;
    let upload: { image: string; bytes: Buffer } | undefined;
    if (original) {
      const reference = sharp(guide?.pixels ?? original, { raw: { ...output, channels: 4 } });
      if (referenceSaturation !== undefined && referenceSaturation !== 1) {
        reference.modulate({ saturation: referenceSaturation });
      }
      const bytes = operation.kind === 'refine'
        ? await sharp(guidance(operation, prior!, region, opening ? undefined : original),
          { raw: { ...output, channels: 3 } }).png().toBuffer()
        : await reference.resize({ ...render, fit: 'fill' }).png().toBuffer();
      upload = { image, bytes };
    }
    const prompt = sampling ? operation.prompt : '';
    const positivePrompt = design ? designPrompt(prompt) : prompt;
    const graphFor = (runPrefix: string) => entry.graph({ seed, dimensions: render, model, settings, prompt: positivePrompt }, runPrefix);
    let cachedGraph: ReturnType<typeof graphFor> | undefined;
    const provenance = {
      ...base, operation, crop, opening, processing, lighting: opening ? undefined : entry.lighting,
      ...(sampling ? { seed, settings: {
        ...settings, ...(referenceSaturation !== undefined ? { referenceSaturation } : {}),
        ...(guide && { positivePrompt, referenceMaskId: guide.referenceMaskId, backdrop: guide.backdrop }),
      }, render, segmenter } : {}),
    };
    return {
      workflow,
      get graph() { return (cachedGraph ??= graphFor(prefix)); },
      graphFor, output: '8', size: render, upload,
      async finish(decoded: Uint8Array) {
        // Resize straight RGB and coverage independently. Premultiplication
        // would erase hidden source pixels needed by a later Keep stroke.
        const coverage = decoded.filter((_, i) => i % 4 === (sampling ? 3 : 0));
        if (independent && !opening) validatePropSilhouette(coverage, render);
        const registeredFrame = independent && opening
          ? registerFrame(decoded, coverage, render, region, opening)
          : undefined;
        if (sampling) {
          for (let i = 3; i < decoded.length; i += 4) decoded[i] = 255;
        }
        const unmasked = registeredFrame?.unmasked ?? (sampling
          ? await sharp(decoded, { raw: { ...render, channels: 4 } })
            .resize({ ...output, fit: 'fill' }).raw().toBuffer()
          : original!);
        // At some sizes the resize rounds an opaque alpha down to 254. Hidden pixels stay fully opaque.
        if (sampling && !registeredFrame) for (let i = 3; i < unmasked.length; i += 4) unmasked[i] = 255;
        const alpha = registeredFrame?.alpha ?? (sampling
          ? await sharp(coverage, { raw: { ...render, channels: 1 } })
            .resize({ ...output, fit: 'fill' }).greyscale().raw().toBuffer()
          : coverage);
        let restoredRailPixels: number | undefined;
        if (opening && processing === 'cutout-v6') {
          restoredRailPixels = recoverRails(alpha, source, size, region, opening)
            + recoverMolding(alpha, source, size, region, opening);
        }
        const restoredSupportPixels = design
          ? recoverSupport(alpha, unmasked, prior!.alpha, output, { ...render, rgba: decoded, alpha: coverage })
          : independent && !opening ? restorePropSupport(alpha, unmasked, output) || undefined : undefined;
        if (opening) punch(alpha, region, opening);
        const rgba = new Uint8Array(unmasked);
        for (let i = 0; i < alpha.length; i++) rgba[i * 4 + 3] = alpha[i]!;
        const effects = opening ? undefined : await lighting(alpha, output);
        return {
          result: OperationResult.parse({ ...base, dimensions: output, rgba }),
          provenance: { ...provenance, lightingClearance: opening ? undefined : lightingClearance(alpha, output),
            ...(restoredRailPixels !== undefined ? { settings: { restoredRailPixels } } : {}),
            ...(restoredSupportPixels !== undefined ? { settings: { ...provenance.settings, restoredSupportPixels } } : {}) },
          variant: { crop, unmasked, alpha, effects },
        };
      },
    };
  }
  const approved = processing === 'plate-v8' ? opening : undefined;
  const interior = approved && clearInterior(source, size, operation.regions, approved);
  // A fill of a split's layer keeps the model's own picture. Its caller fits it to the layer.
  const own = processing === 'layer-fill-v1' || processing === 'frame-fill-v1';
  const boundary = processing === 'plate-v8' || processing === 'layer-fill-v1' ? lightingGuide(source, size, operation.regions, interior || undefined) : undefined;
  if (boundary && approved && !interior) {
    const frame = operation.regions[0]!;
    boundary.weak[frame.y * width + frame.x] = 1;
  }
  const data = processing === 'frame-fill-v1' ? source : boundary?.guide ?? sceneryGuide(source, size, operation.regions);
  const bytes = await sharp(data, { raw: { ...size, channels: 4 } }).png().toBuffer();
  const graphFor = (runPrefix: string) => entry.graph({ seed, dimensions: size, model, settings, prompt: operation.prompt }, runPrefix);
  let cachedGraph: ReturnType<typeof graphFor> | undefined;
  return {
    workflow,
    get graph() { return (cachedGraph ??= graphFor(prefix)); },
    graphFor, output: '8', size, upload: { image, bytes },
    finish: finishSynchronously(rgba => {
      const plate = own ? { pixels: rgba } : boundary ? boundaryPlate(boundary, rgba, size, operation.regions)
        : repairFlatRegions(rgba, size, operation.regions);
      const { pixels, ...inspection } = plate;
      return {
        result: OperationResult.parse({ ...base, dimensions: size, rgba: pixels }),
        provenance: { ...base, operation, seed, settings: { ...settings, ...inspection,
          ...(approved && { approvedOpening: approved, preservedInterior: interior ?? null }) }, processing },
        variant: undefined,
      };
    }),
  };
}
