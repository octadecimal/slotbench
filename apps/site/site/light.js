// Lights a scene made of flat pieces with one lamp. Every piece stands on the ground at its own depth and carries a map of its
// rounded shape, so the lamp can light its near side, leave its far side dark, and throw its shadow over the ground, the frame
// and the reels. Lengths are the picture's own pixels: x to the right, y up from the ground, z away from the viewer.

// Empty space around each shape map, and the distance from the outline that its darkest and lightest values stand for.
const PAD = 40;
const SYMBOL_PAD = 12;
const RANGE = 40;
// The most pieces that can cast a shadow at once.
const CASTERS = 5;
// The reels' picture reaches this far under the frame.
const TUCK = 8;
const casters = [...Array(CASTERS).keys()];

/** @typedef {[number, number, number]} Triple */
/** @typedef {[number, number, number, number]} Quad */
/**
 * x, y, width and height place the piece. `scale` is their size against the shape map. `foot` is where it stands, as a share of its width, and `base` as a share of its height.
 * `thick` is how far it bulges. A `wall` spans its whole width. `glow` lights painted flames and `within` lights it from inside.
 * @typedef {{ file: string, x: number, y: number, w: number, h: number, foot?: number, base?: number, thick?: number, wall?: boolean, scale?: number,
 *   sheen?: number, glow?: number, within?: number, paint?: number, lit?: number }} Piece
 */
/**
 * @typedef {{
 *   size: [number, number], plate?: string, pieces: Piece[], lamp: { file: string, w: number, h: number, flame: number, within?: number },
 *   reels?: { box: Quad, backing: string, symbols: string[], strips: number[][], size: number, fill: number, glow: number },
 *   ground: number, slant: number, horizon: number, reach: number, power: number, disc: Quad, pale: number, core: number,
 *   flakes: number, warm: Triple, sky: Triple, bounce: Triple, dusk: Triple, moon: Triple, moonFrom: Triple }} Scene
 */
/** @typedef {{ lamp: Triple, night: number, power: number, spin: number[], swing: number, paint: number }} Moment */

const VERTEX = `#version 300 es
in vec2 at;
uniform vec4 box;
uniform vec2 view;
uniform float swing;
out vec2 uv;
out vec2 px;
void main() {
  uv = at;
  // A hanging lamp swings from its handle.
  vec2 handle = vec2(.5, .08), p = (at - handle) * box.zw;
  float c = cos(swing), s = sin(swing);
  px = box.xy + handle * box.zw + vec2(c * p.x - s * p.y, s * p.x + c * p.y);
  gl_Position = vec4(px.x / view.x * 2. - 1., 1. - px.y / view.y * 2., 0, 1);
}`;

const SHARED = `#version 300 es
precision highp float;
in vec2 uv;
in vec2 px;
out vec4 color;
uniform float night, power, reach, ground, slant, core, pale;
uniform vec3 lamp, warm, sky, bounce, moon, moonFrom;
uniform int count;
uniform sampler2D ${casters.map((i) => `shape${i}`).join(', ')};
uniform vec4 stand[${CASTERS}], size[${CASTERS}];
const vec3 GREY = vec3(.3, .6, .1);
vec3 linear(vec3 c) { return pow(c, vec3(2.2)); }
// The grain keeps dark slopes of light from showing steps.
vec3 shown(vec3 c) { return pow(1. - exp(-c * 1.35), vec3(1. / 2.2)) + (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - .5) / 160.; }
vec3 faded(vec3 c, float amount) { return mix(c, vec3(dot(c, GREY)), amount); }
vec3 lampOn(vec3 paint) { return faded(paint, .4) * warm; }
float fall(float d) { return 1. / (1. + pow(d / reach, 2.) * (1. + d / reach * .35)); }
// Light wraps a little past the edge, as it does on anything round.
float facing(float n) { return max(n, 0.) * .9 + .1 * smoothstep(-.35, .5, n); }
// How much a painted color looks like a flame.
float flame(vec3 c) {
  float yellow = smoothstep(.5, .85, c.r) * smoothstep(.12, .4, c.r - c.b) * smoothstep(.45, .8, c.g);
  float white = smoothstep(.9, .97, c.r) * smoothstep(.85, .95, c.g) * smoothstep(0., .06, c.r - c.b);
  return max(yellow, core * white);
}
// How much of the lamp reaches p past one piece. The piece is turned to face the lamp, so its shadow is its own outline.
float past(sampler2D shape, vec4 stands, vec4 sizes, vec3 p) {
  bool wall = sizes.w < 0.;
  float scale = abs(sizes.w), pad = scale * ${PAD}.;
  vec2 away = wall ? vec2(0, stands.y > lamp.z ? 1. : -1.) : stands.xy - lamp.xz;
  float d = wall ? abs(stands.y - lamp.z) : max(length(away), 1.);
  if (!wall) away /= d;
  float whole = dot(p.xz - lamp.xz, away);
  if (whole < d + sizes.z) return 1.;
  vec3 q = mix(lamp, p, d / whole);
  vec2 side = vec2(away.y, -away.x);
  float across = wall ? q.x - stands.x : dot(q.xz - stands.xy, side) * (side.x < 0. ? -1. : 1.);
  vec2 m = (vec2(across + stands.z, sizes.y - q.y) + pad) / (sizes.xy + pad * 2.);
  if (m.x < 0. || m.y < 0. || m.x > 1. || m.y > 1.) return 1.;
  float outline = (texture(shape, vec2(m.x, m.y + 1.) * .5).r * 2. - 1.) * ${RANGE}. * scale;
  // Shadows soften and fade with distance.
  float far = length(p - q), blur = 1.2 + far * .034;
  float strength = stands.w * exp(-far / 900.) * (wall ? 1. : smoothstep(2., 45., d));
  return 1. - smoothstep(-blur, blur, outline) * strength;
}
float open(vec3 p, int self) {
  float o = 1.;
${casters.map((i) => `  if (count > ${i} && self != ${i}) o *= past(shape${i}, stand[${i}], size[${i}], p);`).join('\n')}
  return o;
}
`;

const GROUND = `${SHARED}
uniform sampler2D art;
uniform float horizon;
uniform vec3 dusk;
uniform vec4 disc;
uniform vec2 view;
float grey(vec2 p) { return dot(texture(art, p).rgb, GREY); }
void main() {
  vec3 day = texture(art, uv).rgb;
  // Slopes on the ground come from the painting: a brighter patch faces up more. Faint ones are only noise.
  vec2 e = 1.5 / view;
  vec2 slope = vec2(grey(uv + vec2(e.x, 0)) - grey(uv - vec2(e.x, 0)), grey(uv + vec2(0, e.y)) - grey(uv - vec2(0, e.y)));
  slope *= smoothstep(.012, .06, length(slope)) * 5.;
  float land = smoothstep(horizon - 6., horizon + 26., px.y);
  vec3 p = vec3(px.x, 0, (ground - px.y) / slant), to = lamp - p;
  float d = length(to), n = dot(normalize(vec3(-slope.x, 1., slope.y)), to / d);
  float lit = (max(n, 0.) * .82 + .18 * smoothstep(-.2, .6, n)) * fall(d) * open(p, -1) * land;
  // Whatever is painted at the back stands up, so the lamp only grazes it.
  lit += (1. - land) * .05 * fall(distance(lamp, vec3(px.x, max(horizon - px.y, 0.), (ground - horizon) / slant)));
  // The dark spot right under each piece.
  float close = 1.;
  for (int i = 0; i < count; i++) {
    if (size[i].w < 0.) continue;
    vec2 o = (p.xz - stand[i].xy - vec2(size[i].x * .5 - stand[i].z, 0)) / vec2(size[i].x * .46, size[i].x * .5);
    close *= 1. - .55 * exp(-dot(o, o) * 2.2);
  }
  // The painted sun turns into a moon.
  float m = distance(px, disc.xy) / disc.z;
  vec3 paint = linear(day), c = faded(paint, mix(max(pale, exp(-m * .35)), .35, land)) * dusk * mix(1., close, land);
  c += lampOn(paint) * lit * power * mix(1., close, .6) + vec3(.55, .72, 1.) * disc.w * (smoothstep(1.03, .97, m) * .6 + .13 * exp(-m * .7));
  color = vec4(mix(day * mix(1., mix(close, 1., .7), land), shown(c), night), 1);
}`;

const PIECE = `${SHARED}
uniform sampler2D art, map;
uniform vec4 box;
uniform float foot, upright, thick, sheen, glow, within, paint, lit, pad;
uniform int self;
void main() {
  vec4 day = texture(art, uv);
  if (day.a < .004) discard;
  vec2 m = (uv * box.zw + pad) / (box.zw + pad * 2.) * .5;
  vec2 slope = vec2(texture(map, m).r, texture(map, m + vec2(.5, 0)).r) * 2. - 1.;
  vec3 n = normalize(vec3(slope, -sqrt(max(.02, 1. - dot(slope, slope)))));
  vec3 p = vec3(px.x, upright - px.y, foot - texture(map, m + .5).r * thick), to = lamp - p;
  float d = length(to);
  to /= d;
  // Without its paint a piece is plain clay.
  vec3 a = mix(vec3(.4, .38, .36), linear(day.rgb), paint);
  float light = facing(dot(n, to)) * fall(d) * open(p, self) * power;
  vec3 c = faded(a, .25) * (mix(bounce, sky, n.y * .5 + .5) + moon * max(dot(n, moonFrom), 0.)) + lampOn(a) * light;
  c += warm * sheen * pow(max(dot(n, normalize(to + vec3(0, .15, -1.))), 0.), 24.) * light * .5;
  c += a * (vec3(1.6, 1.25, .8) * flame(day.rgb) * glow * paint + warm * within);
  color = vec4(mix(day.rgb, shown(c), night * lit), 1) * day.a;
}`;

const REELS = `${SHARED}
uniform sampler2D art, paint, slopes;
uniform vec4 box;
uniform float foot, upright, glow;
void main() {
  vec3 day = texture(art, uv).rgb, back = linear(day), p = vec3(px.x, upright - px.y, foot), to = lamp - p;
  float d = length(to);
  to /= d;
  // Symbols float just in front of the reel, so their shadows slide away from the lamp.
  vec2 slide = to.xy / max(-to.z, .25) * 9.;
  float shade = texture(paint, uv + vec2(slide.x, -slide.y) / box.zw).a, under = texture(paint, uv - vec2(0, 5) / box.zw).a;
  float light = fall(d) * open(p, -1) * power;
  vec4 symbol = texture(paint, uv), s = texture(slopes, uv);
  vec3 c = back * sky * .9 + lampOn(back) * (max(-to.z, 0.) * .85 + .1) * light * (1. - .8 * shade);
  day *= 1. - .55 * under * (1. - symbol.a);
  if (symbol.a > .003) {
    vec2 slope = s.xy / max(s.a, .01) * 2. - 1.;
    vec3 n = normalize(vec3(slope, -sqrt(max(.03, 1. - dot(slope, slope))))), raw = symbol.rgb / symbol.a, a = linear(raw);
    float on = facing(dot(n, to)) * light;
    vec3 e = a * mix(bounce, sky, n.y * .5 + .5) + lampOn(a) * on;
    e += warm * pow(max(dot(n, normalize(to + vec3(0, .1, -1.))), 0.), 30.) * on * .35;
    e += a * vec3(1.5, 1.15, .7) * flame(raw) * glow;
    c = mix(c, e, symbol.a);
    day = mix(day, raw, symbol.a);
  }
  color = vec4(mix(day, shown(c), night), 1);
}`;

// Draws one symbol, or its slopes, into the picture of the reels. Stored pictures are read from the bottom, so it is upside down.
const SYMBOL = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 color;
uniform sampler2D art, map;
uniform float side, sloped;
void main() {
  vec2 q = vec2(uv.x, 1. - uv.y), m = (q * side + ${SYMBOL_PAD}.) / (side + ${SYMBOL_PAD * 2}.) * .5;
  float a = texture(art, q).a;
  color = vec4(sloped > .5 ? vec3(texture(map, m).r, texture(map, m + vec2(.5, 0)).r, 0) * a : texture(art, q).rgb * a, a);
}`;

const HALO = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 color;
uniform vec3 warm;
uniform float strong, tight;
void main() { color = vec4(warm * strong * pow(max(1. - length(uv - .5) * 2., 0.), tight), 0); }`;

const FLAKE_VERTEX = `#version 300 es
in vec4 at;
uniform vec3 lamp;
uniform vec2 view;
uniform float ground, slant, dots, night, reach;
out float bright;
void main() {
  float d = distance(at.xy, vec2(lamp.x, ground - lamp.y - lamp.z * slant)) / (reach * .55);
  bright = night * at.w * (.1 + 1.1 / (1. + d * d));
  gl_PointSize = at.z * dots;
  gl_Position = vec4(at.x / view.x * 2. - 1., 1. - at.y / view.y * 2., 0, 1);
}`;
const FLAKE = `#version 300 es
precision highp float;
in float bright;
out vec4 color;
uniform vec3 warm;
void main() {
  float round = smoothstep(1., .2, length(gl_PointCoord - .5) * 2.);
  color = vec4(mix(vec3(.7, .85, 1.), warm, min(bright, 1.)) * round * bright, 0);
}`;

/** @param {string} file */
async function picture(file) {
  const image = new Image();
  image.src = file;
  await image.decode();
  return image;
}

/** @template T @param {T | null} value @returns {T} */
function made(value) {
  if (value === null) throw new Error('The browser could not set up the light.');
  return value;
}

/** @param {WebGL2RenderingContext} gl */
function tools(gl) {
  const corners = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, corners);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);

  /** @param {number} type @param {string} source */
  function shader(type, source) {
    const built = made(gl.createShader(type));
    gl.shaderSource(built, source);
    gl.compileShader(built);
    return built;
  }

  /** @typedef {ReturnType<typeof program>} Program */
  /** @param {string} fragment @param {string} vertex */
  function program(fragment, vertex = VERTEX) {
    const built = gl.createProgram();
    const parts = [shader(gl.VERTEX_SHADER, vertex), shader(gl.FRAGMENT_SHADER, fragment)];
    for (const part of parts) gl.attachShader(built, part);
    gl.bindAttribLocation(built, 0, 'at');
    gl.linkProgram(built);
    if (!gl.getProgramParameter(built, gl.LINK_STATUS)) {
      throw new Error(parts.map((part) => gl.getShaderInfoLog(part)).join('\n') || gl.getProgramInfoLog(built) || 'A shader failed.');
    }
    /** @type {Map<string, { place: WebGLUniformLocation | null, type: number }>} */
    const uniforms = new Map();
    for (let i = 0; i < gl.getProgramParameter(built, gl.ACTIVE_UNIFORMS); i++) {
      const info = made(gl.getActiveUniform(built, i));
      uniforms.set(info.name.replace('[0]', ''), { place: gl.getUniformLocation(built, info.name), type: info.type });
    }
    return { built, uniforms };
  }

  /** Values that the program does not use are left out. @param {Program} to @param {Record<string, number | readonly number[] | WebGLTexture>} values */
  function use(to, values) {
    gl.useProgram(to.built);
    let unit = 0;
    for (const [name, value] of Object.entries(values)) {
      const uniform = to.uniforms.get(name);
      if (!uniform) continue;
      const { place, type } = uniform;
      if (value instanceof WebGLTexture) {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, value);
        gl.uniform1i(place, unit++);
      } else if (typeof value === 'number') {
        if (type === gl.INT) gl.uniform1i(place, value);
        else gl.uniform1f(place, value);
      } else if (type === gl.FLOAT_VEC2) gl.uniform2fv(place, value);
      else if (type === gl.FLOAT_VEC3) gl.uniform3fv(place, value);
      else gl.uniform4fv(place, value);
    }
  }

  function fill() {
    gl.bindBuffer(gl.ARRAY_BUFFER, corners);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  /** @param {number} smaller */
  function smooth(smaller) {
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, smaller);
  }

  /** @param {HTMLImageElement} image @param {boolean} shrinks */
  function texture(image, shrinks) {
    const built = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, built);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    smooth(shrinks ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    if (shrinks) gl.generateMipmap(gl.TEXTURE_2D);
    return built;
  }

  /** @param {number} width @param {number} height */
  function target(width, height) {
    const built = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, built);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    smooth(gl.LINEAR);
    const buffer = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, buffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, built, 0);
    return { texture: built, buffer, width, height };
  }

  function plain() {
    const built = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, built);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([120, 116, 124, 255]));
    smooth(gl.LINEAR);
    return built;
  }

  return { program, use, fill, texture, target, plain };
}

/**
 * Loads a scene and returns what draws it.
 * @param {HTMLCanvasElement} canvas
 * @param {Scene} scene
 */
export async function light(canvas, scene) {
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false });
  if (!gl) throw new Error('This browser has no WebGL 2.');
  const { program, use, fill, texture, target, plain } = tools(gl);
  const [width, height] = scene.size;
  const { reels, ground, slant } = scene;

  /** Each picture is drawn once, however many pieces share it. @type {Map<string, Promise<WebGLTexture>>} */
  const loaded = new Map();
  /** @param {string} file @param {boolean} shrinks */
  function load(file, shrinks) {
    const known = loaded.get(file);
    if (known) return known;
    const loading = picture(file).then((image) => texture(image, shrinks));
    loaded.set(file, loading);
    return loading;
  }
  /** @param {string} file */
  async function shaped(file) {
    const [art, map] = await Promise.all([load(`${file}.webp`, true), load(`${file}-map.webp`, false)]);
    return { art, map };
  }
  /** @param {number} y */
  const depth = (y) => (ground - y) / slant;

  const [plate, lantern, backing, symbols, pieces] = await Promise.all([
    scene.plate ? load(scene.plate, false) : plain(),
    shaped(scene.lamp.file),
    reels ? load(reels.backing, false) : undefined,
    Promise.all((reels?.symbols ?? []).map(shaped)),
    Promise.all(scene.pieces.map(async (piece) => {
      const upright = piece.y + piece.h * (piece.base ?? 0.97);
      return { ...piece, ...await shaped(piece.file), upright, z: depth(upright) };
    })),
  ]);
  const wall = pieces.find((piece) => piece.wall);
  const farFirst = [...pieces].sort((a, b) => b.z - a.z);
  const programs = {
    ground: program(GROUND), piece: program(PIECE), reels: program(REELS), symbol: program(SYMBOL), halo: program(HALO), flake: program(FLAKE, FLAKE_VERTEX),
  };

  /** What every program knows about the scene. @type {Record<string, number | readonly number[] | WebGLTexture>} */
  const fixed = {
    view: scene.size, reach: scene.reach, ground, slant, core: scene.core, pale: scene.pale, warm: scene.warm, sky: scene.sky,
    bounce: scene.bounce, moon: scene.moon, moonFrom: scene.moonFrom, horizon: scene.horizon, dusk: scene.dusk, disc: scene.disc, swing: 0,
    count: pieces.length,
    stand: pieces.flatMap(({ x, w, z, foot = 0.5, wall: spans }) => [x + foot * w, z, foot * w, spans ? 0.92 : 0.96]),
    size: pieces.flatMap(({ y, w, upright, scale = 1, wall: spans }) => [w, upright - y, spans ? 6 : 2, spans ? -scale : scale]),
  };
  for (const i of casters) fixed[`shape${i}`] = (pieces[i] ?? pieces[0])?.map ?? plate;

  const paint = reels && target(Math.round(reels.box[2] * 1.5), Math.round(reels.box[3] * 1.5));
  const slopes = reels && target(Math.round(reels.box[2]), Math.round(reels.box[3]));
  let turned = '';
  /** Draws the symbols flat, only when they have moved. @param {number[]} spin */
  function turn(spin) {
    if (!reels || !paint || !slopes || !gl || turned === spin.join()) return;
    turned = spin.join();
    const [, , boxWidth, boxHeight] = reels.box;
    const cellWidth = (boxWidth - TUCK * 2) / reels.strips.length;
    const cellHeight = (boxHeight - TUCK * 2) / 3;
    const side = Math.min(cellWidth, cellHeight) * reels.fill;
    for (const layer of [paint, slopes]) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, layer.buffer);
      gl.viewport(0, 0, layer.width, layer.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      reels.strips.forEach((strip, column) => {
        const offset = spin[column] ?? 0;
        const whole = Math.floor(offset);
        for (let row = -1; row < 4; row++) {
          const kind = strip[(((row - whole) % strip.length) + strip.length) % strip.length] ?? 0;
          const symbol = symbols[kind];
          if (!symbol) continue;
          const x = TUCK + (column + 0.5) * cellWidth - side / 2;
          const y = TUCK + (row + 0.5 + offset - whole) * cellHeight - side / 2;
          use(programs.symbol, { art: symbol.art, map: symbol.map, side: reels.size, sloped: layer === slopes ? 1 : 0, view: [boxWidth, boxHeight], swing: 0, box: [x, boxHeight - y - side, side, side] });
          fill();
        }
      });
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  const snow = Array.from({ length: scene.flakes }, () => ({ x: Math.random() * width, y: Math.random() * height, size: 2 + Math.random() * 4, speed: 12 + Math.random() * 22, sway: Math.random() * 7 }));
  const flakes = new Float32Array(snow.length * 4);
  const flakeBuffer = gl.createBuffer();
  gl.enable(gl.BLEND);

  /** Moves the snow on. @param {number} time @param {number} delta */
  function drift(time, delta) {
    for (const flake of snow) {
      flake.y += flake.speed * delta;
      flake.x += (Math.sin(time * 0.7 + flake.sway) * 9 - 5) * delta;
      if (flake.y > height + 6) { flake.y = -6; flake.x = Math.random() * width; }
      if (flake.x < -6) flake.x = width + 6;
    }
  }

  /** @param {Moment} moment */
  function draw({ lamp, night, power, spin, swing, paint: painted }) {
    if (!gl) return;
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    turn(spin);
    gl.viewport(0, 0, canvas.width, canvas.height);
    const shared = { ...fixed, lamp, night, power: power * scene.power };
    use(programs.ground, { ...shared, art: plate, box: [0, 0, width, height] });
    fill();
    if (reels && wall && backing && paint && slopes) {
      use(programs.reels, { ...shared, art: backing, paint: paint.texture, slopes: slopes.texture, box: reels.box, foot: wall.z + 16, upright: wall.upright, glow: reels.glow });
      fill();
    }
    const [x, , z] = lamp;
    const y = ground - lamp[1] - z * slant;
    /** @param {number} radius @param {number} strong @param {number} tight */
    const halo = (radius, strong, tight) => {
      gl.blendFunc(gl.ONE, gl.ONE);
      use(programs.halo, { view: scene.size, swing: 0, warm: scene.warm, box: [x - radius, y - radius, radius * 2, radius * 2], strong: strong * night * power, tight });
      fill();
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    };
    const hang = () => {
      const { w, h, flame, within = 0 } = scene.lamp;
      halo(330, 0.2, 2.6);
      use(programs.piece, { ...shared, ...lantern, box: [x - w / 2, y - h * flame, w, h], swing, foot: z - 30, upright: ground - z * slant, thick: 10, sheen: 0, glow: 1.5 * power, within: within * power, paint: 1, lit: 1, pad: PAD, self: -1, count: 0 });
      fill();
      halo(95, 0.55, 2.2);
    };
    let hung = false;
    for (const piece of farFirst) {
      if (!hung && piece.z < z) { hang(); hung = true; }
      const { art, map, w, h, upright, thick = 40, sheen = 0, glow = 0, within = 0, lit = 1 } = piece;
      use(programs.piece, { ...shared, art, map, box: [piece.x, piece.y, w, h], foot: piece.z, upright, thick, sheen, glow, within, paint: piece.paint ?? painted, lit, pad: PAD * (piece.scale ?? 1), self: pieces.indexOf(piece) });
      fill();
    }
    if (!hung) hang();
    if (snow.length) {
      snow.forEach((flake, i) => flakes.set([flake.x, flake.y, flake.size, 0.35 + flake.size / 8], i * 4));
      gl.bindBuffer(gl.ARRAY_BUFFER, flakeBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, flakes, gl.DYNAMIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);
      gl.blendFunc(gl.ONE, gl.ONE);
      use(programs.flake, { ...shared, dots: canvas.width / width });
      gl.drawArrays(gl.POINTS, 0, snow.length);
    }
  }
  return { draw, drift };
}
