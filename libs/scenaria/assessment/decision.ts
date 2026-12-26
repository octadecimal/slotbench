import { z } from 'zod';
import { Region } from '../contracts/index.ts';

// High confidence concerns a measured property, never an artistic judgment.
const count = z.int().nonnegative();
const evidence = z.strictObject({
  pixels: count,
  edgePixels: count.optional(),
  insideOpening: z.literal(true).optional(),
});
const common = { region: Region, evidence };
const high = { ...common, confidence: z.literal('high') };

export const Finding = z.union([
  z.strictObject({ ...high, category: z.literal('hole'), action: z.literal('inpaint') }),
  z.strictObject({
    ...high, category: z.literal('blocked-cell'), action: z.literal('regenerate'),
  }),
  z.strictObject({
    ...common, category: z.enum(['unavailable', 'uncertain', 'occluded', 'residual', 'seam',
      'hole', 'rail-gap', 'smooth-patch']),
    confidence: z.literal('low'), action: z.literal('review'),
    options: z.tuple([z.literal('compare'), z.literal('retry')]),
  }),
]);
export type Finding = z.infer<typeof Finding>;

type Review = Extract<Finding, { action: 'review' }>;

export function review(category: Review['category'], region: Region, pixels = 0): Review {
  return { category, region, evidence: { pixels }, confidence: 'low',
    action: 'review', options: ['compare', 'retry'] };
}

// Stable order leaves the worker in control of ties and retry accounting.
export function prioritize(findings: readonly Finding[]): Finding[] {
  const blocker = (f: Finding) => Number(f.category === 'blocked-cell' || f.category === 'hole');
  return z.array(Finding).parse(findings).sort((a, b) => blocker(b) - blocker(a));
}
