import type {
  LiveEffect,
  ParticleRecipe,
  Place,
} from "@slotbench/motion";

export const PARTICLE_LIMIT = 400;

export type ReadyEffectKind =
  | "coins"
  | "sparkle"
  | "embers"
  | "sheen"
  | "glow";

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
 * - SIZE_COIN_PX (36 px): Standard peak particle size for coins, frames, and pictures at 100% Size.
 * - SIZE_SPARKLE_PX (24 px): Standard peak particle size for stars at 100% Size.
 * - SIZE_EMBER_PX (10 px): Standard peak particle size for circles at 100% Size.
 * - DEFAULT_LASTS_MS (3000 ms): Fallback length when turning "Keeps going" off without a prior length.
 */
export const EFFECT_STANDARDS = {
  FALL_LIFE_MS: 1700,
  RISE_LIFE_MS: 4000,
  BURST_LIFE_MS: 700,
  SPREAD_SCREEN_PX: 1000,
  SPREAD_LOCAL_PX: 120,
  SPIN_RAD_PER_SEC: 6,
  SIZE_COIN_PX: 36,
  SIZE_SPARKLE_PX: 24,
  SIZE_EMBER_PX: 10,
  DEFAULT_LASTS_MS: 3000,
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
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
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

/** Picks the strongest (most vibrant/bright) color from a color ramp. */
export function strongestColorFromRamp(
  ramp: readonly (readonly [number, number])[],
): number {
  let best = ramp[0]?.[1] ?? 0xffffff;
  let bestScore = -1;
  for (const [, c] of ramp) {
    const [r, g, b] = rgbOf(c);
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const chroma = max - min;
    const score = chroma + max * 2;
    if (score > bestScore) {
      bestScore = score;
      best = c;
    }
  }
  return best;
}

/** Shifts every stop in a color ramp so its strongest color becomes `targetColor` while preserving relative lightness. */
export function shiftColorRamp(
  ramp: readonly (readonly [number, number])[],
  targetColor: number,
): [number, number][] {
  if (ramp.length <= 1) return [[ramp[0]?.[0] ?? 0, targetColor]];
  const baseColor = strongestColorFromRamp(ramp);
  const [br, bg, bb] = rgbOf(baseColor);
  const [tr, tg, tb] = rgbOf(targetColor);
  const [bh, bs, bl] = rgbToHsl(br, bg, bb);
  const [th, ts, tl] = rgbToHsl(tr, tg, tb);
  return ramp.map(([at, c]) => {
    if (c === baseColor) return [at, targetColor];
    const [r, g, b] = rgbOf(c);
    const [h, s, l] = rgbToHsl(r, g, b);
    const nh = (h + (th - bh) + 1) % 1;
    const ns = bs > 0.001 ? Math.min(1, s * (ts / bs)) : ts;
    let nl = tl;
    if (bl > 0.001 && l < bl) {
      nl = l * (tl / bl);
    } else if (bl < 0.999 && l > bl) {
      nl = tl + (l - bl) * ((1 - tl) / (1 - bl));
    }
    const [nr, ng, nb] = hslToRgb(nh, ns, Math.max(0, Math.min(1, nl)));
    return [at, packRgb(nr, ng, nb)];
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

export function createReadyEffect(
  kind: ReadyEffectKind,
  id: string,
  name: string,
): LiveEffect {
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
          emission: { kind: "stream", rate: 34, duration: 1900 },
          life: [1700, 1700],
          speed: [80, 180],
          angle: [Math.PI / 2 - 0.36, Math.PI / 2 + 0.36],
          drag: 0.25,
          gravity: 560,
          spin: [-6, 6],
          spread: [900, 20],
          size: [
            [0, 22],
            [0.15, 36],
            [1, 32],
          ],
          opacity: [
            [0, 1],
            [0.85, 1],
            [1, 0],
          ],
          color: [
            [0, 0xffc53a],
            [1, 0xd98a1c],
          ],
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
          spread: [900, 40],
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

export function isRisingParticles(recipe: ParticleRecipe): boolean {
  if (recipe.gravity < -1) return true;
  if (recipe.gravity > 1) return false;
  const midAngle = (recipe.angle[0] + recipe.angle[1]) / 2;
  return Math.sin(midAngle) < -0.2;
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

export function standardSpreadForPlace(place: Place): number {
  return place.kind === "screen"
    ? EFFECT_STANDARDS.SPREAD_SCREEN_PX
    : EFFECT_STANDARDS.SPREAD_LOCAL_PX;
}

export function maxStreamRateForRecipe(recipe: ParticleRecipe): number {
  if (recipe.emission.kind !== "stream") return PARTICLE_LIMIT;
  const windowMs = Math.min(
    recipe.life[1],
    recipe.emission.duration ?? Infinity,
  );
  if (windowMs <= 0) return 80;
  return Math.floor((PARTICLE_LIMIT * 1000) / windowMs);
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
  readonly disabled: Readonly<Partial<Record<string, string>>>;
}

export interface GlowControls {
  readonly kind: "glow";
  readonly reachPx: number;
  readonly strengthPct: number;
  readonly color: number;
  readonly keepsGoing: boolean;
  readonly lastsSec: number;
  readonly disabled: Readonly<Partial<Record<string, string>>>;
}

export type EffectControls = ParticleControls | SheenControls | GlowControls;

export function readEffectControls(clip: LiveEffect): EffectControls {
  const keepsGoing = clip.length === null;
  const lastsSec =
    clip.length !== null
      ? Number((clip.length / 1000).toFixed(1))
      : EFFECT_STANDARDS.DEFAULT_LASTS_MS / 1000;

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
      disabled,
    };
  }

  const recipe = clip.recipe;
  const disabled: Record<string, string> = {};
  const rising = isRisingParticles(recipe);
  const stdLife = standardLifeForParticles(recipe);
  const midLife = (recipe.life[0] + recipe.life[1]) / 2;
  const speedPct = Math.round((stdLife / midLife) * 100);
  const stdSpread = standardSpreadForPlace(clip.place);
  const curSpread = recipe.spread
    ? Math.max(recipe.spread[0], recipe.spread[1])
    : 0;
  const widthPct = Math.round((curSpread / stdSpread) * 100);
  const curSpin = Math.max(Math.abs(recipe.spin[0]), Math.abs(recipe.spin[1]));
  const spinPct = Math.round(
    (curSpin / EFFECT_STANDARDS.SPIN_RAD_PER_SEC) * 100,
  );
  const stdSize = standardSizeForSprite(recipe.sprite);
  const curSize = Math.max(...recipe.size.map(([, v]) => v));
  const sizePct = Math.round((curSize / stdSize) * 100);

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
    amount >= amountMax;

  if (amount > sliderMax) {
    disabled.amount = `Stored amount (${amount.toString()}) is above ${sliderMax.toString()}.`;
  }
  if (speedPct < 40 || speedPct > 200) {
    disabled.speed = `Stored speed (${speedPct.toString()}%) is outside 40% to 200%.`;
  }
  if (widthPct > 120) {
    disabled.width = `Stored width (${widthPct.toString()}%) is above 120%.`;
  }
  if (spinPct > 200) {
    disabled.spin = `Stored spin (${spinPct.toString()}%) is above 200%.`;
  }
  if (sizePct < 40 || sizePct > 200) {
    disabled.size = `Stored size (${sizePct.toString()}%) is outside 40% to 200%.`;
  }
  if (
    recipe.emission.kind === "stream" &&
    keepsGoing &&
    recipe.emission.duration !== undefined
  ) {
    disabled.keepsGoing =
      "This stream stops early on its own, so Keeps going cannot be changed.";
  }
  if (!keepsGoing && (lastsSec < 0.4 || lastsSec > 8)) {
    disabled.lasts = `Stored length (${lastsSec.toString()} s) is outside 0.4 to 8 s.`;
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
  | { readonly kind: "keeps-going"; readonly value: boolean; readonly restoreLengthMs?: number }
  | { readonly kind: "lasts"; readonly seconds: number }
  | { readonly kind: "angle"; readonly degrees: number }
  | { readonly kind: "sheen-width"; readonly percent: number }
  | { readonly kind: "strength"; readonly percent: number }
  | { readonly kind: "every"; readonly seconds: number }
  | { readonly kind: "reach"; readonly px: number }
  | { readonly kind: "sprite"; readonly sprite: ParticleRecipe["sprite"] };

export function applyEffectControl(
  clip: LiveEffect,
  change: EffectControlChange,
): LiveEffect {
  if (change.kind === "color") {
    if (clip.recipe.kind === "particles") {
      return {
        ...clip,
        recipe: {
          ...clip.recipe,
          color: shiftColorRamp(clip.recipe.color, change.color),
        },
      };
    }
    return { ...clip, recipe: { ...clip.recipe, color: change.color } };
  }

  if (change.kind === "keeps-going") {
    const nextLength = change.value
      ? null
      : Math.max(100, change.restoreLengthMs ?? EFFECT_STANDARDS.DEFAULT_LASTS_MS);
    if (clip.recipe.kind === "particles" && clip.recipe.emission.kind === "stream") {
      const emission = change.value
        ? { kind: "stream" as const, rate: clip.recipe.emission.rate }
        : {
            kind: "stream" as const,
            rate: clip.recipe.emission.rate,
            duration: Math.max(100, (nextLength ?? 3000) - clip.recipe.life[1]),
          };
      const nextRecipe: ParticleRecipe = { ...clip.recipe, emission };
      const maxRate = maxStreamRateForRecipe(nextRecipe);
      if (emission.rate > maxRate) {
        emission.rate = maxRate;
      }
      return { ...clip, length: nextLength, recipe: nextRecipe };
    }
    return { ...clip, length: nextLength };
  }

  if (change.kind === "lasts") {
    const nextLength = Math.max(100, Math.round(change.seconds * 1000));
    if (clip.recipe.kind === "particles" && clip.recipe.emission.kind === "stream") {
      const duration = Math.max(100, nextLength - clip.recipe.life[1]);
      const nextRecipe: ParticleRecipe = {
        ...clip.recipe,
        emission: { ...clip.recipe.emission, duration },
      };
      const maxRate = maxStreamRateForRecipe(nextRecipe);
      if (nextRecipe.emission.kind === "stream" && nextRecipe.emission.rate > maxRate) {
        nextRecipe.emission.rate = maxRate;
      }
      return { ...clip, length: nextLength, recipe: nextRecipe };
    }
    return { ...clip, length: nextLength };
  }

  if (clip.recipe.kind === "sheen") {
    if (change.kind === "angle") {
      return {
        ...clip,
        recipe: { ...clip.recipe, angle: (change.degrees * Math.PI) / 180 },
      };
    }
    if (change.kind === "sheen-width") {
      return {
        ...clip,
        recipe: { ...clip.recipe, width: Math.max(0.01, Math.min(1, change.percent / 100)) },
      };
    }
    if (change.kind === "strength") {
      return {
        ...clip,
        recipe: { ...clip.recipe, opacity: Math.max(0, Math.min(1, change.percent / 100)) },
      };
    }
    if (change.kind === "every") {
      return {
        ...clip,
        recipe: { ...clip.recipe, period: Math.max(100, Math.round(change.seconds * 1000)) },
      };
    }
    return clip;
  }

  if (clip.recipe.kind === "glow") {
    if (change.kind === "reach") {
      return {
        ...clip,
        recipe: { ...clip.recipe, radius: Math.max(1, change.px) },
      };
    }
    if (change.kind === "strength") {
      return {
        ...clip,
        recipe: { ...clip.recipe, opacity: Math.max(0, Math.min(1, change.percent / 100)) },
      };
    }
    return clip;
  }

  const recipe = clip.recipe;
  switch (change.kind) {
    case "sprite":
      return { ...clip, recipe: { ...recipe, sprite: change.sprite } };
    case "amount": {
      if (recipe.emission.kind === "burst") {
        return {
          ...clip,
          recipe: {
            ...recipe,
            emission: {
              ...recipe.emission,
              count: Math.max(1, Math.min(PARTICLE_LIMIT, Math.round(change.value))),
            },
          },
        };
      }
      const maxRate = maxStreamRateForRecipe(recipe);
      const rate = Math.max(1, Math.min(maxRate, Math.round(change.value)));
      return {
        ...clip,
        recipe: {
          ...recipe,
          emission: { ...recipe.emission, rate },
        },
      };
    }
    case "speed": {
      const stdLife = standardLifeForParticles(recipe);
      const oldMid = (recipe.life[0] + recipe.life[1]) / 2;
      const newMid = stdLife / Math.max(0.05, change.value / 100);
      const f = oldMid / newMid;
      const nextLife: [number, number] = [
        Math.max(1, recipe.life[0] / f),
        Math.max(1, recipe.life[1] / f),
      ];
      let emission = recipe.emission;
      if (emission.kind === "stream" && clip.length !== null) {
        emission = {
          ...emission,
          duration: Math.max(100, clip.length - nextLife[1]),
        };
      }
      const nextRecipe: ParticleRecipe = {
        ...recipe,
        life: nextLife,
        speed: [recipe.speed[0] * f, recipe.speed[1] * f],
        drag: recipe.drag * f,
        gravity: recipe.gravity * f * f,
        emission,
      };
      if (nextRecipe.emission.kind === "stream") {
        const maxRate = maxStreamRateForRecipe(nextRecipe);
        if (nextRecipe.emission.rate > maxRate) {
          nextRecipe.emission.rate = maxRate;
        }
      }
      return { ...clip, recipe: nextRecipe };
    }
    case "width": {
      const stdSpread = standardSpreadForPlace(clip.place);
      const target = (Math.max(0, change.value) / 100) * stdSpread;
      const spread = recipe.spread;
      const cur = spread ? Math.max(spread[0], spread[1]) : 0;
      const nextSpread: [number, number] =
        spread && cur > 0
          ? [spread[0] * (target / cur), spread[1] * (target / cur)]
          : [
              target,
              recipe.emission.kind === "burst" ? target : Math.round(target * 0.04),
            ];
      let nextAngle = recipe.angle;
      if (clip.place.kind !== "screen" && cur > 0) {
        const span = recipe.angle[1] - recipe.angle[0];
        if (span > 0 && span < 6.2) {
          const mid = (recipe.angle[0] + recipe.angle[1]) / 2;
          const half = Math.min(Math.PI, (span / 2) * (target / cur));
          nextAngle = [mid - half, mid + half];
        }
      }
      return {
        ...clip,
        recipe: { ...recipe, spread: nextSpread, angle: nextAngle },
      };
    }
    case "spin": {
      const target =
        (Math.max(0, change.value) / 100) * EFFECT_STANDARDS.SPIN_RAD_PER_SEC;
      const cur = Math.max(Math.abs(recipe.spin[0]), Math.abs(recipe.spin[1]));
      const nextSpin: [number, number] =
        cur > 0
          ? [recipe.spin[0] * (target / cur), recipe.spin[1] * (target / cur)]
          : [-target, target];
      return { ...clip, recipe: { ...recipe, spin: nextSpin } };
    }
    case "size": {
      const stdSize = standardSizeForSprite(recipe.sprite);
      const target = (Math.max(1, change.value) / 100) * stdSize;
      const cur = Math.max(...recipe.size.map(([, v]) => v));
      const nextSize: [number, number][] =
        cur > 0
          ? recipe.size.map(([t, v]) => [t, v * (target / cur)])
          : [
              [0, target],
              [1, target],
            ];
      return { ...clip, recipe: { ...recipe, size: nextSize } };
    }
    default:
      return clip;
  }
}
