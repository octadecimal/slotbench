import { useEffect, useMemo, useRef, useState } from 'react';
import type { Dimensions } from '../../../../libs/scenaria/contracts/index.ts';
import { denied } from '../home/http.ts';
import type { Access, DocumentSession } from './session.ts';

const edge = 58;
const cacheSize = 64;
type Request = { id: string; visible: () => boolean; size?: Dimensions };
type Listener = (url: string | null) => void;
type Task = { request: Request; listeners: Map<Listener, () => boolean>; controller?: AbortController };

function source({ signal, expire }: Pick<Access, 'signal' | 'expire'>, session: DocumentSession) {
  const waiting = new Map<string, Task>();
  const cache = new Map<string, string | null>();
  let running = 0;
  async function render({ id, size }: Request, active: AbortSignal) {
    const bytes = session.artwork().get(id);
    let image: ImageBitmap;
    if (bytes && size && bytes.length === size.width * size.height * 4) {
      image = await createImageBitmap(new ImageData(new Uint8ClampedArray(bytes), size.width, size.height));
    } else image = await session.picture(id, active);
    try {
      active.throwIfAborted();
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = edge;
      const scale = edge / Math.max(image.width, image.height);
      const width = image.width * scale, height = image.height * scale;
      canvas.getContext('2d')!.drawImage(image, (edge - width) / 2, (edge - height) / 2, width, height);
      return canvas.toDataURL();
    } finally {
      image.close();
    }
  }
  function pump() {
    for (const [id, task] of waiting) {
      if (signal.aborted || running >= 2) break;
      if (task.controller || ![...task.listeners.values()].some(visible => visible())) continue;
      const controller = new AbortController();
      task.controller = controller;
      running++;
      const active = AbortSignal.any([controller.signal, signal, AbortSignal.timeout(15000)]);
      void render(task.request, active).catch(error => {
        if (!active.aborted && denied(error)) expire();
        return null;
      }).then(url => {
        if (controller.signal.aborted || signal.aborted) return;
        cache.set(id, url);
        if (cache.size > cacheSize) cache.delete(cache.keys().next().value!);
        for (const listener of task.listeners.keys()) listener(url);
      }).finally(() => {
        if (waiting.get(id) === task) waiting.delete(id);
        running--;
        pump();
      });
    }
  }
  const clear = () => {
    for (const task of waiting.values()) {
      task.controller?.abort();
      for (const listener of task.listeners.keys()) listener(null);
    }
    waiting.clear();
    cache.clear();
  };
  return {
    clear,
    subscribe(request: Request, listener: Listener) {
      if (signal.aborted) return;
      if (cache.has(request.id)) {
        const url = cache.get(request.id)!;
        cache.delete(request.id);
        cache.set(request.id, url);
        listener(url);
        return;
      }
      const task = waiting.get(request.id) ?? { request, listeners: new Map<Listener, () => boolean>() };
      task.listeners.set(listener, request.visible);
      waiting.set(request.id, task);
      pump();
      return () => {
        task.listeners.delete(listener);
        if (task.listeners.size) return;
        waiting.delete(request.id);
        task.controller?.abort();
      };
    },
  };
}
export function useThumbnails(signal: AbortSignal, expire: Access['expire'], session: DocumentSession) {
  const thumbnails = useMemo(() => source({ signal, expire }, session), [signal, expire, session]);
  useEffect(() => {
    signal.addEventListener('abort', thumbnails.clear);
    return () => {
      signal.removeEventListener('abort', thumbnails.clear);
      thumbnails.clear();
    };
  }, [signal, thumbnails]);
  return thumbnails;
}

export function Thumbnail({ thumbnails, id, size, label }: {
  thumbnails: ReturnType<typeof useThumbnails>; id: string | undefined; size?: Dimensions | undefined; label: string;
}) {
  const element = useRef<HTMLSpanElement>(null);
  const [result, setResult] = useState<{ id: string; url: string | null; source: typeof thumbnails }>();
  const view = result?.id === id && result?.source === thumbnails ? result : undefined;
  useEffect(() => {
    if (!id || !element.current) return;
    const node = element.current;
    let release: (() => void) | undefined;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) {
        release ??= thumbnails.subscribe({ id, visible: () => !!node.getClientRects().length, ...(size && { size }) }, url => setResult({ id, url, source: thumbnails }));
      } else {
        release?.();
        release = undefined;
      }
    });
    observer.observe(element.current);
    return () => { observer.disconnect(); release?.(); };
  }, [thumbnails, id, size]);
  return <span ref={element} className="conversation-thumb">
    {view?.url ? <img src={view.url} alt={label} />
      : <span role="img" aria-label={label + (id && !view ? ' loading' : ' unavailable')}>—</span>}
  </span>;
}
