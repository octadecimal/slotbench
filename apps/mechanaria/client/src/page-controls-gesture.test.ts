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
  const auto: object = { contains: () => false };
  const page: object = Object.assign(new EventTarget(), {
    defaultView: window,
    hidden: false,
    elementFromPoint: () => button,
  });
  /** Sends an event of Spin to the page, and says whether it was left to the browser. */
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

/** A gesture over a round that a press can skip, and what it pays. */
function overASkippableRound() {
  const { page, spinButton, auto, send } = fakePage();
  let skippable = true;
  const spin = vi.fn();
  const gesture = createSpinGesture({
    page: page as Document,
    button: spinButton as HTMLButtonElement,
    autoButton: auto as HTMLButtonElement,
    eligible: () => !skippable,
    round: () => 1,
    spin,
    isAutoActive: () => false,
    stopAuto: () => {},
    isSkippable: () => skippable,
    skip: () => {
      skippable = false;
    },
  });
  return { gesture, send, spin };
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
])("pays nothing for a click of a skip %s", (_name, fields) => {
  const { send, spin } = overASkippableRound();
  send("pointerdown", pointer);
  send("pointerup", pointer);
  vi.runAllTimers();
  send("click", { ...click, ...fields });
  expect(spin).not.toHaveBeenCalled();
});

it("pays for a click of its own after the next press", () => {
  const { send, spin } = overASkippableRound();
  send("pointerdown", pointer);
  send("pointerup", pointer);
  vi.runAllTimers();
  send("click", { ...click, detail: 1 });
  // As a screen reader activates Spin, with no press before it.
  send("click", { ...click, detail: 0 });
  expect(spin).toHaveBeenCalledTimes(1);
});

it("keeps a held key that skipped from becoming a click", () => {
  const { send } = overASkippableRound();
  const enter = { key: "Enter", code: "Enter", ...click, metaKey: false };
  send("keydown", { ...enter, repeat: false });
  expect(send("keydown", { ...enter, repeat: true, ctrlKey: true })).toBe(
    false,
  );
});
