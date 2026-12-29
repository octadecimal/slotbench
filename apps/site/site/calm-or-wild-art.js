// The drawings in “Same 96%, very different night”. Everything is drawn at its
// feet: (x, y) is where the character touches the ground, and `s` its scale.

/** @typedef {"calm" | "wild"} Mood */
/** @typedef {{ shirt: string, balloon: string, tilt: number }} Look */

const ink = "#17171c";
const cream = "#fff4e6";
const shirts = ["#e8505b", "#e6a817", "#3f7fd0", "#8a5bd0", "#5cc98b", "#ef8fb4", "#f0ddc0"];

/** The money on a player, as a height: 0 is the ground and 1 is the moon. @param {number} money */
export function height(money) {
  return Math.min(1, Math.log(1 + money / 50) / Math.log(1 + 1000 / 50));
}

/** @param {number} index @returns {Look} */
export function look(index) {
  return {
    shirt: shirts[index % shirts.length] ?? cream,
    balloon: shirts[(index * 3 + 2) % shirts.length] ?? cream,
    tilt: ((index * 37) % 11) / 5 - 1,
  };
}

/** @param {CanvasRenderingContext2D} c @param {number} x @param {number} y @param {number} r @param {string} color */
function dot(c, x, y, r, color) {
  c.fillStyle = color;
  c.beginPath();
  c.arc(x, y, r, 0, 7);
  c.fill();
}

/** @param {CanvasRenderingContext2D} c @param {number} x @param {number} y @param {number} w @param {number} h @param {number} r @param {string} color */
function box(c, x, y, w, h, r, color) {
  c.fillStyle = color;
  c.beginPath();
  c.roundRect(x, y, w, h, r);
  c.fill();
}

/** @param {CanvasRenderingContext2D} c @param {string} color @param {number} width @param {string} path */
function line(c, color, width, path) {
  c.strokeStyle = color;
  c.lineWidth = width;
  c.lineCap = "round";
  c.lineJoin = "round";
  c.stroke(new Path2D(path));
}

/**
 * The night behind one game: sky, stars, the moon at the $1,000 line, and grass.
 * @param {CanvasRenderingContext2D} c
 * @param {number} w
 * @param {number} h
 * @param {Mood} mood
 * @param {number} ground The top of the grass
 * @param {number} time Seconds, for the twinkle
 */
export function night(c, w, h, mood, ground, time) {
  const calm = mood === "calm";
  const sky = c.createLinearGradient(0, 0, 0, ground);
  sky.addColorStop(0, calm ? "#0e1522" : "#150f20");
  sky.addColorStop(0.62, calm ? "#1a3340" : "#3a1f38");
  sky.addColorStop(1, calm ? "#2d5a58" : "#8a4530");
  c.fillStyle = sky;
  c.fillRect(0, 0, w, h);
  for (let i = 0; i < 46; i++) {
    c.globalAlpha = 0.35 + 0.35 * Math.sin(time * 1.4 + i * 2.1);
    dot(c, ((i * 0.6180339) % 1) * w, ((i * 0.7548776) % 1) ** 1.4 * ground * 0.8, 0.5 + (i % 4) * 0.28, cream);
  }
  c.globalAlpha = 1;
  // Hills
  for (const [level, tall, phase, color] of /** @type {const} */ ([
    [0.05, 0.075, 1, calm ? "#20434a" : "#4b2637"],
    [0, 0.05, 3.4, calm ? "#1b373b" : "#3a1e2c"],
  ])) {
    c.fillStyle = color;
    c.beginPath();
    c.moveTo(0, h);
    for (let i = 0; i <= 40; i++) {
      const x = i / 40;
      c.lineTo(x * w, ground - ground * (level + tall * (0.5 + 0.5 * Math.sin(x * 6.3 + phase))));
    }
    c.lineTo(w, h);
    c.fill();
  }
  const grass = c.createLinearGradient(0, ground, 0, h);
  grass.addColorStop(0, calm ? "#2d4a45" : "#3b3a34");
  grass.addColorStop(1, calm ? "#14211f" : "#191714");
  c.fillStyle = grass;
  c.fillRect(0, ground, w, h - ground);
  c.fillStyle = calm ? "rgb(150 200 180 / .35)" : "rgb(230 170 120 / .35)";
  c.fillRect(0, ground, w, 1.5);
}

/** The moon. A player with $1,000 or more sits on it. @param {CanvasRenderingContext2D} c @param {number} x @param {number} y @param {number} r */
export function moon(c, x, y, r) {
  const glow = c.createRadialGradient(x, y, r * 0.8, x, y, r * 2.6);
  glow.addColorStop(0, "rgb(255 236 200 / .34)");
  glow.addColorStop(1, "rgb(255 236 200 / 0)");
  c.fillStyle = glow;
  c.fillRect(x - r * 3, y - r * 3, r * 6, r * 6);
  dot(c, x, y, r, "#f6e6c4");
  for (const [dx, dy, dr] of /** @type {const} */ ([[-0.35, -0.2, 0.2], [0.3, 0.28, 0.26], [0.32, -0.42, 0.12], [-0.25, 0.45, 0.13]]))
    dot(c, x + dx * r, y + dy * r, dr * r, "#e2cfa6");
}

/**
 * One player. With money, they hang from a balloon. Without, they sit on the grass.
 * @param {CanvasRenderingContext2D} c
 * @param {number} x
 * @param {number} y
 * @param {number} s
 * @param {Look} style
 * @param {{ out?: boolean, rich?: boolean, sway?: number, blink?: boolean, alpha?: number }} [state]
 */
export function player(c, x, y, s, style, { out = false, rich = false, sway = 0, blink = false, alpha = 1 } = {}) {
  c.save();
  c.globalAlpha = alpha;
  c.translate(x, y);
  c.scale(s, s);
  if (out) {
    // Legs out in front, and a string with nothing on it.
    line(c, ink, 2.2, "M-3 -1.5L-7 -0.5M3 -1.5L7 -0.5");
    line(c, "rgb(255 244 230 / .4)", 0.8, "M6 -6q5 1 4 5q3 1 5 -0.5");
    c.rotate(style.tilt * 0.06);
  } else {
    c.rotate(sway * 0.12);
    const lean = sway * 3;
    line(c, "rgb(255 244 230 / .6)", 0.8, `M4 -11Q${5 + lean} -17 ${lean} -23`);
    dot(c, lean, -31, 7.6, style.balloon);
    c.fillStyle = style.balloon;
    c.fill(new Path2D(`M${lean - 2} -22l2 -3 2 3z`));
    c.globalAlpha = alpha * 0.55;
    c.fillStyle = "#fff";
    c.beginPath();
    c.ellipse(lean - 2.8, -34, 1.5, 2.4, 0.5, 0, 7);
    c.fill();
    c.globalAlpha = alpha;
    line(c, ink, 2.2, `M-2.4 -2L${-2.8 - sway} 1.5M2.4 -2L${2 - sway} 1.5`);
    line(c, style.shirt, 2.4, "M4 -7L4.4 -11");
  }
  box(c, -5.2, -15, 10.4, 14, 5.2, "#f3cfa6");
  c.save();
  c.beginPath();
  c.roundRect(-5.2, -15, 10.4, 14, 5.2);
  c.clip();
  c.fillStyle = style.shirt;
  c.fillRect(-6, -7, 12, 8);
  c.restore();
  if (out) {
    line(c, ink, 1, "M-3.2 -11h2M1.2 -11h2");
    line(c, ink, 0.9, "M-1.4 -8.2q1.4 -1.2 2.8 0");
  } else {
    if (blink) line(c, ink, 1, "M-3 -11h1.8M1.2 -11h1.8");
    else {
      dot(c, -2.1, -11, 0.95, ink);
      dot(c, 2.1, -11, 0.95, ink);
    }
    line(c, ink, 0.9, rich ? "M-1.9 -9q1.9 2.6 3.8 0z" : "M-1.3 -8.8q1.3 1 2.6 0");
  }
  if (rich) {
    c.fillStyle = "#ffcf4a";
    c.fill(new Path2D("M-4.6 -14l-.8 -5 3 2.2 2.4 -3.4 2.4 3.4 3 -2.2 -.8 5z"));
  }
  c.restore();
}

/**
 * The two games. The calm one is half asleep; the wild one is not.
 * @param {CanvasRenderingContext2D} c
 * @param {number} x
 * @param {number} y
 * @param {number} s
 * @param {Mood} mood
 * @param {{ time?: number, win?: number }} [state] `win` runs from 1 to 0 after a big prize
 */
export function machine(c, x, y, s, mood, { time = 0, win = 0 } = {}) {
  const calm = mood === "calm";
  const body = calm ? "#2fae94" : "#e67a22";
  const dark = calm ? "#1c7565" : "#a34d10";
  c.save();
  c.translate(x, y);
  c.scale(s, s);
  c.fillStyle = "rgb(0 0 0 / .3)";
  c.beginPath();
  c.ellipse(0, 1, 32, 4, 0, 0, 7);
  c.fill();
  if (calm) {
    line(c, dark, 5, "M-14 -10V-1h-4M14 -10V-1h4");
    c.translate(0, Math.sin(time * 1.6) * 0.9);
  } else {
    line(c, dark, 5, "M-14 -12L-20 -1h-5M14 -12L20 -1h5");
    c.translate(0, -Math.abs(Math.sin(time * 7)) * (1.5 + win * 9));
    c.rotate(Math.sin(time * 7) * (0.03 + win * 0.06));
    // Three wild hairs
    line(c, dark, 3.4, "M-10 -62q-8 -6 -7 -15M0 -64q0 -9 5 -16M10 -62q8 -4 14 -12");
    dot(c, -17, -78, 3.6, "#ffcf4a");
    dot(c, 5, -81, 3.6, "#e8505b");
    dot(c, 24, -75, 3.6, "#ffcf4a");
  }
  // Lever
  const pull = calm ? 0 : win * 14;
  line(c, dark, 4, `M24 -30h9V${-50 + pull}`);
  dot(c, 33, -53 + pull, 5, "#e8505b");
  box(c, -26, -64, 52, 56, calm ? 18 : 10, body);
  c.globalAlpha = 0.18;
  box(c, -21, -61, 42, 6, 3, "#fff");
  c.globalAlpha = 1;
  // Eyes
  if (calm) {
    dot(c, -9, -49, 6, "#fff");
    dot(c, 9, -49, 6, "#fff");
    dot(c, -8.5, -47.5, 2.8, ink);
    dot(c, 9.5, -47.5, 2.8, ink);
    // Heavy lids
    c.fillStyle = body;
    c.fillRect(-16, -56, 32, 6.4);
    line(c, dark, 1.8, "M-15 -49.6h12M3 -49.6h12");
  } else {
    dot(c, -10, -50, 8, "#fff");
    dot(c, 10, -48, 6, "#fff");
    dot(c, -10 + Math.sin(time * 3) * 2.6, -50 + Math.cos(time * 3) * 2.6, 2.4, ink);
    dot(c, 10 - Math.sin(time * 3.7) * 1.8, -48 + Math.cos(time * 3.7) * 1.8, 2, ink);
  }
  // Reels
  box(c, -20, -38, 40, 15, 3, cream);
  const colors = ["#e8505b", "#e6a817", "#3f7fd0"];
  for (let i = 0; i < 3; i++) {
    const cx = -13.3 + i * 13.3;
    if (win > 0) {
      c.fillStyle = "#e8505b";
      c.fill(new Path2D(`M${cx - 4} -35.5h8v2.4l-4 7.6h-2.8l3.8 -7h-5z`));
    } else dot(c, cx, -30.5, 3.8, colors[i] ?? ink);
  }
  line(c, "rgb(23 23 28 / .22)", 1, "M-6.7 -38v15M6.7 -38v15");
  // Mouth
  if (calm) line(c, ink, 2.2, "M-5 -16q5 3.4 10 0");
  else {
    c.fillStyle = ink;
    c.fill(new Path2D("M-13 -19.5h26q-2 9 -13 9t-13 -9z"));
    c.fillStyle = "#fff";
    c.fill(new Path2D("M-11 -19.5h22v3h-22z"));
  }
  c.restore();
  if (calm) {
    // Asleep on the job
    c.save();
    c.fillStyle = "rgb(255 244 230 / .75)";
    for (let i = 0; i < 2; i++) {
      const rise = (time * 0.35 + i * 0.5) % 1;
      c.globalAlpha = Math.sin(rise * Math.PI) * 0.8;
      c.font = `600 ${(9 + i * 3 + rise * 4) * s}px Outfit, sans-serif`;
      c.fillText("z", x + (22 + rise * 14 + i * 5) * s, y - (66 + rise * 24) * s);
    }
    c.restore();
  }
}
