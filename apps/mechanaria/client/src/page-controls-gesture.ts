/**
 * How a press of Spin counts.
 *
 * At most one press is pending. It must begin while a spin can be asked for, and it pays
 * only on its own valid release. A newer press replaces it, because a browser may never
 * deliver that release. Spin, Space on the page and the rounds of Auto all start through
 * one function, which claims busy before any callback.
 */
export interface SpinGestureOptions {
  readonly page: Document;
  /** The Spin button. Space on the page counts as a press of it. */
  readonly button: HTMLButtonElement;
  readonly eligible: () => boolean;
  /** A new number for each round. A press ends with the round it began in. */
  readonly round: () => number;
  /** Pays one round for the input that did it. */
  readonly spin: (event: Event) => void;
  readonly isAutoActive: () => boolean;
  readonly stopAuto: () => void;
  /** Whether a press would skip now, and the skip. */
  readonly isSkippable: () => boolean;
  readonly skip: () => void;
}

export interface SpinGesture {
  /** Runs a start that no input asked for, as Auto does. */
  readonly start: (run: () => boolean) => boolean;
  /** Forgets the pending press. */
  readonly invalidate: () => void;
  /** Forgets the pending press when it can no longer pay. Call at every change. */
  readonly check: () => void;
  readonly stop: () => void;
}

/** What keeps its own Space. Anywhere else, Space is a press of Spin. */
const pageControl =
  "button,a[href],summary,input,textarea,select,[contenteditable],[role][tabindex]";

const activationOf = (key: string) =>
  key === " " || key === "Spacebar"
    ? "Space"
    : key === "Enter"
      ? "Enter"
      : undefined;

const shortcut = (e: KeyboardEvent | MouseEvent) =>
  e.ctrlKey || e.altKey || e.metaKey;
const modified = (e: KeyboardEvent | MouseEvent) => e.shiftKey || shortcut(e);
// `keyCode` is the only sign of composing that some browsers give on the last key.
const composing = (e: KeyboardEvent) => e.isComposing || e.keyCode === 229;
const mouseLike = (type: string | undefined) =>
  type === "mouse" || type === "pen";

type Held =
  | { readonly key: string; readonly round: number }
  | {
      readonly pointer: number;
      readonly type: string;
      readonly round: number;
    };

export function createSpinGesture({
  page,
  button,
  eligible,
  round,
  spin,
  isAutoActive,
  stopAuto,
  isSkippable,
  skip,
}: SpinGestureOptions): SpinGesture {
  const window = page.defaultView;
  if (!window) throw new Error("The page is in no window.");
  const used = new WeakSet<Event>();
  const listening = new AbortController();
  let pending: Held | undefined;
  let busy = false;
  // Set until the next task after a key event or a release on Spin, so that the input's
  // own click after it is not read as an activation by a screen reader.
  let latched = false;
  let latchTimer: number | undefined;

  const drop = () => {
    pending = undefined;
  };
  const latch = () => {
    latched = true;
    window.clearTimeout(latchTimer);
    latchTimer = window.setTimeout(() => {
      latched = false;
    });
  };
  const isOnButton = (target: EventTarget | null) =>
    target instanceof window.Node && button.contains(target);
  /** Whether a key on this target is a key of Spin. */
  const isSpinKey = (e: KeyboardEvent) =>
    isOnButton(e.target) ||
    (activationOf(e.key) === "Space" &&
      !(e.target instanceof window.Element && e.target.closest(pageControl)));
  const isInside = (e: PointerEvent) => {
    const r = button.getBoundingClientRect();
    return (
      e.clientX >= r.left &&
      e.clientX <= r.right &&
      e.clientY >= r.top &&
      e.clientY <= r.bottom &&
      button.contains(page.elementFromPoint(e.clientX, e.clientY))
    );
  };

  const start = (run: () => boolean) => {
    if (listening.signal.aborted || busy || !eligible()) return false;
    busy = true;
    drop();
    try {
      return run();
    } finally {
      busy = false;
    }
  };
  const pay = (event: Event) => {
    if (used.has(event)) return;
    start(() => {
      used.add(event);
      spin(event);
      return true;
    });
  };

  /** Skips when a press means skip now. True when this press did, and may do no more. */
  const skipped = (event: Event) => {
    if (used.has(event) || !isSkippable()) return false;
    used.add(event);
    drop();
    skip();
    return true;
  };

  /** What a fresh press and an activation by a screen reader share. */
  const taken = (event: Event) => {
    if (used.has(event) || skipped(event)) return true;
    if (!isAutoActive()) return false;
    used.add(event);
    drop();
    if (!button.disabled) stopAuto();
    return true;
  };

  const release = (event: Event, held: Held) => {
    if (isAutoActive() || button.disabled || round() !== held.round) return;
    pay(event);
  };

  // A button that is disabled and enabled again between two events still loses its press.
  const disabledWatch = new window.MutationObserver(drop);
  disabledWatch.observe(button, {
    attributes: true,
    attributeFilter: ["disabled"],
  });
  const flushDisabled = () => {
    if (disabledWatch.takeRecords().length > 0) drop();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    flushDisabled();
    const activation = activationOf(e.key);
    const token = e.code || activation;
    // A new press of the pending key proves that its release was lost.
    if (!e.repeat && pending && "key" in pending && pending.key === token) {
      drop();
    }
    if (!isSpinKey(e) || e.defaultPrevented) return;
    if (activation || composing(e)) latch();
    if (!activation || shortcut(e) || composing(e)) return;
    // Also keeps the game's own input from spinning for the same key.
    e.preventDefault();
    if (e.shiftKey || e.repeat || !token) return;
    if (taken(e)) return;
    drop();
    if (button.disabled || !eligible()) return;
    if (activation === "Enter") {
      pay(e);
      return;
    }
    used.add(e);
    pending = { key: token, round: round() };
  };

  const onKeyUp = (e: KeyboardEvent) => {
    flushDisabled();
    const activation = activationOf(e.key);
    const onSpin = isSpinKey(e);
    if (onSpin && (activation || composing(e))) {
      latch();
      if (activation && !shortcut(e) && !composing(e)) e.preventDefault();
    }
    const held = pending;
    if (!held || !("key" in held) || held.key !== (e.code || activation))
      return;
    drop();
    if (activation === "Space" && onSpin && !modified(e) && !composing(e)) {
      release(e, held);
    }
  };

  const onPointerDown = (e: PointerEvent) => {
    flushDisabled();
    // Any new contact drops a mouse or pen press, and a new primary one also drops an
    // older press of its own type.
    if (
      pending &&
      "pointer" in pending &&
      (mouseLike(pending.type) ||
        (e.isPrimary && pending.type === e.pointerType))
    ) {
      drop();
    }
    if (!isOnButton(e.target) || !isInside(e)) return;
    if (!e.isPrimary || e.button !== 0 || modified(e)) return;
    if (taken(e)) return;
    drop();
    if (button.disabled || !eligible()) return;
    used.add(e);
    pending = { pointer: e.pointerId, type: e.pointerType, round: round() };
  };

  const onPointerUp = (e: PointerEvent) => {
    flushDisabled();
    if (isOnButton(e.target)) latch();
    const held = pending;
    if (!held || !("pointer" in held) || held.pointer !== e.pointerId) return;
    drop();
    if (e.isPrimary && e.button === 0 && !modified(e) && isInside(e)) {
      release(e, held);
    }
  };

  const onPointerCancel = (e: PointerEvent) => {
    if (pending && "pointer" in pending && pending.pointer === e.pointerId) {
      drop();
    }
  };

  const onPointerMove = (e: PointerEvent) => {
    if (!pending || !("pointer" in pending)) return;
    if (!mouseLike(pending.type) || !mouseLike(e.pointerType)) return;
    if (
      e.buttons === 0 ||
      (e.pointerId === pending.pointer && (e.buttons & 1) === 0)
    ) {
      drop();
    }
  };

  /** From a screen reader or `click()`, which make no press and no key. */
  const onClick = (e: MouseEvent) => {
    if (!isOnButton(e.target) || e.detail !== 0 || modified(e) || latched) {
      return;
    }
    if ("pointerType" in e && e.pointerType !== "") return;
    if (!taken(e) && !button.disabled) pay(e);
  };

  const onBlur = (e: Event) => {
    if (
      e.target === window ||
      (pending && "key" in pending && isOnButton(e.target))
    ) {
      drop();
    }
  };

  const capture = { capture: true, signal: listening.signal };
  window.addEventListener("keydown", onKeyDown, capture);
  window.addEventListener("keyup", onKeyUp, capture);
  window.addEventListener("pointerdown", onPointerDown, capture);
  window.addEventListener("pointerup", onPointerUp, capture);
  window.addEventListener("pointercancel", onPointerCancel, capture);
  window.addEventListener("pointermove", onPointerMove, capture);
  window.addEventListener("click", onClick, capture);
  window.addEventListener("blur", onBlur, capture);
  window.addEventListener(
    "contextmenu",
    () => {
      if (pending && "pointer" in pending) drop();
    },
    capture,
  );
  page.addEventListener(
    "visibilitychange",
    () => {
      if (page.hidden) drop();
    },
    capture,
  );

  return {
    start,
    invalidate: drop,
    check() {
      flushDisabled();
      if (
        pending &&
        (!eligible() || button.disabled || round() !== pending.round)
      ) {
        drop();
      }
    },
    stop() {
      drop();
      window.clearTimeout(latchTimer);
      disabledWatch.disconnect();
      listening.abort();
    },
  };
}
