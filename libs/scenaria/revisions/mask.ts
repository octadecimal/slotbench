import sharp from 'sharp';
import type { artworkStore } from '../artwork/index.ts';

// Verify the immutable project file before entering the synchronous write
// transaction. Asset names, dimensions and derivative links alone prove no color.
export async function verifiedReelMask(store: ReturnType<typeof artworkStore>, project: string, id: string) {
  const { bytes } = await store.read(project, id);
  const data = await sharp(bytes).toColourspace('srgb').ensureAlpha().raw().toBuffer();
  for (let i = 0; i < data.length; i += 4) {
    if (data[i] !== data[i + 1] || data[i] !== data[i + 2] || data[i + 3] !== 255) return;
  }
  return id;
}
