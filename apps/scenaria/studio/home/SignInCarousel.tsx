import {
  useEffect, useId, useRef, useState, useSyncExternalStore,
  type FocusEvent, type KeyboardEvent, type PointerEvent,
} from 'react';
import { Button } from '../../../../libs/scenaria/ui/index.tsx';
import { ArrangeScene, ConceptScene, LayersScene, PromptScene, RefineScene, SceneArt } from './SignInScenes.tsx';
import './sign-in-carousel.css';

const slides = [
  {
    tab: 'Prompt', chip: 'Scene prompt', title: 'Describe the scene', Scene: PromptScene,
    description: 'Write the setting, mood and elements in your own words.',
  },
  {
    tab: 'Concept', chip: 'Scene approved', title: 'Approve a painted direction', Scene: ConceptScene,
    description: 'Explore variations, then build from the one you choose.',
  },
  {
    tab: 'Layers', chip: '5 editable layers', title: 'Built in layers you can edit', Scene: LayersScene,
    description: 'The background, frame, reels and props stay separate.',
  },
  {
    tab: 'Arrange', chip: 'Background intact', title: 'Move a prop, keep the scenery', Scene: ArrangeScene,
    description: 'Drag, resize or hide it. The view behind is already painted.',
  },
  {
    tab: 'Refine', chip: 'Original saved', title: 'Refine one prop by prompt', Scene: RefineScene,
    description: 'A new variant keeps the placement and the original.',
  },
] as const;

// The tab's progress bar runs for the same time. See --car-cycle.
const cycleTime = 5200;
const reducedReason = 'Playback is disabled because reduced motion is enabled.';

type SlideState = {
  active: number;
  cycle: number;
  previous: { index: number; cycle: number } | null;
};

function startSlide(slide: SlideState, active: number): SlideState {
  return {
    active,
    cycle: slide.cycle + 1,
    previous: active === slide.active ? slide.previous : { index: slide.active, cycle: slide.cycle },
  };
}

function subscribeMotion(listener: () => void) {
  const query = matchMedia('(prefers-reduced-motion: reduce)');
  query.addEventListener('change', listener);
  return () => query.removeEventListener('change', listener);
}
const prefersReducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

function PlaybackIcon({ stopped }: { stopped: boolean }) {
  return <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
    {stopped ? <path d="M8 5l11 7-11 7z" fill="currentColor" />
      : <path d="M8 5v14M16 5v14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />}
  </svg>;
}

export default function SignInCarousel() {
  const id = useId();
  const panelId = id + 'panel';
  const reasonId = id + 'reason';
  const tabId = (index: number) => id + 'tab-' + index;

  // Every change of slide, and every replay of one, starts a new cycle.
  const [{ active, cycle, previous }, setSlide] = useState<SlideState>({ active: 0, cycle: 0, previous: null });
  const [announce, setAnnounce] = useState(false);
  const [userPaused, setUserPaused] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [hidden, setHidden] = useState(document.hidden);
  const reducedMotion = useSyncExternalStore(subscribeMotion, prefersReducedMotion);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const leavingSlide = useRef<HTMLDivElement>(null);
  const left = useRef({ cycle, time: cycleTime });

  const stopped = userPaused || reducedMotion;
  const paused = stopped || hovered || focused || hidden;

  function show(index: number, chosen: boolean) {
    setAnnounce(chosen);
    setSlide(slide => startSlide(slide, index));
  }

  useEffect(() => {
    if (!previous) return;
    const fade = leavingSlide.current?.getAnimations().find(animation =>
      'transitionProperty' in animation && animation.transitionProperty === 'opacity');
    const finish = () => setSlide(slide =>
      slide.previous === previous ? { ...slide, previous: null } : slide);
    if (fade) void fade.finished.then(finish, finish);
    else finish();
  }, [previous]);

  useEffect(() => {
    function changed() {
      setHidden(document.hidden);
      if (document.hidden) return;
      // Scenes keep running in a hidden tab. Replay this one from the start.
      setAnnounce(false);
      setSlide(slide => ({ ...slide, cycle: slide.cycle + 1 }));
    }
    document.addEventListener('visibilitychange', changed);
    return () => document.removeEventListener('visibilitychange', changed);
  }, []);

  useEffect(() => {
    if (stopped || left.current.cycle !== cycle) left.current = { cycle, time: cycleTime };
    if (paused) return;
    const started = Date.now();
    const timer = setTimeout(() => {
      setAnnounce(false);
      setSlide(slide => startSlide(slide, (slide.active + 1) % slides.length));
    }, left.current.time);
    return () => {
      clearTimeout(timer);
      left.current.time = Math.max(1, left.current.time - (Date.now() - started));
    };
  }, [paused, stopped, cycle]);

  function togglePlayback() {
    if (userPaused) {
      // The pointer or focus is still on the button. Play anyway.
      setHovered(false);
      setFocused(false);
      setAnnounce(false);
      setSlide(slide => ({ ...slide, cycle: slide.cycle + 1, previous: null }));
    }
    setUserPaused(!userPaused);
  }

  function hover(event: PointerEvent, over: boolean) {
    if (event.pointerType === 'mouse') setHovered(over);
  }

  function blur(event: FocusEvent) {
    if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
  }

  function navigate(event: KeyboardEvent) {
    let target: number;
    switch (event.key) {
      case 'ArrowRight': target = (active + 1) % slides.length; break;
      case 'ArrowLeft': target = (active + slides.length - 1) % slides.length; break;
      case 'Home': target = 0; break;
      case 'End': target = slides.length - 1; break;
      default: return;
    }
    event.preventDefault();
    show(target, true);
    tabs.current[target]?.focus();
  }

  const current = slides[active]!;
  const playback = stopped ? 'Play carousel' : 'Pause carousel';
  return <section className={'sign-in-carousel' + (stopped ? ' is-stopped' : paused ? ' is-waiting' : '')}
    aria-roledescription="carousel" aria-label="Scenaria feature highlights"
    data-paused={paused} data-stopped={stopped}
    onPointerEnter={event => hover(event, true)} onPointerLeave={event => hover(event, false)}
    onFocus={event => setFocused(event.target.matches(':focus-visible'))} onBlur={blur}>
    <div id={panelId} role="tabpanel" aria-labelledby={tabId(active)}>
      <div className="car-head">
        <span className="car-eyebrow">0{active + 1} · {current.tab}</span>
        <span className="car-chip">{current.chip}</span>
      </div>
      <div className="car-stage" aria-hidden="true">
        <SceneArt />
        {slides.map(({ tab, Scene }, index) => {
          const on = index === active;
          const leaving = previous?.index === index;
          const play = (on || leaving) && !stopped;
          return <div key={tab} ref={leaving ? leavingSlide : undefined}
            className={'car-slide' + (on ? ' on' : leaving ? ' leaving' : '') + (play ? ' play' : '')} data-slide={index}>
            <Scene key={on ? cycle : leaving ? previous.cycle : 'idle'} />
          </div>;
        })}
      </div>
      <div className="car-foot">
        <div className="car-captions">
          <div className="car-caption" aria-live={announce ? 'polite' : 'off'} aria-atomic="true">
            <strong>{current.title}</strong>{' '}
            <span>{current.description}</span>
          </div>
          {/* Hidden copies reserve the tallest caption, so slides never move the tabs. */}
          {slides.map(({ tab, title, description }) => <div key={tab} className="car-caption-space" aria-hidden="true">
            <strong>{title}</strong><span>{description}</span>
          </div>)}
        </div>
        <Button className="car-playback" aria-label={playback} title={reducedMotion ? reducedReason : playback}
          aria-describedby={reducedMotion ? reasonId : undefined} disabled={reducedMotion} onClick={togglePlayback}>
          <PlaybackIcon stopped={stopped} />
        </Button>
        {reducedMotion && <span id={reasonId} hidden>{reducedReason}</span>}
      </div>
    </div>
    <div className="car-tabs" role="tablist" aria-label="Feature highlights">
      {slides.map(({ tab }, index) => {
        const selected = index === active;
        return <button key={tab} ref={node => { tabs.current[index] = node; }} id={tabId(index)} type="button" role="tab"
          className="car-tab" aria-selected={selected} aria-controls={panelId} tabIndex={selected ? 0 : -1}
          onClick={() => show(index, true)} onKeyDown={navigate}>
          <span className="car-tab-number">0{index + 1}</span> {tab}
          <i key={selected ? cycle : 'idle'} className="car-progress" aria-hidden="true" />
        </button>;
      })}
    </div>
  </section>;
}
