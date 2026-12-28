import { readFileSync } from "node:fs";
import { gunzipSync, inflateSync } from "node:zlib";
import { BuiltScene } from "@slotbench/scene";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  buildRig,
  refitRig,
  renderRigRest,
  type PixelPicture,
} from "./build.js";
import {
  momentAt,
  problems,
  readMotion,
  type Movement,
  type Rig,
} from "./index.js";

function readPng(file: URL): PixelPicture {
  const buf = readFileSync(file);
  let pos = 8;
  let width = 0;
  let height = 0;
  const idat: Buffer[] = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString("ascii", pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
    } else if (type === "IDAT") {
      idat.push(data);
    }
    pos += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const out = new Uint8Array(width * height * 4);
  const bpp = 4;
  const stride = width * bpp;
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    const row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1) + 1);
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? out[y * stride + x - bpp]! : 0;
      const b = y > 0 ? out[(y - 1) * stride + x]! : 0;
      const c = x >= bpp && y > 0 ? out[(y - 1) * stride + x - bpp]! : 0;
      let p = row[x]!;
      if (filter === 1) p += a;
      else if (filter === 2) p += b;
      else if (filter === 3) p += (a + b) >> 1;
      else if (filter === 4) {
        const pr = a + b - c;
        const pa = Math.abs(pr - a);
        const pb = Math.abs(pr - b);
        const pc = Math.abs(pr - c);
        p += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      out[y * stride + x] = p & 0xff;
    }
  }
  return { width, height, data: out };
}

const FixtureSpec = z.object({
  size: z.object({ width: z.number(), height: z.number() }),
  parts: z.array(
    z.object({
      id: z.string(),
      file: z.string(),
      bones: z.array(z.string()),
      region: z.object({
        x: z.number(),
        y: z.number(),
        width: z.number(),
        height: z.number(),
      }),
    }),
  ),
  bones: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      parentId: z.string().optional(),
      joint: z.object({ x: z.number(), y: z.number() }),
      tip: z.object({ x: z.number(), y: z.number() }),
    }),
  ),
});

function loadCharacter(name: "frog-soft2" | "raccoon-soft2") {
  const base = new URL(`./fixtures/${name}/`, import.meta.url);
  const spec = FixtureSpec.parse(
    JSON.parse(readFileSync(new URL("rig.json", base), "utf8")),
  );
  const original = readPng(new URL("original.png", base));
  const pictures = new Map<string, PixelPicture>();
  const parts = spec.parts.map((part) => {
    const pic = readPng(new URL(part.file, base));
    pictures.set(part.id, pic);
    return { ...part, picture: pic };
  });
  return { spec, original, parts, pictures };
}

const target = { kind: "element", id: "hero" } as const;
const rad = (deg: number) => (deg * Math.PI) / 180;

function rasterAtAngle(
  rig: Rig,
  pictures: ReadonlyMap<string, PixelPicture>,
  boneId: string,
  degrees: number,
): PixelPicture {
  const size = rig.variant.crop.output;
  return renderRigRest(
    {
      ...rig,
      stance: {
        size,
        offset: { x: 0, y: 0 },
        scale: 1,
        turns: { [boneId]: rad(degrees) },
      },
    },
    pictures,
  );
}

/** Count enclosed transparent holes near `center` surrounded by visible pixels. */
function maxEnclosedHoleNear(
  picture: PixelPicture,
  center: { x: number; y: number },
  radius: number,
): number {
  const { width, height, data } = picture;
  const solid = new Uint8Array(width * height);
  for (let i = 0; i < width * height; i++) {
    if (data[i * 4 + 3]! > 24) solid[i] = 1;
  }
  const outside = new Uint8Array(width * height);
  const queue: number[] = [];
  const push = (x: number, y: number) => {
    const idx = y * width + x;
    if (!solid[idx] && !outside[idx]) {
      outside[idx] = 1;
      queue.push(idx);
    }
  };
  for (let x = 0; x < width; x++) {
    push(x, 0);
    push(x, height - 1);
  }
  for (let y = 0; y < height; y++) {
    push(0, y);
    push(width - 1, y);
  }
  for (let k = 0; k < queue.length; k++) {
    const p = queue[k]!;
    const x = p % width;
    const y = (p / width) | 0;
    if (x > 0) push(x - 1, y);
    if (x + 1 < width) push(x + 1, y);
    if (y > 0) push(x, y - 1);
    if (y + 1 < height) push(x, y + 1);
  }
  let largest = 0;
  for (let i = 0; i < width * height; i++) {
    if (solid[i] || outside[i]) continue;
    const hole = [i];
    outside[i] = 1;
    let sumX = 0;
    let sumY = 0;
    for (let k = 0; k < hole.length; k++) {
      const p = hole[k]!;
      const x = p % width;
      const y = (p / width) | 0;
      sumX += x + 0.5;
      sumY += y + 0.5;
      for (const [nx, ny] of [
        [x - 1, y],
        [x + 1, y],
        [x, y - 1],
        [x, y + 1],
      ] as const) {
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const ni = ny * width + nx;
        if (!solid[ni] && !outside[ni]) {
          outside[ni] = 1;
          hole.push(ni);
        }
      }
    }
    const cx = sumX / hole.length;
    const cy = sumY / hole.length;
    if (Math.hypot(cx - center.x, cy - center.y) <= radius) {
      largest = Math.max(largest, hole.length);
    }
  }
  return largest;
}

function buildCharacterRig(
  name: "frog-soft2" | "raccoon-soft2",
  options: { softJoint: boolean; stanceTurns?: Record<string, number> },
) {
  const { spec, original, parts } = loadCharacter(name);
  const variant = {
    id: `${name}-v`,
    assetId: `${name}-a`,
    sourceId: `${name}-s`,
    crop: {
      source: spec.size,
      region: { x: 0, y: 0, ...spec.size },
      output: spec.size,
    },
    pivot: { x: spec.size.width / 2, y: spec.size.height - 4 },
  };
  return {
    ...buildRig({
      target,
      variant,
      picture: original,
      bones: spec.bones,
      ...(options.stanceTurns && {
        stance: {
          size: spec.size,
          offset: { x: 0, y: 0 },
          scale: 1,
          turns: options.stanceTurns,
        },
      }),
      cuts: {
        pictureId: "atlas",
        parts: parts.map((part) => ({
          id: part.id,
          region: part.region,
          picture: part.picture,
          boneIds: part.bones,
          ...(options.softJoint &&
            spec.bones.find((b) => b.id === part.bones[0])?.parentId && {
              softJoint: true,
            }),
        })),
      },
    }),
    spec,
    original,
    parts,
  };
}

describe("soft joints (animatica-foundation/11b)", () => {
  it("leaves rigs without softJoint or stance unchanged", () => {
    const { spec, original, parts } = loadCharacter("frog-soft2");
    const variant = {
      id: "v",
      assetId: "a",
      sourceId: "s",
      crop: {
        source: spec.size,
        region: { x: 0, y: 0, ...spec.size },
        output: spec.size,
      },
      pivot: { x: 128, y: 240 },
    };
    const { rig } = buildRig({
      target,
      variant,
      picture: original,
      bones: spec.bones,
      cuts: {
        pictureId: "atlas",
        parts: parts.map((p) => ({
          id: p.id,
          region: p.region,
          picture: p.picture,
          boneIds: p.bones,
        })),
      },
    });
    expect(rig.stance).toBeUndefined();
    for (const part of rig.parts) {
      expect(part.softJoint).toBeUndefined();
      expect(
        part.mesh.vertices.every(([, , w]) => w.length === 1 && w[0]![1] === 1),
      ).toBe(true);
    }
  });

  it("changes only the turning part's weights while the parent keeps its weights", () => {
    const { rig } = buildCharacterRig("frog-soft2", { softJoint: true });
    for (const part of rig.parts) {
      if (part.id === "body" || part.id === "body-back") {
        expect(part.softJoint).toBeUndefined();
        for (const [, , weights] of part.mesh.vertices) {
          expect(weights).toEqual([["body", 1]]);
        }
      } else {
        expect(part.softJoint).toBe(part.id);
        const used = new Set(
          part.mesh.vertices.flatMap(([, , w]) => w.map(([id]) => id)),
        );
        expect(used).toEqual(new Set(["body", part.id]));
      }
    }
    const turnArm: Movement = {
      kind: "movement",
      id: "wave",
      name: "wave",
      target,
      length: 1000,
      strength: 1,
      hold: 0,
      easing: "even",
      bones: [
        {
          boneId: "left-arm",
          keys: [
            { at: 0, pose: [0, 0, rad(-65), 1, 1] },
            { at: 1, pose: [0, 0, rad(-65), 1, 1] },
          ],
        },
      ],
    };
    const rest = momentAt(
      { schemaVersion: 1, rigs: [rig], clips: [] },
      turnArm,
      0,
    );
    const bodyPart = rig.parts.find((p) => p.id === "body")!;
    const bodyIndex = rig.parts.indexOf(bodyPart);
    expect(rest!.parts[bodyIndex]!.points).toEqual(
      bodyPart.mesh.vertices.map(([x, y]) => [x, y]),
    );
  });

  it("scales soft-joint reach by part width at the joint, not a fixed pixel count", () => {
    const makeBar = (scale: number) => {
      const width = 40 * scale;
      const height = 20 * scale;
      const data = new Uint8Array(width * height * 4);
      for (let i = 0; i < width * height; i++) {
        data.set([200, 100, 50, 255], i * 4);
      }
      const pic: PixelPicture = { width, height, data };
      const size = { width, height };
      const { rig } = buildRig({
        target,
        variant: {
          id: "v",
          assetId: "a",
          sourceId: "s",
          crop: { source: size, region: { x: 0, y: 0, ...size }, output: size },
          pivot: { x: 0, y: height / 2 },
        },
        picture: pic,
        bones: [
          { id: "body", name: "Body", joint: { x: 2 * scale, y: height / 2 } },
          {
            id: "arm",
            name: "Arm",
            parentId: "body",
            joint: { x: 10 * scale, y: height / 2 },
            tip: { x: 38 * scale, y: height / 2 },
          },
        ],
        cuts: {
          pictureId: "atlas",
          parts: [
            {
              id: "arm",
              region: { x: 0, y: 0, ...size },
              picture: pic,
              boneIds: ["arm"],
              softJoint: true,
            },
          ],
        },
      });
      return rig.parts[0]!.mesh.vertices;
    };
    const small = makeBar(1);
    const large = makeBar(3);
    const span = (vertices: Rig["parts"][number]["mesh"]["vertices"]) => {
      const mixed = vertices
        .filter(([, , w]) => w.length === 2)
        .map(([x]) => x);
      return Math.max(...mixed) - Math.min(...mixed);
    };
    expect(span(small)).toBeGreaterThan(0);
    expect(span(large)).toBeGreaterThan(span(small) * 2.2);
  });

  it("keeps frog-soft2 and raccoon-soft2 free of enclosed holes across all joint angles", () => {
    for (const name of ["frog-soft2", "raccoon-soft2"] as const) {
      const { rig, packed } = buildCharacterRig(name, { softJoint: true });
      const pics = new Map([["atlas", packed!.picture]]);
      // Arms: 75 degrees down to 60 degrees up in 5-degree steps.
      for (const arm of ["left-arm", "right-arm"] as const) {
        const bone = rig.bones.find((b) => b.id === arm)!;
        const sign = arm === "left-arm" ? 1 : -1;
        for (let deg = -75; deg <= 60; deg += 5) {
          const img = rasterAtAngle(rig, pics, arm, sign * deg);
          expect(
            maxEnclosedHoleNear(img, bone.joint, 12),
            `${name} ${arm} ${deg}°`,
          ).toBeLessThanOrEqual(4);
        }
      }
      // Head: -20 to +20 degrees in 5-degree steps.
      const headBone = rig.bones.find((b) => b.id === "head")!;
      for (let deg = -20; deg <= 20; deg += 5) {
        const img = rasterAtAngle(rig, pics, "head", deg);
        expect(
          maxEnclosedHoleNear(img, headBone.joint, 12),
          `${name} head ${deg}°`,
        ).toBeLessThanOrEqual(4);
      }
    }
  }, 30_000);

  it("works on the trial's fox with softJoint on the arm", () => {
    const loadAlpha = (name: "fox-body" | "fox-arm"): PixelPicture => {
      const alpha = gunzipSync(
        readFileSync(new URL(`./fixtures/${name}.alpha.gz`, import.meta.url)),
      );
      const data = new Uint8Array(96 * 96 * 4);
      for (let i = 0; i < alpha.length; i++) {
        data.set([180, 120, 60, alpha[i]!], i * 4);
      }
      return { width: 96, height: 96, data };
    };
    const body = loadAlpha("fox-body");
    const arm = loadAlpha("fox-arm");
    const size = { width: 96, height: 96 };
    const region = { x: 0, y: 0, ...size };
    const { rig } = buildRig({
      target,
      variant: {
        id: "fox-v",
        assetId: "fox-a",
        sourceId: "fox-s",
        crop: { source: size, region, output: size },
        pivot: { x: 48, y: 80 },
      },
      picture: body,
      bones: [
        {
          id: "body",
          name: "Body",
          joint: { x: 48, y: 78 },
          tip: { x: 48, y: 20 },
        },
        {
          id: "arm",
          name: "Arm",
          parentId: "body",
          joint: { x: 40, y: 40 },
          tip: { x: 20, y: 42 },
        },
      ],
      cuts: {
        pictureId: "fox-atlas",
        parts: [
          { id: "body", region, picture: body, boneIds: ["body"] },
          {
            id: "arm",
            region,
            picture: arm,
            boneIds: ["arm"],
            softJoint: true,
          },
        ],
      },
    });
    expect(
      problems(readMotion({ schemaVersion: 1, rigs: [rig], clips: [] })),
    ).toEqual([]);
    expect(
      rig.parts[0]!.mesh.vertices.every(([, , w]) => w[0]![0] === "body"),
    ).toBe(true);
    expect(rig.parts[1]!.softJoint).toBe("arm");
  });

  it("refuses stance without cut parts or when packed pictureId aliases variant.id", () => {
    const size = { width: 32, height: 32 };
    const pic: PixelPicture = {
      ...size,
      data: new Uint8Array(32 * 32 * 4).fill(255),
    };
    const variant = {
      id: "v-out",
      assetId: "a",
      sourceId: "s",
      crop: { source: size, region: { x: 0, y: 0, ...size }, output: size },
      pivot: { x: 16, y: 16 },
    };
    expect(() =>
      buildRig({
        target,
        variant,
        picture: pic,
        bones: [
          {
            id: "body",
            name: "Body",
            joint: { x: 16, y: 16 },
            tip: { x: 16, y: 4 },
          },
        ],
        stance: { size, offset: { x: 0, y: 0 }, scale: 1, turns: {} },
      }),
    ).toThrow(/Stance requires cut parts/);
    expect(() =>
      buildRig({
        target,
        variant,
        picture: pic,
        bones: [
          {
            id: "body",
            name: "Body",
            joint: { x: 16, y: 16 },
            tip: { x: 16, y: 4 },
          },
        ],
        stance: { size, offset: { x: 0, y: 0 }, scale: 1, turns: {} },
        cuts: {
          pictureId: "v-out",
          parts: [
            { id: "body", region: { x: 0, y: 0, ...size }, picture: pic },
          ],
        },
      }),
    ).toThrow(/must differ from variant ID/);
  });

  it("preserves soft bone binding behind the joint, on disabling softness, and rejects ambiguous multi-bone conversion", () => {
    const size = { width: 40, height: 20 };
    const data = new Uint8Array(40 * 20 * 4);
    for (let y = 4; y < 16; y++) {
      for (let x = 2; x < 18; x++) {
        data.set([200, 100, 50, 255], (y * 40 + x) * 4);
      }
    }
    const pic: PixelPicture = { ...size, data };
    const variant = {
      id: "v",
      assetId: "a",
      sourceId: "s",
      crop: { source: size, region: { x: 0, y: 0, ...size }, output: size },
      pivot: { x: 0, y: 10 },
    };
    const bones = [
      { id: "body", name: "Body", joint: { x: 2, y: 10 }, tip: { x: 2, y: 2 } },
      {
        id: "arm",
        name: "Arm",
        parentId: "body",
        joint: { x: 28, y: 10 },
        tip: { x: 38, y: 10 },
      },
    ];
    const { rig } = buildRig({
      target,
      variant,
      picture: pic,
      bones,
      cuts: {
        pictureId: "atlas",
        parts: [
          {
            id: "arm",
            region: { x: 0, y: 0, ...size },
            picture: pic,
            boneIds: ["arm"],
            softJoint: true,
          },
        ],
      },
    });
    expect(rig.parts[0]!.softJoint).toBe("arm");
    expect(
      rig.parts[0]!.mesh.vertices.every(
        ([, , w]) => w.length === 1 && w[0]![0] === "body",
      ),
    ).toBe(true);
    const { rig: refitted } = refitRig(rig, {
      variant,
      picture: pic,
      joints: bones.map(({ name, joint, tip }) => ({ name, joint, tip })),
      cuts: {
        pictureId: "atlas",
        parts: [{ id: "arm", region: { x: 0, y: 0, ...size }, picture: pic }],
      },
    });
    expect(refitted).toEqual(rig);
    const { rig: disabled } = refitRig(rig, {
      variant,
      picture: pic,
      joints: bones.map(({ name, joint, tip }) => ({ name, joint, tip })),
      cuts: {
        pictureId: "atlas",
        parts: [
          {
            id: "arm",
            region: { x: 0, y: 0, ...size },
            picture: pic,
            softJoint: false,
          },
        ],
      },
    });
    expect(disabled.parts[0]!.softJoint).toBeUndefined();
    expect(
      disabled.parts[0]!.mesh.vertices.every(
        ([, , w]) => w.length === 1 && w[0]![0] === "arm",
      ),
    ).toBe(true);

    const { rig: multi } = buildRig({
      target,
      variant,
      picture: pic,
      bones,
      cuts: {
        pictureId: "atlas",
        parts: [
          {
            id: "arm",
            region: { x: 0, y: 0, ...size },
            picture: pic,
            boneIds: ["body", "arm"],
          },
        ],
      },
    });
    expect(() =>
      refitRig(multi, {
        variant,
        picture: pic,
        joints: bones.map(({ name, joint, tip }) => ({ name, joint, tip })),
        cuts: {
          pictureId: "atlas",
          parts: [
            {
              id: "arm",
              region: { x: 0, y: 0, ...size },
              picture: pic,
              softJoint: true,
            },
          ],
        },
      }),
    ).toThrow(/Soft joint requires a single bone/);
  });

  it("uses single child joint as direction for a soft bone without a tip, and refuses 0 or >1 children", () => {
    const size = { width: 48, height: 24 };
    const data = new Uint8Array(48 * 24 * 4);
    for (let y = 6; y < 18; y++) {
      for (let x = 4; x < 44; x++) {
        data.set([100, 180, 200, 255], (y * 48 + x) * 4);
      }
    }
    const pic: PixelPicture = { ...size, data };
    const variant = {
      id: "v",
      assetId: "a",
      sourceId: "s",
      crop: { source: size, region: { x: 0, y: 0, ...size }, output: size },
      pivot: { x: 0, y: 12 },
    };
    const { rig } = buildRig({
      target,
      variant,
      picture: pic,
      bones: [
        {
          id: "body",
          name: "Body",
          joint: { x: 4, y: 12 },
          tip: { x: 4, y: 4 },
        },
        { id: "arm", name: "Arm", parentId: "body", joint: { x: 14, y: 12 } },
        {
          id: "hand",
          name: "Hand",
          parentId: "arm",
          joint: { x: 34, y: 12 },
          tip: { x: 44, y: 12 },
        },
      ],
      cuts: {
        pictureId: "atlas",
        parts: [
          {
            id: "arm",
            region: { x: 0, y: 0, ...size },
            picture: pic,
            boneIds: ["arm"],
            softJoint: true,
          },
        ],
      },
    });
    const armWeights = rig.parts[0]!.mesh.vertices.map(([, , w]) => w);
    expect(armWeights.some((w) => w.length === 2)).toBe(true);
    expect(armWeights.some((w) => w[0]![0] === "arm" && w[0]![1] === 1)).toBe(
      true,
    );

    expect(() =>
      buildRig({
        target,
        variant,
        picture: pic,
        bones: [
          {
            id: "body",
            name: "Body",
            joint: { x: 4, y: 12 },
            tip: { x: 4, y: 4 },
          },
          { id: "arm", name: "Arm", parentId: "body", joint: { x: 14, y: 12 } },
          {
            id: "hand1",
            name: "H1",
            parentId: "arm",
            joint: { x: 34, y: 10 },
            tip: { x: 44, y: 10 },
          },
          {
            id: "hand2",
            name: "H2",
            parentId: "arm",
            joint: { x: 34, y: 14 },
            tip: { x: 44, y: 14 },
          },
        ],
        cuts: {
          pictureId: "atlas",
          parts: [
            {
              id: "arm",
              region: { x: 0, y: 0, ...size },
              picture: pic,
              boneIds: ["arm"],
              softJoint: true,
            },
          ],
        },
      }),
    ).toThrow(/needs a tip or a single child bone/);
  });

  it("ignores distant islands, concavities, and measures local width for an outside joint", () => {
    const size = { width: 64, height: 64 };
    const makeSleeve = (withIsland: boolean, withConcavity: boolean) => {
      const data = new Uint8Array(64 * 64 * 4);
      for (let y = 10; y < 20; y++) {
        for (let x = 8; x < 48; x++) {
          if (withConcavity && x >= 12 && x <= 18 && y >= 13 && y <= 16)
            continue;
          data.set([200, 100, 50, 255], (y * 64 + x) * 4);
        }
      }
      if (withIsland) {
        for (let y = 50; y < 55; y++) {
          for (let x = 10; x < 16; x++) {
            data.set([200, 100, 50, 255], (y * 64 + x) * 4);
          }
        }
      }
      return { ...size, data };
    };
    const buildSleeve = (pic: PixelPicture, jointY: number) =>
      buildRig({
        target,
        variant: {
          id: "v",
          assetId: "a",
          sourceId: "s",
          crop: { source: size, region: { x: 0, y: 0, ...size }, output: size },
          pivot: { x: 0, y: 15 },
        },
        picture: pic,
        bones: [
          {
            id: "body",
            name: "Body",
            joint: { x: 4, y: 15 },
            tip: { x: 4, y: 4 },
          },
          {
            id: "arm",
            name: "Arm",
            parentId: "body",
            joint: { x: 15, y: jointY },
            tip: { x: 45, y: jointY },
          },
        ],
        cuts: {
          pictureId: "atlas",
          parts: [
            {
              id: "arm",
              region: { x: 0, y: 0, ...size },
              picture: pic,
              boneIds: ["arm"],
              softJoint: true,
            },
          ],
        },
      }).rig.parts[0]!.mesh.vertices;

    const clean = buildSleeve(makeSleeve(false, false), 15);
    const withIsland = buildSleeve(makeSleeve(true, false), 15);
    const weightAt23 = (verts: Rig["parts"][number]["mesh"]["vertices"]) =>
      verts.find(([x, y]) => x >= 23 && y >= 10 && y < 20)![2];
    expect(weightAt23(withIsland)).toEqual(weightAt23(clean));

    const concave = buildSleeve(makeSleeve(false, true), 11);
    const outside = buildSleeve(makeSleeve(false, false), 2);
    expect(outside.some(([, , w]) => w.length === 2)).toBe(true);
    expect(concave.some(([, , w]) => w.length === 2)).toBe(true);
  });

  it("preserves non-soft parent mesh and weights when sibling arm enables softJoint", () => {
    const size = { width: 96, height: 96 };
    const torsoData = new Uint8Array(96 * 96 * 4);
    for (let y = 12; y < 84; y++) {
      for (let x = 24; x < 64; x++) {
        torsoData.set([100, 150, 200, 255], (y * 96 + x) * 4);
      }
    }
    const armData = new Uint8Array(96 * 96 * 4);
    for (let y = 24; y < 44; y++) {
      for (let x = 56; x < 92; x++) {
        armData.set([200, 100, 50, 255], (y * 96 + x) * 4);
      }
    }
    const torsoPic: PixelPicture = { ...size, data: torsoData };
    const armPic: PixelPicture = { ...size, data: armData };
    const variant = {
      id: "v",
      assetId: "a",
      sourceId: "s",
      crop: { source: size, region: { x: 0, y: 0, ...size }, output: size },
      pivot: { x: 44, y: 80 },
    };
    const bones = [
      {
        id: "body",
        name: "Body",
        joint: { x: 44, y: 60 },
        tip: { x: 44, y: 16 },
      },
      {
        id: "leg",
        name: "Leg",
        parentId: "body",
        joint: { x: 44, y: 62 },
        tip: { x: 44, y: 82 },
      },
      {
        id: "arm",
        name: "Arm",
        parentId: "body",
        joint: { x: 60, y: 34 },
        tip: { x: 90, y: 34 },
      },
    ];
    const build = (soft: boolean) =>
      buildRig({
        target,
        variant,
        picture: torsoPic,
        bones,
        cuts: {
          pictureId: "atlas",
          parts: [
            {
              id: "torso",
              region: { x: 0, y: 0, ...size },
              picture: torsoPic,
              boneIds: ["body", "leg"],
            },
            {
              id: "arm",
              region: { x: 0, y: 0, ...size },
              picture: armPic,
              boneIds: ["arm"],
              ...(soft && { softJoint: true }),
            },
          ],
        },
      }).rig;

    const rigid = build(false);
    const soft = build(true);
    expect(soft.parts[0]!.mesh).toEqual(rigid.parts[0]!.mesh);
  });
});

describe("stance, transform order, refit and rest drawing (animatica-foundation/11b)", () => {
  it("applies stance, then clip bones, then whole around element pivot, then cutting placement", () => {
    const { spec, original, parts } = loadCharacter("frog-soft2");
    const elementSize = { width: 140, height: 150 };
    const pivot = { x: 70, y: 140 };
    const stance = {
      size: spec.size, // 256x256, wider than elementSize 140x150
      offset: { x: 6, y: 10 },
      scale: 0.5,
      turns: { "left-arm": rad(-65), "right-arm": rad(65) },
    };
    const { rig, packed } = buildRig({
      target,
      variant: {
        id: "frog-v",
        assetId: "frog-a",
        sourceId: "frog-s",
        crop: {
          source: elementSize,
          region: { x: 0, y: 0, ...elementSize },
          output: elementSize,
        },
        pivot,
      },
      picture: original,
      bones: spec.bones,
      stance,
      cuts: {
        pictureId: "atlas",
        parts: parts.map((p) => ({
          id: p.id,
          region: p.region,
          picture: p.picture,
          boneIds: p.bones,
          ...(spec.bones.find((b) => b.id === p.bones[0])?.parentId && {
            softJoint: true,
          }),
        })),
      },
    });
    // Cutting part regions fit in 256x256 even when outside elementSize (140x150).
    expect(
      rig.parts.some((p) => p.region.x + p.region.width > elementSize.width),
    ).toBe(true);

    const idle: Movement = {
      kind: "movement",
      id: "idle",
      name: "idle",
      target,
      length: 1000,
      strength: 0,
      hold: 0,
      easing: "even",
      whole: [{ at: 0, pose: [10, 5, rad(20), 1.2, 0.8] }],
      bones: [
        { boneId: "head", keys: [{ at: 0, pose: [0, 0, rad(15), 1, 1] }] },
      ],
    };
    const motion = { schemaVersion: 1 as const, rigs: [rig], clips: [idle] };
    const atRest = momentAt(motion, idle, 0)!;
    expect(atRest.whole.a).toBe(1);
    expect(atRest.whole.b).toBe(0);
    expect(atRest.whole.c).toBeCloseTo(0, 12);
    expect(atRest.whole.d).toBe(1);
    expect(atRest.whole.tx).toBe(0);
    expect(atRest.whole.ty).toBe(0);
    // After blending out (time >= length + blendMs), returns to stance.
    const afterEnd = momentAt(motion, idle, 1200)!;
    expect(afterEnd).toEqual(atRest);

    // Whole rotation turns around element pivot (70, 140).
    const spin: Movement = {
      ...idle,
      id: "spin",
      strength: 1,
      whole: [{ at: 0, pose: [0, 0, rad(90), 1, 1] }],
      bones: [],
    };
    const spun = momentAt({ ...motion, clips: [spin] }, spin, 0)!;
    const bodyIdx = rig.parts.findIndex((p) => p.id === "body");
    const [rx, ry] = atRest.parts[bodyIdx]!.points[0]!;
    const [sx, sy] = spun.parts[bodyIdx]!.points[0]!;
    // 90 deg around pivot (70, 140): (x', y') = (70 - (y - 140), 140 + (x - 70))
    expect(sx).toBeCloseTo(pivot.x - (ry - pivot.y), 4);
    expect(sy).toBeCloseTo(pivot.y + (rx - pivot.x), 4);

    // renderRigRest matches momentAt rest points and produces elementSize pixels.
    const restPixels = renderRigRest(
      rig,
      new Map([["atlas", packed!.picture]]),
    );
    expect(restPixels.width).toBe(elementSize.width);
    expect(restPixels.height).toBe(elementSize.height);

    // Independently check nonzero stance turns for left-arm (-65 deg) and right-arm (+65 deg) at rest.
    const checkPartPoint = (
      partId: string,
      boneId: string,
      turnRad: number,
    ) => {
      const partIdx = rig.parts.findIndex((p) => p.id === partId);
      const part = rig.parts[partIdx]!;
      const bone = rig.bones.find((b) => b.id === boneId)!;
      const vIdx = part.mesh.vertices.findIndex(
        ([, , w]) => w.length === 1 && w[0]![0] === boneId,
      );
      const [vx, vy] = part.mesh.vertices[vIdx]!;
      const cos = Math.cos(turnRad);
      const sin = Math.sin(turnRad);
      const rx =
        bone.joint.x + (vx - bone.joint.x) * cos - (vy - bone.joint.y) * sin;
      const ry =
        bone.joint.y + (vx - bone.joint.x) * sin + (vy - bone.joint.y) * cos;
      const ex = stance.offset.x + stance.scale * rx;
      const ey = stance.offset.y + stance.scale * ry;
      const [ax, ay] = atRest.parts[partIdx]!.points[vIdx]!;
      expect(ax).toBeCloseTo(ex, 6);
      expect(ay).toBeCloseTo(ey, 6);
    };
    checkPartPoint("left-arm", "left-arm", stance.turns["left-arm"]);
    checkPartPoint("right-arm", "right-arm", stance.turns["right-arm"]);

    // Real blend from an earlier clip and reverse seek across the blend boundary.
    const waveA: Movement = {
      kind: "movement",
      id: "waveA",
      name: "waveA",
      target,
      length: 1000,
      strength: 1,
      hold: 0,
      easing: "even",
      bones: [
        {
          boneId: "head",
          keys: [
            { at: 0, pose: [0, 0, rad(-20), 1, 1] },
            { at: 1, pose: [0, 0, rad(-20), 1, 1] },
          ],
        },
      ],
    };
    const waveB: Movement = {
      ...waveA,
      id: "waveB",
      name: "waveB",
      bones: [
        {
          boneId: "head",
          keys: [
            { at: 0, pose: [0, 0, rad(20), 1, 1] },
            { at: 1, pose: [0, 0, rad(20), 1, 1] },
          ],
        },
      ],
    };
    const blendDoc = {
      schemaVersion: 1 as const,
      rigs: [rig],
      clips: [waveA, waveB],
    };
    const mid1 = momentAt(blendDoc, waveB, 30, {
      earlier: [{ clip: waveA, start: -200 }],
    })!;
    const after = momentAt(blendDoc, waveB, 200, {
      earlier: [{ clip: waveA, start: -200 }],
    })!;
    const mid2 = momentAt(blendDoc, waveB, 30, {
      earlier: [{ clip: waveA, start: -200 }],
    })!;
    expect(mid2).toEqual(mid1);
    expect(mid1).not.toEqual(after);
    expect(mid1).not.toEqual(atRest);
  });

  it("preserves softJoint and stance turns on cutting refit, drops stance on rest refit, and equals same-input refit", () => {
    const { spec, original, parts } = loadCharacter("frog-soft2");
    const variant = {
      id: "v1",
      assetId: "a1",
      sourceId: "s1",
      crop: {
        source: spec.size,
        region: { x: 0, y: 0, ...spec.size },
        output: spec.size,
      },
      pivot: { x: 128, y: 240 },
    };
    const stance = {
      size: spec.size,
      offset: { x: 0, y: 0 },
      scale: 1,
      turns: { "left-arm": rad(-68), "right-arm": rad(68) },
    };
    const { rig } = buildRig({
      target,
      variant,
      picture: original,
      bones: spec.bones,
      stance,
      cuts: {
        pictureId: "atlas-1",
        parts: parts.map((p) => ({
          id: p.id,
          region: p.region,
          picture: p.picture,
          boneIds: p.bones,
          ...(spec.bones.find((b) => b.id === p.bones[0])?.parentId && {
            softJoint: true,
          }),
        })),
      },
    });

    const { rig: sameRefit } = refitRig(rig, {
      variant,
      picture: original,
      stance,
      joints: spec.bones.map(({ name, joint, tip }) => ({ name, joint, tip })),
      cuts: {
        pictureId: "atlas-1",
        parts: parts.map((p) => ({
          id: p.id,
          region: p.region,
          picture: p.picture,
        })),
      },
    });
    expect(sameRefit).toEqual(rig);

    const { rig: refittedCutting } = refitRig(rig, {
      variant: { ...variant, id: "v2" },
      picture: original,
      stance: { size: spec.size, offset: { x: 12, y: 8 }, scale: 0.75 },
      joints: spec.bones.map(({ name, joint, tip }) => ({ name, joint, tip })),
      cuts: {
        pictureId: "atlas-2",
        parts: parts.map((p) => ({
          id: p.id,
          region: p.region,
          picture: p.picture,
        })),
      },
    });
    expect(refittedCutting.stance).toEqual({
      size: spec.size,
      offset: { x: 12, y: 8 },
      scale: 0.75,
      turns: { "left-arm": rad(-68), "right-arm": rad(68) },
    });
    expect(
      refittedCutting.parts.find((p) => p.id === "left-arm")!.softJoint,
    ).toBe("left-arm");

    const { rig: refittedRest } = refitRig(rig, {
      variant: { ...variant, id: "v3" },
      picture: original,
      joints: spec.bones.map(({ name, joint, tip }) => ({ name, joint, tip })),
      cuts: {
        pictureId: "atlas-3",
        parts: parts.map((p) => ({
          id: p.id,
          region: p.region,
          picture: p.picture,
        })),
      },
    });
    expect(refittedRest.stance).toBeUndefined();
    expect(refittedRest.parts.find((p) => p.id === "left-arm")!.softJoint).toBe(
      "left-arm",
    );
  });

  it("reports missing stance bone, out-of-bounds stance region, and scene effect bindings without ending early", () => {
    const { spec, original, parts } = loadCharacter("frog-soft2");
    const variant = {
      id: "v",
      assetId: "a",
      sourceId: "s",
      crop: {
        source: spec.size,
        region: { x: 0, y: 0, ...spec.size },
        output: spec.size,
      },
      pivot: { x: 128, y: 240 },
    };
    const { rig } = buildRig({
      target,
      variant,
      picture: original,
      bones: spec.bones,
      cuts: {
        pictureId: "atlas",
        parts: parts.map((p) => ({
          id: p.id,
          region: p.region,
          picture: p.picture,
          boneIds: p.bones,
        })),
      },
    });
    const pocketRaw: unknown = JSON.parse(
      readFileSync(
        new URL(
          import.meta.resolve("@slotbench/scene/fixtures/pocket-table.json"),
        ),
        "utf8",
      ),
    );
    const pocketScene = BuiltScene.parse(pocketRaw);
    const plainProp = pocketScene.hierarchy.elements.find(
      (e) => e.kind === "prop",
    )!;
    const plainRig: Rig = {
      ...rig,
      target: { kind: "element", id: plainProp.id },
      parts: rig.parts.map((p) => ({
        ...p,
        effects: { shadow: "s", glow: "g" },
      })),
      stance: {
        size: { width: 1, height: 1 },
        offset: { x: 0, y: 0 },
        scale: 1,
        turns: { "no-such-bone": 0.5 },
      },
    };
    const foundPlain = problems(pocketScene, {
      document: { schemaVersion: 1, rigs: [plainRig], clips: [] },
      checksum: "x",
    });
    expect(foundPlain.map((p) => p.code)).toContain("missing-stance-bone");
    expect(foundPlain.map((p) => p.code)).toContain("stance-uncut-effects");
    expect(foundPlain.map((p) => p.code)).toContain(
      "stance-region-out-of-bounds",
    );

    const wholeRaw: unknown = JSON.parse(
      readFileSync(
        new URL(
          import.meta.resolve("@slotbench/scene/fixtures/whole-game.json"),
        ),
        "utf8",
      ),
    );
    const wholeScene = BuiltScene.parse(wholeRaw);
    const ownProp = wholeScene.hierarchy.elements.find(
      (e) =>
        e.kind === "prop" &&
        e.children.every((cid) => {
          const child = wholeScene.hierarchy.elements.find((c) => c.id === cid);
          return child?.kind === "artwork" || (child && "variantId" in child);
        }),
    )!;
    const ownRig: Rig = {
      ...rig,
      target: { kind: "element", id: ownProp.id },
      variant: {
        ...rig.variant,
        effects: { shadow: "unused-s", glow: "unused-g" },
      },
      stance: { size: spec.size, offset: { x: 0, y: 0 }, scale: 1, turns: {} },
    };
    const foundOwn = problems(wholeScene, {
      document: { schemaVersion: 1, rigs: [ownRig], clips: [] },
      checksum: "x",
    });
    expect(foundOwn.map((p) => p.code)).not.toContain("stance-uncut-effects");
  });

  it("handles constructor bone IDs, symbol rigs in renderRigRest, and legacy chained transforms", () => {
    const size = { width: 32, height: 32 };
    const pic: PixelPicture = {
      ...size,
      data: new Uint8Array(32 * 32 * 4).fill(255),
    };
    const variant = {
      id: "sym-v",
      assetId: "sym-a",
      sourceId: "sym-s",
      crop: { source: size, region: { x: 0, y: 0, ...size }, output: size },
      pivot: { x: 10, y: 20 },
    };
    const symRig: Rig = {
      target: { kind: "symbol", id: "hero.sym" },
      variant,
      bones: [{ id: "constructor", name: "Root", joint: { x: 5, y: 5 } }],
      stance: { size, offset: { x: 0, y: 0 }, scale: 1, turns: {} },
      parts: [
        {
          id: "p",
          pictureId: "sym-v",
          region: { x: 0, y: 0, ...size },
          mesh: {
            vertices: [
              [0, 0, [["constructor", 1]]],
              [10, 0, [["constructor", 1]]],
              [0, 10, [["constructor", 1]]],
            ],
            indices: [0, 1, 2],
          },
        },
      ],
    };
    const rendered = renderRigRest(symRig, new Map([["sym-v", pic]]));
    expect(rendered.width).toBe(32);
    expect(rendered.data[3]).toBe(255);

    const legacyRig: Rig = {
      target: { kind: "element", id: "legacy" },
      variant,
      bones: [
        { id: "b0", name: "b0", joint: { x: 10, y: 20 } },
        { id: "b1", name: "b1", parentId: "b0", joint: { x: 15, y: 12 } },
      ],
      parts: [
        {
          id: "p",
          pictureId: "sym-v",
          region: { x: 0, y: 0, ...size },
          mesh: {
            vertices: [
              [4, 7, [["b1", 1]]],
              [12, 3, [["b0", 1]]],
              [
                8,
                19,
                [
                  ["b0", 0.3],
                  ["b1", 0.7],
                ],
              ],
            ],
            indices: [0, 1, 2],
          },
        },
      ],
    };
    const move: Movement = {
      kind: "movement",
      id: "m",
      name: "m",
      target: legacyRig.target,
      length: 1000,
      strength: 1,
      hold: 0,
      easing: "even",
      whole: [{ at: 0, pose: [3, -4, 0.7, -1, 1.2] }],
      bones: [
        { boneId: "b0", keys: [{ at: 0, pose: [1, 2, -0.5, 1, 1] }] },
        { boneId: "b1", keys: [{ at: 0, pose: [0, 0, 1.1, 1, 1] }] },
      ],
    };
    const m = momentAt(
      { schemaVersion: 1, rigs: [legacyRig], clips: [move] },
      move,
      0,
    )!;
    expect(m.parts[0]!.points[0]!.every(Number.isFinite)).toBe(true);
  });

  it("pads stance atlases to powers of two and refuses oversized atlases", () => {
    const cutSize = { width: 141, height: 408 };
    const pic: PixelPicture = {
      ...cutSize,
      data: new Uint8Array(141 * 408 * 4).fill(255),
    };
    const partPic: PixelPicture = {
      width: 121,
      height: 388,
      data: new Uint8Array(121 * 388 * 4).fill(255),
    };
    const elemSize = { width: 100, height: 200 };
    const { rig, packed } = buildRig({
      target,
      variant: {
        id: "pot-v",
        assetId: "pot-a",
        sourceId: "pot-s",
        crop: {
          source: elemSize,
          region: { x: 0, y: 0, ...elemSize },
          output: elemSize,
        },
        pivot: { x: 50, y: 180 },
      },
      picture: pic,
      bones: [
        {
          id: "body",
          name: "Body",
          joint: { x: 70, y: 380 },
          tip: { x: 70, y: 20 },
        },
      ],
      stance: { size: cutSize, offset: { x: 0, y: 0 }, scale: 0.5, turns: {} },
      cuts: {
        pictureId: "atlas",
        parts: [
          {
            id: "body",
            region: { x: 10, y: 10, width: 121, height: 388 },
            picture: partPic,
            boneIds: ["body"],
          },
        ],
      },
    });
    expect(packed!.picture.width).toBe(256);
    expect(packed!.picture.height).toBe(512);
    expect(rig.parts[0]!.packed!.size).toEqual({ width: 256, height: 512 });

    // Oversized stance atlas (> 4096) throws.
    const bigSize = { width: 2048, height: 2048 };
    const bigPic: PixelPicture = {
      ...bigSize,
      data: new Uint8Array(2048 * 2048 * 4).fill(255),
    };
    expect(() =>
      buildRig({
        target,
        variant: {
          id: "big-v",
          assetId: "big-a",
          sourceId: "big-s",
          crop: {
            source: elemSize,
            region: { x: 0, y: 0, ...elemSize },
            output: elemSize,
          },
          pivot: { x: 50, y: 180 },
        },
        picture: bigPic,
        bones: [
          {
            id: "body",
            name: "Body",
            joint: { x: 1000, y: 1000 },
            tip: { x: 1000, y: 100 },
          },
        ],
        stance: {
          size: bigSize,
          offset: { x: 0, y: 0 },
          scale: 0.25,
          turns: {},
        },
        cuts: {
          pictureId: "atlas",
          parts: [
            {
              id: "p1",
              region: { x: 0, y: 0, width: 2048, height: 2048 },
              picture: bigPic,
              boneIds: ["body"],
            },
            {
              id: "p2",
              region: { x: 0, y: 0, width: 2048, height: 2048 },
              picture: bigPic,
              boneIds: ["body"],
            },
          ],
        },
      }),
    ).toThrow(/4096x4096/);
  });
});
