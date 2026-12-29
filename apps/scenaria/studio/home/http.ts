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
  tighterEdge: z.literal(true).optional(),
  wholeGame: z.literal(true).optional(),
  sceneLighting: z.literal(true).optional(),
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
export const Concepts = z.strictObject({
  directions: z.array(Draft), current: Approval.nullable(), localV5: z.array(Id).exactOptional(),
});
export type Concepts = z.infer<typeof Concepts>;

export function conceptRequest(prompt: string, requestId: string) {
  return SubmitJob.parse({ requestId, payload: {
    kind: 'concept', prompt, dimensions: { width: 1152, height: 672 }, references: [],
  } });
}

// Any other conflict means that this page is out of date.
const MissingModel = z.object({ missing: SplitMethod, message: z.string() });

// The marks of a split layer say why they can’t be used. A request in the wrong form has no such reason.
const Refusal = z.object({ message: z.string(), error: z.literal('Bad Request') });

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
    const answer: unknown = [400, 409].includes(response.status) ? await response.json().catch(() => undefined) : undefined;
    const missing = MissingModel.safeParse(answer);
    if (response.status === 409 && missing.success) throw new BuildRefused(missing.data.message);
    throw new JobHttpError(response.status, response.status === 400 ? Refusal.safeParse(answer).data?.message : undefined);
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
