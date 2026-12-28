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
        expect(part.softJoint).toBe(true);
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
  });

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
    expect(rig.parts[1]!.softJoint).toBe(true);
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
  });

  it("preserves softJoint and stance turns on cutting refit, and drops stance on rest refit", () => {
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
    const { rig } = buildRig({
      target,
      variant,
      picture: original,
      bones: spec.bones,
      stance: {
        size: spec.size,
        offset: { x: 0, y: 0 },
        scale: 1,
        turns: { "left-arm": rad(-68), "right-arm": rad(68) },
      },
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

    // Refit to another cutting picture: keeps softJoint & turns, takes new offset/scale.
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
    ).toBe(true);

    // Refit to a picture already at rest: drops stance, keeps softJoint.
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
      true,
    );
  });

  it("reports missing stance bone and uncut stance effects without ending early", () => {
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
    const brokenRig: Rig = {
      ...rig,
      variant: { ...rig.variant, effects: { shadow: "s", glow: "g" } },
      stance: {
        size: spec.size,
        offset: { x: 0, y: 0 },
        scale: 1,
        turns: { "no-such-bone": 0.5 },
      },
    };
    const pocketRaw: unknown = JSON.parse(
      readFileSync(
        new URL(
          import.meta.resolve("@slotbench/scene/fixtures/pocket-table.json"),
        ),
        "utf8",
      ),
    );
    const scene = BuiltScene.parse(pocketRaw);
    const found = problems(scene, {
      document: { schemaVersion: 1, rigs: [brokenRig], clips: [] },
      checksum: "x",
    });
    expect(found.map((p) => p.code)).toContain("missing-element");
    expect(found.map((p) => p.code)).toContain("missing-stance-bone");
    expect(found.map((p) => p.code)).toContain("stance-uncut-effects");
  });
});
