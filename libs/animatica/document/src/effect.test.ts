import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  MotionDocument,
  momentAt,
  type LiveEffect,
  type ParticleRecipe,
  type Place,
} from "@slotbench/motion";
import { describe, expect, it } from "vitest";
import {
  applyEffectControl,
  buildEffectFromBase,
  changeEffectPlace,
  changeEffectSprite,
  createEffectBase,
  createReadyEffect,
  freeEffectName,
  isRisingParticles,
  maxStreamRateForRecipe,
  minLastsMsForRecipe,
  readEffectControls,
  READY_EFFECTS,
  shiftColorRamp,
  standardSizeForSprite,
  strongestColorFromRamp,
  type EffectControlValues,
} from "./effect-rules.js";

function asParticles(clip: LiveEffect): ParticleRecipe {
  if (clip.recipe.kind !== "particles") {
    throw new Error(`Expected particles recipe, got ${clip.recipe.kind}`);
  }
  return clip.recipe;
}

function asSheen(
  clip: LiveEffect,
): Extract<LiveEffect["recipe"], { kind: "sheen" }> {
  if (clip.recipe.kind !== "sheen") {
    throw new Error(`Expected sheen recipe, got ${clip.recipe.kind}`);
  }
  return clip.recipe;
}

function asGlow(
  clip: LiveEffect,
): Extract<LiveEffect["recipe"], { kind: "glow" }> {
  if (clip.recipe.kind !== "glow") {
    throw new Error(`Expected glow recipe, got ${clip.recipe.kind}`);
  }
  return clip.recipe;
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) {
      deepFreeze(v);
    }
  }
  return value;
}

function loadEffectsFromMotion(relPath: string): LiveEffect[] {
  const fullPath = resolve(import.meta.dirname, "../../../../", relPath);
  const raw: unknown = JSON.parse(readFileSync(fullPath, "utf8"));
  const doc = MotionDocument.parse(raw);
  return doc.clips.filter((c): c is LiveEffect => c.kind === "effect");
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeSeededRandomRecipe(rng: () => number, index: number): LiveEffect {
  const places: Place[] = [
    { kind: "screen" },
    { kind: "game" },
    { kind: "element", id: "reel-frame" },
    { kind: "reel", column: index % 5, row: index % 3 },
  ];
  const place = places[Math.floor(rng() * places.length)] ?? { kind: "screen" };
  const isBurst = rng() < 0.28;
  const lifeMin = Math.round(300 + rng() * 1800);
  const lifeMax = Math.round(lifeMin + rng() * 1400);
  const speedMin = Math.round(10 + rng() * 200);
  const speedMax = Math.round(speedMin + rng() * 260);

  // Include asymmetric angles, small gravities, asymmetric spins, and independent stream durations.
  const angleStyle = rng();
  let angle: [number, number];
  if (angleStyle < 0.35) {
    const a0 = -3 + rng() * 4;
    const a1 = a0 + 0.3 + rng() * 2.5;
    angle = [Number(a0.toFixed(3)), Number(a1.toFixed(3))];
  } else if (angleStyle < 0.65) {
    angle = [-2, -1];
  } else {
    angle = [0, 6.283185];
  }

  const gravStyle = rng();
  const gravity =
    gravStyle < 0.2
      ? Number((rng() * 10 - 5).toFixed(2))
      : gravStyle < 0.6
        ? Math.round(40 + rng() * 800)
        : -Math.round(10 + rng() * 250);

  const drag = Number((rng() * 3).toFixed(2));
  const spinStyle = rng();
  let spin: [number, number];
  if (spinStyle < 0.45) {
    const s = Number((rng() * 8).toFixed(2));
    spin = [-s, s];
  } else if (spinStyle < 0.8) {
    // Asymmetric spin (like [2, 6])
    const s0 = Number((1 + rng() * 3).toFixed(2));
    const s1 = Number((s0 + 1 + rng() * 5).toFixed(2));
    spin = [s0, s1];
  } else {
    spin = [0, 0];
  }

  const spread: [number, number] = [
    Math.round(20 + rng() * 900),
    Math.round(5 + rng() * 180),
  ];
  const baseSize = Math.round(8 + rng() * 36);
  const shapes = ["coin", "circle", "star"] as const;
  const shape = shapes[Math.floor(rng() * shapes.length)] ?? "coin";
  const c0 = Math.floor(rng() * 0xffffff);
  const c1 = Math.floor(rng() * 0xffffff);

  const hasIndependentDuration = !isBurst && rng() < 0.25;
  const emission: ParticleRecipe["emission"] = isBurst
    ? { kind: "burst", count: Math.round(5 + rng() * 55) }
    : hasIndependentDuration
      ? {
          kind: "stream",
          rate: Math.round(5 + rng() * 40),
          duration: Math.round(400 + rng() * 1200),
        }
      : { kind: "stream", rate: Math.round(5 + rng() * 40) };

  const minLength = Math.ceil(
    emission.kind === "burst"
      ? (emission.duration ?? 0) + lifeMax
      : hasIndependentDuration && emission.duration !== undefined
        ? emission.duration + lifeMax
        : lifeMax + 500,
  );
  const endless = !isBurst && !hasIndependentDuration && rng() < 0.4;
  const length = endless
    ? null
    : Math.max(minLength, Math.round(minLength + rng() * 2000));

  return {
    kind: "effect",
    id: `rnd-${index.toString()}`,
    name: `rnd-${index.toString()}`,
    place,
    length,
    recipe: {
      kind: "particles",
      emission,
      life: [lifeMin, lifeMax],
      speed: [speedMin, speedMax],
      angle,
      drag,
      gravity,
      spin,
      spread,
      size: [
        [0, baseSize],
        [1, Math.max(2, Math.round(baseSize * 0.7))],
      ],
      opacity: [
        [0, 1],
        [0.85, 0.8],
        [1, 0],
      ],
      color: [
        [0, c0],
        [1, c1],
      ],
      sprite: { kind: "shape", shape },
    },
  };
}

function maxOpacityAtEnd(clip: LiveEffect): {
  count: number;
  maxOpacity: number;
} {
  if (clip.length === null) return { count: 0, maxOpacity: 0 };
  const doc = MotionDocument.parse({
    schemaVersion: 1,
    rigs: [],
    clips: [clip],
  });
  const parsedClip = doc.clips[0];
  if (!parsedClip) return { count: 0, maxOpacity: 0 };
  const m = momentAt(doc, parsedClip, Math.max(0, clip.length - 1), {
    position: { column: 0, row: 0 },
  });
  if (!m || m.kind !== "effect" || m.recipe.kind !== "particles") {
    return { count: 0, maxOpacity: 0 };
  }
  let maxOpacity = 0;
  for (const p of m.recipe.particles) {
    if (p.opacity > maxOpacity) maxOpacity = p.opacity;
  }
  return { count: m.recipe.particles.length, maxOpacity };
}

describe("effect-rules", () => {
  it("starts Burst with the approved soft light ramps", () => {
    expect(
      asParticles(createReadyEffect("burst", "burst", "Burst")),
    ).toMatchObject({
      sprite: { kind: "shape", shape: "light" },
      size: [
        [0, 5],
        [0.12, 34],
        [0.35, 18],
        [0.7, 10],
        [1, 0],
      ],
      opacity: [
        [0, 0],
        [0.08, 0.35],
        [0.3, 1],
        [0.55, 0.9],
        [1, 0],
      ],
      color: [
        [0, 0xffc060],
        [0.22, 0xffc53a],
      ],
    });
  });

  it("starts Embers with the approved soft light ramps", () => {
    expect(
      asParticles(createReadyEffect("embers", "embers", "Embers")),
    ).toMatchObject({
      sprite: { kind: "shape", shape: "light" },
      size: [
        [0, 16],
        [0.2, 26],
        [1, 5],
      ],
      color: [
        [0, 0xf04c08],
        [1, 0xff7020],
      ],
    });
  });

  it("keeps old Embers controls and restores the exact recipe when switching back", () => {
    const old = createReadyEffect("embers", "embers", "Embers");
    const circle = { kind: "shape", shape: "circle" } as const;
    old.recipe = {
      ...asParticles(old),
      edge: "bottom",
      sway: [15, 2000],
      sprite: circle,
      size: [
        [0, 6],
        [0.2, 10],
        [1, 2],
      ],
      color: [
        [0, 0xff8a2b],
        [1, 0xffb469],
      ],
    };
    const base = createEffectBase(old);
    const light = { kind: "shape", shape: "light" } as const;
    expect(standardSizeForSprite(circle)).toBe(10);
    expect(standardSizeForSprite(light)).toBe(26);
    const changed = buildEffectFromBase(base, { sprite: light });
    expect(asParticles(changed)).toMatchObject({
      edge: "bottom",
      sway: [15, 2000],
    });
    expect(readEffectControls(changed)).toEqual(readEffectControls(old));
    expect(asParticles(changed).size[1]).toEqual([0.2, 26]);
    expect(JSON.stringify(buildEffectFromBase(base, { sprite: circle }))).toBe(
      JSON.stringify(old),
    );
  });

  const readyClips = READY_EFFECTS.map((m) =>
    deepFreeze(createReadyEffect(m.kind, `fx-${m.kind}`, m.baseName)),
  );
  const sampleEffects = loadEffectsFromMotion(
    "apps/animatica/sample/scene/motion-33df8d90.json",
  ).map((c) => deepFreeze(c));
  const pocketEffects = loadEffectsFromMotion(
    "libs/mechanaria/games/pocket-lines/scene/motion-88ac85d7.json",
  ).map((c) => deepFreeze(c));
  const allEffects = [...readyClips, ...sampleEffects, ...pocketEffects];

  it("offers a game-placed Burst whose Spread scales travel and returns exactly to the original recipe", () => {
    const preset = READY_EFFECTS.find(({ kind }) => kind === "burst");
    expect(preset).toMatchObject({
      label: "Burst",
      description: "Lights fly out, spread and fade",
      baseName: "burst",
    });
    if (!preset) throw new Error("Burst preset is missing");
    const burst = createReadyEffect(preset.kind, "burst-id", "renamed effect");
    const base = createEffectBase(burst);
    expect(burst.place).toEqual({ kind: "game" });
    expect(burst.length).toBe(1450);
    expect(base.controls).toMatchObject({
      amount: 54,
      widthPct: 100,
      sizePct: 131,
      color: 0xffc53a,
      lastsSec: 1.5,
      disabled: {},
    });
    const narrowed = applyEffectControl(burst, { kind: "width", value: 10 });
    expect(asParticles(narrowed)).toEqual({
      ...asParticles(burst),
      speed: [4, 125],
    });
    expect(readEffectControls(narrowed)).toMatchObject({ widthPct: 10 });
    expect(applyEffectControl(narrowed, { kind: "width", value: 100 })).toEqual(
      burst,
    );
    expect(buildEffectFromBase(base, { widthPct: 100 })).toEqual(burst);
    for (const place of [
      { kind: "screen" },
      { kind: "reel", column: 2, row: 1 },
    ] as const) {
      expect(changeEffectPlace(burst, place)).toEqual({ ...burst, place });
    }
    const tinted = applyEffectControl(burst, {
      kind: "color",
      color: 0x7fdcf0,
    });
    const [start, finish] = asParticles(tinted).color;
    expect(start?.[0]).toBe(0);
    expect(start?.[1]).not.toBe(0x7fdcf0);
    expect(finish).toEqual([0.22, 0x7fdcf0]);

    const doc = MotionDocument.parse({
      schemaVersion: 1,
      rigs: [],
      clips: [burst],
    });
    const radiusAt = (timeMs: number) => {
      const moment = momentAt(doc, burst, timeMs, {
        position: { column: 0, row: 0 },
      });
      if (
        !moment ||
        moment.kind !== "effect" ||
        moment.recipe.kind !== "particles"
      )
        return 0;
      return Math.max(
        0,
        ...moment.recipe.particles
          .filter((particle) => particle.opacity > 0)
          .map(({ x, y }) => Math.hypot(x, y)),
      );
    };
    const startRadius = radiusAt(50);
    expect(startRadius).toBeGreaterThan(0);
    expect(radiusAt(330)).toBeGreaterThan(2 * startRadius);
    expect(radiusAt(1450)).toBe(0);
  });

  it.each([
    [14, "radial"],
    [15, "radial"],
    [20, "radial"],
    [36, "radial"],
    [240, "radial"],
    [12, "directional"],
  ] as const)(
    "preserves travel Spread after saving a %i px %s burst",
    (width, direction) => {
      const ready = createReadyEffect("burst", "burst-id", "burst");
      const recipe = asParticles(ready);
      const angle: ParticleRecipe["angle"] =
        direction === "directional" ? [0, Math.PI / 2] : recipe.angle;
      let clip: LiveEffect = {
        ...ready,
        place: width === 240 ? { kind: "screen" } : { kind: "game" },
        recipe: { ...recipe, angle, spread: [width, width] },
      };
      const place = clip.place;
      const steps = [
        { percent: 10, speed: [4, 125] },
        { percent: 50, speed: [20, 625] },
        { percent: 100, speed: [40, 1250] },
      ];
      for (const { percent, speed } of steps) {
        clip = applyEffectControl(clip, { kind: "width", value: percent });
        clip = applyEffectControl(clip, { kind: "lasts", seconds: 1.8 });
        clip = applyEffectControl(clip, { kind: "size", value: 140 });
        clip = applyEffectControl(clip, { kind: "amount", value: 48 });
        const previousPlace = clip.place;
        const nextPlace = previousPlace.kind === "game" ? "screen" : "game";
        clip = changeEffectPlace(clip, { kind: nextPlace });
        const saved = MotionDocument.parse(
          JSON.parse(
            JSON.stringify({ schemaVersion: 1, rigs: [], clips: [clip] }),
          ),
        ).clips[0];
        if (saved?.kind !== "effect") throw new Error("Expected saved effect");
        expect(saved.place).toEqual({ kind: nextPlace });
        expect(readEffectControls(saved)).toMatchObject({
          widthPct: percent,
          amount: 48,
          sizePct: 140,
          lastsSec: 1.8,
        });
        expect(asParticles(saved)).toMatchObject({
          speed,
          angle,
          spread: [width, width],
        });
        clip = changeEffectPlace(saved, previousPlace);
        expect(clip).toEqual({ ...saved, place: previousPlace });
      }
      expect(clip.place).toEqual(place);
    },
  );

  it("keeps the boundary speed ratio at every whole Spread setting", () => {
    const ready = createReadyEffect("burst", "burst-id", "burst");
    let clip: LiveEffect = {
      ...ready,
      recipe: { ...asParticles(ready), speed: [80, 1250] },
    };
    for (let width = 10; width <= 120; width += 1) {
      clip = applyEffectControl(clip, { kind: "width", value: width });
      expect(
        readEffectControls(clip),
        `Spread ${width.toString()}%`,
      ).toMatchObject({ widthPct: width });
      expect(asParticles(clip).spread).toEqual(asParticles(ready).spread);
    }
  });

  it.each([
    { speed: [0, 0] as [number, number], recipeSpread: {}, initial: 0 },
    {
      speed: [0, 110] as [number, number],
      recipeSpread: { spread: [20, 20] as [number, number] },
      initial: 17,
    },
  ])(
    "keeps legacy emission width for speeds $speed",
    ({ speed, recipeSpread, initial }) => {
      const ready = createReadyEffect("burst", "burst-id", "burst");
      const recipe = { ...asParticles(ready) };
      delete recipe.spread;
      const clip: LiveEffect = {
        ...ready,
        recipe: { ...recipe, ...recipeSpread, speed },
      };
      expect(readEffectControls(clip)).toMatchObject({ widthPct: initial });
      const changed = applyEffectControl(clip, { kind: "width", value: 50 });
      expect(asParticles(changed)).toMatchObject({ speed, spread: [60, 60] });
      expect(readEffectControls(changed)).toMatchObject({ widthPct: 50 });
    },
  );

  it("opening an effect changes no byte and never mutates frozen inputs", () => {
    for (const clip of allEffects) {
      const before = JSON.stringify(clip);
      const controls = readEffectControls(clip);
      expect(controls.kind).toBe(clip.recipe.kind);
      expect(JSON.stringify(clip)).toBe(before);
    }
  });

  it("point 1: never mutates old emission/recipe on speed slowdown and preserves undoable state", () => {
    const embers = deepFreeze(createReadyEffect("embers", "e1", "embers"));
    const at80 = deepFreeze(
      applyEffectControl(embers, { kind: "amount", value: 80 }),
    );
    const at80Snapshot = JSON.stringify(at80);
    expect(at80.recipe.kind).toBe("particles");
    if (
      at80.recipe.kind === "particles" &&
      at80.recipe.emission.kind === "stream"
    ) {
      expect(at80.recipe.emission.rate).toBe(80);
    }

    const slowed = applyEffectControl(at80, { kind: "speed", value: 40 });
    // Previous clip object was completely untouched (no silent mutation of emission.rate!)
    expect(JSON.stringify(at80)).toBe(at80Snapshot);
    const slowedCtl = readEffectControls(slowed);
    expect(slowedCtl.kind).toBe("particles");
    if (slowedCtl.kind === "particles") {
      expect(slowedCtl.amountMax).toBe(36);
      expect(slowedCtl.amount).toBe(36);
      expect(slowedCtl.atLimit).toBe(true);
    }
    // Restoring speed via base model returns amount = 80 and amountMax = 80 cleanly
    const base = createEffectBase(at80);
    const back = buildEffectFromBase(base, { speedPct: 100 });
    expect(back).toEqual(at80);
  });

  it("point 2: every finite particle recipe fades all pieces out before clip.length", () => {
    const sparkle = createReadyEffect("sparkle", "s1", "sparkle");
    const coins = createReadyEffect("coins", "c1", "coins");
    const embers = createReadyEffect("embers", "e1", "embers");

    // 1. Default ready recipes
    for (const clip of [sparkle, coins]) {
      const endState = maxOpacityAtEnd(clip);
      expect(
        endState.maxOpacity,
        `${clip.name} at length-1`,
      ).toBeLessThanOrEqual(0.05);
    }

    // 2. Sparkle pushed to minimum lasts
    const sparkleCtl = readEffectControls(sparkle);
    const sparkleShort = applyEffectControl(sparkle, {
      kind: "lasts",
      seconds: 0.4,
    });
    expect(sparkleShort.length).toBeGreaterThanOrEqual(
      sparkle.recipe.kind === "particles"
        ? minLastsMsForRecipe(sparkle.recipe)
        : 0,
    );
    expect(sparkleCtl.minLastsSec).toBeGreaterThanOrEqual(1);
    expect(maxOpacityAtEnd(sparkleShort).maxOpacity).toBeLessThanOrEqual(0.05);

    // 3. Coins pushed to 1 s
    const coinsShort = applyEffectControl(coins, { kind: "lasts", seconds: 1 });
    expect(coinsShort.length).toBeGreaterThanOrEqual(
      coins.recipe.kind === "particles" ? minLastsMsForRecipe(coins.recipe) : 0,
    );
    expect(maxOpacityAtEnd(coinsShort).maxOpacity).toBeLessThanOrEqual(0.05);

    // 4. Embers with Keeps going turned off
    const embersOnce = applyEffectControl(embers, {
      kind: "keeps-going",
      value: false,
      restoreLengthMs: 3000,
    });
    expect(embersOnce.length).toBeGreaterThanOrEqual(
      embers.recipe.kind === "particles"
        ? minLastsMsForRecipe(embers.recipe)
        : 0,
    );
    expect(maxOpacityAtEnd(embersOnce).maxOpacity).toBeLessThanOrEqual(0.05);

    // 5. Slowing speed pulls length up only as far as needed so pieces still fade out cleanly
    const coinsSlow = applyEffectControl(coins, { kind: "speed", value: 40 });
    expect(coinsSlow.length).toBeGreaterThan(coins.length ?? 0);
    expect(maxOpacityAtEnd(coinsSlow).maxOpacity).toBeLessThanOrEqual(0.05);
  });

  it("point 3: base + control values restore exact base on 100 -> 0 -> 100 and never silently corrupt asymmetric recipes", () => {
    const asymmetric = deepFreeze<LiveEffect>({
      kind: "effect",
      id: "asym-1",
      name: "asym-coins",
      place: { kind: "element", id: "reel-frame" },
      length: 3000,
      recipe: {
        kind: "particles",
        emission: { kind: "stream", rate: 25, duration: 500 },
        life: [1400, 2000],
        speed: [80, 140],
        angle: [-2, -1],
        drag: 0.2,
        gravity: 2,
        spin: [2, 6],
        spread: [12, 6],
        size: [
          [0, 24],
          [1, 24],
        ],
        opacity: [
          [0, 1],
          [1, 0],
        ],
        color: [
          [0, 0xfff4e6],
          [1, 0xffc53a],
        ],
        sprite: { kind: "shape", shape: "coin" },
      },
    });

    const ctl = readEffectControls(asymmetric);
    expect(ctl.kind).toBe("particles");
    if (ctl.kind !== "particles") throw new Error("expected particles");

    // Asymmetric spin [2, 6] is disabled with a reason rather than silently flipped to [-6, 6]
    expect(ctl.disabled.spin).toBeTruthy();
    // Independent emission duration 500 ms disables keepsGoing & lasts with a reason
    expect(ctl.disabled.keepsGoing).toBeTruthy();
    expect(ctl.disabled.lasts).toBeTruthy();

    // Speed 40% reads back as 40% (never flips rising/falling even with gravity=2!)
    const base = createEffectBase(asymmetric);
    const risingBefore = isRisingParticles(asParticles(asymmetric));
    const slowed = buildEffectFromBase(base, { speedPct: 40 });
    expect(isRisingParticles(asParticles(slowed))).toBe(risingBefore);
    const slowedCtl = readEffectControls(slowed);
    expect(slowedCtl.kind).toBe("particles");
    if (slowedCtl.kind === "particles") {
      expect(slowedCtl.speedPct).toBe(40);
    }

    // Returning speed back to base restores exact base recipe
    const restored = buildEffectFromBase(base, { speedPct: ctl.speedPct });
    expect(restored).toEqual(asymmetric);
  });

  it("point 4: place changes, sprite changes, and all colors (including Cream and Black) keep exact shown values", () => {
    const coins = deepFreeze(createReadyEffect("coins", "c1", "coins"));
    const coinsCtl = readEffectControls(coins);
    expect(coinsCtl.kind).toBe("particles");
    if (coinsCtl.kind !== "particles") throw new Error("expected particles");

    // Moving coins from screen to reel (0,0) keeps Width at 90% and enabled (never disabled 750%!)
    const onReel = changeEffectPlace(coins, {
      kind: "reel",
      column: 0,
      row: 0,
    });
    const onReelCtl = readEffectControls(onReel);
    expect(onReelCtl.kind).toBe("particles");
    if (onReelCtl.kind === "particles") {
      expect(onReelCtl.widthPct).toBe(coinsCtl.widthPct);
      expect(onReelCtl.disabled.width).toBeUndefined();
    }
    // Moving back to screen restores original spread
    const backToScreen = changeEffectPlace(onReel, { kind: "screen" });
    expect(backToScreen.recipe).toEqual(coins.recipe);

    // Changing coin -> circle keeps Size at 100% and enabled (never disabled 360%!)
    const asCircle = changeEffectSprite(coins, {
      kind: "shape",
      shape: "circle",
    });
    const asCircleCtl = readEffectControls(asCircle);
    expect(asCircleCtl.kind).toBe("particles");
    if (asCircleCtl.kind === "particles") {
      expect(asCircleCtl.sizePct).toBe(coinsCtl.sizePct);
      expect(asCircleCtl.disabled.size).toBeUndefined();
    }

    // Cream (#fff4e6) on coins and Black (#000000) on sparkle read back as the exact chosen color
    const sparkle = deepFreeze(createReadyEffect("sparkle", "s1", "sparkle"));
    for (const [clip, targetColor] of [
      [coins, 0xfff4e6],
      [coins, 0x000000],
      [coins, 0xffffff],
      [coins, 0xff6f9f],
      [sparkle, 0x000000],
      [sparkle, 0xfff4e6],
      [sparkle, 0x56c2ff],
    ] as const) {
      const updated = applyEffectControl(clip, {
        kind: "color",
        color: targetColor,
      });
      const ctl = readEffectControls(updated);
      expect(ctl.color).toBe(targetColor);
      if (updated.recipe.kind === "particles") {
        expect(strongestColorFromRamp(updated.recipe.color)).toBe(targetColor);
      }
    }
  });

  it("point 12 (all 12 core rules): verifies exact recipe values between ends, other controls unchanged, and exact base restoration", () => {
    const coins = deepFreeze(createReadyEffect("coins", "c1", "coins"));
    const sparkle = deepFreeze(createReadyEffect("sparkle", "s1", "sparkle"));
    const embers = deepFreeze(createReadyEffect("embers", "e1", "embers"));
    const sheen = deepFreeze(createReadyEffect("sheen", "sh1", "sheen"));
    const glow = deepFreeze(createReadyEffect("glow", "g1", "glow"));

    // Rule 1, 2, 3, 4: Speed scales velocity by f, drag by f, gravity by f^2, life by 1/f
    {
      const base = createEffectBase(coins);
      const r0 = asParticles(coins);
      const faster = buildEffectFromBase(base, { speedPct: 160 });
      const r1 = asParticles(faster);
      const f = 1.6;
      expect(r1.speed[0]).toBeCloseTo(r0.speed[0] * f, 4);
      expect(r1.speed[1]).toBeCloseTo(r0.speed[1] * f, 4);
      expect(r1.drag).toBeCloseTo(r0.drag * f, 4);
      expect(r1.gravity).toBeCloseTo(r0.gravity * f * f, 4);
      expect(r1.life[0]).toBeCloseTo(r0.life[0] / f, 4);
      expect(r1.life[1]).toBeCloseTo(r0.life[1] / f, 4);
      const c1 = readEffectControls(faster);
      expect(c1.kind).toBe("particles");
      if (c1.kind === "particles") {
        expect(c1.speedPct).toBe(160);
        expect(c1.amount).toBe(34);
        expect(c1.widthPct).toBe(90);
        expect(c1.spinPct).toBe(100);
        expect(c1.sizePct).toBe(100);
      }
      expect(buildEffectFromBase(base, { speedPct: 100 })).toEqual(coins);
    }

    // Rule 5: Width scales horizontal spread on screen (keeping height) and both axes + cone on non-screen
    {
      const base = createEffectBase(coins);
      const narrow = buildEffectFromBase(base, { widthPct: 45 });
      const r0 = asParticles(coins);
      const r1 = asParticles(narrow);
      expect(r1.spread?.[0]).toBeCloseTo((r0.spread?.[0] ?? 0) * 0.5, 4);
      expect(r1.spread?.[1]).toBeCloseTo(r0.spread?.[1] ?? 0, 4);
      const c1 = readEffectControls(narrow);
      if (c1.kind === "particles") {
        expect(c1.widthPct).toBe(45);
        expect(c1.amount).toBe(34);
        expect(c1.speedPct).toBe(100);
        expect(c1.spinPct).toBe(100);
        expect(c1.sizePct).toBe(100);
      }
      expect(buildEffectFromBase(base, { widthPct: 90 })).toEqual(coins);

      const spBase = createEffectBase(sparkle);
      const spWide = buildEffectFromBase(spBase, { widthPct: 120 });
      const sp0 = asParticles(sparkle);
      const sp1 = asParticles(spWide);
      expect(sp1.spread?.[0]).toBeCloseTo((sp0.spread?.[0] ?? 0) * 2, 4);
      expect(sp1.spread?.[1]).toBeCloseTo((sp0.spread?.[1] ?? 0) * 2, 4);
      expect(buildEffectFromBase(spBase, { widthPct: 60 })).toEqual(sparkle);
    }

    // Rule 6: Burst amount updates emission.count cleanly between ends
    {
      const base = createEffectBase(sparkle);
      const more = buildEffectFromBase(base, { amount: 37 });
      const r1 = asParticles(more);
      expect(r1.emission).toEqual({ kind: "burst", count: 37, duration: 300 });
      const c1 = readEffectControls(more);
      if (c1.kind === "particles") {
        expect(c1.amount).toBe(37);
        expect(c1.widthPct).toBe(60);
        expect(c1.sizePct).toBe(100);
      }
      expect(buildEffectFromBase(base, { amount: 22 })).toEqual(sparkle);
    }

    // Rule 7: Stream amount updates emission.rate and respects 400 cap
    {
      const base = createEffectBase(embers);
      const mid = buildEffectFromBase(base, { amount: 47 });
      const r1 = asParticles(mid);
      expect(r1.emission.kind).toBe("stream");
      if (r1.emission.kind === "stream") {
        expect(r1.emission.rate).toBe(47);
      }
      expect(maxStreamRateForRecipe(r1)).toBe(Math.floor(400_000 / r1.life[1]));
      expect(buildEffectFromBase(base, { amount: 26 })).toEqual(embers);
    }

    // Rule 8: Lasts updates clip.length and keeps stream emission.duration = length - life[1]
    {
      const base = createEffectBase(coins);
      const longer = buildEffectFromBase(base, { lastsMs: 5200 });
      expect(longer.length).toBe(5200);
      const r1 = asParticles(longer);
      expect(r1.emission.kind).toBe("stream");
      if (r1.emission.kind === "stream") {
        expect(r1.emission.duration).toBe(5200 - r1.life[1]);
      }
      expect(maxOpacityAtEnd(longer).maxOpacity).toBeLessThanOrEqual(0.05);
      expect(buildEffectFromBase(base, { lastsMs: 3600 })).toEqual(coins);
    }

    // Rule 9: Sheen angle updates recipe.angle in radians
    {
      const base = createEffectBase(sheen);
      const s0 = asSheen(sheen);
      const tilted = buildEffectFromBase(base, { angleDeg: -27 });
      const s1 = asSheen(tilted);
      expect(s1.angle).toBeCloseTo((-27 * Math.PI) / 180, 6);
      expect(s1.width).toBe(s0.width);
      expect(s1.opacity).toBe(s0.opacity);
      expect(s1.period).toBe(s0.period);
      expect(buildEffectFromBase(base, { angleDeg: 20 })).toEqual(sheen);
    }

    // Rule 10: Sheen width updates recipe.width
    {
      const base = createEffectBase(sheen);
      const wider = buildEffectFromBase(base, { sheenWidthPct: 33 });
      expect(asSheen(wider).width).toBeCloseTo(0.33, 6);
      const c1 = readEffectControls(wider);
      if (c1.kind === "sheen") {
        expect(c1.widthPct).toBe(33);
        expect(c1.angleDeg).toBe(20);
        expect(c1.strengthPct).toBe(60);
        expect(c1.everySec).toBe(2.5);
      }
      expect(buildEffectFromBase(base, { sheenWidthPct: 12 })).toEqual(sheen);
    }

    // Rule 11: Glow reach updates recipe.radius
    {
      const base = createEffectBase(glow);
      const g0 = asGlow(glow);
      const wideGlow = buildEffectFromBase(base, { reachPx: 85 });
      const g1 = asGlow(wideGlow);
      expect(g1.radius).toBe(85);
      expect(g1.opacity).toBe(g0.opacity);
      expect(g1.color).toBe(g0.color);
      expect(g0.radius).toBe(60);
      expect(buildEffectFromBase(base, { reachPx: 60 })).toEqual(glow);
    }

    // Rule 12: Particle color actually changes recipe.color stops and strongest color
    {
      const base = createEffectBase(coins);
      const rose = buildEffectFromBase(base, { color: 0xff6f9f });
      const r0 = asParticles(coins);
      const r1 = asParticles(rose);
      expect(r1.color).not.toEqual(r0.color);
      expect(strongestColorFromRamp(r1.color)).toBe(0xff6f9f);
      expect(readEffectControls(rose).color).toBe(0xff6f9f);
      expect(buildEffectFromBase(base, { color: 0xffc53a })).toEqual(coins);
    }

    // Also verify Spin 100 -> 0 -> 100 and Size 100 -> 145 -> 100 restore exact base
    {
      const base = createEffectBase(coins);
      const spinZero = buildEffectFromBase(base, { spinPct: 0 });
      expect(asParticles(spinZero).spin).toEqual([0, 0]);
      expect(buildEffectFromBase(base, { spinPct: 100 })).toEqual(coins);

      const big = buildEffectFromBase(base, { sizePct: 145 });
      const maxSz = Math.max(...asParticles(big).size.map(([, v]) => v));
      expect(maxSz).toBeCloseTo(
        1.45 * standardSizeForSprite({ kind: "shape", shape: "coin" }),
        4,
      );
      expect(buildEffectFromBase(base, { sizePct: 100 })).toEqual(coins);
    }
  });

  it("round-trips controls on the ready recipes and both sample games without changing the Spread rule", () => {
    for (const clip of allEffects) {
      const base = createEffectBase(clip);
      const ctl = base.controls;
      const tests: Array<{
        readonly label: string;
        readonly end: EffectControlValues;
        readonly back: EffectControlValues;
        readonly changedKeys: readonly string[];
      }> = [];
      if (ctl.kind === "particles") {
        if (!ctl.disabled.amount) {
          const maxAmt = ctl.emissionKind === "stream" ? ctl.amountMax : 60;
          tests.push(
            {
              label: "amount-min",
              end: { amount: 5 },
              back: { amount: ctl.amount },
              changedKeys: ["amount", "atLimit"],
            },
            {
              label: "amount-max",
              end: { amount: maxAmt },
              back: { amount: ctl.amount },
              changedKeys: ["amount", "atLimit"],
            },
          );
        }
        if (!ctl.disabled.speed && ctl.emissionKind === "stream") {
          tests.push(
            {
              label: "speed-min",
              end: { speedPct: 40 },
              back: { speedPct: ctl.speedPct },
              changedKeys: [
                "speedPct",
                "amount",
                "amountMax",
                "atLimit",
                "lastsSec",
                "minLastsSec",
              ],
            },
            {
              label: "speed-max",
              end: { speedPct: 200 },
              back: { speedPct: ctl.speedPct },
              changedKeys: ctl.keepsGoing
                ? [
                    "speedPct",
                    "amountMax",
                    "atLimit",
                    "minLastsSec",
                    "lastsSec",
                  ]
                : ["speedPct", "amountMax", "atLimit", "minLastsSec"],
            },
          );
        }
        if (!ctl.disabled.width) {
          tests.push(
            {
              label: "width-min",
              end: { widthPct: 10 },
              back: { widthPct: ctl.widthPct },
              changedKeys: ["widthPct"],
            },
            {
              label: "width-max",
              end: { widthPct: 120 },
              back: { widthPct: ctl.widthPct },
              changedKeys: ["widthPct"],
            },
          );
        }
        if (
          !ctl.disabled.spin &&
          ctl.emissionKind === "stream" &&
          !ctl.rising
        ) {
          tests.push(
            {
              label: "spin-min",
              end: { spinPct: 0 },
              back: { spinPct: ctl.spinPct },
              changedKeys: ["spinPct"],
            },
            {
              label: "spin-max",
              end: { spinPct: 200 },
              back: { spinPct: ctl.spinPct },
              changedKeys: ["spinPct"],
            },
          );
        }
        if (!ctl.disabled.size) {
          tests.push(
            {
              label: "size-min",
              end: { sizePct: 40 },
              back: { sizePct: ctl.sizePct },
              changedKeys: ["sizePct"],
            },
            {
              label: "size-max",
              end: { sizePct: 200 },
              back: { sizePct: ctl.sizePct },
              changedKeys: ["sizePct"],
            },
          );
        }
        tests.push({
          label: "color",
          end: { color: 0x56c2ff },
          back: { color: ctl.color },
          changedKeys: ["color"],
        });
      } else if (ctl.kind === "sheen") {
        if (!ctl.disabled.angle) {
          tests.push(
            {
              label: "angle-min",
              end: { angleDeg: -60 },
              back: { angleDeg: ctl.angleDeg },
              changedKeys: ["angleDeg"],
            },
            {
              label: "angle-max",
              end: { angleDeg: 60 },
              back: { angleDeg: ctl.angleDeg },
              changedKeys: ["angleDeg"],
            },
          );
        }
        if (!ctl.disabled.width) {
          tests.push(
            {
              label: "width-min",
              end: { sheenWidthPct: 2 },
              back: { sheenWidthPct: ctl.widthPct },
              changedKeys: ["widthPct"],
            },
            {
              label: "width-max",
              end: { sheenWidthPct: 50 },
              back: { sheenWidthPct: ctl.widthPct },
              changedKeys: ["widthPct"],
            },
          );
        }
        tests.push(
          {
            label: "strength-min",
            end: { strengthPct: 0 },
            back: { strengthPct: ctl.strengthPct },
            changedKeys: ["strengthPct"],
          },
          {
            label: "strength-max",
            end: { strengthPct: 100 },
            back: { strengthPct: ctl.strengthPct },
            changedKeys: ["strengthPct"],
          },
        );
        if (!ctl.disabled.every) {
          tests.push(
            {
              label: "every-min",
              end: { everySec: 0.5 },
              back: { everySec: ctl.everySec },
              changedKeys: ["everySec"],
            },
            {
              label: "every-max",
              end: { everySec: 8 },
              back: { everySec: ctl.everySec },
              changedKeys: ["everySec"],
            },
          );
        }
        tests.push({
          label: "color",
          end: { color: 0xff6f9f },
          back: { color: ctl.color },
          changedKeys: ["color"],
        });
      } else {
        if (!ctl.disabled.reach) {
          tests.push(
            {
              label: "reach-min",
              end: { reachPx: 5 },
              back: { reachPx: ctl.reachPx },
              changedKeys: ["reachPx"],
            },
            {
              label: "reach-max",
              end: { reachPx: 200 },
              back: { reachPx: ctl.reachPx },
              changedKeys: ["reachPx"],
            },
          );
        }
        tests.push(
          {
            label: "strength-min",
            end: { strengthPct: 0 },
            back: { strengthPct: ctl.strengthPct },
            changedKeys: ["strengthPct"],
          },
          {
            label: "strength-max",
            end: { strengthPct: 100 },
            back: { strengthPct: ctl.strengthPct },
            changedKeys: ["strengthPct"],
          },
          {
            label: "color",
            end: { color: 0x73e29a },
            back: { color: ctl.color },
            changedKeys: ["color"],
          },
        );
      }
      for (const { label, end, back, changedKeys } of tests) {
        const edited = buildEffectFromBase(base, end);
        expect(edited.id, `${clip.name}:${label}`).toBe(clip.id);
        if (clip.recipe.kind === "particles") {
          const recipe = asParticles(edited);
          const [slow, fast] = clip.recipe.speed;
          const [editedSlow, editedFast] = recipe.speed;
          expect(recipe.emission.kind).toBe(clip.recipe.emission.kind);
          expect(editedSlow > 0).toBe(slow > 0);
          expect(editedFast > 0).toBe(fast > 0);
          expect(editedFast * slow).toBeCloseTo(fast * editedSlow, 6);
          if (
            (label === "width-min" || label === "width-max") &&
            clip.id !== "fx-burst"
          ) {
            expect(recipe.speed).toEqual(clip.recipe.speed);
            if (editedSlow > 0)
              expect(editedFast / editedSlow).toBeLessThan(15.625);
          }
        }
        const editedCtl = readEffectControls(edited);
        const allowed = new Set([...changedKeys, "disabled"]);
        const editedEntries = new Map<string, unknown>(
          Object.entries(editedCtl),
        );
        for (const [key, expectedVal] of Object.entries(ctl)) {
          if (allowed.has(key)) continue;
          expect(
            editedEntries.get(key),
            `${clip.name}:${label} kept ${key}`,
          ).toEqual(expectedVal);
        }
        const restored = buildEffectFromBase(base, back);
        expect(restored, `${clip.name}:${label} restore`).toEqual(clip);
      }
    }
  });

  it("holds invariants across 1,000 seeded random recipes (including asymmetric spin/angle, small gravity, independent durations)", () => {
    const rng = mulberry32(20261229);
    for (let i = 0; i < 1000; i += 1) {
      const clip = deepFreeze(makeSeededRandomRecipe(rng, i));
      const snapshot = JSON.stringify(clip);
      const base = createEffectBase(clip);
      const ctl = base.controls;
      expect(ctl.kind).toBe("particles");
      if (ctl.kind !== "particles") continue;

      // 0. No control changed returns byte-for-byte identical clip; changing Size alone changes ONLY recipe.size
      expect(buildEffectFromBase(base, {})).toEqual(clip);
      if (!ctl.disabled.size) {
        const sized = buildEffectFromBase(base, { sizePct: 130 });
        expect({
          ...sized,
          recipe: { ...asParticles(sized), size: asParticles(clip).size },
        }).toEqual(clip);
      }

      // 1. Speed never flips rising/falling and reads back accurately when enabled
      if (!ctl.disabled.speed && ctl.emissionKind === "stream") {
        const risingBefore = isRisingParticles(asParticles(clip));
        const s40 = buildEffectFromBase(base, { speedPct: 40 });
        expect(isRisingParticles(asParticles(s40))).toBe(risingBefore);
        const s40Ctl = readEffectControls(s40);
        if (s40Ctl.kind === "particles") {
          expect(s40Ctl.speedPct).toBe(40);
        }
        expect(buildEffectFromBase(base, { speedPct: ctl.speedPct })).toEqual(
          clip,
        );
      }

      // 2. Spin never silently loses asymmetric signs; enabled spin round-trips 100 -> 0 -> base
      const rawSpin = asParticles(clip).spin;
      if (Math.abs(rawSpin[0] + rawSpin[1]) > 1e-4) {
        expect(ctl.disabled.spin).toBeTruthy();
      } else if (!ctl.disabled.spin) {
        if (ctl.spinPct > 0) {
          const zeroed = buildEffectFromBase(base, { spinPct: 0 });
          expect(asParticles(zeroed).spin).toEqual([0, 0]);
        } else {
          const spun = buildEffectFromBase(base, { spinPct: 50 });
          expect(asParticles(spun).spin).toEqual([-3, 3]);
        }
        expect(buildEffectFromBase(base, { spinPct: ctl.spinPct })).toEqual(
          clip,
        );
      }

      // 3. Width when enabled round-trips cleanly back to exact base (angle never corrupted)
      if (!ctl.disabled.width) {
        const w10 = buildEffectFromBase(base, { widthPct: 10 });
        const w120 = buildEffectFromBase(base, { widthPct: 120 });
        expect(w10.recipe.kind).toBe("particles");
        expect(w120.recipe.kind).toBe("particles");
        expect(buildEffectFromBase(base, { widthPct: ctl.widthPct })).toEqual(
          clip,
        );
      }

      // 4. Color shift always makes chosen color the strongest color
      const targetColor =
        i % 3 === 0 ? 0xfff4e6 : i % 3 === 1 ? 0x000000 : 0xff6f9f;
      const recolored = buildEffectFromBase(base, { color: targetColor });
      expect(readEffectControls(recolored).color).toBe(targetColor);

      // 5. Place change keeps Width % and never silently disables it
      if (!ctl.disabled.width) {
        const moved = changeEffectPlace(clip, {
          kind: "reel",
          column: 0,
          row: 0,
        });
        const movedCtl = readEffectControls(moved);
        if (movedCtl.kind === "particles") {
          expect(movedCtl.widthPct).toBe(ctl.widthPct);
        }
      }

      // 6. Sprite change keeps Size %
      if (!ctl.disabled.size) {
        const swapped = changeEffectSprite(clip, {
          kind: "shape",
          shape: "circle",
        });
        const swappedCtl = readEffectControls(swapped);
        if (swappedCtl.kind === "particles") {
          expect(swappedCtl.sizePct).toBe(ctl.sizePct);
        }
      }

      // 7. Original frozen clip was never mutated
      expect(JSON.stringify(clip)).toBe(snapshot);
    }
  });

  it("shifts color ramps while preserving lighter and darker stops", () => {
    const ramp: [number, number][] = [
      [0, 0xfff4e6],
      [1, 0xffc53a],
    ];
    expect(strongestColorFromRamp(ramp)).toBe(0xffc53a);
    const shifted = shiftColorRamp(ramp, 0xff6f9f);
    expect(shifted[1]?.[1]).toBe(0xff6f9f);
    const lum = (c: number) => ((c >> 16) & 255) + ((c >> 8) & 255) + (c & 255);
    const first = shifted[0];
    const second = shifted[1];
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    if (first && second) {
      expect(lum(first[1])).toBeGreaterThan(lum(second[1]));
    }
  });

  it("uses landscape output width for screen Width % and full scene height for embers", () => {
    const wideSize = { width: 1920, height: 1080 };
    const wideCoins = deepFreeze(
      createReadyEffect("coins", "c-wide", "coins", wideSize),
    );
    expect(asParticles(wideCoins).spread).toEqual([1728, 1080]);
    const wideCtl = readEffectControls(wideCoins, wideSize.width);
    expect(wideCtl.kind).toBe("particles");
    if (wideCtl.kind === "particles") {
      expect(wideCtl.widthPct).toBe(90);
    }
    const onReel = changeEffectPlace(
      wideCoins,
      { kind: "reel", column: 1, row: 1 },
      wideSize.width,
    );
    const onReelCtl = readEffectControls(onReel, wideSize.width);
    if (onReelCtl.kind === "particles") {
      expect(onReelCtl.widthPct).toBe(90);
    }
    const backToScreen = changeEffectPlace(
      onReel,
      { kind: "screen" },
      wideSize.width,
    );
    expect(backToScreen.recipe).toEqual(wideCoins.recipe);

    // Embers spawn across the full height and reach ~104 in the air after 4.4 s
    const embers = createReadyEffect("embers", "e-full", "embers", {
      width: 1280,
      height: 720,
    });
    expect(asParticles(embers).spread).toEqual([1152, 720]);
    const doc = MotionDocument.parse({
      schemaVersion: 1,
      rigs: [],
      clips: [embers],
    });
    const parsed = doc.clips[0];
    expect(parsed).toBeDefined();
    if (parsed) {
      const m = momentAt(doc, parsed, 4800);
      expect(m?.kind).toBe("effect");
      if (m?.kind === "effect" && m.recipe.kind === "particles") {
        expect(m.recipe.particles.length).toBeGreaterThanOrEqual(95);
        expect(m.recipe.particles.length).toBeLessThanOrEqual(115);
        const ys = m.recipe.particles.map((p) => p.y);
        expect(Math.min(...ys)).toBeLessThan(-100);
        expect(Math.max(...ys)).toBeGreaterThan(150);
      }
    }
  });

  it("review-2 point 1: cap never rewrites valid recipes, uses player peak formula, and untouched fields stay byte-for-byte identical", () => {
    // Case 1: Embers with life 8,000, length 9,000, 80/s for 1,000 ms (peak 80 <= 400).
    // Changing Size alone must NOT rewrite emission.rate (stays 80) or emission.duration (stays 1000).
    const shortBurstEmbers = deepFreeze<LiveEffect>({
      ...createReadyEffect("embers", "e-short", "embers"),
      length: 9000,
      recipe: {
        ...asParticles(createReadyEffect("embers", "e-short", "embers")),
        life: [7000, 8000],
        emission: { kind: "stream", rate: 80, duration: 1000 },
      },
    });
    const resized = applyEffectControl(shortBurstEmbers, {
      kind: "size",
      value: 150,
    });
    expect(asParticles(resized).emission).toEqual({
      kind: "stream",
      rate: 80,
      duration: 1000,
    });
    expect(resized.length).toBe(9000);
    expect(buildEffectFromBase(createEffectBase(shortBurstEmbers), {})).toEqual(
      shortBurstEmbers,
    );

    // Case 2: Finite length just over life (duration = 10 ms) stays 10 ms when nothing or Size changes.
    const tinyEmit = deepFreeze<LiveEffect>({
      ...createReadyEffect("coins", "c-tiny", "coins"),
      length: 2010,
      recipe: {
        ...asParticles(createReadyEffect("coins", "c-tiny", "coins")),
        life: [1400, 2000],
        emission: { kind: "stream", rate: 20, duration: 10 },
      },
    });
    expect(buildEffectFromBase(createEffectBase(tinyEmit), {})).toEqual(
      tinyEmit,
    );
    const tinyResized = applyEffectControl(tinyEmit, {
      kind: "size",
      value: 120,
    });
    expect(asParticles(tinyResized).emission).toEqual({
      kind: "stream",
      rate: 20,
      duration: 10,
    });

    // Case 3: Long life with small fractional rate (life 500,000, rate 0.5 -> peak 250 <= 400).
    // Must stay valid (> 0), never rewritten to 0, even when Size changes or speed slows to 50% (peak 500 -> rate capped to 0.4 > 0).
    const slowLong = deepFreeze<LiveEffect>({
      ...createReadyEffect("embers", "e-long", "embers"),
      length: null,
      recipe: {
        ...asParticles(createReadyEffect("embers", "e-long", "embers")),
        life: [500_000, 500_000],
        emission: { kind: "stream", rate: 0.5 },
      },
    });
    const slowLongResized = applyEffectControl(slowLong, {
      kind: "size",
      value: 125,
    });
    expect(asParticles(slowLongResized).emission).toEqual({
      kind: "stream",
      rate: 0.5,
    });
    expect(() =>
      MotionDocument.parse({
        schemaVersion: 1,
        rigs: [],
        clips: [slowLongResized],
      }),
    ).not.toThrow();

    // Case 4: New embers with Keeps going off, 80/s, then 40% speed:
    // emission.duration is 100 ms so peak = 80 * 0.1 = 8 <= 400 — rate must stay 80, NOT cut to 36!
    const e0 = createReadyEffect("embers", "e-fin", "embers");
    const e1 = applyEffectControl(e0, {
      kind: "keeps-going",
      value: false,
      restoreLengthMs: 3000,
    });
    const e2 = applyEffectControl(e1, { kind: "amount", value: 80 });
    const e3 = applyEffectControl(e2, { kind: "speed", value: 40 });
    const em3 = asParticles(e3).emission;
    expect(em3.kind).toBe("stream");
    if (em3.kind === "stream") {
      expect(em3.rate).toBe(80);
    }
    expect(() =>
      MotionDocument.parse({ schemaVersion: 1, rigs: [], clips: [e3] }),
    ).not.toThrow();

    // Case 5: Fractional rates and durations stay valid under schema when slowed
    const fracClip = deepFreeze<LiveEffect>({
      ...createReadyEffect("embers", "e-frac", "embers"),
      length: 5500,
      recipe: {
        ...asParticles(createReadyEffect("embers", "e-frac", "embers")),
        life: [3600, 4400],
        emission: { kind: "stream", rate: 75.5, duration: 1100 },
      },
    });
    expect(buildEffectFromBase(createEffectBase(fracClip), {})).toEqual(
      fracClip,
    );
    const fracSlow = applyEffectControl(fracClip, { kind: "speed", value: 40 });
    expect(() =>
      MotionDocument.parse({ schemaVersion: 1, rigs: [], clips: [fracSlow] }),
    ).not.toThrow();
  });

  it("generates free effect names", () => {
    expect(freeEffectName([], "coins")).toBe("coins");
    expect(freeEffectName(["coins"], "coins")).toBe("coins 2");
    expect(freeEffectName(["Coins", "coins 2"], "coins")).toBe("coins 3");
  });
});
