// Compare props painted from the concept with today's. Trial code: the app never imports it.
import { assessLayer, type Subject } from '../worker/build-art.ts';
import { propDirection, readDirection } from '../worker/directions.ts';
import type { ApprovedBreakdown, Dimensions, OperationResult, Region } from '../../../libs/scenaria/contracts/index.ts';
import { lightingClearance } from '../../../libs/scenaria/provider/masks.ts';

export type Side = 'left' | 'right';

// Elements keep the names a new concept gives them, so each request reads its object from the prompt.
export const defaultNames: Readonly<Record<Side, string>> = Object.freeze({ left: 'Left subject', right: 'Right subject' });

/**
 * What Kontext is told to keep: the phrase the app reads from the prompt for
 * that side, or the main foreground object when the prompt names none.
 */
export function objectPhrase(artDirection: string, side: Side) {
  const direction = readDirection(artDirection), name = direction[side] ?? direction.pair;
  return name ? 'the ' + name.replace(/^(?:an?|the|one) /i, '') : 'the main foreground object';
}

/**
 * Both requests for one prop. Today's is the app's own. Kontext sees the
 * concept crop and is told what to keep. Only a prop the crop cuts off is asked
 * to complete anything.
 */
export function propRequests(side: Side, region: Region, artDirection: string, cutOff = false) {
  const object = objectPhrase(artDirection, side);
  return {
    // The left prop is the first in a new concept's breakdown, which the app treats as the primary one.
    today: propDirection({ name: defaultNames[side], region }, artDirection, side === 'left'),
    kontext: `Replace everything around ${object} with a plain flat light gray background. `
      + `Keep ${object} exactly as it is, with the same colors, shading, lighting and painted style.`
      + (cutOff ? ' Complete the part that is cut off.' : ''),
  };
}

/** Props paint at today's size, not the 1024 px of the frame comparison. */
export const longSide = 768;

type Finished = { dimensions: Dimensions; rgba: Uint8Array; effects?: { shadow: Uint8Array; glow: Uint8Array } | undefined };

/**
 * The build's own check of a finished prop, which the shared runner leaves out.
 * It rejects a prop that enters the reel opening and warns when the crop may
 * clip the glow or shadow. The evidence is what the app records for a
 * `flux-artwork` prop.
 */
export function checkProp(source: Dimensions, opening: Region, region: Region, { dimensions, rgba, effects }: Finished) {
  const alpha = rgba.filter((_, i) => i % 4 === 3);
  const crop = { source, region, output: dimensions };
  const layer = { variant: { crop, alpha, effects }, lighting: 'silhouette-v1', lightingClearance: lightingClearance(alpha, dimensions) };
  const subject = { id: 'prop', name: 'Prop', kind: 'prop', region } as Subject;
  const assessed = assessLayer({ source, grid: { opening } } as ApprovedBreakdown, subject,
    { dimensions, rgba, layer } as unknown as OperationResult);
  return assessed ? { accepted: true as const, pivot: assessed.pivot, warnings: assessed.issues.map(({ text }) => text) }
    : { accepted: false as const, rejected: 'The build\'s layer check rejected the prop' };
}
