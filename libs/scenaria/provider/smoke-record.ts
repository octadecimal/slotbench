import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import type { OperationInput, OperationResult } from '../contracts/index.ts';
import { ProviderError } from './workflows.ts';

export async function recordSmoke(directory: string, input: OperationInput, dispatch: () => Promise<OperationResult>) {
  if (!/^[a-z0-9-]+$/.test(input.requestId)) throw Error('Invalid smoke filename');
  const path = (suffix: string) => join(directory, input.requestId + suffix);
  // A request without an outcome survives a crash and must not be automatically replayed.
  await writeFile(path('-request.json'), JSON.stringify(input, null, 2), { flag: 'wx' });
  try {
    const result = await dispatch();
    const original = result.layer?.original ?? result.png;
    if (!original) throw Error('Missing original PNG');
    await writeFile(path('-original.png'), original);
    const save = (suffix: string, pixels: Uint8Array) => sharp(pixels, { raw: { ...result.dimensions, channels: 4 } })
      .png().toFile(path(suffix + '.png'));
    await save('', result.rgba);
    const variant = result.layer?.variant;
    if (variant) {
      await save('-unmasked', variant.unmasked);
      if (variant.effects) {
        await save('-shadow', variant.effects.shadow);
        await save('-glow', variant.effects.glow);
      }
    }
    const { processing, lighting, lightingClearance, settings } = result.layer ?? {};
    await writeFile(path('.json'), JSON.stringify({
      input, outcome: 'success', processing, lighting, lightingClearance, settings, crop: variant?.crop,
    }, null, 2));
    return { rgba: result.rgba, variant };
  } catch (error) {
    const kind = error instanceof ProviderError ? error.kind : undefined;
    const message = error instanceof Error ? error.message : String(error);
    await writeFile(path('.json'), JSON.stringify({ input, outcome: 'error', error: { kind, message } }, null, 2));
    throw error;
  }
}
