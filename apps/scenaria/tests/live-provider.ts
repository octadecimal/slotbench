import sharp from 'sharp';
import type { JobLayerResolver } from '../worker/layer-provider.ts';
import { OperationResult, type Dimensions, type ImageOperations, type Region } from '../../../libs/scenaria/contracts/index.ts';
import type { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { prepareLayer } from '../../../libs/scenaria/provider/layers.ts';
import { prepareConcept } from '../../../libs/scenaria/provider/workflows.ts';
import { runningClaim } from '../../../libs/scenaria/queue/index.ts';
import { approval, syntheticImages } from '../../../libs/scenaria/testing/index.ts';

export const steppedBasePrompt = 'Redesign the lantern with a two-step base';

export function clearSampleOpening(rgba: Uint8Array, size: Dimensions, crop: Region, opening: Region) {
  const left = Math.round((opening.x - crop.x) * size.width / crop.width);
  const top = Math.round((opening.y - crop.y) * size.height / crop.height);
  const right = Math.round((opening.x + opening.width - crop.x) * size.width / crop.width);
  const bottom = Math.round((opening.y + opening.height - crop.y) * size.height / crop.height);
  for (let y = top; y < bottom; y++) {
    for (let x = left; x < right; x++) rgba[(y * size.width + x) * 4 + 3] = 0;
  }
}

export function steppedBasePixels(width: number, height: number) {
  const decoded = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const u = x * 40 / width, v = y * 80 / height;
    const body = u >= 12 && u < 28 && v >= 15 && v < 72;
    const upper = u >= 12 && u < 28 && v >= 72 && v < 75;
    const lower = u >= 9 && u < 31 && v >= 75;
    decoded.set(body ? [40, 175, 255, 255] : upper ? [235, 228, 211, 0] : lower ? [218, 211, 192, 0]
      : [150, 150, 150, 0], (y * width + x) * 4);
  }
  return decoded;
}

// Only the sampled raster is synthetic. Use the layer adapter for source
// registration, edge correction, lighting, crop and publication evidence.
export function liveProvider(db: ReturnType<typeof openDatabase>, resolve: JobLayerResolver): ImageOperations {
  return {
    async available() { return true; },
    async run(input, signal) {
      const op = input.operation;
      if (op.kind === 'concept') {
        const { provenance } = prepareConcept(input, 'fixture');
        const pixels = syntheticImages().get(approval.conceptId)!;
        const image = sharp(pixels, { raw: { ...approval.source, channels: 4 } })
          .resize(op.dimensions.width, op.dimensions.height, { fit: 'fill' });
        return OperationResult.parse({ requestId: input.requestId, dimensions: op.dimensions, workflow: input.workflow,
          provider: provenance.provider, model: provenance.model, provenance,
          rgba: await image.clone().raw().toBuffer(), png: await image.png().toBuffer() });
      }
      const job = db.read(tx => runningClaim(tx, input.requestId))!;
      let opening: Region | undefined;
      const layer = await prepareLayer(input, 'fixture', async (operation, abort) => {
        const resolved = await resolve(job, operation, abort);
        if (operation.kind !== 'inpaint') opening = resolved.opening;
        return resolved;
      }, signal);
      const { width, height } = layer.size;
      const frame = !!opening;
      const stepped = op.kind === 'regenerate' && op.prompt === steppedBasePrompt;
      const decoded = stepped ? steppedBasePixels(width, height) : Buffer.alloc(width * height * 4);
      const color = op.kind !== 'regenerate' ? [255, 255, 255, 255]
        : frame ? [246, 184, 68, 255] : [40, 175, 255, 255];
      if (op.kind === 'inpaint') {
        decoded.fill(Buffer.from([35, 82, 92, 255]));
      } else if (!stepped) {
        for (let y = 0; y < height; y++) {
          const independent = input.workflow.id === 'flux-artwork';
          if (independent && !frame && (y < height * .1 || y >= height * .9)) continue;
          const half = width * (frame ? 0.5 : y < height * 0.6 ? 0.32 : y < height * 0.85 ? 0.08 : 0.24);
          for (let x = Math.ceil(width / 2 - half); x < width / 2 + half; x++) {
            decoded.set(color, (y * width + x) * 4);
          }
        }
      }
      if (input.workflow.id === 'flux-artwork' && opening && op.kind === 'regenerate') {
        clearSampleOpening(decoded, layer.size, op.region, opening);
      }
      const original = await sharp(decoded, { raw: { width, height, channels: 4 } }).png().toBuffer();
      const { result, provenance, variant } = await layer.finish(decoded);
      const { operation, processing, seed, settings } = provenance;
      return OperationResult.parse({ ...result, layer: { operation, processing, original, variant, seed, settings,
        ...('crop' in provenance ? { render: provenance.render, segmenter: provenance.segmenter,
          opening: provenance.opening, lighting: provenance.lighting,
          lightingClearance: provenance.lightingClearance } : {}) } });
    },
  };
}
