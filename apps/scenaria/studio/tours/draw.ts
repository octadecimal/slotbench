import type { VariantRef } from '../../../../libs/scenaria/contracts/index.ts';
import { redraw, shapeRoom, widestStretch } from '../../../../libs/scenaria/shapes/index.ts';
import { basePicture, defaultPart } from '../live/cutout.ts';
import { widened } from './draw-steps.ts';
import { redesignSample } from './redesign.ts';
import type { SampleInput, SampleRequest, SampleResult } from './sample.ts';

type Pictures = SampleInput['pictures'];
type Crop = VariantRef['crop'];

/** Lay a prop's picture over a whole source picture, where its crop was cut from. */
function lay(source: Uint8Array, { source: { width }, region, output }: Crop, picture: Uint8Array, within = region) {
  for (let y = within.y; y < within.y + within.height; y++) {
    for (let x = within.x; x < within.x + within.width; x++) {
      const from = 4 * ((y - region.y) * output.width + x - region.x), to = 4 * (y * width + x);
      const cover = picture[from + 3]! / 255;
      for (let c = 0; c < 3; c++) source[to + c] = Math.round(source[to + c]! * (1 - cover) + picture[from + c]! * cover);
    }
  }
  return source;
}

/** A drawing as its own result: the same pixels the drawing step shows, in the room it was drawn in. */
function drawn({ change, original }: SampleRequest, pictures: Pictures): SampleResult | undefined {
  if (change.kind !== 'shape') return;
  const { room, ops } = change.drawing;
  const base = basePicture(original, room, pictures);
  if (!base) return;
  const { rgba, alpha } = redraw(base, ops, room);
  alpha.forEach((value, i) => { rgba[i * 4 + 3] = value; });
  const { crop: { source, region, output }, pivot, sourceId } = original;
  const crop = { source, region: room, output: { width: room.width, height: room.height } };
  return { picture: rgba, crop, source: lay(pictures.get(sourceId)!.slice(), crop, rgba),
    // The prop stays where it stands, as it does when it is really painted.
    pivot: { x: region.x + pivot.x * region.width / output.width - room.x, y: region.y + pivot.y * region.height / output.height - room.y } };
}

/** Draw a shape change: Saffron Quay with its stone urn as built, where every drawing becomes its own result. */
export function drawSample(pictures: Pictures): SampleInput {
  const quay = redesignSample(pictures);
  const cut = (id: string) => quay.scene.variants.find(variant => variant.id === id)!;
  const urn = cut('urn-1').crop;
  // A drawing starts from the source picture. The sheet's concept already shows the urn in bronze, so put the stone one back.
  const source = lay(pictures.get('harbor-concept')!.slice(), cut('plate-1').crop, pictures.get('plate-1')!, urn.region);
  lay(source, urn, pictures.get('urn-1')!);
  return {
    ...quay, pictures: new Map([...pictures, ['painting', source], ['harbor-concept', source]]),
    async result(request, held) {
      const { change, original } = request;
      if (change.kind === 'shape') return drawn(request, held);
      // The bronze urn has the shape it was built with, so it doesn't fit one that was drawn wider.
      const made = original.crop.output.width === urn.output.width ? await quay.result(request, held) : undefined;
      return made && { ...made, source: lay(source.slice(), urn, made.picture) };
    },
  };
}

/** What the tour itself draws, for its opening card. */
export function widerUrn(pictures: Pictures) {
  const sample = drawSample(pictures);
  const { room } = shapeRoom(sample.scene, 'urn')!;
  const original = sample.scene.variants.find(({ id }) => id === 'urn-1')!;
  const box = defaultPart(basePicture(original, room, sample.pictures)!, room)!;
  const width = Math.round(box.width + widened * (widestStretch(room, box) - box.width));
  const { picture: rgba } = drawn({ elementId: 'urn', original, change: { kind: 'shape', prompt: 'Wider',
    drawing: { room, ops: [{ tool: 'stretch', box, width }] } } }, sample.pictures)!;
  return { width: room.width, height: room.height, rgba };
}
