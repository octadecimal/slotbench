import { changesBetween, sameJson } from '../../../../libs/scenaria/revisions/changes.ts';
import { arrangedUrn, loweredLantern } from './history-steps.ts';
import { redesignSample } from './redesign.ts';
import type { SampleInput, SampleJob, SamplePoint } from './sample.ts';

type Pictures = SampleInput['pictures'];
const day = 86_400_000;

/** The title sign, a little warmer: the newer work that the urn's old prompt is found under. */
function warmer(pictures: Pictures) {
  // A byte array wraps what doesn't fit, which would turn the brightest pixels dark.
  return pictures.get('sign-1')!.map((value, i) => Math.min(255, value * (i % 4 === 0 ? 1.2 : i % 4 === 1 ? 1.05 : 1)));
}

/**
 * Find earlier work: Saffron Quay with a bronze urn that was made and never applied, and a named
 * snapshot from before two props were moved and the title sign was locked.
 */
export function historySample(pictures: Pictures): SampleInput {
  const quay = redesignSample(pictures);
  const opening = { ...quay.scene, revisionId: 'opening' };
  const scene = structuredClone(opening);
  scene.revisionId = 'arranged';
  const { placements } = scene.layouts.landscape;
  Object.assign(placements.urn!, arrangedUrn);
  placements.right!.position.y += loweredLantern;
  scene.hierarchy.elements.find(element => element.id === 'sign')!.lock = 'all';

  const history: SamplePoint[] = [
    { commandId: 'build', kind: 'prompt', promptId: 'build', changes: [], at: Date.now() - 2 * day, scene: opening },
    { commandId: 'opening', kind: 'named', name: 'Opening layout', changes: [], at: Date.now() - 2 * day, scene: opening },
    { commandId: 'arrange', kind: 'manual', at: Date.now() - day, scene, changes: [
      ...changesBetween(opening, scene, sameJson),
      { target: 'sign', edit: { type: 'SetLock', lock: 'all' } }] },
  ];
  const redesigns = [
    { id: 'bronze', elementId: 'urn', name: 'Stone urn', prompt: 'Give the urn a weathered bronze finish',
      picture: pictures.get('comparison-2-flux-control-result')! },
    { id: 'glow', elementId: 'sign', name: 'Title sign', prompt: 'Make the title sign glow warmer', picture: warmer(pictures) },
  ];
  return {
    ...quay, scene, history,
    jobs: [...quay.jobs, ...redesigns.map(({ id, elementId, prompt, picture }): SampleJob => ({
      id, requestId: id, state: 'completed', attempt: 1, pauseRequested: false, progress: 1, warning: null,
      made: { result: { picture }, request: { elementId, change: { kind: 'prompt', prompt },
        original: scene.variants.find(variant => variant.id === elementId + '-1')! } },
    }))],
    chat: [...quay.chat, ...redesigns.flatMap(({ id, elementId, name, prompt }) => [
      { jobId: id, message: { kind: 'prompt' as const, prompt, elementId } },
      { jobId: id, message: { kind: 'summary' as const, text: name + ' variant is ready.' } },
    ])],
  };
}
