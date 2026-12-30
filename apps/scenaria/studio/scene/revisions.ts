import { z } from 'zod';
import { BuiltScene, Id } from '../../../../libs/scenaria/contracts/index.ts';
import { Edit, Expected, type EditCommand } from '../../../../libs/scenaria/scene/index.ts';

export const change = z.object({ target: Id, edit: Edit, expected: Expected.optional() });
export type Change = z.infer<typeof change>;
const entry = z.object({
  commandId: Id, revisionId: Id, at: z.int(), changes: change.array(),
  kind: z.enum(['manual', 'prompt', 'named', 'restore']), name: z.string().optional(), promptId: Id.optional(),
});
const review = z.object({ current: BuiltScene, target: BuiltScene, changes: change.array().nullable() });
export type Entry = z.infer<typeof entry>;
export type Review = z.infer<typeof review>;
export type Write =
  | { path: '/commands'; body: { command: EditCommand; confirmation?: string }; onRebase?: () => void;
      onInverse?: (inverse: Change) => void }
  | { path: '/history'; body: { commandId: string; expectedRevision: string; name: string } }
  | { path: '/restore'; body: { commandId: string; expectedRevision: string; revisionId: string } };

export class Rejected extends Error {
  saved?: BuiltScene;
}
export const lockedRestore = 'Change the affected locks before restoring.';
/** The saved scene moved on from the one a write was made on. */
export function changedScene(saved: BuiltScene, reason?: string) {
  const error = new Rejected(reason ?? 'The saved scene changed. Review it before continuing.');
  error.saved = saved;
  return error;
}

export class AccessUnavailable extends Error {
  static readonly hint = 'Access unavailable. Check the original account and retry.';
}

// A session-bound client supplies credentials, CSRF and the project scene URL.
// Transport failures (including an unreadable receipt) are safe to retry.
export function revisions(request: (path: string, body?: object, signal?: AbortSignal) => Promise<Response>) {
  async function send(path: string, body?: object, signal?: AbortSignal): Promise<unknown> {
    const response = await request(path, body, signal);
    if (response.ok) return response.json();
    if (response.status === 409) {
      const data = z.object({
        code: z.unknown().optional(),
        saved: z.unknown().optional(),
        reason: z.string().optional(),
        message: z.string().optional(),
      }).safeParse(await response.json()).data;
      if (data?.code === 'locked') throw new Rejected(lockedRestore);
      if (data?.code === 'unsettled_step') {
        throw new Rejected(data.message ?? 'Finish or stop symbol painting before applying symbols to the scene.');
      }
      throw changedScene(BuiltScene.parse(data?.saved), data?.reason);
    }
    if (response.status === 400) throw new Rejected('Invalid request. Check the values and try again.');
    if ([401, 403, 404].includes(response.status)) {
      throw new AccessUnavailable(AccessUnavailable.hint);
    }
    throw new Error('Could not reach the scene service');
  }
  return {
    async open() { return z.object({ scene: BuiltScene }).parse(await send('')).scene; },
    async list() { return entry.array().parse(await send('/history')); },
    async compare(this: void, id: string) { return review.parse(await send('/history/' + Id.parse(id))); },
    async save(write: Write, signal?: AbortSignal) {
      const reply = await send(write.path, write.body, signal);
      if (write.path === '/history') {
        entry.parse(reply);
        return;
      }
      const receipt = z.object({ scene: BuiltScene, rebased: z.boolean().optional(), inverse: z.unknown().optional() }).parse(reply);
      if (write.path === '/commands') {
        if (receipt.rebased) write.onRebase?.();
        if (write.onInverse && receipt.inverse !== undefined) write.onInverse(change.parse(receipt.inverse));
      }
      return receipt.scene;
    },
  };
}
export type Revisions = ReturnType<typeof revisions>;
