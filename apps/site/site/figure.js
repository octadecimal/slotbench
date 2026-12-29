export const motion = matchMedia("(prefers-reduced-motion: reduce)");

/** @template T @param {T | null | undefined} value @param {string} [message] @returns {T} */
export function required(value, message = "Incomplete figure") {
  if (value == null) throw new Error(message);
  return value;
}

/** @param {HTMLButtonElement} button @param {string} name @param {boolean} playing */
export function labelPlayback(button, name, playing) {
  button.classList.toggle("on", playing);
  button.setAttribute(
    "aria-label",
    `${playing ? "Pause" : "Play"} the ${name}`,
  );
}

/**
 * Run an illustrated figure only while enough of its view is visible.
 * @param {HTMLElement} box
 * @param {string} name
 * @param {(seconds: number) => void} tick
 * @param {(playing: boolean) => void} [update]
 */
export function player(box, name, tick, update) {
  const view = required(box.querySelector(".view"), "Missing figure view");
  if (!(view instanceof HTMLElement)) throw new Error("Missing figure view");
  const caption = required(box.querySelector("figcaption"));
  const button = required(caption.querySelector("button"));
  let visible = false;
  let playing = false;
  let reduced = motion.matches;
  let wanted = !reduced;
  let explicitlyPaused = false;
  let interactiveUntil = 0;
  let frame = 0;
  let last = 0;

  function sync() {
    const active = visible && !document.hidden;
    const running = active && (wanted || performance.now() < interactiveUntil);
    playing = running;
    labelPlayback(button, name, running);
    box.classList.toggle("playing", running);
    update?.(running);
    if (running && !frame) {
      last = performance.now();
      frame = requestAnimationFrame(loop);
    } else if (!running && frame) {
      cancelAnimationFrame(frame);
      frame = 0;
    }
  }

  /** @param {number} now */
  function loop(now) {
    frame = requestAnimationFrame(loop);
    const delta = Math.min(0.05, Math.max(0, (now - last) / 1000));
    last = now;
    tick(delta);
    if (!wanted && now >= interactiveUntil) sync();
  }

  new IntersectionObserver(
    (entries) => {
      visible = (entries.at(-1)?.intersectionRatio ?? 0) >= 0.3;
      sync();
    },
    { threshold: 0.3 },
  ).observe(view);
  document.addEventListener("visibilitychange", sync);
  function syncMotion() {
    if (reduced !== motion.matches) {
      reduced = motion.matches;
      wanted = !reduced && !explicitlyPaused;
      interactiveUntil = 0;
    }
    sync();
  }
  motion.addEventListener("change", syncMotion);
  addEventListener("pageshow", (event) => {
    if (!event.persisted) return;
    last = performance.now();
    syncMotion();
  });
  button.addEventListener("click", () => {
    wanted = !playing;
    explicitlyPaused = !wanted;
    interactiveUntil = 0;
    if (wanted && !visible) view.scrollIntoView({ block: "center" });
    sync();
  });
  button.hidden = false;
  sync();
  return {
    get autoplay() {
      return wanted;
    },
    interact(milliseconds = Infinity) {
      interactiveUntil = performance.now() + milliseconds;
      sync();
    },
    endInteraction() {
      if (!interactiveUntil) return;
      interactiveUntil = 0;
      sync();
    },
  };
}
