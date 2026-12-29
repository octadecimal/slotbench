import { score } from "./breed-games.js";
import { height, look, machine, moon, night, player as drawPlayer } from "./calm-or-wild-art.js";
import { games } from "./calm-or-wild-games.js";
import { motion, player, required } from "./figure.js";

/** @typedef {import("./breed-games.js").Game} Game */
/** @typedef {import("./calm-or-wild-art.js").Mood} Mood */
/** @typedef {import("./calm-or-wild-art.js").Look} Look */

const playerCount = 50;
const maxSpins = 300;
const spinsPerSecond = 18;
const holdSeconds = 6;
const guessSpins = 40;

/** @param {number} value @param {number} low @param {number} high */
function clamp(value, low, high) {
  return Math.max(low, Math.min(high, value));
}

/** @param {number} t */
function easeOutBounce(t) {
  if (t < 1 / 2.75) return 7.5625 * t * t;
  if (t < 2 / 2.75) return 7.5625 * (t -= 1.5 / 2.75) * t + 0.75;
  if (t < 2.5 / 2.75) return 7.5625 * (t -= 2.25 / 2.75) * t + 0.9375;
  return 7.5625 * (t -= 2.625 / 2.75) * t + 0.984375;
}

/** @param {Game} game */
function spinGame(game) {
  const stops = [
    Math.floor(Math.random() * 10),
    Math.floor(Math.random() * 10),
    Math.floor(Math.random() * 10),
    Math.floor(Math.random() * 10),
    Math.floor(Math.random() * 10),
  ];
  return score(game, stops).win;
}

/** @param {number} money */
function formatDollars(money) {
  return `$${Math.round(money).toLocaleString("en-US")}`;
}

/** @param {number} money */
function formatExactDollars(money) {
  const cents = Math.round(money * 100);
  if (cents % 100 === 0) return `$${(cents / 100).toLocaleString("en-US")}`;
  return `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/**
 * @typedef {{
 *   index: number,
 *   look: Look,
 *   xRatio: number,
 *   restRow: number,
 *   restCol: number,
 *   phase: number,
 *   blinkWait: number,
 *   blinkLeft: number,
 *   money: number,
 *   displayHeight: number,
 *   out: boolean,
 *   outSpin: number,
 *   dropProgress: number,
 *   dropStartY: number,
 *   drawX: number,
 *   drawY: number,
 * }} NightPlayer
 */

/**
 * @typedef {{
 *   mood: Mood,
 *   game: Game,
 *   canvas: HTMLCanvasElement,
 *   c: CanvasRenderingContext2D,
 *   w: number,
 *   h: number,
 *   dpr: number,
 *   sky: HTMLCanvasElement,
 *   skyKey: string,
 *   playingEl: Element,
 *   bestEl: Element,
 *   lastPlaying: string,
 *   lastBest: string,
 *   players: NightPlayer[],
 *   followed: number | null,
 *   machineWin: number,
 * }} NightSide
 */

/** @param {HTMLElement} box */
function nightsFigure(box) {
  const view = required(box.querySelector(".view"));
  if (!(view instanceof HTMLElement)) throw new Error("Missing figure view");
  const again = required(box.querySelector("button.again"));
  const live = document.createElement("p");
  live.className = "sr";
  live.setAttribute("role", "status");
  box.append(live);

  let spins = 0;
  let debt = 0;
  let wait = 0;
  let time = 0;

  /** @type {NightSide[]} */
  const sides = (/** @type {const} */ (["calm", "wild"])).map((mood) => {
    const section = required(box.querySelector(`section.${mood}`));
    const canvas = required(section.querySelector("canvas"));
    const c = required(canvas.getContext("2d"));
    return {
      mood,
      game: games[mood],
      canvas,
      c,
      w: 0,
      h: 0,
      dpr: 1,
      sky: document.createElement("canvas"),
      skyKey: "",
      playingEl: required(section.querySelector("[data-playing]")),
      bestEl: required(section.querySelector("[data-best]")),
      lastPlaying: "",
      lastBest: "",
      players: [],
      followed: null,
      machineWin: 0,
    };
  });

  /** @param {NightSide} side */
  function resetSide(side) {
    // Shuffle resting slots across 5 rows of 10 so sitting players never pile up.
    const slots = Array.from({ length: playerCount }, (_, i) => i);
    for (let i = slots.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = required(slots[i]);
      slots[i] = required(slots[j]);
      slots[j] = tmp;
    }

    const startH = height(100);
    side.players = Array.from({ length: playerCount }, (_, index) => {
      const slot = required(slots[index]);
      const jitter = (Math.random() - 0.5) * 0.55;
      return {
        index,
        look: look(index),
        xRatio: (index + 0.5 + jitter) / playerCount,
        restRow: Math.floor(slot / 10),
        restCol: slot % 10,
        phase: Math.random() * Math.PI * 2,
        blinkWait: 1.5 + Math.random() * 4,
        blinkLeft: 0,
        money: 100,
        displayHeight: startH,
        out: false,
        outSpin: 0,
        dropProgress: 0,
        dropStartY: 0,
        drawX: 0,
        drawY: 0,
      };
    });
    side.machineWin = 0;
  }

  // The side whose followed player was last read out, chosen by keyboard.
  /** @type {NightSide | null} */
  let announced = null;

  function announce() {
    const p = announced && announced.followed !== null ? announced.players[announced.followed] : null;
    const text = !p
      ? ""
      : p.out
        ? `Player ${p.index + 1}: out after ${p.outSpin} spins`
        : `Player ${p.index + 1}: ${formatDollars(p.money)}`;
    if (live.textContent !== text) live.textContent = text;
  }

  function resetAll() {
    live.textContent = "";
    spins = 0;
    debt = 0;
    wait = 0;
    for (const side of sides) resetSide(side);
  }

  /** @param {NightSide} side */
  function layout(side) {
    const { w, h } = side;
    const scale = clamp(1 + ((w - 330) / (500 - 330)) * 0.15, 0.9, 1.2);
    const ground = h * (h < 400 ? 0.74 : 0.8);
    const top = h * 0.13;
    const machineX = w - 48 * scale;
    // The machine stands at the front of the grass, below the crowd.
    const machineY = h - 12 * scale;
    const airLeft = Math.min(54, w * 0.16);
    const airRight = w - 20;
    const grassLeft = 18;
    const grassRight = Math.max(grassLeft + 60, machineX - 42 * scale);
    const rowTop = ground + 16;
    const rowBottom = h - 7;
    return { scale, ground, top, machineX, machineY, airLeft, airRight, grassLeft, grassRight, rowTop, rowBottom };
  }

  /** @param {number} ground @param {number} top @param {number} money */
  function moneyY(ground, top, money) {
    return ground - (ground - top) * height(money);
  }

  /** @param {NightSide} side */
  function ensureSky(side) {
    const { w, h, dpr, mood } = side;
    const key = `${w}x${h}@${dpr}`;
    if (side.skyKey === key) return;
    side.skyKey = key;
    side.sky.width = w * dpr;
    side.sky.height = h * dpr;
    const sc = required(side.sky.getContext("2d"));
    sc.setTransform(dpr, 0, 0, dpr, 0, 0);

    const { ground, top } = layout(side);
    // Draw the static backdrop once per resize so frames stay fast.
    night(sc, w, h, mood, ground, 0);

    // Level lines, with their money on the left.
    sc.font = "13px Outfit, sans-serif";
    sc.textAlign = "left";
    for (const value of [100, 200, 500, 1000]) {
      const ly = moneyY(ground, top, value);
      sc.strokeStyle = "rgb(255 244 230 / .12)";
      sc.lineWidth = 1;
      sc.beginPath();
      sc.moveTo(0, ly);
      sc.lineTo(w, ly);
      sc.stroke();
      sc.fillStyle = "rgb(255 244 230 / .55)";
      sc.fillText(formatDollars(value), 10, ly - 5);
    }

    moon(sc, w * 0.78, moneyY(ground, top, 1000), 24);
  }

  /** @param {NightSide} side */
  function updateTallies(side) {
    let playing = 0;
    let best = 0;
    for (const p of side.players) {
      if (!p.out) playing++;
      if (p.money > best) best = p.money;
    }
    const playingText = String(playing);
    if (playingText !== side.lastPlaying) {
      side.lastPlaying = playingText;
      side.playingEl.textContent = playingText;
    }
    const bestText = formatDollars(best);
    if (bestText !== side.lastBest) {
      side.lastBest = bestText;
      side.bestEl.textContent = bestText;
    }
  }

  /** @param {NightSide} side */
  function drawSide(side) {
    const { c, w, h, mood } = side;
    if (!w || !h) return;
    ensureSky(side);
    const { scale, ground, top, machineX, machineY, airLeft, airRight, grassLeft, grassRight, rowTop, rowBottom } = layout(side);

    c.clearRect(0, 0, w, h);
    c.drawImage(side.sky, 0, 0, w, h);

    // Subtle twinkle over the cached sky.
    for (let i = 0; i < 18; i++) {
      c.globalAlpha = 0.25 + 0.35 * Math.sin(time * 1.6 + i * 2.3);
      c.fillStyle = "#fff4e6";
      c.beginPath();
      c.arc(((i * 0.6180339) % 1) * w, ((i * 0.7548776) % 1) ** 1.4 * ground * 0.75, 0.7 + (i % 3) * 0.3, 0, 7);
      c.fill();
    }
    c.globalAlpha = 1;

    /** @type {NightPlayer[]} */
    const flying = [];
    /** @type {NightPlayer[]} */
    const sitting = [];

    for (const p of side.players) {
      const airX = clamp(airLeft + p.xRatio * (airRight - airLeft), airLeft, airRight);
      const restX = grassLeft + ((p.restCol + (p.restRow % 2 ? 0.75 : 0.25)) / 10) * (grassRight - grassLeft);
      const restY = rowTop + (p.restRow / 4) * (rowBottom - rowTop);

      if (p.out) {
        const t = clamp(p.dropProgress, 0, 1);
        const eased = easeOutBounce(t);
        p.drawX = airX + (restX - airX) * Math.min(1, t * 1.2);
        p.drawY = p.dropStartY + (restY - p.dropStartY) * eased;
        sitting.push(p);
      } else {
        p.drawX = airX;
        p.drawY = ground - (ground - top) * p.displayHeight + Math.sin(time * 1.6 + p.phase) * 2.2;
        flying.push(p);
      }
    }

    // Draw sitting players back to front.
    sitting.sort((a, b) => a.drawY - b.drawY);

    // Draw floating players, then the machine in front of sky players, then sitting players (never hidden by machine).
    for (const p of flying) {
      const sway = Math.sin(time * 1.8 + p.phase) * 0.85;
      drawPlayer(c, p.drawX, p.drawY, scale, p.look, {
        out: false,
        rich: p.money >= 500,
        sway,
        blink: p.blinkLeft > 0,
      });
    }

    machine(c, machineX, machineY, scale, mood, { time, win: side.machineWin });

    for (const p of sitting) {
      const settled = p.dropProgress >= 1;
      drawPlayer(c, p.drawX, p.drawY, scale, p.look, {
        out: settled,
        rich: false,
        sway: 0,
        blink: false,
      });
    }

    // Draw follow ring and label if a player is followed.
    if (side.followed !== null) {
      const p = side.players[side.followed];
      if (p) {
        const centerY = p.out ? p.drawY - 8 * scale : p.drawY - 19 * scale;
        const radius = (p.out ? 14 : 24) * scale;
        c.save();
        c.strokeStyle = "rgb(255 244 230 / .85)";
        c.lineWidth = 1.8;
        c.beginPath();
        c.arc(p.drawX, centerY, radius, 0, Math.PI * 2);
        c.stroke();

        const label = p.out ? `out after ${p.outSpin}` : formatDollars(p.money);
        c.font = "600 13px Outfit, sans-serif";
        const padX = 8;
        const pillW = c.measureText(label).width + padX * 2;
        const pillH = 22;
        const lx = clamp(p.drawX - pillW / 2, 6, w - pillW - 6);
        const preferredY = centerY - radius - pillH - 6;
        const ly = preferredY < 6 ? Math.min(h - pillH - 6, centerY + radius + 6) : preferredY;

        c.fillStyle = "rgb(22 22 28 / .9)";
        c.beginPath();
        if (typeof c.roundRect === "function") c.roundRect(lx, ly, pillW, pillH, 11);
        else c.rect(lx, ly, pillW, pillH);
        c.fill();
        c.strokeStyle = "rgb(255 244 230 / .35)";
        c.lineWidth = 1;
        c.stroke();

        c.fillStyle = "#fff4e6";
        c.textAlign = "center";
        c.textBaseline = "middle";
        c.fillText(label, lx + pillW / 2, ly + pillH / 2 + 0.5);
        c.restore();
      }
    }
  }

  function drawAll() {
    for (const side of sides) {
      updateTallies(side);
      drawSide(side);
    }
  }

  function stepSpin() {
    if (spins >= maxSpins) return;
    spins++;
    for (const side of sides) {
      const { ground, top } = layout(side);
      for (const p of side.players) {
        if (p.out) continue;
        const win = spinGame(side.game);
        p.money = Math.round((p.money - 1 + win) * 100) / 100;
        if (win >= 100) side.machineWin = 1;
        if (p.money < 1) {
          p.out = true;
          p.outSpin = spins;
          p.dropProgress = 0;
          p.dropStartY = ground - (ground - top) * p.displayHeight;
        }
      }
    }
  }

  function finishInPlace() {
    while (spins < maxSpins) stepSpin();
    for (const side of sides) {
      side.machineWin = 0;
      for (const p of side.players) {
        p.displayHeight = height(p.money);
        if (p.out) p.dropProgress = 1;
      }
    }
    // Pressing play starts a new night at once.
    wait = holdSeconds;
    announce();
    drawAll();
  }

  function finished() {
    return spins >= maxSpins && sides.every((side) => side.players.every((p) => !p.out || p.dropProgress >= 1));
  }

  /** @param {NightSide} side @param {number} px @param {number} py */
  function pickPlayer(side, px, py) {
    const { scale } = layout(side);
    const limit = 26;
    let bestIndex = -1;
    let bestDist = limit;

    for (const p of side.players) {
      const bodyDist = Math.hypot(px - p.drawX, py - (p.drawY - 8 * scale));
      const balloonDist = p.out ? Infinity : Math.hypot(px - p.drawX, py - (p.drawY - 31 * scale));
      const dist = Math.min(bodyDist, balloonDist);
      if (dist <= bestDist) {
        bestDist = dist;
        bestIndex = p.index;
      }
    }

    side.followed = bestIndex >= 0 ? bestIndex : null;
    drawSide(side);
  }

  for (const side of sides) {
    const baseLabel = side.canvas.getAttribute("aria-label") ?? "";
    side.canvas.tabIndex = 0;
    side.canvas.setAttribute("role", "application");
    side.canvas.setAttribute("aria-label", `${baseLabel} Use left and right arrow keys to follow a player.`);

    new ResizeObserver(([entry]) => {
      if (!entry) return;
      const dpr = Math.min(2, devicePixelRatio || 1);
      side.w = side.canvas.clientWidth;
      side.h = entry.contentRect.height;
      side.dpr = dpr;
      side.canvas.width = side.w * dpr;
      side.canvas.height = side.h * dpr;
      side.c.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawSide(side);
    }).observe(side.canvas);

    /** @type {{ id: number, x: number, y: number } | undefined} */
    let touch;

    /** @param {PointerEvent} event */
    const coords = (event) => {
      const rect = side.canvas.getBoundingClientRect();
      return { x: event.clientX - rect.left, y: event.clientY - rect.top };
    };

    side.canvas.addEventListener("pointerdown", (event) => {
      if (event.pointerType === "mouse") {
        const { x, y } = coords(event);
        pickPlayer(side, x, y);
      } else if (!touch) {
        touch = { id: event.pointerId, x: event.clientX, y: event.clientY };
      }
    });

    side.canvas.addEventListener("pointermove", (event) => {
      if (event.pointerType === "mouse") {
        const { x, y } = coords(event);
        pickPlayer(side, x, y);
        return;
      }
      if (touch?.id !== event.pointerId) return;
      if (Math.abs(event.clientY - touch.y) > 8 && Math.abs(event.clientY - touch.y) > Math.abs(event.clientX - touch.x)) {
        touch = undefined;
      }
    });

    side.canvas.addEventListener("pointerup", (event) => {
      if (touch?.id !== event.pointerId) return;
      if (Math.abs(event.clientY - touch.y) <= 8) {
        const { x, y } = coords(event);
        pickPlayer(side, x, y);
      }
      touch = undefined;
    });

    side.canvas.addEventListener("pointercancel", (event) => {
      if (touch?.id === event.pointerId) touch = undefined;
    });

    side.canvas.addEventListener("pointerleave", (event) => {
      if (event.pointerType === "mouse" && side.followed !== null) {
        side.followed = null;
        drawSide(side);
      }
    });

    side.canvas.addEventListener("keydown", (event) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      /** @type {number | null | undefined} */
      let next;
      if (event.key === "ArrowRight") {
        next = side.followed === null ? 0 : (side.followed + 1) % playerCount;
      } else if (event.key === "ArrowLeft") {
        next = side.followed === null ? playerCount - 1 : (side.followed - 1 + playerCount) % playerCount;
      } else if (event.key === "Home") {
        next = 0;
      } else if (event.key === "End") {
        next = playerCount - 1;
      } else if (event.key === "Escape" && side.followed !== null) {
        next = null;
      } else {
        return;
      }
      event.preventDefault();
      side.followed = next;
      announced = side;
      announce();
      drawSide(side);
    });
  }

  // The sky keeps its money labels, so draw it again once their font is in.
  void document.fonts.load("13px Outfit").then(() => {
    for (const side of sides) {
      side.skyKey = "";
      drawSide(side);
    }
  });

  resetAll();
  let reducedSettled = false;
  const playback = player(
    box,
    "night",
    (dt) => {
      time += dt;
      if (finished()) {
        if (wait === 0) announce();
        wait += dt;
        if (wait >= holdSeconds) {
          if (!playback.autoplay) {
            playback.endInteraction();
            return;
          }
          resetAll();
        }
      } else {
        debt += dt * spinsPerSecond;
        while (debt >= 1 && spins < maxSpins) {
          debt--;
          stepSpin();
        }
      }

      const easeRate = Math.min(1, dt * 4.5);
      for (const side of sides) {
        side.machineWin = Math.max(0, side.machineWin - dt / 1.5);
        for (const p of side.players) {
          const target = height(p.money);
          p.displayHeight += (target - p.displayHeight) * easeRate;
          if (p.out && p.dropProgress < 1) {
            p.dropProgress = Math.min(1, p.dropProgress + dt / 0.7);
          }
          if (!p.out) {
            if (p.blinkLeft > 0) p.blinkLeft -= dt;
            else {
              p.blinkWait -= dt;
              if (p.blinkWait <= 0) {
                p.blinkLeft = 0.14;
                p.blinkWait = 2 + Math.random() * 4.5;
              }
            }
          }
        }
      }

      drawAll();
    },
    (running) => {
      // Finish once when reduced motion applies. A night the visitor starts can still be paused.
      if (motion.matches && !reducedSettled && !finished()) finishInPlace();
      else if (!running) announce();
      reducedSettled = motion.matches;
    },
  );

  again.addEventListener("click", () => {
    resetAll();
    if (motion.matches && !playback.autoplay) {
      finishInPlace();
    } else {
      playback.interact();
      drawAll();
    }
  });
}

/** @param {HTMLElement} box */
function guessFigure(box) {
  const view = required(box.querySelector(".view"));
  if (!(view instanceof HTMLElement)) throw new Error("Missing figure view");
  const says = required(box.querySelector("[data-says]"));
  const againEl = required(box.querySelector("button.again"));
  if (!(againEl instanceof HTMLButtonElement)) throw new Error("Missing again button");
  const again = againEl;
  const live = required(box.querySelector(".sr[role='status']"));
  const hintHTML = says.innerHTML;

  const buttons = Array.from(view.querySelectorAll("button"));
  if (buttons.length !== 2) throw new Error("Expected two guess buttons");

  const sides = buttons.map((button, index) => {
    const desc = document.createElement("span");
    desc.className = "sr";
    desc.id = `guess-${index === 0 ? "a" : "b"}-desc`;
    box.append(desc);
    button.setAttribute("aria-describedby", desc.id);
    return {
      letter: index === 0 ? "A" : "B",
      button,
      nameEl: required(button.querySelector("[data-name]")),
      tiles: Array.from(button.querySelectorAll(".spins i")),
      desc,
      /** @type {Mood} */
      mood: "calm",
      /** @type {number[]} */
      wins: [],
    };
  });

  let revealed = 0;
  let elapsed = 0;
  let done = false;
  let holdElapsed = 0;
  let everClicked = false;
  let streak = 0;
  let visible = false;
  let activeMs = 0;
  /** @type {number | null} */
  let activeSince = null;
  let paused = false;

  function syncActiveTimer() {
    const counting = visible && !document.hidden && !done;
    if (counting && activeSince === null) {
      activeSince = performance.now();
    } else if (!counting && activeSince !== null) {
      activeMs += Math.max(0, performance.now() - activeSince);
      activeSince = null;
    }
  }

  /** @param {typeof sides[number]} side @param {number} upTo */
  function describeStrip(side, upTo) {
    let winCount = 0;
    let largest = 0;
    for (let i = 0; i < upTo; i++) {
      const w = side.wins[i] ?? 0;
      if (w > 0) {
        winCount++;
        if (w > largest) largest = w;
      }
    }
    if (upTo === 0) {
      side.desc.textContent = "No spins shown yet.";
    } else if (winCount === 0) {
      side.desc.textContent = `No wins in ${upTo} spins.`;
    } else {
      side.desc.textContent = `${winCount} ${winCount === 1 ? "win" : "wins"} in ${upTo} spins, the largest ${formatExactDollars(largest)}.`;
    }
  }

  /** @param {Element} tile @param {number} win @param {boolean} animate */
  function paintTile(tile, win, animate) {
    tile.classList.remove("small", "big", "new");
    if (win > 0) {
      if (win < 1) {
        tile.setAttribute("data-win", "");
        tile.classList.add("small");
      } else {
        tile.setAttribute("data-win", formatDollars(win));
        if (win >= 20) tile.classList.add("big");
      }
      if (animate) tile.classList.add("new");
    } else {
      tile.removeAttribute("data-win");
    }
  }

  function showAllSpins() {
    for (const side of sides) {
      for (let i = revealed; i < guessSpins; i++) {
        paintTile(required(side.tiles[i]), side.wins[i] ?? 0, false);
      }
      describeStrip(side, guessSpins);
    }
    revealed = guessSpins;
  }

  /** @param {number | null} chosenIndex @param {boolean} byKeyboard */
  function reveal(chosenIndex, byKeyboard = false) {
    if (done) return;
    if (activeSince !== null) {
      activeMs += Math.max(0, performance.now() - activeSince);
      activeSince = null;
    }
    done = true;
    showAllSpins();
    view.classList.add("done");
    for (const side of sides) {
      side.button.classList.add(side.mood);
      side.button.disabled = true;
      side.nameEl.textContent = side.mood === "calm" ? "The calm one" : "The wild one";
    }
    again.hidden = false;

    if (chosenIndex === null) {
      streak = 0;
      const wildSide = required(sides.find((s) => s.mood === "wild"));
      says.textContent = `Game ${wildSide.letter} was the wild one.`;
    } else {
      const chosen = required(sides[chosenIndex]);
      const seconds = Math.max(0.1, activeMs / 1000).toFixed(1);
      if (chosen.mood === "wild") {
        streak++;
        const base = `Got it in ${seconds} seconds.`;
        says.textContent = streak >= 2 ? `${base} That’s ${streak} in a row.` : base;
      } else {
        streak = 0;
        says.textContent = "That’s the calm one. It’s sneakier than it looks.";
      }
      live.textContent = says.textContent;
      if (byKeyboard) again.focus();
    }
  }

  /** @param {boolean} byKeyboard */
  function deal(byKeyboard = false) {
    const wildFirst = Math.random() < 0.5;
    required(sides[0]).mood = wildFirst ? "wild" : "calm";
    required(sides[1]).mood = wildFirst ? "calm" : "wild";

    revealed = 0;
    elapsed = 0;
    done = false;
    holdElapsed = 0;
    activeMs = 0;
    activeSince = visible && !document.hidden ? performance.now() : null;

    view.classList.remove("done");
    again.hidden = true;
    says.innerHTML = hintHTML;
    live.textContent = "";

    for (const side of sides) {
      side.button.classList.remove("calm", "wild");
      side.button.disabled = false;
      side.nameEl.textContent = "";
      side.wins = Array.from({ length: guessSpins }, () => spinGame(games[side.mood]));
      for (const tile of side.tiles) {
        tile.removeAttribute("data-win");
        tile.classList.remove("small", "big", "new");
      }
      describeStrip(side, 0);
    }

    if (motion.matches || paused) showAllSpins();
    if (byKeyboard) {
      const firstButton = required(sides[0]).button;
      if (firstButton instanceof HTMLElement) firstButton.focus();
    }
  }

  sides.forEach((side, index) => {
    side.button.addEventListener("click", (event) => {
      if (done) return;
      everClicked = true;
      const byKeyboard = event.detail === 0;
      reveal(index, byKeyboard);
    });
  });

  again.addEventListener("click", (event) => {
    const byKeyboard = event.detail === 0;
    deal(byKeyboard);
  });

  new IntersectionObserver(
    (entries) => {
      visible = (entries.at(-1)?.intersectionRatio ?? 0) >= 0.3;
      syncActiveTimer();
    },
    { threshold: 0.3 },
  ).observe(view);
  document.addEventListener("visibilitychange", syncActiveTimer);

  deal();

  /** @type {ReturnType<typeof player> | undefined} */
  let guessPlayback;
  guessPlayback = player(
    box,
    "guessing game",
    (dt) => {
      syncActiveTimer();
      if (done) {
        if (!everClicked && !motion.matches && document.activeElement !== again) {
          holdElapsed += dt;
          if (holdElapsed >= 5) deal();
        }
        return;
      }

      if (revealed < guessSpins) {
        elapsed += dt;
        const target = Math.min(guessSpins, Math.floor(elapsed * 10));
        if (target > revealed) {
          for (const side of sides) {
            for (let i = revealed; i < target; i++) {
              paintTile(required(side.tiles[i]), side.wins[i] ?? 0, true);
            }
            describeStrip(side, target);
          }
          revealed = target;
        }
        return;
      }

      if (!everClicked && !motion.matches && !buttons.some((button) => document.activeElement === button)) {
        elapsed += dt;
        if (elapsed >= 4 + 7) {
          reveal(null);
        }
      }
    },
    (running) => {
      paused = guessPlayback ? !guessPlayback.autoplay : false;
      if (motion.matches && !running && !done) showAllSpins();
    },
  );
  paused = !guessPlayback.autoplay;
}

document.addEventListener("DOMContentLoaded", () => {
  nightsFigure(required(document.getElementById("nights")));
  guessFigure(required(document.getElementById("guess")));
});
