import sheet from './saffron-quay.png';
import regions from './saffron-quay.json' with { type: 'json' };

let decoded: Promise<ReadonlyMap<string, Uint8Array>> | undefined;

async function decode() {
  const image = new Image();
  image.src = sheet;
  await image.decode();
  const surface = document.createElement('canvas');
  const context = surface.getContext('2d', { willReadFrequently: true })!;
  const pictures = new Map<string, Uint8Array>();
  for (const [id, region] of Object.entries(regions)) {
    const [x, y, width, height] = region as [number, number, number, number];
    surface.width = width;
    surface.height = height;
    context.drawImage(image, x, y, width, height, 0, 0, width, height);
    pictures.set(id, new Uint8Array(context.getImageData(0, 0, width, height).data.buffer));
  }
  // The scene's layers name the concept as their source picture.
  pictures.set('painting', pictures.get('harbor-concept')!);
  return pictures;
}

/** The width and height a picture was drawn at. */
export function pictureSize(id: string) {
  const [, , width, height] = (regions as Record<string, number[]>)[id]!;
  return { width: width!, height: height! };
}

/** Saffron Quay's artwork, decoded once and shared by every sample. Never write to these bytes. */
export function saffronPictures() {
  return decoded ??= decode().catch(error => {
    decoded = undefined;
    throw error;
  });
}
