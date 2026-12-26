import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { Button } from '../../../../libs/scenaria/ui/index.tsx';
import type { Session } from '../home/http.ts';
import type { SceneController } from '../scene/controller.ts';
import { roomy, tooNarrow, tours, watchOnly, type Listing } from './list.ts';
import './menu.css';

export function useMedia(query: string) {
  const [media] = useState(() => matchMedia(query));
  return useSyncExternalStore(listener => {
    media.addEventListener('change', listener);
    return () => media.removeEventListener('change', listener);
  }, () => media.matches);
}

const load = async () => {
  // The hosted app's security policy needs this first, as it does for a project.
  await import('pixi.js/unsafe-eval');
  const { openTour } = await import('./Tour.tsx');
  return openTour();
};
/** What a loaded tour shows. Nothing is loaded until someone starts one. */
export type Loaded = Awaited<ReturnType<typeof load>>;

/** What a tour asks of the open project before hiding it. */
export type OpenScene = Pick<SceneController, 'dirty' | 'conflict' | 'offline' | 'subscribe'>;

/** The Tours button and its menu. A tour hides the open project, so it starts only once every edit is saved. */
export function Tours({ session, scene, start, disabled = false, opened }: {
  session: Session; scene: RefObject<OpenScene | null>; disabled?: boolean;
  start: (listing: Listing, loaded: Loaded) => void; opened?: (() => void) | undefined;
}) {
  const [open, show] = useState(false);
  if (disabled && open) show(false);
  const [note, tell] = useState('');
  const wide = useMedia(roomy);
  const attempt = useRef(0);
  const entry = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  // Pointers pressed outside the menu. Letting go can still make an edit, a mark or a stroke.
  const held = useRef(new Map<number, PointerEvent>());
  const released = useRef(() => {});
  useEffect(() => {
    const pointers = held.current;
    function press(event: PointerEvent) {
      const { isTrusted, target, pointerId } = event;
      // A paused tour keeps its simulated drag held, and no real event would ever end it here.
      if (isTrusted && target instanceof Node && !entry.current?.contains(target)) pointers.set(pointerId, event);
    }
    function release({ buttons, pointerId }: PointerEvent) {
      const pressed = pointers.get(pointerId);
      if (buttons || !pressed) return;
      // The project handles this event, and the click after it, before a tour can start.
      setTimeout(() => {
        // A new press can come first, with the same ID.
        if (pointers.get(pointerId) === pressed) pointers.delete(pointerId);
        released.current();
      });
    }
    // A release outside the window can go unseen. The next move shows it.
    const ends = ['pointerup', 'pointercancel', 'pointermove'] as const;
    addEventListener('pointerdown', press, true);
    for (const type of ends) addEventListener(type, release, true);
    return () => {
      pointers.clear();
      removeEventListener('pointerdown', press, true);
      for (const type of ends) removeEventListener(type, release, true);
    };
  }, []);
  // Closing the menu calls off a tour that is still waiting to start.
  useEffect(() => {
    if (!open) return;
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !entry.current?.contains(event.target)) show(false);
    }
    addEventListener('pointerdown', outside, true);
    return () => {
      attempt.current++;
      tell('');
      removeEventListener('pointerdown', outside, true);
    };
  }, [open]);
  useLayoutEffect(() => {
    if (open) (list.current?.querySelector<HTMLElement>('button:enabled') ?? list.current)?.focus();
  }, [open]);
  // A window that got too narrow turns every button off, and the browser then drops the focus one of them had.
  useLayoutEffect(() => {
    if (!wide && list.current?.contains(document.activeElement)) list.current.focus({ preventScroll: true });
  }, [wide]);
  // A note takes its room from the list, which can cover the row that was just pressed.
  useLayoutEffect(() => {
    if (note) list.current?.querySelector(':focus')?.scrollIntoView({ block: 'nearest' });
  }, [note]);

  async function begin(listing: Listing) {
    const mine = ++attempt.current;
    const wanted = () => mine === attempt.current;
    let loaded: Loaded | undefined;
    try {
      // Each wait can bring another edit, so every check runs again after it.
      while (wanted()) {
        const project = scene.current;
        const offline = project?.offline || !navigator.onLine;
        if (project?.dirty && (project.conflict || offline)) return tell('Your last change isn’t saved yet. Save it, then start a tour.');
        if (offline) return tell('You’re offline. Reconnect, then start a tour.');
        if (project?.dirty) {
          tell('Saving your changes…');
          await new Promise<void>(resolve => {
            const stop = project.subscribe(() => { stop(); resolve(); });
          });
        } else if (!loaded) {
          tell('Loading the tour…');
          loaded = await load();
        } else if (!matchMedia(roomy).matches) return tell('');
        else if (held.current.size) {
          tell('Finish your drag to start the tour.');
          await new Promise<void>(resolve => { released.current = resolve; });
        } else {
          // Leaving a field can make its value an edit, so leave it while that edit can still be saved.
          (document.activeElement as HTMLElement | null)?.blur();
          if (scene.current?.dirty) continue;
          const ready = loaded;
          return flushSync(() => { show(false); start(listing, ready); });
        }
      }
    } catch (error) {
      console.error('Tour did not load', error);
      if (wanted()) tell('The tour couldn’t load. Check your connection, then try again.');
    }
  }
  return <div className="tour-entry" ref={entry} onKeyDown={event => {
    if (event.key !== 'Escape' || !open) return;
    event.stopPropagation();
    show(false);
    entry.current?.querySelector('button')?.focus();
  }}>
    <Button className="tour-button" aria-label="Tours" aria-haspopup="dialog" aria-expanded={open} disabled={disabled} onClick={() => {
      if (!open) opened?.();
      show(!open);
    }}>
      <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
        <circle cx="7" cy="7" r="6" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <path d="M5.7 4.4v5.2L9.8 7z" fill="currentColor" />
      </svg><span>Tours</span></Button>
    {open && <div className="tour-menu" role="dialog" aria-label="Tours">
      {/* Only this part scrolls, so the note is always in view. With every button off, it takes the keys that scroll it. */}
      <div className="tour-list" tabIndex={wide ? -1 : 0} ref={list}>
        <h2>Tours</h2>
        <p>Short walkthroughs in a sample scene. Your own projects aren’t touched.</p>
        <Button className="tour-all" disabled={!wide} onClick={() => begin({ ...tours[0]!, series: true })}>Play all</Button>
        <ul>{tours.map(listing => {
          const limit = watchOnly(listing, session);
          return <li key={listing.id}><button type="button" className="tour-row" disabled={!wide} onClick={() => begin(listing)}>
            <strong>{listing.name}</strong><span>{listing.time}</span>
            <small>{listing.text}</small>{limit && <small>{limit}</small>}
          </button></li>;
        })}</ul>
      </div>
      <p className="tour-note" role="status">{wide ? note : tooNarrow}</p>
    </div>}
  </div>;
}
