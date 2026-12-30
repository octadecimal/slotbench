import { z } from 'zod';
import { SceneDocument, BuiltScene, ApplyCandidate, JobView, type Dimensions, type VariantRef } from '../../../../libs/scenaria/contracts/index.ts';
import { JobHttpError, type jobClient } from '../../../../libs/scenaria/job-client/index.ts';
import { denied, read, Project, type Session } from '../home/http.ts';
import { artwork } from '../home/Artwork.tsx';
import { change, Rejected, revisions, type Change } from '../scene/revisions.ts';
import { browserDrawings, type Drawings } from './drawings.ts';
import type { Candidate } from './inspection.tsx';
import type { Session as SceneSession } from '../scene/controller.ts';

export type Access = {
  account: Session; signal: AbortSignal; expire: () => void; project: Project;
  client: ReturnType<typeof jobClient>;
};

/** The job requests the open editor makes. Following a project and its file addresses belong to the page around it. */
export type SceneClient = Pick<Access['client'], 'comparisonReadiness' | 'compare' | 'control' | 'job' | 'history'>;

/**
 * Everything else the open editor reads, sends or keeps. A project uses HTTP and
 * this browser's storage. A tour's sample holds all of it in memory.
 */
export type DocumentSession = {
  session: SceneSession;
  // Decoded pixels, by picture. image and variant add to them.
  artwork: () => ReadonlyMap<string, Uint8Array>;
  image: (id: string, size: Dimensions) => Promise<void>;
  variant: (item: VariantRef) => Promise<void>;
  // One picture at its own size, for a thumbnail. The caller closes it.
  picture: (id: string, signal: AbortSignal) => Promise<ImageBitmap>;
  // Project data by its place in the project, such as '/candidates/' and an ID.
  read: <T>(suffix: string, schema: z.ZodType<T>, signal?: AbortSignal) => Promise<T>;
  send: (suffix: string, command: object) => Promise<JobView>;
  // Each send of one apply repeats the same request, so a lost receipt can be recovered.
  apply: (item: Candidate, allowOverride?: boolean) => () => Promise<{ scene: BuiltScene; inverse: Change }>;
  drawings: Drawings;
};

// An absent candidate or workflow can be reported as 404 even if the project is accessible.
async function resource<T>(path: string, suffix: string, schema: z.ZodType<T>, signal: AbortSignal,
  csrf?: string, body?: unknown) {
  const active = AbortSignal.any([signal, AbortSignal.timeout(15000)]);
  try {
    return await read(path + suffix, schema, active, csrf, body);
  } catch (error) {
    if (!(error instanceof JobHttpError) || error.status !== 404) throw error;
    await read(path, Project, active);
    throw new Rejected('This result is unavailable. Compare the latest artwork.');
  }
}

export function openProject({ account, signal, expire, project, client }: Access): DocumentSession & {
  path: string; invalidate: (revisionId?: string) => void; initial: () => Promise<BuiltScene | undefined>;
} {
  const ownerId = account.account!.id;
  const path = '/projects/' + project.projectId;
  const files = new Map<string, Uint8Array>();
  const loading = new Map<string, Promise<void>>();
  const updates = new EventTarget();
  signal.addEventListener('abort', () => {
    files.clear();
    loading.clear();
    updates.dispatchEvent(new Event('change'));
  }, { once: true });

  async function load(id: string, size: Dimensions) {
    const active = AbortSignal.any([signal, AbortSignal.timeout(15000)]);
    active.throwIfAborted();
    // ImageBitmap decoding cannot be cancelled. Release the shared load at
    // the deadline so a new attempt can start even if decoding never settles.
    const stopped = Promise.withResolvers<never>();
    const stop = () => stopped.reject(active.reason);
    active.addEventListener('abort', stop);
    try {
      await Promise.race([decode(id, size, active), stopped.promise]);
    } finally { active.removeEventListener('abort', stop); }
  }
  async function picture(id: string, active: AbortSignal) {
    const response = await artwork(client.file(id), path, active);
    const blob = await response.blob();
    active.throwIfAborted();
    return createImageBitmap(blob);
  }
  async function decode(id: string, { width, height }: Dimensions, active: AbortSignal) {
    const image = await picture(id, active);
    try {
      active.throwIfAborted();
      if (image.width !== width || image.height !== height) throw new Error('Artwork dimensions changed');
      const surface = document.createElement('canvas');
      surface.width = width;
      surface.height = height;
      const ctx = surface.getContext('2d')!;
      ctx.drawImage(image, 0, 0);
      files.set(id, new Uint8Array(ctx.getImageData(0, 0, width, height).data.buffer));
    } finally { image.close(); }
  }
  async function image(id: string, size: Dimensions) {
    signal.throwIfAborted();
    if (files.has(id)) return;
    if (!loading.has(id)) loading.set(id, load(id, size).catch(error => {
      if (denied(error)) expire();
      throw error;
    }).finally(() => loading.delete(id)));
    await loading.get(id);
  }
  async function variant(item: VariantRef) {
    const ids = [item.id, ...Object.values(item.effects ?? {})];
    await Promise.all(ids.map(id => image(id, item.crop.output)));
  }
  async function prepare(scene: BuiltScene) {
    if (scene.projectId !== project.projectId || scene.sceneId !== project.sceneId) {
      expire();
      throw new Error('Scene identity changed');
    }
    const { grid: { maskId }, layouts: { landscape: { size } } } = scene;
    await Promise.all([...scene.variants.map(variant), ...maskId ? [image(maskId, size)] : []]);
    signal.throwIfAborted();
    return scene;
  }
  const api = revisions(async (suffix, body, cancelSignal) => {
    const response = await fetch(path + '/scene' + suffix, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000), ...(cancelSignal ? [cancelSignal] : [])]),
      cache: 'no-store', mode: 'same-origin',
      ...(body && { method: 'POST', body: JSON.stringify(body),
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': account.csrfToken } }),
    });
    if ([401, 403, 404].includes(response.status)) expire();
    signal.throwIfAborted();
    return response;
  });
  const session: SceneSession = {
    ownerId, current: () => signal.aborted ? undefined : ownerId,
    subscribe(listener) {
      const onChange = (event: Event) => {
        listener(event instanceof CustomEvent && typeof event.detail === 'string' ? event.detail : undefined);
      };
      updates.addEventListener('change', onChange);
      return () => updates.removeEventListener('change', onChange);
    },
    api: {
      ...api,
      open: async () => prepare(await api.open()),
      compare: async id => {
        const review = await api.compare(id);
        await prepare(review.target);
        return review;
      },
      save: async (change, cancelSignal) => {
        try {
          const saved = await api.save(change, cancelSignal);
          if (saved) return prepare(saved);
        } catch (error) {
          if (error instanceof Rejected && error.saved) await prepare(error.saved);
          throw error;
        }
      },
    },
  };
  function apply(item: Candidate, allowOverride = true) {
    const body = ApplyCandidate.parse({ requestId: crypto.randomUUID(), candidateId: item.artwork.variant.id,
      revisionId: item.currentRevision, elementId: item.elementId, variantId: item.current });
    let confirmation: string | undefined;
    return async function send(cancelSignal?: AbortSignal): Promise<{ scene: BuiltScene; inverse: Change }> {
      const active = AbortSignal.any([signal, AbortSignal.timeout(15000), ...(cancelSignal ? [cancelSignal] : [])]);
      const response = await fetch(path + '/candidates/apply', {
        method: 'POST', body: JSON.stringify({ ...body, confirmation }), mode: 'same-origin', signal: active,
        headers: { 'X-CSRF-Token': account.csrfToken, 'Content-Type': 'application/json' },
      });
      if (response.status === 404) {
        try { await read(path, Project, active); }
        catch (error) {
          if (denied(error)) expire();
          throw error;
        }
        throw new Rejected('This result is unavailable. Compare the latest artwork.');
      }
      if ([401, 403].includes(response.status)) expire();
      signal.throwIfAborted();
      if (response.status === 409) {
        const error = z.object({ code: z.unknown().optional(), confirmation: z.unknown().optional() })
          .safeParse(await response.json()).data;
        cancelSignal?.throwIfAborted();
        if (allowOverride && error?.code === 'locked' && !confirmation && typeof error.confirmation === 'string' &&
          window.confirm('Override protection for this replacement only? The lock will stay on.')) {
          cancelSignal?.throwIfAborted();
          confirmation = error.confirmation;
          return send(cancelSignal);
        }
        throw new Rejected('Replacement not applied. Check locks and compare the latest artwork.');
      }
      if (response.status === 400) throw new Rejected('Invalid selection. Compare again.');
      if (!response.ok) throw new Error('Could not verify selection');
      const receipt = z.object({ scene: BuiltScene, inverse: change }).parse(await response.json());
      await prepare(receipt.scene);
      return receipt;
    };
  }
  return {
    apply,
    session, image, variant, picture, artwork: () => files, path,
    read: (suffix, schema, active = signal) => resource(path, suffix, schema, active),
    send: (suffix, command) => resource(path, suffix, JobView, signal, account.csrfToken, command),
    drawings: browserDrawings(project.projectId),
    invalidate: (revisionId?: string) => updates.dispatchEvent(new CustomEvent('change', { detail: revisionId })),
    async initial() {
      const { scene } = await read(path + '/scene', z.object({ scene: SceneDocument }),
        AbortSignal.any([signal, AbortSignal.timeout(15000)]));
      if (scene.state === 'built') return prepare(scene);
    },
  };
}
