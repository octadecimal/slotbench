import { motion, player, required } from "./figure.js";

/** @param {HTMLElement} box */
function visitorFigure(box) {
  const view = required(box.querySelector(".view"));
  const star = required(view.querySelector(".star"));
  const helmet = required(view.querySelector(".helmet"));
  const beforeEl = required(box.querySelector("figcaption .before"));
  const afterEl = required(box.querySelector("figcaption .after"));
  if (
    !(view instanceof HTMLElement) ||
    !(star instanceof HTMLElement) ||
    !(helmet instanceof HTMLElement) ||
    !(beforeEl instanceof HTMLElement) ||
    !(afterEl instanceof HTMLElement)
  ) {
    throw new Error("Incomplete visitor figure");
  }
  const before = beforeEl;
  const after = afterEl;

  const button = document.createElement("button");
  button.type = "button";
  button.className = "toggle";
  button.setAttribute("aria-label", "Send the star home");
  view.append(button);

  let swapped = false;
  let visible = false;
  /** @type {Animation[]} */
  let animations = [];
  /** @type {number | undefined} */
  let timer;

  function clearAnimations() {
    for (const animation of animations) animation.cancel();
    animations = [];
  }

  function scheduleFidget() {
    clearTimeout(timer);
    if (swapped || !visible || document.hidden || motion.matches) return;
    timer = window.setTimeout(() => {
      if (swapped || !visible || document.hidden || motion.matches || animations.length) {
        scheduleFidget();
        return;
      }
      const fidget = star.animate(
        [
          { transform: "none" },
          { transform: "translateY(-10%) rotate(-7deg)", offset: 0.25 },
          { transform: "translateY(-4%) rotate(6deg)", offset: 0.5 },
          { transform: "translateY(-8%) rotate(-4deg)", offset: 0.75 },
          { transform: "none" },
        ],
        { duration: 700, easing: "ease-in-out" },
      );
      animations = [fidget];
      fidget.finished.then(
        () => {
          if (animations.includes(fidget)) animations = [];
          scheduleFidget();
        },
        () => {},
      );
    }, 3500);
  }

  function toggle() {
    clearTimeout(timer);
    clearAnimations();
    swapped = !swapped;
    box.classList.toggle("swapped", swapped);
    star.setAttribute("aria-hidden", String(swapped));
    before.hidden = swapped;
    after.hidden = !swapped;
    button.setAttribute(
      "aria-label",
      swapped ? "Bring the star back" : "Send the star home",
    );

    if (motion.matches) {
      scheduleFidget();
      return;
    }

    if (swapped) {
      const leave = star.animate(
        [
          { transform: "none", opacity: 1 },
          { transform: "translateY(6%) scale(1.08, 0.88)", opacity: 1, offset: 0.14 },
          { transform: "translate(180%, -220%) rotate(160deg) scale(1.1)", opacity: 1, offset: 0.55 },
          { transform: "translate(460%, -440%) rotate(320deg) scale(0.75)", opacity: 0 },
        ],
        { duration: 700, easing: "cubic-bezier(.25, .6, .35, 1)" },
      );
      const drop = helmet.animate(
        [
          { transform: "translateY(-220%) scale(0.9)", opacity: 0 },
          { opacity: 1, offset: 0.2 },
          { transform: "translateY(0) scale(1.08, 0.9)", opacity: 1, offset: 0.84 },
          { transform: "none", opacity: 1 },
        ],
        { duration: 520, delay: 220, easing: "cubic-bezier(.2, .8, .3, 1)", fill: "backwards" },
      );
      animations = [leave, drop];
      Promise.allSettled([leave.finished, drop.finished]).then(() => {
        if (animations[0] === leave) animations = [];
      });
    } else {
      const leave = helmet.animate(
        [
          { transform: "none", opacity: 1 },
          { transform: "translateY(6%) scale(1.08, 0.88)", opacity: 1, offset: 0.14 },
          { transform: "translate(-160%, -210%) rotate(-120deg) scale(1.06)", opacity: 1, offset: 0.55 },
          { transform: "translate(-400%, -420%) rotate(-240deg) scale(0.75)", opacity: 0 },
        ],
        { duration: 640, easing: "cubic-bezier(.25, .6, .35, 1)" },
      );
      const drop = star.animate(
        [
          { transform: "translate(320%, -300%) rotate(-180deg) scale(0.85)", opacity: 0 },
          { opacity: 1, offset: 0.2 },
          { transform: "translateY(0) scale(1.08, 0.9)", opacity: 1, offset: 0.84 },
          { transform: "none", opacity: 1 },
        ],
        { duration: 600, delay: 180, easing: "cubic-bezier(.2, .8, .3, 1)", fill: "backwards" },
      );
      animations = [leave, drop];
      Promise.allSettled([leave.finished, drop.finished]).then(() => {
        if (animations[0] === leave) animations = [];
        scheduleFidget();
      });
    }
  }

  button.addEventListener("click", toggle);
  new IntersectionObserver(
    (entries) => {
      visible = (entries.at(-1)?.intersectionRatio ?? 0) >= 0.3;
      if (visible) scheduleFidget();
      else clearTimeout(timer);
    },
    { threshold: 0.3 },
  ).observe(view);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) clearTimeout(timer);
    else scheduleFidget();
  });
  motion.addEventListener("change", () => {
    if (motion.matches) {
      clearTimeout(timer);
      clearAnimations();
    } else {
      scheduleFidget();
    }
  });
}

/** @param {HTMLElement} box */
function judgeFigure(box) {
  const rounds = /** @type {HTMLElement[]} */ ([...box.querySelectorAll(".round")]);
  const hintEl = required(box.querySelector(".hint"));
  const scoreEl = required(box.querySelector(".score"));
  const againEl = required(box.querySelector("figcaption .again"));
  const liveEl = required(box.querySelector(".sr[role='status']"));
  if (
    !rounds.length ||
    !(hintEl instanceof HTMLElement) ||
    !(scoreEl instanceof HTMLElement) ||
    !(againEl instanceof HTMLButtonElement) ||
    !(liveEl instanceof HTMLElement)
  ) {
    throw new Error("Incomplete judge figure");
  }
  const hint = hintEl;
  const score = scoreEl;
  const again = againEl;
  const live = liveEl;

  let current = 0;
  let agreed = 0;
  let picked = false;

  /** @param {string} label @param {string} kind */
  function pill(label, kind) {
    const span = document.createElement("span");
    span.className = `pill-tag ${kind}`;
    span.textContent = label;
    return span;
  }

  /** @param {HTMLElement} round @param {HTMLButtonElement} chosen */
  function pickSet(round, chosen) {
    if (picked || chosen.disabled) return;
    picked = true;
    const judgePick = round.dataset.pick;
    const readerPick = chosen.dataset.set;
    const buttons = /** @type {HTMLButtonElement[]} */ ([...round.querySelectorAll("button[data-set]")]);
    const agree = readerPick === judgePick;
    if (agree) agreed += 1;

    for (const button of buttons) {
      button.disabled = true;
      const isReader = button === chosen;
      const isJudge = button.dataset.set === judgePick;
      button.setAttribute("aria-pressed", String(isReader));
      button.classList.toggle("you", isReader);
      button.classList.toggle("judge", isJudge);
      button.classList.toggle("agreed", isReader && isJudge);
      button.classList.toggle("dim", !isReader && !isJudge);
      if (isJudge || isReader) {
        const pills = document.createElement("span");
        pills.className = "pills";
        if (isJudge) pills.append(pill("Our judge", "judge-tag"));
        if (isReader) pills.append(pill("You", "you-tag"));
        button.append(pills);
      }
    }

    const verdict = required(round.querySelector(".verdict"));
    const verdictText = verdict instanceof HTMLElement ? (verdict.textContent ?? "") : "";
    if (verdict instanceof HTMLElement) {
      verdict.hidden = false;
    }

    hint.hidden = true;
    again.hidden = false;
    if (current < rounds.length - 1) {
      again.textContent = "Next game";
      live.textContent = verdictText;
    } else {
      const scoreText = `You and our judge agreed on ${agreed} of ${rounds.length} games.`;
      score.textContent = scoreText;
      again.textContent = "Play again";
      live.textContent = `${verdictText} ${scoreText}`;
    }
    again.focus({ preventScroll: true });
  }

  for (const round of rounds) {
    for (const button of round.querySelectorAll("button[data-set]")) {
      if (button instanceof HTMLButtonElement) {
        button.addEventListener("click", () => pickSet(round, button));
      }
    }
  }

  /** @param {HTMLElement} round */
  function showRound(round) {
    round.hidden = false;
    const heading = round.querySelector("h3");
    if (heading instanceof HTMLElement) heading.focus({ preventScroll: true });
    if (box.getBoundingClientRect().top < parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop)) {
      box.scrollIntoView({ block: "start" });
    }
  }

  again.addEventListener("click", () => {
    live.textContent = "";
    if (current < rounds.length - 1) {
      required(rounds[current]).hidden = true;
      current += 1;
      picked = false;
      again.hidden = true;
      hint.hidden = false;
      showRound(required(rounds[current]));
      return;
    }

    current = 0;
    agreed = 0;
    picked = false;
    score.textContent = "";
    again.hidden = true;
    again.textContent = "Next game";
    hint.hidden = false;
    rounds.forEach((round, index) => {
      round.hidden = index !== 0;
      const verdict = round.querySelector(".verdict");
      if (verdict instanceof HTMLElement) verdict.hidden = true;
      for (const button of round.querySelectorAll("button[data-set]")) {
        if (!(button instanceof HTMLButtonElement)) continue;
        button.disabled = false;
        button.removeAttribute("aria-pressed");
        button.classList.remove("you", "judge", "agreed", "dim");
        button.querySelector(".pills")?.remove();
      }
    });
    showRound(required(rounds[0]));
  });
}

/** @param {HTMLElement} box */
function swapFigure(box) {
  const view = required(box.querySelector(".view"));
  const scenes = /** @type {HTMLElement[]} */ ([...view.querySelectorAll(".scene")]);
  const again = required(box.querySelector("figcaption .again"));
  const pause = required(box.querySelector("figcaption .pause"));
  const instruction = required(box.querySelector("figcaption > span"));
  if (
    !(view instanceof HTMLElement) ||
    scenes.length !== 2 ||
    !(again instanceof HTMLButtonElement) ||
    !(pause instanceof HTMLButtonElement) ||
    !(instruction instanceof HTMLElement)
  ) {
    throw new Error("Incomplete swap figure");
  }
  const sceneA = required(scenes[0]);
  const sceneB = required(scenes[1]);
  const stateA = required(sceneA.querySelector("[data-state]"));
  const stateB = required(sceneB.querySelector("[data-state]"));

  /**
   * @typedef {{
   *   cell: string;
   *   col: number;
   *   row: number;
   *   a: HTMLImageElement;
   *   b: HTMLImageElement;
   *   away: boolean;
   *   landedAway: boolean;
   *   animA: Animation | undefined;
   *   animB: Animation | undefined;
   * }} Pair
   */

  /** @type {Map<string, HTMLImageElement>} */
  const bMap = new Map();
  for (const img of sceneB.querySelectorAll("img.symbol")) {
    if (img instanceof HTMLImageElement && img.dataset.cell) {
      bMap.set(img.dataset.cell, img);
    }
  }

  /** @type {Pair[]} */
  const pairs = [];
  for (const img of sceneA.querySelectorAll("img.symbol")) {
    if (!(img instanceof HTMLImageElement) || !img.dataset.cell) continue;
    const partner = bMap.get(img.dataset.cell);
    if (!partner) continue;
    const [colText = "0", rowText = "0"] = img.dataset.cell.split("-");
    pairs.push({
      cell: img.dataset.cell,
      col: Number(colText),
      row: Number(rowText),
      a: img,
      b: partner,
      away: false,
      landedAway: false,
      animA: undefined,
      animB: undefined,
    });
  }

  /** @type {Map<HTMLImageElement, Pair>} */
  const byElement = new Map();
  for (const pair of pairs) {
    byElement.set(pair.a, pair);
    byElement.set(pair.b, pair);
  }

  let ready = false;
  let playing = false;
  let manual = false;
  let hovering = false;
  /** @type {"home" | "away"} */
  let phase = "home";
  let phaseTime = 0;
  let idleTime = 0;
  let bulkEndTime = 0;

  /** @param {Pair} pair */
  function delta(pair) {
    const rA = sceneA.getBoundingClientRect();
    const rB = sceneB.getBoundingClientRect();
    const ax = rA.left + pair.a.offsetLeft + pair.a.offsetWidth / 2;
    const ay = rA.top + pair.a.offsetTop + pair.a.offsetHeight / 2;
    const bx = rB.left + pair.b.offsetLeft + pair.b.offsetWidth / 2;
    const by = rB.top + pair.b.offsetTop + pair.b.offsetHeight / 2;
    return { dx: bx - ax, dy: by - ay };
  }

  /** @param {Element} el @param {number} count */
  function formatState(el, count) {
    if (count === 0) {
      el.textContent = "All at home";
      el.setAttribute("data-state", "home");
    } else if (count === pairs.length) {
      el.textContent = "All lost";
      el.setAttribute("data-state", "lost");
    } else {
      el.textContent = count === 1 ? "1 visitor" : `${count} visitors`;
      el.setAttribute("data-state", "some");
    }
  }

  function updateTags() {
    const count = pairs.filter((pair) => pair.landedAway).length;
    formatState(stateA, count);
    formatState(stateB, count);
    const targetAway = pairs.filter((pair) => pair.away).length;
    again.textContent = targetAway >= 8 ? "Send them all home" : "Swap them all";
  }

  /** @param {Pair} pair */
  function applyRest(pair) {
    if (!pair.away) {
      pair.a.style.translate = "";
      pair.b.style.translate = "";
      return;
    }
    const { dx, dy } = delta(pair);
    pair.a.style.translate = `${dx}px ${dy}px`;
    pair.b.style.translate = `${-dx}px ${-dy}px`;
  }

  function settleFlights() {
    for (const pair of pairs) {
      if (pair.animA || pair.animB) {
        const animA = pair.animA;
        const animB = pair.animB;
        pair.animA = undefined;
        pair.animB = undefined;
        animA?.cancel();
        animB?.cancel();
        pair.a.classList.remove("flying");
        pair.b.classList.remove("flying");
        pair.landedAway = pair.away;
      }
      applyRest(pair);
    }
    bulkEndTime = 0;
    updateTags();
  }

  /** @param {Pair} pair @param {boolean} toAway @param {number} delay */
  function movePair(pair, toAway, delay = 0) {
    if (!ready) return;
    pair.away = toAway;
    // A symbol caught in mid-flight turns around where it is.
    const startA = pair.animA && getComputedStyle(pair.a).transform;
    const startB = pair.animB && getComputedStyle(pair.b).transform;
    pair.animA?.cancel();
    pair.animB?.cancel();
    pair.animA = undefined;
    pair.animB = undefined;
    pair.a.style.translate = "";
    pair.b.style.translate = "";

    if (motion.matches) {
      pair.landedAway = toAway;
      applyRest(pair);
      updateTags();
      return;
    }

    const { dx, dy } = delta(pair);
    const dist = Math.hypot(dx, dy) || 1;
    const perpX = -dy / dist;
    const perpY = dx / dist;
    const sign = (pair.col + pair.row) % 2 === 0 ? 1 : -1;
    const arc = Math.min(48, dist * 0.12) * sign;
    const tilt = 6 * sign;

    /**
     * @param {HTMLImageElement} img
     * @param {number} tx
     * @param {number} ty
     * @param {number} dir
     * @param {string | undefined} start
     */
    function animateOne(img, tx, ty, dir, start) {
      const from = start ?? (toAway ? "translate(0px, 0px)" : `translate(${tx}px, ${ty}px)`);
      const to = toAway ? `translate(${tx}px, ${ty}px)` : "translate(0px, 0px)";
      const midX = tx * 0.5 + perpX * arc * dir;
      const midY = ty * 0.5 + perpY * arc * dir - (toAway ? 26 : 16);
      const frames = toAway
        ? [
            { transform: from },
            { transform: `translate(${midX}px, ${midY}px) scale(1.25) rotate(${tilt * dir}deg)`, offset: 0.5 },
            { transform: `translate(${tx}px, ${ty}px) scale(1.08, 0.92)`, offset: 0.88 },
            { transform: to },
          ]
        : [
            { transform: from },
            { transform: `translate(${midX}px, ${midY}px) scale(1.16) rotate(${-tilt * dir * 0.6}deg)`, offset: 0.45 },
            { transform: `translate(${-tx * 0.03}px, ${-ty * 0.03}px) scale(0.96, 1.05)`, offset: 0.86 },
            { transform: to },
          ];
      img.classList.add("flying");
      return img.animate(frames, {
        duration: toAway ? 650 : 420,
        delay,
        easing: toAway ? "cubic-bezier(.22, .68, .28, 1)" : "cubic-bezier(.3, .9, .35, 1)",
        fill: "both",
      });
    }

    const animA = animateOne(pair.a, dx, dy, 1, startA);
    const animB = animateOne(pair.b, -dx, -dy, -1, startB);
    pair.animA = animA;
    pair.animB = animB;

    Promise.all([animA.finished, animB.finished]).then(
      () => {
        if (pair.animA !== animA) return;
        pair.animA = undefined;
        pair.animB = undefined;
        pair.a.classList.remove("flying");
        pair.b.classList.remove("flying");
        animA.cancel();
        animB.cancel();
        pair.landedAway = toAway;
        applyRest(pair);
        updateTags();
      },
      () => {
        // A new flight has taken over, and its symbols are still in the air.
        if (pair.animA) return;
        pair.a.classList.remove("flying");
        pair.b.classList.remove("flying");
      },
    );
  }

  /** @param {boolean} toAway */
  function swapAll(toAway) {
    if (!ready) return;
    let maxDelay = 0;
    for (const pair of pairs) {
      if (pair.away === toAway) continue;
      const delay = toAway
        ? pair.col * 70 + pair.row * 25
        : pair.col * 24 + pair.row * 10;
      if (delay > maxDelay) maxDelay = delay;
      movePair(pair, toAway, delay);
    }
    const duration = motion.matches ? 0 : (toAway ? 650 : 420) + maxDelay;
    bulkEndTime = performance.now() + duration;
    updateTags();
  }

  view.addEventListener("click", (event) => {
    if (!ready || !(event.target instanceof HTMLImageElement)) return;
    const pair = byElement.get(event.target);
    if (!pair) return;
    manual = true;
    idleTime = 0;
    movePair(pair, !pair.away, 0);
    updateTags();
  });

  again.addEventListener("click", () => {
    if (!ready) return;
    manual = true;
    idleTime = 0;
    const awayCount = pairs.filter((pair) => pair.away).length;
    swapAll(awayCount < 8);
  });

  view.addEventListener("pointerenter", (event) => {
    if (event.pointerType === "mouse") hovering = true;
  });
  view.addEventListener("pointerleave", (event) => {
    if (event.pointerType === "mouse") hovering = false;
  });

  new ResizeObserver(() => {
    settleFlights();
  }).observe(view);

  motion.addEventListener("change", () => {
    if (motion.matches) settleFlights();
  });

  updateTags();

  /** @type {ReturnType<typeof player> | undefined} */
  let playback;

  const allSymbols = pairs.flatMap((pair) => [pair.a, pair.b]);
  for (const img of allSymbols) img.loading = "eager";
  Promise.all(
    allSymbols.map((img) => {
      if (img.complete && img.naturalWidth === 0) return Promise.reject(new Error("broken"));
      return img.decode();
    }),
  ).then(
    () => {
      ready = true;
      box.classList.add("ready");
      again.hidden = false;
      playback = player(
        box,
        "swap",
        (dt) => {
          if (!ready || !playing) return;
          if (manual) {
            if (!hovering && playback?.autoplay) {
              idleTime += dt;
              if (idleTime >= 8) {
                manual = false;
                idleTime = 0;
                phase = "home";
                phaseTime = 0;
                swapAll(false);
              }
            }
            return;
          }
          if (hovering || performance.now() < bulkEndTime) return;
          phaseTime += dt;
          if (phase === "home" && phaseTime >= 2.6) {
            phase = "away";
            phaseTime = 0;
            swapAll(true);
          } else if (phase === "away" && phaseTime >= 3.4) {
            phase = "home";
            phaseTime = 0;
            swapAll(false);
          }
        },
        (active) => {
          playing = active;
        },
      );
    },
    () => {
      ready = false;
      box.classList.add("failed");
      pause.hidden = true;
      again.hidden = true;
      instruction.hidden = true;
    },
  );
}

document.addEventListener("DOMContentLoaded", () => {
  const visitor = document.getElementById("visitor");
  if (visitor) visitorFigure(visitor);
  const judge = document.getElementById("judge");
  if (judge) judgeFigure(judge);
  const swap = document.getElementById("swap");
  if (swap) swapFigure(swap);
});
