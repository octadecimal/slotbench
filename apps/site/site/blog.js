// The two pictures in the first post that come apart. Without this script each one stays a still.
const W = 1152;
const H = 672;
export const still = matchMedia('(prefers-reduced-motion: reduce)');
/** @typedef {[x: number, y: number, width: number, height: number]} Box */

/** @param {number} value */
export const clamp = (value) => Math.max(0, Math.min(1, value));
/** @param {number} value */
export const ease = (value) => { const t = clamp(value); return t * t * (3 - 2 * t); };
/** How far `value` is from `from` to `to`, eased. @param {number} value @param {number} from @param {number} to */
const between = (value, from, to) => ease((value - from) / (to - from));

/** Puts an element at a box measured in the picture's own pixels. @param {HTMLElement} parent @param {HTMLElement} element @param {string} className @param {Box} box */
function put(parent, element, className, [x, y, width, height]) {
  element.className = className;
  element.style.cssText = `left:${x / W * 100}%;top:${y / H * 100}%;width:${width / W * 100}%;height:${height / H * 100}%`;
  parent.append(element);
}

/** @param {HTMLElement} parent @param {string} className @param {Box} box */
function layer(parent, className, box) {
  const element = document.createElement('div');
  put(parent, element, className, box);
  return element;
}

/** @param {HTMLElement} parent @param {string} file @param {Box} box */
function piece(parent, file, box) {
  const element = layer(parent, 'piece', box);
  element.style.backgroundImage = `url(${file})`;
  return element;
}

/** One symbol from a row of six. @param {HTMLElement} parent @param {string} file @param {number} index @param {Box} box */
function symbol(parent, file, index, box) {
  const element = piece(parent, file, box);
  element.style.backgroundSize = '600% 100%';
  element.style.backgroundPosition = `${index * 20}% 0`;
  return element;
}

/** @param {string[]} files */
function load(files) {
  return Promise.all(files.map((file) => {
    const image = new Image();
    image.src = file;
    return image.decode();
  }));
}

/**
 * Plays `auto` until a visitor points at the picture, then hands them control. A picture that is `alive` never settles.
 * @param {HTMLElement} stage
 * @param {string} name
 * @param {{ auto: (time: number) => void, draw: (delta: number, unit: number, time: number, moving: boolean) => void, release: () => number, alive?: boolean }} act
 */
export function run(stage, name, act) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'hold';
  stage.append(button);
  let paused = still.matches;
  let held = false;
  let inView = false;
  let seen = false;
  let quiet = 0;
  let time = 0;
  let last = 0;
  let frame = 0;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let letGo;
  const listening = new AbortController();
  const { signal } = listening;

  function label() {
    button.classList.toggle('on', !paused);
    button.setAttribute('aria-label', `${paused ? 'Play' : 'Pause'} the ${name}`);
  }
  /** @param {number} now */
  function loop(now) {
    const delta = Math.max(0, Math.min(0.05, (now - last) / 1000));
    last = now;
    const playing = seen && !paused && !held;
    if (playing) {
      time += delta;
      act.auto(time);
    }
    act.draw(still.matches && paused ? 1 : delta, stage.clientWidth / W, now / 1000, !paused);
    // Everything a visitor starts has settled well within this time.
    quiet = playing || (act.alive && seen && !paused) ? 0 : quiet + delta;
    frame = inView && !document.hidden && quiet < 6 ? requestAnimationFrame(loop) : 0;
  }
  function wake() {
    quiet = 0;
    if (frame || !inView || document.hidden) return;
    last = performance.now();
    frame = requestAnimationFrame(loop);
  }
  function resume() {
    clearTimeout(letGo);
    held = false;
    time = act.release();
    wake();
  }
  const watching = new IntersectionObserver((entries) => {
    const entry = entries.at(-1);
    inView = entry?.isIntersecting ?? false;
    seen = (entry?.intersectionRatio ?? 0) >= 0.35;
    wake();
  }, { threshold: [0, 0.35] });
  watching.observe(stage);
  addEventListener('resize', wake, { signal });
  document.addEventListener('visibilitychange', wake, { signal });
  still.addEventListener('change', () => { paused = still.matches; label(); wake(); }, { signal });
  button.addEventListener('click', () => {
    paused = !paused;
    label();
    if (!paused && held) resume();
    wake();
  });
  label();
  // Lay the pieces out before they replace the still.
  act.draw(1, stage.clientWidth / W, performance.now() / 1000, false);

  return {
    take() {
      clearTimeout(letGo);
      held = true;
      wake();
    },
    /** Hands control back after `wait` ms, if the visitor has it. @param {number} wait */
    give(wait) {
      if (!held) return false;
      clearTimeout(letGo);
      letGo = setTimeout(resume, wait);
      return true;
    },
    stop() {
      listening.abort();
      watching.disconnect();
      clearTimeout(letGo);
      cancelAnimationFrame(frame);
      button.remove();
    },
  };
}

/** @param {HTMLElement} stage */
async function west(stage) {
  const path = '/blog/one-picture/play/west-';
  const scene = '/blog/one-picture/west-2-1152.webp';
  await load([scene, ...['board', 'board-shadow', 'cowboy', 'cowboy-shadow', 'crates', 'crates-shadow', 'symbols'].map((name) => `${path}${name}.webp`)]);
  const world = layer(stage, 'world', [0, 0, W, H]);
  world.setAttribute('aria-hidden', 'true');
  const ground = piece(world, scene, [0, 0, W, H]);
  const cowboyShadow = piece(world, `${path}cowboy-shadow.webp`, [66, 305, 196, 309]);
  const cratesShadow = piece(world, `${path}crates-shadow.webp`, [922, 430, 226, 195]);
  const boardShadow = piece(world, `${path}board-shadow.webp`, [163, 300, 825, 305]);
  const board = piece(world, `${path}board.webp`, [224, 89, 704, 456]);
  const symbols = [0, 1, 2, 3, 4, 5, 2, 0, 4, 1, 3, 5, 1, 4, 0].map((index, cell) =>
    symbol(world, `${path}symbols.webp`, index, [330.9 + cell % 5 * 104.7, 159.9 + Math.floor(cell / 5) * 114.5, 104.7, 114.5]));
  const cowboy = piece(world, `${path}cowboy.webp`, [88, 298, 114, 301]);
  const crates = piece(world, `${path}crates.webp`, [980, 450, 168, 159]);

  // open: how far the layers stand apart. gone: how far the pieces have left the street.
  const now = { open: 0, gone: 0, lean: 0 };
  const goal = { open: 0, gone: 0, lean: 0 };
  const control = run(stage, 'wild west game', {
    auto(time) {
      const t = time % 14;
      goal.open = between(t, 1.4, 3.6) - between(t, 6.2, 8.4);
      goal.gone = between(t, 6, 8.8) - between(t, 10.8, 13.4);
      goal.lean = Math.sin(t * 0.9) * 0.5;
    },
    release: () => now.gone > 0.5 ? 9 : now.open > 0.5 ? 4 : 0,
    draw(delta, u) {
      const follow = 1 - Math.exp(-delta * 9);
      now.open += (goal.open - now.open) * follow;
      now.gone += (goal.gone - now.gone) * follow;
      now.lean += (goal.lean - now.lean) * follow;
      const { open, gone, lean } = now;
      /** @param {HTMLElement} element @param {number} x @param {number} y @param {number} z @param {number} [turn] */
      const place = (element, x, y, z, turn = 0) => {
        element.style.transform = `translate3d(${x * u}px,${y * u}px,${z * open * u}px) rotate(${turn}deg)`;
      };
      world.style.transform = `perspective(${1700 * u}px) translate3d(${-34 * open * u}px,${6 * open * u}px,0) scale(${1 - 0.22 * open}) rotateX(${(6 - lean * 7) * open}deg) rotateY(${(-27 + lean * 9) * open}deg)`;
      place(ground, 0, 0, -260);
      symbols.forEach((element, cell) => {
        const away = between(gone, cell % 5 * 0.05 + Math.floor(cell / 5) * 0.06, 0.5 + cell % 5 * 0.05 + Math.floor(cell / 5) * 0.06);
        place(element, 0, -away * 620, 120, away * (cell % 2 ? 50 : -50));
      });
      const boardAway = between(gone, 0.4, 0.95);
      const cowboyAway = between(gone, 0.15, 0.75);
      const cratesAway = between(gone, 0.25, 0.85);
      place(board, 0, -boardAway * 600, 20);
      place(boardShadow, 0, 0, -255);
      place(cowboy, -cowboyAway * 260, 0, 215);
      place(cowboyShadow, -cowboyAway * 260, 0, -250);
      place(crates, cratesAway * 240, 0, 215);
      place(cratesShadow, cratesAway * 240, 0, -250);
      boardShadow.style.opacity = String(1 - boardAway);
    },
  });

  /** Left edge: the finished game. Middle: apart. Right edge: only the street. @param {PointerEvent} event */
  function steer(event) {
    const box = stage.getBoundingClientRect();
    const x = (event.clientX - box.left) / box.width;
    if (event.target instanceof HTMLButtonElement) return;
    control.take();
    goal.open = between(x, 0.06, 0.42) - between(x, 0.58, 0.9);
    goal.gone = between(x, 0.56, 0.94);
    goal.lean = clamp((event.clientY - box.top) / box.height) * 2 - 1;
  }
  stage.addEventListener('pointerdown', steer);
  stage.addEventListener('pointermove', steer);
  stage.addEventListener('pointerleave', (event) => control.give(event.pointerType === 'mouse' ? 300 : 1800));
  stage.addEventListener('pointercancel', () => control.give(0));
}

const REELS = [
  [0, 5, 3, 1, 4, 2, 5, 0, 4], [1, 2, 5, 0, 3, 4, 1, 5, 2], [2, 0, 1, 4, 5, 3, 0, 2, 4],
  [3, 4, 4, 2, 0, 5, 1, 3, 5], [4, 1, 0, 5, 2, 3, 4, 0, 1],
];
const CELL_W = 105.7;
const CELL_H = 96.5;
const LOOP = 17;

/** @param {HTMLElement} stage */
async function fair(stage) {
  const path = '/blog/one-picture/play/fair-';
  await load(['scene', 'back', 'tent', 'tent-shadow', 'ringmaster', 'ringmaster-shadow', 'cart', 'cart-shadow', 'symbols'].map((name) => `${path}${name}.webp`));
  const world = layer(stage, 'world', [0, 0, W, H]);
  world.setAttribute('aria-hidden', 'true');
  const ground = piece(world, `${path}scene.webp`, [0, 0, W, H]);
  const manShadow = piece(world, `${path}ringmaster-shadow.webp`, [7, 384, 298, 225]);
  const cartShadow = piece(world, `${path}cart-shadow.webp`, [883, 339, 253, 277]);
  const tentShadow = piece(world, `${path}tent-shadow.webp`, [164, 16, 825, 591]);
  const back = piece(world, `${path}back.webp`, [311, 203, 532, 296]);
  const reels = REELS.map((strip, column) => {
    const view = layer(world, 'reelstrip', [312.8 + column * CELL_W, 205.6 - CELL_H, CELL_W, CELL_H * 5]);
    const band = document.createElement('div');
    view.append(band);
    for (let cell = 0; cell < 16; cell += 1) {
      const element = document.createElement('i');
      element.style.cssText = `background-image:url(${path}symbols.webp);background-position:${(strip[(cell + 7) % 9] ?? 0) * 20}% 0`;
      band.append(element);
    }
    return { view, band, from: 0, to: 0, start: -9, length: 1 };
  });
  const tent = piece(world, `${path}tent.webp`, [224, 18, 704, 552]);
  const man = piece(world, `${path}ringmaster.webp`, [9, 316, 235, 280]);
  const cart = piece(world, `${path}cart.webp`, [944, 309, 183, 299]);

  const now = { tent: 0, man: 0, cart: 0, reels: 0 };
  const goal = { ...now };
  const settle = () => { Object.assign(goal, { tent: 0, man: 0, cart: 0, reels: 0 }); };
  let clock = 0;
  let turn = -1;

  /** @param {typeof reels[number]} reel */
  const position = (reel) => {
    const t = clamp((clock - reel.start) / reel.length) ** 1.35;
    return reel.from + (reel.to - reel.from) * (1 + 1.5 * (t - 1) ** 3 + 0.5 * (t - 1) ** 2);
  };
  function spin() {
    clock = performance.now() / 1000;
    const last = reels.at(-1);
    if (last && clock < last.start + last.length * 0.7) return;
    reels.forEach((reel, column) => {
      reel.from = position(reel) % 9;
      reel.to = Math.round(reel.from) + 14 + column * 4 + Math.floor(Math.random() * 4);
      reel.start = still.matches ? -99 : clock;
      reel.length = 1.7 + column * 0.42;
    });
  }

  const control = run(stage, 'fairground', {
    auto(time) {
      const t = time % LOOP;
      goal.tent = between(t, 4.4, 6) - between(t, 14, 15.6);
      goal.man = between(t, 5.6, 7) - between(t, 14.8, 16.2);
      goal.cart = between(t, 5.9, 7.3) - between(t, 15, 16.4);
      goal.reels = between(t, 10.2, 11.8) - between(t, 13, 14.6);
      const next = Math.floor(time / LOOP) * 2 + (t > 6.2 ? 1 : t > 0.8 ? 0 : -1);
      if (next > turn) { turn = next; spin(); }
    },
    release: () => { settle(); turn = 1; return LOOP - 0.8; },
    draw(delta, u, time) {
      clock = time;
      const follow = 1 - Math.exp(-delta * 8);
      now.tent += (goal.tent - now.tent) * follow;
      now.man += (goal.man - now.man) * follow;
      now.cart += (goal.cart - now.cart) * follow;
      now.reels += (goal.reels - now.reels) * follow;
      ground.style.transform = `scale(${1 + 0.02 * now.tent})`;
      tent.style.transform = `translateY(${-600 * now.tent * u}px)`;
      tentShadow.style.opacity = String(1 - now.tent);
      man.style.transform = manShadow.style.transform = `translateX(${-262 * now.man * u}px)`;
      cart.style.transform = cartShadow.style.transform = `translateX(${230 * now.cart * u}px)`;
      // Each reel has its own backing by the time the tent's stops covering the shared one.
      const bare = between(now.tent, 0, 0.1);
      back.style.opacity = String(1 - between(now.tent, 0.06, 0.12));
      const hidden = 20 * (1 - now.tent);
      reels.forEach((reel, column) => {
        reel.view.style.transform = `translateY(${-620 * between(now.reels, column * 0.08, 0.68 + column * 0.08) * u}px)`;
        reel.view.style.clipPath = `inset(${hidden}% 0)`;
        reel.view.style.setProperty('--bare', bare.toFixed(3));
        reel.band.style.transform = `translateY(${(position(reel) % 9 - 9) / 16 * 100}%)`;
      });
    },
  });

  let touch = false;
  stage.addEventListener('pointerdown', (event) => { touch = event.pointerType !== 'mouse'; });
  /** @param {string} name @param {Box} box @param {() => void} over */
  function zone(name, box, over) {
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('aria-label', name);
    put(stage, button, 'zone', box);
    const enter = () => { control.take(); settle(); over(); };
    button.addEventListener('pointerenter', (event) => { if (event.pointerType === 'mouse') enter(); });
    button.addEventListener('focus', () => { if (button.matches(':focus-visible')) enter(); });
    // A tap has no end of its own, so it lasts a moment. A click from the keyboard has no detail.
    button.addEventListener('click', (event) => { enter(); if (touch && event.detail) control.give(3000); });
    button.addEventListener('blur', () => { if (control.give(300)) settle(); });
  }
  zone('Lift the tent', [224, 18, 704, 552], () => { goal.tent = 1; });
  zone('Spin the reels', [313, 206, 529, 290], spin);
  zone('Move the ringmaster', [9, 316, 235, 280], () => { goal.man = 1; });
  zone('Move the popcorn cart', [944, 309, 183, 299], () => { goal.cart = 1; });
  stage.addEventListener('pointerleave', (event) => {
    if (event.pointerType === 'mouse' && control.give(500)) settle();
  });
}

const near = new IntersectionObserver((entries) => {
  for (const { isIntersecting, target } of entries) {
    if (!isIntersecting || !(target instanceof HTMLElement)) continue;
    near.unobserve(target);
    // A missing picture leaves the still in place.
    (target.dataset.play === 'west' ? west : fair)(target).then(() => target.classList.add('ready'), (error) => console.error(error));
  }
}, { rootMargin: '600px' });
document.querySelectorAll('[data-play]').forEach((stage) => near.observe(stage));
