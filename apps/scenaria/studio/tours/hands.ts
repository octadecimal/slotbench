import { flushSync } from 'react-dom';
import type { Point } from '../../../../libs/scenaria/contracts/index.ts';
import type { Control } from './controls.ts';
import type { Hands } from './player.ts';
import type { Sample } from './sample.ts';

// No real pointer has this ID, so a person's own moves never join the tour's drag.
const pointerId = 90210;

/** What `watchFocus` needs to hear, before the editor does. */
export const focusEvents = ['focusin', 'click', 'keydown', 'keyup', 'mousedown', 'mouseup'];

/** Works the sample's real controls. Its events are the page's own, so the browser marks them as untrusted. */
export function createHands({ stage, cursor, sample, reduced }: {
  stage: () => HTMLElement | null; cursor: () => HTMLElement | null; sample: () => Sample; reduced: () => boolean;
}): Hands & { find: (control: Control) => HTMLElement | undefined; keepFocus: (act: () => void) => void;
  // Hears every event named in `focusEvents`.
  watchFocus: (event: Event) => void } {
  // The place is where the pointer is now. What it draws on can already be gone when the drag is canceled.
  let dragging: { control: HTMLElement; place: Point; on: (to: Point) => Point } | undefined;
  const find = (control: Control) => [...stage()!.querySelectorAll<HTMLElement>(`[data-tour="${control}"]`)]
    .find(node => node.getClientRects().length > 0);
  function get(control: Control) {
    const node = find(control);
    if (!node) throw new Error('The tour can’t find ' + control);
    return node;
  }
  function show(x: number, y: number) {
    const node = cursor();
    if (!node || reduced()) return;
    node.hidden = false;
    node.style.transform = `translate(${x}px, ${y}px)`;
  }
  const inside = (node: EventTarget | null) => node instanceof Node && !!stage()?.contains(node);
  // Where focus belongs while a step's actions run.
  let held: Element | null = null;
  // A person's own key or press is about to move focus.
  let moving = false;
  function restore() {
    if (held instanceof HTMLElement && held.isConnected && document.activeElement !== held && inside(document.activeElement)) {
      held.focus({ preventScroll: true });
    }
  }
  /** The tour's own actions must not take keyboard focus from the card. */
  function keepFocus(act: () => void) {
    held = document.activeElement;
    act();
    // At once, because the next key pressed would reach the editor. `watchFocus` returns focus that moves later.
    restore();
  }
  function watchFocus(event: Event) {
    const { type, target } = event;
    if (type === 'click') {
      if (!held || !event.isTrusted || !(target instanceof Element && inside(target))) return;
      // Assistive technology can move focus and then click without a press. That focus went back to the card, so it moves again.
      held = null;
      target.closest<HTMLElement>('button, input, textarea, select, summary, a[href], [tabindex]')?.focus({ preventScroll: true });
      return;
    }
    if (type !== 'focusin') {
      // The browser moves focus before anything else can run, so the next focus to arrive is the person's.
      moving = event.isTrusted && (event instanceof KeyboardEvent ? type === 'keydown' && ['Tab', 'F6'].includes(event.key)
        : type === 'mousedown' && inside(target));
      return;
    }
    if (held && !inside(target)) held = target as Element;
    else if (moving) held = null;
    else restore();
    moving = false;
  }
  function send(control: HTMLElement, type: string, clientX: number, clientY: number) {
    control.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId, pointerType: 'mouse', isPrimary: true,
      button: type === 'pointermove' ? -1 : 0, buttons: type === 'pointerup' || type === 'pointercancel' ? 0 : 1, clientX, clientY }));
  }
  const pointer = (type: string) => send(dragging!.control, type, dragging!.place.x, dragging!.place.y);
  // The editor must have taken a press in before anything ends it, or it would stay held.
  const down = (act: () => void) => keepFocus(() => flushSync(act));
  function fill(field: HTMLElement, value: string) {
    // React ignores a value set through its own property, as it does for a repeated input.
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }
  const level = ({ min, max, value }: HTMLInputElement) => (Number(value) - Number(min)) / (Number(max) - Number(min) || 1);
  function thumb(slider: HTMLElement) {
    const { left, width } = slider.getBoundingClientRect();
    // The middle of the thumb stops short of each end.
    return left + 8 + level(slider as HTMLInputElement) * (width - 16);
  }
  /** Where a pixel of the picture under a control is on the page. */
  function pixel(control: HTMLElement, { x, y }: Point): Point {
    return new DOMPoint(x, y).matrixTransform(control.querySelector('g')!.getScreenCTM()!);
  }
  /** Where an element of the scene sits on the canvas. */
  function spot(element: string) {
    const board = get('board').getBoundingClientRect();
    const { size, placements } = sample().controller.scene.layouts.landscape;
    const { position } = placements[element]!;
    return { x: board.left + position.x / size.width * board.width, y: board.top + position.y / size.height * board.height };
  }
  return {
    find, keepFocus, watchFocus,
    settle() {
      restore();
      held = null;
    },
    scene: () => sample().controller.scene,
    edits: () => sample().controller.edits,
    jobs: () => sample().snapshot().jobs,
    // The board has its name once the canvas can draw, and a drag on it needs that. A slow machine takes longer.
    ready: () => sample().controller.ready && !!stage() && !!find('board'),
    usable: control => !!find(control) && !find(control)!.matches(':disabled'),
    pressed: control => find(control)?.getAttribute('aria-pressed') === 'true',
    value: control => (find(control) as HTMLTextAreaElement | undefined)?.value ?? '',
    marks: mode => find('marks')?.querySelectorAll(`[data-mark="${mode}"]`).length ?? 0,
    reveal: control => { find(control)?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); },
    point(control, start) {
      const node = get(control);
      node.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      const { left, top, width, height } = node.getBoundingClientRect();
      cursor()?.classList.remove('dragging');
      if (start) {
        const { x, y } = pixel(node, start);
        show(x, y);
      } else show(node.matches('[type=range]') ? thumb(node) : left + Math.min(width / 2, 110), top + height / 2);
    },
    press: () => { cursor()?.classList.add('press'); },
    click(control) {
      keepFocus(() => get(control).click());
      setTimeout(() => cursor()?.classList.remove('press'), 300);
    },
    aim(element) {
      get('board').scrollIntoView({ block: 'nearest', inline: 'nearest' });
      const { x, y } = spot(element);
      show(x, y);
    },
    pick(element) {
      const board = get('board');
      const { x, y } = spot(element);
      down(() => send(board, 'pointerdown', x, y));
      send(board, 'pointerup', x, y);
      setTimeout(() => cursor()?.classList.remove('press'), 300);
    },
    write(control, text) {
      fill(get(control), text);
    },
    level: control => level(get(control) as HTMLInputElement),
    slide(control, part) {
      const node = get(control) as HTMLInputElement;
      const [min, max] = [Number(node.min), Number(node.max)];
      fill(node, String(Math.round(min + part * (max - min))));
      cursor()?.classList.add('dragging');
      const { top, height } = node.getBoundingClientRect();
      show(thumb(node), top + height / 2);
    },
    grab(control, start) {
      const node = get(control);
      const { left, top, width, height } = node.getBoundingClientRect();
      cursor()?.classList.add('dragging');
      // Both the divider and what can be dragged on the canvas move across the board.
      const board = get('board').clientWidth;
      const on = (to: Point) => start ? pixel(node, to) : { x: left + width / 2 + to.x * board, y: top + height / 2 + to.y * board };
      dragging = { control: node, place: on(start ?? { x: 0, y: 0 }), on };
      down(() => pointer('pointerdown'));
    },
    drag(to) {
      dragging!.place = dragging!.on(to);
      pointer('pointermove');
      show(dragging!.place.x, dragging!.place.y);
    },
    drop() {
      pointer('pointerup');
      dragging = undefined;
      cursor()?.classList.remove('dragging');
    },
    release() {
      if (dragging) pointer('pointercancel');
      dragging = undefined;
      held = null;
      const node = cursor();
      if (!node) return;
      node.hidden = true;
      node.classList.remove('press', 'dragging');
    },
  };
}
