import { useEffect, useRef, useState } from 'react';
import type { Plan } from '../concept/plan.ts';
import type { createSceneRenderer } from '../../../../libs/scenaria/renderer/index.ts';
import { JobHttpError } from '../../../../libs/scenaria/job-client/index.ts';
import { denied, Project, read, request } from './http.ts';

/** Where a page gets its pictures. A project asks the server, and a tour's sample holds them. */
export type Pictures = {
  picture: (id: string, signal: AbortSignal) => Promise<Blob>; signal: AbortSignal; expire: () => void;
};
type Source = Pictures & { id: string };

export async function artwork(url: string, projectPath: string, signal: AbortSignal) {
  try {
    return await request(url, signal);
  } catch (error) {
    if (!(error instanceof JobHttpError) || error.status !== 404) throw error;
    // The files endpoint conceals both absent images and private projects behind a 404.
    await read(projectPath, Project, signal);
    throw new Error('Missing artwork', { cause: error });
  }
}

export function Painting({ source, name }: { source: Source; name: string }) {
  const [url, setUrl] = useState('');
  const [failed, fail] = useState(false);
  const { id, picture, signal, expire } = source;
  useEffect(() => {
    const scope = new AbortController();
    const active = AbortSignal.any([signal, scope.signal]);
    let objectUrl = '';
    void picture(id, active).then(blob => {
      if (!active.aborted) {
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      }
    }).catch(error => {
      if (!active.aborted) {
        if (denied(error)) expire();
        else fail(true);
      }
    });
    return () => {
      scope.abort();
      URL.revokeObjectURL(objectUrl);
    };
  }, [id, picture, signal, expire]);
  if (failed) return <span role="alert">Artwork unavailable</span>;
  return url ? <img src={url} alt={name} onError={() => fail(true)} /> : <span>Loading artwork…</span>;
}

type Renderer = Awaited<ReturnType<typeof createSceneRenderer>>;

export function ExactPainting({ plan, source }: { plan: Plan; source: Source }) {
  const host = useRef<HTMLDivElement>(null);
  const [draw, setDraw] = useState<(plan: Plan) => void>();
  const [failed, fail] = useState(false);
  const { id, picture, signal, expire } = source;
  const { width, height } = plan.source;

  useEffect(() => {
    const canvas = document.createElement('canvas');
    const scope = new AbortController();
    const active = AbortSignal.any([scope.signal, signal]);
    let renderer: Renderer | undefined;
    async function start() {
      const { conceptView, createSceneRenderer } = await import('../../../../libs/scenaria/renderer/index.ts');
      const bitmap = await createImageBitmap(await picture(id, active));
      const scratch = document.createElement('canvas');
      try {
        active.throwIfAborted();
        if (bitmap.width !== width || bitmap.height !== height) throw new Error('Source dimensions changed');
        scratch.width = width;
        scratch.height = height;
        scratch.getContext('2d')!.drawImage(bitmap, 0, 0);
      } finally {
        bitmap.close();
      }
      const rgba = new Uint8Array(scratch.getContext('2d')!.getImageData(0, 0, width, height).data.buffer);
      const instance = await createSceneRenderer(canvas);
      if (active.aborted) return instance.destroy();
      renderer = instance;
      setDraw(() => (draft: Plan) => {
        if (active.aborted) return;
        instance.render(conceptView(draft.conceptId, draft.source, draft.grid), new Map([[draft.conceptId, rgba]]));
        if (!canvas.isConnected) host.current?.append(canvas);
      });
    }
    void start().catch(error => {
      if (!active.aborted) {
        if (denied(error)) expire();
        else fail(true);
      }
    });
    return () => {
      scope.abort();
      renderer?.destroy();
      canvas.remove();
    };
  }, [id, picture, signal, expire, width, height]);

  useEffect(() => {
    try { draw?.(plan); } catch { fail(true); }
  }, [draw, plan]);
  return <div className="exact-painting" role="group" aria-label="Exact grid" ref={host}>
    {failed ? <p role="alert">Grid unavailable. Check the image and WebGL support.</p> : !draw && 'Loading grid…'}
  </div>;
}
