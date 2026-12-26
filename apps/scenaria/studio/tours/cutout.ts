import { hung } from './cutout-steps.ts';
import { redesignSample } from './redesign.ts';
import { harborScene } from './saffron-quay.ts';
import type { SampleInput } from './sample.ts';

type Pictures = SampleInput['pictures'];

/** The right lantern cut out badly: a strip of the concept came with its tassel, and a corner of the tassel is missing. */
export function roughLantern(pictures: Pictures) {
  const { source, region, output: { width, height } } = harborScene().variants.find(({ id }) => id === 'right-1')!.crop;
  const rgba = pictures.get('right-1')!.slice(), concept = pictures.get('harbor-concept')!;
  const whole = (x: number, y: number) => rgba[4 * (y * width + x) + 3] === 255;
  // From the top of the tassel to its end, up to the tassel's own edge.
  for (let y = 356; y < 418; y++) {
    for (let x = Math.round(69 + 4 * Math.sin(y / 7) + 2 * Math.sin(y / 3)); x < width / 2 && !whole(x, y); x++) {
      const from = 4 * ((y + region.y) * source.width + x + region.x);
      rgba.set(concept.subarray(from, from + 4), 4 * (y * width + x));
    }
  }
  for (let y = 380; y < height; y++) {
    for (let x = width / 2; x < width; x++) {
      if (Math.hypot(x - 135, y - 406) < 15 + 1.5 * Math.sin(y / 2)) rgba[4 * (y * width + x) + 3] = 0;
    }
  }
  return { width, height, rgba };
}

/** Fix a cutout: Saffron Quay with its right lantern cut out badly and flagged. The clean one is the result for any marks. */
export function cutoutSample(pictures: Pictures): SampleInput {
  const quay = redesignSample(pictures);
  // It hangs lower than in the concept, where the strip would match the hills behind it.
  const { position } = quay.scene.layouts.landscape.placements.right!;
  position.y += hung;
  return {
    ...quay, pictures: new Map([...pictures, ['right-1', roughLantern(pictures).rgba]]),
    // It reaches below the tassel, so that the divider's handle, in the middle, doesn't cover it.
    chat: [...quay.chat, { jobId: 'build', message: { kind: 'issue', issueId: 'tassel', elementId: 'right',
      region: { x: position.x - 60, y: position.y + 130, width: 120, height: 210 }, text: 'Check the edge around the tassel.' } }],
    result: (request, held) => request.elementId === 'right' && request.change.kind === 'mask'
      ? { picture: pictures.get('right-1')! } : quay.result(request, held),
  };
}
