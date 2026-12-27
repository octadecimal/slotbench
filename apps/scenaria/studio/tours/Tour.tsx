import { Fragment, memo, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { Button } from '../../../../libs/scenaria/ui/index.tsx';
import { HomeLink } from '../BrandMark.tsx';
import { arrangeSteps } from './arrange-steps.ts';
import { arrangeSample } from './arrange.ts';
import { cutoutSteps } from './cutout-steps.ts';
import { cutoutSample, roughLantern } from './cutout.ts';
import { drawSteps } from './draw-steps.ts';
import { drawSample, widerUrn } from './draw.ts';
import { arrangedUrn, historySteps, loweredLantern } from './history-steps.ts';
import { historySample } from './history.ts';
import type { Session } from '../home/http.ts';
import { createHands, focusEvents, type Opened } from './hands.ts';
import { SampleJourney } from './Journey.tsx';
import { createJourney } from './journey.ts';
import { roomy, tooNarrow, tours as listed, watchOnly, type Listing } from './list.ts';
import { useMedia } from './Menu.tsx';
import { pictureSize, saffronPictures } from './pictures.ts';
import { createPlayer, type Step, type View } from './player.ts';
import { promptSteps } from './prompt-steps.ts';
import { quaySize, quaySplit } from './quay-split.ts';
import { redesignSteps } from './redesign-steps.ts';
import { redesignSample } from './redesign.ts';
import { SampleScene } from './Sample.tsx';
import { createSample, type SampleInput } from './sample.ts';
import './tour.css';

type Pictures = SampleInput['pictures'];
/** A new sample, with the pages that show it. */
type Staged = { opened: () => Opened; show: (status: ReactNode) => ReactNode; close: () => void };
type Stage = (pictures: Pictures, options: Parameters<typeof createSample>[1]) => Staged;
/** What one tour brings: its sample, its steps, the opening card's pictures and the words at its end. */
type Script = {
  stage: Stage; steps: readonly Step[];
  // For a tour that starts without a canvas.
  ready?: (see: View) => boolean;
  pair: { width: number; height: number; before: readonly Layer[]; after: readonly Layer[] };
  end: { title: string; body: string };
};
/** A picture placed on the opening card, in the card picture's own pixels. */
type Layer = { x: number; y: number; width: number; height: number } & ({ id: string }
  // One that the sample's artwork doesn't hold.
  | { make: (pictures: Pictures) => { width: number; height: number; rgba: Uint8Array } });

const urn = { id: 'urn-1', x: 0, y: 0, width: 218, height: 220 };
// The corner of the scene that the second tour arranges, from 1100 × 460 of the 1600 × 900 scene.
const corner = [
  { id: 'plate-1', x: -1098, y: -458, width: 1596, height: 896 },
  { id: 'frame-1', x: -750, y: -310, width: 900, height: 560 },
  { id: 'right-1', x: 188, y: -330, width: 234, height: 430 },
];
// The tassel of the lowered lantern, from 1300 × 560 of the scene.
const tassel = [
  { id: 'plate-1', x: -1328, y: -548, width: 1596, height: 896 },
  { id: 'urn-1', x: -34, y: 90, width: 218, height: 220 },
];
const lantern = { x: -42, y: -330, width: 234, height: 430 };
// The lower right of the scene, from 700 × 570, which the fifth tour puts back.
const quayside = [
  { id: 'plate-1', x: -898, y: -328, width: 1596, height: 896 },
  { id: 'frame-1', x: -550, y: -180, width: 900, height: 560 },
];
const hanging = { id: 'right-1', x: 388, y: -200, width: 234, height: 430 };
const { position: moved, scaleX: larger } = arrangedUrn;
/** The editor on a sample scene. */
const onScene = (input: (pictures: Pictures) => SampleInput): Stage => (pictures, options) => {
  const sample = createSample(input(pictures), options);
  return { opened: () => ({ page: 'scene', sample, jobs: sample.snapshot().jobs }), close: () => sample.close(),
    show: status => <SampleScene sample={sample} status={status} /> };
};
/** The app's pages from the prompt on. */
const onJourney: Stage = (pictures, options) => {
  const journey = createJourney(pictures, options);
  return { close: () => journey.close(), show: status => <SampleJourney journey={journey} status={status} />,
    opened() {
      const { page, sample, snapshot, concepts } = journey.state();
      return { page, sample, jobs: (sample?.snapshot() ?? snapshot).jobs, plan: concepts.directions[0]?.plan };
    } };
};
const concept = { id: 'harbor-concept', x: 0, y: 0, ...quaySize };
const layer = (name: 'background' | 'frame' | 'foreground', step: number) => ({ x: 130 * step, y: 290 * step, ...quaySize,
  make: (pictures: Pictures) => ({ ...quaySize, rgba: quaySplit(pictures).pictures[`quay-${name}`] }) });
const scripts: Record<Listing['id'], Script> = {
  redesign: { stage: onScene(redesignSample), steps: redesignSteps,
    pair: { width: 218, height: 220, before: [urn], after: [{ ...urn, id: 'comparison-2-flux-control-result' }] },
    end: { title: 'That’s a redesign', body: 'Select, describe, compare, apply. Your original stays saved if you change your mind.' } },
  arrange: { stage: onScene(arrangeSample), steps: arrangeSteps,
    pair: { width: 500, height: 440, before: [...corner, { ...urn, x: 196, y: 180 }],
      after: [...corner, { id: 'urn-1', x: -47, y: 145, width: 288, height: 290 }] },
    end: { title: 'That’s the scene arranged', body: 'Select, drag, resize and lock. Undo takes back one change at a time.' } },
  draw: { stage: onScene(drawSample), steps: drawSteps,
    pair: { width: 328, height: 253, before: [{ ...urn, x: 55, y: 22 }], after: [{ make: widerUrn, x: 0, y: 0, width: 328, height: 253 }] },
    end: { title: 'That’s a drawn change', body: 'Ask, draw, paint, compare, apply. Your original stays saved if you change your mind.' } },
  cutout: { stage: onScene(cutoutSample), steps: cutoutSteps,
    pair: { width: 150, height: 130, before: [...tassel, { ...lantern, make: roughLantern }], after: [...tassel, { ...lantern, id: 'right-1' }] },
    end: { title: 'That’s a clean edge', body: 'Inspect, mark, refine, compare, apply. Your original stays saved if you change your mind.' } },
  history: { stage: onScene(historySample), steps: historySteps,
    pair: { width: 700, height: 570,
      before: [...quayside, { ...hanging, y: hanging.y + loweredLantern },
        { ...urn, x: moved.x - 109 * larger - 900, y: moved.y - 110 * larger - 330, width: 218 * larger, height: 220 * larger }],
      after: [...quayside, hanging, { ...urn, x: 396, y: 310 }] },
    end: { title: 'That’s earlier work, found', body: 'Search Chat, compare a saved result, and restore from History. Name a snapshot before a big change.' } },
  prompt: { stage: onJourney, steps: promptSteps, ready: see => see.usable('scene-prompt'),
    // The concept, and the layers it becomes, set apart.
    pair: { width: 1860, height: 1480, before: [{ ...concept, x: 130, y: 290 }],
      after: [layer('background', 0), layer('frame', 1), layer('foreground', 2)] },
    end: { title: 'That’s a scene from words', body: 'Describe, check the grid, build, then edit by layer. The other tours use a scene with separate props.' } },
};

export async function openTour() {
  return { Tour: Series, pictures: await saffronPictures() };
}

/** One of the opening card's pictures, each layer scaled from the size it was drawn at. Drawn once, not with every change to the card. */
const Picture = memo(function Picture({ layers, pictures, width, height }: { layers: readonly Layer[]; pictures: Pictures; width: number; height: number }) {
  return <canvas aria-hidden="true" width={width} height={height} ref={canvas => {
    const context = canvas?.getContext('2d');
    for (const layer of context ? layers : []) {
      const source = 'make' in layer ? layer.make(pictures) : { ...pictureSize(layer.id), rgba: pictures.get(layer.id)! };
      const art = document.createElement('canvas');
      art.width = source.width;
      art.height = source.height;
      art.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(source.rgba), source.width, source.height), 0, 0);
      context!.drawImage(art, layer.x, layer.y, layer.width, layer.height);
    }
  }} />;
});

// Keys that only look around. Any other key in the editor takes over.
const looking = ['Tab', 'Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock', 'PageUp', 'PageDown', 'F6'];
/** A person used the editor. The tour's own events aren't trusted, and its card and bar aren't the editor. */
function personal(event: Event) {
  const { target } = event;
  // A finger or pen that scrolls also starts with a press. Only a control that handles the touch itself takes over
  // at once. Anything else waits for the click that a tap ends with.
  if (event instanceof PointerEvent && event.type === 'pointerdown' && event.pointerType !== 'mouse') {
    let node = target instanceof Element ? target : null;
    while (node && getComputedStyle(node).touchAction !== 'none') node = node.parentElement;
    if (!node) return false;
  }
  if (!event.isTrusted || (target instanceof Element && target.closest('.tour-card, .tour-bar'))) return false;
  if (event instanceof KeyboardEvent) return !looking.includes(event.key);
  // A press on a scrollbar only scrolls.
  return !(event instanceof PointerEvent && event.type === 'pointerdown' && target instanceof HTMLElement && target.clientWidth > 0 &&
    (event.offsetX >= target.clientWidth + target.clientLeft || event.offsetY >= target.clientHeight + target.clientTop) &&
    (target.scrollHeight > target.clientHeight || target.scrollWidth > target.clientWidth));
}

type Props = {
  listing: Listing; session: Session; pictures: Pictures; exit: () => void;
  tours: (opened: () => void) => ReactNode;
};

/** The tour that was started, then each one that follows it, every one new and on a sample of its own. */
function Series({ listing: started, ...props }: Props) {
  const [listing, play] = useState(started);
  return <Tour key={listing.id} {...props} listing={listing} play={play} />;
}

/** Plays one tour over a sample of its own. Whatever was open stays hidden underneath until `exit`. */
function Tour({ listing, session, pictures, tours, exit, play }: Props & { play: (listing: Listing) => void }) {
  const { steps, pair, end, stage: staging, ready } = scripts[listing.id];
  const { series } = listing;
  const place = listed.findIndex(({ id }) => id === listing.id);
  const following = listed[place + 1];
  const onward = () => play({ ...following!, ...(series && { series }) });
  const stage = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLElement>(null);
  const ring = useRef<HTMLDivElement>(null);
  const cursor = useRef<HTMLDivElement>(null);
  const current = useRef<Staged>(undefined);
  const [shown, show] = useState<{ staged: Staged; count: number }>();
  const [{ hands, player }] = useState(() => {
    const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
    const hands = createHands({ stage: () => stage.current, cursor: () => cursor.current, opened: () => current.current!.opened(), reduced });
    const player = createPlayer({ steps, hands, ready, reduced, held: () => document.hidden || !matchMedia(roomy).matches,
      onward: series && following ? onward : undefined,
      async restage() {
        // The first sample opens from an effect, where React can't render at once.
        await Promise.resolve();
        current.current?.close();
        const staged = staging(pictures, {
          confirm: question => player.acting() || window.confirm(question),
          stepMs: () => player.state().busy ? 20 : 480,
        });
        current.current = staged;
        hands.keepFocus(() => flushSync(() => show(previous => ({ staged, count: (previous?.count ?? 0) + 1 }))));
      } });
    return { hands, player };
  });
  const { step: index, status, busy, done, onward: counting } = useSyncExternalStore(player.subscribe, player.state);
  const wide = useMedia(roomy);
  const step = steps[index]!;
  const over = status === 'end' || status === 'exploring';

  useEffect(() => {
    void player.replay();
    return () => {
      player.stop();
      current.current?.close();
    };
  }, [player]);
  useEffect(() => { if (!wide) player.pause(); }, [wide, player]);
  useEffect(() => {
    function takeOver(event: Event) { if (personal(event)) player.takeOver(); }
    function move(event: KeyboardEvent) {
      if (event.key !== 'F6' || player.state().status === 'exploring') return;
      event.preventDefault();
      const usable = 'textarea, input:enabled, button:enabled, [tabindex]';
      const control = steps[player.state().step]!.ring;
      const target = control && hands.find(typeof control === 'function' ? control(hands) : control);
      const inside = card.current?.contains(document.activeElement);
      (inside ? target?.matches(usable) ? target : target?.querySelector<HTMLElement>(usable)
        : card.current?.querySelector<HTMLElement>('[data-first]'))?.focus();
    }
    const kinds = ['pointerdown', 'click', 'keydown', 'input'];
    // First, because taking over ends the hold on focus that a click has to undo.
    for (const kind of focusEvents) addEventListener(kind, hands.watchFocus, true);
    // Before the editor sees the event, so a simulated drag has ended when a real one begins.
    for (const kind of kinds) addEventListener(kind, takeOver, true);
    addEventListener('keydown', move, true);
    return () => {
      for (const kind of kinds) removeEventListener(kind, takeOver, true);
      removeEventListener('keydown', move, true);
      for (const kind of focusEvents) removeEventListener(kind, hands.watchFocus, true);
    };
  }, [hands, player, steps]);

  // Focus starts in the card. When whatever held it goes away or is hidden, the next button takes it.
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (active && active !== document.body && active.getClientRects().length) return;
    (status === 'exploring' ? stage.current?.querySelector<HTMLElement>('.workbench-scene')
      : card.current?.querySelector<HTMLElement>('[data-first]'))?.focus({ preventScroll: true });
  }, [status]);

  useLayoutEffect(() => {
    if (status === 'exploring') return;
    function place() {
      const box = card.current!, halo = ring.current!;
      const control = !over && busy !== 'rebuilding' && step.ring;
      const target = control && hands.find(typeof control === 'function' ? control(hands) : control)?.getBoundingClientRect();
      const height = box.offsetHeight, width = box.offsetWidth;
      let left = (innerWidth - width) / 2, top = (innerHeight - height) / 2;
      halo.hidden = !target;
      if (target) {
        Object.assign(halo.style, { left: target.left - 5 + 'px', top: target.top - 5 + 'px',
          width: target.width + 10 + 'px', height: target.height + 10 + 'px' });
        if (step.side === 'right') {
          [left, top] = [target.right + 18, target.bottom - height];
          // Under a control with no room above it, so that the card stays off it and off the bar.
          if (target.bottom < height) top = target.bottom + 16;
        }
        if (step.side === 'left') {
          const pane = hands.find('inspector')?.getBoundingClientRect() ?? target;
          [left, top] = [pane.left - width - 18, target.top - 20];
        }
        if (step.side === 'below') {
          [left, top] = [target.left - 20, target.bottom + 16];
          // Beside a control that reaches too far down to have the card under it.
          if (top + height > innerHeight) left = target.left - width - 18;
        }
        const scene = (step.side === 'canvas' || step.side === 'chat') && hands.find('scene')?.getBoundingClientRect();
        // Beside the canvas, over Chat, when the step needs the whole scene in view.
        if (scene && step.side === 'chat') {
          [left, top] = [scene.left - width - 18, scene.bottom - height - 14];
          // Above a control that is at the bottom of Chat itself.
          if (target.right > left && target.left < left + width && target.bottom > top) top = Math.min(top, target.top - height - 18);
        }
        // A narrow canvas can't hold the whole card, which then gives way on the left, clear of the Inspector.
        else if (scene) [left, top] = [Math.min(scene.left + 18, scene.right - width - 18), scene.bottom - height - 14];
      }
      box.style.left = Math.max(12, Math.min(left, innerWidth - width - 12)) + 'px';
      box.style.top = Math.max(12, Math.min(top, innerHeight - height - 12)) + 'px';
    }
    // The editor moves its controls as it works, so follow them for as long as the card is open.
    let frame = 0;
    function follow() {
      player.look();
      place();
      frame = requestAnimationFrame(follow);
    }
    place();
    frame = requestAnimationFrame(follow);
    return () => cancelAnimationFrame(frame);
  }, [hands, player, step, busy, over, status]);

  const still = !!busy || !wide;
  const state = !wide ? tooNarrow : busy === 'rebuilding' ? 'Setting up the sample scene…'
    : status === 'failed' ? 'This step didn’t finish. Replay the tour, or go back to your work.'
    : status === 'yours' ? done ? '✓ Done. Choose Next when you’re ready.' : 'Your turn. ' + (step.ask ?? 'Look around, then choose Next.')
    : status === 'paused' ? 'Paused' : 'Playing. Click in the editor to take over.';
  const limit = watchOnly(listing, session);
  // The tour's own changes leave the editor alone. Drawing it again between a person's input and React reading that
  // input would put the old value back.
  const editor = useMemo(() => shown && <Fragment key={shown.count}>{shown.staged.show(
    // The editor's own shortcuts stay out of the tour's buttons.
    <div className="tour-bar" onKeyDown={event => event.stopPropagation()}>
      <span className="tour-chip">Sample scene</span>
      {tours(player.pause)}
      <Button tone="quiet" onClick={exit}>Exit</Button>
    </div>)}</Fragment>, [shown, player, tours, exit]);
  // Screen readers hear a step from one string of its own. The parts on screen would each be read, and then all again.
  const part = series && `Tour ${place + 1} of ${listed.length}`;
  const next = following && 'Next: ' + following.name;
  const spoken = !shown || busy === 'rebuilding' ? '' : (over ? [end.title + '.', end.body, series && next && next + '.']
    : [!index && part && part + '.', `Step ${index + 1} of ${steps.length}. ${step.title}.`, step.body, step.note, !index && limit])
    .filter(Boolean).join(' ');
  const leave = <Button tone="quiet" onClick={exit}>Back to my work</Button>;
  return <>
    <HomeLink value={false}><div className="tour-stage" ref={stage} aria-busy={!!busy}>
      {editor}
    </div></HomeLink>
    {status !== 'exploring' && <div className="ember">
      <div className="tour-ring" ref={ring} aria-hidden="true" hidden />
      <div className="tour-cursor" ref={cursor} aria-hidden="true" hidden>
        <svg width="22" height="26" viewBox="0 0 22 26">
          <path d="M2 2v19l5-4.6 3.4 7.6 3.6-1.6-3.4-7.4H18z" fill="#fffaf5" stroke="#1d1a19" strokeWidth="1.6" strokeLinejoin="round" />
        </svg>
      </div>
      <section className="tour-card" ref={card} role="dialog" aria-label={listing.name + ' tour'} aria-describedby="tour-hint"
        onKeyDown={event => { if (event.key === 'Escape') exit(); }}>
        {over ? <>
          {part && <div className="tour-count"><span>{part} · {listing.name}</span></div>}
          <h2>{end.title}</h2><p>{end.body}</p>
        </> : <>
          <div className="tour-count"><span>{part && part + ' · '}{listing.name}</span>
            <span><span className="tour-hint">Step </span>{index + 1} of {steps.length}</span></div>
          <h2>{step.title}</h2>
          <p>{step.body}</p>
          {step.note && <p className="tour-aside">{step.note}</p>}
          {!index && limit && <p className="tour-aside">{limit}</p>}
        </>}
        <div className="tour-hint" aria-live="polite" aria-atomic="true">{spoken}</div>
        <p id="tour-hint" className="tour-hint">Press F6 to move between this card and the highlighted control. Press Escape here to leave the tour.</p>
        {!over && !index && <div className="tour-pair">
          <div><Picture width={pair.width} height={pair.height} layers={pair.before} pictures={pictures} />Before</div>
          <span aria-hidden="true">→</span>
          <div><Picture width={pair.width} height={pair.height} layers={pair.after} pictures={pictures} />After</div>
        </div>}
        {!over && <div className="tour-parts" aria-hidden="true">{steps.map(({ title }, part) =>
          <i key={title} className={part <= index ? 'on' : ''} />)}</div>}
        {over ? <div className="tour-end" key="end">
          {counting ? <>
            <Button tone="primary" aria-disabled={still} onClick={() => { if (!still) onward(); }}>{next}</Button>
            {/* Focus starts here, where the next tour can be held back. */}
            <Button data-first aria-disabled={still} onClick={() => { if (!still) void player.toggle(); }}>
              {counting === 'counting' ? 'Pause' : 'Play'}</Button>
            <Button onClick={player.explore}>Try it in this sample</Button>
          </> : <>
            <Button data-first tone="primary" onClick={player.explore}>Try it in this sample</Button>
            {next && <Button aria-disabled={still} onClick={() => { if (!still) onward(); }}>{next}</Button>}
          </>}
          <div className="tour-actions"><Button tone="quiet" onClick={() => { void player.replay(); }}>Replay</Button>{leave}</div>
        </div> : status === 'failed' ? <div className="tour-actions" key="failed">
          <Button data-first tone="primary" onClick={() => { void player.replay(); }}>Replay</Button>{leave}
        </div> : <div className="tour-actions" key="moves">
          <Button aria-disabled={still || !index} onClick={() => { if (!still) void player.back(); }}>Back</Button>
          <Button data-first aria-disabled={still} onClick={() => { if (!still) void player.toggle(); }}>
            {status === 'yours' ? 'Resume tour' : status === 'paused' ? 'Play' : 'Pause'}</Button>
          <Button {...status !== 'playing' && (done || status === 'paused') && { tone: 'primary' }} aria-disabled={still}
            onClick={() => { if (!still) void player.next(); }}>{index === steps.length - 1 ? 'Finish' : 'Next'}</Button>
        </div>}
        {!over && <div className={'tour-state' + (status === 'yours' && done ? ' done' : '')} role="status">{state}</div>}
        {over && (counting || (!wide && next)) && <div className="tour-state" role="status">
          {!wide ? tooNarrow : counting === 'counting' ? 'The next tour starts in a few seconds.' : 'Paused. The next tour waits for you.'}</div>}
      </section>
    </div>}
  </>;
}
