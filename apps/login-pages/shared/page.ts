const SIGN_IN_NOTICE = "Sign-in isn't open yet.";

const form = document.querySelector<HTMLFormElement>(".sign-in-form")!;
const password = document.querySelector<HTMLInputElement>("#sign-in-password")!;
const notice = document.querySelector("#login-error")!;
let announcement: number;

function announceSignInNotice() {
  password.value = "";
  notice.textContent = "";
  // Give assistive technology time to observe the empty live region before repeating a message.
  clearTimeout(announcement);
  announcement = window.setTimeout(() => {
    notice.textContent = SIGN_IN_NOTICE;
    notice.classList.add("shown");
  }, 50);
}

form
  .querySelector(".sign-in-submit")!
  .addEventListener("click", announceSignInNotice);
form.addEventListener("submit", (event) => {
  event.preventDefault();
  announceSignInNotice();
});
form.addEventListener("keydown", (event) => {
  if (
    event.key === "Enter" &&
    !event.isComposing &&
    event.target instanceof HTMLInputElement
  ) {
    event.preventDefault();
    announceSignInNotice();
  }
});

const CYCLE_TIME = 5200;
const PLAY_ICON =
  '<svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5l11 7-11 7z" fill="currentColor"/></svg>';
const PAUSE_ICON =
  '<svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14M16 5v14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';

const carousel = document.querySelector(".sign-in-carousel")!;
const slides = [...carousel.querySelectorAll<HTMLElement>(".car-slide")];
const tabs = [...carousel.querySelectorAll<HTMLButtonElement>(".car-tab")];
const playback = carousel.querySelector<HTMLButtonElement>(".car-playback")!;
const caption = carousel.querySelector(".car-caption")!;
const heading = carousel.querySelector(".car-eyebrow")!;
const chip = carousel.querySelector(".car-chip")!;
const panel = carousel.querySelector("#car-panel")!;
const reason = carousel.querySelector("#car-reason")!;
const motion = matchMedia("(prefers-reduced-motion: reduce)");

let active = 0;
let leaving: { slide: HTMLElement; fade: Animation } | undefined;
let userPaused = false;
let hovered = false;
let focused = false;
let timer: number | undefined;
let started = 0;
let timeLeft = CYCLE_TIME;

function stopClock() {
  if (timer === undefined) return;
  clearTimeout(timer);
  timer = undefined;
  timeLeft = Math.max(1, timeLeft - (Date.now() - started));
}

function finishFade() {
  leaving?.slide.classList.remove("leaving", "play");
  leaving = undefined;
}

function updateClock() {
  stopClock();
  const stopped = userPaused || motion.matches;
  const waiting = !stopped && (hovered || focused || document.hidden);
  carousel.classList.toggle("is-stopped", stopped);
  carousel.classList.toggle("is-waiting", waiting);

  const label = stopped ? "Play carousel" : "Pause carousel";
  if (playback.getAttribute("aria-label") !== label) {
    playback.innerHTML = stopped ? PLAY_ICON : PAUSE_ICON;
    playback.setAttribute("aria-label", label);
  }
  playback.disabled = motion.matches;
  playback.title = motion.matches ? reason.textContent : label;
  if (motion.matches) playback.setAttribute("aria-describedby", reason.id);
  else playback.removeAttribute("aria-describedby");

  if (stopped) {
    timeLeft = CYCLE_TIME;
    slides[active]!.classList.remove("play");
  }
  if (stopped || waiting) return;

  started = Date.now();
  timer = window.setTimeout(() => {
    timer = undefined;
    show((active + 1) % slides.length);
  }, timeLeft);
}

function show(index: number, chosen = false) {
  stopClock();
  finishFade();
  const from = slides[active]!;
  const to = slides[index]!;
  if (from !== to) {
    from.classList.add("leaving");
    from.classList.remove("on");
    const fade = from
      .getAnimations()
      .find(
        (animation) =>
          animation instanceof CSSTransition &&
          animation.transitionProperty === "opacity",
      );
    if (fade) {
      leaving = { slide: from, fade };
      const finish = () => {
        if (leaving?.fade === fade) finishFade();
      };
      void fade.finished.then(finish, finish);
    } else {
      from.classList.remove("leaving", "play");
    }
  }

  const progress = tabs[index]!.querySelector(".car-progress")!;
  to.classList.remove("play");
  progress.classList.remove("running");
  to.getBoundingClientRect();
  to.classList.add("on");
  to.classList.toggle("play", !userPaused && !motion.matches);
  progress.classList.add("running");

  active = index;
  timeLeft = CYCLE_TIME;
  const { tab, chip: chipText, title, text } = to.dataset;
  heading.textContent = `0${index + 1} · ${tab}`;
  chip.textContent = chipText ?? "";
  caption.setAttribute("aria-live", chosen ? "polite" : "off");
  const captionTitle = document.createElement("strong");
  const captionText = document.createElement("span");
  captionTitle.textContent = title ?? "";
  captionText.textContent = text ?? "";
  caption.replaceChildren(captionTitle, " ", captionText);
  panel.setAttribute("aria-labelledby", tabs[index]!.id);
  tabs.forEach((node, at) => {
    node.setAttribute("aria-selected", String(at === index));
    node.tabIndex = at === index ? 0 : -1;
  });
  updateClock();
}

tabs.forEach((tab, index) => {
  tab.addEventListener("click", () => show(index, true));
  tab.addEventListener("keydown", (event) => {
    const last = tabs.length - 1;
    const targets = new Map([
      ["ArrowRight", (active + 1) % tabs.length],
      ["ArrowLeft", (active + last) % tabs.length],
      ["Home", 0],
      ["End", last],
    ]);
    const target = targets.get(event.key);
    if (target === undefined) return;
    event.preventDefault();
    show(target, true);
    tabs[target]!.focus();
  });
});

playback.addEventListener("click", () => {
  userPaused = !userPaused;
  if (userPaused) {
    finishFade();
    updateClock();
  } else {
    hovered = focused = false;
    show(active);
  }
});
carousel.addEventListener("pointerenter", (event) => {
  if (event instanceof PointerEvent && event.pointerType === "mouse") {
    hovered = true;
    updateClock();
  }
});
carousel.addEventListener("pointerleave", (event) => {
  if (event instanceof PointerEvent && event.pointerType === "mouse") {
    hovered = false;
    updateClock();
  }
});
carousel.addEventListener("focusin", (event) => {
  focused =
    event.target instanceof Element && event.target.matches(":focus-visible");
  updateClock();
});
carousel.addEventListener("focusout", (event) => {
  if (
    event instanceof FocusEvent &&
    event.relatedTarget instanceof Node &&
    carousel.contains(event.relatedTarget)
  )
    return;
  focused = false;
  updateClock();
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) updateClock();
  else show(active);
});
motion.addEventListener("change", () => show(active));
show(0);
