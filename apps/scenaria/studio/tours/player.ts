import type { BuiltScene, JobView, Point } from '../../../../libs/scenaria/contracts/index.ts';
import type { Plan } from '../concept/plan.ts';
import type { Control } from './controls.ts';

/** The page a sample shows. Only a tour that starts before a scene sees any but the last. */
export type Page = 'home' | 'wait' | 'review' | 'build' | 'scene';

/** What a step can ask of the sample: its saved data, and the state of marked controls. Never the wording on the page. */
export type View = {
  page: () => Page;
  // The plan in concept review, as the person left it.
  plan: () => Plan | undefined;
  // Only the scene page has one.
  scene: () => BuiltScene;
  // How many edits Undo would take back.
  edits: () => number;
  jobs: () => readonly JobView[];
  // In view and enabled.
  usable: (control: Control) => boolean;
  pressed: (control: Control) => boolean;
  value: (control: Control) => string;
  // How many finished marks of each kind the cutout has.
  marks: (mode: 'keep' | 'remove') => number;
};
type Test = (see: View) => boolean;

export type Action =
  | { click: Control }
  | { type: string; into: Control }
  // Each number is how far from its start the control goes next, as a part of the scene's width.
  | { drag: Control; by: readonly number[] }
  // A stroke over the picture under a control, from the first point to the last, in that picture's own pixels.
  | { mark: Control; along: readonly Point[] }
  // How far along its range the slider goes, from 0 to 1. One already there is left alone.
  | { slide: Control; to: number }
  // Press a scene element on the canvas, where no control stands for it.
  | { pick: string }
  | { until: Test }
  | { rest: number };

export type Step = {
  title: string; body: string; note?: string;
  // What to try after taking over.
  ask?: string;
  // The control to highlight, and where the card goes.
  ring?: Control | ((see: View) => Control);
  side: 'center' | 'left' | 'right' | 'below' | 'canvas' | 'chat';
  // Reading time before and after the actions.
  before: number; after: number;
  act?: readonly Action[];
  // The next step can go on from here: true only when the sample is just as the tour itself would leave it, apart
  // from choices no later step depends on. Next rebuilds otherwise. Without it, nothing a person does counts.
  done?: Test;
};

/** Everything the player does to the page. */
export type Hands = View & {
  ready: () => boolean;
  reveal: (control: Control) => void;
  // Bring the control into view, with the cursor on it, or on a pixel of the picture under it.
  point: (control: Control, start?: Point) => void;
  press: () => void;
  click: (control: Control) => void;
  write: (control: Control, text: string) => void;
  // How far along its range a slider is, and moving it there.
  level: (control: Control) => number;
  slide: (control: Control, part: number) => void;
  // The cursor on a scene element, and a press on it there.
  aim: (element: string) => void;
  pick: (element: string) => void;
  // With a start, each point is a pixel of the picture. Without one, it is how far to go, as parts of the scene's width.
  grab: (control: Control, start?: Point) => void;
  drag: (to: Point) => void;
  drop: () => void;
  // The actions so far are over, so focus no longer has to stay where it was.
  settle: () => void;
  // Let go of everything. A drag in progress is canceled.
  release: () => void;
};

export type State = {
  step: number;
  // yours: a person took over. exploring: the tour is over and the sample stays open.
  status: 'playing' | 'paused' | 'yours' | 'failed' | 'end' | 'exploring';
  busy?: 'performing' | 'rebuilding' | undefined;
  done: boolean;
  // At the end of a tour that another follows: whether the time until it starts is running.
  onward?: 'counting' | 'paused' | undefined;
};

const frame = 20;
const limit = 10_000;
const lead = 500, travel = 780, push = 260, settle = 300, letter = 40, leg = 880;
// How long an end card stays before the next tour.
const stay = 4000;

/** How long a tour takes to watch, without the time its sample's jobs run. */
export function playingTime(steps: readonly Step[]) {
  return steps.reduce((sum, { before, after, act = [] }) => sum + lead + before + after + act.reduce((time, action) => time
    + ('rest' in action ? action.rest : 'until' in action ? 0 : travel + settle
      + ('type' in action ? action.type.length * letter : 'drag' in action ? action.by.length * leg
        : 'mark' in action ? (action.along.length - 1) * leg : 'slide' in action ? leg : push)), 0), 0);
}

/**
 * Plays the steps, and stops when a person takes over. Nothing here repairs a sample that a person changed:
 * every jump goes through `go`, which moves straight on, performs the current step, or rebuilds the sample.
 */
export function createPlayer({ steps, hands, restage, held, reduced, onward, ready }: {
  steps: readonly Step[]; hands: Hands;
  // Whether a new sample can be used, for a tour that starts without a canvas.
  ready?: ((see: View) => boolean) | undefined;
  // Start the tour that follows this one.
  onward?: (() => void) | undefined;
  // Replace the sample with a new one.
  restage: () => Promise<void>;
  // The window can't show the tour now, so its time stands still.
  held: () => boolean;
  reduced: () => boolean;
}) {
  const stopped = new Error('Stopped');
  const listeners = new Set<() => void>();
  let state: State = { step: 0, status: 'paused', done: false };
  let run = 0;
  // Nothing has touched the sample since this step began.
  let fresh = false;
  // The tour finished this step itself, and nothing has touched the sample since.
  let acted = false;

  function set(changes: Partial<State>) {
    state = { ...state, ...changes };
    listeners.forEach(listener => listener());
  }
  function stop() {
    hands.release();
    fresh = acted = false;
    return ++run;
  }
  const finished = () => acted || (state.status === 'yours' && !!steps[state.step]!.done?.(hands));

  // Quick steps ignore Pause, because they only prepare the sample.
  async function wait(mine: number, quick: boolean, over: (waited: number) => boolean) {
    const going = () => !held() && (quick || state.status === 'playing' || state.onward === 'counting');
    for (let waited = 0; !(going() && over(waited));) {
      const last = Date.now();
      await new Promise(resolve => { setTimeout(resolve, frame); });
      if (mine !== run) throw stopped;
      // A sleeping computer or a changed clock must not skip or fail a step.
      if (going()) waited += Math.max(0, Math.min(Date.now() - last, 4 * frame));
    }
  }
  const until = (mine: number, quick: boolean, test: () => boolean) => wait(mine, quick, waited => {
    if (test()) return true;
    if (waited > limit) throw new Error('Waited too long');
    return false;
  });

  async function perform(action: Action, mine: number, quick: boolean) {
    const rest = (ms: number) => wait(mine, quick, waited => waited >= (quick ? 1 : ms));
    if ('rest' in action) return quick ? undefined : rest(action.rest);
    if ('until' in action) return until(mine, quick, () => action.until(hands));
    const control = 'click' in action ? action.click : 'type' in action ? action.into : 'drag' in action ? action.drag
      : 'mark' in action ? action.mark : 'slide' in action ? action.slide : 'board';
    const start = 'mark' in action ? action.along[0] : undefined;
    await until(mine, quick, () => hands.usable(control));
    if ('type' in action && hands.value(control) === action.type) return;
    if ('slide' in action && Math.abs(hands.level(control) - action.to) < 0.001) return;
    if ('pick' in action) hands.aim(action.pick);
    else hands.point(control, start);
    if (!quick) await rest(travel);
    const whole = quick || reduced();
    if ('click' in action || 'pick' in action) {
      hands.press();
      if (!quick) await rest(push);
      if ('pick' in action) hands.pick(action.pick);
      else hands.click(control);
    } else if ('type' in action) {
      for (let length = whole ? action.type.length : 1; length <= action.type.length; length++) {
        hands.write(control, action.type.slice(0, length));
        await rest(letter);
      }
    } else if ('slide' in action) {
      const from = hands.level(control);
      const moves = whole ? 1 : leg / frame;
      for (let move = 1; move <= moves; move++) {
        hands.slide(control, from + (action.to - from) * move / moves);
        await rest(whole ? leg : frame);
      }
    } else {
      hands.grab(control, start);
      let from = start ?? { x: 0, y: 0 };
      for (const to of 'mark' in action ? action.along.slice(1) : action.by.map(x => ({ x, y: 0 }))) {
        const moves = whole ? 1 : leg / frame;
        for (let move = 1; move <= moves; move++) {
          hands.drag({ x: from.x + (to.x - from.x) * move / moves, y: from.y + (to.y - from.y) * move / moves });
          await rest(whole ? leg : frame);
        }
        from = to;
      }
      hands.drop();
    }
    await rest(settle);
  }

  /** The one way to move to a step. A target past the last step ends the tour. */
  async function go(target: number, how: 'straight' | 'performing' | 'rebuilding') {
    let mine = stop();
    set({ status: reduced() || held() ? 'paused' : 'playing', busy: how === 'straight' ? undefined : how, done: false, onward: undefined,
      ...(how === 'rebuilding' && { step: target }) });
    try {
      if (how === 'rebuilding') {
        await restage();
        await until(mine, true, () => ready ? ready(hands) : hands.ready());
      }
      if (how !== 'straight') {
        for (const step of steps.slice(how === 'rebuilding' ? 0 : state.step, target)) {
          for (const action of step.act ?? []) await perform(action, mine, true);
        }
        hands.settle();
      }
      for (const [index, step] of [...steps.entries()].slice(target)) {
        acted = false;
        fresh = true;
        set({ step: index, busy: undefined, done: false });
        const ring = typeof step.ring === 'function' ? step.ring(hands) : step.ring;
        if (ring) hands.reveal(ring);
        await wait(mine, false, waited => waited >= lead + step.before);
        fresh = false;
        for (const action of step.act ?? []) await perform(action, mine, false);
        hands.settle();
        acted = true;
        set({ done: true });
        await wait(mine, false, waited => waited >= step.after);
      }
      mine = stop();
      set({ status: 'end', busy: undefined, ...(onward && { onward: reduced() || held() ? 'paused' : 'counting' }) });
      if (onward) {
        await wait(mine, false, waited => waited >= stay);
        onward();
      }
    } catch (error) {
      if (mine !== run) return;
      console.error('Tour step failed', error);
      stop();
      set({ status: 'failed', busy: undefined });
    }
  }
  const moving = () => !state.busy && ['playing', 'paused', 'yours'].includes(state.status);

  return {
    state: () => state,
    subscribe(this: void, listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    // While the tour acts, it answers the editor's questions itself.
    acting: () => !!state.busy || state.status === 'playing',
    replay: () => go(0, 'rebuilding'),
    next() {
      if (!moving()) return;
      const target = state.step + 1;
      // Nothing follows the last step, so there is nothing to prepare after it.
      return go(target, finished() ? 'straight' : fresh ? 'performing' : target === steps.length ? 'straight' : 'rebuilding');
    },
    back() {
      if (moving() && state.step) return go(state.step - 1, 'rebuilding');
    },
    toggle() {
      if (state.onward) return set({ onward: state.onward === 'counting' ? 'paused' : 'counting' });
      if (!moving()) return;
      if (state.status === 'yours') return go(state.step, 'rebuilding');
      set({ status: state.status === 'playing' ? 'paused' : 'playing' });
    },
    pause(this: void) {
      if (state.status === 'playing') set({ status: 'paused' });
      if (state.onward) set({ onward: 'paused' });
    },
    takeOver() {
      // At the end there is nothing to hand over, only the next tour to hold back.
      if (state.onward) return set({ onward: 'paused' });
      if (!state.busy && !['playing', 'paused'].includes(state.status)) return;
      stop();
      set({ status: 'yours', busy: undefined, done: false });
    },
    // A person can finish a step, or undo it, at any time.
    look() {
      if (state.status === 'yours' && finished() !== state.done) set({ done: finished() });
    },
    explore(this: void) {
      stop();
      set({ status: 'exploring', onward: undefined });
    },
    stop: () => { stop(); },
  };
}
