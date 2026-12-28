import { z } from 'zod';
import { Id } from './geometry.ts';
import { ApprovedBreakdown, SceneIdentity } from './scene.ts';
import { FrozenApproval, JobView, ConceptRequest } from './jobs.ts';
import { provisionalSymbols } from '../scene/symbols.ts';

export const StartedConcept = z.strictObject({
  project: SceneIdentity.extend({ name: z.string() }), job: JobView,
});
export type StartedConcept = z.infer<typeof StartedConcept>;

export const frameRailClearanceMessage = 'Leave room for frame rails on all four sides of the reel opening.';

/** Whether rails fit around the opening. A plan without a frame has none, so its grid placement alone counts. */
export function frameOpeningFits(plan: ApprovedBreakdown, clearance = 0) {
  const frame = plan.elements.find(item => item.kind === 'frame');
  if (frame?.kind !== 'frame') return true;
  const { opening } = plan.grid;
  const box = frame.region;
  return opening.x >= box.x + clearance && opening.y >= box.y + clearance
    && opening.x + opening.width <= box.x + box.width - clearance
    && opening.y + opening.height <= box.y + box.height - clearance;
}

export const ConceptDraft = z.strictObject({
  jobId: Id, plan: ApprovedBreakdown, references: ConceptRequest.shape.references, uncertain: z.array(Id),
}).refine(({ plan, uncertain }) => {
  const { opening, columns, rows, symbols } = plan.grid;
  return frameOpeningFits(plan)
    && columns <= opening.width && rows <= opening.height
    && symbols.every(id => provisionalSymbols.includes(id))
    && uncertain.every(id => plan.elements.some(item => item.id === id));
}, 'Check the opening, provisional symbols and regions');
export type ConceptDraft = z.infer<typeof ConceptDraft>;

export const ConceptApproval = z.strictObject({
  frozen: FrozenApproval, job: JobView.nullable(), canEdit: z.boolean(),
});
export type ConceptApproval = z.infer<typeof ConceptApproval>;
export const ConceptState = z.strictObject({
  directions: z.array(ConceptDraft), current: ConceptApproval.nullable(),
  /** The concepts that the local app made with version 5 of the concept workflow. It is read, never saved. */
  localV5: z.array(Id).exactOptional(),
});
export type ConceptState = z.infer<typeof ConceptState>;
export const EditPlan = z.strictObject({ approvalId: Id });
export const ConceptProject = z.strictObject({ requestId: Id.max(128), conceptId: Id });
