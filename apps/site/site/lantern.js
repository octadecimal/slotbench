// The scenes in the lantern post. Each one plays by itself until a visitor points at it, then the visitor carries the lamp.
// Without this script, or without WebGL 2, each one stays a still.
import { clamp, ease, run, still } from './blog.js';
import { light } from './light.js';

/** @typedef {import('./light.js').Scene} Scene */
/** @typedef {import('./light.js').Triple} Triple */
/**
 * `route` is where the lamp goes by itself, `rest` is how high its flame is when it stands on the ground, and `back` is as far
 * away as it can go. A scene with a `day` starts in the sun. `relief` is how rounded the symbols look, and `fades` is what a visitor can switch.
 * @typedef {{ name: string, scene: Scene, route: Triple[], pace: number, rest: number, back: number, day?: boolean, relief?: number, fades?: 'relief' | 'shadows' }} Act
 */

const files = '/blog/lantern/';
const strips = [[0, 5, 3, 2, 1, 4], [1, 2, 5, 0, 4, 3], [2, 0, 1, 5, 3, 4], [3, 4, 2, 4, 0, 1], [4, 1, 0, 3, 5, 2]];
/** @param {string} scene */
const symbols = (scene) => [0, 1, 2, 3, 4, 5].map((i) => `${files}${scene}/sym-${i}`);

/** @type {Scene} */
const arctic = {
  size: [1152, 672], ground: 672, slant: 0.32, horizon: 470, reach: 260, lift: 230, flakes: 90, pale: 0.35,
  plate: `${files}arctic/plate.webp`, disc: [172, 112, 44, 0.9], sun: [-160, 1000, 760], warm: [1.05, 0.68, 0.34], night: [0.05, 0.085, 0.2],
  pieces: [
    { file: `${files}arctic/frame`, x: 189, y: 99, w: 801, h: 437, wall: true },
    { file: `${files}arctic/left`, x: 96, y: 402, w: 159, h: 196, foot: 0.55 },
    { file: `${files}arctic/right`, x: 896, y: 453, w: 233, h: 117 },
  ],
  lamp: { file: `${files}arctic/lamp`, w: 96, h: 96, flame: 0.56 },
  reels: { box: [305, 167, 543, 334], backing: `${files}arctic/backing.webp`, symbols: symbols('arctic'), strips, size: 100, fill: 0.92, glow: 1 },
};

/** @type {Scene} */
const cabin = {
  ...arctic, plate: `${files}cabin/plate.webp`, disc: [196, 137, 27, 0.9], pale: 0.65, night: [0.07, 0.1, 0.2], warm: [1.25, 0.68, 0.32],
  pieces: [
    { file: `${files}cabin/frame`, x: 220, y: 100, w: 713, h: 450, wall: true },
    { file: `${files}cabin/left`, x: 14, y: 393, w: 190, h: 221, foot: 0.6 },
    { file: `${files}cabin/right`, x: 895, y: 461, w: 249, h: 158 },
  ],
  reels: { box: [305, 159, 542, 342], backing: `${files}cabin/backing.webp`, symbols: symbols('cabin'), strips, size: 100, fill: 0.92, glow: 0 },
};

/** @type {Scene} */
const graveyard = {
  ...arctic, sun: undefined, plate: `${files}graveyard/plate.webp`, disc: [580, 65, 29, 1.2], horizon: 520, flakes: 0, pale: 0, lift: 200,
  warm: [2.1, 1.05, 0.4], night: [0.42, 0.52, 0.62],
  pieces: [
    { file: `${files}graveyard/frame`, x: 190, y: 54, w: 756, h: 523, base: 0.955, wall: true, glow: 0.8 },
    { file: `${files}graveyard/left`, x: 68, y: 409, w: 139, h: 170, foot: 0.45, glow: 0.8 },
    { file: `${files}graveyard/right`, x: 872, y: 394, w: 241, h: 197 },
  ],
  lamp: { file: `${files}graveyard/lamp`, w: 105, h: 89, flame: 0.55, within: 0.5 },
  reels: { box: [306.6, 166.5, 539.5, 337], backing: `${files}graveyard/backing.webp`, symbols: symbols('graveyard'), strips, size: 84, fill: 0.76, glow: 1 },
};
const RELIEF = 0.8;

/** @type {Record<string, Act>} */
export const acts = {
  arctic: {
    name: 'arctic scene', scene: arctic, day: true, rest: 45, back: 415, pace: 2.6,
    route: [[330, 45, 330], [330, 45, 150], [160, 45, 90], [45, 45, 260], [150, 50, 400], [300, 60, 400], [400, 190, 412], [600, 270, 412], [770, 200, 412], [880, 60, 400], [1010, 45, 400], [1080, 45, 280], [900, 45, 150], [620, 45, 200]],
  },
  cabin: {
    name: 'cabin scene', scene: cabin, day: true, rest: 45, back: 330, pace: 2.6,
    route: [[250, 45, 250], [150, 45, 330], [20, 45, 330], [10, 45, 180], [130, 45, 60], [330, 45, 170], [420, 200, 326], [600, 290, 326], [760, 170, 326], [870, 45, 220], [1010, 45, 300], [1130, 45, 220], [930, 45, 60], [560, 45, 200]],
  },
  graveyard: {
    name: 'graveyard scene', scene: graveyard, relief: RELIEF, rest: 40, back: 300, pace: 2.8,
    route: [[995, 135, 280], [995, 135, 280], [900, 150, 270], [760, 60, 230], [540, 40, 200], [320, 40, 220], [205, 40, 290], [90, 45, 300], [60, 40, 170], [190, 40, 90], [360, 120, 200], [440, 250, 290], [600, 330, 296], [760, 250, 290], [900, 190, 285]],
  },
  feet: {
    name: 'penguin', scene: { ...arctic, view: [24, 366, 560, 280], flakes: 0 }, fades: 'shadows', rest: 45, back: 415, pace: 2.4,
    route: [[330, 45, 330], [390, 45, 240], [360, 45, 120], [240, 45, 70], [110, 45, 90], [50, 45, 200], [60, 45, 330], [190, 45, 390]],
  },
  symbols: {
    name: 'graveyard symbols', scene: { ...graveyard, view: [306, 166, 540, 340] }, relief: RELIEF, fades: 'relief', rest: 40, back: 296, pace: 2.4,
    route: [[330, 300, 280], [480, 400, 280], [700, 380, 280], [830, 300, 280], [720, 170, 280], [560, 260, 280], [420, 170, 280]],
  },
};

// How long the sun takes to set before the lamp starts to move.
const SUNSET = 5;

/** A smooth way through every point, and back to the first. @param {Triple[]} route @param {number} at @returns {Triple} */
function along(route, at) {
  const whole = Math.floor(at);
  const t = at - whole;
  const [a, b, c, d] = /** @type {const} */ ([-1, 0, 1, 2]).map((step) => route[(whole + step + route.length) % route.length] ?? [0, 0, 0]);
  /** @param {0 | 1 | 2} axis */
  const axis = (axis) => {
    const [p = 0, q = 0, r = 0, s = 0] = [a?.[axis], b?.[axis], c?.[axis], d?.[axis]];
    return q + t * (r - p + t * (2 * p - 5 * q + 4 * r - s + t * (3 * (q - r) + s - p))) / 2;
  };
  return [axis(0), Math.max(35, axis(1)), Math.max(5, axis(2))];
}

/** @param {Triple} a @param {Triple} b */
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** @param {HTMLElement} stage @param {Act} act */
async function carry(stage, { name, scene, route, pace, rest, back, day = false, relief = 0, fades }) {
  const canvas = document.createElement('canvas');
  const listening = new AbortController();
  const { signal } = listening;
  canvas.setAttribute('aria-hidden', 'true');
  const { draw, drift } = await light(canvas, scene);
  const [left, top, width, height] = scene.view ?? [0, 0, ...scene.size];
  const intro = day && !still.matches ? SUNSET : 0;
  const start = along(route, 0);
  /** @type {Triple} */
  let lamp = [...start];
  /** @type {Triple} */
  let goal = [...start];
  let sun = day && !still.matches;
  let night = sun ? 0 : 1;
  let power = 0;
  let round = relief;
  let shadows = 1;
  let switched = true;
  // Set once a visitor changes the sun or the switch.
  let chosen = false;
  let held = false;
  let dragging = false;
  let touch = false;
  let pressed = [0, 0];
  let swing = 0;
  let turning = 0;
  let sharpness = 1;
  let slow = 0;
  let spins = 0;
  const reels = strips.map(() => ({ from: 0, to: 0, time: 9 }));

  const sunButton = document.createElement('button');
  /** @param {boolean} on */
  function shine(on) {
    sun = on;
    sunButton.setAttribute('aria-label', `Turn the sun ${sun ? 'off' : 'on'} in the ${name}`);
  }
  function spin() {
    spins++;
    reels.forEach((reel, i) => {
      if (reel.time < 1) return;
      reel.from = reel.to;
      reel.to += 13 + i * 4;
      reel.time = 0;
    });
  }
  /** Fits the canvas to the page. A slow device gets fewer pixels. @param {number} delta */
  function fit(delta) {
    slow = delta > 0.042 && delta < 1 ? slow + 1 : 0;
    if (slow > 40 && sharpness > 0.5) { sharpness *= 0.8; slow = 0; }
    const wide = Math.round(Math.min(stage.clientWidth * devicePixelRatio, 1440) * sharpness);
    if (canvas.width === wide) return;
    canvas.width = wide;
    canvas.height = Math.round(wide * height / width);
  }

  const control = run(stage, name, {
    alive: true,
    auto(time) {
      if (intro && !chosen) shine(time < 2.5);
      // In daylight the lamp stays where it is.
      if (!sun) goal = along(route, Math.max(0, time - intro) / pace);
      if (!scene.view && Math.floor((time - intro) / 9) > spins) spin();
      if (fades && !chosen) switched = time % 8 < 5;
    },
    draw(delta, _unit, time, moving) {
      fit(delta);
      const settle = delta >= 1;
      /** @param {number} rate */
      const share = (rate) => settle ? 1 : 1 - Math.exp(-delta * rate);
      const before = lamp[0];
      const follow = share(held ? 14 : 3.5);
      lamp = [lamp[0] + (goal[0] - lamp[0]) * follow, lamp[1] + (goal[1] - lamp[1]) * follow, lamp[2] + (goal[2] - lamp[2]) * follow];
      night = settle ? sun ? 0 : 1 : clamp(night + Math.sign((sun ? 0 : 1) - night) * delta / 1.8);
      power += ((night > 0.55 ? 1 : 0) - power) * share(5);
      round += ((switched || fades !== 'relief' ? relief : 0) - round) * share(4);
      shadows += ((switched || fades !== 'shadows' ? 1 : 0) - shadows) * share(4);
      if (fades) stage.dataset.look = switched ? fades : 'paint';
      if (settle) swing = turning = 0;
      else {
        const lean = Math.max(-0.45, Math.min(0.45, (lamp[0] - before) / Math.max(delta, 0.001) * 0.0007));
        // Small steps, so it settles as fast on a slow device.
        for (let step = 0; step < 4; step++) {
          turning += ((lean - swing) * 60 - turning * 3.2) * delta / 4;
          swing += turning * delta / 4;
        }
      }
      for (const reel of reels) reel.time = settle ? 1 : Math.min(1, reel.time + delta / 2.2);
      if (moving) drift(time, delta);
      const flicker = moving ? 1 + 0.05 * Math.sin(time * 9.1) * Math.sin(time * 5.3) + 0.035 * Math.sin(time * 23.7) * Math.sin(time * 3.1) : 1;
      draw({
        lamp, night: ease(night), power: power * flicker, swing, relief: round, shadows,
        spin: reels.map(({ from, to, time: at }) => from + (to - from) * (1 - (1 - at) ** 3)),
      });
    },
    release() {
      held = false;
      let nearest = 0;
      for (let at = 0; at < route.length; at += 0.1) if (distance(along(route, at), lamp) < distance(along(route, nearest), lamp)) nearest = at;
      spins = Math.floor(nearest * pace / 9);
      return intro + nearest * pace;
    },
  });

  /** Puts the lamp where the visitor points: on the ground, or hanging in the air above it. @param {PointerEvent} event */
  function aim(event) {
    const box = stage.getBoundingClientRect();
    const lift = event.pointerType === 'mouse' ? 0 : 30;
    const x = left + (event.clientX - box.left) / box.width * width;
    const y = top + (event.clientY - box.top - lift) / box.height * height;
    const z = Math.max(8, Math.min(back, (scene.ground - rest - y) / scene.slant));
    goal = [Math.max(left + 20, Math.min(left + width - 20, x)), Math.max(rest, scene.ground - y - z * scene.slant), z];
    held = true;
    if (day && !chosen) shine(false);
    control.take();
  }
  /** @param {Event} event */
  const onButton = (event) => event.target instanceof HTMLButtonElement;
  stage.addEventListener('pointerdown', (event) => {
    if (onButton(event)) return;
    dragging = true;
    touch = event.pointerType !== 'mouse';
    pressed = [event.clientX, event.clientY];
    aim(event);
  }, { signal });
  stage.addEventListener('pointermove', (event) => { if (!onButton(event) && (event.pointerType === 'mouse' || dragging)) aim(event); }, { signal });
  for (const type of /** @type {const} */ (['pointerup', 'pointercancel'])) {
    stage.addEventListener(type, (event) => {
      dragging = false;
      if (event.pointerType !== 'mouse') control.give(4000);
    }, { signal });
  }
  stage.addEventListener('pointerleave', (event) => { if (event.pointerType === 'mouse') control.give(900); }, { signal });

  /** What a click on the scene does. */
  function act() {
    if (fades) {
      chosen = true;
      switched = !switched;
    } else spin();
    control.take();
  }
  // A switch is as large as the picture. Otherwise only the reels react.
  const [reelsLeft, reelsTop, reelsWidth, reelsHeight] = fades ? [left, top, width, height] : scene.reels.box;
  if (!scene.view || fades) {
    stage.addEventListener('click', (event) => {
      const [x = 0, y = 0] = pressed;
      // Letting go after carrying the lamp is not a click.
      if (onButton(event) || Math.hypot(event.clientX - x, event.clientY - y) > 10) return;
      const box = stage.getBoundingClientRect();
      const across = left + (event.clientX - box.left) / box.width * width - reelsLeft;
      const down = top + (event.clientY - box.top) / box.height * height - reelsTop;
      if (across < 0 || down < 0 || across > reelsWidth || down > reelsHeight) return;
      act();
      // A finger never leaves the picture the way a mouse does, so the scene takes over again by itself.
      if (touch) control.give(4000);
    }, { signal });
    // The same thing for the keyboard. The mouse goes straight through it.
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'key';
    button.setAttribute('aria-label', fades ? `Switch the ${fades === 'relief' ? 'shape' : fades} of the ${name} on or off` : `Spin the reels in the ${name}`);
    button.style.cssText = `left:${(reelsLeft - left) / width * 100}%;top:${(reelsTop - top) / height * 100}%;width:${reelsWidth / width * 100}%;height:${reelsHeight / height * 100}%`;
    button.addEventListener('click', () => { act(); control.give(4000); });
    stage.append(button);
  }
  if (day) {
    sunButton.type = 'button';
    sunButton.className = 'sun';
    sunButton.addEventListener('click', () => { chosen = true; shine(!sun); control.take(); control.give(1500); });
    shine(sun);
    stage.append(sunButton);
  }
  // If the browser takes the graphics away, the still comes back.
  canvas.addEventListener('webglcontextlost', () => {
    listening.abort();
    control.stop();
    stage.classList.remove('ready');
    delete stage.dataset.look;
    for (const added of stage.querySelectorAll('canvas, .sun, .key')) added.remove();
  });
  stage.prepend(canvas);
}

const near = new IntersectionObserver((entries) => {
  for (const { isIntersecting, target } of entries) {
    if (!isIntersecting || !(target instanceof HTMLElement)) continue;
    near.unobserve(target);
    const act = acts[target.dataset.light ?? ''];
    if (act) carry(target, act).then(() => target.classList.add('ready'), (error) => console.error(error));
  }
}, { rootMargin: '600px' });
document.querySelectorAll('[data-light]').forEach((stage) => near.observe(stage));
