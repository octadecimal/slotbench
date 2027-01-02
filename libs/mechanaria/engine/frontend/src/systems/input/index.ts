import {
  createRunning,
  type RunningSystem,
} from "mechanaria-engine-core/contract";
import {
  createPresses,
  input,
  type Input,
  type PressArea,
} from "mechanaria-engine-core/systems/frontend/input";
import type { PageStage } from "../stage/index.ts";

export interface PageInput extends RunningSystem<Input> {
  /** Hears nothing more, and takes its buttons off the page. */
  readonly stop: () => void;
  /** Blocks or unblocks human pointer, keyboard, and button presses (used during `?check`). */
  readonly setUserInputBlocked: (blocked: boolean) => void;
  /** Triggers a spin directly without synthesizing a human keyboard event. */
  readonly triggerSpin: () => void;
  /** Passes on a bet that the player chose on the page. */
  readonly chooseBet: (choice: string) => void;
}

/** Controls of the page that keep their own Space; only the game surface spins with it. */
const pageControl =
  "button,a[href],summary,input,textarea,select,[contenteditable],[role][tabindex]";

/**
 * The pointer and the keys of a page. A canvas gives nothing to the keyboard or to a
 * screen reader, so each element that can be pressed also gets a real button on the page,
 * in a `div` of the class `page-buttons` after the canvas. The page's style hides it
 * until it has the focus.
 */
export function createInput({
  canvas,
  stage,
}: {
  readonly canvas: HTMLCanvasElement;
  readonly stage: Pick<PageStage, "frontAt">;
}): PageInput {
  const page = canvas.ownerDocument;
  const window = page.defaultView;
  if (!window) throw new Error("The canvas is in no window.");
  const listening = new AbortController();
  const { signal } = listening;

  let userInputBlocked = false;
  const pageButtons = page.createElement("div");
  pageButtons.className = "page-buttons";
  canvas.after(pageButtons);
  const buttons = new Map<PressArea, HTMLButtonElement>();
  const presses = createPresses((area) => {
    let button = buttons.get(area);
    if (!button) {
      button = page.createElement("button");
      button.type = "button";
      // From a screen reader. The keys are heard below.
      button.addEventListener(
        "click",
        () => {
          if (userInputBlocked) return;
          presses.press(area);
        },
        { signal },
      );
      buttons.set(area, button);
      pageButtons.append(button);
    }
    button.textContent = area.name;
    button.hidden = area.name === "";
    // One that is `disabled` would lose the focus at every spin.
    button.ariaDisabled = String(userInputBlocked || !area.on);
  });

  let press: { readonly area: PressArea; readonly pointer: number } | undefined;
  const end = (counts: boolean) => {
    press = undefined;
    presses.release(counts);
  };
  const areaAt = (event: PointerEvent) => {
    const elements = presses.areas.map(({ element }) => element);
    const front = stage.frontAt(elements, event);
    return front && presses.areaOn(front);
  };

  canvas.addEventListener(
    "pointerdown",
    (event) => {
      if (userInputBlocked) return;
      // Not a second finger, and not another button of the mouse.
      if (press || !event.isPrimary || event.button !== 0) return;
      const area = areaAt(event);
      if (!area?.on) return;
      press = { area, pointer: event.pointerId };
      // So that it is heard when it is let go beside the canvas.
      canvas.setPointerCapture(event.pointerId);
      presses.hold(area);
    },
    { signal },
  );
  // While another button of the mouse is down, letting go of the first is a move.
  for (const moved of ["pointermove", "pointerup"] as const) {
    canvas.addEventListener(
      moved,
      (event) => {
        if (event.pointerId !== press?.pointer) return;
        const isOnIt = areaAt(event) === press.area;
        const isDown = (event.buttons & 1) !== 0;
        if (!isDown || !isOnIt) end(isOnIt);
      },
      { signal },
    );
  }
  for (const lost of ["pointercancel", "lostpointercapture"] as const) {
    canvas.addEventListener(
      lost,
      (event) => {
        if (event.pointerId === press?.pointer) end(false);
      },
      { signal },
    );
  }

  let announce: (
    event: string,
    data?: Readonly<Record<string, string>>,
  ) => void = () => {};
  const running = createRunning(input.descriptor, (say) => {
    announce = say;
    return { triggers: { skip() {} } };
  });

  let isSpaceTaken = false;
  window.addEventListener(
    "keydown",
    (event) => {
      const { target, code, key } = event;
      const [area] = [...buttons].find(([, one]) => one === target) ?? [];
      const isSpace = code === "Space";
      if (!isSpace && !(area && key === "Enter")) return;
      if (
        event.defaultPrevented ||
        (!area &&
          target instanceof window.Element &&
          target.closest(pageControl))
      ) {
        return;
      }
      // Neither scrolls the page nor triggers a second click on keyup for a game button.
      event.preventDefault();
      if (isSpace) isSpaceTaken = true;
      if (userInputBlocked) return;
      const { repeat, shiftKey, ctrlKey, altKey, metaKey } = event;
      if (repeat || shiftKey || ctrlKey || altKey || metaKey) return;
      if (area) presses.press(area);
      else announce("spinPressed");
    },
    { signal },
  );
  window.addEventListener(
    "keyup",
    (event) => {
      if (event.code !== "Space" || !isSpaceTaken) return;
      isSpaceTaken = false;
      // Some browsers press the control even so.
      event.preventDefault();
    },
    { signal },
  );
  // Whatever is let go from now on, the page does not hear.
  window.addEventListener("blur", () => end(false), { signal });

  return {
    contract: input,
    system: presses.system,
    running,
    setUserInputBlocked(blocked: boolean) {
      userInputBlocked = blocked;
      if (blocked) end(false);
      for (const [area, button] of buttons) {
        button.ariaDisabled = String(blocked || !area.on);
      }
    },
    triggerSpin() {
      announce("spinPressed");
    },
    chooseBet(choice: string) {
      announce("betChosen", { choice });
    },
    stop() {
      end(false);
      listening.abort();
      pageButtons.remove();
    },
  };
}
