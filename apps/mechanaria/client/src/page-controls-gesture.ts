/**
 * Who a press belongs to. One press does one thing, decided when it begins.
 *
 * Paying and stopping the reels wait for the release of the press. At most one such press
 * is pending: it must begin while it can do what it is for, and a newer press replaces it,
 * because a browser may never deliver that release. A press that began to stop never pays,
 * and one that began to pay never stops. Ending Auto happens at the start of the press, so
 * that a button held across the start of the next round lets no bet through. A press that
 * ended Auto or stopped the reels is spent: whatever else it still delivers, its repeats,
 * its release and its click, is swallowed here, wherever it ends and whatever is pressed
 * meanwhile.
 *
 * A keyboard skips a win with a new press of Space or Enter, as a tap on the scene does,
 * unless the key is that of a control in use. Such a press is spent as well.
 *
 * Spin, Space on the page and the rounds of Auto all start through one function, which
 * claims busy before any callback.
 */
export interface SpinGestureOptions {
  readonly page: Document;
  /** The Spin button. Space on the page counts as a press of it. */
  readonly button: HTMLButtonElement;
  /** The button that shows "End auto" while Auto is active. */
  readonly autoButton: HTMLButtonElement;
  readonly eligible: () => boolean;
  /** A new number for each round. A press ends with the round it began in. */
  readonly round: () => number;
  /** Pays one round for the input that did it. */
  readonly spin: (event: Event) => void;
  readonly isAutoActive: () => boolean;
  readonly stopAuto: () => void;
  /** Whether a press of Spin stops the reels now, and the stop. */
  readonly isStoppable: () => boolean;
  readonly stopReels: () => void;
  /** Whether a tap on the scene would skip now, and that skip. */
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

/** The longest wait for the click that follows the release of a press. */
const CLICK_WAIT_MS = 500;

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

type Held = {
  readonly round: number;
  /** Whether the press began on Stop. */
  readonly stops: boolean;
} & (
  { readonly key: string } | { readonly pointer: number; readonly type: string }
);

export function createSpinGesture({
  page,
  button,
  autoButton,
  eligible,
  round,
  spin,
  isAutoActive,
  stopAuto,
  isStoppable,
  stopReels,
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
  /** The keys and pointers that are down, or just let go, and have done what they do. */
  const spentKeys = new Set<string>();
  /** Each spent pointer's press, until its click, or a while after its release. */
  const spentPointers = new Map<number, { released: boolean; end?: number }>();

  const drop = () => {
    pending = undefined;
  };
  const forget = (pointer: number) => {
    window.clearTimeout(spentPointers.get(pointer)?.end);
    spentPointers.delete(pointer);
  };
  const spend = (pointer: number) => {
    forget(pointer);
    spentPointers.set(pointer, { released: false });
  };
  /** Notes the release of a spent press, whose click may still come. */
  const letGo = (pointer: number) => {
    const press = spentPointers.get(pointer);
    if (!press) return;
    press.released = true;
    // A drag-off may bring no click, and a button turned off brings none either.
    press.end = window.setTimeout(() => forget(pointer), CLICK_WAIT_MS);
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
  /** Whether the target is a control that can be used, whose own the key then is. */
  const isInUse = (target: EventTarget | null) =>
    target instanceof window.Element &&
    target.closest(pageControl) !== null &&
    target.closest(":disabled") === null;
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

  const stop = (event: Event) => {
    if (used.has(event)) return;
    used.add(event);
    drop();
    stopReels();
  };

  const isOnAutoButton = (target: EventTarget | null) =>
    target instanceof window.Node && autoButton.contains(target);
  const endsAutoHere = (target: EventTarget | null) =>
    isOnAutoButton(target) && isAutoActive() && !autoButton.disabled;

  /** What a fresh press and an activation by a screen reader share. */
  const taken = (event: Event) => {
    if (used.has(event)) return true;
    if (!isAutoActive()) return false;
    used.add(event);
    drop();
    if (!button.disabled) stopAuto();
    return true;
  };

  const release = (event: Event, held: Held) => {
    if (isAutoActive() || button.disabled || round() !== held.round) return;
    if (held.stops !== isStoppable()) return;
    if (held.stops) stop(event);
    else pay(event);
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
    // Some browsers give no `code`.
    const token = e.code || activation;
    // A new press of a held key proves that its release was lost.
    if (token && !e.repeat && !composing(e)) {
      spentKeys.delete(token);
      if (pending && "key" in pending && pending.key === token) drop();
    }
    // A repeat does nothing, also where the focus has moved to since the press began.
    if (
      (e.repeat && activation && !shortcut(e)) ||
      (token && spentKeys.has(token))
    ) {
      e.preventDefault();
      return;
    }
    // While Auto runs, a key of Spin ends it, and that press skips nothing.
    if (
      activation &&
      token &&
      !e.repeat &&
      !e.defaultPrevented &&
      !composing(e) &&
      !modified(e) &&
      !isInUse(e.target) &&
      !(isAutoActive() && isSpinKey(e)) &&
      isSkippable()
    ) {
      // Also keeps the game's own input from doing anything for the same key.
      e.preventDefault();
      drop();
      spentKeys.add(token);
      latch();
      skip();
      return;
    }
    const onAuto = isOnAutoButton(e.target);
    if (!(onAuto || isSpinKey(e)) || e.defaultPrevented) return;
    if (activation || composing(e)) latch();
    if (!activation || composing(e)) return;
    if (onAuto) {
      // Otherwise the key is the button's own, and opens the sheet of Auto.
      if (endsAutoHere(e.target) && token) {
        // Held or modified, the key still never becomes the click of "End auto".
        e.preventDefault();
        if (shortcut(e)) return;
        spentKeys.add(token);
        // With Shift the key does nothing, as on Spin.
        if (!e.shiftKey) stopAuto();
      }
      return;
    }
    if (shortcut(e)) return;
    // Also keeps the game's own input from spinning for the same key.
    e.preventDefault();
    if (e.shiftKey || !token) return;
    if (taken(e)) {
      spentKeys.add(token);
      return;
    }
    drop();
    const stops = isStoppable();
    if (button.disabled || (!stops && !eligible())) return;
    if (activation === "Enter") {
      if (stops) {
        spentKeys.add(token);
        stop(e);
      } else pay(e);
      return;
    }
    used.add(e);
    pending = { key: token, round: round(), stops };
  };

  const onKeyUp = (e: KeyboardEvent) => {
    flushDisabled();
    const activation = activationOf(e.key);
    const token = e.code || activation;
    if (token && spentKeys.delete(token)) {
      // Space would click the button under it on release.
      e.preventDefault();
      latch();
      return;
    }
    // Some browsers click a button on the release of Space.
    if (activation && !composing(e) && endsAutoHere(e.target)) {
      e.preventDefault();
    }
    const onSpin = isSpinKey(e);
    if (onSpin && (activation || composing(e))) {
      latch();
      if (activation && !shortcut(e) && !composing(e)) e.preventDefault();
    }
    const held = pending;
    if (!held || !("key" in held) || held.key !== token) return;
    drop();
    if (activation === "Space" && onSpin && !modified(e) && !composing(e)) {
      release(e, held);
    }
  };

  const onPointerDown = (e: PointerEvent) => {
    flushDisabled();
    // A new press on a control proves an older one of its pointer over. A press elsewhere
    // does not: a late click of that older one may still come.
    if (isOnButton(e.target) || isOnAutoButton(e.target)) forget(e.pointerId);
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
    if (!e.isPrimary || e.button !== 0 || modified(e)) return;
    if (endsAutoHere(e.target)) {
      spend(e.pointerId);
      stopAuto();
      return;
    }
    if (!isOnButton(e.target) || !isInside(e)) return;
    if (taken(e)) {
      spend(e.pointerId);
      return;
    }
    drop();
    const stops = isStoppable();
    if (button.disabled || (!stops && !eligible())) return;
    used.add(e);
    pending = {
      pointer: e.pointerId,
      type: e.pointerType,
      round: round(),
      stops,
    };
  };

  const onPointerUp = (e: PointerEvent) => {
    flushDisabled();
    const spent = spentPointers.get(e.pointerId);
    if (spent && !spent.released) {
      latch();
      letGo(e.pointerId);
      return;
    }
    if (isOnButton(e.target)) latch();
    const held = pending;
    if (!held || !("pointer" in held) || held.pointer !== e.pointerId) return;
    drop();
    // Its click may do nothing more, however late it comes.
    if (held.stops) {
      spend(e.pointerId);
      letGo(e.pointerId);
    }
    if (e.isPrimary && e.button === 0 && !modified(e) && isInside(e)) {
      release(e, held);
    }
  };

  const onPointerCancel = (e: PointerEvent) => {
    forget(e.pointerId);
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

  /**
   * The spent press that a click belongs to, if any. A late one may carry no pointer id,
   * and then cannot be told from a screen reader's: it is taken, as never to pay wrongly
   * comes first. Such a click follows a release, so a press with none heard has none: some
   * browsers send nothing to a button that has turned off.
   */
  const spentBy = (e: MouseEvent) => {
    if (!isOnButton(e.target) && !isOnAutoButton(e.target)) return undefined;
    const pointer =
      "pointerType" in e && e.pointerType !== "" && "pointerId" in e
        ? e.pointerId
        : undefined;
    if (typeof pointer === "number") {
      return spentPointers.has(pointer) ? pointer : undefined;
    }
    return [...spentPointers].find(([, press]) => press.released)?.[0];
  };

  /** From a screen reader or `click()`, which make no press and no key. */
  const onClick = (e: MouseEvent) => {
    const spent = spentBy(e);
    if (spent !== undefined) {
      forget(spent);
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (!isOnButton(e.target) || e.detail !== 0 || modified(e) || latched) {
      return;
    }
    if ("pointerType" in e && e.pointerType !== "") return;
    if (taken(e) || button.disabled) return;
    if (isStoppable()) stop(e);
    else pay(e);
  };

  const onBlur = (e: Event) => {
    // The release of a held key is then never heard.
    if (e.target === window) {
      spentKeys.clear();
      for (const pointer of spentPointers.keys()) forget(pointer);
    }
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
      if (!page.hidden) return;
      drop();
      for (const pointer of spentPointers.keys()) forget(pointer);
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
        (!(pending.stops ? isStoppable() : eligible()) ||
          button.disabled ||
          round() !== pending.round)
      ) {
        drop();
      }
    },
    stop() {
      drop();
      window.clearTimeout(latchTimer);
      for (const pointer of spentPointers.keys()) forget(pointer);
      disabledWatch.disconnect();
      listening.abort();
    },
  };
}
