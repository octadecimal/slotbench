import { z } from 'zod';
import { ApprovedBreakdown, FrozenApproval, Id, JobView, SceneIdentity, SubmitJob } from '../../../../libs/scenaria/contracts/index.ts';
import { JobHttpError } from '../../../../libs/scenaria/job-client/index.ts';
import { SplitMethod } from '../../../../libs/scenaria/splits/saved.ts';
import { BuildRefused } from '../concept/plan.ts';

export const Session = z.strictObject({
  account: z.strictObject({ id: Id, username: z.string() }).nullable(),
  csrfToken: z.string().min(1),
  generationDisabled: z.literal(true).optional(),
  localMaterialRouting: z.literal(true).optional(),
  splitMethods: z.literal(true).optional(),
});
export type Session = z.infer<typeof Session>;
export const Project = SceneIdentity.extend({ name: z.string() });
export type Project = z.infer<typeof Project>;
export const Created = z.strictObject({ project: Project, job: JobView });

// The concept endpoints ship separately. Keep the response adapters at the HTTP boundary.
export const Draft = z.strictObject({
  jobId: Id, plan: ApprovedBreakdown, references: z.array(Id), uncertain: z.array(Id),
});
export type Draft = z.infer<typeof Draft>;
export const Approval = z.strictObject({
  frozen: FrozenApproval, job: JobView.nullable(), canEdit: z.boolean(),
});
export const Concepts = z.strictObject({ directions: z.array(Draft), current: Approval.nullable() });
export type Concepts = z.infer<typeof Concepts>;

export function conceptRequest(prompt: string, requestId: string) {
  return SubmitJob.parse({ requestId, payload: {
    kind: 'concept', prompt, dimensions: { width: 1152, height: 672 }, references: [],
  } });
}

// Any other conflict means that this page is out of date.
const MissingModel = z.object({ missing: SplitMethod, message: z.string() });

export async function request(path: string, signal: AbortSignal, csrf?: string, body?: unknown) {
  const response = await fetch(path, {
    mode: 'same-origin', cache: 'no-store', signal,
    ...(csrf && {
      method: body === undefined ? 'DELETE' : 'POST',
      keepalive: body === undefined && path === '/session',
      headers: { 'X-CSRF-Token': csrf, ...(body !== undefined && { 'Content-Type': 'application/json' }) },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    }),
  });
  if (!response.ok) {
    const missing = response.status === 409 && MissingModel.safeParse(await response.json().catch(() => undefined));
    if (missing && missing.success) throw new BuildRefused(missing.data.message);
    throw new JobHttpError(response.status);
  }
  return response;
}

export function denied(error: unknown) {
  return error instanceof JobHttpError && [401, 403, 404].includes(error.status);
}

export async function read<T>(path: string, schema: z.ZodType<T>, signal: AbortSignal, csrf?: string, body?: unknown) {
  const active = body === undefined ? signal : AbortSignal.any([signal, AbortSignal.timeout(5000)]);
  const response = await request(path, active, csrf, body);
  const data = schema.parse(await response.json());
  active.throwIfAborted();
  return data;
}

export function readSession(signal: AbortSignal) {
  return read('/session', Session, AbortSignal.any([signal, AbortSignal.timeout(5000)]));
}
