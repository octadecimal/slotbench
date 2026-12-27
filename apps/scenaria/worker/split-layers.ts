import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { DamagedFile, UnknownFile, type Artwork, type artworkStore } from '../../../libs/scenaria/artwork/index.ts';
import type { Layers } from '../../../libs/scenaria/concept-layers/index.ts';
import type { VariantRef } from '../../../libs/scenaria/contracts/index.ts';
import type { pictureFiles, SavedSplit } from '../../../libs/scenaria/splits/index.ts';

type Store = ReturnType<typeof artworkStore>;
type LayerName = keyof SavedSplit['layers'];

const assembly = { workflow: { id: 'concept-layers', version: 'v1' }, provider: 'local', model: 'none', prompt: '' };

/** Nothing when a saved picture is missing or damaged. Another try would only read it again. */
export async function savedPictures<T>(work: () => Promise<T>) {
  try {
    return await work();
  } catch (error) {
    if (error instanceof DamagedFile || error instanceof UnknownFile) return;
    throw error;
  }
}

/** One artwork record for each layer of a split. The background's also keeps every picture the split was given. */
export async function layerRecords(store: Store, project: string, split: SavedSplit, layers: Layers, files: ReturnType<typeof pictureFiles>,
  assetId: (name: LayerName) => string, note: Artwork['settings'] = {}) {
  const added = await files.files();
  const { conceptId } = split, { size: source } = layers;
  const crop = { source, output: source, region: { x: 0, y: 0, ...source } };
  const pivot = { x: source.width / 2, y: source.height / 2 };
  const names = (['background', 'panel', 'frame', 'foreground'] as const).filter(name => split.layers[name]);
  const own = new Set(names.map(name => split.layers[name]!));
  const inputs = added.filter(file => !own.has(file.id));
  const publish: Awaited<ReturnType<Store['stagePublication']>>[] = [];
  const variants: VariantRef[] = [];
  for (const name of names) {
    const id = split.layers[name]!;
    const mine = added.filter(file => file.id === id);
    const variant: VariantRef = { id, assetId: assetId(name), sourceId: conceptId, crop, pivot };
    const settings: Artwork['settings'] = { split: split.id, method: split.method, layer: name, ...note };
    if (name === 'background') {
      mine.push(...inputs);
      settings.measures = layers.measures;
    } else {
      // The layer's coverage, as every cutout keeps it.
      variant.maskId = randomUUID();
      const alpha = layers[name]!.filter((_, i) => i % 4 === 3);
      mine.push({ id: variant.maskId, bytes: await sharp(alpha, { raw: { ...source, channels: 1 } }).toColourspace('b-w').png().toBuffer() });
    }
    variants.push(variant);
    publish.push(await store.stagePublication(project, { ...assembly, variant, settings,
      references: name === 'background' ? [...new Set([conceptId, ...files.reused()])] : [conceptId],
      derivatives: name === 'background' ? inputs.map(file => file.id) : [] }, mine));
  }
  return { variants, publish };
}
