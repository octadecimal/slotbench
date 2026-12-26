import sharp from 'sharp';
import { readFile } from 'node:fs/promises';
import regions from '../studio/tours/saffron-quay.json' with { type: 'json' };

const thumbnails = new Map<string, Promise<Buffer>>();
const atlas = () => readFile(new URL('../studio/tours/saffron-quay.png', import.meta.url));

export function workbenchThumbnail(id: string) {
  if (!Object.hasOwn(regions, id)) return;
  let image = thumbnails.get(id);
  if (!image) {
    const [left, top, width, height] = regions[id as keyof typeof regions] as [number, number, number, number];
    image = atlas().then(bytes => sharp(bytes).extract({ left, top, width, height }).resize(58, 58, {
      fit: 'contain', background: '#0000',
    }).png().toBuffer());
    thumbnails.set(id, image);
  }
  return image;
}
