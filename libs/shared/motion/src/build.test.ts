import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { expect, it } from "vitest";
import {
  buildRig,
  placeJoints,
  refitRig,
  type CutPart,
  type PixelPicture,
  type RigBuildInput,
} from "./build.js";
import { Silhouette } from "./build-silhouette.js";
import { weightSampler } from "./build-weights.js";
import {
  momentAt,
  problems,
  readMotion,
  type Movement,
  type Rig,
} from "./index.js";

const target = { kind: "element", id: "subject" } as const;
const output = { width: 96, height: 96 };
const region = { x: 0, y: 0, ...output };
const variant = {
  id: "fitted",
  assetId: "art",
  sourceId: "source",
  crop: { source: output, region, output },
  pivot: { x: 48, y: 48 },
  effects: { shadow: "variant-shadow", glow: "variant-glow" },
};

it.each([
  {
    name: "one visible pixel",
    width: 9,
    height: 7,
    matte: (x: number, y: number) => x === 4 && y === 3,
  },
  { name: "1 x 1", width: 1, height: 1, matte: () => true },
  {
    name: "separate islands",
    width: 16,
    height: 12,
    matte: (x: number, y: number) => y > 2 && (x < 4 || x > 11),
  },
  {
    name: "joints outside the art",
    width: 16,
    height: 12,
    matte: (x: number, y: number) => x > 7 && y > 4,
    joints: [
      { x: -7, y: -3 },
      { x: 21, y: 14 },
    ],
  },
  {
    name: "more than four bones",
    width: 16,
    height: 12,
    matte: () => true,
    joints: Array.from({ length: 7 }, (_, i) => ({ x: 7 + i / 4, y: 6 })),
  },
  {
    name: "empty margins",
    width: 17,
    height: 12,
    matte: (x: number, y: number) => x >= 4 && x < 10 && y >= 2 && y < 9,
  },
])("builds a valid mesh with $name", ({ width, height, matte, ...options }) => {
  const image = picture(width, height, (x, y) => (matte(x, y) ? 255 : 0));
  const size = { width, height };
  const crop = { source: size, output: size, region: { x: 0, y: 0, ...size } };
  const bones = options.joints?.map((joint, i) => ({
    id: "bone-" + i,
    name: "Bone " + i,
    joint,
    tip: joint,
  }));
  const { rig } = buildRig({
    target,
    variant: { ...variant, crop },
    picture: image,
    ...(bones && { bones }),
  });
  const { mesh } = rig.parts[0]!;
  coverage(mesh, image);
  expect(
    problems(readMotion({ schemaVersion: 1, rigs: [rig], clips: [] })),
  ).toEqual([]);
  for (const [, , weights] of mesh.vertices) {
    expect(weights.length).toBeLessThanOrEqual(4);
    expect(weights.reduce((sum, [, weight]) => sum + weight, 0)).toBeCloseTo(
      1,
      10,
    );
    for (const [, weight] of weights)
      expect(weight * 10_000).toBeCloseTo(Math.round(weight * 10_000), 8);
  }
});

function picture(
  width: number,
  height: number,
  alpha: (x: number, y: number) => number,
): PixelPicture {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      data.set([x, y, 127, alpha(x, y)], i);
    }
  }
  return { width, height, data };
}

// Alpha from generated trial art, resized to 96 pixels. RGB is synthetic.
function fixture(name: "fox-body" | "fox-arm" | "scarab"): PixelPicture {
  const alpha = gunzipSync(
    readFileSync(new URL("./fixtures/" + name + ".alpha.gz", import.meta.url)),
  );
  expect(alpha).toHaveLength(output.width * output.height);
  return picture(
    output.width,
    output.height,
    (x, y) => alpha[y * output.width + x]!,
  );
}

function coverage(
  mesh: Rig["parts"][number]["mesh"],
  source: PixelPicture,
  x = 0,
  y = 0,
) {
  const mask = new Uint8Array(source.width * source.height);
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const a = mesh.vertices[mesh.indices[i]!]!;
    const b = mesh.vertices[mesh.indices[i + 1]!]!;
    const c = mesh.vertices[mesh.indices[i + 2]!]!;
    const side = (p: typeof a, q: typeof b, x: number, y: number) =>
      (q[0] - p[0]) * (y - p[1]) - (q[1] - p[1]) * (x - p[0]);
    expect(side(a, b, c[0], c[1])).toBeGreaterThan(0);
    const left = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0]) - x));
    const top = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1]) - y));
    const right = Math.min(
      source.width,
      Math.ceil(Math.max(a[0], b[0], c[0]) - x),
    );
    const bottom = Math.min(
      source.height,
      Math.ceil(Math.max(a[1], b[1], c[1]) - y),
    );
    for (let row = top; row < bottom; row++) {
      for (let column = left; column < right; column++) {
        const px = column + x + 0.5;
        const py = row + y + 0.5;
        if (
          side(a, b, px, py) >= 0 &&
          side(b, c, px, py) >= 0 &&
          side(c, a, px, py) >= 0
        ) {
          mask[row * source.width + column] = 1;
        }
      }
    }
  }
  expect(
    mask.findIndex((covered, i) => !covered && source.data[i * 4 + 3]! > 0),
  ).toBe(-1);
}

it.each(["fox", "scarab"] as const)(
  "builds a deterministic, fully covered %s rig",
  (subject) => {
    const image = fixture(subject === "fox" ? "fox-body" : "scarab");
    const arm = subject === "fox" ? fixture("fox-arm") : undefined;
    const parts: CutPart[] = [{ id: "body", region, picture: image }];
    if (arm) parts.push({ id: "arm", region, picture: arm });
    const input: RigBuildInput = {
      target,
      variant,
      picture: image,
      ...(arm && { cuts: { pictureId: "atlas", parts } }),
    };
    const result = buildRig(input);
    const { rig } = result;
    expect(rig.bones).toEqual(placeJoints(input));
    expect(rig.variant).toEqual(variant);
    expect(rig.variant).not.toBe(variant);
    expect(result).toEqual(buildRig(input));
    expect(refitRig(rig, { ...input, joints: rig.bones })).toEqual(result);
    const file = readMotion(
      JSON.stringify({ schemaVersion: 1, rigs: [rig], clips: [] }),
    );
    expect(problems(file)).toEqual([]);
    expect(rig.parts).toHaveLength(arm ? 2 : 1);
    expect(
      rig.parts.reduce((sum, { mesh }) => sum + mesh.vertices.length, 0),
    ).toBeLessThanOrEqual(220);
    rig.parts.forEach(({ mesh }, i) => {
      expect(mesh.vertices.length).toBeLessThanOrEqual(220);
      coverage(mesh, parts[i]!.picture);
      for (const [, , weights] of mesh.vertices) {
        expect(
          weights.reduce((sum, [, weight]) => sum + weight, 0),
        ).toBeCloseTo(1, 10);
      }
    });
  },
);

it("packs registered effect pixels at the same coordinates and retains cut order and placement", () => {
  const image = fixture("fox-body");
  const cut = picture(5, 14, () => 200);
  const effects = {
    shadow: picture(5, 14, () => 99),
    glow: picture(5, 14, () => 231),
  };
  const late = { x: 22, y: 13, width: 5, height: 14 };
  const ids = { shadow: "atlas-shadow", glow: "atlas-glow" };
  const { rig, packed } = buildRig({
    target,
    variant,
    picture: image,
    cuts: {
      pictureId: "atlas",
      effects: ids,
      parts: [
        { id: "body", region, picture: image },
        { id: "arm", region: late, picture: cut, effects },
      ],
    },
  });
  expect(rig.parts.map(({ id }) => id)).toEqual(["body", "arm"]);
  const limb = rig.parts[1]!;
  expect(limb.region).toEqual(late);
  expect(limb.pictureId).toBe("atlas");
  expect(limb.effects).toEqual(ids);
  const { x, y, width, height } = limb.packed!.region;
  const back = rig.parts[0]!.packed!.region;
  expect(x >= back.x + back.width || y >= back.y + back.height).toBe(true);
  expect(limb.packed!.size).toEqual({
    width: packed!.picture.width,
    height: packed!.picture.height,
  });
  for (const [atlas, source] of [
    [packed!.picture, cut],
    [packed!.effects!.shadow, effects.shadow],
    [packed!.effects!.glow, effects.glow],
  ] as const) {
    for (let row = 0; row < height; row++) {
      const start = ((y + row) * atlas.width + x) * 4;
      expect(atlas.data.subarray(start, start + width * 4)).toEqual(
        source.data.subarray(row * width * 4, (row + 1) * width * 4),
      );
    }
  }
  coverage(limb.mesh, cut, late.x, late.y);
});

it.each(["whole", "cut"] as const)(
  "covers lighting outside the %s artwork",
  (mode) => {
    const image = picture(96, 96, (x, y) =>
      x >= 39 && x < 57 && y >= 30 && y < 61 ? 255 : 0,
    );
    const shadow = picture(96, 96, (x, y) =>
      Math.max(0, 24 - Math.hypot(x - 48, y - 59) * 2),
    );
    const glow = picture(96, 96, (x, y) =>
      !image.data[(y * 96 + x) * 4 + 3] &&
      x >= 28 &&
      x < 68 &&
      y >= 20 &&
      y < 68
        ? 60
        : 0,
    );
    const effects = { shadow, glow };
    const input = { target, variant, picture: image };
    const withLighting =
      mode === "whole"
        ? { ...input, effects }
        : {
            ...input,
            cuts: {
              pictureId: "atlas",
              effects: { shadow: "shadow", glow: "glow" },
              parts: [{ id: "body", picture: image, region, effects }],
            },
          };
    const { rig } = buildRig(withLighting);
    expect(rig.bones).toEqual(placeJoints(input));
    for (const source of [image, shadow, glow])
      coverage(rig.parts[0]!.mesh, source);
  },
);

it("ignores faint matte noise for joints while still covering it", () => {
  const clean = picture(96, 96, (x, y) =>
    x > 35 && x < 51 && y > 27 && y < 70 ? 255 : 0,
  );
  const noisy = picture(96, 96, (x, y) =>
    x === 95 && y === 0 ? 1 : clean.data[(y * 96 + x) * 4 + 3]!,
  );
  const input = { target, variant, picture: noisy };
  const { rig } = buildRig(input);
  expect(rig.bones).toEqual(placeJoints({ ...input, picture: clean }));
  coverage(rig.parts[0]!.mesh, noisy);
});

it("uses interior paths rather than jumping a transparent gap", () => {
  const image = picture(96, 96, (x, y) =>
    y >= 88 || (x >= 35 && x < 40) || (x >= 43 && x < 50) ? 255 : 0,
  );
  const { rig } = buildRig({
    target,
    variant,
    picture: image,
    bones: [
      {
        id: "body",
        name: "Body",
        joint: { x: 38, y: 6 },
        tip: { x: 38, y: 35 },
      },
      {
        id: "hand",
        name: "Hand",
        joint: { x: 45, y: 6 },
        tip: { x: 45, y: 35 },
      },
    ],
  });
  const side = rig.parts[0]!.mesh.vertices.filter(
    ([x, y]) => x >= 43 && x <= 50 && y <= 30,
  );
  expect(side.length).toBeGreaterThan(0);
  for (const [, , weights] of side)
    expect(weights.find(([id]) => id === "hand")?.[1]).toBeGreaterThan(0.99);
});

it("refits named joints to a new variant while preserving bone IDs used by clips", () => {
  const image = fixture("scarab");
  const original = buildRig({ target, variant, picture: image }).rig;
  const clip: Movement = {
    id: "tilt",
    kind: "movement",
    target,
    name: "Tilt",
    length: 1000,
    hold: 0,
    strength: 1,
    easing: "even",
    bones: [
      {
        boneId: original.bones.at(-1)!.id,
        keys: [{ at: 0, pose: [0, 0, 0.2, 1, 1] }],
      },
    ],
  };
  const next = { ...variant, id: "redrawn" };
  const joints = [...original.bones].reverse().map(({ name, joint }) => ({
    name,
    joint: { x: joint.x + 6, y: joint.y },
  }));
  const { rig } = refitRig(original, { variant: next, picture: image, joints });
  expect(rig.variant).toEqual(next);
  expect(rig.bones.map(({ id, parentId }) => [id, parentId])).toEqual(
    original.bones.map(({ id, parentId }) => [id, parentId]),
  );
  const file = { schemaVersion: 1, rigs: [rig], clips: [clip] } as const;
  const motion = readMotion(file);
  expect(problems(motion)).toEqual([]);
  expect(momentAt(motion, clip, 500)?.parts[0]?.points).toHaveLength(
    rig.parts[0]!.mesh.vertices.length,
  );
  expect(() =>
    refitRig(original, { variant: next, picture: image, joints: [] }),
  ).toThrow("one joint placement");
  const ambiguous = {
    ...original,
    bones: original.bones.map((bone) => ({ ...bone, name: joints[0]!.name })),
  };
  expect(() =>
    refitRig(ambiguous, { variant: next, picture: image, joints }),
  ).toThrow("ambiguous refit joint");
});

it("rejects malformed pixel arrays, transparent inputs and invalid cut references", () => {
  const image = fixture("scarab");
  expect(() =>
    buildRig({
      target,
      variant,
      picture: { ...image, data: new Uint8Array() },
    }),
  ).toThrow("RGBA");
  expect(() =>
    buildRig({ target, variant, picture: picture(96, 96, () => 0) }),
  ).toThrow("no visible pixels");
  expect(() =>
    buildRig({
      target,
      variant,
      picture: image,
      cuts: {
        pictureId: "atlas",
        parts: [{ id: "cut", region, picture: image, boneIds: ["missing"] }],
      },
    }),
  ).toThrow("Unknown bone");
});

it("keeps a 768-pixel figure's hand bound across the 15-pixel gap from its hip", () => {
  const source = picture(768, 768, (x, y) =>
    (x >= 310 && x < 445 && y >= 210 && y < 680) ||
    (x >= 460 && x < 515 && y >= 210 && y < 450) ||
    (x >= 445 && x < 460 && y >= 210 && y < 260)
      ? 255
      : 0,
  );
  const bones = [
    {
      id: "torso",
      name: "Torso",
      joint: { x: 380, y: 420 },
      tip: { x: 380, y: 210 },
    },
    {
      id: "arm",
      name: "Arm",
      joint: { x: 485, y: 230 },
      tip: { x: 485, y: 420 },
    },
  ];
  const at = weightSampler(new Silhouette(source), bones, bones);
  expect(new Map(at({ x: 461, y: 435 })).get("arm")).toBeGreaterThanOrEqual(
    0.99,
  );
});

it("walks a one-pixel diagonal without crossing an empty pixel", () => {
  const bones = [
    {
      id: "first",
      name: "First",
      joint: { x: 2.5, y: 2.5 },
      tip: { x: 2.5, y: 2.5 },
    },
    {
      id: "second",
      name: "Second",
      joint: { x: 4.5, y: 4.5 },
      tip: { x: 4.5, y: 4.5 },
    },
  ];
  const sample = (middle: boolean) => {
    const image = picture(64, 64, (x, y) =>
      x === y && (x === 2 || x === 4 || x === 63 || (x === 3 && middle))
        ? 255
        : 0,
    );
    return weightSampler(
      new Silhouette(image),
      bones,
      bones,
    )({ x: 4.5, y: 4.5 });
  };
  expect(new Map(sample(true)).get("first")).toBeGreaterThan(0);
  expect(sample(false)).toEqual([["second", 1]]);
});

it("finds missing leaf tips in their own territory", () => {
  const image = picture(96, 96, (x, y) =>
    (x >= 43 && x < 55 && y >= 12 && y < 89) ||
    (x >= 37 && x < 61 && y >= 8 && y < 25) ||
    (x >= 53 && x < 87 && y >= 39 && y < 47)
      ? 255
      : 0,
  );
  const { rig } = buildRig({
    target,
    variant,
    picture: image,
    bones: [
      { id: "torso", name: "Torso", joint: { x: 48, y: 55 } },
      { id: "head", name: "Head", parentId: "torso", joint: { x: 48, y: 25 } },
      { id: "arm", name: "Arm", parentId: "torso", joint: { x: 54, y: 42 } },
    ],
  });
  expect(rig.bones.find(({ id }) => id === "head")?.tip?.y).toBeLessThan(25);
  expect(rig.bones.find(({ id }) => id === "arm")?.tip?.x).toBeGreaterThan(80);
});

it("keeps the feet bound to the torso when finding the arm tip", () => {
  const image = picture(96, 96, (x, y) =>
    (x >= 10 && x < 52 && y >= 22 && y < 89) ||
    (x >= 19 && x < 35 && y >= 8 && y < 24) ||
    (x >= 51 && x < 67 && y >= 21 && y < 31) ||
    (x >= 60 && x < 67 && y >= 29 && y < 58)
      ? 255
      : 0,
  );
  const { rig } = buildRig({
    target,
    variant,
    picture: image,
    bones: [
      {
        id: "torso",
        name: "Torso",
        joint: { x: 12, y: 24 },
        tip: { x: 48, y: 86 },
      },
      { id: "head", name: "Head", parentId: "torso", joint: { x: 27, y: 22 } },
      { id: "arm", name: "Arm", parentId: "torso", joint: { x: 63, y: 24 } },
    ],
  });
  const tip = rig.bones.find(({ id }) => id === "arm")!.tip!;
  expect(tip.x).toBeGreaterThanOrEqual(60);
  expect(tip.y).toBeGreaterThan(54);
  expect(tip.y).toBeLessThan(58);
  const feet = rig.parts[0]!.mesh.vertices.filter(
    ([x, y]) => x >= 10 && x <= 52 && y > 80,
  );
  expect(feet.length).toBeGreaterThan(0);
  expect(
    feet.every(([, , weights]) => weights.every(([id]) => id !== "arm")),
  ).toBe(true);
});

it("keeps the inward arm's hand out of the torso's tip search territory", () => {
  const image = picture(96, 96, (x, y) =>
    (x >= 29 && x < 51 && y >= 20 && y < 60) ||
    (x >= 29 && x < 37 && y >= 59 && y < 89) ||
    (x >= 43 && x < 51 && y >= 59 && y < 89) ||
    (x >= 50 && x < 68 && y >= 21 && y < 28) ||
    (y >= 26 && y < 68 && Math.abs(x - (65 - (y - 26) / 4)) < 3)
      ? 255
      : 0,
  );
  const { rig } = buildRig({
    target,
    variant,
    picture: image,
    bones: [
      { id: "torso", name: "Torso", joint: { x: 38, y: 24 } },
      { id: "arm", name: "Arm", parentId: "torso", joint: { x: 69, y: 24 } },
      {
        id: "left",
        name: "Left leg",
        parentId: "torso",
        joint: { x: 33, y: 58 },
        tip: { x: 33, y: 87 },
      },
      {
        id: "right",
        name: "Right leg",
        parentId: "torso",
        joint: { x: 47, y: 58 },
        tip: { x: 47, y: 87 },
      },
    ],
  });
  const tip = rig.bones.find(({ id }) => id === "arm")!.tip!;
  expect(tip.x).toBeGreaterThan(51);
  expect(tip.x).toBeLessThan(58);
  expect(tip.y).toBeGreaterThan(64);
});

it("inherits two eligible bones per cut when refit omits their IDs", () => {
  const image = picture(96, 96, () => 255);
  const part = picture(24, 24, () => 255);
  const placed = [
    {
      id: "left",
      picture: part,
      region: { x: 9, y: 12, width: 24, height: 24 },
    },
    {
      id: "right",
      picture: part,
      region: { x: 58, y: 30, width: 24, height: 24 },
    },
  ];
  const bones = placed.flatMap(({ id, region: { x, y } }) =>
    [5, 18].map((offset, i) => {
      const key = id + "-" + i;
      return {
        id: key,
        name: key,
        joint: { x: x + offset, y: y + 10 },
        tip: { x: x + offset, y: y + 16 },
      };
    }),
  );
  const expected = [
    ["left-0", "left-1"],
    ["right-0", "right-1"],
  ];
  const input = { target, variant, picture: image };
  const { rig } = buildRig({
    ...input,
    bones,
    cuts: {
      pictureId: "atlas",
      parts: placed.map((part, i) => ({ ...part, boneIds: expected[i]! })),
    },
  });
  const refitted = refitRig(rig, {
    ...input,
    joints: rig.bones,
    cuts: { pictureId: "atlas", parts: placed },
  }).rig;
  expect(
    refitted.parts.map(({ mesh }) =>
      [
        ...new Set(mesh.vertices.flatMap(([, , row]) => row.map(([id]) => id))),
      ].sort(),
    ),
  ).toEqual(expected);
  expect(refitted).toEqual(rig);
});
