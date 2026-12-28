// Lights a scene made of flat painted pieces with one lamp. Every piece stands on the ground at its own depth and carries a map of
// its outline, so its shadow is its own shape: dark and sharp at the feet, softer and fainter further away. The paint stays as it
// was painted. A piece only gets warmer near the lamp and darker far from it, all over at once. A map of its rounded shape can
// add relief, in the amount each scene asks for. Lengths are the picture's own pixels: x to the right, y up from the ground, z
// away from the viewer.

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
 * x, y, width and height place the piece. `foot` is where it stands, as a share of its width, and `base` as a share of its height.
 * A `wall` spans its whole width. `relief` is how much its rounded shape shows, from 0 to 1. `glow` lights painted flames.
 * @typedef {{ file: string, x: number, y: number, w: number, h: number, foot?: number, base?: number, wall?: boolean, relief?: number, glow?: number }} Piece
 */
/**
 * `size` is the whole painting and `view` the part of it to show. `reach` is how far the lamp shines, `warm` its color and `lift`
 * how much higher it hangs for the shadows, which keeps them from stretching forever. `night` is what the dark leaves of the paint.
 * `sun` is where the daylight comes from. Without it, the day has no shadows.
 * @typedef {{
 *   size: [number, number], view?: Quad, plate: string, pieces: Piece[], lamp: { file: string, w: number, h: number, flame: number, within?: number },
 *   reels: { box: Quad, backing: string, symbols: string[], strips: number[][], size: number, fill: number, glow: number },
 *   ground: number, slant: number, horizon: number, reach: number, lift: number, warm: Triple, night: Triple, disc: Quad, sun?: Triple | undefined, pale: number, flakes: number }} Scene
 */
/** `shadows` turns every shadow up or down, from 0 to 1. @typedef {{ lamp: Triple, night: number, power: number, spin: number[], swing: number, relief: number, shadows: number }} Moment */

const VERTEX = `#version 300 es
in vec2 at;
uniform vec4 box, view;
uniform float swing;
out vec2 uv;
out vec2 px;
void main() {
  uv = at;
  // A hanging lamp swings from its handle.
  vec2 handle = vec2(.5, .08), p = (at - handle) * box.zw;
  float c = cos(swing), s = sin(swing);
  px = box.xy + handle * box.zw + vec2(c * p.x - s * p.y, s * p.x + c * p.y);
  vec2 seen = (px - view.xy) / view.zw;
  gl_Position = vec4(seen.x * 2. - 1., 1. - seen.y * 2., 0, 1);
}`;

const SHARED = `#version 300 es
precision highp float;
in vec2 uv;
in vec2 px;
out vec4 color;
uniform float night, power, reach, ground, slant, lift, pale, shadows;
uniform vec3 lamp, warm, dark;
uniform int count;
uniform vec4 filled;
uniform sampler2D ${casters.map((i) => `shape${i}`).join(', ')};
uniform vec4 stand[${CASTERS}], size[${CASTERS}];
const vec3 GREY = vec3(.3, .6, .1);
vec3 linear(vec3 c) { return pow(c, vec3(2.2)); }
// Paint keeps its own colors, and only the brightest light is held back. The grain keeps dark slopes from showing steps.
vec3 shown(vec3 c) {
  c = mix(c, .7 + .3 * (1. - exp((.7 - c) / .3)), step(.7, c));
  return pow(c, vec3(1. / 2.2)) + (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - .5) / 160.;
}
vec3 faded(vec3 c, float amount) { return mix(c, vec3(dot(c, GREY)), amount); }
float fall(float d) { return 1. / (1. + pow(d / reach, 2.) * (1. + d / reach * .35)); }
// How the lamp falls on a rounded shape. It wraps a little past the edge.
float facing(float n) { return max(n, 0.) * 1.25 + .12 * smoothstep(-.35, .5, n); }
// How much a painted color looks like a flame.
float flame(vec3 c) {
  float yellow = smoothstep(.5, .85, c.r) * smoothstep(.12, .4, c.r - c.b) * smoothstep(.45, .8, c.g);
  float white = smoothstep(.9, .97, c.r) * smoothstep(.85, .95, c.g) * smoothstep(.03, .1, c.r - c.b);
  return max(yellow, white);
}
// How far inside an outline a point is. Near the ground every piece is as wide as it is just above, so it touches the ground all along.
float inside(sampler2D shape, vec4 sizes, vec2 at) {
  float up = sizes.w > .5 ? at.y : max(at.y, sizes.y * .06);
  vec2 m = (vec2(at.x, sizes.y - up) + ${PAD}.) / (sizes.xy + ${PAD * 2}.);
  if (m.x < 0. || m.y < 0. || m.x > 1. || m.y > 1.) return -${RANGE}.;
  return (texture(shape, vec2(m.x, m.y + 1.) * .5).r * 2. - 1.) * ${RANGE}.;
}
// How much of the lamp gets from 'from' to p past an upright outline that stands along 'along'. 'flame' is the size of the light, so
// an edge blurs more the further its shadow falls. Shadows also fade with distance, at the rate 'fade', and start softly.
float behind(sampler2D shape, vec4 stands, vec4 sizes, vec3 from, vec3 p, vec2 along, float flame, float fade) {
  vec2 across = vec2(-along.y, along.x);
  float reaches = dot(across, p.xz - from.xz);
  if (abs(reaches) < .001) return 1.;
  float t = dot(across, stands.xy - from.xz) / reaches;
  if (t <= 0. || t >= sizes.z) return 1.;
  vec3 q = mix(from, p, t);
  if (q.y < 0.) return 1.;
  vec2 at = vec2(dot(q.xz - stands.xy, along) + stands.z, q.y);
  float edge = inside(shape, sizes, at);
  // The reels close the hole in the frame.
  if (sizes.w > .5) { vec2 within = filled.zw - abs(at - filled.xy); edge = max(edge, min(within.x, within.y)); }
  float far = length(p - q), blur = 1. + far * flame / max(distance(from, q), 60.);
  return 1. - smoothstep(-blur, blur, edge) * stands.w * exp(-far / fade) * smoothstep(0., 16., abs(dot(across, p.xz - stands.xy)));
}
// How much of a light at 'from' reaches p past one piece. 'up' lifts the light and 'soft' is its size. A piece stands square to the viewer, so its shadow starts exactly at its feet. With
// the light beside it that shadow would shrink to a line, so the piece is turned a little, one way or the other, and the two blend.
float past(sampler2D shape, vec4 stands, vec4 sizes, vec3 p, vec3 from, float up, float soft) {
  if (sizes.w > .5) return behind(shape, stands, sizes, from, p, vec2(1, 0), soft * 2.3, 900.);
  from.y += up;
  // A body is thick. With the light behind it, the shadow starts at its back, so no light slips in under it.
  stands.y += 24. * smoothstep(0., 60., from.z - stands.y);
  vec2 away = stands.xy - from.xz;
  float angle = atan(away.y * (away.x < 0. ? -1. : 1.), max(abs(away.x), .001));
  float one = min(0., angle - .75), other = max(0., angle + .75);
  float turn = smoothstep(-.3, .3, angle), clear = 0.;
  if (turn > 0.) clear += turn * behind(shape, stands, sizes, from, p, vec2(cos(one), sin(one)), soft, 700.);
  if (turn < 1.) clear += (1. - turn) * behind(shape, stands, sizes, from, p, vec2(cos(other), sin(other)), soft, 700.);
  return mix(1., clear, smoothstep(2., 45., length(away)));
}
float reaching(vec3 p, int self, vec3 from, float up, float soft) {
  float o = 1.;
${casters.map((i) => `  if (count > ${i} && self != ${i}) o *= past(shape${i}, stand[${i}], size[${i}], p, from, up, soft);`).join('\n')}
  return mix(1., o, shadows);
}
float open(vec3 p, int self) { return reaching(p, self, lamp, lift, 13.); }
`;

const GROUND = `${SHARED}
uniform sampler2D art;
uniform float horizon, daylight;
uniform vec4 disc;
uniform vec3 sun;
// The dark right under a piece: a thin line where it touches the ground, and a soft spot around it.
float touch(sampler2D shape, vec4 stands, vec4 sizes, vec3 p) {
  if (sizes.w > .5) return 1.;
  float back = p.z - stands.y, line = smoothstep(-9., 12., inside(shape, sizes, vec2(p.x - stands.x + stands.z, 0)));
  vec2 o = vec2(p.x - stands.x - sizes.x * .5 + stands.z, back) / vec2(sizes.x * .46, sizes.x * .4);
  return (1. - .78 * line * exp(-back * back / (back > 0. ? 900. : 420.))) * (1. - .45 * exp(-dot(o, o) * 2.2));
}
void main() {
  vec3 day = texture(art, uv).rgb;
  float land = smoothstep(horizon - 6., horizon + 26., px.y);
  vec3 p = vec3(px.x, 0, (ground - px.y) / slant);
  // A shadow takes away some of the moonlight too, so it still shows where the lamp is weak.
  float near = fall(distance(lamp, p)) * land, clear = land > 0. ? open(p, -1) : 1., light = near * clear;
  float shade = (1. - clear) * power * min(1., near * 2.2) * .68;
  // Whatever is painted at the back is far away, so the lamp only grazes it.
  light += (1. - land) * .06 * fall(distance(lamp, vec3(px.x, max(horizon - px.y, 0.), (ground - horizon) / slant)));
  vec3 paint = linear(day);
  float close = 1.;
  if (land > 0.) {
${casters.map((i) => `  if (count > ${i}) close *= touch(shape${i}, stand[${i}], size[${i}], p);`).join('\n')}
    close = mix(1., close, shadows);
  }
  // By day the shadows come from the painted sun. They stay light, and keep some blue of the sky.
  if (daylight > 0. && land > 0. && night < 1.) {
    vec2 under = (p.xz - lamp.xz - vec2(14, -18)) / vec2(42, 50);
    float sunny = reaching(p, -1, sun, 0., 90.) * (1. - .6 * shadows * exp(-dot(under, under) - lamp.y / 90.));
    day *= mix(vec3(1), mix(vec3(.48, .61, .77), vec3(1), sunny), land);
  }
  // The painted sun turns into a moon.
  float m = distance(px, disc.xy) / disc.z;
  vec3 c = faded(paint, mix(max(pale, exp(-m * .35)), 0., land)) * dark * mix(1., close, land) * (1. - shade);
  c += paint * warm * light * power * mix(1., close, .85);
  c += vec3(.55, .72, 1.) * disc.w * (smoothstep(1.03, .97, m) * .7 + .1 * exp(-m * .7));
  color = vec4(mix(day * mix(1., mix(close, 1., .7), land), shown(c), night), 1);
}`;

const PIECE = `${SHARED}
uniform sampler2D art, map;
uniform vec4 box;
uniform float foot, upright, glow, within, relief, level;
uniform int self;
void main() {
  vec4 day = texture(art, uv);
  if (day.a < .004) discard;
  vec3 p = vec3(px.x, upright - px.y, foot), a = linear(day.rgb);
  float light = level;
  if (relief > 0.) {
    vec2 m = (uv * box.zw + ${PAD}.) / (box.zw + ${PAD * 2}.) * .5;
    vec2 slope = vec2(texture(map, m).r, texture(map, m + vec2(.5, 0)).r) * 2. - 1.;
    vec3 to = lamp - p;
    light = mix(level, facing(dot(normalize(vec3(slope, -sqrt(max(.02, 1. - dot(slope, slope))))), to / max(length(to), .001))) * fall(length(to)), relief);
  }
  vec3 c = a * (dark + warm * (light * open(p, self) * power + within) + vec3(1.6, 1.25, .8) * flame(day.rgb) * glow);
  color = vec4(mix(day.rgb, shown(c), night), 1) * day.a;
}`;

const REELS = `${SHARED}
uniform sampler2D art, paint, slopes;
uniform vec4 box;
uniform float foot, upright, glow, relief;
void main() {
  vec3 day = texture(art, uv).rgb, p = vec3(px.x, upright - px.y, foot), to = lamp - p;
  float d = max(length(to), .001);
  to /= d;
  // Symbols float just in front of the reel, so their shadows slide away from the lamp.
  vec2 slide = to.xy / max(-to.z, .25) * 9.;
  slide *= min(1., 26. / max(length(slide), 1.));
  float shade = 0., under = texture(paint, uv - vec2(0, 5) / box.zw).a;
  for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) {
    vec2 near = vec2(x, y) * (1.5 + length(slide) * .16);
    shade += texture(paint, uv + (vec2(slide.x, -slide.y) + near) / box.zw).a / 9.;
  }
  float light = fall(d) * open(p, -1) * power;
  vec3 c = linear(day) * (dark + warm * light * 1.5 * (1. - .9 * shade * shadows));
  day *= 1. - .55 * under * shadows;
  vec4 symbol = texture(paint, uv);
  if (symbol.a > .003) {
    vec3 raw = symbol.rgb / symbol.a;
    float on = light, shine = 0.;
    if (relief > 0.) {
      vec4 s = texture(slopes, uv);
      vec2 slope = s.xy / max(s.a, .01) * 2. - 1.;
      vec3 n = normalize(vec3(slope, -sqrt(max(.03, 1. - dot(slope, slope)))));
      on *= mix(1., facing(dot(n, to)) * 1.7, relief);
      shine = pow(max(dot(n, normalize(to + vec3(0, .1, -1.))), 0.), 24.) * light * relief * .3;
    }
    c = mix(c, linear(raw) * (dark * (1. - .5 * relief) + warm * on + vec3(1.5, 1.15, .7) * flame(raw) * glow) + warm * shine, symbol.a);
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
uniform vec4 view;
uniform float ground, slant, dots, night, reach;
out float bright;
void main() {
  float d = distance(at.xy, vec2(lamp.x, ground - lamp.y - lamp.z * slant)) / (reach * .55);
  bright = night * at.w * (.1 + 1.1 / (1. + d * d));
  gl_PointSize = at.z * dots;
  vec2 seen = (at.xy - view.xy) / view.zw;
  gl_Position = vec4(seen.x * 2. - 1., 1. - seen.y * 2., 0, 1);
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

  return { program, use, fill, texture, target };
}

/**
 * Loads a scene and returns what draws it.
 * @param {HTMLCanvasElement} canvas
 * @param {Scene} scene
 */
export async function light(canvas, scene) {
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false });
  if (!gl) throw new Error('This browser has no WebGL 2.');
  const { program, use, fill, texture, target } = tools(gl);
  const [width, height] = scene.size;
  const view = scene.view ?? [0, 0, width, height];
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
    load(scene.plate, false),
    shaped(scene.lamp.file),
    load(reels.backing, false),
    Promise.all(reels.symbols.map(shaped)),
    Promise.all(scene.pieces.map(async (piece) => {
      const upright = piece.y + piece.h * (piece.base ?? 0.96);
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
    view, reach: scene.reach, lift: scene.lift, ground, slant, pale: scene.pale, warm: scene.warm, dark: scene.night,
    horizon: scene.horizon, disc: scene.disc, sun: scene.sun ?? [0, 0, 0], daylight: scene.sun ? 1 : 0, swing: 0,
    count: pieces.length, filled: [0, 0, -1e4, -1e4],
    stand: pieces.flatMap(({ x, w, z, foot = 0.5, wall: spans }) => [x + foot * w, z, foot * w, spans ? 0.92 : 0.96]),
    size: pieces.flatMap(({ y, w, upright, wall: spans }) => [w, upright - y, spans ? 0.99 : 0.997, spans ? 1 : 0]),
  };
  for (const i of casters) fixed[`shape${i}`] = (pieces[i] ?? pieces[0])?.map ?? plate;

  const [reelsLeft, reelsTop, reelsWidth, reelsHeight] = reels.box;
  const filled = wall ? [reelsLeft + reelsWidth / 2 - wall.x, wall.upright - reelsTop - reelsHeight / 2, reelsWidth / 2, reelsHeight / 2] : fixed.filled ?? [];

  const paint = target(Math.round(reels.box[2] * 1.5), Math.round(reels.box[3] * 1.5));
  const slopes = target(Math.round(reels.box[2]), Math.round(reels.box[3]));
  let turned = '';
  /** Draws the symbols flat, only when they have moved. @param {number[]} spin */
  function turn(spin) {
    if (!gl || turned === spin.join()) return;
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
          use(programs.symbol, { art: symbol.art, map: symbol.map, side: reels.size, sloped: layer === slopes ? 1 : 0, view: [0, 0, boxWidth, boxHeight], swing: 0, box: [x, boxHeight - y - side, side, side] });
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

  /**
   * How much of the lamp one whole piece gets: less with distance, and less with the lamp behind it.
   * @param {Triple} lamp @param {{ x: number, w: number, h: number, z: number }} piece
   */
  function level([x, y, z], piece) {
    // The nearest point in the middle half of the piece stands for all of it.
    const across = x - Math.max(piece.x + piece.w / 4, Math.min(piece.x + piece.w * 3 / 4, x));
    const up = y - Math.max(piece.h / 4, Math.min(piece.h * 3 / 4, y));
    const d = Math.hypot(across, up, z - piece.z) / scene.reach;
    const front = Math.max(0, Math.min(1, (piece.z - z + 70) / 140));
    return (0.3 + 0.7 * front * front * (3 - 2 * front)) / (1 + d * d * (1 + d * 0.35));
  }

  /** @param {Moment} moment */
  function draw({ lamp, night, power, spin, swing, relief, shadows }) {
    if (!gl) return;
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    turn(spin);
    gl.viewport(0, 0, canvas.width, canvas.height);
    const shared = { ...fixed, lamp, night, power, shadows };
    use(programs.ground, { ...shared, filled, art: plate, box: [0, 0, width, height] });
    fill();
    if (wall) {
      use(programs.reels, { ...shared, art: backing, paint: paint.texture, slopes: slopes.texture, box: reels.box, foot: wall.z + 16, upright: wall.upright, glow: reels.glow, relief });
      fill();
    }
    const [x, , z] = lamp;
    const y = ground - lamp[1] - z * slant;
    /** @param {number} radius @param {number} strong @param {number} tight */
    const halo = (radius, strong, tight) => {
      gl.blendFunc(gl.ONE, gl.ONE);
      use(programs.halo, { view, swing: 0, warm: scene.warm, box: [x - radius, y - radius, radius * 2, radius * 2], strong: strong * night * power, tight });
      fill();
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    };
    const hang = () => {
      const { w, h, flame, within = 0 } = scene.lamp;
      halo(330, 0.13, 2.6);
      use(programs.piece, { ...shared, ...lantern, box: [x - w / 2, y - h * flame, w, h], swing, foot: z, upright: ground - z * slant, glow: 1.5 * power, within: within * power, relief: 0, level: 0.12, self: -1, count: 0 });
      fill();
      halo(95, 0.4, 2.2);
    };
    let hung = false;
    for (const piece of farFirst) {
      if (!hung && piece.z < z) { hang(); hung = true; }
      const { art, map, w, h, upright, glow = 0 } = piece;
      use(programs.piece, { ...shared, art, map, box: [piece.x, piece.y, w, h], foot: piece.z, upright, glow, within: 0, relief: piece.relief ?? 0, level: level(lamp, piece), self: pieces.indexOf(piece) });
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
      use(programs.flake, { ...shared, dots: canvas.width / view[2] });
      gl.drawArrays(gl.POINTS, 0, snow.length);
    }
  }
  return { draw, drift };
}
