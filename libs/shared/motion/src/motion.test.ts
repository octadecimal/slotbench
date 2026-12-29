import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  clipEnd,
  clipSubject,
  markersBetween,
  momentAt,
  motionChecksum,
  problems,
  readMotion,
  type MotionDocument,
  type Movement,
  type Pose,
  type Sequence,
} from "./index.js";
import { clipIndex, drawMovement, movementStarts } from "./moment.js";
import { maxDuration } from "./limits.js";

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
  easing: "even",
  bones: [],
  whole: track(pose(x)),
});

const bend = {
  ...clip("bend"),
  bones: [{ boneId: "arm", keys: track(pose(), pose(0, Math.PI)) }],
};
const size = { width: 20, height: 20 };
const rectangle = { x: 0, y: 0, ...size };
function document(): MotionDocument & { clips: Movement[] } {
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
    clips: [structuredClone(bend), clip("still")],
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
  it("keeps overlapping cut parts separate in registered picture, shadow and glow atlases", () => {
    const input = document();
    const [body, sleeve] = input.rigs[0]!.parts;
    const effects = { shadow: "packed-shadow", glow: "packed-glow" };
    const size = { width: 24, height: 20 };
    const bodyPacked = { size, region: { x: 0, y: 0, width: 20, height: 20 } };
    const sleevePacked = { size, region: { x: 20, y: 0, width: 4, height: 4 } };
    input.rigs[0]!.parts = [
      { ...body!, pictureId: "packed", packed: bodyPacked, effects },
      { ...sleeve!, pictureId: "packed", packed: sleevePacked, effects },
    ];
    const parsed = readMotion(JSON.stringify(input));
    expect(parsed.rigs[0]?.parts).toEqual(input.rigs[0]?.parts);
    expect(problems(parsed)).toEqual([]);
    expect(
      momentAt(parsed, bend, 500)?.parts.map(({ points }) => points[0]),
    ).toEqual([
      [3, 3],
      [2, 4],
    ]);

    const rig = input.rigs[0]!;
    const [back, cut] = rig.parts;
    for (const invalid of [
      { region: sleevePacked.region },
      { size },
      { size, region: { ...sleevePacked.region, x: 21 } },
      { size, region: { ...sleevePacked.region, y: 17 } },
    ]) {
      expect(() =>
        readMotion({
          ...input,
          rigs: [{ ...rig, parts: [back, { ...cut, packed: invalid }] }],
        }),
      ).toThrow();
    }
  });

  it("round-trips a bone tip without changing the calculated pose", () => {
    const input = document();
    const expected = momentAt(input, bend, 500);
    expect(expected).toBeDefined();
    const tip = { x: 7, y: 3 };
    input.rigs[0]!.bones[0]!.tip = tip;
    const parsed = readMotion(JSON.stringify(input));
    expect(parsed.rigs[0]?.bones[0]?.tip).toEqual(tip);
    expect(momentAt(parsed, parsed.clips[0]!, 500)).toEqual(expected);
  });

  it("rejects strengths outside the inclusive zero-to-two range", () => {
    const input = document();
    for (const strength of [-0.01, 0, 2, 2.01]) {
      const file = { ...input, clips: [{ ...bend, strength }] };
      if (strength < 0 || strength > 2)
        expect(() => readMotion(file)).toThrow();
      else expect(readMotion(file).clips[0]).toMatchObject({ strength });
    }
  });

  it("reports duplicate clip IDs and trimmed names while playing the supplied clip", () => {
    const input = document();
    input.rigs[0]!.bones[0]!.name = "  Right arm ";
    input.clips.push({ ...bend, name: " bend ", whole: track(pose(10)) });
    const parsed = readMotion(input);
    expect(parsed.rigs[0]?.bones[0]?.name).toBe("Right arm");
    expect(parsed.clips.at(-1)?.name).toBe("bend");
    expect(problems(input).map(({ code }) => code)).toEqual([
      "duplicate-clip",
      "duplicate-clip-name",
    ]);
    const first = momentAt(parsed, parsed.clips[0]!, 500);
    const last = momentAt(parsed, parsed.clips.at(-1)!, 500);
    expect(first?.kind === "movement" && first.parts[0]?.points[0]).toEqual([
      3, 3,
    ]);
    expect(last?.kind === "movement" && last.parts[0]?.points[0]).toEqual([
      13, 3,
    ]);
  });

  it.each([
    "duplicate-track",
    "duplicate-part",
    "duplicate-weight-bone",
  ] as const)("refuses playback for %s", (code) => {
    const input = document();
    const rig = input.rigs[0]!;
    const movement = input.clips[0]!;
    assert(movement.kind === "movement");
    if (code === "duplicate-track")
      movement.bones = [...movement.bones, movement.bones[0]!];
    if (code === "duplicate-part") rig.parts.push(rig.parts[0]!);
    if (code === "duplicate-weight-bone")
      rig.parts[0]!.mesh.vertices[0]![2] = [
        ["body", 0.5],
        ["body", 0.5],
      ];
    expect(problems(input).map((issue) => issue.code)).toEqual([code]);
    expect(momentAt(input, movement, 500)).toBeUndefined();
  });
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
      hold: 1200,
      whole: track(pose(), pose(16)),
    };
    expect(
      readMotion({ ...document(), clips: [moving] }).clips[0],
    ).toMatchObject({ hold: 1200 });
    expect(pointAt(moving, 250)?.[0]).toBeCloseTo(6.5);
    expect(pointAt(moving, 500)).toEqual([12, 2]);
    expect(pointAt(moving, 1000)).toEqual([20, 2]);
    expect(pointAt(moving, 2199)).toEqual([20, 2]);
    const before = pointAt(moving, 400);
    moving.strength = 0;
    expect(pointAt(moving, 400)).toEqual([4, 2]);
    moving.strength = 1;
    expect(pointAt(moving, 400)).toEqual(before);
  });

  it.each([
    ["even", 6.5],
    ["soft", 5.0498046875],
    ["snappy", 11.9674334887],
    ["bouncy", 5.4583281875],
  ] as const)(
    "applies %s to clip progress before soft key interpolation",
    (easing, expected) => {
      const moving = {
        ...clip("feel"),
        easing,
        whole: track(pose(), pose(16)),
      };
      const time = easing === "bouncy" ? 125 : 250;
      expect(pointAt(moving, 0)).toEqual([4, 2]);
      expect(pointAt(moving, time)?.[0]).toBeCloseTo(expected, 8);
      expect(pointAt(moving, 1000)).toEqual([20, 2]);
    },
  );

  it("wraps the loop seam and gives the same results in shuffled order", () => {
    const moving = {
      ...clip("loop"),
      loop: { start: 250, end: 750 },
      whole: [
        { at: 0, pose: pose() },
        { at: 0.25, pose: pose(8) },
        { at: 0.5, pose: pose(20) },
        { at: 0.75, pose: pose(8) },
      ],
    };
    expect(pointAt(moving, 750)).toEqual([12, 2]);
    expect(pointAt(moving, 749)?.[0]).toBeCloseTo(12.000574464, 8);
    expect(pointAt(moving, 751)?.[0]).toBeCloseTo(12.000574464, 8);
    expect(pointAt(moving, 1100)).toEqual(pointAt(moving, 600));
    const times = [0, 600, 750, 1100];
    const expected = times.map((time) => pointAt(moving, time));
    for (const i of [2, 0, 3, 1])
      expect(pointAt(moving, times[i]!)).toEqual(expected[i]);
  });

  it.each([1100, 1199, 1200, 1500])(
    "jumps hard after %s ms, clamped to the held timeline",
    (end) => {
      const moving = {
        ...clip("held-loop"),
        hold: 200,
        loop: { start: 500, end },
        whole: track(pose(), pose(16)),
      };
      const seam = Math.min(end, 1200);
      expect(pointAt(moving, seam - 1)).toEqual([20, 2]);
      expect(pointAt(moving, seam)).toEqual([12, 2]);
      expect(pointAt(moving, seam + 500)).toEqual([20, 2]);
    },
  );

  it("temporarily disables a loop whose start no longer fits after shortening", () => {
    const moving = {
      ...clip("shortened"),
      hold: 200,
      loop: { start: 1100, end: 1600 },
      whole: track(pose(), pose(16)),
    };
    expect(pointAt({ ...moving, length: 800 }, 1600)).toEqual([20, 2]);
    for (const time of [1100, 1600]) {
      expect(pointAt({ ...moving, length: 900 }, time)).toEqual([20, 2]);
    }
    expect(pointAt(moving, 1200)).toEqual([20, 2]);
    const restored = { ...moving, length: 1400 };
    expect(pointAt(restored, 1600)).toEqual(pointAt(restored, 1100));
    expect(restored.loop).toEqual({ start: 1100, end: 1600 });
  });

  it("scales displacement at half and double strength", () => {
    const moving = { ...clip("strength"), whole: track(pose(8)) };
    expect(pointAt({ ...moving, strength: 0.5 }, 500)).toEqual([8, 2]);
    expect(pointAt({ ...moving, strength: 2 }, 500)).toEqual([20, 2]);
  });

  it("advances both movements at three blend moments", () => {
    const incoming = { ...clip("new"), whole: track(pose(40), pose(140)) };
    const earlier = { ...clip("old"), whole: track(pose(), pose(100)) };
    const options = { earlier: [{ clip: earlier, start: -200 }] };
    expect(pointAt(incoming, 0, 0, options)?.[0]).toBeCloseTo(14.4);
    expect(pointAt(incoming, 60, 0, options)?.[0]).toBeCloseTo(32.9008);
    expect(pointAt(incoming, 120, 0, options)?.[0]).toBeCloseTo(47.9744);
  });

  it("blends from the still-advancing composite when a third clip starts", () => {
    const old = { clip: clip("old"), start: -100 };
    const middle = { clip: clip("middle", 24), start: -60 };
    const options = { earlier: [middle, old] };
    const incoming = clip("incoming", 48);
    expect(pointAt(incoming, 0, 0, options)?.[0]).toBeCloseTo(16);
    expect(pointAt(incoming, 30, 0, options)?.[0]).toBeCloseTo(29.5);
    expect(pointAt(incoming, 120, 0, options)?.[0]).toBeCloseTo(52);
  });

  it("blends through a fourth predecessor smoothly and keeps different rigs independent", () => {
    const incoming = clip("current");
    const earlier = [
      { clip: clip("first", 1000), start: -40 },
      { clip: clip("oldest", 40), start: -30 },
      { clip: clip("middle", 60), start: -20 },
      { clip: clip("latest", 100), start: -10 },
      {
        clip: {
          ...clip("symbol", 1000),
          target: { kind: "symbol" as const, id: "fox" },
        },
        start: -5,
      },
    ];
    expect(pointAt(incoming, 0, 0, { earlier })?.[0]).toBeCloseTo(602.0555556);
  });

  it("blends a restarted clip from its own previous play and respects equal-start order", () => {
    const moving = { ...clip("restart"), whole: track(pose(), pose(16)) };
    expect(
      pointAt(moving, 0, 0, { earlier: [{ clip: moving, start: -500 }] }),
    ).toEqual([12, 2]);
    const a = { clip: clip("a", 5), start: 0 };
    const b = { clip: clip("b", 10), start: 0 };
    expect(pointAt(moving, 0, 0, { earlier: [a, b] })).toEqual([4, 2]);
    expect(pointAt(moving, 0, 0, { earlier: [b, a] })).toEqual([4, 2]);
    expect(pointAt(moving, -1, 0, { earlier: [a, b] })).toEqual([4, 2]);
    const earlyA = { ...a, start: -60 };
    const earlyB = { ...b, start: -60 };
    expect(pointAt(moving, 0, 0, { earlier: [earlyA, earlyB] })).toEqual([
      14, 2,
    ]);
    expect(pointAt(moving, 0, 0, { earlier: [earlyB, earlyA] })).toEqual([
      9, 2,
    ]);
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

describe("sequences", () => {
  const sequence: Sequence = {
    kind: "sequence",
    id: "win",
    name: "win",
    length: 2000,
    blocks: [
      { id: "later", clipId: "second", start: 600, length: 200 },
      { id: "earlier", clipId: "first", start: 500, length: 3000 },
    ],
    markers: [
      { name: "settle", at: 1800 },
      { name: "impact", at: 950 },
      { name: "flash", at: 950 },
      { name: "end", at: 2000 },
      { name: "start", at: 0 },
    ],
  };

  const first = { ...clip("first"), whole: track(pose(), pose(20)) };
  const second = clip("second", 120);
  const third = clip("third", 240);

  function at(
    sequence: Sequence,
    time: number,
    options?: Parameters<typeof momentAt>[3],
  ) {
    const input = document();
    input.clips.push(first, second, third, sequence);
    const result = momentAt(input, sequence, time, options);
    assert(result.kind === "sequence");
    return result.blocks;
  }

  it("selects one pose by start time, resumes the older block and holds its final pose", () => {
    expect(at(sequence, 499)).toEqual([]);
    const overlap = at(sequence, 700);
    expect(overlap.map(({ id }) => id)).toEqual(["later"]);
    expect(overlap[0]?.moment).toEqual(
      momentAt(document(), second, 100, {
        earlier: [{ clip: first, start: -100 }],
      }),
    );
    expect(at(sequence, 800)[0]?.id).toBe("earlier");
    for (const time of [920, 800, 860, 800]) {
      const returning = momentAt(document(), first, time - 500)!;
      const oldX = momentAt(document(), second, time - 600)!.parts[0]!
        .points[0]![0];
      const newX = returning.parts[0]!.points[0]![0];
      expect(at(sequence, time)[0]?.moment).toMatchObject({ kind: "movement" });
      const moment = at(sequence, time)[0]?.moment;
      assert(moment?.kind === "movement");
      expect(moment.parts[0]!.points[0]![0]).toBeCloseTo(
        oldX + (newX - oldX) * ((time - 800) / 120),
      );
    }
    expect(at(sequence, 1999)[0]?.moment).toEqual(
      momentAt(document(), first, 1499),
    );
    expect(at(sequence, 2000)).toEqual([]);
    expect(at(sequence, 700)).toEqual(overlap);
    const tied = {
      ...sequence,
      blocks: [{ ...sequence.blocks[0]!, start: 500 }, sequence.blocks[1]!],
    };
    expect(at(tied, 500)[0]).toMatchObject({
      id: "earlier",
      moment: momentAt(document(), first, 0),
    });
  });

  it("blends through an earlier block that ended before the third start", () => {
    const chain = {
      ...sequence,
      blocks: [
        { id: "a", clipId: first.id, start: 400, length: 110 },
        { id: "b", clipId: second.id, start: 500, length: 400 },
        { id: "c", clipId: third.id, start: 600, length: 400 },
      ],
    };
    for (const time of [619, 620]) {
      const block = at(chain, time)[0];
      expect(block?.id).toBe("c");
      expect(block?.moment).toEqual(
        momentAt(document(), third, time - 600, {
          earlier: [
            { clip: first, start: -200 },
            { clip: second, start: -100 },
          ],
        }),
      );
    }
  });

  it("uses the same movement history before and after a sequence", () => {
    const before = clip("idle", 40);
    expect(
      at(sequence, 500, { earlier: [{ clip: before, start: -300 }] })[0]
        ?.moment,
    ).toEqual(momentAt(document(), before, 800));
    const motion = document();
    motion.clips.push(first, second, sequence);
    expect(
      momentAt(motion, before, 0, {
        earlier: [{ clip: sequence, start: -2000 }],
      }),
    ).toEqual(momentAt(motion, first, 1500));
  });

  it("blends from a later-starting block of an earlier sequence", () => {
    const a = clip("a", 0);
    const future = clip("future", 400);
    const c = clip("c", 100);
    const seq1: Sequence = {
      ...sequence,
      id: "seq1",
      name: "seq1",
      blocks: [
        { id: "a", clipId: a.id, start: 0, length: 500 },
        { id: "future", clipId: future.id, start: 600, length: 500 },
      ],
    };
    const seq2: Sequence = {
      ...sequence,
      id: "seq2",
      name: "seq2",
      blocks: [{ id: "c", clipId: c.id, start: 350, length: 500 }],
    };
    const motion = document();
    motion.clips.push(a, future, c, seq1, seq2);
    expect(
      momentAt(motion, seq2, 350, { earlier: [{ clip: seq1, start: -300 }] }),
    ).toMatchObject({
      blocks: [{ id: "c", moment: momentAt(motion, future, 50) }],
    });
  });

  it("isolates the cell-less symbol and fixed cells while blending within a cell", () => {
    const motion = document();
    const target = { kind: "symbol", id: "bee" } as const;
    motion.rigs.push({ ...motion.rigs[0]!, target });
    const idle = { ...clip("idle", 8), target };
    const win = { ...clip("celebrate", 32), target };
    const fixed: Sequence = {
      ...sequence,
      blocks: [
        {
          id: "cell",
          clipId: win.id,
          start: 0,
          length: 500,
          place: { kind: "reel", column: 1, row: 1 },
        },
      ],
    };
    motion.clips.push(idle, win, fixed);
    const earlierIdle = [{ clip: idle, start: -125 }];
    const earlierWin = [{ clip: fixed, start: -125 }];
    const otherCell = { column: 1, row: 2 };
    const idlePose = momentAt(motion, idle, 0);
    const winPose = momentAt(motion, win, 0);
    expect(momentAt(motion, fixed, 0, { earlier: earlierIdle })).toMatchObject({
      blocks: [{ moment: winPose }],
    });
    expect(momentAt(motion, idle, 0, { earlier: earlierWin })).toEqual(
      idlePose,
    );
    expect(
      momentAt(motion, fixed, 0, { earlier: earlierIdle, position: otherCell }),
    ).toMatchObject({ blocks: [{ moment: winPose }] });
    expect(
      momentAt(motion, idle, 0, { earlier: earlierWin, position: otherCell }),
    ).toEqual(idlePose);
    const game: Sequence = {
      ...fixed,
      blocks: fixed.blocks.map((block) => ({
        ...block,
        place: { kind: "game" },
      })),
    };
    expect(
      momentAt(motion, idle, 0, {
        earlier: [{ clip: game, start: -125, position: { column: 1, row: 1 } }],
        position: otherCell,
      }),
    ).toEqual(idlePose);
    expect(
      momentAt(motion, idle, 0, {
        earlier: [{ clip: game, start: -125, position: otherCell }],
        position: otherCell,
      }),
    ).toEqual(winPose);
    expect(
      momentAt(motion, fixed, 0, {
        earlier: [{ clip: idle, start: -125, position: undefined }],
        position: otherCell,
      }),
    ).toMatchObject({ blocks: [{ moment: winPose }] });
    expect(
      momentAt(motion, fixed, 0, {
        earlier: earlierIdle,
        position: { column: 1, row: 1 },
      }),
    ).toMatchObject({ blocks: [{ moment: idlePose }] });
  });

  it("reports every marker once across edges, including markers with the same time", () => {
    const names = (from: number, to: number) =>
      markersBetween(sequence, from, to).map(({ name }) => name);
    expect(names(-1, 0)).toEqual(["start"]);
    expect(names(0, 950)).toEqual(["impact", "flash"]);
    expect(names(950, 1000)).toEqual([]);
    expect(names(1000, 2000)).toEqual(["settle", "end"]);
    expect(names(2000, 950)).toEqual([]);
    expect(names(1, 2000)).toEqual(["impact", "flash", "settle", "end"]);
  });

  it("refuses the whole sequence without a game position and resolves symbol blocks per cell", () => {
    const input = document();
    const symbol = { kind: "symbol", id: "bee" } as const;
    input.rigs.push({ ...input.rigs[0]!, target: symbol });
    const buzz = { ...first, target: symbol };
    input.clips.push(buzz);
    const position = { column: 1, row: 1 };
    const game: Sequence = {
      ...sequence,
      blocks: [
        { ...sequence.blocks[1]!, clipId: buzz.id, place: { kind: "game" } },
        {
          id: "fixed",
          clipId: buzz.id,
          start: 500,
          length: 200,
          place: { kind: "reel", column: 0, row: 0 },
        },
        { id: "unplaced", clipId: buzz.id, start: 500, length: 200 },
      ],
    };
    for (const time of [-1, 500, 2000]) {
      expect(momentAt(input, game, time)).toEqual({
        kind: "refused",
        reason: "missing-position",
      });
    }
    expect(momentAt(input, game, 550, { position })).toMatchObject({
      blocks: [
        { id: "earlier", place: { kind: "reel", ...position } },
        { id: "fixed", place: { kind: "reel", column: 0, row: 0 } },
      ],
    });
    expect(problems(input)).toEqual([]);
    input.clips.push(game);
    expect(problems(input).map(({ code }) => code)).toEqual(["symbol-place"]);
  });

  it("ignores a block placement on an element movement", () => {
    const edited: Sequence = {
      ...sequence,
      blocks: [
        { ...sequence.blocks[0]!, place: { kind: "game" } },
        sequence.blocks[1]!,
      ],
    };
    expect(at(edited, 700)).toEqual(at(sequence, 700));
    const motion = document();
    motion.clips.push(first, second, edited);
    expect(problems(motion).map(({ code }) => code)).toEqual(["element-place"]);
  });

  it("keeps blocks at or after the end without playing them or requiring a game position", () => {
    const motion = document();
    const symbol = {
      ...clip("symbol"),
      target: { kind: "symbol", id: "bee" },
    } satisfies Movement;
    const shortened: Sequence = {
      ...sequence,
      blocks: [
        {
          id: "edge",
          clipId: symbol.id,
          start: 2000,
          length: 100,
          place: { kind: "game" },
        },
        {
          id: "after",
          clipId: symbol.id,
          start: 2100,
          length: 100,
          place: { kind: "game" },
        },
        {
          id: "missing",
          clipId: "missing",
          start: 0,
          length: 100,
          place: { kind: "game" },
        },
        {
          id: "nested",
          clipId: sequence.id,
          start: 0,
          length: 100,
          place: { kind: "game" },
        },
      ],
    };
    motion.clips.push(symbol, shortened);
    expect(readMotion(motion).clips.at(-1)).toEqual(shortened);
    for (const time of [0, 1999, 2000, 2100]) {
      expect(momentAt(motion, shortened, time)).toEqual({
        kind: "sequence",
        blocks: [],
      });
    }
    expect(
      problems(motion)
        .filter(({ path }) => path[2] === "blocks")
        .map(({ code }) => code),
    ).toEqual([
      "block-after-end",
      "block-after-end",
      "missing-clip",
      "nested-sequence",
    ]);
  });

  it("bounds each stored sequence time in milliseconds", () => {
    const block = {
      ...sequence.blocks[0]!,
      start: maxDuration,
      length: maxDuration,
    };
    const bounded = {
      ...sequence,
      length: maxDuration,
      blocks: [block],
      markers: [{ name: "end", at: maxDuration }],
    };
    const input = (value: Sequence) => ({ ...document(), clips: [value] });
    expect(readMotion(input(bounded)).clips[0]).toEqual(bounded);
    for (const invalid of [
      { ...bounded, length: maxDuration + 1 },
      { ...bounded, blocks: [{ ...block, start: maxDuration + 1 }] },
      { ...bounded, blocks: [{ ...block, length: maxDuration + 1 }] },
      { ...bounded, markers: [{ name: "end", at: maxDuration + 1 }] },
      { ...bounded, length: maxDuration - 1 },
    ]) {
      expect(() => readMotion(input(invalid))).toThrow();
    }
  });
});

it("keeps movement handovers continuous with up to four distinct playings", () => {
  const motion = document();
  const rig = motion.rigs[0]!;
  const playing = (x: number, start: number, end: number) => ({
    clip: clip(String(x), x),
    start,
    end,
  });
  const idle = playing(0, 0, 800);
  const check = (plays: readonly ReturnType<typeof playing>[]) => {
    const starts = movementStarts(clipIndex(motion), plays);
    for (const time of plays.flatMap(({ start, end }) => [start, end])) {
      if (
        !plays.some(({ start, end }) => start < time && time <= end) ||
        !plays.some(({ start, end }) => start <= time && time < end)
      )
        continue;
      const x = (at: number) =>
        drawMovement(rig, starts, at)!.parts[0]!.points[0]![0];
      expect(
        x(time),
        JSON.stringify({
          time,
          plays: plays.map(({ start, end }) => [start, end]),
        }),
      ).toBeCloseTo(x(time - 0.00001), 3);
    }
  };
  check([idle, playing(300, 184, 205), playing(150, 231, 244)]);
  check([idle, playing(300, 65, 158), playing(150, 76, 105)]);
  let seed = 481;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
  for (let round = 0; round < 240; round++) {
    const plays = Array.from({ length: (random() % 3) + 1 }, (_, index) => {
      const start = random() % 300;
      return playing(100 * (index + 1), start, start + 1 + (random() % 140));
    });
    check([idle, ...plays]);
  }
});

it("interrupts one of four rigs and returns at the same moments in either seek direction", () => {
  const motion: MotionDocument = document();
  const restRig = motion.rigs[0]!;
  const idles = ["fox", "bear", "owl", "bee"].map((id) => ({
    ...clip("idle-" + id),
    target: { ...target, id },
    loop: { start: 0, end: 1000 },
  }));
  motion.rigs = idles.map(({ target }) => ({ ...restRig, target }));
  const win = { ...clip("win", 40), length: 200 };
  expect(clipEnd(win)).toBe(200);
  expect(clipEnd(idles[0]!)).toBe(Infinity);
  expect(
    clipEnd({
      ...idles[0]!,
      loop: { start: 999, end: 1000 },
      length: 500,
      hold: 200,
    }),
  ).toBe(700);
  const starts = movementStarts(clipIndex(motion), [
    ...idles.map((clip) => ({ clip, start: 0 })),
    { clip: win, start: 200 },
  ]);
  motion.clips.push(win);
  const sequenceWin: Sequence = {
    kind: "sequence",
    id: "round",
    name: "Round",
    markers: [],
    length: 200,
    blocks: [{ id: "win", clipId: win.id, start: 0, length: 250 }],
  };
  const sequenceStarts = movementStarts(clipIndex(motion), [
    ...idles.map((clip) => ({ clip, start: 0 })),
    { clip: sequenceWin, start: 200 },
  ]);
  const [fox, bear, owl, bee] = motion.rigs;
  for (const [time, x] of [
    [460, 24],
    [260, 24],
    [520, 4],
    [400, 44],
    [460, 24],
  ] as const) {
    expect(drawMovement(fox!, starts, time)?.parts[0]?.points[0]?.[0]).toBe(x);
    expect(drawMovement(fox!, sequenceStarts, time)).toEqual(
      drawMovement(fox!, starts, time),
    );
    for (const rig of [bear!, owl!, bee!]) {
      expect(drawMovement(rig, starts, time)?.parts[0]?.points[0]?.[0]).toBe(4);
    }
  }
  const again = movementStarts(clipIndex(motion), [
    ...idles.map((clip) => ({ clip, start: 0 })),
    { clip: win, start: 200 },
    { clip: { ...win, id: "again", whole: track(pose(80)) }, start: 460 },
  ]);
  expect(drawMovement(fox!, again, 460)?.parts[0]?.points[0]?.[0]).toBe(24);
  expect(drawMovement(fox!, again, 520)?.parts[0]?.points[0]?.[0]).toBe(44);
});

it("answers clipSubject with the target for movements and scene for all other clips", () => {
  expect(clipSubject(clip("m"))).toEqual(target);
  expect(
    clipSubject({
      kind: "effect",
      id: "e",
      name: "e",
      place: { kind: "element", id: "fox" },
      length: 500,
      recipe: {
        kind: "particles",
        emission: { kind: "burst", count: 1 },
        life: [100, 100],
        speed: [0, 0],
        angle: [0, 0],
        drag: 0,
        gravity: 0,
        spin: [0, 0],
        spread: [0, 0],
        size: [[0, 1]],
        opacity: [[0, 1]],
        color: [[0, 0xffffff]],
        sprite: { kind: "picture", pictureId: "variant" },
      },
    }),
  ).toEqual({ kind: "scene" });
  expect(
    clipSubject({
      kind: "frames",
      id: "f",
      name: "f",
      place: { kind: "screen" },
      sheet: "s",
      columns: 1,
      count: 1,
      fps: 10,
      length: 100,
      repeat: false,
    }),
  ).toEqual({ kind: "scene" });
  expect(
    clipSubject({
      kind: "sequence",
      id: "s",
      name: "s",
      length: 500,
      blocks: [],
      markers: [],
    }),
  ).toEqual({ kind: "scene" });
});
