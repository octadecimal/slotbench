import type { BuiltScene, ComparisonReceipt, JobSnapshot, JobView } from '../../../../libs/scenaria/contracts/index.ts';
import { groupComparisonPrompts } from '../../../../libs/scenaria/job-client/index.ts';

type ChatPage = JobSnapshot['chat'];
type ChatEntry = ChatPage['entries'][number];
export type ReviewedMethod = { actionId: string; jobId: string };
type Phase = 'concept' | 'build' | 'redesign';
type Warning = ChatEntry & { message: Extract<ChatEntry['message'], { kind: 'comparisonIssue' }> };
type MethodMember = ComparisonReceipt['members'][number];

function isWarning(entry: ChatEntry): entry is Warning {
  return entry.message.kind === 'comparisonIssue';
}

function methodState(
  actionId: string, member: MethodMember, job: JobView | undefined, elementId: string, activeVariant: string | undefined,
  activity: ChatEntry[], warnings: Warning[], reviewed: ReviewedMethod | undefined,
) {
  const result = job?.result;
  const candidate = job?.state === 'completed' && result?.kind === 'candidate' && result.elementId === elementId
    ? result : undefined;
  return {
    member, job, candidate, activity, warnings,
    availability: candidate ? 'ready' as const : !job || job.state === 'completed' ? 'unavailable' as const : job.state,
    live: !!candidate && candidate.variantId === activeVariant,
    saved: !!candidate,
    viewed: !!candidate && reviewed?.actionId === actionId && reviewed.jobId === member.jobId,
  };
}

export type ComparisonMethod = ReturnType<typeof methodState>;
export type ConversationComparison = {
  key: string;
  receipt: ComparisonReceipt;
  original: { variantId: string; live: boolean };
  methods: ComparisonMethod[];
};
export type ConversationEntry = { key: string; sequence: number; phase: Phase | undefined } & (
  { kind: 'entry'; entry: ChatEntry } | { kind: 'comparison'; comparison: ConversationComparison }
);

function resultPhase(result: JobView['result']): Phase | undefined {
  switch (result?.kind) {
    case 'concept': return 'concept';
    case 'build':
    case 'splitStage':
    case 'split':
    case 'buildPreview': return 'build';
    case 'repair':
    case 'candidate': return 'redesign';
  }
}

function actionPhase(message: ChatEntry['message']): Phase | undefined {
  if (message.kind !== 'action') return;
  switch (message.action.kind) {
    case 'build':
    case 'splitAgain': return 'build';
    case 'refine':
    case 'repairSplit':
    case 'select': return 'redesign';
  }
}

// Supply the combined pages for one project. Paging and reconnect state remain with the caller.
export function projectConversation(
  snapshot: JobSnapshot, pages: readonly ChatPage[], scene: BuiltScene, reviewed?: ReviewedMethod,
) {
  const jobs = new Map(snapshot.jobs.map(job => [job.id, job]));
  const activeVariants = new Map(scene.hierarchy.elements.flatMap(element =>
    'variantId' in element ? [[element.id, element.variantId] as const] : []));
  const raw = [...new Map(pages.flatMap(page => page.entries.map(entry => [entry.sequence, entry] as const))).values()]
    .sort((a, b) => a.sequence - b.sequence);
  const logical = groupComparisonPrompts(raw).filter(entry => !isWarning(entry));
  const activity = Map.groupBy(logical.filter(entry => entry.message.kind !== 'prompt'), entry => entry.jobId);

  const warnings = Map.groupBy([...snapshot.comparisonIssues ?? [], ...raw.filter(isWarning)], entry => entry.jobId);
  const comparisons = new Map<string, ConversationComparison>();
  for (const receipt of snapshot.comparisons ?? []) {
    const { actionId, elementId, variantId } = receipt.request;
    const active = activeVariants.get(elementId);
    const methods = receipt.members.map(member => {
      const issues = warnings.get(member.jobId) ?? [];
      const unique = new Map(issues.map(entry => [entry.message.issueId, entry]));
      return methodState(actionId, member, jobs.get(member.jobId), elementId, active, activity.get(member.jobId) ?? [],
        [...unique.values()].sort((a, b) => a.sequence - b.sequence), reviewed);
    });
    comparisons.set(actionId, { key: 'comparison:' + actionId, receipt, original: { variantId, live: variantId === active }, methods });
  }

  // An explicit action can classify other rows for the same job when there is no result yet.
  const phases = new Map<string, Phase>();
  for (const entry of logical) {
    const phase = actionPhase(entry.message);
    if (phase) phases.set(entry.jobId, phase);
  }
  const placed = new Set<string>();
  const entries = logical.map((entry): ConversationEntry => {
    const { sequence, comparisonId, message, jobId } = entry;
    const comparison = comparisonId ? comparisons.get(comparisonId) : undefined;
    if (message.kind === 'prompt' && comparison) {
      placed.add(comparison.key);
      return { kind: 'comparison', key: comparison.key, sequence, phase: 'redesign', comparison };
    }
    // Approval closes Concept. Subsequent rows from the same job belong to Build.
    const phase = message.kind === 'action' && message.action.kind === 'build' ? 'concept'
      : comparison ? 'redesign' : actionPhase(message) ?? resultPhase(jobs.get(jobId)?.result ?? null) ?? phases.get(jobId);
    return { kind: 'entry', key: 'entry:' + sequence, sequence, phase, entry };
  });
  return {
    entries, comparisons,
    earlierComparisons: {
      label: 'Earlier comparisons',
      comparisons: [...comparisons.values()].filter(comparison => !placed.has(comparison.key)),
    },
  };
}
