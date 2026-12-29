import { z } from 'zod';
import { Dimensions, Id, Point, Region } from './geometry.ts';
import { isEdgeLayer, isFillLayer, RepairLayer, repairKind, SavedSplit, SplitMethod, SplitRepair, SplitStage, StagePictures } from '../splits/saved.ts';
import { ApprovedBreakdown } from './scene.ts';
import { EventEnvelope, JobState, OperationSteps, ShapeDrawing } from './operations.ts';
import { PickChoice, StepJob, TriesResult } from './tries.ts';

export const buildDependencyUnavailable = 'The saved workflow or a required dependency is unavailable.';

const text = z.string().max(8192).regex(/\S/);
const requestId = Id.max(128);
const attempt = z.int().positive();
const sequence = z.int().positive();
const references = z.array(Id.max(128)).max(32);
const target = { revisionId: Id, elementId: Id, variantId: Id };

export const ConceptRequest = z.strictObject({
  kind: z.literal('concept'), prompt: text, references,
  dimensions: Dimensions.refine(({ width, height }) =>
    width <= 8192 && height <= 8192 && width * height <= 16_777_216),
});
export const SubmitJob = z.strictObject({ requestId, payload: ConceptRequest });
export const ConfirmPlan = z.strictObject({
  requestId, conceptId: Id, planRevision: z.int().positive(), source: Dimensions,
  method: SplitMethod.optional(),
});
export const FrozenApproval = z.strictObject({
  kind: z.literal('build'), approval: ApprovedBreakdown, references,
  // How to split the concept. Without one, the build paints each layer from words.
  method: SplitMethod.optional(),
});
export type FrozenApproval = z.infer<typeof FrozenApproval>;
/** Splits the approved concept of a finished scene again. The scene changes only once the artist applies the result. */
export const SplitAgain = z.strictObject({ kind: z.literal('splitAgain'), approval: ApprovedBreakdown, method: SplitMethod });
export type SplitAgain = z.infer<typeof SplitAgain>;
export const SubmitSplit = z.strictObject({ requestId, method: SplitMethod });
const marks = z.array(z.strictObject({
  mode: z.enum(['keep', 'remove']), radius: z.number().positive(), points: z.array(Point).min(1),
})).min(1);
export const Refinement = z.strictObject({
  kind: z.literal('refine'), ...target,
  change: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('prompt'), prompt: text }),
    z.strictObject({ kind: z.literal('mask'), marks }),
    // A shape change the artist drew. The drawing travels with the request.
    z.strictObject({ kind: z.literal('shape'), prompt: text, drawing: ShapeDrawing }),
  ]),
});
/**
 * Corrects one layer in the split that this revision shows: its edge, or with `fill` a hidden area, where Keep
 * marks what to paint. The marks are on the concept.
 */
const repair = { revisionId: Id, ...repairKind, marks: marks.exactOptional(), tighter: z.literal(true).exactOptional() };
const fewPoints = (list: z.infer<typeof marks>) => list.reduce((n, m) => n + m.points.length, 0) <= 16384;
const validRepair = ({ marks: list, layer, fill, tighter }: {
  marks?: z.infer<typeof marks> | undefined;
  layer: z.infer<typeof RepairLayer>;
  fill?: true | undefined;
  tighter?: true | undefined;
}) => (tighter
  ? layer === 'reels' && !fill && !list
  : !!list && fewPoints(list) && (fill ? isFillLayer(layer) : isEdgeLayer(layer)));
export const RepairSplit = z.strictObject({ kind: z.literal('repairSplit'), ...repair }).refine(validRepair);
export type RepairSplit = z.infer<typeof RepairSplit>;
export const SubmitRepair = z.strictObject({ requestId, ...repair }).refine(validRepair);
export type SubmitRepair = z.infer<typeof SubmitRepair>;
export const SubmitComparison = z.strictObject({
  actionId: requestId, ...target, intent: z.enum(['appearance', 'material']), prompt: text,
});
export type SubmitComparison = z.infer<typeof SubmitComparison>;
export const ComparisonReadiness = z.strictObject({
  enabled: z.boolean(), intent: SubmitComparison.shape.intent.optional(), eligible: z.array(z.strictObject(target)), limit: z.string(),
});
function member<T extends string>(family: T) {
  return z.strictObject({ jobId: Id, requestId,
    workflow: z.strictObject({ id: z.literal(family), version: z.literal('v1') }) });
}
export const ComparisonReceipt = z.strictObject({
  request: SubmitComparison.extend({ intent: z.literal('appearance') }), members: z.tuple([member('flux-control'), member('flux-kontext')]),
}).refine(({ members: [a, b] }) => a.jobId !== b.jobId && a.requestId !== b.requestId).or(z.strictObject({
  request: SubmitComparison.extend({ intent: z.literal('material') }),
  members: z.tuple([member('flux-control')]),
}).refine(({ request, members }) => request.actionId === members[0].requestId));
export type ComparisonReceipt = z.infer<typeof ComparisonReceipt>;

export const SelectCandidate = z.strictObject({ requestId, ...target, candidateId: Id });
export const ApplyCandidate = SelectCandidate.extend({ confirmation: z.string().optional() });
export const SubmitRefinement = z.strictObject({
  requestId, payload: Refinement, workflow: z.literal('latest').optional(),
  upgradeOf: Id.optional(),
  sourceId: Id.optional(), maskId: Id.optional(),
}).refine(({ payload, sourceId, maskId }) => payload.change.kind === 'mask'
  ? !!sourceId && !!maskId && fewPoints(payload.change.marks)
  : !sourceId && !maskId);
export const RetryElement = z.strictObject({
  kind: z.literal('retryElement'), jobId: Id, elementId: Id, issueId: Id,
  upgradeOf: Id.optional(),
  strategy: z.enum(['extract', 'regenerate', 'reconstruct', 'inpaint']).optional(),
  workflow: z.literal('latest').optional(),
});
export const JobPayload = z.discriminatedUnion('kind', [
  ConceptRequest, FrozenApproval, SplitAgain, RepairSplit, Refinement, RetryElement, StepJob,
]);
export type JobPayload = z.infer<typeof JobPayload>;
export const JobControl = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.enum(['pause', 'resume', 'cancel']) }),
  z.strictObject({ kind: z.literal('dismiss'), attempt }),
  z.strictObject({ kind: z.literal('retry'), attempt, acknowledged: z.literal(true) }),
  RetryElement.omit({ jobId: true }).extend({ requestId }),
]);
export type JobControl = z.infer<typeof JobControl>;

// Public result references are intentionally independent of private worker checkpoints.
export const JobResult = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('concept'), conceptId: Id, thumbnailId: Id.optional() }),
  z.strictObject({ kind: z.literal('buildPreview'), previews: z.array(Id).min(1) }),
  z.strictObject({ kind: z.literal('splitStage'), stage: SplitStage, pictures: StagePictures }),
  z.strictObject({ kind: z.literal('build'), revisionId: Id, previews: z.array(Id), split: SavedSplit.optional() }),
  // One candidate for every layer and the reel mask at once.
  z.strictObject({ kind: z.literal('split'), split: SavedSplit }),
  // The same for a split with a corrected edge or a filled area.
  SplitRepair.extend({ kind: z.literal('repair') }),
  z.strictObject({ kind: z.literal('candidate'), elementId: Id, variantId: Id }),
  TriesResult,
]);
export type JobResult = z.infer<typeof JobResult>;
export const JobView = z.strictObject({
  id: Id, requestId: Id, comparisonId: requestId.optional(), state: JobState, progress: z.number().min(0).max(1),
  refinementElementId: Id.optional(),
  pauseRequested: z.boolean(), attempt, warning: z.string().nullable(), result: JobResult.nullable(),
});
export type JobView = z.infer<typeof JobView>;

export const LiveJobProgress = z.strictObject({
  projectId: Id,
  jobs: z.array(z.strictObject({ jobId: Id, attempt, stage: z.literal('concept'), steps: OperationSteps.optional() })),
});
export type LiveJobProgress = z.infer<typeof LiveJobProgress>;

const issue = { issueId: Id, elementId: Id, region: Region.optional(), text };
export const ChatMessage = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('prompt'), prompt: text, elementId: Id.optional() }),
  z.strictObject({ kind: z.literal('action'), action: z.union([
    JobControl, z.strictObject({ kind: z.literal('build'), approvalId: Id }),
    z.strictObject({ kind: z.literal('splitAgain'), method: SplitMethod }),
    z.strictObject({ kind: z.literal('repairSplit'), revisionId: Id, ...repairKind }),
    z.strictObject({ kind: z.literal('refine'), ...target }),
    SelectCandidate.extend({ kind: z.literal('select') }),
    z.strictObject({ kind: z.literal('step'), step: z.string().trim().min(1).max(128), firstJobId: Id.optional() }),
    z.strictObject({ kind: z.literal('pickTry'), requestId, firstJobId: Id, choice: PickChoice }),
  ]) }),
  z.strictObject({ kind: z.literal('issue'), ...issue }),
  z.strictObject({ kind: z.literal('comparisonIssue'), ...issue }),
  z.strictObject({ kind: z.enum(['director', 'summary']), text }),
]);
export type ChatMessage = z.infer<typeof ChatMessage>;
export const ChatEntry = z.strictObject({
  sequence, jobId: Id, requestId: Id, comparisonId: requestId.optional(), attempt, message: ChatMessage,
});
export const ChatPage = z.strictObject({
  entries: z.array(ChatEntry), before: sequence.nullable(),
});
const ComparisonIssueEntry = ChatEntry.extend({
  comparisonId: requestId, message: z.strictObject({ kind: z.literal('comparisonIssue'), ...issue }),
});
export const JobSnapshot = z.strictObject({
  projectId: Id, jobs: z.array(JobView), comparisons: z.array(ComparisonReceipt).optional(),
  comparisonIssues: z.array(ComparisonIssueEntry).optional(),
  chat: ChatPage, cursor: z.int().nonnegative(),
}).refine(({ comparisons = [], comparisonIssues = [], jobs, chat }) => {
  // A reconnect may include only part of Chat, but always has the full job list.
  const members = new Map<string, { actionId: string; requestId: string }>();
  const actions = new Set<string>();
  for (const { request: { actionId }, members: pair } of comparisons) {
    if (actions.has(actionId)) return false;
    actions.add(actionId);
    for (const { jobId, requestId } of pair) {
      if (members.has(jobId)) return false;
      members.set(jobId, { actionId, requestId });
    }
  }
  function matches(id: string, request: string, action: string | undefined) {
    const link = members.get(id);
    return link ? action === link.actionId && request === link.requestId : action === undefined;
  }
  const seen = new Set<string>();
  for (const job of jobs) {
    if (!matches(job.id, job.requestId, job.comparisonId)) return false;
    if (job.comparisonId) seen.add(job.id);
  }
  return seen.size === members.size && chat.entries.every(e => matches(e.jobId, e.requestId, e.comparisonId))
    && comparisonIssues.every(e => seen.has(e.jobId) && matches(e.jobId, e.requestId, e.comparisonId));
}, 'Incomplete comparison snapshot');
export type JobSnapshot = z.infer<typeof JobSnapshot>;
export const ProjectEvent = EventEnvelope.extend({
  event: z.discriminatedUnion('type', [
    ...EventEnvelope.shape.event.options,
    z.strictObject({ type: z.literal('concept'), conceptId: Id, planRevision: z.int().positive() }),
    z.strictObject({ type: z.literal('chat'), ...ChatEntry.omit({ sequence: true }).shape }),
    z.strictObject({ type: z.literal('result'), jobId: Id, result: JobResult }),
  ]),
});
export type ProjectEvent = z.infer<typeof ProjectEvent>;
