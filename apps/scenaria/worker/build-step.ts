// What both build methods need around one step: who may publish, and how.
import { isDeepStrictEqual as equal } from 'node:util';
import { Id, type FrozenApproval, type SplitAgain } from '../../../libs/scenaria/contracts/index.ts';
import type { Snapshot, Transaction } from '../../../libs/scenaria/persistence/src/index.ts';
import { currentClaim, type Advance, type Job } from '../../../libs/scenaria/queue/index.ts';

export type Guard = (tx: Snapshot, job: Job) => FrozenApproval | SplitAgain | undefined;

export function scope(tx: Snapshot, projectId: string) {
  const row = tx.get('SELECT owner_id FROM projects WHERE id = ?', projectId);
  return { projectId, ownerId: Id.parse(row?.owner_id) };
}

export function authorized(tx: Snapshot, job: Job, guard: Guard) {
  const active = job.claim && currentClaim(tx, { ...job, claim: job.claim });
  if (!active || active.state !== 'running') return false;
  const current = guard(tx, active);
  return !!current && current.approval.projectId === job.projectId && equal(current, job.payload);
}

// Only the JSON checkpoint survives settlement. Keep staged files bound to
// the decision across a busy writer retry, even if a router recreates handlers.
const publication = Symbol('build publication');
export type BuildStep = Advance & { [publication]?: (tx: Transaction, job: Job) => void };

export function advance(state: Advance['checkpoint'], progress: number, write?: (tx: Transaction, job: Job) => void): BuildStep {
  return { kind: 'advance', progress, checkpoint: state, ...(write && { [publication]: write }) };
}

export function publishStep(tx: Transaction, job: Job, step: BuildStep): undefined {
  step[publication]?.(tx, job);
}
