import {
  particleLimit,
  peakStreamParticles,
  streamParticleWindowMs,
  type LiveEffect,
  type ParticleRecipe,
  type Place,
} from "@slotbench/motion";

export const PARTICLE_LIMIT = particleLimit;

export type ReadyEffectKind =
  "coins" | "sparkle" | "burst" | "embers" | "sheen" | "glow";

export interface ReadyEffectMeta {
  readonly kind: ReadyEffectKind;
  readonly label: string;
  readonly description: string;
  readonly baseName: string;
}

export const READY_EFFECTS: readonly ReadyEffectMeta[] = [
  {
    kind: "coins",
    label: "Coins",
    description: "They fall and turn. From anywhere you choose",
    baseName: "coins",
  },
  {
    kind: "sparkle",
    label: "Sparkle",
    description: "A short twinkle where the game picks",
    baseName: "sparkle",
  },
  {
    kind: "burst",
    label: "Burst",
    description: "Lights fly out, spread and fade",
    baseName: "burst",
  },
  {
    kind: "embers",
    label: "Embers",
    description: "Small lights that rise and fade",
    baseName: "embers",
  },
  {
    kind: "sheen",
    label: "Sheen",
    description: "A band of light that sweeps across a picture",
    baseName: "sheen",
  },
  {
    kind: "glow",
    label: "Glow",
    description: "Light around a picture",
    baseName: "glow",
  },
];

/**
 * Standard values for translating between stored LiveEffect recipes and editor controls.
 *
 * - FALL_LIFE_MS (1700 ms): Standard middle lifetime for falling particles at 100% Fall speed.
 * - RISE_LIFE_MS (4000 ms): Standard middle lifetime for rising particles at 100% Rise speed.
 * - BURST_LIFE_MS (700 ms): Standard middle lifetime for burst particles at 100% speed.
 * - SPREAD_SCREEN_PX (1000 px): Standard horizontal emission width on the whole screen at 100% Width.
 * - SPREAD_LOCAL_PX (120 px): Standard emission width on an element or reel cell at 100% Width.
 * - SPIN_RAD_PER_SEC (6 rad/s): Standard angular speed magnitude at 100% Spin.
 * - SIZE_COIN_PX (48 px): Standard peak particle size for coins, frames, and pictures at 100% Size.
 * - SIZE_SPARKLE_PX (24 px): Standard peak particle size for stars at 100% Size.
 * - SIZE_EMBER_PX (10 px): Standard peak particle size for circles at 100% Size.
 * - DEFAULT_LASTS_MS (3000 ms): Fallback length when turning "Keeps going" off without a prior length.
 * - MIN_STREAM_EMIT_MS (100 ms): Minimum emission window before pieces finish fading out at clip end.
 */
export const EFFECT_STANDARDS = {
  FALL_LIFE_MS: 1700,
  RISE_LIFE_MS: 4000,
  BURST_LIFE_MS: 700,
  SPREAD_SCREEN_PX: 1280,
  SPREAD_SCREEN_HEIGHT_PX: 720,
  SPREAD_LOCAL_PX: 120,
  SPIN_RAD_PER_SEC: 6,
  SIZE_COIN_PX: 48,
  SIZE_SPARKLE_PX: 24,
  SIZE_EMBER_PX: 10,
  DEFAULT_LASTS_MS: 3000,
  MIN_STREAM_EMIT_MS: 100,
} as const;

export const EFFECT_COLORS: readonly {
  readonly hex: string;
  readonly value: number;
  readonly name: string;
}[] = [
  { hex: "#fff4e6", value: 0xfff4e6, name: "Cream" },
  { hex: "#ffc53a", value: 0xffc53a, name: "Gold" },
  { hex: "#ff8a2b", value: 0xff8a2b, name: "Orange" },
  { hex: "#ff6f9f", value: 0xff6f9f, name: "Rose" },
  { hex: "#a594ff", value: 0xa594ff, name: "Violet" },
  { hex: "#7fdcf0", value: 0x7fdcf0, name: "Ice" },
];

export function formatHexColor(color: number): string {
  return `#${Math.max(0, Math.min(0xffffff, Math.round(color)))
    .toString(16)
    .padStart(6, "0")}`;
}

export function parseHexColor(hex: string): number | undefined {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  return match?.[1] ? Number.parseInt(match[1], 16) : undefined;
}

export function colorName(color: number): string {
  const hex = formatHexColor(color);
  const preset = EFFECT_COLORS.find((c) => c.hex === hex);
  return preset ? preset.name : hex;
}

function rgbOf(color: number): [number, number, number] {
  return [(color >> 16) & 255, (color >> 8) & 255, color & 255];
}

function packRgb(r: number, g: number, b: number): number {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return (clamp(r) << 16) | (clamp(g) << 8) | clamp(b);
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return [h / 6, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s === 0) {
    const v = Math.round(l * 255);
    return [v, v, v];
  }
  const hue2rgb = (p: number, q: number, t: number) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [
    Math.round(hue2rgb(p, q, h + 1 / 3) * 255),
    Math.round(hue2rgb(p, q, h) * 255),
    Math.round(hue2rgb(p, q, h - 1 / 3) * 255),
  ];
}

/**
 * Strength score for choosing a ramp's representative color.
 * Chroma dominates; darker tones break equal-chroma ties so pure black beats light gray.
 */
function colorStrength(color: number): number {
  const [r, g, b] = rgbOf(color);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const chroma = (max - min) / 255;
  const lightness = (max + min) / 510;
  return chroma * 4 + (1 - lightness);
}

function strongestColorIndex(
  ramp: readonly (readonly [number, number])[],
): number {
  let bestIdx = 0;
  let bestScore = -1;
  for (let i = 0; i < ramp.length; i += 1) {
    const stop = ramp[i];
    if (!stop) continue;
    const score = colorStrength(stop[1]);
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/** Returns the strongest color in a ramp (highest chroma, breaking ties toward darker). */
export function strongestColorFromRamp(
  ramp: readonly (readonly [number, number])[],
): number {
  const idx = strongestColorIndex(ramp);
  return ramp[idx]?.[1] ?? 0xffc53a;
}

/**
 * Shifts every stop in a color ramp so its strongest stop becomes `targetColor`
 * while preserving lighter/darker ordering and guaranteeing `targetColor` stays
 * the strongest stop of the resulting ramp.
 */
export function shiftColorRamp(
  ramp: readonly (readonly [number, number])[],
  targetColor: number,
): [number, number][] {
  if (ramp.length <= 1) return [[ramp[0]?.[0] ?? 0, targetColor]];
  const baseIdx = strongestColorIndex(ramp);
  const baseColor = ramp[baseIdx]?.[1] ?? targetColor;
  const [br, bg, bb] = rgbOf(baseColor);
  const [tr, tg, tb] = rgbOf(targetColor);
  const [bh, bs, bl] = rgbToHsl(br, bg, bb);
  const [th, ts, tl] = rgbToHsl(tr, tg, tb);
  const targetScore = colorStrength(targetColor);

  return ramp.map(([at, c], idx) => {
    if (idx === baseIdx || c === baseColor) return [at, targetColor];
    const [r, g, b] = rgbOf(c);
    const [h, s, l] = rgbToHsl(r, g, b);
    const nh = (h + (th - bh) + 1) % 1;
    let ns = bs > 0.001 ? Math.min(1, s * (ts / bs)) : ts;
    let nl = tl;
    if (bl > 0.001 && l < bl) {
      nl = l * (tl / bl);
    } else if (bl < 0.999 && l > bl) {
      nl = tl + (l - bl) * ((1 - tl) / (1 - bl));
    }
    nl = Math.max(0, Math.min(1, nl));
    let candidate = packRgb(...hslToRgb(nh, ns, nl));

    // Guarantee targetColor stays strictly stronger than every other stop so reading back always returns targetColor.
    if (colorStrength(candidate) >= targetScore - 1e-6) {
      if (targetScore <= 1e-6) {
        candidate = targetColor;
      } else {
        // First reduce saturation while keeping relative lightness intact.
        for (
          let step = 0;
          step < 12 && colorStrength(candidate) >= targetScore - 1e-4;
          step += 1
        ) {
          ns *= 0.6;
          if (step >= 6) {
            nl = nl + (tl - nl) * 0.45;
          }
          candidate = packRgb(
            ...hslToRgb(nh, ns, Math.max(0, Math.min(1, nl))),
          );
        }
        if (colorStrength(candidate) >= targetScore - 1e-6) {
          // Move toward white slightly if lighter, or blend toward targetColor while staying weaker.
          const [cr, cg, cb] = rgbOf(candidate);
          for (let alpha = 0.25; alpha <= 1; alpha += 0.25) {
            const blend = packRgb(
              cr + (tr - cr) * alpha,
              cg + (tg - cg) * alpha,
              cb + (tb - cb) * alpha,
            );
            if (colorStrength(blend) < targetScore - 1e-6 || alpha === 1) {
              candidate = blend;
              break;
            }
          }
        }
      }
    }
    return [at, candidate];
  });
}

export function freeEffectName(
  existingNames: readonly string[],
  baseName: string,
): string {
  const taken = new Set(existingNames.map((n) => n.trim().toLowerCase()));
  if (!taken.has(baseName.toLowerCase())) return baseName;
  for (let i = 2; ; i += 1) {
    const candidate = `${baseName} ${i.toString()}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

function clonePlace(place: Place): Place {
  switch (place.kind) {
    case "screen":
      return { kind: "screen" };
    case "game":
      return { kind: "game" };
    case "element":
      return { kind: "element", id: place.id };
    case "reel":
      return { kind: "reel", column: place.column, row: place.row };
  }
}

function cloneRecipe(recipe: LiveEffect["recipe"]): LiveEffect["recipe"] {
  if (recipe.kind === "sheen") return { ...recipe };
  if (recipe.kind === "glow") return { ...recipe };
  return {
    ...recipe,
    emission: { ...recipe.emission },
    life: [recipe.life[0], recipe.life[1]],
    speed: [recipe.speed[0], recipe.speed[1]],
    angle: [recipe.angle[0], recipe.angle[1]],
    spin: [recipe.spin[0], recipe.spin[1]],
    ...(recipe.spread !== undefined
      ? { spread: [recipe.spread[0], recipe.spread[1]] as [number, number] }
      : {}),
    size: recipe.size.map(([t, v]): [number, number] => [t, v]),
    opacity: recipe.opacity.map(([t, v]): [number, number] => [t, v]),
    color: recipe.color.map(([t, v]): [number, number] => [t, v]),
    sprite: { ...recipe.sprite },
  };
}

function cloneEffect(clip: LiveEffect): LiveEffect {
  return {
    kind: "effect",
    id: clip.id,
    name: clip.name,
    place: clonePlace(clip.place),
    length: clip.length,
    recipe: cloneRecipe(clip.recipe),
  };
}

const BURST_RECIPE: ParticleRecipe = {
  kind: "particles",
  emission: { kind: "burst", count: 54, duration: 150 },
  life: [280, 1300],
  speed: [40, 1250],
  angle: [0, Math.PI * 2],
  drag: 4.4,
  gravity: 60,
  spin: [-1.5, 1.5],
  spread: [14, 14],
  size: [
    [0, 2],
    [0.12, 13],
    [0.35, 7],
    [0.7, 4],
    [1, 0],
  ],
  opacity: [
    [0, 0],
    [0.08, 1],
    [0.5, 0.9],
    [1, 0],
  ],
  color: [
    [0, 0xfff4e6],
    [0.22, 0xffc53a],
  ],
  sprite: { kind: "shape", shape: "circle" },
};

export function createReadyEffect(
  kind: ReadyEffectKind,
  id: string,
  name: string,
  landscapeSize?: { readonly width: number; readonly height: number },
): LiveEffect {
  const screenW =
    landscapeSize && landscapeSize.width > 0
      ? landscapeSize.width
      : EFFECT_STANDARDS.SPREAD_SCREEN_PX;
  const screenH =
    landscapeSize && landscapeSize.height > 0
      ? landscapeSize.height
      : EFFECT_STANDARDS.SPREAD_SCREEN_HEIGHT_PX;
  const screenSpreadW = Math.round(screenW * 0.9);
  switch (kind) {
    case "coins":
      return {
        kind: "effect",
        id,
        name,
        place: { kind: "screen" },
        length: 3600,
        recipe: {
          kind: "particles",
          emission: { kind: "stream", rate: 34, duration: 1600 },
          life: [1400, 2000],
          speed: [60, 140],
          angle: [Math.PI / 2 - 0.36, Math.PI / 2 + 0.36],
          drag: 0.25,
          gravity: 260,
          spin: [-6, 6],
          spread: [screenSpreadW, screenH],
          size: [
            [0, 28],
            [0.15, 48],
            [1, 44],
          ],
          opacity: [
            [0, 1],
            [0.85, 1],
            [1, 0],
          ],
          color: [[0, 0xffc53a]],
          sprite: { kind: "shape", shape: "coin" },
        },
      };
    case "sparkle":
      return {
        kind: "effect",
        id,
        name,
        place: { kind: "game" },
        length: 1000,
        recipe: {
          kind: "particles",
          emission: { kind: "burst", count: 22, duration: 300 },
          life: [700, 700],
          speed: [40, 110],
          angle: [0, Math.PI * 2],
          drag: 1.4,
          gravity: 0,
          spin: [-1.5, 1.5],
          spread: [72, 72],
          size: [
            [0, 6],
            [0.35, 24],
            [1, 0],
          ],
          opacity: [
            [0, 0],
            [0.25, 1],
            [1, 0],
          ],
          color: [
            [0, 0xfff4e6],
            [1, 0xffc53a],
          ],
          sprite: { kind: "shape", shape: "star" },
        },
      };
    case "burst":
      return {
        kind: "effect",
        id,
        name,
        place: { kind: "game" },
        length: minLastsMsForRecipe(BURST_RECIPE),
        recipe: cloneRecipe(BURST_RECIPE),
      };
    case "embers":
      return {
        kind: "effect",
        id,
        name,
        place: { kind: "screen" },
        length: null,
        recipe: {
          kind: "particles",
          emission: { kind: "stream", rate: 26 },
          life: [3600, 4400],
          speed: [50, 110],
          angle: [-Math.PI / 2 - 0.27, -Math.PI / 2 + 0.27],
          drag: 0.2,
          gravity: -35,
          spin: [0, 0],
          spread: [screenSpreadW, screenH],
          size: [
            [0, 6],
            [0.2, 10],
            [1, 2],
          ],
          opacity: [
            [0, 0],
            [0.15, 0.9],
            [0.8, 0.7],
            [1, 0],
          ],
          color: [
            [0, 0xff8a2b],
            [1, 0xffb469],
          ],
          sprite: { kind: "shape", shape: "circle" },
        },
      };
    case "sheen":
      return {
        kind: "effect",
        id,
        name,
        place: { kind: "screen" },
        length: null,
        recipe: {
          kind: "sheen",
          angle: (20 * Math.PI) / 180,
          width: 0.12,
          color: 0xfff4e6,
          opacity: 0.6,
          period: 2500,
        },
      };
    case "glow":
      return {
        kind: "effect",
        id,
        name,
        place: { kind: "screen" },
        length: null,
        recipe: {
          kind: "glow",
          color: 0xffc53a,
          opacity: 0.55,
          radius: 60,
        },
      };
  }
}

/**
 * Determines whether particles rise or fall from the vertical displacement of a
 * middle-life particle at the end of its life. This displacement is invariant
 * under speed scaling (life/f, speed*f, drag*f, gravity*f^2).
 */
export function isRisingParticles(recipe: ParticleRecipe): boolean {
  const midLife = (recipe.life[0] + recipe.life[1]) / 2;
  const seconds = midLife / 1000;
  const friction = recipe.drag * seconds;
  const travel =
    friction < 1e-5
      ? seconds * (1 - friction / 2)
      : -Math.expm1(-friction) / recipe.drag;
  const fall =
    friction < 1e-5
      ? seconds ** 2 * (0.5 - friction / 6)
      : (seconds - travel) / recipe.drag;
  const midSpeed = (recipe.speed[0] + recipe.speed[1]) / 2;
  const midAngle = (recipe.angle[0] + recipe.angle[1]) / 2;
  const endY = midSpeed * Math.sin(midAngle) * travel + recipe.gravity * fall;
  return endY < 0;
}

export function standardLifeForParticles(recipe: ParticleRecipe): number {
  if (recipe.emission.kind === "burst") {
    return EFFECT_STANDARDS.BURST_LIFE_MS;
  }
  return isRisingParticles(recipe)
    ? EFFECT_STANDARDS.RISE_LIFE_MS
    : EFFECT_STANDARDS.FALL_LIFE_MS;
}

export function standardSizeForSprite(
  sprite: ParticleRecipe["sprite"],
): number {
  if (sprite.kind === "shape") {
    if (sprite.shape === "star") return EFFECT_STANDARDS.SIZE_SPARKLE_PX;
    if (sprite.shape === "circle") return EFFECT_STANDARDS.SIZE_EMBER_PX;
  }
  return EFFECT_STANDARDS.SIZE_COIN_PX;
}

export function standardSpreadForPlace(
  place: Place,
  screenWidth: number = EFFECT_STANDARDS.SPREAD_SCREEN_PX,
): number {
  return place.kind === "screen"
    ? screenWidth > 0
      ? screenWidth
      : EFFECT_STANDARDS.SPREAD_SCREEN_PX
    : EFFECT_STANDARDS.SPREAD_LOCAL_PX;
}

function measuredSpreadWidth(
  spread: readonly [number, number] | undefined,
): number {
  if (!spread) return 0;
  return spread[0] > 0 ? spread[0] : spread[1];
}

/** Distance due to launch velocity, per unit of speed, at the longest lifetime. */
function particleTravelTime(recipe: ParticleRecipe): number {
  const seconds = recipe.life[1] / 1000;
  return recipe.drag === 0
    ? seconds
    : -Math.expm1(-recipe.drag * seconds) / recipe.drag;
}

const BURST_TRAVEL_TIME = particleTravelTime(BURST_RECIPE);
const BURST_TRAVEL = BURST_RECIPE.speed[1] * BURST_TRAVEL_TIME;

function usesTravelSpread(recipe: ParticleRecipe): boolean {
  if (recipe.emission.kind !== "burst") return false;
  const [slow, fast] = recipe.speed;
  const originWidth = Math.max(...(recipe.spread ?? [0, 0]));
  // A broad speed range distinguishes expanding bursts from twinkles even
  // after their starting area has been narrowed with the existing control.
  const broadSpeedRange =
    fast * BURST_RECIPE.speed[0] >= (slow * BURST_RECIPE.speed[1]) / 2;
  const spreadsInAllDirections = recipe.angle[1] - recipe.angle[0] >= 6.2;
  // Compare the origin with the preset's fixed travel so scaling velocity
  // does not switch the control to editing the starting area.
  return (
    slow > 0 &&
    fast > 0 &&
    broadSpeedRange &&
    spreadsInAllDirections &&
    originWidth <= BURST_TRAVEL / 10
  );
}

/**
 * Maximum stream rate that stays within the 400-piece limit using the player's
 * exact peak formula `rate * min(life[1], emission.duration ?? Infinity) / 1000`.
 */
export function maxStreamRateForRecipe(recipe: ParticleRecipe): number {
  if (recipe.emission.kind !== "stream") return PARTICLE_LIMIT;
  const windowMs = streamParticleWindowMs(
    recipe.life[1],
    recipe.emission.duration,
  );
  if (windowMs <= 0) return 80;
  const exact = (PARTICLE_LIMIT * 1000) / windowMs;
  return exact >= 1 ? Math.floor(exact) : exact;
}

function clampRateToLimit(
  requestedRate: number,
  maxLifeMs: number,
  emissionDurationMs?: number,
): number {
  if (
    peakStreamParticles(requestedRate, maxLifeMs, emissionDurationMs) <=
    PARTICLE_LIMIT
  ) {
    return requestedRate;
  }
  const windowMs = streamParticleWindowMs(maxLifeMs, emissionDurationMs);
  if (windowMs <= 0) return requestedRate;
  const exactMax = (PARTICLE_LIMIT * 1000) / windowMs;
  let capped = exactMax >= 1 ? Math.floor(exactMax) : exactMax;
  while (
    capped > 0 &&
    peakStreamParticles(capped, maxLifeMs, emissionDurationMs) > PARTICLE_LIMIT
  ) {
    capped = capped >= 2 ? capped - 1 : capped * (1 - 1e-12);
  }
  return Math.max(Number.MIN_VALUE, capped);
}

/** Minimum finite clip length so every piece finishes its life and fades out before the end. */
export function minLastsMsForRecipe(recipe: LiveEffect["recipe"]): number {
  if (recipe.kind === "sheen" || recipe.kind === "glow") return 400;
  if (recipe.emission.kind === "burst") {
    return Math.ceil((recipe.emission.duration ?? 0) + recipe.life[1]);
  }
  return Math.ceil(recipe.life[1]) + EFFECT_STANDARDS.MIN_STREAM_EMIT_MS;
}

function hasIndependentStreamDuration(clip: LiveEffect): boolean {
  if (
    clip.recipe.kind !== "particles" ||
    clip.recipe.emission.kind !== "stream"
  ) {
    return false;
  }
  const dur = clip.recipe.emission.duration;
  if (clip.length === null) {
    return dur !== undefined;
  }
  if (dur === undefined) return true;
  return Math.abs(dur - (clip.length - clip.recipe.life[1])) > 2;
}

function hasUnscalableSpin(recipe: ParticleRecipe): boolean {
  return Math.abs(recipe.spin[0] + recipe.spin[1]) > 1e-4;
}

function hasUnscalableDirection(
  recipe: ParticleRecipe,
  place: Place,
  screenWidth: number = EFFECT_STANDARDS.SPREAD_SCREEN_PX,
): boolean {
  if (place.kind === "screen") return false;
  const span = recipe.angle[1] - recipe.angle[0];
  if (span <= 1e-4 || span >= 6.2) return false;
  const cur = measuredSpreadWidth(recipe.spread);
  if (cur <= 0) return true;
  const stdSpread = standardSpreadForPlace(place, screenWidth);
  const maxTarget = 1.2 * stdSpread;
  return (span / 2) * (maxTarget / cur) > Math.PI + 1e-6;
}

export function effectUsesAppearsAt(clip: LiveEffect): boolean {
  if (clip.recipe.kind === "sheen" || clip.recipe.kind === "glow") return true;
  if (clip.recipe.emission.kind === "burst") return true;
  return isRisingParticles(clip.recipe);
}

export interface ParticleControls {
  readonly kind: "particles";
  readonly emissionKind: "stream" | "burst";
  readonly rising: boolean;
  readonly amount: number;
  readonly amountMax: number;
  readonly atLimit: boolean;
  readonly speedPct: number;
  readonly widthPct: number;
  readonly spinPct: number;
  readonly sizePct: number;
  readonly color: number;
  readonly keepsGoing: boolean;
  readonly lastsSec: number;
  readonly minLastsSec: number;
  readonly disabled: Readonly<Partial<Record<string, string>>>;
}

export interface SheenControls {
  readonly kind: "sheen";
  readonly angleDeg: number;
  readonly widthPct: number;
  readonly strengthPct: number;
  readonly everySec: number;
  readonly color: number;
  readonly keepsGoing: boolean;
  readonly lastsSec: number;
  readonly minLastsSec: number;
  readonly disabled: Readonly<Partial<Record<string, string>>>;
}

export interface GlowControls {
  readonly kind: "glow";
  readonly reachPx: number;
  readonly strengthPct: number;
  readonly color: number;
  readonly keepsGoing: boolean;
  readonly lastsSec: number;
  readonly minLastsSec: number;
  readonly disabled: Readonly<Partial<Record<string, string>>>;
}

export type EffectControls = ParticleControls | SheenControls | GlowControls;

export interface EffectBase {
  readonly clip: LiveEffect;
  readonly controls: EffectControls;
  readonly screenWidth: number;
}

export function createEffectBase(
  clip: LiveEffect,
  screenWidth: number = EFFECT_STANDARDS.SPREAD_SCREEN_PX,
): EffectBase {
  const cloned = cloneEffect(clip);
  const resolvedWidth =
    screenWidth > 0 ? screenWidth : EFFECT_STANDARDS.SPREAD_SCREEN_PX;
  return {
    clip: cloned,
    controls: readEffectControls(cloned, resolvedWidth),
    screenWidth: resolvedWidth,
  };
}

export function readEffectControls(
  clip: LiveEffect,
  screenWidth: number = EFFECT_STANDARDS.SPREAD_SCREEN_PX,
): EffectControls {
  const keepsGoing = clip.length === null;
  const minLastsMs = minLastsMsForRecipe(clip.recipe);
  const minLastsSec = Number((Math.ceil(minLastsMs / 100) / 10).toFixed(1));
  const travelSpread =
    clip.recipe.kind === "particles" && usesTravelSpread(clip.recipe);
  const lastsSec =
    clip.length !== null
      ? travelSpread
        ? Math.round(clip.length / 100) / 10
        : Number((clip.length / 1000).toFixed(1))
      : Number(
          (
            Math.max(EFFECT_STANDARDS.DEFAULT_LASTS_MS, minLastsMs) / 1000
          ).toFixed(1),
        );

  if (clip.recipe.kind === "sheen") {
    const disabled: Record<string, string> = {};
    const angleDeg = Math.round((clip.recipe.angle * 180) / Math.PI);
    const widthPct = Math.round(clip.recipe.width * 100);
    const strengthPct = Math.round(clip.recipe.opacity * 100);
    const everySec = Number((clip.recipe.period / 1000).toFixed(1));
    if (angleDeg < -60 || angleDeg > 60) {
      disabled.angle = `Stored angle (${angleDeg.toString()}°) is outside -60° to 60°.`;
    }
    if (widthPct < 2 || widthPct > 50) {
      disabled.width = `Stored width (${widthPct.toString()}%) is outside 2% to 50%.`;
    }
    if (everySec < 0.5 || everySec > 8) {
      disabled.every = `Stored repeat (${everySec.toString()} s) is outside 0.5 to 8 s.`;
    }
    if (!keepsGoing && (lastsSec < 0.4 || lastsSec > 8)) {
      disabled.lasts = `Stored length (${lastsSec.toString()} s) is outside 0.4 to 8 s.`;
    }
    return {
      kind: "sheen",
      angleDeg,
      widthPct,
      strengthPct,
      everySec,
      color: clip.recipe.color,
      keepsGoing,
      lastsSec,
      minLastsSec,
      disabled,
    };
  }

  if (clip.recipe.kind === "glow") {
    const disabled: Record<string, string> = {};
    const reachPx = Math.round(clip.recipe.radius);
    const strengthPct = Math.round(clip.recipe.opacity * 100);
    if (reachPx < 5 || reachPx > 200) {
      disabled.reach = `Stored reach (${reachPx.toString()} px) is outside 5 to 200 px.`;
    }
    if (!keepsGoing && (lastsSec < 0.4 || lastsSec > 8)) {
      disabled.lasts = `Stored length (${lastsSec.toString()} s) is outside 0.4 to 8 s.`;
    }
    return {
      kind: "glow",
      reachPx,
      strengthPct,
      color: clip.recipe.color,
      keepsGoing,
      lastsSec,
      minLastsSec,
      disabled,
    };
  }

  const recipe = clip.recipe;
  const disabled: Record<string, string> = {};
  const rising = isRisingParticles(recipe);
  const stdLife = standardLifeForParticles(recipe);
  const midLife = (recipe.life[0] + recipe.life[1]) / 2;
  const speedPct = Math.round((stdLife / midLife) * 100);
  const stdSpread = standardSpreadForPlace(clip.place, screenWidth);
  const curSpread = measuredSpreadWidth(recipe.spread);
  const widthPct = travelSpread
    ? Math.round(
        ((recipe.speed[1] * particleTravelTime(recipe)) / BURST_TRAVEL) * 100,
      )
    : Math.round(Number(((curSpread / stdSpread) * 100).toFixed(6)));
  const curSpin = Math.max(Math.abs(recipe.spin[0]), Math.abs(recipe.spin[1]));
  const spinPct = Math.round(
    (curSpin / EFFECT_STANDARDS.SPIN_RAD_PER_SEC) * 100,
  );
  const stdSize = standardSizeForSprite(recipe.sprite);
  const curSize = Math.max(...recipe.size.map(([, v]) => v));
  const sizePct = Math.round(Number(((curSize / stdSize) * 100).toFixed(6)));

  const amount =
    recipe.emission.kind === "stream"
      ? Math.round(recipe.emission.rate)
      : recipe.emission.count;
  const sliderMax = recipe.emission.kind === "stream" ? 80 : 60;
  const capMax =
    recipe.emission.kind === "stream"
      ? maxStreamRateForRecipe(recipe)
      : PARTICLE_LIMIT;
  const amountMax = Math.min(sliderMax, capMax);
  const atLimit =
    recipe.emission.kind === "stream" &&
    capMax <= sliderMax &&
    recipe.emission.rate >= amountMax - 1e-6;

  if (amount > sliderMax) {
    disabled.amount = `Stored amount (${amount.toString()}) is above ${sliderMax.toString()}.`;
  } else if (recipe.emission.kind === "stream" && capMax < 5) {
    disabled.amount = "Long lifetime limits the rate below 5 a sec.";
  }
  if (speedPct < 40 || speedPct > 200) {
    disabled.speed = `Stored speed (${speedPct.toString()}%) is outside 40% to 200%.`;
  }
  if (widthPct > 120) {
    disabled.width = `Stored width (${widthPct.toString()}%) is above 120%.`;
  } else if (
    !travelSpread &&
    hasUnscalableDirection(recipe, clip.place, screenWidth)
  ) {
    disabled.width =
      "This direction range cannot scale evenly with Width without losing it.";
  }
  if (spinPct > 200) {
    disabled.spin = `Stored spin (${spinPct.toString()}%) is above 200%.`;
  } else if (hasUnscalableSpin(recipe)) {
    disabled.spin =
      "Stored spin is asymmetric, so Spin cannot scale it evenly without losing its direction.";
  }
  if (sizePct < 40 || sizePct > 200) {
    disabled.size = `Stored size (${sizePct.toString()}%) is outside 40% to 200%.`;
  }
  if (hasIndependentStreamDuration(clip)) {
    disabled.keepsGoing =
      "This stream stops on its own schedule, so Keeps going cannot be changed without losing it.";
    disabled.lasts =
      "This stream stops on its own schedule, so Lasts cannot be changed without losing it.";
  } else if (!keepsGoing && lastsSec > Math.max(8, minLastsSec)) {
    disabled.lasts = `Stored length (${lastsSec.toString()} s) is above ${Math.max(8, minLastsSec).toString()} s.`;
  }

  return {
    kind: "particles",
    emissionKind: recipe.emission.kind,
    rising,
    amount,
    amountMax,
    atLimit,
    speedPct,
    widthPct,
    spinPct,
    sizePct,
    color: strongestColorFromRamp(recipe.color),
    keepsGoing,
    lastsSec,
    minLastsSec,
    disabled,
  };
}

export type EffectControlChange =
  | { readonly kind: "amount"; readonly value: number }
  | { readonly kind: "speed"; readonly value: number }
  | { readonly kind: "width"; readonly value: number }
  | { readonly kind: "spin"; readonly value: number }
  | { readonly kind: "size"; readonly value: number }
  | { readonly kind: "color"; readonly color: number }
  | {
      readonly kind: "keeps-going";
      readonly value: boolean;
      readonly restoreLengthMs?: number;
    }
  | { readonly kind: "lasts"; readonly seconds: number }
  | { readonly kind: "angle"; readonly degrees: number }
  | { readonly kind: "sheen-width"; readonly percent: number }
  | { readonly kind: "strength"; readonly percent: number }
  | { readonly kind: "every"; readonly seconds: number }
  | { readonly kind: "reach"; readonly px: number }
  | { readonly kind: "sprite"; readonly sprite: ParticleRecipe["sprite"] };

export interface EffectControlValues {
  readonly amount?: number;
  readonly speedPct?: number;
  readonly widthPct?: number;
  readonly spinPct?: number;
  readonly sizePct?: number;
  readonly color?: number;
  readonly keepsGoing?: boolean;
  readonly lastsMs?: number;
  readonly angleDeg?: number;
  readonly sheenWidthPct?: number;
  readonly strengthPct?: number;
  readonly everySec?: number;
  readonly reachPx?: number;
  readonly sprite?: ParticleRecipe["sprite"];
}

/**
 * Recomputes a clip when its place changes, preserving the shown Width percentage
 * against the new place's standard spread. Never mutates `clip`.
 */
export function changeEffectPlace(
  clip: LiveEffect,
  nextPlace: Place,
  screenWidth: number = EFFECT_STANDARDS.SPREAD_SCREEN_PX,
): LiveEffect {
  const cloned = cloneEffect(clip);
  const place = clonePlace(nextPlace);
  if (cloned.recipe.kind !== "particles" || usesTravelSpread(cloned.recipe)) {
    return { ...cloned, place };
  }
  const oldStd = standardSpreadForPlace(cloned.place, screenWidth);
  const newStd = standardSpreadForPlace(place, screenWidth);
  if (oldStd === newStd || !cloned.recipe.spread) {
    return { ...cloned, place };
  }
  const ratio = newStd / oldStd;
  const clean = (v: number) => Math.round(v * 1e4) / 1e4;
  return {
    ...cloned,
    place,
    recipe: {
      ...cloned.recipe,
      spread: [
        clean(cloned.recipe.spread[0] * ratio),
        clean(cloned.recipe.spread[1] * ratio),
      ],
    },
  };
}

/**
 * Recomputes a particle clip when its picture/shape changes, preserving the shown
 * Size percentage against the new sprite's standard size. Never mutates `clip`.
 */
export function changeEffectSprite(
  clip: LiveEffect,
  nextSprite: ParticleRecipe["sprite"],
): LiveEffect {
  const cloned = cloneEffect(clip);
  if (cloned.recipe.kind !== "particles") return cloned;
  const oldStd = standardSizeForSprite(cloned.recipe.sprite);
  const newStd = standardSizeForSprite(nextSprite);
  const ratio = oldStd > 0 ? newStd / oldStd : 1;
  return {
    ...cloned,
    recipe: {
      ...cloned.recipe,
      sprite: { ...nextSprite },
      size: cloned.recipe.size.map(([t, v]): [number, number] => [
        t,
        v * ratio,
      ]),
    },
  };
}

/**
 * Works out the entire effect clip cleanly from an immutable `base` and the current
 * set of modified control values. Returning any value back to its base value gives
 * the exact base field back with zero cumulative drift. Never mutates `base`.
 */
export function buildEffectFromBase(
  base: EffectBase,
  values: EffectControlValues,
): LiveEffect {
  const baseClip = base.clip;
  const baseCtl = base.controls;

  if (baseClip.recipe.kind === "sheen" && baseCtl.kind === "sheen") {
    const angleChanged =
      values.angleDeg !== undefined && values.angleDeg !== baseCtl.angleDeg;
    const widthChanged =
      values.sheenWidthPct !== undefined &&
      values.sheenWidthPct !== baseCtl.widthPct;
    const strengthChanged =
      values.strengthPct !== undefined &&
      values.strengthPct !== baseCtl.strengthPct;
    const everyChanged =
      values.everySec !== undefined && values.everySec !== baseCtl.everySec;
    const colorChanged =
      values.color !== undefined && values.color !== baseCtl.color;
    const keepsGoingChanged =
      values.keepsGoing !== undefined &&
      values.keepsGoing !== baseCtl.keepsGoing;
    const lastsChanged =
      values.lastsMs !== undefined &&
      (keepsGoingChanged || values.lastsMs !== baseClip.length);
    if (
      !angleChanged &&
      !widthChanged &&
      !strengthChanged &&
      !everyChanged &&
      !colorChanged &&
      !keepsGoingChanged &&
      !lastsChanged
    ) {
      return cloneEffect(baseClip);
    }
    const angle = angleChanged
      ? ((values.angleDeg ?? baseCtl.angleDeg) * Math.PI) / 180
      : baseClip.recipe.angle;
    const width = widthChanged
      ? Math.max(
          0.01,
          Math.min(1, (values.sheenWidthPct ?? baseCtl.widthPct) / 100),
        )
      : baseClip.recipe.width;
    const opacity = strengthChanged
      ? Math.max(
          0,
          Math.min(1, (values.strengthPct ?? baseCtl.strengthPct) / 100),
        )
      : baseClip.recipe.opacity;
    const period = everyChanged
      ? Math.max(100, Math.round((values.everySec ?? baseCtl.everySec) * 1000))
      : baseClip.recipe.period;
    const color = colorChanged
      ? (values.color ?? baseClip.recipe.color)
      : baseClip.recipe.color;
    const keepsGoing = keepsGoingChanged
      ? (values.keepsGoing ?? baseCtl.keepsGoing)
      : baseCtl.keepsGoing;
    const length = keepsGoing
      ? null
      : lastsChanged
        ? Math.max(400, Math.round(values.lastsMs))
        : (baseClip.length ?? EFFECT_STANDARDS.DEFAULT_LASTS_MS);
    return {
      kind: "effect",
      id: baseClip.id,
      name: baseClip.name,
      place: clonePlace(baseClip.place),
      length,
      recipe: {
        kind: "sheen",
        angle,
        width,
        color,
        opacity,
        period,
      },
    };
  }

  if (baseClip.recipe.kind === "glow" && baseCtl.kind === "glow") {
    const reachChanged =
      values.reachPx !== undefined && values.reachPx !== baseCtl.reachPx;
    const strengthChanged =
      values.strengthPct !== undefined &&
      values.strengthPct !== baseCtl.strengthPct;
    const colorChanged =
      values.color !== undefined && values.color !== baseCtl.color;
    const keepsGoingChanged =
      values.keepsGoing !== undefined &&
      values.keepsGoing !== baseCtl.keepsGoing;
    const lastsChanged =
      values.lastsMs !== undefined &&
      (keepsGoingChanged || values.lastsMs !== baseClip.length);
    if (
      !reachChanged &&
      !strengthChanged &&
      !colorChanged &&
      !keepsGoingChanged &&
      !lastsChanged
    ) {
      return cloneEffect(baseClip);
    }
    const radius = reachChanged
      ? Math.max(1, values.reachPx ?? baseCtl.reachPx)
      : baseClip.recipe.radius;
    const opacity = strengthChanged
      ? Math.max(
          0,
          Math.min(1, (values.strengthPct ?? baseCtl.strengthPct) / 100),
        )
      : baseClip.recipe.opacity;
    const color = colorChanged
      ? (values.color ?? baseClip.recipe.color)
      : baseClip.recipe.color;
    const keepsGoing = keepsGoingChanged
      ? (values.keepsGoing ?? baseCtl.keepsGoing)
      : baseCtl.keepsGoing;
    const length = keepsGoing
      ? null
      : lastsChanged
        ? Math.max(400, Math.round(values.lastsMs))
        : (baseClip.length ?? EFFECT_STANDARDS.DEFAULT_LASTS_MS);
    return {
      kind: "effect",
      id: baseClip.id,
      name: baseClip.name,
      place: clonePlace(baseClip.place),
      length,
      recipe: {
        kind: "glow",
        color,
        opacity,
        radius,
      },
    };
  }

  if (baseClip.recipe.kind !== "particles" || baseCtl.kind !== "particles") {
    return cloneEffect(baseClip);
  }

  const baseRecipe = baseClip.recipe;
  const independentDuration = hasIndependentStreamDuration(baseClip);

  const spriteChanged =
    values.sprite !== undefined &&
    JSON.stringify(values.sprite) !== JSON.stringify(baseRecipe.sprite);
  const speedChanged =
    values.speedPct !== undefined && values.speedPct !== baseCtl.speedPct;
  const widthChanged =
    values.widthPct !== undefined &&
    values.widthPct !== baseCtl.widthPct &&
    !baseCtl.disabled.width;
  const spinChanged =
    values.spinPct !== undefined &&
    values.spinPct !== baseCtl.spinPct &&
    !baseCtl.disabled.spin;
  const sizeChanged =
    values.sizePct !== undefined && values.sizePct !== baseCtl.sizePct;
  const colorChanged =
    values.color !== undefined && values.color !== baseCtl.color;
  const amountChanged =
    values.amount !== undefined &&
    values.amount !== baseCtl.amount &&
    !baseCtl.disabled.amount;
  const keepsGoingChanged =
    !independentDuration &&
    !baseCtl.disabled.keepsGoing &&
    values.keepsGoing !== undefined &&
    values.keepsGoing !== baseCtl.keepsGoing;
  const lastsChanged =
    !independentDuration &&
    values.lastsMs !== undefined &&
    (keepsGoingChanged || values.lastsMs !== baseClip.length);

  if (
    !spriteChanged &&
    !speedChanged &&
    !widthChanged &&
    !spinChanged &&
    !sizeChanged &&
    !colorChanged &&
    !amountChanged &&
    !keepsGoingChanged &&
    !lastsChanged
  ) {
    return cloneEffect(baseClip);
  }

  // 1. Sprite (changing sprite keeps Size % constant against the new sprite standard).
  const sprite = spriteChanged
    ? { ...values.sprite }
    : { ...baseRecipe.sprite };
  const baseSpriteStd = standardSizeForSprite(baseRecipe.sprite);
  const nextSpriteStd = standardSizeForSprite(sprite);

  // 2. Speed (scales life by 1/f, speed by f, drag by f, gravity by f^2).
  let life: [number, number] = [baseRecipe.life[0], baseRecipe.life[1]];
  let speed: [number, number] = [baseRecipe.speed[0], baseRecipe.speed[1]];
  let drag = baseRecipe.drag;
  let gravity = baseRecipe.gravity;
  if (speedChanged) {
    const stdLife = standardLifeForParticles(baseRecipe);
    const oldMid = (baseRecipe.life[0] + baseRecipe.life[1]) / 2;
    const newMid = stdLife / Math.max(0.05, values.speedPct / 100);
    const f = oldMid / newMid;
    life = [
      Math.max(1, baseRecipe.life[0] / f),
      Math.max(1, baseRecipe.life[1] / f),
    ];
    speed = [baseRecipe.speed[0] * f, baseRecipe.speed[1] * f];
    drag = baseRecipe.drag * f;
    gravity = baseRecipe.gravity * f * f;
  }

  // 3. Width (spread, plus angle cone on non-screen places when scalable).
  let spread: [number, number] | undefined = baseRecipe.spread
    ? [baseRecipe.spread[0], baseRecipe.spread[1]]
    : undefined;
  let angle: [number, number] = [baseRecipe.angle[0], baseRecipe.angle[1]];
  if (widthChanged && usesTravelSpread(baseRecipe)) {
    const target =
      (Math.max(10, values.widthPct) / 100) * BURST_RECIPE.speed[1];
    const fastest =
      target *
      (BURST_TRAVEL_TIME / particleTravelTime({ ...baseRecipe, life, drag }));
    speed = [(speed[0] / speed[1]) * fastest, fastest];
  } else if (widthChanged) {
    const stdSpread = standardSpreadForPlace(baseClip.place, base.screenWidth);
    const target = (Math.max(0, values.widthPct) / 100) * stdSpread;
    const cur = measuredSpreadWidth(baseRecipe.spread);
    if (baseClip.place.kind === "screen") {
      spread = [
        target,
        baseRecipe.spread ? baseRecipe.spread[1] : Math.round(target * 0.04),
      ];
    } else {
      spread =
        baseRecipe.spread && cur > 0
          ? [
              baseRecipe.spread[0] * (target / cur),
              baseRecipe.spread[1] * (target / cur),
            ]
          : [
              target,
              baseRecipe.emission.kind === "burst"
                ? target
                : Math.round(target * 0.04),
            ];
    }
    if (baseClip.place.kind !== "screen" && cur > 0) {
      const span = baseRecipe.angle[1] - baseRecipe.angle[0];
      if (span > 1e-4 && span < 6.2) {
        const mid = (baseRecipe.angle[0] + baseRecipe.angle[1]) / 2;
        const half = Math.min(Math.PI, (span / 2) * (target / cur));
        angle = [mid - half, mid + half];
      }
    }
  }

  // 4. Spin (computed from base so 100 -> 0 -> 100 restores base exactly).
  let spin: [number, number] = [baseRecipe.spin[0], baseRecipe.spin[1]];
  if (spinChanged) {
    const target =
      (Math.max(0, values.spinPct) / 100) * EFFECT_STANDARDS.SPIN_RAD_PER_SEC;
    if (target === 0) {
      spin = [0, 0];
    } else {
      const cur = Math.max(
        Math.abs(baseRecipe.spin[0]),
        Math.abs(baseRecipe.spin[1]),
      );
      spin =
        cur > 0
          ? [
              baseRecipe.spin[0] * (target / cur),
              baseRecipe.spin[1] * (target / cur),
            ]
          : [-target, target];
    }
  }

  // 5. Size (computed from base, also adjusting for sprite standard changes).
  const spriteStdRatio = baseSpriteStd > 0 ? nextSpriteStd / baseSpriteStd : 1;
  let size: [number, number][];
  if (sizeChanged) {
    const target = (Math.max(1, values.sizePct) / 100) * nextSpriteStd;
    const cur = Math.max(...baseRecipe.size.map(([, v]) => v));
    size =
      cur > 0
        ? baseRecipe.size.map(([t, v]): [number, number] => [
            t,
            v * (target / cur),
          ])
        : [
            [0, target],
            [1, target],
          ];
  } else if (spriteChanged) {
    size = baseRecipe.size.map(([t, v]): [number, number] => [
      t,
      v * spriteStdRatio,
    ]);
  } else {
    size = baseRecipe.size.map(([t, v]): [number, number] => [t, v]);
  }

  // 6. Color (shifted from base ramp).
  const color: [number, number][] = colorChanged
    ? shiftColorRamp(baseRecipe.color, values.color)
    : baseRecipe.color.map(([t, v]): [number, number] => [t, v]);

  // 7. Keeps going, Lasts, and Emission (never mutating baseRecipe.emission or rewriting untouched fields).
  const keepsGoing = keepsGoingChanged
    ? (values.keepsGoing ?? baseCtl.keepsGoing)
    : baseCtl.keepsGoing;

  const rawMinLengthMs =
    baseRecipe.emission.kind === "burst"
      ? Math.ceil((baseRecipe.emission.duration ?? 0) + life[1])
      : independentDuration
        ? Math.ceil((baseRecipe.emission.duration ?? 0) + life[1])
        : Math.ceil(life[1]) + EFFECT_STANDARDS.MIN_STREAM_EMIT_MS;
  const minLengthMs = Math.ceil(rawMinLengthMs / 100) * 100;

  let length: number | null;
  if (keepsGoing) {
    length = null;
  } else if (lastsChanged) {
    length = Math.max(minLengthMs, Math.round(values.lastsMs));
  } else if (baseClip.length !== null) {
    // Only pull Lasts up if slower speed made life longer than the clip's length.
    length =
      speedChanged && baseClip.length < rawMinLengthMs
        ? minLengthMs
        : baseClip.length;
  } else {
    length = Math.max(minLengthMs, EFFECT_STANDARDS.DEFAULT_LASTS_MS);
  }

  let emission: ParticleRecipe["emission"];
  if (baseRecipe.emission.kind === "burst") {
    const count = amountChanged
      ? Math.max(1, Math.min(PARTICLE_LIMIT, Math.round(values.amount)))
      : baseRecipe.emission.count;
    emission = {
      kind: "burst",
      count,
      ...(baseRecipe.emission.duration !== undefined
        ? { duration: baseRecipe.emission.duration }
        : {}),
    };
  } else {
    const recomputeDuration =
      !independentDuration &&
      (lastsChanged || keepsGoingChanged || speedChanged);
    let nextDuration: number | undefined;
    if (independentDuration) {
      nextDuration = baseRecipe.emission.duration;
    } else if (recomputeDuration) {
      nextDuration =
        length === null
          ? undefined
          : Math.max(EFFECT_STANDARDS.MIN_STREAM_EMIT_MS, length - life[1]);
    } else {
      nextDuration = baseRecipe.emission.duration;
    }

    const requestedRate = amountChanged
      ? Math.max(1, Math.round(values.amount))
      : baseRecipe.emission.rate;

    // If only Lasts was increased past the 400-piece cap, cap Lasts (the control being moved) rather than rewriting rate.
    let rate = requestedRate;
    if (
      lastsChanged &&
      !amountChanged &&
      !speedChanged &&
      !keepsGoingChanged &&
      length !== null &&
      nextDuration !== undefined &&
      peakStreamParticles(rate, life[1], nextDuration) > PARTICLE_LIMIT
    ) {
      const maxDurMs = Math.floor(
        (PARTICLE_LIMIT * 1000) / Math.max(1e-9, rate),
      );
      const cappedLength = Math.max(
        minLengthMs,
        Math.floor((life[1] + maxDurMs) / 100) * 100,
      );
      length = cappedLength;
      nextDuration = Math.max(
        EFFECT_STANDARDS.MIN_STREAM_EMIT_MS,
        cappedLength - life[1],
      );
    }

    // Only enforce the 400-piece rate cap when Amount, Speed, Keeps going, or Lasts changed.
    if (amountChanged || speedChanged || keepsGoingChanged || lastsChanged) {
      rate = clampRateToLimit(requestedRate, life[1], nextDuration);
    }

    emission = {
      kind: "stream",
      rate,
      ...(nextDuration !== undefined ? { duration: nextDuration } : {}),
    };
  }

  return {
    kind: "effect",
    id: baseClip.id,
    name: baseClip.name,
    place: clonePlace(baseClip.place),
    length,
    recipe: {
      kind: "particles",
      emission,
      life,
      speed,
      angle,
      drag,
      gravity,
      spin,
      ...(spread !== undefined ? { spread } : {}),
      size,
      opacity: baseRecipe.opacity.map(([t, v]): [number, number] => [t, v]),
      color,
      sprite,
    },
  };
}

/** Convenience single-change helper built on top of `createEffectBase` + `buildEffectFromBase`. */
export function applyEffectControl(
  clip: LiveEffect,
  change: EffectControlChange,
  screenWidth: number = EFFECT_STANDARDS.SPREAD_SCREEN_PX,
): LiveEffect {
  if (change.kind === "sprite") {
    return changeEffectSprite(clip, change.sprite);
  }
  const base = createEffectBase(clip, screenWidth);
  const values: EffectControlValues = (() => {
    switch (change.kind) {
      case "amount":
        return { amount: change.value };
      case "speed":
        return { speedPct: change.value };
      case "width":
        return { widthPct: change.value };
      case "spin":
        return { spinPct: change.value };
      case "size":
        return { sizePct: change.value };
      case "color":
        return { color: change.color };
      case "keeps-going":
        return {
          keepsGoing: change.value,
          ...(change.restoreLengthMs !== undefined
            ? { lastsMs: change.restoreLengthMs }
            : {}),
        };
      case "lasts":
        return { lastsMs: Math.round(change.seconds * 1000) };
      case "angle":
        return { angleDeg: change.degrees };
      case "sheen-width":
        return { sheenWidthPct: change.percent };
      case "strength":
        return { strengthPct: change.percent };
      case "every":
        return { everySec: change.seconds };
      case "reach":
        return { reachPx: change.px };
    }
  })();
  return buildEffectFromBase(base, values);
}
