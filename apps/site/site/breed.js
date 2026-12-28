import { games, score } from "./breed-games.js";

const motion = matchMedia("(prefers-reduced-motion: reduce)");

/** @template T @param {T | null | undefined} value @returns {T} */
function required(value) {
  if (value == null) throw new Error("Incomplete breeding figure");
  return value;
}

/** @param {number} high @param {number} low */
function random(high = 1, low = 0) {
  return low + Math.random() * (high - low);
}

/** @template T @param {readonly T[]} items */
function pick(items) {
  return required(items[Math.floor(Math.random() * items.length)]);
}

/** @param {number} value @param {number} low @param {number} high */
function clamp(value, low, high) {
  return Math.max(low, Math.min(high, value));
}

function gauss() {
  return (Math.random() + Math.random() + Math.random() - 1.5) * 1.15;
}

/** @param {HTMLButtonElement} button @param {string} name @param {boolean} playing */
function labelPlayback(button, name, playing) {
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
function player(box, name, tick, update) {
  const view = required(box.querySelector(".view"));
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

/**
 * Draw in CSS pixels at up to 2× density. The race's separator takes one pixel
 * of its CSS height, but its plot uses the full height for its coordinates.
 * @param {HTMLCanvasElement} canvas
 * @param {() => void} draw
 * @param {number} [separator]
 */
function fitCanvas(canvas, draw, separator = 0) {
  const context = required(canvas.getContext("2d"));
  const size = { c: context, w: 0, h: 0 };
  new ResizeObserver(([entry]) => {
    if (!entry) return;
    const scale = Math.min(2, devicePixelRatio || 1);
    size.w = canvas.clientWidth;
    size.h = entry.contentRect.height + separator;
    canvas.width = size.w * scale;
    canvas.height = size.h * scale;
    context.setTransform(scale, 0, 0, scale, 0, 0);
    draw();
  }).observe(canvas);
  return size;
}

/** @param {HTMLElement} box */
function hills(box) {
  let mountain = 0.8;
  let goal = 0.8;
  let generation = 0;
  let generationTime = 0;
  let gatheredTime = 0;
  let time = 0;
  let visitorTime = 0;
  const population = 13;
  /** @param {number} x @param {number} m @param {number} h @param {number} w */
  function bump(x, m, h, w) {
    return h * Math.exp(-(((x - m) / w) ** 2));
  }
  /** @param {number} x */
  const land = (x) =>
    0.1 +
    Math.max(
      bump(x, 0.17, 0.3, 0.06),
      bump(x, 0.47, 0.2, 0.05),
      bump(x, 0.9, 0.16, 0.05),
      bump(x, mountain, 0.64, 0.095),
    ) +
    0.012 * Math.sin(x * 40);
  const crowd = Array.from({ length: population }, () => {
    const x = random(0.95, 0.05);
    return { x, from: x, born: false, far: false, seed: random(9) };
  });
  let walker = 0.17;
  const label = required(box.querySelector("[data-gen]"));
  const canvas = required(box.querySelector("canvas"));
  /** @type {[number, number, number, number][]} */
  const stars = Array.from({ length: 70 }, () => [
    random(),
    random() ** 1.5 * 0.7,
    random(1.3, 0.4),
    random(6),
  ]);
  function breed() {
    const ranked = [...crowd].sort((a, b) => land(b.x) - land(a.x));
    function parent() {
      return required(
        ranked[
          Math.min(
            Math.floor(random(population)),
            Math.floor(random(population)),
          )
        ],
      );
    }
    // Keep the four highest machines, mix parents, and introduce two strangers.
    const next = ranked.map((p, i) => {
      if (i < 4) return { x: p.x, from: p.x, born: false };
      if (i > population - 3)
        return { x: random(0.97, 0.03), from: p.x, born: false, far: true };
      const a = parent();
      const b = parent();
      const r = Math.random();
      return {
        x: clamp(a.x * r + b.x * (1 - r) + gauss() * 0.07, 0.02, 0.98),
        from: a.x,
        born: true,
      };
    });
    ranked.forEach((p, i) => {
      Object.assign(p, next[i]);
    });
    generation++;
    label.textContent = `Generation ${generation}`;
  }

  /** @param {CanvasRenderingContext2D} c @param {number} x @param {number} y @param {number} s @param {string} color @param {number} walk */
  function drawMachine(c, x, y, s, color, walk, lift = 0) {
    c.save();
    c.translate(x, y - lift);
    c.scale(s, s);
    c.strokeStyle = "#0b0d12";
    c.lineWidth = 2.6;
    c.lineCap = "round";
    const k = Math.sin(walk) * 2.6;
    c.beginPath();
    c.moveTo(-4, -7);
    c.lineTo(-4 + k, 0);
    c.moveTo(4, -7);
    c.lineTo(4 - k, 0);
    c.stroke();
    c.fillStyle = color;
    c.beginPath();
    if (typeof c.roundRect === "function") c.roundRect(-9, -25, 18, 19, 5);
    else c.rect(-9, -25, 18, 19);
    c.fill();
    c.fillStyle = "#fff4e6";
    c.beginPath();
    if (typeof c.roundRect === "function") c.roundRect(-6.5, -17, 13, 6.5, 1.5);
    else c.rect(-6.5, -17, 13, 6.5);
    c.fill();
    ["#e8505b", "#e6a817", "#3f7fd0"].forEach((f, i) => {
      c.fillStyle = f;
      c.beginPath();
      c.arc(-4 + i * 4, -13.7, 1.4, 0, 7);
      c.fill();
    });
    c.fillStyle = "#17171c";
    c.beginPath();
    c.arc(-3, -21, 1.3, 0, 7);
    c.arc(3, -21, 1.3, 0, 7);
    c.fill();
    c.strokeStyle = color;
    c.lineWidth = 2;
    c.beginPath();
    c.moveTo(9, -14);
    c.lineTo(12.5, -14);
    c.lineTo(12.5, -20);
    c.stroke();
    c.fillStyle = "#fff4e6";
    c.beginPath();
    c.arc(12.5, -21.5, 2.2, 0, 7);
    c.fill();
    c.restore();
  }
  function draw() {
    const { c, w, h } = surface;
    if (!w) return;
    /** @param {number} x */
    function X(x) {
      return x * w;
    }
    /** @param {number} x */
    function Y(x) {
      return h - land(x) * h * 0.94;
    }
    const size = clamp(w / 640, 0.72, 1.25),
      near =
        crowd.filter((p) => Math.abs(p.x - mountain) < 0.06).length /
        population;
    const sky = c.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0, "#10131f");
    sky.addColorStop(1, "#223140");
    c.fillStyle = sky;
    c.fillRect(0, 0, w, h);
    for (const [x, y, r, f] of stars) {
      c.globalAlpha = 0.45 + 0.35 * Math.sin(time * 1.3 + f);
      c.fillStyle = "#fff4e6";
      c.beginPath();
      c.arc(x * w, y * h, r, 0, 7);
      c.fill();
    }
    c.globalAlpha = 1;
    c.fillStyle = "#182430";
    c.beginPath();
    c.moveTo(0, h);
    for (let x = 0; x <= 1.001; x += 0.02)
      c.lineTo(
        X(x),
        h * (0.72 - 0.09 * Math.sin(x * 7 + 1) - 0.05 * Math.sin(x * 17)),
      );
    c.lineTo(w, h);
    c.fill();
    const lx = X(mountain),
      ly = Y(mountain) - 34 * size,
      glow = c.createRadialGradient(
        lx,
        ly,
        0,
        lx,
        ly,
        (60 + 110 * near) * size * 1.3,
      );
    glow.addColorStop(0, `rgb(104 229 202 / ${0.4 + 0.45 * near})`);
    glow.addColorStop(1, "rgb(104 229 202 / 0)");
    c.fillStyle = glow;
    c.fillRect(0, 0, w, h);
    const g = c.createLinearGradient(0, h * 0.2, 0, h);
    g.addColorStop(0, "#2d4a45");
    g.addColorStop(1, "#14211f");
    c.fillStyle = g;
    c.beginPath();
    c.moveTo(0, h);
    for (let i = 0; i <= 160; i++) c.lineTo(X(i / 160), Y(i / 160));
    c.lineTo(w, h);
    c.fill();
    c.strokeStyle = "rgb(150 200 180 / .35)";
    c.lineWidth = 1.5;
    c.beginPath();
    for (let i = 0; i <= 160; i++) c.lineTo(X(i / 160), Y(i / 160));
    c.stroke();
    c.strokeStyle = "#0b0d12";
    c.lineWidth = 3 * size;
    c.beginPath();
    c.moveTo(lx, Y(mountain) + 2);
    c.lineTo(lx, ly);
    c.stroke();
    c.fillStyle = "#b9fff0";
    c.beginPath();
    c.arc(lx, ly, 5.5 * size, 0, 7);
    c.fill();
    const k = clamp(generationTime / 0.8, 0, 1),
      e = k < 0.5 ? 2 * k * k : 1 - (2 - 2 * k) ** 2 / 2;
    const pos = crowd
      .map((p) => ({ p, x: (p.from + (p.x - p.from) * e) * w }))
      .sort((a, b) => a.x - b.x);
    const gap = 17 * size;
    // Give overlapping machines room to stand.
    for (let n = 0; n < 6; n++) {
      for (let i = 1; i < pos.length; i++) {
        const current = required(pos[i]);
        const previous = required(pos[i - 1]);
        const d = gap - (current.x - previous.x);
        if (d > 0) {
          current.x += d / 2;
          previous.x -= d / 2;
        }
      }
    }
    for (const { p, x } of pos) {
      const gx = clamp(x, 12, w - 12),
        moving = Math.abs(p.x - p.from) > 0.004 && k < 1;
      drawMachine(
        c,
        gx,
        Y(gx / w) + 1,
        size * (p.born ? 0.45 + 0.55 * Math.min(1, k * 1.6) : 1),
        "#2fae94",
        moving ? time * 16 + p.seed : 0,
        moving
          ? Math.sin(k * Math.PI) * (p.far ? 46 : 16) * size
          : near > 0.55
            ? Math.abs(Math.sin(time * 4 + p.seed)) * 5 * size
            : 0,
      );
    }
    drawMachine(c, X(walker), Y(walker) + 1, size * 1.12, "#e67a22", 0);
  }
  const surface = fitCanvas(canvas, draw);
  const playback = player(box, "hills", (dt) => {
    time += dt;
    generationTime += dt;
    visitorTime -= dt;
    mountain += (goal - mountain) * Math.min(1, dt * 5);
    for (let i = 0; i < 4; i++) {
      const d = 0.0012;
      walker = clamp(
        walker +
          (land(walker + 0.004) > land(walker - 0.004) ? d : -d) *
            (Math.abs(land(walker + 0.004) - land(walker - 0.004)) > 0.0008
              ? 1
              : 0),
        0.03,
        0.97,
      );
    }
    if (generationTime > 1) {
      generationTime = 0;
      breed();
    }
    if (crowd.filter((p) => Math.abs(p.x - mountain) < 0.06).length > 7)
      gatheredTime += dt;
    else gatheredTime = 0;
    if (gatheredTime > 3.2 && visitorTime < 0) {
      gatheredTime = 0;
      let g;
      do g = random(0.9, 0.1);
      while (Math.abs(g - goal) < 0.3);
      goal = g;
    }
    draw();
  });
  /** @param {number} x */
  function moveGoal(x) {
    goal = clamp(x, 0.06, 0.94);
    visitorTime = 5;
    if (motion.matches && !playback.autoplay) {
      mountain = goal;
      for (let i = 0; i < 9; i++) breed();
      generationTime = 1;
      draw();
    } else {
      playback.interact(9000);
    }
  }

  /** @param {PointerEvent} event */
  function point(event) {
    if (surface.w)
      moveGoal(
        (event.clientX - canvas.getBoundingClientRect().left) / surface.w,
      );
  }

  /** @type {{ id: number, x: number, y: number, sideways: boolean } | undefined} */
  let touch;
  canvas.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "mouse") {
      if (event.button === 0) point(event);
    } else if (!touch) {
      touch = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        sideways: false,
      };
    }
  });
  canvas.addEventListener("pointermove", (event) => {
    if (event.pointerType === "mouse") {
      if (playback.autoplay) point(event);
      return;
    }
    if (touch?.id !== event.pointerId) return;
    const dx = Math.abs(event.clientX - touch.x);
    const dy = Math.abs(event.clientY - touch.y);
    if (!touch.sideways && dy > 8 && dy > dx) {
      touch = undefined;
      return;
    }
    if (touch.sideways || dx > 8) {
      touch.sideways = true;
      point(event);
    }
  });
  canvas.addEventListener("pointerup", (event) => {
    if (touch?.id !== event.pointerId) return;
    if (touch.sideways || Math.abs(event.clientY - touch.y) <= 8) point(event);
    touch = undefined;
  });
  canvas.addEventListener("pointercancel", (event) => {
    if (touch?.id === event.pointerId) touch = undefined;
  });
  canvas.addEventListener("keydown", (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
      return;
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    moveGoal(goal + (event.key === "ArrowLeft" ? -0.12 : 0.12));
  });
}

/** @param {HTMLElement} box */
function pets(box) {
  /** @type {Record<keyof typeof first, [number, number]>} */
  const range = {
    hue: [0, 360],
    w: [34, 78],
    h: [40, 76],
    legs: [2, 7],
    leg: [8, 30],
    ant: [0, 24],
    eyes: [1, 4],
    eye: [3, 9],
    reels: [1, 4],
    round: [2, 26],
    smile: [-6, 8],
    sat: [4, 62],
    horn: [0, 1],
    stripe: [0, 1],
  };
  const keys = /** @type {(keyof typeof first)[]} */ (Object.keys(range));
  const first = {
    hue: 200,
    w: 46,
    h: 52,
    legs: 2,
    leg: 12,
    ant: 0,
    eyes: 2,
    eye: 4,
    reels: 3,
    round: 6,
    smile: 0,
    sat: 5,
    horn: 0,
    stripe: 0,
  };
  /** @param {typeof first} a @param {typeof first} b */
  function child(a, b) {
    const g = { ...a };
    for (const k of keys) g[k] = Math.random() < 0.7 ? a[k] : b[k];
    const n = 3 + Math.floor(random(3));
    for (let i = 0; i < n; i++) {
      const k = pick(keys),
        [lo, hi] = range[k];
      g[k] =
        k === "hue"
          ? (g[k] + gauss() * 130 + 360) % 360
          : clamp(g[k] + gauss() * (hi - lo) * 0.62, lo, hi);
    }
    if (g.sat < 30 && Math.random() < 0.5) g.sat += 24;
    return g;
  }
  /** @param {typeof first} g */
  function art(g) {
    const R = Math.round,
      w = g.w,
      h = g.h,
      legs = R(g.legs),
      y1 = 146 - g.leg,
      y0 = y1 - h,
      x0 = 60 - w / 2,
      col = `hsl(${R(g.hue)} ${R(g.sat)}% 52%)`,
      dark = `hsl(${R(g.hue)} ${R(g.sat)}% 34%)`,
      eyes = R(g.eyes),
      reels = R(g.reels),
      ew = Math.min(g.eye, (w - 8) / eyes / 2.1),
      ey = y0 + h * 0.24,
      rw = w - 14,
      rh = h * 0.3,
      ry = y0 + h * 0.46,
      cell = rw / reels;
    let o = `<svg viewBox="0 12 120 140" aria-hidden="true"><ellipse cx="60" cy="147" rx="${w * 0.55}" ry="4" fill="#000" opacity=".3"/><g class="pet" style="animation-delay:-${R(random(3000))}ms">`;
    for (let i = 0; i < legs; i++) {
      const lx = x0 + 6 + (w - 12) * (legs === 1 ? 0.5 : i / (legs - 1)),
        out = (lx - 60) * 0.16;
      o += `<path d="M${lx.toFixed(1)} ${y1 - 3}L${(lx + out).toFixed(1)} 145h${lx < 60 ? -5 : 5}" fill="none" stroke="${dark}" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>`;
    }
    if (g.ant > 5)
      o += `<path d="M60 ${y0}q${g.smile} ${-g.ant * 0.6} 0 ${-g.ant}" fill="none" stroke="${dark}" stroke-width="3"/><circle cx="60" cy="${y0 - g.ant}" r="4.5" fill="hsl(${R(g.hue + 150)} 75% 62%)"/>`;
    if (g.horn > 0.55)
      o += `<path d="M${x0 + 4} ${y0 + 6}l-3-14 12 9zM${x0 + w - 4} ${y0 + 6}l3-14-12 9z" fill="${dark}"/>`;
    o += `<path d="M${x0 + w - 2} ${y0 + h * 0.55}h9v-${R(h * 0.3)}" fill="none" stroke="${dark}" stroke-width="3.5" stroke-linejoin="round"/><circle cx="${x0 + w + 7}" cy="${(y0 + h * 0.25).toFixed(1)}" r="4.5" fill="#e8505b"/><rect x="${x0}" y="${y0}" width="${w}" height="${h}" rx="${Math.min(g.round, w / 2, h / 2)}" fill="${col}"/>`;
    if (g.stripe > 0.55)
      o += `<rect x="${x0 + 3}" y="${y1 - h * 0.13}" width="${w - 6}" height="${h * 0.05}" rx="2" fill="${dark}"/>`;
    for (let i = 0; i < eyes; i++) {
      const ex = 60 + (i - (eyes - 1) / 2) * ew * 2.3;
      o += `<g class="eye" style="animation-delay:-${R(random(4000))}ms"><circle cx="${ex}" cy="${ey}" r="${ew}" fill="#fff"/><circle cx="${ex}" cy="${ey + ew * 0.15}" r="${ew * 0.5}" fill="#17171c"/></g>`;
    }
    o += `<rect x="${x0 + 7}" y="${ry}" width="${rw}" height="${rh}" rx="3" fill="#fff4e6"/>`;
    for (let i = 0; i < reels; i++) {
      const cx = x0 + 7 + cell * (i + 0.5),
        cy = ry + rh / 2,
        r = Math.min(cell, rh) * 0.3,
        f = ["#e8505b", "#e6a817", "#3f7fd0", "#8a5bd0"][
          (i * 3 + R(g.hue / 60)) % 4
        ];
      o +=
        (i + R(g.w)) % 3
          ? `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${f}"/>`
          : `<path d="M${cx} ${cy - r}l${r} ${r}-${r} ${r}-${r}-${r}z" fill="${f}"/>`;
      if (i)
        o += `<path d="M${x0 + 7 + cell * i} ${ry}v${rh}" stroke="#17171c" stroke-opacity=".25"/>`;
    }
    const my = Math.min(ry + rh + h * 0.1, y1 - 4);
    return (
      o +
      `<path d="M${60 - w * 0.14} ${my}q${w * 0.14} ${g.smile} ${w * 0.28} 0" fill="none" stroke="#17171c" stroke-width="2.2" stroke-linecap="round"/></g></svg>`
    );
  }
  /** @type {[string, (g: typeof first) => number][]} */
  const moods = [
    ["leggiest", (g) => g.legs * 10 + g.leg],
    ["tallest", (g) => g.h + g.leg + g.ant],
    ["one with the most eyes", (g) => g.eyes * 10 + g.eye],
    ["roundest", (g) => g.round * 2 + g.w],
  ];
  let mood = pick(moods);
  const view = required(box.querySelector(".view"));
  if (!(view instanceof HTMLElement)) throw new Error("Missing figure view");
  const litter = required(box.querySelector(".litter"));
  const album = required(box.querySelector(".album div"));
  const label = required(box.querySelector("[data-gen]"));
  const note = required(box.querySelector("[data-mood]"));
  const again = required(
    box.querySelector("figcaption")?.querySelectorAll("button")[1],
  );
  /** @type {(typeof first)[]} */
  let kids = [];
  let family = [first];
  let previous = first;
  let generation = 0;
  let elapsed = 0;
  let visitorPicking = false;
  let hovering = false;
  let playing = false;
  /** @type {(() => void) | undefined} */
  let finishPick;
  /** @type {Animation[]} */
  let transitions = [];

  function clearTransitions() {
    for (const animation of transitions) animation.cancel();
    transitions = [];
  }

  /** @param {boolean} active */
  function updateAnimations(active) {
    playing = active;
    if (!active || motion.matches) {
      finishPick?.();
      clearTransitions();
    }
  }

  /** @param {DOMRect} [origin] */
  function show(origin) {
    const buttons = kids.map((genes, index) => {
      const button = document.createElement("button");
      button.type = "button";
      button.innerHTML = art(genes);
      const favorite = index === 0 && generation > 0;
      button.setAttribute(
        "aria-label",
        favorite
          ? "Your favorite, kept"
          : `Machine ${index + 1}: ${Math.round(genes.legs)} legs, ${Math.round(genes.eyes)} eyes`,
      );
      button.classList.toggle("fav", favorite);
      button.addEventListener("click", () => {
        if (finishPick) return;
        visitorPicking = true;
        note.textContent = "You’re breeding";
        again.hidden = false;
        choose(index);
      });
      return button;
    });
    litter.replaceChildren(...buttons);
    if (!origin || motion.matches || !playing) return;
    transitions = buttons.map((button, index) => {
      const bounds = button.getBoundingClientRect();
      return button.animate(
        [
          {
            transform: `translate(${origin.left - bounds.left}px,${origin.top - bounds.top}px) scale(${index ? 0.15 : 1})`,
            opacity: index ? 0 : 1,
          },
          { opacity: 1, offset: 0.4 },
          { transform: "none" },
        ],
        {
          duration: 520,
          delay: index ? 160 + index * 55 : 0,
          easing: "cubic-bezier(.3,1.35,.5,1)",
          fill: "backwards",
        },
      );
    });
  }

  function showAlbum() {
    const count = Math.max(4, Math.floor((album.clientWidth || 300) / 48));
    const shown =
      family.length > count ? [first, ...family.slice(1 - count)] : family;
    album.innerHTML = shown.map(art).join("");
  }

  /** @param {number} index */
  function choose(index) {
    if (finishPick) return;
    const selected = required(litter.children[index]);
    const genes = required(kids[index]);
    elapsed = 0;
    clearTransitions();

    let settled = false;
    function finish() {
      if (settled) return;
      settled = true;
      const keepFocus = litter.contains(document.activeElement);
      const origin = selected.getBoundingClientRect();
      finishPick = undefined;
      clearTransitions();
      generation++;
      family.push(genes);
      kids = [
        genes,
        ...Array.from({ length: 5 }, () => child(genes, previous)),
      ];
      previous = genes;
      label.textContent = `Generation ${generation}`;
      show(origin);
      showAlbum();
      if (keepFocus && litter.firstElementChild instanceof HTMLButtonElement) {
        litter.firstElementChild.focus({ preventScroll: true });
      }
    }

    if (motion.matches || !playing) {
      finish();
      return;
    }
    finishPick = finish;
    transitions = Array.from(litter.children, (button) => {
      if (button === selected) {
        const animation = button.animate(
          [{}, { transform: "scale(1.14)" }, {}],
          340,
        );
        animation.addEventListener("finish", finish, { once: true });
        return animation;
      }
      return button.animate(
        [{}, { transform: "translateY(26px) scale(.5)", opacity: 0 }],
        { duration: 300, easing: "ease-in", fill: "forwards" },
      );
    });
  }

  function start() {
    const keepFocus = document.activeElement === again;
    finishPick = undefined;
    clearTransitions();
    generation = 0;
    elapsed = 0;
    visitorPicking = false;
    previous = first;
    family = [first];
    mood = pick(moods);
    kids = Array.from({ length: 6 }, () => {
      const genes = { ...first };
      for (let i = 0; i < 2; i++) {
        const key = pick(keys);
        const [low, high] = range[key];
        genes[key] = clamp(
          genes[key] + gauss() * (high - low) * 0.4,
          low,
          high,
        );
      }
      genes.sat = random(14, 4);
      genes.hue = random(360);
      return genes;
    });
    label.textContent = "Generation 0";
    note.textContent = `Left alone, it picks the ${mood[0]}`;
    again.hidden = true;
    show();
    showAlbum();
    if (keepFocus && litter.firstElementChild instanceof HTMLButtonElement) {
      litter.firstElementChild.focus({ preventScroll: true });
    }
  }

  start();
  again.addEventListener("click", start);
  player(
    box,
    "pets",
    (delta) => {
      if (
        visitorPicking ||
        hovering ||
        finishPick ||
        litter.querySelector(":focus-visible")
      )
        return;
      elapsed += delta;
      if (elapsed <= 2.1) return;
      if (generation >= 14) {
        start();
        return;
      }
      let best = 0;
      kids.forEach((genes, index) => {
        if (mood[1](genes) > mood[1](required(kids[best]))) best = index;
      });
      choose(best);
    },
    updateAnimations,
  );
  view.addEventListener("pointerenter", (event) => {
    hovering = event.pointerType === "mouse";
  });
  view.addEventListener("pointerleave", () => {
    hovering = false;
  });
  new ResizeObserver(showAlbum).observe(album);
}

const maxSpins = 500;
const chartTop = 240;
const symbolOrder = "clbsd7";

/** @typedef {ReturnType<typeof score>} Spin */
/** @typedef {{ el: HTMLElement, tiles: HTMLElement[], game: (typeof games)[number], cash: Element, note: Element, color: string, run: number[], done: boolean, last: Spin | null }} RaceSide */

/** @param {HTMLElement} box */
function race(box) {
  const canvas = required(box.querySelector("canvas"));
  const view = required(box.querySelector(".view"));
  if (!(view instanceof HTMLElement)) throw new Error("Missing figure view");
  const again = required(box.querySelector("button.again"));
  /** @type {RaceSide[]} */
  const sides = Array.from(box.querySelectorAll("section"), (el, index) => ({
    el,
    tiles: Array.from(el.querySelectorAll(".board i")).filter(
      (tile) => tile instanceof HTMLElement,
    ),
    game: required(games[index]),
    cash: required(el.querySelector("[data-cash]")),
    note: required(el.querySelector("[data-note]")),
    color: index === 0 ? "#e67a22" : "#2fae94",
    run: [],
    done: false,
    last: null,
  }));
  /** @type {{ color: string, run: number[] }[]} */
  const previous = [];
  let spins = 0;
  let debt = 0;
  let wait = 0;
  let fast = false;
  let shown = 0;

  /** @param {RaceSide} side */
  function spin(side) {
    return score(
      side.game,
      side.game.strips.map(() => Math.floor(random(10))),
    );
  }

  /** @param {RaceSide} side @param {Spin} result @param {boolean} highlight */
  function paint(side, result, highlight) {
    side.tiles.forEach((tile, index) => {
      const symbol = result.on(index % 5, Math.floor(index / 5));
      tile.style.backgroundPositionX = `${symbolOrder.indexOf(symbol) * 20}%`;
      tile.classList.toggle("win", highlight && result.lit.has(index));
    });
  }

  function begin() {
    for (const side of sides) {
      if (side.run.length) previous.push({ color: side.color, run: side.run });
      side.run = [100];
      side.done = false;
      side.last = null;
      side.el.classList.remove("out");
      side.note.textContent = "";
      side.cash.textContent = "$100";
    }
    if (previous.length > 40) previous.splice(0, 2);
    spins = 0;
    debt = 0;
    wait = 0;
  }

  function step() {
    spins++;
    for (const side of sides) {
      if (side.done) continue;
      const result = spin(side);
      const balance = Number(
        (required(side.run.at(-1)) - 1 + result.win).toFixed(2),
      );
      side.run.push(balance);
      side.last = result;
      if (balance < 1) {
        side.done = true;
        side.el.classList.add("out");
        side.note.textContent = `gone after ${spins} spins`;
      } else if (spins === maxSpins) {
        side.done = true;
        side.note.textContent = `left after ${maxSpins} spins`;
      }
    }
  }

  function finished() {
    return sides.every((side) => side.done);
  }

  function draw() {
    const { c, w, h } = surface;
    if (!w) return;

    /** @param {number} spinIndex */
    function x(spinIndex) {
      return 44 + (spinIndex / maxSpins) * (w - 58);
    }

    /** @param {number} balance */
    function y(balance) {
      return h - 28 - (Math.min(balance, chartTop) / chartTop) * (h - 42);
    }

    /** @param {number[]} run */
    function path(run) {
      c.beginPath();
      run.forEach((balance, index) => c.lineTo(x(index), y(balance)));
      c.stroke();
    }

    c.clearRect(0, 0, w, h);
    c.font = "13px Outfit, sans-serif";
    c.lineWidth = 1;
    for (const value of [0, 100, 200]) {
      c.strokeStyle = "rgb(255 244 230 / .1)";
      c.beginPath();
      c.moveTo(44, y(value));
      c.lineTo(w - 14, y(value));
      c.stroke();
      c.fillStyle = "rgb(255 244 230 / .6)";
      c.textAlign = "right";
      c.fillText(`$${value}`, 38, y(value) + 4);
    }
    c.textAlign = "center";
    for (const index of w < 480 ? [100, 200, 300] : [100, 200, 300, 400]) {
      c.fillText(String(index), x(index), h - 9);
    }
    c.textAlign = "right";
    c.fillText("500 spins", w - 14, h - 9);

    c.lineJoin = "round";
    c.lineWidth = 1.2;
    c.globalAlpha = 0.2;
    for (const { color, run } of previous) {
      c.strokeStyle = color;
      path(run);
    }
    c.globalAlpha = 1;
    for (const side of sides) {
      c.lineWidth = 2.4;
      c.strokeStyle = side.color;
      path(side.run);
      c.fillStyle = side.color;
      c.beginPath();
      c.arc(x(side.run.length - 1), y(required(side.run.at(-1))), 5, 0, 7);
      c.fill();
      c.strokeStyle = "#16161c";
      c.lineWidth = 2;
      c.stroke();
    }
  }

  function flush() {
    const now = performance.now();
    const calm = spins < 40 && !fast;
    const turn = calm || now - shown > 190 || finished();
    for (const side of sides) {
      if (!side.last || (!turn && !side.done)) continue;
      paint(side, side.last, calm || side.done);
      side.last = null;
      const balance = required(side.run.at(-1));
      side.cash.textContent = `$${balance < 10 && balance % 1 ? balance.toFixed(2) : Math.round(balance)}`;
    }
    if (turn) shown = now;
    draw();
  }

  function finishInPlace() {
    while (!finished()) step();
    flush();
  }

  for (const side of sides) paint(side, spin(side), false);
  begin();
  const surface = fitCanvas(canvas, draw, 1);
  const playback = player(box, "race", (delta) => {
    if (finished()) {
      wait += delta;
      if (wait > 3) {
        begin();
        draw();
      }
      return;
    }
    debt += delta * (spins < 8 ? 3 : spins < 40 ? 9 : 45) * (fast ? 4 : 1);
    while (debt >= 1 && !finished()) {
      debt--;
      step();
    }
    flush();
    if (finished()) playback.endInteraction();
  });
  if (motion.matches) finishInPlace();

  view.addEventListener("pointerenter", (event) => {
    fast = event.pointerType === "mouse";
  });
  view.addEventListener("pointerleave", () => {
    fast = false;
  });
  function restart() {
    begin();
    if (motion.matches && !playback.autoplay) finishInPlace();
    else {
      playback.interact();
      flush();
    }
  }
  view.addEventListener("click", restart);
  again.addEventListener("click", restart);
}

/** @param {HTMLElement} box */
function timer(box) {
  const caption = required(box.querySelector("figcaption"));
  const button = required(caption.querySelector("button"));
  const view = required(box.querySelector(".view"));
  if (!(view instanceof HTMLElement)) throw new Error("Missing figure view");
  const rows = [
    { name: "then", total: 200 },
    { name: "now", total: 11 },
  ].map(({ name, total }) => {
    const row = required(box.querySelector(`.${name}`));
    return {
      row,
      total,
      bar: required(row.querySelector("u")),
      time: required(row.querySelector("span")),
    };
  });
  let spent = 0;
  let started = false;
  /** @type {number | undefined} */
  let since;
  let interval = 0;
  let seen = false;
  let reduced = motion.matches;
  let wanted = !reduced;
  let explicitlyPaused = false;

  function passed() {
    return spent + (since === undefined ? 0 : (Date.now() - since) / 1000);
  }

  function stop() {
    spent = passed();
    since = undefined;
    clearInterval(interval);
  }

  /** @param {number} seconds */
  function format(seconds) {
    return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
  }

  function draw() {
    if (document.hidden || button.hidden) return;
    const elapsed = passed();
    const still = reduced && !started;
    for (const { row, total, bar, time } of rows) {
      const done = elapsed >= total;
      row.classList.toggle("done", done);
      bar.style.transform = `scaleX(${still ? total / 200 : Math.min(1, elapsed / total)})`;
      time.textContent = done ? "Done" : format(still ? total : elapsed);
    }
    if (elapsed >= 200) {
      stop();
      if (document.activeElement === button)
        caption.focus({ preventScroll: true });
      button.hidden = true;
    }
  }

  function sync() {
    if (button.hidden) return;
    if (seen && wanted && since === undefined && spent < 200) {
      started = true;
      since = Date.now();
      interval = window.setInterval(draw, 100);
    } else if (!wanted && since !== undefined) {
      stop();
    }
    draw();
    if (!document.hidden) labelPlayback(button, "timer", since !== undefined);
  }

  button.addEventListener("click", () => {
    wanted = since === undefined;
    explicitlyPaused = !wanted;
    if (wanted && !seen) view.scrollIntoView({ block: "center" });
    sync();
  });
  function syncMotion() {
    if (reduced !== motion.matches) {
      reduced = motion.matches;
      wanted = !reduced && !explicitlyPaused;
    }
    sync();
  }
  motion.addEventListener("change", syncMotion);
  addEventListener("pageshow", (event) => {
    if (!event.persisted) return;
    firstView();
    syncMotion();
  });
  let inView = false;
  function firstView() {
    if (seen || !inView || document.hidden) return;
    observer.disconnect();
    seen = true;
    sync();
  }
  document.addEventListener("visibilitychange", () => {
    firstView();
    sync();
  });
  const observer = new IntersectionObserver((entries) => {
    inView = entries.at(-1)?.isIntersecting ?? false;
    firstView();
  });
  observer.observe(view);
  button.hidden = false;
  sync();
}

hills(required(document.getElementById("hills")));
pets(required(document.getElementById("pets")));
race(required(document.getElementById("race")));
timer(required(document.getElementById("wait")));
