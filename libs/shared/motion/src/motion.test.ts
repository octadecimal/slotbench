import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  momentAt,
  motionChecksum,
  problems,
  readMotion,
  type MotionDocument,
  type Movement,
  type Pose,
} from "./index.js";

const target = { kind: "element", id: "fox" } as const;
const pose = (x = 0, angle = 0): Pose => [x, 0, angle, 1, 1];
const track = (first: Pose, last = first) => [
  { at: 0, pose: first },
  { at: 1, pose: last },
];
const clip = (id: string, x = 0): Movement => ({
  kind: "movement",
  id,
  name: id,
  target,
  length: 1000,
  strength: 1,
  hold: 0,
  easing: "linear",
  bones: [],
  whole: track(pose(x)),
});

const bend = {
  ...clip("bend"),
  bones: [{ boneId: "arm", keys: track(pose(), pose(0, Math.PI)) }],
};
const size = { width: 20, height: 20 };
const rectangle = { x: 0, y: 0, ...size };
function document(): MotionDocument {
  return {
    schemaVersion: 1,
    rigs: [
      {
        target,
        variant: {
          id: "variant",
          assetId: "art",
          sourceId: "source",
          crop: { source: size, region: rectangle, output: size },
          pivot: { x: 0, y: 0 },
          effects: { shadow: "shadow", glow: "glow" },
        },
        // Hierarchy order is independent of file order.
        bones: [
          {
            id: "arm",
            name: "Right arm",
            parentId: "body",
            joint: { x: 2, y: 2 },
          },
          { id: "body", name: "Body", joint: { x: 0, y: 0 } },
        ],
        parts: [
          {
            id: "body",
            pictureId: "variant",
            region: rectangle,
            mesh: {
              vertices: [
                [
                  4,
                  2,
                  [
                    ["body", 0.5],
                    ["arm", 0.5],
                  ],
                ],
                [0, 0, [["body", 1]]],
                [0, 2, [["body", 1]]],
              ],
              indices: [0, 1, 2],
            },
          },
          {
            id: "sleeve",
            pictureId: "cut",
            region: { x: 2, y: 2, width: 4, height: 4 },
            mesh: {
              vertices: [
                [4, 2, [["arm", 1]]],
                [2, 2, [["arm", 1]]],
                [4, 4, [["arm", 1]]],
              ],
              indices: [0, 1, 2],
            },
          },
        ],
      },
    ],
    clips: [bend, clip("still")],
  };
}

function pointAt(
  movement: Movement,
  time: number,
  part = 0,
  options?: Parameters<typeof momentAt>[3],
) {
  return momentAt(document(), movement, time, options)?.parts[part]?.points[0];
}

describe("motion files", () => {
  it("reads v1, preserves its picture snapshot, and hashes compact UTF-8 JSON", async () => {
    const input = document();
    const pretty = readMotion(JSON.stringify(input, null, 2));
    const compact = readMotion(JSON.stringify(input));
    expect(pretty).toEqual(input);
    expect(problems(pretty)).toEqual([]);
    expect(await motionChecksum(pretty)).toBe(await motionChecksum(compact));
    expect(
      await motionChecksum({
        clips: input.clips,
        rigs: input.rigs,
        schemaVersion: 1,
      }),
    ).toBe(await motionChecksum(compact));
    expect(await motionChecksum(pretty)).toBe(
      createHash("sha256").update(JSON.stringify(pretty)).digest("hex"),
    );
    expect(() => readMotion({ ...input, schemaVersion: 2 })).toThrow(
      "Unsupported motion schema version: 2",
    );
    expect(() => readMotion({ ...input, rigs: 4 })).toThrow();
    expect(() => readMotion("{")).toThrow(SyntaxError);
  });

  it("reports unresolved bones, cycles, malformed mesh bindings, and duplicate clip names", () => {
    const input = document();
    const rig = input.rigs[0]!;
    rig.bones[0]!.parentId = "missing";
    rig.bones.push({
      id: "loop",
      name: "Loop",
      parentId: "loop",
      joint: { x: 0, y: 0 },
    });
    rig.parts[0]!.mesh.vertices[0]![2] = [["missing", 0.2]];
    rig.parts[0]!.mesh.indices[0] = 10;
    input.clips.push({
      ...bend,
      id: "other",
      bones: [{ boneId: "missing", keys: track(pose()) }],
    });
    expect(problems(input).map(({ code }) => code)).toEqual([
      "missing-parent",
      "bone-cycle",
      "mesh-index",
      "weight-sum",
      "missing-weight-bone",
      "duplicate-clip-name",
      "missing-track-bone",
    ]);
    expect(momentAt(input, bend, 200)).toBeUndefined();
  });

  it("keeps element and symbol rigs with the same ID independent", () => {
    const input = document();
    const elementRig = input.rigs[0]!;
    const symbol = { kind: "symbol", id: target.id } as const;
    const symbolMovement = {
      ...clip("symbol-bend", 10),
      name: bend.name,
      target: symbol,
    };
    input.rigs.push({
      ...elementRig,
      target: symbol,
      parts: elementRig.parts.slice(1),
    });
    input.clips.push(symbolMovement);
    expect(problems(input)).toEqual([]);
    expect(momentAt(input, bend, 0)?.parts).toHaveLength(2);
    expect(momentAt(input, symbolMovement, 0)?.parts).toEqual([
      {
        id: "sleeve",
        points: [
          [14, 2],
          [12, 2],
          [14, 4],
        ],
      },
    ]);
  });

  it("keeps a representative 178-point mesh and two clips below 3 KB gzip", () => {
    const input = document();
    const rig = input.rigs[0]!;
    const part = rig.parts[0]!;
    rig.parts = [part];
    part.mesh.vertices = Array.from({ length: 178 }, (_, i) => {
      const x = i % 13;
      const y = Math.floor(i / 13);
      const weight = Math.round((x / 12) * 100) / 100;
      return [
        x,
        y,
        [
          ["body", weight],
          ["arm", 1 - weight],
        ],
      ];
    });
    part.mesh.indices = [];
    for (let i = 0; i < 164; i += 1) {
      if (i % 13 === 12) continue;
      part.mesh.indices.push(i, i + 1, i + 13, i + 1, i + 14, i + 13);
    }
    const compact = JSON.stringify(readMotion(input));
    expect(problems(input)).toEqual([]);
    expect(gzipSync(compact).byteLength).toBeLessThan(3000);
  });
});

describe("momentAt", () => {
  it("bends weighted points and moves the cut sleeve in back-to-front order", () => {
    const moment = momentAt(document(), bend, 500);
    expect(moment?.parts.map(({ id }) => id)).toEqual(["body", "sleeve"]);
    expect(moment?.parts[0]?.points[0]).toEqual([3, 3]);
    expect(moment?.parts[1]?.points[0]).toEqual([2, 4]);
  });

  it("applies the whole movement about the variant pivot and through the hierarchy", () => {
    const input = document();
    input.rigs[0]!.variant.pivot = { x: 2, y: 2 };
    const movement = { ...bend, whole: track([10, 0, Math.PI / 2, 2, 1]) };
    const point = momentAt(input, movement, 0)?.parts[1]?.points[0];
    expect(point?.[0]).toBeCloseTo(12);
    expect(point?.[1]).toBeCloseTo(6);
  });

  it("holds the final pose, eases normalized keys, and preserves keys at zero strength", () => {
    const moving = {
      ...clip("travel"),
      hold: 200,
      easing: "smoothstep" as const,
      whole: track(pose(), pose(16)),
    };
    expect(pointAt(moving, 200)?.[0]).toBeCloseTo(6.5);
    expect(pointAt(moving, 900)).toEqual([20, 2]);
    const before = pointAt(moving, 400);
    moving.strength = 0;
    expect(pointAt(moving, 400)).toEqual([4, 2]);
    moving.strength = 1;
    expect(pointAt(moving, 400)).toEqual(before);
  });

  it("wraps the loop seam and gives the same results in shuffled order", () => {
    const moving = {
      ...clip("loop"),
      loop: { start: 0.25, end: 0.75 },
      whole: [
        { at: 0, pose: pose() },
        { at: 0.25, pose: pose(8) },
        { at: 0.5, pose: pose(20) },
        { at: 0.75, pose: pose(8) },
      ],
    };
    expect(pointAt(moving, 750)).toEqual([12, 2]);
    expect(pointAt(moving, 749)?.[0]).toBeCloseTo(12.048);
    expect(pointAt(moving, 751)?.[0]).toBeCloseTo(12.048);
    expect(pointAt(moving, 1100)).toEqual(pointAt(moving, 600));
    const times = [0, 600, 750, 1100];
    const expected = times.map((time) => pointAt(moving, time));
    for (const i of [2, 0, 3, 1])
      expect(pointAt(moving, times[i]!)).toEqual(expected[i]);
  });

  it("advances both movements at three blend moments", () => {
    const incoming = { ...clip("new"), whole: track(pose(40), pose(140)) };
    const earlier = { ...clip("old"), whole: track(pose(), pose(100)) };
    const options = { earlier: [{ clip: earlier, start: -200 }] };
    expect(pointAt(incoming, 0, 0, options)?.[0]).toBeCloseTo(24);
    expect(pointAt(incoming, 60, 0, options)?.[0]).toBeCloseTo(40);
    expect(pointAt(incoming, 120, 0, options)?.[0]).toBeCloseTo(56);
  });

  it("blends from the still-advancing composite when a third clip starts", () => {
    const old = { clip: clip("old"), start: -100 };
    const middle = { clip: clip("middle", 24), start: -60 };
    const options = { earlier: [middle, old] };
    const incoming = clip("incoming", 48);
    expect(pointAt(incoming, 0, 0, options)?.[0]).toBeCloseTo(16);
    expect(pointAt(incoming, 30, 0, options)?.[0]).toBeCloseTo(29.5);
    expect(pointAt(incoming, 120, 0, options)).toEqual([52, 2]);
  });

  it("drops an oldest fourth predecessor and keeps different rigs independent", () => {
    const incoming = clip("current");
    const earlier = [
      { clip: clip("drop", 1000), start: -40 },
      { clip: clip("oldest", 40), start: -30 },
      { clip: clip("middle", 40), start: -20 },
      { clip: clip("latest", 40), start: -10 },
      {
        clip: {
          ...clip("symbol", 1000),
          target: { kind: "symbol" as const, id: "fox" },
        },
        start: -5,
      },
    ];
    expect(pointAt(incoming, 0, 0, { earlier })).toEqual([44, 2]);
  });

  it("interpolates and blends stored angles across more than a full turn", () => {
    const spinning = {
      ...clip("spin"),
      whole: track(pose(), pose(0, 3 * Math.PI)),
    };
    expect(pointAt(spinning, 500)?.[0]).toBeCloseTo(2);
    expect(pointAt(spinning, 500)?.[1]).toBeCloseTo(-4);
    const options = { earlier: [{ clip: clip("old"), start: -120 }] };
    const turned = { ...clip("turned"), whole: track(pose(0, 3 * Math.PI)) };
    expect(pointAt(turned, 60, 0, options)?.[1]).toBeCloseTo(-4);
  });
});
