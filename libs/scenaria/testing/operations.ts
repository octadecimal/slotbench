import sharp from 'sharp';
import type { ImageOperations } from '../contracts/index.ts';
import { syntheticImages } from './images.ts';
import { lighting, lightingClearance } from '../provider/masks.ts';
import { approval } from './scenes.ts';

// Node-only synthetic provider. Keep Sharp out of the browser fixture exports.
export const fakeOperations: ImageOperations = {
  async available(workflow) {
    return workflow.id === 'garden' && workflow.version === 'v1';
  },
  async run(input, signal) {
    signal.throwIfAborted();
    if (!await fakeOperations.available(input.workflow)) throw new Error('Unavailable fixture workflow');
    const result = {
      requestId: input.requestId, workflow: input.workflow, provider: 'fake', model: 'garden',
      dimensions: { ...approval.source }, rgba: syntheticImages().get(approval.conceptId)!,
    };
    const { operation } = input;
    if (operation.kind !== 'concept') {
      // Use the fixture painting as the unmasked reference, including the
      // entire source for marks when no prior region is supplied.
      const source = operation.dimensions;
      const region = 'region' in operation ? operation.region : { x: 0, y: 0, ...source };
      const output = { width: region.width, height: region.height };
      const unmasked = await sharp(result.rgba, { raw: { ...result.dimensions, channels: 4 } })
        .resize({ ...source, fit: 'fill' }).extract({ left: region.x, top: region.y, ...output }).raw().toBuffer();
      const original = await sharp(unmasked, { raw: { ...output, channels: 4 } }).png().toBuffer();
      const layer = {
        operation, original, processing: 'fixture-v1',
        ...('prompt' in operation ? { seed: input.seed ?? 0, settings: { fixture: approval.conceptId } } : {}),
      };
      const pixels = { ...result, dimensions: output, rgba: new Uint8Array(unmasked) };
      if (operation.kind === 'inpaint') return { ...pixels, layer };
      const alpha = unmasked.filter((_, i) => i % 4 === 3);
      return { ...pixels, layer: {
        ...layer, lighting: 'silhouette-v1', lightingClearance: lightingClearance(alpha, output),
        variant: { crop: { source, region, output }, unmasked, alpha, effects: await lighting(alpha, output) },
      } };
    }
    const { rgba, ...identity } = result;
    const png = await sharp(rgba, { raw: { ...result.dimensions, channels: 4 } }).png().toBuffer();
    const provenance = {
      ...identity, seed: input.seed ?? 0, prompt: operation.prompt, instructions: operation.instructions,
      references: operation.references, settings: { fixture: approval.conceptId },
    };
    return { ...result, png, provenance };
  },
};
