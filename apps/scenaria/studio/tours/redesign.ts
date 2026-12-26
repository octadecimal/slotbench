import type { ChatMessage } from '../../../../libs/scenaria/contracts/index.ts';
import { harborScene } from './saffron-quay.ts';
import type { SampleInput, SampleJob } from './sample.ts';

const done = (id: string, result: NonNullable<SampleJob['result']>): SampleJob =>
  ({ id, requestId: id, result, state: 'completed', attempt: 1, pauseRequested: false, progress: 1, warning: null });
const says = (jobId: string, ...messages: (ChatMessage | string)[]) => messages.map(message =>
  ({ jobId, message: typeof message === 'string' ? { kind: 'summary' as const, text: message } : message }));

/** Redesign a prop: Saffron Quay with its stone urn as built, and a bronze one ready for any new look. */
export function redesignSample(pictures: SampleInput['pictures']): SampleInput {
  const scene = harborScene();
  return {
    name: 'Saffron Quay', scene, conceptId: 'harbor-concept', pictures,
    jobs: [
      done('concept-1', { kind: 'concept', conceptId: 'painting' }),
      done('concept-2', { kind: 'concept', conceptId: 'harbor-concept' }),
      done('build', { kind: 'build', revisionId: scene.revisionId, previews: [] }),
    ],
    chat: [
      ...says('concept-1', { kind: 'prompt', prompt: 'A harbor shrine at dusk for a 5 × 3 slot. Paper lanterns on both sides of a brass reel frame, a stone urn on the quay, warm light against a teal sea.' },
        'Concept 1 is ready to review.'),
      ...says('concept-2', { kind: 'prompt', prompt: 'Make the sky moodier and keep the lanterns as the warmest thing in the scene.' },
        'Concept revised. The sky is deeper and the lantern glow is unchanged.',
        'Build plan: background, frame, reels and four props.'),
      ...says('build', { kind: 'action', action: { kind: 'build', approvalId: 'draft-1' } }, 'Background generated.',
        'Brass frame extracted.', 'Reels placed, 5 × 3.', 'Left lantern extracted.', 'Right lantern extracted.',
        'Stone urn extracted.', 'Title sign extracted.', 'Build complete. Seven elements are ready to edit.'),
    ],
    // Only a new look was prepared. A drawn shape or a marked cutout has no result here.
    result: ({ elementId, change }) => elementId === 'urn' && change.kind === 'prompt'
      ? { picture: pictures.get('comparison-2-flux-control-result')! } : undefined,
  };
}
