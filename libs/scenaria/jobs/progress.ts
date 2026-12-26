import { OperationSteps, type LiveJobProgress } from '../contracts/index.ts';
import type { Snapshot, Transaction } from '../persistence/src/index.ts';
import type { Claim } from '../queue/index.ts';

export function writeLiveSteps(tx: Transaction, job: Claim, value: OperationSteps | null) {
  const parsed = OperationSteps.nullable().safeParse(value);
  if (!parsed.success) return;
  const steps = parsed.data;
  tx.run(`UPDATE worker_jobs SET live_steps=?
    WHERE project=? AND id=? AND state='running' AND job ->> '$.claim'=? AND job ->> '$.attempt'=?
      AND (live_steps IS NULL OR ? IS NULL OR (live_steps ->> '$.total'=? AND live_steps ->> '$.step'<?))`,
    steps ? JSON.stringify(steps) : null, job.projectId, job.id, job.claim, job.attempt,
    steps?.step ?? null, steps?.total ?? null, steps?.step ?? null);
}

export function readLiveProgress(tx: Snapshot, projectId: string): LiveJobProgress {
  const jobs = tx.all(`SELECT id, job ->> '$.attempt' AS attempt, live_steps FROM worker_jobs
    WHERE project=? AND state='running' AND job ->> '$.payload.kind'='concept' ORDER BY id`, projectId)
    .map(row => ({
      jobId: String(row.id), attempt: Number(row.attempt), stage: 'concept' as const,
      ...(typeof row.live_steps === 'string' && { steps: OperationSteps.parse(JSON.parse(row.live_steps)) }),
    }));
  return { projectId, jobs };
}
