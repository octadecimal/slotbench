import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetMotionSyncForTests } from "../preferences/motion";
import { resetPreferences, updatePreferences } from "../preferences/store";
import {
  DEFAULT_SIGN_IN_CYCLE_MS,
  SIGN_IN_CAROUSEL_SLIDES,
  SignInCarousel,
} from "./sign-in-carousel";

function createControllableReducedMotion(initial: boolean) {
  let matches = initial;
  const listeners = new Set<() => void>();
  const mediaQuery = {
    media: "(prefers-reduced-motion: reduce)",
    get matches() {
      return matches;
    },
    onchange: null,
    addEventListener: (_type: string, listener: () => void) => {
      listeners.add(listener);
    },
    removeEventListener: (_type: string, listener: () => void) => {
      listeners.delete(listener);
    },
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  };
  vi.stubGlobal("matchMedia", () => mediaQuery);
  return {
    setMatches(next: boolean) {
      matches = next;
      for (const listener of listeners) listener();
    },
  };
}

function setDocumentHidden(hidden: boolean) {
  Object.defineProperty(document, "hidden", {
    configurable: true,
    value: hidden,
  });
  document.dispatchEvent(new Event("visibilitychange"));
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
  resetPreferences();
  resetMotionSyncForTests();
  Object.defineProperty(document, "hidden", {
    configurable: true,
    value: false,
  });
});

describe("SignInCarousel", () => {
  it("auto-advances every 5.2s without announcing automatic changes and restarts scenes", () => {
    vi.useFakeTimers();
    createControllableReducedMotion(false);

    const { container } = render(<SignInCarousel />);
    const panel = screen.getByRole("tabpanel");
    const caption = container.querySelector(".car-caption");

    expect(panel).toHaveTextContent(SIGN_IN_CAROUSEL_SLIDES[0]!.title);
    expect(caption).toHaveAttribute("aria-live", "off");

    const initialSceneNode = container.querySelector(
      '.car-slide[data-slide="0"] > *',
    );
    expect(initialSceneNode).not.toBeNull();

    act(() => {
      vi.advanceTimersByTime(DEFAULT_SIGN_IN_CYCLE_MS - 1);
    });
    expect(panel).toHaveTextContent(SIGN_IN_CAROUSEL_SLIDES[0]!.title);

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(panel).toHaveTextContent(SIGN_IN_CAROUSEL_SLIDES[1]!.title);
    expect(caption).toHaveAttribute("aria-live", "off");
    expect(screen.getByRole("tab", { name: /Targets/i })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    // Loop around back to slide 0 and confirm the scene remounted cleanly.
    for (let step = 0; step < 4; step += 1) {
      act(() => {
        vi.advanceTimersByTime(DEFAULT_SIGN_IN_CYCLE_MS);
      });
    }
    expect(panel).toHaveTextContent(SIGN_IN_CAROUSEL_SLIDES[0]!.title);
    expect(container.querySelector('.car-slide[data-slide="0"] > *')).not.toBe(
      initialSceneNode,
    );
  });

  it("keeps the outgoing scene playing through the fade and replays it on return", async () => {
    vi.useFakeTimers();
    createControllableReducedMotion(false);

    const { container } = render(<SignInCarousel />);
    const reels = container.querySelector('.car-slide[data-slide="0"]')!;
    const targets = container.querySelector('.car-slide[data-slide="1"]')!;
    let endFade = () => {};
    const fade = {
      transitionProperty: "opacity",
      finished: new Promise<void>((resolve) => {
        endFade = resolve;
      }),
    };
    Object.assign(reels, { getAnimations: () => [fade] });
    Object.assign(targets, { getAnimations: () => [fade] });
    const outgoing = reels.firstElementChild;
    const idle = targets.firstElementChild;

    fireEvent.click(screen.getByRole("tab", { name: /Targets/i }));

    expect(reels.firstElementChild).toBe(outgoing);
    expect(reels).toHaveClass("leaving");
    expect(targets.firstElementChild).not.toBe(idle);

    fireEvent.click(screen.getByRole("tab", { name: /Reels/i }));

    expect(reels.firstElementChild).not.toBe(outgoing);
    expect(reels).toHaveClass("on");
    expect(reels).not.toHaveClass("leaving");
    expect(container.querySelectorAll(".car-slide.leaving")).toHaveLength(1);

    const leaving = targets.firstElementChild;
    await act(async () => {
      endFade();
      await fade.finished;
    });

    expect(container.querySelectorAll(".car-slide.leaving")).toHaveLength(0);
    expect(targets.firstElementChild).not.toBe(leaving);
  });

  it("supports tab clicks and Arrow/Home/End keys with polite manual announcements", () => {
    vi.useFakeTimers();
    createControllableReducedMotion(false);

    const { container } = render(<SignInCarousel />);
    const tabs = screen.getAllByRole("tab");
    const caption = container.querySelector(".car-caption");

    expect(tabs).toHaveLength(5);
    expect(tabs[0]).toHaveAttribute("tabindex", "0");
    expect(tabs[1]).toHaveAttribute("tabindex", "-1");

    fireEvent.click(tabs[2]!);
    expect(tabs[2]).toHaveAttribute("aria-selected", "true");
    expect(tabs[2]).toHaveAttribute("tabindex", "0");
    expect(tabs[0]).toHaveAttribute("tabindex", "-1");
    expect(screen.getByRole("tabpanel")).toHaveTextContent(
      SIGN_IN_CAROUSEL_SLIDES[2]!.title,
    );
    expect(caption).toHaveAttribute("aria-live", "polite");

    fireEvent.keyDown(tabs[2]!, { key: "ArrowRight" });
    expect(tabs[3]).toHaveFocus();
    expect(tabs[3]).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel")).toHaveTextContent(
      SIGN_IN_CAROUSEL_SLIDES[3]!.title,
    );

    fireEvent.keyDown(tabs[3]!, { key: "End" });
    expect(tabs[4]).toHaveFocus();
    expect(tabs[4]).toHaveAttribute("aria-selected", "true");

    fireEvent.keyDown(tabs[4]!, { key: "ArrowRight" });
    expect(tabs[0]).toHaveFocus();
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");

    fireEvent.keyDown(tabs[0]!, { key: "ArrowLeft" });
    expect(tabs[4]).toHaveFocus();
    expect(tabs[4]).toHaveAttribute("aria-selected", "true");

    fireEvent.keyDown(tabs[4]!, { key: "Home" });
    expect(tabs[0]).toHaveFocus();
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");
  });

  it("pauses cleanly without stray timers and restarts the active scene on play", () => {
    vi.useFakeTimers();
    createControllableReducedMotion(false);

    const { container } = render(<SignInCarousel />);
    const root = container.querySelector(".sign-in-carousel")!;
    const sceneBefore = container.querySelector(
      '.car-slide[data-slide="0"] > *',
    );

    act(() => {
      vi.advanceTimersByTime(2000);
    });

    fireEvent.click(screen.getByRole("button", { name: "Pause carousel" }));
    expect(root).toHaveClass("is-stopped");
    expect(root).toHaveAttribute("data-paused", "true");
    expect(
      screen.getByRole("button", { name: "Play carousel" }),
    ).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(DEFAULT_SIGN_IN_CYCLE_MS * 3);
    });
    expect(screen.getByRole("tabpanel")).toHaveTextContent(
      SIGN_IN_CAROUSEL_SLIDES[0]!.title,
    );

    // Resuming restarts the active slide cleanly for a full cycle.
    fireEvent.click(screen.getByRole("button", { name: "Play carousel" }));
    expect(root).not.toHaveClass("is-stopped");
    expect(container.querySelector('.car-slide[data-slide="0"] > *')).not.toBe(
      sceneBefore,
    );

    act(() => {
      vi.advanceTimersByTime(DEFAULT_SIGN_IN_CYCLE_MS - 1);
    });
    expect(screen.getByRole("tabpanel")).toHaveTextContent(
      SIGN_IN_CAROUSEL_SLIDES[0]!.title,
    );

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByRole("tabpanel")).toHaveTextContent(
      SIGN_IN_CAROUSEL_SLIDES[1]!.title,
    );
  });

  it("pauses auto-advance on mouse hover and keyboard focus within, then resumes", () => {
    vi.useFakeTimers();
    createControllableReducedMotion(false);

    const { container } = render(<SignInCarousel />);
    const root = container.querySelector(".sign-in-carousel")!;

    act(() => {
      vi.advanceTimersByTime(2000);
    });

    fireEvent.pointerEnter(root, { pointerType: "mouse" });
    expect(root).toHaveAttribute("data-paused", "true");
    expect(root).toHaveClass("is-temp-paused");

    act(() => {
      vi.advanceTimersByTime(DEFAULT_SIGN_IN_CYCLE_MS * 2);
    });
    expect(screen.getByRole("tabpanel")).toHaveTextContent(
      SIGN_IN_CAROUSEL_SLIDES[0]!.title,
    );

    fireEvent.pointerLeave(root, { pointerType: "mouse" });
    expect(root).toHaveAttribute("data-paused", "false");

    // Remaining ~3200ms finishes the slide cleanly.
    act(() => {
      vi.advanceTimersByTime(3199);
    });
    expect(screen.getByRole("tabpanel")).toHaveTextContent(
      SIGN_IN_CAROUSEL_SLIDES[0]!.title,
    );

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByRole("tabpanel")).toHaveTextContent(
      SIGN_IN_CAROUSEL_SLIDES[1]!.title,
    );
  });

  it("stops timers while the browser tab is hidden and restarts cleanly on return", () => {
    vi.useFakeTimers();
    createControllableReducedMotion(false);

    const { container } = render(<SignInCarousel />);
    const sceneBefore = container.querySelector(
      '.car-slide[data-slide="0"] > *',
    );

    act(() => {
      vi.advanceTimersByTime(2500);
    });
    act(() => {
      setDocumentHidden(true);
    });

    act(() => {
      vi.advanceTimersByTime(DEFAULT_SIGN_IN_CYCLE_MS * 3);
    });
    expect(screen.getByRole("tabpanel")).toHaveTextContent(
      SIGN_IN_CAROUSEL_SLIDES[0]!.title,
    );

    act(() => {
      setDocumentHidden(false);
    });
    expect(container.querySelector('.car-slide[data-slide="0"] > *')).not.toBe(
      sceneBefore,
    );

    act(() => {
      vi.advanceTimersByTime(DEFAULT_SIGN_IN_CYCLE_MS - 1);
    });
    expect(screen.getByRole("tabpanel")).toHaveTextContent(
      SIGN_IN_CAROUSEL_SLIDES[0]!.title,
    );

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByRole("tabpanel")).toHaveTextContent(
      SIGN_IN_CAROUSEL_SLIDES[1]!.title,
    );
  });

  it("honors both system prefers-reduced-motion and the Studio motion preference, including live changes mid-scene", () => {
    vi.useFakeTimers();
    const media = createControllableReducedMotion(false);

    const { container } = render(<SignInCarousel />);
    const root = container.querySelector(".sign-in-carousel")!;

    act(() => {
      vi.advanceTimersByTime(1500);
    });

    // Studio preference switches to reduced while a scene is playing.
    act(() => {
      updatePreferences({ motion: "reduced" });
    });
    expect(root).toHaveClass("is-stopped");
    expect(root).toHaveAttribute("data-stopped", "true");
    const reducedPlayButton = screen.getByRole("button", {
      name: "Play carousel",
    });
    expect(reducedPlayButton).toBeDisabled();
    expect(reducedPlayButton).toHaveAccessibleDescription(
      "Playback is disabled because reduced motion is enabled.",
    );

    act(() => {
      vi.advanceTimersByTime(DEFAULT_SIGN_IN_CYCLE_MS * 3);
    });
    expect(screen.getByRole("tabpanel")).toHaveTextContent(
      SIGN_IN_CAROUSEL_SLIDES[0]!.title,
    );

    // Switching back to system resumes cleanly and re-enables the control.
    const sceneWhileReduced = container.querySelector(
      '.car-slide[data-slide="0"] > *',
    );
    act(() => {
      updatePreferences({ motion: "system" });
    });
    expect(root).not.toHaveClass("is-stopped");
    const resumedPauseButton = screen.getByRole("button", {
      name: "Pause carousel",
    });
    expect(resumedPauseButton).toBeEnabled();
    expect(resumedPauseButton).not.toHaveAttribute("aria-describedby");
    expect(container.querySelector('.car-slide[data-slide="0"] > *')).not.toBe(
      sceneWhileReduced,
    );

    // Pausing and resuming works normally once reduced motion is off.
    fireEvent.click(resumedPauseButton);
    expect(root).toHaveClass("is-stopped");
    const manualPlayButton = screen.getByRole("button", {
      name: "Play carousel",
    });
    expect(manualPlayButton).toBeEnabled();
    fireEvent.click(manualPlayButton);
    expect(root).not.toHaveClass("is-stopped");

    // System prefers-reduced-motion turns on mid-scene.
    act(() => {
      vi.advanceTimersByTime(1000);
      media.setMatches(true);
    });
    expect(root).toHaveClass("is-stopped");
    expect(
      screen.getByRole("button", { name: "Play carousel" }),
    ).toBeDisabled();

    act(() => {
      vi.advanceTimersByTime(DEFAULT_SIGN_IN_CYCLE_MS * 3);
    });
    expect(screen.getByRole("tabpanel")).toHaveTextContent(
      SIGN_IN_CAROUSEL_SLIDES[0]!.title,
    );

    // Manual tab selection still works under reduced motion.
    fireEvent.click(screen.getByRole("tab", { name: /Export/i }));
    expect(screen.getByRole("tabpanel")).toHaveTextContent(
      SIGN_IN_CAROUSEL_SLIDES[4]!.title,
    );
    expect(root).toHaveClass("is-stopped");
    expect(
      screen.getByRole("button", { name: "Play carousel" }),
    ).toBeDisabled();

    // System reduced motion turns off again: button becomes usable immediately.
    act(() => {
      media.setMatches(false);
    });
    expect(root).not.toHaveClass("is-stopped");
    expect(
      screen.getByRole("button", { name: "Pause carousel" }),
    ).toBeEnabled();
  });
});
