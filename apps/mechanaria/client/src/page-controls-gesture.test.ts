import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createSpinGesture } from "./page-controls-gesture.ts";

/** A page with a Spin button and nothing else, as far as the gesture asks of one. */
function fakePage() {
  class Node {
    contains(other: unknown) {
      return other === this;
    }
  }
  class Element extends Node {
    closest() {
      return null;
    }
  }
  class Button extends Element {
    disabled = false;
    getBoundingClientRect() {
      return { left: 0, right: 10, top: 0, bottom: 10 };
    }
  }
  const window = Object.assign(new EventTarget(), {
    Node,
    Element,
    MutationObserver: class {
      observe() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    },
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
  });
  const button = new Button();
  // Typed as no more than what they are, and taken below for the page's own.
  const auto: object = new Button();
  const page: object = Object.assign(new EventTarget(), {
    defaultView: window,
    hidden: false,
    elementFromPoint: () => button,
  });
  /** Sends an event, of Spin where it names no target. False when it was stopped. */
  const send = (type: string, fields: object) => {
    const event = new Event(type, { cancelable: true });
    for (const [name, value] of Object.entries({ target: button, ...fields })) {
      Object.defineProperty(event, name, { value });
    }
    return window.dispatchEvent(event);
  };
  const spinButton: object = button;
  return { page, spinButton, auto, send };
}

/** A gesture over a page where a round can be paid, or Auto is ended, and what it pays. */
function overAPage() {
  const { page, spinButton, auto, send } = fakePage();
  let autoActive = false;
  const spin = vi.fn();
  createSpinGesture({
    page: page as Document,
    button: spinButton as HTMLButtonElement,
    autoButton: auto as HTMLButtonElement,
    eligible: () => !autoActive,
    round: () => 1,
    spin,
    isAutoActive: () => autoActive,
    stopAuto: () => {
      autoActive = false;
    },
    isStoppable: () => false,
    stopReels: () => {},
    isSkippable: () => false,
    skip: () => {},
  });
  const onAuto = { target: auto };
  /** A press of "End auto" by a finger, as far as `release`. */
  const pressEndAuto = (release = "pointerup") => {
    autoActive = true;
    send("pointerdown", { ...pointer, ...onAuto });
    send(release, { ...pointer, ...onAuto });
  };
  return { send, spin, onAuto, pressEndAuto };
}

/** As a screen reader or `click()` activates Spin, with no press before it. */
const readerClick = () => ({ ...click, detail: 0 });

/** A gesture over a round whose reels a press can stop, and what it pays. */
function overASpinToStop() {
  const { page, spinButton, auto, send } = fakePage();
  let stoppable = true;
  const spin = vi.fn();
  const stopReels = vi.fn(() => {
    stoppable = false;
  });
  const gesture = createSpinGesture({
    page: page as Document,
    button: spinButton as HTMLButtonElement,
    autoButton: auto as HTMLButtonElement,
    eligible: () => !stoppable,
    round: () => 1,
    spin,
    isAutoActive: () => false,
    stopAuto: () => {},
    isStoppable: () => stoppable,
    stopReels,
    isSkippable: () => false,
    skip: () => {},
  });
  const land = () => {
    stoppable = false;
  };
  return { gesture, send, spin, stopReels, land };
}

const pointer = {
  pointerId: 7,
  pointerType: "touch",
  isPrimary: true,
  button: 0,
  clientX: 5,
  clientY: 5,
};
const click = { shiftKey: false, ctrlKey: false, altKey: false };

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it.each([
  ["without a pointer's id", { detail: 1 }],
  ["without an id or a count", { detail: 0 }],
  ["late, with its id", { detail: 1, pointerId: 7 }],
])("pays nothing for a click of a stop %s", (_name, fields) => {
  const { send, spin } = overASpinToStop();
  send("pointerdown", pointer);
  send("pointerup", pointer);
  // Late, but within the time that a press waits for its click.
  vi.advanceTimersByTime(400);
  send("click", { ...click, ...fields });
  expect(spin).not.toHaveBeenCalled();
});

it("pays for a click of its own after the next press", () => {
  const { send, spin } = overASpinToStop();
  send("pointerdown", pointer);
  send("pointerup", pointer);
  vi.runAllTimers();
  send("click", { ...click, detail: 1 });
  // As a screen reader activates Spin, with no press before it.
  send("click", { ...click, detail: 0 });
  expect(spin).toHaveBeenCalledTimes(1);
});

it("stops on the release of a press, not at its start", () => {
  const { send, spin, stopReels } = overASpinToStop();
  send("pointerdown", pointer);
  expect(stopReels).not.toHaveBeenCalled();
  send("pointerup", pointer);
  expect(stopReels).toHaveBeenCalledTimes(1);
  expect(spin).not.toHaveBeenCalled();
});

it("pays nothing for a press that began on Stop", () => {
  const { send, spin, stopReels, land } = overASpinToStop();
  send("pointerdown", pointer);
  land();
  send("pointerup", pointer);
  expect(stopReels).not.toHaveBeenCalled();
  expect(spin).not.toHaveBeenCalled();
});

it("keeps a held key that stopped the reels from becoming a click", () => {
  const { send } = overASpinToStop();
  const enter = { key: "Enter", code: "Enter", ...click, metaKey: false };
  send("keydown", { ...enter, repeat: false });
  expect(send("keydown", { ...enter, repeat: true, ctrlKey: true })).toBe(
    false,
  );
});

// A press that has done what it does takes one click, and only for a short while.
it.each([
  [
    "a press of End auto, which brings none as the button turns off",
    "pointerup",
  ],
  ["a cancelled press", "pointercancel"],
])("lets Spin be clicked after %s", (_name, release) => {
  const { send, spin, pressEndAuto } = overAPage();
  pressEndAuto(release);
  vi.advanceTimersByTime(release === "pointercancel" ? 0 : 600);
  send("click", readerClick());
  expect(spin).toHaveBeenCalledTimes(1);
});

// Some browsers send nothing to a button that has turned off, so the release is never
// heard. A click without an id comes after a release, and so is none of that press.
it("lets Spin be clicked after a press whose release is never heard", () => {
  const { send, spin, onAuto, pressEndAuto } = overAPage();
  pressEndAuto("");
  vi.advanceTimersByTime(600);
  send("click", readerClick());
  expect(spin).toHaveBeenCalledTimes(1);
  // With its id it is still the click of that press.
  expect(
    send("click", {
      ...click,
      detail: 1,
      pointerId: 7,
      ...onAuto,
      pointerType: "touch",
    }),
  ).toBe(false);
});

it("takes one click and no more", () => {
  const { send, spin, pressEndAuto } = overAPage();
  pressEndAuto();
  vi.advanceTimersByTime(1);
  send("click", readerClick());
  expect(spin).not.toHaveBeenCalled();
  send("click", readerClick());
  expect(spin).toHaveBeenCalledTimes(1);
});

it.each([
  ["Tab", "keydown", { key: "Tab", code: "Tab" }],
  ["Shift", "keydown", { key: "Shift", code: "ShiftLeft" }],
  ["a tap elsewhere", "pointerdown", { ...pointer, target: {} }],
  [
    "a tap elsewhere with another id",
    "pointerdown",
    { ...pointer, pointerId: 9, target: {} },
  ],
])("pays nothing for a late click after %s", (_name, type, fields) => {
  const { send, spin, pressEndAuto } = overAPage();
  pressEndAuto();
  vi.advanceTimersByTime(100);
  send(type, { ...click, metaKey: false, repeat: false, ...fields });
  vi.advanceTimersByTime(300);
  send("click", readerClick());
  expect(spin).not.toHaveBeenCalled();
});

it("stops a late click without an id on End auto", () => {
  const { send, onAuto, pressEndAuto } = overAPage();
  pressEndAuto();
  vi.advanceTimersByTime(300);
  expect(send("click", { ...click, detail: 1, ...onAuto })).toBe(false);
  // The next one is the button's own, and opens its sheet.
  expect(send("click", { ...click, detail: 1, ...onAuto })).toBe(true);
});

it("leaves a click of another control alone", () => {
  const { send, pressEndAuto } = overAPage();
  pressEndAuto();
  expect(send("click", { ...click, detail: 1, target: {} })).toBe(true);
});
