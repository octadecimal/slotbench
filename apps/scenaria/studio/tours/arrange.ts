import { redesignSample } from './redesign.ts';
import type { SampleInput } from './sample.ts';

/** Arrange the scene: the same Saffron Quay as built. It asks for nothing, so no result is prepared. */
export function arrangeSample(pictures: SampleInput['pictures']): SampleInput {
  return { ...redesignSample(pictures), result: () => undefined };
}
