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
