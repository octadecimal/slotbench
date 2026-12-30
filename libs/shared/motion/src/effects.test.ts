import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { BlurFilter, Container, Matrix, Texture } from "pixi.js";
import { describe, expect, it, vi } from "vitest";
import {
  defaultSeed,
  momentAt,
  problems,
  readMotion,
  type Movement,
  type LiveEffect,
  type Frames,
  type Sequence,
  type Rig,
  type Pose,
} from "./index.js";
import { drawMovement } from "./moment.js";
import { fitRigTransform } from "./pixi/glow.js";
import { playMotion } from "./pixi/index.js";

it("resolves effect and frames game places and seeds standalone and block effects alike", () => {
  const game = { kind: "game" } as const;
  const position = { column: 1, row: 2 };
  const reel = { kind: "reel", ...position } as const;
  const effect = { ...coins, place: game };
  const animation = { ...frames, place: game };
  const refusal = { kind: "refused", reason: "missing-position" };
  expect(momentAt(motion, effect, 800)).toEqual(refusal);
  expect(momentAt(motion, animation, 50)).toEqual(refusal);
  const effectMoment = momentAt(motion, effect, 800, { position });
  expect(effectMoment).toMatchObject({ kind: "effect", place: reel });
  expect(effectMoment).toEqual(
    momentAt(motion, effect, 800, {
      position,
      seed: defaultSeed(effect.id, game, position),
    }),
  );
  expect(momentAt(motion, animation, 50, { position })).toMatchObject({
    kind: "frames",
    place: reel,
  });

  const sequence: Sequence = {
    kind: "sequence",
    id: "win",
    name: "win",
    length: 6000,
    markers: [],
    blocks: [
      { id: "effect", clipId: coins.id, start: 100, length: 5000, place: game },
      {
        id: "frames",
        clipId: frames.id,
        start: 100,
        length: 5000,
        place: game,
      },
    ],
  };
  const input = { ...motion, clips: [coins, frames] };
  expect(momentAt(input, sequence, 0)).toEqual(refusal);
  expect(momentAt(input, sequence, 900, { position })).toMatchObject({
    blocks: [
      { place: reel, moment: effectMoment },
      { place: reel, moment: { kind: "frames", place: reel } },
    ],
  });
  expect(momentAt(input, sequence, 4300, { position })).toEqual({
    kind: "sequence",
    blocks: [],
  });
});

const place = { kind: "screen" } as const;
const frames: Frames = {
  kind: "frames",
  id: "coin-spin",
  name: "Coin spin",
  place,
  length: 1000,
  sheet: "coin-sheet",
  count: 8,
  columns: 4,
  fps: 16,
  repeat: true,
};
const coins: LiveEffect = {
  kind: "effect",
  id: "coins",
  name: "Coin shower",
  place,
  length: 4000,
  recipe: {
    kind: "particles",
    emission: { kind: "stream", rate: 60, duration: 2300 },
    life: [800, 1600],
    speed: [160, 330],
    angle: [-2, -1],
    drag: 0.25,
    gravity: 560,
    spin: [-2, 2],
    spread: [150, 20],
    size: [
      [0, 10],
      [0.2, 24],
      [1, 20],
    ],
    opacity: [
      [0, 1],
      [1, 0],
    ],
    color: [
      [0, 0xfff6d8],
      [1, 0xffb52e],
    ],
    sprite: {
      kind: "frames",
      sheet: "coin-sheet",
      count: 8,
      columns: 4,
      fps: 16,
    },
  },
};
const motion = { schemaVersion: 1 as const, rigs: [], clips: [coins, frames] };
const recipe = {
  kind: "particles" as const,
  emission: { kind: "stream" as const, rate: 200 },
  life: [2000, 2000] as [number, number],
  speed: [10, 10] as [number, number],
  angle: [0, 0] as [number, number],
  spin: [0, 0] as [number, number],
  drag: 0,
  gravity: 0,
  size: [
    [0, 2],
    [1, 6],
  ] as [number, number][],
  opacity: [
    [0, 1],
    [1, 0],
  ] as [number, number][],
  color: [
    [0, 0x000000],
    [1, 0xffffff],
  ] as [number, number][],
  sprite: { kind: "shape" as const, shape: "star" as const },
};
const embers: LiveEffect = { ...coins, length: null, recipe };

function frameAt(clip: Frames, time: number) {
  const result = momentAt(motion, clip, time);
  return result?.kind === "frames" ? result.frame : undefined;
}
function particles(clip: LiveEffect, time: number, seed = 0) {
  const sampled = momentAt(motion, clip, time, { seed });
  const result = sampled?.kind === "effect" ? sampled.recipe : undefined;
  if (result?.kind !== "particles") throw new Error("Expected particles");
  return result;
}

describe("live effects", () => {
  it("round-trips one compact coin recipe and seeks with an explicit seed", () => {
    const parsed = readMotion(JSON.stringify(motion));
    expect(parsed).toEqual(motion);
    expect(problems(parsed)).toEqual([]);
    expect(gzipSync(JSON.stringify(coins.recipe)).byteLength).toBeLessThan(400);
    const times = [0, 400, 800, 2400, 4100];
    const at = (time: number, seed = 123) =>
      momentAt(parsed, coins, time, { seed });
    const expected = times.map((time) => at(time));
    expect(expected[2]).toMatchObject({ recipe: { kind: "particles" } });
    expect([2400, 400, 4100, 0, 800].map((time) => at(time))).toEqual([
      expected[3],
      expected[1],
      undefined,
      expected[0],
      expected[2],
    ]);
    expect(at(800, 456)).not.toEqual(expected[2]);
    expect(at(800, 0xffffffff)).not.toEqual(at(800, 0));
    for (const seed of [0.5, -1, 2 ** 32, NaN, Infinity]) {
      expect(() => at(800, seed)).toThrow(RangeError);
    }
  });

  it("samples only living births, with the same work after a day", () => {
    const sin = vi.spyOn(Math, "sin");
    try {
      for (const time of [60_000, 86_400_000]) {
        sin.mockClear();
        const result = particles(embers, time);
        expect(result.particles).toHaveLength(400);
        expect(sin).toHaveBeenCalledTimes(400);
        const last = result.particles.at(-1);
        expect(last).toMatchObject({ id: time / 5, x: 0, y: 0 });
        expect(result.particles[199]).toMatchObject({
          x: 10,
          size: 4,
          opacity: 0.5,
          color: 0x808080,
        });
      }
    } finally {
      sin.mockRestore();
    }
  });

  it("rejects recipes exceeding the live cap and invalid ranges or ramps", () => {
    for (const invalid of [
      { emission: { kind: "burst", count: 401 } },
      { emission: { kind: "stream", rate: 200.01 } },
      { life: [20, 10] },
      {
        opacity: [
          [0, 1],
          [0, 0],
        ],
      },
    ]) {
      expect(() =>
        readMotion({
          ...motion,
          clips: [{ ...embers, recipe: { ...recipe, ...invalid } }],
        }),
      ).toThrow();
    }
    expect(readMotion({ ...motion, clips: [embers] }).clips).toHaveLength(1);
  });

  it("shares the scene name scope across all places and sheet clips", () => {
    const fox = { kind: "element", id: "fox" } as const;
    const movement: Movement = {
      kind: "movement",
      id: "fox-move",
      name: coins.name,
      target: fox,
      length: 1000,
      strength: 1,
      hold: 0,
      easing: "even",
      bones: [],
    };
    const atFox = { ...coins, place: fox };
    const input = { ...motion, clips: [atFox, movement] };
    expect(problems(input).map(({ code }) => code)).toEqual(["missing-rig"]);
    expect(
      problems({
        ...input,
        clips: [
          ...input.clips,
          { ...coins, id: "other-coins" },
          { ...frames, name: coins.name },
        ],
      }).map(({ code }) => code),
    ).toEqual(["missing-rig", "duplicate-clip-name", "duplicate-clip-name"]);
  });

  it("includes exact births, excludes the cutoff, and keeps the oldest live particle after a day", () => {
    const stream = (
      rate: number,
      life: number,
      duration?: number,
    ): LiveEffect => ({
      ...embers,
      recipe: {
        ...recipe,
        emission: {
          kind: "stream",
          rate,
          ...(duration === undefined ? {} : { duration }),
        },
        life: [life, life],
      },
    });
    expect(particles(stream(3, 3000), 7000 / 3).particles.at(-1)).toMatchObject(
      { id: 7, x: 0 },
    );
    expect(
      particles(stream(19, 2000, 1000), 1000).particles.map(({ id }) => id),
    ).toEqual(Array.from({ length: 19 }, (_, id) => id));
    const capped = stream(60, 400_000 / 60);
    for (const [time, last] of [
      [86_400_033.33333331, 5_184_001],
      [86_400_033.33333333, 5_184_002],
    ] as const) {
      expect(particles(capped, time).particles.map(({ id }) => id)).toEqual(
        Array.from({ length: 400 }, (_, i) => last - 399 + i),
      );
    }

    const short = stream(1000, 2000, 200);
    expect(readMotion({ ...motion, clips: [short] }).clips).toEqual([short]);
    expect(particles(short, 500).particles).toHaveLength(200);
    expect(particles(short, 2200).particles).toHaveLength(0);
  });

  it("spreads a seeded burst and advances a picture from birth", () => {
    const burst: LiveEffect = {
      ...embers,
      recipe: {
        ...recipe,
        emission: { kind: "burst", count: 32, duration: 100 },
        sprite: { kind: "picture", pictureId: "petal" },
        angle: [Math.PI / 2, Math.PI / 2],
        spin: [2, 2],
        spread: [20, 30],
      },
    };
    expect(particles(burst, 0).particles).toEqual([]);
    expect(particles(burst, 50).particles.length).toBeGreaterThan(0);
    expect(particles(burst, 50).particles.length).toBeLessThan(32);
    const born = particles(burst, 100);
    const later = particles(burst, 350);
    expect(born.sprite).toEqual({ kind: "picture", pictureId: "petal" });
    expect(born.particles).toHaveLength(32);
    expect(born.particles.some(({ x }) => x !== 0)).toBe(true);
    for (const [i, { x, y, angle }] of born.particles.entries()) {
      const particle = later.particles[i]!;
      expect(particle.x).toBeCloseTo(x);
      expect(particle.y).toBeCloseTo(y + 2.5);
      expect(particle.angle).toBeCloseTo(angle + 0.5);
    }
  });

  it("repeats a particle sheet over the particle's own age", () => {
    const sheet = {
      kind: "frames",
      sheet: "coin-sheet",
      count: 8,
      columns: 4,
      fps: 50,
    } as const;
    const clip: LiveEffect = {
      ...embers,
      recipe: {
        ...recipe,
        emission: { kind: "stream", rate: 10 },
        sprite: sheet,
      },
    };
    expect(particles(clip, 120).sprite).toEqual(sheet);
    expect(particles(clip, 120).particles.map(({ frame }) => frame)).toEqual([
      6, 1,
    ]);
    expect(particles(clip, 160).particles.map(({ frame }) => frame)).toEqual([
      0, 3,
    ]);
  });

  it("plays a burst from birth and returns shader numbers without pictures", () => {
    const sparkle: LiveEffect = {
      ...coins,
      length: 500,
      recipe: {
        ...recipe,
        emission: { kind: "burst", count: 22 },
        life: [500, 500],
        gravity: 4,
        drag: 2,
      },
    };
    const sampled = momentAt(motion, sparkle, 250);
    const result = sampled?.kind === "effect" ? sampled.recipe : undefined;
    if (result?.kind !== "particles") throw new Error("Expected particles");
    expect(result.sprite).toEqual({ kind: "shape", shape: "star" });
    expect(result.particles).toHaveLength(22);
    expect(result.particles[0]?.x).toBeCloseTo(1.9673467);
    expect(result.particles[0]?.y).toBeCloseTo(0.1065307);
    const sheen: LiveEffect = {
      ...coins,
      recipe: {
        kind: "sheen",
        angle: 1,
        width: 0.2,
        color: 0xffffff,
        opacity: 0.5,
        period: 1000,
      },
    };
    expect(momentAt(motion, sheen, 1500)).toMatchObject({
      recipe: {
        kind: "sheen",
        angle: 1,
        width: 0.2,
        color: 0xffffff,
        opacity: 0.5,
        progress: 0.5,
      },
    });
    const glow: LiveEffect = {
      ...coins,
      recipe: { kind: "glow", color: 0xff0000, opacity: 0.7, radius: 20 },
    };
    expect(momentAt(motion, glow, 500)).toMatchObject({ recipe: glow.recipe });
    for (const clip of [sheen, glow]) {
      expect(momentAt(motion, clip, -1)).toBeUndefined();
      expect(momentAt(motion, clip, 4000)).toBeUndefined();
    }
  });

  it("bounds numeric inputs and samples finite values after a year", () => {
    const extreme = {
      ...recipe,
      emission: { kind: "stream", rate: 100_000 },
      life: [4, 4],
      gravity: -100_000,
      drag: 100_000,
      speed: [100_000, 100_000],
      spin: [-100_000, -100_000],
    };
    const input = (fields: object) => ({
      ...motion,
      clips: [{ ...embers, recipe: { ...extreme, ...fields } }],
    });
    const clip = readMotion(input({})).clips[0];
    if (clip?.kind !== "effect") throw new Error("Expected effect");
    const result = particles(clip, 365 * 24 * 60 * 60 * 1000);
    expect(result.particles).toHaveLength(400);
    expect(
      result.particles.every((p) => Object.values(p).every(Number.isFinite)),
    ).toBe(true);
    for (const fields of [
      { gravity: -100_001 },
      { drag: 100_001 },
      { life: [1, 3_600_001] },
      { angle: [0, 100_001] },
      { emission: { kind: "stream", rate: 100_001 } },
      {
        sprite: {
          kind: "frames",
          sheet: "coin-sheet",
          count: 4,
          columns: 5,
          fps: 60,
        },
      },
      {
        kind: "sheen",
        angle: 0,
        width: 1.01,
        color: 0xffffff,
        opacity: 1,
        period: 1000,
      },
    ])
      expect(() => readMotion(input(fields))).toThrow();
  });
});

describe("frames", () => {
  it("selects frames at exact boundaries and wraps only when requested", () => {
    const at = (time: number, repeat: boolean) =>
      frameAt({ ...frames, repeat }, time);
    expect(
      [-1, 0, 62.499, 62.5, 499.999, 500, 562.5].map((time) => at(time, true)),
    ).toEqual([undefined, 0, 0, 1, 7, 0, 1]);
    expect(at(500, false)).toBeUndefined();
    expect(at(499.999, false)).toBe(7);
    expect(at(1000, true)).toBeUndefined();
    expect(momentAt(motion, frames, 62.5)).toMatchObject({ columns: 4 });
  });

  it.each([
    [25, 1160],
    [50, 580],
    [100, 290],
  ])("advances at the exact final boundary at %i fps", (fps, end) => {
    const clip = { ...frames, count: 29, fps, length: 2000 };
    expect(frameAt(clip, end - 1)).toBe(28);
    expect(frameAt(clip, end)).toBe(0);
    expect(momentAt(motion, { ...clip, repeat: false }, end)).toBeUndefined();
  });

  it("validates sheet geometry and playback limits", () => {
    for (const fields of [
      { columns: 0 },
      { columns: 9 },
      { columns: 1.5 },
      { count: 1025 },
      { fps: 121 },
      { length: 3_600_001 },
    ]) {
      expect(() =>
        readMotion({ ...motion, clips: [{ ...frames, ...fields }] }),
      ).toThrow();
    }
  });

  it("uses no filter for particle effects (coins, sparkle, embers) and cleans up glow/sheen outline filters", () => {
    const noop = () => undefined;
    const grad = { addColorStop: noop };
    vi.stubGlobal("document", {
      createElement: () => ({
        width: 128,
        height: 128,
        getContext: () => ({
          createRadialGradient: () => grad,
          beginPath: noop,
          arc: noop,
          lineTo: noop,
          fill: noop,
          stroke: noop,
          fillStyle: "",
          strokeStyle: "",
          lineWidth: 1,
        }),
      }),
    });
    const origFrom = Texture.from;
    vi.spyOn(Texture, "from").mockImplementation(() => Texture.EMPTY);
    try {
      const art = new Container();
      const front = new Container();
      const demoScene = {
        projectId: "t",
        sceneId: "t",
        state: "built" as const,
        schemaVersion: 1 as const,
        revisionId: "1",
        layouts: {
          landscape: {
            size: { width: 800, height: 600 },
            safeArea: { x: 0, y: 0, width: 800, height: 600 },
            placements: {
              bg: {
                position: { x: 0, y: 0 },
                scaleX: 1,
                scaleY: 1,
                rotation: 0,
                visible: true,
                opacity: 1,
              },
              reels: {
                position: { x: 100, y: 100 },
                scaleX: 1,
                scaleY: 1,
                rotation: 0,
                visible: true,
                opacity: 1,
              },
            },
          },
        },
        grid: {
          columns: 1,
          rows: 1,
          opening: { x: 100, y: 100, width: 100, height: 100 },
          symbols: ["s"],
        },
        variants: [
          {
            id: "v",
            assetId: "v",
            sourceId: "v",
            crop: {
              source: { width: 64, height: 64 },
              region: { x: 0, y: 0, width: 64, height: 64 },
              output: { width: 64, height: 64 },
            },
            pivot: { x: 32, y: 32 },
          },
        ],
        symbols: [{ id: "s", name: "S", assetId: "v", variantId: "v" }],
        hierarchy: {
          roots: ["bg", "reels"],
          elements: [
            {
              id: "bg",
              kind: "background" as const,
              name: "BG",
              assetId: "v",
              variantId: "v",
            },
            { id: "reels", kind: "reels" as const, name: "Reels" },
          ],
        },
      };

      const coinEffect: LiveEffect = {
        ...coins,
        id: "fx-coin",
        name: "fx-coin",
        recipe: {
          ...recipe,
          sprite: { kind: "shape", shape: "coin" },
        },
      };
      const sparkleEffect: LiveEffect = {
        ...coins,
        id: "fx-sparkle",
        name: "fx-sparkle",
        recipe: {
          ...recipe,
          emission: { kind: "burst", count: 10 },
          sprite: { kind: "shape", shape: "star" },
        },
      };
      const emberEffect: LiveEffect = {
        ...embers,
        id: "fx-ember",
        name: "fx-ember",
        recipe: {
          ...recipe,
          sprite: { kind: "shape", shape: "circle" },
        },
      };
      const glowEffect: LiveEffect = {
        kind: "effect",
        id: "fx-glow",
        name: "fx-glow",
        place: { kind: "element", id: "bg" },
        length: 1000,
        recipe: { kind: "glow", color: 0xffc53a, opacity: 0.6, radius: 40 },
      };
      const sheenEffect: LiveEffect = {
        kind: "effect",
        id: "fx-sheen",
        name: "fx-sheen",
        place: { kind: "element", id: "bg" },
        length: 1000,
        recipe: {
          kind: "sheen",
          angle: 0.35,
          width: 0.15,
          color: 0xfff4e6,
          opacity: 0.6,
          period: 1000,
        },
      };

      const doc = {
        schemaVersion: 1 as const,
        rigs: [],
        clips: [
          coinEffect,
          sparkleEffect,
          emberEffect,
          glowEffect,
          sheenEffect,
        ],
      };

      const player = playMotion(
        {
          layout: demoScene,
          pictures: new Map([["v", Texture.EMPTY]]),
          shownPictures: new Map(),
          view: { layout: "landscape" },
          front: () => front,
          artwork: () => art,
          rig: () => undefined,
        },
        doc,
      );

      // Particle effects and glow: no filters anywhere
      for (const name of ["fx-coin", "fx-sparkle", "fx-ember", "fx-glow"]) {
        const id = player.play(name, 0);
        expect(id).toBeDefined();
        player.draw(200);
        expect(art.filters ?? []).toHaveLength(0);
        for (const child of front.children) {
          expect(child.filters ?? []).toHaveLength(0);
        }
        player.draw(1200);
        expect(art.filters ?? []).toHaveLength(0);
        if (id !== undefined) player.stop(id);
        expect(art.filters ?? []).toHaveLength(0);
      }

      // Sheen: 1 outline filter while playing (no BlurFilter), and 0 left after end/stop
      {
        const id = player.play("fx-sheen", 0);
        expect(id).toBeDefined();
        player.draw(200);
        expect(art.filters ?? []).toHaveLength(1);
        expect(art.filters?.[0]).not.toBeInstanceOf(BlurFilter);
        player.draw(1200);
        expect(art.filters ?? []).toHaveLength(0);
        if (id !== undefined) player.stop(id);
        expect(art.filters ?? []).toHaveLength(0);
      }

      player.destroy();
      expect(art.filters ?? []).toHaveLength(0);
    } finally {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
      void origFrom;
    }
  });
});

describe("fitRigTransform", () => {
  const makeRig = (withStance: boolean): Rig => ({
    target: { kind: "element", id: "hero" },
    variant: {
      id: "v1",
      assetId: "a",
      sourceId: "s",
      crop: {
        source: { width: 200, height: 200 },
        region: { x: 0, y: 0, width: 200, height: 200 },
        output: { width: 200, height: 200 },
      },
      pivot: { x: 100, y: 100 },
    },
    ...(withStance
      ? {
          stance: {
            size: { width: 400, height: 400 },
            offset: { x: 80, y: 40 },
            scale: 0.5,
            turns: { root: Math.PI / 6, child: -Math.PI / 8 },
          },
        }
      : {}),
    bones: [
      { id: "root", name: "Root", joint: { x: 200, y: 200 } },
      {
        id: "child",
        name: "Child",
        parentId: "root",
        joint: { x: 200, y: 140 },
      },
    ],
    parts: [
      {
        id: "body",
        pictureId: "p1",
        region: { x: 0, y: 0, width: 200, height: 200 },
        mesh: {
          vertices: [
            [100, 100, [["root", 1]]],
            [300, 100, [["child", 1]]],
            [
              300,
              300,
              [
                ["root", 0.5],
                ["child", 0.5],
              ],
            ],
            [100, 300, [["root", 1]]],
          ],
          indices: [0, 1, 2, 0, 2, 3],
        },
      },
    ],
  });

  const expectMatrixClose = (
    m: Matrix,
    expected: {
      a: number;
      b: number;
      c: number;
      d: number;
      tx: number;
      ty: number;
    },
  ) => {
    expect(m.a).toBeCloseTo(expected.a, 5);
    expect(m.b).toBeCloseTo(expected.b, 5);
    expect(m.c).toBeCloseTo(expected.c, 5);
    expect(m.d).toBeCloseTo(expected.d, 5);
    expect(m.tx).toBeCloseTo(expected.tx, 4);
    expect(m.ty).toBeCloseTo(expected.ty, 4);
  };

  it("returns identity at rest with a multi-bone stance and tracks whole-figure shifts and turns", () => {
    const noStanceRig = makeRig(false);
    const noStanceRest = drawMovement(
      noStanceRig,
      [],
      0,
      undefined,
      undefined,
      true,
    )!;
    expect(noStanceRest.parts[0]!.points).toEqual(
      noStanceRig.parts[0]!.mesh.vertices.map(([x, y]) => [x, y]),
    );

    for (const withStance of [false, true]) {
      const rig = makeRig(withStance);
      const rest = drawMovement(rig, [], 0, undefined, undefined, true)!;
      expectMatrixClose(fitRigTransform(rest, rest, new Matrix()), {
        a: 1,
        b: 0,
        c: 0,
        d: 1,
        tx: 0,
        ty: 0,
      });
      // Without resting points there is nothing to fit.
      expectMatrixClose(fitRigTransform(undefined, rest, new Matrix()), {
        a: 1,
        b: 0,
        c: 0,
        d: 1,
        tx: 0,
        ty: 0,
      });

      const shiftClip: Movement = {
        kind: "movement",
        id: "shift",
        name: "Shift",
        target: rig.target,
        length: 1000,
        strength: 1,
        hold: 0,
        easing: "even",
        whole: [{ at: 0, pose: [25, -15, 0, 1, 1] satisfies Pose }],
        bones: [],
      };
      const shifted = drawMovement(
        rig,
        [
          {
            clip: shiftClip,
            start: 0,
            end: 1000,
            stop: false,
            position: undefined,
            blend: 0,
            strength: 1,
          },
        ],
        500,
        undefined,
        undefined,
        true,
      )!;
      expectMatrixClose(fitRigTransform(rest, shifted, new Matrix()), {
        a: 1,
        b: 0,
        c: 0,
        d: 1,
        tx: 25,
        ty: -15,
      });

      const turnClip: Movement = {
        kind: "movement",
        id: "turn",
        name: "Turn",
        target: rig.target,
        length: 1000,
        strength: 1,
        hold: 0,
        easing: "even",
        whole: [{ at: 0, pose: [0, 0, Math.PI / 2, 1, 1] satisfies Pose }],
        bones: [],
      };
      const turned = drawMovement(
        rig,
        [
          {
            clip: turnClip,
            start: 0,
            end: 1000,
            stop: false,
            position: undefined,
            blend: 0,
            strength: 1,
          },
        ],
        500,
        undefined,
        undefined,
        true,
      )!;
      expectMatrixClose(fitRigTransform(rest, turned, new Matrix()), {
        a: 0,
        b: 1,
        c: -1,
        d: 0,
        tx: 200,
        ty: 0,
      });
    }
  });
});

describe("sheen shader precision", () => {
  it("declares highp on shared uniforms, position, and both shader halves", () => {
    const source = readFileSync(
      new URL("./pixi/outline.ts", import.meta.url),
      "utf8",
    );
    expect(source).toContain("uniform highp vec4 uInputSize;");
    expect(source).toContain("uniform highp vec4 uOutputFrame;");
    expect(source).toMatch(/\bhighp\s+vec2\s+position\s*=/);
    expect(source).toContain('preferredVertexPrecision: "highp"');
    expect(source).toContain('preferredFragmentPrecision: "highp"');
  });
});

describe("particle edge and sway", () => {
  it("supports edge spawning and horizontal swaying without changing clips that omit them", () => {
    const baseClip: LiveEffect = {
      kind: "effect",
      id: "fx-edge",
      name: "fx-edge",
      place: { kind: "screen" },
      length: 1000,
      recipe: {
        kind: "particles",
        emission: { kind: "burst", count: 8, duration: 0 },
        life: [1000, 1000],
        speed: [0, 0],
        angle: [0, 0],
        drag: 0,
        gravity: 0,
        spin: [0, 0],
        size: [[0, 10]],
        opacity: [[0, 1]],
        color: [[0, 0xffffff]],
        sprite: { kind: "shape", shape: "circle" },
      },
    };
    const withEdge = readMotion({
      schemaVersion: 1,
      rigs: [],
      clips: [
        {
          ...baseClip,
          recipe: { ...baseClip.recipe, edge: "top", sway: [20, 400] },
        },
      ],
    });
    expect(problems(withEdge)).toEqual([]);
    const moment = momentAt(withEdge, withEdge.clips[0]!, 100, { seed: 7 });
    expect(moment?.kind).toBe("effect");
    if (moment?.kind === "effect" && moment.recipe.kind === "particles") {
      expect(moment.recipe.edge).toBe("top");
      expect(moment.recipe.particles).toHaveLength(8);
      for (const p of moment.recipe.particles) {
        expect(p.edge).toBeGreaterThanOrEqual(-0.5);
        expect(p.edge).toBeLessThanOrEqual(0.5);
        expect(Math.abs(p.x)).toBeLessThanOrEqual(20 + 1e-6);
        expect(p.y).toBe(0);
      }
      expect(moment.recipe.particles.some((p) => p.x !== 0)).toBe(true);
    }
    const plain = momentAt(
      readMotion({ schemaVersion: 1, rigs: [], clips: [baseClip] }),
      baseClip,
      100,
      { seed: 7 },
    );
    expect(plain?.kind).toBe("effect");
    if (plain?.kind === "effect" && plain.recipe.kind === "particles") {
      expect("edge" in plain.recipe).toBe(false);
      expect(plain.recipe.particles[0]?.edge).toBeUndefined();
    }
  });
});
