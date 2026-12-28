import { splitLayers, type Picture } from '../../../../libs/scenaria/concept-layers/index.ts';
import type { Region } from '../../../../libs/scenaria/contracts/index.ts';
import { harborScene } from './saffron-quay.ts';
import type { SampleInput } from './sample.ts';

type Pictures = SampleInput['pictures'];

const { layouts: { landscape: { size } }, grid: { opening }, variants } = harborScene();
/** The concept's size, and the area inside its frame. */
export { size as quaySize, opening as quayReelArea };
const place = (id: string) => variants.find(variant => variant.assetId === id)!.crop.region;
/** Around each object with its cord, glow, shadow and reflection. Elsewhere the concept differs from the scenery only by specks. */
const around: readonly Region[] = [
  { x: 0, y: 0, width: 350, height: 510 }, { x: 1250, y: 0, width: 350, height: 510 }, { x: 560, y: 0, width: 480, height: 160 },
  { x: 100, y: 660, width: 200, height: 60 }, { x: 1270, y: 660, width: 270, height: 220 },
];
/** The concept has the bronze urn. */
const cutouts = { sign: 'sign-1', left: 'left-1', right: 'right-1', urn: 'comparison-2-flux-control-result' };

function each({ x, y, width, height }: Region, visit: (pixel: number, own: number) => void) {
  for (let row = 0; row < height; row++) for (let column = 0; column < width; column++) {
    visit((y + row) * size.width + x + column, row * width + column);
  }
}

function split(pictures: Pictures) {
  const count = size.width * size.height;
  const concept = pictures.get('harbor-concept')!, plate = pictures.get('plate-1')!, brass = pictures.get('frame-1')!;
  const picture = (pixels: Uint8Array): Picture => ({ ...size, pixels });

  // The scenery stops short of the picture's edge, so its own edge goes on to it.
  const scenery = new Uint8Array(count * 4), { x: left, y: top, width, height } = place('plate');
  each({ x: 0, y: 0, ...size }, pixel => {
    const column = Math.min(width - 1, Math.max(0, pixel % size.width - left));
    const row = Math.min(height - 1, Math.max(0, Math.floor(pixel / size.width) - top));
    const from = (row * width + column) * 4;
    scenery.set(plate.subarray(from, from + 3), pixel * 4);
    scenery[pixel * 4 + 3] = 255;
  });

  const frame = new Uint8Array(count), fill = new Uint8Array(count * 4), bare = scenery.slice();
  each(place('frame'), (pixel, own) => {
    fill.set(brass.subarray(own * 4, own * 4 + 4), pixel * 4);
    const alpha = frame[pixel] = brass[own * 4 + 3]!;
    for (let c = 0; c < 3; c++) {
      bare[pixel * 4 + c] = Math.round((brass[own * 4 + c]! * alpha + bare[pixel * 4 + c]! * (255 - alpha)) / 255);
    }
  });
  const reel = new Uint8Array(count);
  each(opening, pixel => {
    reel[pixel] = 255 - frame[pixel]!;
    if (reel[pixel]) bare.set(concept.subarray(pixel * 4, pixel * 4 + 4), pixel * 4);
  });

  const foreground = new Uint8Array(count);
  // The least cover with which some color over the scenery gives the concept's.
  for (const region of around) each(region, pixel => {
    if (reel[pixel]) return;
    // The brass is bright, so there a slight difference would need a solid speck.
    const slight = frame[pixel] ? 24 : 5;
    for (let c = 0; c < 3; c++) {
      const from = bare[pixel * 4 + c]!, to = concept[pixel * 4 + c]!;
      if (Math.abs(to - from) < slight) continue;
      foreground[pixel] = Math.max(foreground[pixel]!, Math.ceil(255 * (to > from ? (to - from) / (255 - from) : (from - to) / from)));
    }
  });
  for (const [id, cutout] of Object.entries(cutouts)) {
    const art = pictures.get(cutout)!;
    each(place(id), (pixel, own) => { if (!reel[pixel]) foreground[pixel] = Math.max(foreground[pixel]!, art[own * 4 + 3]!); });
  }

  const input = { concept: picture(concept), foreground: picture(foreground), background: picture(scenery),
    frame: { coverage: picture(frame), fill: picture(fill) } };
  const { background, frame: rim, foreground: front, measures } = splitLayers({ ...input, reelMask: picture(reel) });
  // As the app saves a mask: gray, and opaque.
  const area = new Uint8Array(count * 4).fill(255);
  reel.forEach((value, pixel) => area.fill(value, pixel * 4, pixel * 4 + 3));
  return { measures, pictures: { 'quay-bare': bare, 'quay-reel-area': area, 'quay-background': background, 'quay-frame': rim!, 'quay-foreground': front } };
}

const splits = new WeakMap<Pictures, ReturnType<typeof split>>();
/** Saffron Quay's concept split into layers. It is done once for its pictures and shared. Never write to these bytes. */
export function quaySplit(pictures: Pictures) {
  const known = splits.get(pictures) ?? split(pictures);
  splits.set(pictures, known);
  return known;
}
