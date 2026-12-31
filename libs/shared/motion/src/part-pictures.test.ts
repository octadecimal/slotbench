import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { BuiltScene } from "@slotbench/scene";
import { Container, Mesh, Texture } from "pixi.js";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { maxEnclosedHoleNear, readPng } from "../test-support/pixels.js";
import { buildRig, placeJoints, refitRig, type PixelPicture } from "./build.js";
import { renderMomentPixels } from "./build-rest.js";
import {
  momentAt,
  motionChecksum,
  problems,
  readMotion,
  type MotionDocument,
  type Movement,
  type Pose,
  type Rig,
  type Sequence,
} from "./index.js";
import { sampleMovement } from "./movement-sample.js";
import { playMotion } from "./pixi/player.js";

const target = { kind: "element", id: "hero" } as const;
const rad = (deg: number) => (deg * Math.PI) / 180;
const pose = (x = 0, y = 0, angle = 0, sx = 1, sy = 1): Pose => [
  x,
  y,
  angle,
  sx,
  sy,
];

function solidPic(
  width: number,
  height: number,
  rgba: (x: number, y: number) => [number, number, number, number],
): PixelPicture {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      data.set(rgba(x, y), (y * width + x) * 4);
    }
  }
  return { width, height, data };
}

function assertCovers(
  mesh: Rig["parts"][number]["mesh"],
  source: PixelPicture,
  offsetX = 0,
  offsetY = 0,
) {
  const mask = new Uint8Array(source.width * source.height);
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const a = mesh.vertices[mesh.indices[i]!]!;
    const b = mesh.vertices[mesh.indices[i + 1]!]!;
    const c = mesh.vertices[mesh.indices[i + 2]!]!;
    const side = (p: typeof a, q: typeof b, x: number, y: number) =>
      (q[0] - p[0]) * (y - p[1]) - (q[1] - p[1]) * (x - p[0]);
    const left = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0]) - offsetX));
    const top = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1]) - offsetY));
    const right = Math.min(
      source.width,
      Math.ceil(Math.max(a[0], b[0], c[0]) - offsetX),
    );
    const bottom = Math.min(
      source.height,
      Math.ceil(Math.max(a[1], b[1], c[1]) - offsetY),
    );
    for (let row = top; row < bottom; row++) {
      for (let col = left; col < right; col++) {
        const px = col + offsetX + 0.5;
        const py = row + offsetY + 0.5;
        if (
          side(a, b, px, py) >= 0 &&
          side(b, c, px, py) >= 0 &&
          side(c, a, px, py) >= 0
        ) {
          mask[row * source.width + col] = 1;
        }
      }
    }
  }
  const uncovered = mask.findIndex(
    (covered, i) => !covered && source.data[i * 4 + 3]! > 0,
  );
  expect(uncovered).toBe(-1);
}

function makeSimpleRig(headPictures?: Rig["parts"][number]["pictures"]): Rig {
  const size = { width: 40, height: 40 };
  const rect = { x: 0, y: 0, ...size };
  return {
    target,
    variant: {
      id: "hero-v",
      assetId: "hero-a",
      sourceId: "hero-s",
      crop: { source: size, region: rect, output: size },
      pivot: { x: 20, y: 38 },
    },
    bones: [
      {
        id: "body",
        name: "Body",
        joint: { x: 20, y: 36 },
        tip: { x: 20, y: 16 },
      },
      {
        id: "head",
        name: "Head",
        parentId: "body",
        joint: { x: 20, y: 16 },
        tip: { x: 20, y: 4 },
      },
    ],
    parts: [
      {
        id: "body",
        pictureId: "body-pic",
        region: { x: 10, y: 16, width: 20, height: 22 },
        mesh: {
          vertices: [
            [10, 16, [["body", 1]]],
            [30, 16, [["body", 1]]],
            [30, 38, [["body", 1]]],
            [10, 38, [["body", 1]]],
          ],
          indices: [0, 1, 2, 0, 2, 3],
        },
      },
      {
        id: "head",
        pictureId: "head-open",
        region: { x: 10, y: 2, width: 20, height: 16 },
        ...(headPictures && { pictures: headPictures }),
        mesh: {
          vertices: [
            [10, 2, [["head", 1]]],
            [30, 2, [["head", 1]]],
            [30, 18, [["head", 1]]],
            [10, 18, [["head", 1]]],
          ],
          indices: [0, 1, 2, 0, 2, 3],
        },
      },
    ],
  };
}

function makeBlinkClip(overrides: Partial<Movement> = {}): Movement {
  return {
    kind: "movement",
    id: "blink",
    name: "blink",
    target,
    length: 1000,
    strength: 1,
    hold: 0,
    easing: "even",
    bones: [
      {
        boneId: "head",
        keys: [
          { at: 0, pose: pose() },
          { at: 1, pose: pose(0, 0, rad(15)) },
        ],
      },
    ],
    pictures: [
      {
        partId: "head",
        keys: [
          { at: 0.2, picture: "closed" },
          { at: 0.35, picture: null },
        ],
      },
    ],
    ...overrides,
  };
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

function loadFrogWithClosedHead() {
  const base = new URL("./fixtures/frog-soft2/", import.meta.url);
  const spec = FixtureSpec.parse(
    JSON.parse(readFileSync(new URL("rig.json", base), "utf8")),
  );
  const original = readPng(new URL("original.png", base));
  const headClosed = readPng(new URL("head-closed.png", base));
  const parts = spec.parts.map((part) => ({
    ...part,
    picture: readPng(new URL(part.file, base)),
  }));
  return { spec, original, parts, headClosed };
}

describe("part pictures (animatica-foundation/11c)", () => {
  it("jumps forward and backward across a picture change with identical results", () => {
    const rig = makeSimpleRig({ closed: { pictureId: "head-closed" } });
    const clip = makeBlinkClip();
    const motion = readMotion({ schemaVersion: 1, rigs: [rig], clips: [clip] });
    expect(problems(motion)).toEqual([]);

    const times = [0, 199, 200, 275, 349, 350, 500, 1000];
    const forward = times.map((t) => momentAt(motion, clip, t));
    expect(forward.map((m) => m?.parts[1]?.picture)).toEqual([
      undefined,
      undefined,
      "closed",
      "closed",
      "closed",
      undefined,
      undefined,
      undefined,
    ]);
    // Jumping backward and in shuffled order produces identical moments.
    for (const i of [6, 2, 7, 0, 4, 1, 5, 3]) {
      expect(momentAt(motion, clip, times[i]!)).toEqual(forward[i]);
    }
    // Parts without a picture change omit the picture property.
    expect("picture" in forward[0]!.parts[0]!).toBe(false);
    expect("picture" in forward[2]!.parts[0]!).toBe(false);
    expect("picture" in forward[0]!.parts[1]!).toBe(false);
  });

  it("shows the new picture at the exact change time and picks the later change on a tie", () => {
    const rig = makeSimpleRig({
      closed: { pictureId: "head-closed" },
      happy: { pictureId: "head-happy" },
    });
    const clip = makeBlinkClip({
      pictures: [
        {
          partId: "head",
          keys: [
            { at: 0.2, picture: "closed" },
            { at: 0.2, picture: "happy" },
            { at: 0.5, picture: "closed" },
            { at: 0.5, picture: null },
          ],
        },
      ],
    });
    const motion = readMotion({ schemaVersion: 1, rigs: [rig], clips: [clip] });
    expect(problems(motion)).toEqual([]);
    expect(momentAt(motion, clip, 199)?.parts[1]?.picture).toBeUndefined();
    expect(momentAt(motion, clip, 200)?.parts[1]?.picture).toBe("happy");
    expect(momentAt(motion, clip, 499)?.parts[1]?.picture).toBe("happy");
    expect(momentAt(motion, clip, 500)?.parts[1]?.picture).toBeUndefined();
  });

  it("repeats picture changes in a loop and shows the list's start state on wrap, not what the end left", () => {
    const rig = makeSimpleRig({
      closed: { pictureId: "head-closed" },
      happy: { pictureId: "head-happy" },
    });
    // Ends on "closed" at 0.8 with no reset; on loop wrap back to 0 it must show own picture.
    const endsClosed = makeBlinkClip({
      loop: { start: 0, end: 1000 },
      pictures: [{ partId: "head", keys: [{ at: 0.8, picture: "closed" }] }],
    });
    const motion1 = readMotion({
      schemaVersion: 1,
      rigs: [rig],
      clips: [endsClosed],
    });
    expect(momentAt(motion1, endsClosed, 900)?.parts[1]?.picture).toBe(
      "closed",
    );
    expect(
      momentAt(motion1, endsClosed, 1000)?.parts[1]?.picture,
    ).toBeUndefined();
    expect(
      momentAt(motion1, endsClosed, 1799)?.parts[1]?.picture,
    ).toBeUndefined();
    expect(momentAt(motion1, endsClosed, 1800)?.parts[1]?.picture).toBe(
      "closed",
    );

    // Starts with "happy" at 0, switches to "closed" at 0.8; on wrap back to 0 it must show "happy".
    const startsHappy = makeBlinkClip({
      loop: { start: 0, end: 1000 },
      pictures: [
        {
          partId: "head",
          keys: [
            { at: 0, picture: "happy" },
            { at: 0.8, picture: "closed" },
          ],
        },
      ],
    });
    const motion2 = readMotion({
      schemaVersion: 1,
      rigs: [rig],
      clips: [startsHappy],
    });
    expect(momentAt(motion2, startsHappy, 999)?.parts[1]?.picture).toBe(
      "closed",
    );
    expect(momentAt(motion2, startsHappy, 1000)?.parts[1]?.picture).toBe(
      "happy",
    );
  });

  it("moves picture changes proportionally when the clip length changes", () => {
    const rig = makeSimpleRig({ closed: { pictureId: "head-closed" } });
    const fast = makeBlinkClip({ length: 500 });
    const slow = makeBlinkClip({ length: 2000 });
    const motion = readMotion({
      schemaVersion: 1,
      rigs: [rig],
      clips: [fast, { ...slow, id: "slow", name: "slow" }],
    });
    // Keys at 0.2 and 0.35 -> 100..175 ms for fast, 400..700 ms for slow.
    expect(momentAt(motion, fast, 99)?.parts[1]?.picture).toBeUndefined();
    expect(momentAt(motion, fast, 100)?.parts[1]?.picture).toBe("closed");
    expect(momentAt(motion, fast, 174)?.parts[1]?.picture).toBe("closed");
    expect(momentAt(motion, fast, 175)?.parts[1]?.picture).toBeUndefined();

    expect(momentAt(motion, slow, 399)?.parts[1]?.picture).toBeUndefined();
    expect(momentAt(motion, slow, 400)?.parts[1]?.picture).toBe("closed");
    expect(momentAt(motion, slow, 699)?.parts[1]?.picture).toBe("closed");
    expect(momentAt(motion, slow, 700)?.parts[1]?.picture).toBeUndefined();
  });

  it("follows the clip's loop and ignores the clip's easing", () => {
    const rig = makeSimpleRig({ closed: { pictureId: "head-closed" } });
    // With snappy easing, at raw t = 0.25, eased t = 1 - 0.75^2.4 ≈ 0.4987 > 0.4.
    // A picture change at 0.4 must NOT trigger at t = 250 ms; it must trigger at 400 ms.
    const snappy = makeBlinkClip({
      easing: "snappy",
      loop: { start: 0, end: 1000 },
      pictures: [
        {
          partId: "head",
          keys: [
            { at: 0.4, picture: "closed" },
            { at: 0.6, picture: null },
          ],
        },
      ],
    });
    const motion = readMotion({
      schemaVersion: 1,
      rigs: [rig],
      clips: [snappy],
    });
    expect(momentAt(motion, snappy, 250)?.parts[1]?.picture).toBeUndefined();
    expect(momentAt(motion, snappy, 399)?.parts[1]?.picture).toBeUndefined();
    expect(momentAt(motion, snappy, 400)?.parts[1]?.picture).toBe("closed");
    expect(momentAt(motion, snappy, 599)?.parts[1]?.picture).toBe("closed");
    expect(momentAt(motion, snappy, 600)?.parts[1]?.picture).toBeUndefined();
    // Second loop still ignores easing.
    expect(momentAt(motion, snappy, 1250)?.parts[1]?.picture).toBeUndefined();
    expect(momentAt(motion, snappy, 1400)?.parts[1]?.picture).toBe("closed");
  });

  it("keeps the end picture while held at the end and returns to the part's own picture once inactive", () => {
    const rig = makeSimpleRig({ closed: { pictureId: "head-closed" } });
    const held = makeBlinkClip({
      length: 500,
      hold: 400,
      pictures: [{ partId: "head", keys: [{ at: 0.8, picture: "closed" }] }],
    });
    const seq: Sequence = {
      kind: "sequence",
      id: "seq",
      name: "seq",
      length: 1200,
      blocks: [{ id: "b1", clipId: held.id, start: 0, length: 900 }],
      markers: [],
    };
    const motion = readMotion({
      schemaVersion: 1,
      rigs: [rig],
      clips: [held, seq],
    });
    // Before 0.8 * 500 = 400 ms: own picture.
    expect(momentAt(motion, held, 399)?.parts[1]?.picture).toBeUndefined();
    // At 400 ms through the end of length (500) and throughout hold (500..899): stays "closed".
    expect(momentAt(motion, held, 400)?.parts[1]?.picture).toBe("closed");
    expect(momentAt(motion, held, 500)?.parts[1]?.picture).toBe("closed");
    expect(momentAt(motion, held, 899)?.parts[1]?.picture).toBe("closed");

    // In a sequence, held block keeps "closed" at 899, and at 900 is no longer active.
    const atHold = momentAt(motion, seq, 899);
    expect(atHold.kind).toBe("sequence");
    if (atHold.kind === "sequence") {
      const m = atHold.blocks[0]?.moment;
      expect(m?.kind === "movement" && m.parts[1]?.picture).toBe("closed");
    }
    const afterEnd = momentAt(motion, seq, 900);
    expect(afterEnd.kind === "sequence" && afterEnd.blocks).toEqual([]);
  });

  it("returns to the part's own picture at zero clip strength and zero play strength", () => {
    const rig = makeSimpleRig({ closed: { pictureId: "head-closed" } });
    const zeroClip = makeBlinkClip({ strength: 0 });
    const normalClip = makeBlinkClip({ id: "normal", name: "normal" });
    const motion = readMotion({
      schemaVersion: 1,
      rigs: [rig],
      clips: [zeroClip, normalClip],
    });
    expect(momentAt(motion, zeroClip, 250)?.parts[1]?.picture).toBeUndefined();
    expect(momentAt(motion, normalClip, 250)?.parts[1]?.picture).toBe("closed");
    expect(
      momentAt(motion, normalClip, 250, { strength: 0 })?.parts[1]?.picture,
    ).toBeUndefined();
    // Positive reduced strength still shows the picture (immediate switch, not a fade).
    expect(
      momentAt(motion, normalClip, 250, { strength: 0.25 })?.parts[1]?.picture,
    ).toBe("closed");
  });

  it("shows alternate pictures at strength 0 when keepPictures is set, without moving bones", () => {
    const rig = makeSimpleRig({ closed: { pictureId: "head-closed" } });
    const marked = makeBlinkClip({
      id: "marked",
      name: "marked",
      keepPictures: true,
      whole: [
        { at: 0, pose: [0, 0, 0, 1, 1] },
        { at: 0.5, pose: [40, -20, 0.2, 1.1, 0.9] },
      ],
    });
    const motion = readMotion({
      schemaVersion: 1,
      rigs: [rig],
      clips: [marked],
    });
    expect(problems(motion)).toEqual([]);
    const moment = momentAt(motion, marked, 250, { strength: 0 });
    expect(moment?.parts[1]?.picture).toBe("closed");
    expect(moment?.whole.a).toBe(1);
    expect(moment?.whole.d).toBe(1);
    expect(moment?.whole.tx).toBe(0);
    expect(moment?.whole.ty).toBe(0);
    expect(
      momentAt(motion, marked, 500, { strength: 0 })?.parts[1]?.picture,
    ).toBeUndefined();
  });

  it("lets the newer clip decide the picture during a blend", () => {
    const rig = makeSimpleRig({
      closed: { pictureId: "head-closed" },
      happy: { pictureId: "head-happy" },
    });
    const older = makeBlinkClip({
      id: "older",
      name: "older",
      pictures: [{ partId: "head", keys: [{ at: 0, picture: "closed" }] }],
    });
    const newerHappy = makeBlinkClip({
      id: "newer-happy",
      name: "newer-happy",
      pictures: [{ partId: "head", keys: [{ at: 0, picture: "happy" }] }],
    });
    const newerPlain = makeBlinkClip({
      id: "newer-plain",
      name: "newer-plain",
      pictures: undefined,
    });
    const motion = readMotion({
      schemaVersion: 1,
      rigs: [rig],
      clips: [older, newerHappy, newerPlain],
    });
    // Mid-blend (60 ms of 120 ms) from older ("closed") to newerHappy ("happy"): newer decides.
    for (const t of [0, 60, 119, 120]) {
      expect(
        momentAt(motion, newerHappy, t, {
          earlier: [{ clip: older, start: -300 }],
        })?.parts[1]?.picture,
      ).toBe("happy");
    }
    // Mid-blend from older ("closed") to newerPlain (own picture): newer decides (own picture).
    for (const t of [0, 60, 119, 120]) {
      expect(
        momentAt(motion, newerPlain, t, {
          earlier: [{ clip: older, start: -300 }],
        })?.parts[1]?.picture,
      ).toBeUndefined();
    }
  });

  it("lets the older clip that goes on decide the picture when blending back", () => {
    const rig = makeSimpleRig({
      closed: { pictureId: "head-closed" },
      happy: { pictureId: "head-happy" },
    });
    const base = makeBlinkClip({
      id: "base",
      name: "base",
      length: 2000,
      pictures: [{ partId: "head", keys: [{ at: 0, picture: "closed" }] }],
    });
    const overlay = makeBlinkClip({
      id: "overlay",
      name: "overlay",
      length: 300,
      pictures: [{ partId: "head", keys: [{ at: 0, picture: "happy" }] }],
    });
    const seq: Sequence = {
      kind: "sequence",
      id: "blend-back",
      name: "blend-back",
      length: 1200,
      blocks: [
        { id: "bg", clipId: "base", start: 0, length: 1200 },
        { id: "fg", clipId: "overlay", start: 200, length: 300 },
      ],
      markers: [],
    };
    const motion = readMotion({
      schemaVersion: 1,
      rigs: [rig],
      clips: [base, overlay, seq],
    });
    const picAt = (time: number) => {
      const m = momentAt(motion, seq, time);
      expect(m.kind).toBe("sequence");
      if (m.kind !== "sequence") return undefined;
      const move = m.blocks[0]?.moment;
      expect(move?.kind).toBe("movement");
      return move?.kind === "movement" ? move.parts[1]?.picture : undefined;
    };
    expect(picAt(100)).toBe("closed");
    expect(picAt(250)).toBe("happy"); // blending into overlay -> overlay decides
    expect(picAt(499)).toBe("happy");
    // At 500..620, blending back to base -> base (older clip that goes on) decides immediately!
    expect(picAt(500)).toBe("closed");
    expect(picAt(560)).toBe("closed");
    expect(picAt(620)).toBe("closed");
  });

  it("returns immediately to the continuing older clip's picture or own picture when stopped mid-twist", () => {
    const rig = makeSimpleRig({ palm: { pictureId: "arm-palm" } });
    const idle = makeBlinkClip({
      id: "idle",
      name: "idle",
      length: 2000,
      bones: [{ boneId: "head", keys: [{ at: 0, pose: pose() }] }],
      pictures: undefined,
    });
    const twist = makeBlinkClip({
      id: "twist",
      name: "twist",
      length: 1000,
      bones: [
        {
          boneId: "head",
          keys: [
            { at: 0, pose: pose() },
            { at: 1, pose: pose(0, 0, rad(30)) },
          ],
        },
      ],
      pictures: [
        {
          partId: "head",
          keys: [
            { at: 0.3, picture: "palm" },
            { at: 0.7, picture: null },
          ],
        },
      ],
    });
    const seqWithIdle: Sequence = {
      kind: "sequence",
      id: "stop-over-idle",
      name: "stop-over-idle",
      length: 1200,
      blocks: [
        { id: "idle-b", clipId: "idle", start: 0, length: 1200 },
        // Twist cut off at 500 ms (mid-twist while "palm" is active).
        { id: "twist-b", clipId: "twist", start: 0, length: 500 },
      ],
      markers: [],
    };
    const motion = readMotion({
      schemaVersion: 1,
      rigs: [rig],
      clips: [idle, twist, seqWithIdle],
    });
    const before = momentAt(motion, seqWithIdle, 490);
    const duringBlendBack = momentAt(motion, seqWithIdle, 540);
    const afterBlendBack = momentAt(motion, seqWithIdle, 650);
    expect(
      before.kind === "sequence" &&
        before.blocks[0]?.moment.kind === "movement" &&
        before.blocks[0].moment.parts[1]?.picture,
    ).toBe("palm");
    // Stopped at 500: at 540 bones are still blending back from twist to idle,
    // while the picture already follows idle (own picture).
    expect(
      duringBlendBack.kind === "sequence" &&
        duringBlendBack.blocks[0]?.moment.kind === "movement" &&
        duringBlendBack.blocks[0].moment.parts[1]?.picture,
    ).toBeUndefined();
    expect(
      duringBlendBack.kind === "sequence" &&
        duringBlendBack.blocks[0]?.moment.kind === "movement" &&
        afterBlendBack.kind === "sequence" &&
        afterBlendBack.blocks[0]?.moment.kind === "movement" &&
        duringBlendBack.blocks[0].moment.parts[1]!.points[0]![0],
    ).not.toBeCloseTo(
      afterBlendBack.kind === "sequence" &&
        afterBlendBack.blocks[0]?.moment.kind === "movement"
        ? afterBlendBack.blocks[0].moment.parts[1]!.points[0]![0]
        : 0,
      3,
    );
  });

  it("plays picture changes inside a sequence and across sequence block blends", () => {
    const rig = makeSimpleRig({ closed: { pictureId: "head-closed" } });
    const blink = makeBlinkClip({ length: 400 });
    const seq: Sequence = {
      kind: "sequence",
      id: "win",
      name: "win",
      length: 1000,
      blocks: [{ id: "b", clipId: blink.id, start: 200, length: 400 }],
      markers: [],
    };
    const motion = readMotion({
      schemaVersion: 1,
      rigs: [rig],
      clips: [blink, seq],
    });
    // Blink keys at 0.2 and 0.35 of 400 ms -> 280..340 ms in sequence time.
    const at279 = momentAt(motion, seq, 279);
    const at280 = momentAt(motion, seq, 280);
    const at340 = momentAt(motion, seq, 340);
    expect(
      at279.kind === "sequence" &&
        at279.blocks[0]?.moment.kind === "movement" &&
        at279.blocks[0].moment.parts[1]?.picture,
    ).toBeUndefined();
    expect(
      at280.kind === "sequence" &&
        at280.blocks[0]?.moment.kind === "movement" &&
        at280.blocks[0].moment.parts[1]?.picture,
    ).toBe("closed");
    expect(
      at340.kind === "sequence" &&
        at340.blocks[0]?.moment.kind === "movement" &&
        at340.blocks[0].moment.parts[1]?.picture,
    ).toBeUndefined();
  });

  it("leaves out a missing picture or missing part while still moving, and reports every missing case in problems()", () => {
    const rig = makeSimpleRig({ closed: { pictureId: "head-closed" } });
    const clip = makeBlinkClip({
      pictures: [
        {
          partId: "head",
          keys: [
            { at: 0.1, picture: "missing-a" },
            { at: 0.3, picture: "closed" },
            { at: 0.5, picture: "missing-b" },
            { at: 0.7, picture: null },
          ],
        },
        {
          partId: "ghost",
          keys: [
            { at: 0.2, picture: "missing-c" },
            { at: 0.4, picture: "missing-d" },
          ],
        },
      ],
    });
    const motion = readMotion({ schemaVersion: 1, rigs: [rig], clips: [clip] });
    // Still moves even when named picture is missing.
    const mAt100 = momentAt(motion, clip, 100);
    expect(mAt100).toBeDefined();
    expect(mAt100?.parts[1]?.picture).toBeUndefined();
    expect(mAt100?.parts[1]?.points[0]).not.toEqual([10, 2]);
    // Valid picture in the same track still works.
    expect(momentAt(motion, clip, 300)?.parts[1]?.picture).toBe("closed");
    expect(momentAt(motion, clip, 500)?.parts[1]?.picture).toBeUndefined();

    // problems() reports EVERY missing case, not only the first!
    const issues = problems(motion);
    expect(issues.map(({ code, path }) => [code, path])).toEqual([
      [
        "missing-part-picture",
        ["clips", 0, "pictures", 0, "keys", 0, "picture"],
      ],
      [
        "missing-part-picture",
        ["clips", 0, "pictures", 0, "keys", 2, "picture"],
      ],
      ["missing-picture-part", ["clips", 0, "pictures", 1, "partId"]],
    ]);

    // Also reports when a second rig of the same subject has the part but lacks the picture.
    const rigWithoutClosed = makeSimpleRig(undefined);
    rigWithoutClosed.variant = { ...rigWithoutClosed.variant, id: "hero-v2" };
    const twoRigs = readMotion({
      schemaVersion: 1,
      rigs: [rig, rigWithoutClosed],
      clips: [makeBlinkClip()],
    });
    expect(problems(twoRigs).map(({ code, path }) => [code, path])).toEqual([
      [
        "missing-part-picture",
        ["clips", 0, "pictures", 0, "keys", 0, "picture"],
      ],
    ]);
  });

  it("covers visible pixels of all part pictures in the mesh, including one sticking out on every side and one much smaller", () => {
    const size = { width: 64, height: 64 };
    const region = { x: 0, y: 0, ...size };
    // Own picture: small centered 16x16 square (x: 24..40, y: 24..40).
    const own = solidPic(64, 64, (x, y) =>
      x >= 24 && x < 40 && y >= 24 && y < 40
        ? [120, 180, 90, 255]
        : [0, 0, 0, 0],
    );
    // Wider picture: sticks out on EVERY side (top, bottom, left, right: x: 6..58, y: 6..58).
    const wider = solidPic(64, 64, (x, y) =>
      x >= 6 && x < 58 && y >= 6 && y < 58 ? [220, 120, 40, 255] : [0, 0, 0, 0],
    );
    // Tiny picture: much smaller 4x4 square inside.
    const tiny = solidPic(64, 64, (x, y) =>
      x >= 30 && x < 34 && y >= 30 && y < 34
        ? [40, 120, 220, 255]
        : [0, 0, 0, 0],
    );
    const variant = {
      id: "hand-v",
      assetId: "hand-a",
      sourceId: "hand-s",
      crop: { source: size, region, output: size },
      pivot: { x: 32, y: 32 },
    };
    const { rig, packed } = buildRig({
      target,
      variant,
      picture: own,
      bones: [
        {
          id: "hand",
          name: "Hand",
          joint: { x: 32, y: 32 },
          tip: { x: 40, y: 32 },
        },
      ],
      cuts: {
        pictureId: "atlas",
        parts: [
          {
            id: "hand",
            region,
            picture: own,
            pictures: { wider, tiny },
            boneIds: ["hand"],
          },
        ],
      },
    });
    expect(
      problems(readMotion({ schemaVersion: 1, rigs: [rig], clips: [] })),
    ).toEqual([]);
    const mesh = rig.parts[0]!.mesh;
    assertCovers(mesh, own);
    assertCovers(mesh, wider);
    assertCovers(mesh, tiny);

    // Every named picture is packed into the same atlas with its own non-overlapping region.
    expect(packed).toBeDefined();
    expect(rig.parts[0]!.pictures?.wider?.pictureId).toBe("atlas");
    expect(rig.parts[0]!.pictures?.tiny?.pictureId).toBe("atlas");
    const rects = [
      rig.parts[0]!.packed!.region,
      rig.parts[0]!.pictures!.wider!.packed!.region,
      rig.parts[0]!.pictures!.tiny!.packed!.region,
    ];
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i]!;
        const b = rects[j]!;
        const disjoint =
          a.x + a.width <= b.x ||
          b.x + b.width <= a.x ||
          a.y + a.height <= b.y ||
          b.y + b.height <= a.y;
        expect(disjoint).toBe(true);
      }
    }
  });

  it("derives weights and joints from the part's own picture only, bending a two-bone part identically across pictures", () => {
    const size = { width: 80, height: 40 };
    const region = { x: 0, y: 0, ...size };
    const own = solidPic(80, 40, (x, y) =>
      x >= 10 && x < 70 && y >= 14 && y < 26
        ? [80, 160, 80, 255]
        : [0, 0, 0, 0],
    );
    // Second picture has an extra finger/lobe near the end, same arm region.
    const palm = solidPic(80, 40, (x, y) =>
      (x >= 10 && x < 70 && y >= 14 && y < 26) ||
      (x >= 55 && x < 74 && y >= 8 && y < 32)
        ? [220, 140, 60, 255]
        : [0, 0, 0, 0],
    );
    const variant = {
      id: "arm-v",
      assetId: "arm-a",
      sourceId: "arm-s",
      crop: { source: size, region, output: size },
      pivot: { x: 10, y: 20 },
    };
    const bones = [
      {
        id: "upper",
        name: "Upper",
        joint: { x: 12, y: 20 },
        tip: { x: 40, y: 20 },
      },
      {
        id: "forearm",
        name: "Forearm",
        parentId: "upper",
        joint: { x: 40, y: 20 },
        tip: { x: 68, y: 20 },
      },
    ];
    // Auto-placed joints come only from the part's own picture, ignoring the extra palm pixels.
    const jointsPlain = placeJoints({
      variant,
      picture: own,
      cuts: {
        pictureId: "atlas",
        parts: [{ id: "arm", region, picture: own }],
      },
    });
    const jointsWithPalm = placeJoints({
      variant,
      picture: own,
      cuts: {
        pictureId: "atlas",
        parts: [{ id: "arm", region, picture: own, pictures: { palm } }],
      },
    });
    expect(jointsWithPalm).toEqual(jointsPlain);

    const { rig } = buildRig({
      target,
      variant,
      picture: own,
      bones,
      cuts: {
        pictureId: "atlas",
        parts: [
          {
            id: "arm",
            region,
            picture: own,
            pictures: { palm },
            boneIds: ["upper", "forearm"],
          },
        ],
      },
    });
    assertCovers(rig.parts[0]!.mesh, own);
    assertCovers(rig.parts[0]!.mesh, palm);
    const bendPlain: Movement = {
      kind: "movement",
      id: "bend-plain",
      name: "bend-plain",
      target,
      length: 1000,
      strength: 1,
      hold: 0,
      easing: "even",
      bones: [
        { boneId: "upper", keys: [{ at: 0, pose: pose(0, 0, rad(-20)) }] },
        { boneId: "forearm", keys: [{ at: 0, pose: pose(0, 0, rad(-35)) }] },
      ],
    };
    const bendPalm: Movement = {
      ...bendPlain,
      id: "bend-palm",
      name: "bend-palm",
      pictures: [{ partId: "arm", keys: [{ at: 0, picture: "palm" }] }],
    };
    const motion = readMotion({
      schemaVersion: 1,
      rigs: [rig],
      clips: [bendPlain, bendPalm],
    });
    const mPlain = momentAt(motion, bendPlain, 500)!;
    const mPalm = momentAt(motion, bendPalm, 500)!;
    // Exact same vertex bend on both pictures!
    expect(mPalm.parts[0]!.points).toEqual(mPlain.parts[0]!.points);
    expect(mPlain.parts[0]!.picture).toBeUndefined();
    expect(mPalm.parts[0]!.picture).toBe("palm");
  });

  it("twists a two-bone arm up and back down with narrowing to 0.6 and hand to a third, keeping joints within half a pixel and no shoulder gap", () => {
    // Build a character with a body and a two-bone arm (upper arm + forearm) whose
    // second picture (palm) is created by script in a clearly different color (gold/orange vs teal).
    const size = { width: 140, height: 120 };
    const bodyRegion = { x: 16, y: 20, width: 44, height: 84 };
    const bodyPic = solidPic(bodyRegion.width, bodyRegion.height, (x, y) => {
      const dx = (x - 22) / 20;
      const dy = (y - 42) / 40;
      return dx * dx + dy * dy <= 1 ? [60, 110, 160, 255] : [0, 0, 0, 0];
    });
    const armRegion = { x: 48, y: 40, width: 76, height: 24 };
    const shoulder = { x: 56, y: 52 };
    const elbow = { x: 86, y: 52 };
    const handTip = { x: 118, y: 52 };
    const makeArmPic = (rgb: [number, number, number], widerHand: boolean) =>
      solidPic(armRegion.width, armRegion.height, (x, y) => {
        const gx = armRegion.x + x;
        const gy = armRegion.y + y;
        const dy = Math.abs(gy - 52);
        const halfH = widerHand && gx >= 98 ? 9 : 6;
        if (gx >= 50 && gx <= 118 && dy <= halfH) {
          return [...rgb, 255];
        }
        return [0, 0, 0, 0];
      });
    const armBack = makeArmPic([40, 150, 140], false); // teal: back of hand
    const armPalm = makeArmPic([235, 160, 45], true); // gold: palm (scripted contrasting color)

    const wholeData = new Uint8Array(size.width * size.height * 4);
    for (const [reg, pic] of [
      [bodyRegion, bodyPic],
      [armRegion, armBack],
    ] as const) {
      for (let y = 0; y < reg.height; y++) {
        for (let x = 0; x < reg.width; x++) {
          const s = (y * reg.width + x) * 4;
          if (pic.data[s + 3]! > 0) {
            const d = ((reg.y + y) * size.width + (reg.x + x)) * 4;
            wholeData.set(pic.data.subarray(s, s + 4), d);
          }
        }
      }
    }
    const variant = {
      id: "char-v",
      assetId: "char-a",
      sourceId: "char-s",
      crop: { source: size, region: { x: 0, y: 0, ...size }, output: size },
      pivot: { x: 38, y: 100 },
    };
    const bones = [
      {
        id: "body",
        name: "Body",
        joint: { x: 38, y: 98 },
        tip: { x: 38, y: 24 },
      },
      {
        id: "upper",
        name: "Upper arm",
        parentId: "body",
        joint: shoulder,
        tip: elbow,
      },
      {
        id: "forearm",
        name: "Forearm",
        parentId: "upper",
        joint: elbow,
        tip: handTip,
      },
    ];
    const { rig, packed } = buildRig({
      target,
      variant,
      picture: { ...size, data: wholeData },
      bones,
      cuts: {
        pictureId: "atlas",
        parts: [
          {
            id: "body",
            region: bodyRegion,
            picture: bodyPic,
            boneIds: ["body"],
          },
          {
            id: "arm",
            region: armRegion,
            picture: armBack,
            pictures: { palm: armPalm },
            boneIds: ["upper", "forearm"],
          },
        ],
      },
    });
    // One clip: arm goes up from +55° (hanging) to -45° (raised) while twisting over 100 ms
    // (300..400 ms, narrowest at 350 ms: upper scaleY 0.6, forearm scaleY 0.56 -> hand ~0.336),
    // holds palm, then lowers back to +55° while twisting back over 100 ms (700..800 ms, narrowest at 750 ms).
    const twistClip: Movement = {
      kind: "movement",
      id: "raise-and-lower",
      name: "raise-and-lower",
      target,
      length: 1000,
      strength: 1,
      hold: 0,
      easing: "even",
      bones: [
        {
          boneId: "upper",
          keys: [
            { at: 0.0, pose: pose(0, 0, rad(55), 1, 1) },
            { at: 0.3, pose: pose(0, 0, rad(15), 1, 1) },
            { at: 0.35, pose: pose(0, 0, rad(0), 1, 0.6) },
            { at: 0.4, pose: pose(0, 0, rad(-15), 1, 1) },
            { at: 0.5, pose: pose(0, 0, rad(-45), 1, 1) },
            { at: 0.6, pose: pose(0, 0, rad(-45), 1, 1) },
            { at: 0.7, pose: pose(0, 0, rad(-15), 1, 1) },
            { at: 0.75, pose: pose(0, 0, rad(0), 1, 0.6) },
            { at: 0.8, pose: pose(0, 0, rad(15), 1, 1) },
            { at: 1.0, pose: pose(0, 0, rad(55), 1, 1) },
          ],
        },
        {
          boneId: "forearm",
          keys: [
            { at: 0.0, pose: pose(0, 0, rad(0), 1, 1) },
            { at: 0.3, pose: pose(0, 0, rad(-10), 1, 1) },
            { at: 0.35, pose: pose(0, 0, rad(-12), 1, 0.56) },
            { at: 0.4, pose: pose(0, 0, rad(-15), 1, 1) },
            { at: 0.7, pose: pose(0, 0, rad(-15), 1, 1) },
            { at: 0.75, pose: pose(0, 0, rad(-12), 1, 0.56) },
            { at: 0.8, pose: pose(0, 0, rad(-10), 1, 1) },
            { at: 1.0, pose: pose(0, 0, rad(0), 1, 1) },
          ],
        },
      ],
      pictures: [
        {
          partId: "arm",
          keys: [
            { at: 0.35, picture: "palm" },
            { at: 0.75, picture: null },
          ],
        },
      ],
    };
    const motion = readMotion({
      schemaVersion: 1,
      rigs: [rig],
      clips: [twistClip],
    });
    expect(problems(motion)).toEqual([]);

    // Find mesh vertex closest to shoulder joint on the arm part to track joint drift.
    const armPart = rig.parts[1]!;
    let shoulderIdx = 0;
    let bestDist = Infinity;
    armPart.mesh.vertices.forEach(([vx, vy], idx) => {
      const d = Math.hypot(vx - shoulder.x, vy - shoulder.y);
      if (d < bestDist) {
        bestDist = d;
        shoulderIdx = idx;
      }
    });
    const sv = armPart.mesh.vertices[shoulderIdx]!;
    const offsetFromShoulder = Math.hypot(
      sv[0] - shoulder.x,
      sv[1] - shoulder.y,
    );

    // Sample every 10 ms through the whole clip.
    for (let t = 0; t <= 1000; t += 10) {
      const m = momentAt(motion, twistClip, t)!;
      // Exactly one picture of the arm is drawn at every step.
      const armMoments = m.parts.filter((p) => p.id === "arm");
      expect(armMoments).toHaveLength(1);
      const expectedPic = t >= 350 && t < 750 ? "palm" : undefined;
      expect(armMoments[0]!.picture, `t=${t}`).toBe(expectedPic);

      // Shoulder joint stays where it is within half a pixel.
      // (A vertex at distance `offsetFromShoulder` from the joint stays within offsetFromShoulder + 0.5.)
      const sp = armMoments[0]!.points[shoulderIdx]!;
      expect(
        Math.hypot(sp[0] - shoulder.x, sp[1] - shoulder.y),
        `shoulder at t=${t}`,
      ).toBeLessThanOrEqual(offsetFromShoulder + 0.5);

      // Rasterize the deformed pose with bind UVs and the moment's chosen arm picture.
      const frame = renderMomentPixels(
        rig,
        new Map([["atlas", packed!.picture]]),
        m,
      );
      expect(
        maxEnclosedHoleNear(frame, shoulder, 10),
        `shoulder gap at t=${t}`,
      ).toBeLessThanOrEqual(4);
      // Verify by actual rendered pixels that ONLY teal (back) or ONLY gold (palm) is drawn!
      let teal = 0;
      let gold = 0;
      for (let i = 0; i < frame.data.length; i += 4) {
        if (frame.data[i + 3]! < 128) continue;
        const r = frame.data[i]!;
        const g = frame.data[i + 1]!;
        const b = frame.data[i + 2]!;
        if (g > 130 && b > 120 && r < 70) teal++;
        if (r > 200 && g > 135 && b < 80) gold++;
      }
      if (expectedPic === "palm") {
        expect(gold, `palm pixels at t=${t}`).toBeGreaterThan(200);
        expect(teal, `no back-of-hand pixels at t=${t}`).toBe(0);
      } else {
        expect(teal, `back-of-hand pixels at t=${t}`).toBeGreaterThan(200);
        expect(gold, `no palm pixels at t=${t}`).toBe(0);
      }
    }
  }, 20_000);

  it("compensates for a fifth-shorter second arm picture across a 100 ms twist without hand-tip jumps and ends at its true proportions", () => {
    // Picture 1 (back of hand): length L1 = 60 px (x = 20..80), height H = 12 px (y = 24..36).
    // Picture 2 (palm): true length L2 = 0.8 * L1 = 48 px, height H = 12 px.
    // Prepared so its shoulder (20, 30), elbow (50, 30) and tip (80, 30) lie on Picture 1's.
    // A bright white 3x3 landmark marks the elbow joint in both pictures so drawn joint continuity is measured.
    const size = { width: 110, height: 60 };
    const region = { x: 10, y: 16, width: 80, height: 28 };
    const shoulder = { x: 20, y: 30 };
    const elbow = { x: 50, y: 30 };
    const tip = { x: 80, y: 30 };
    const drawArm = (
      rgb: [number, number, number],
      maxX: number,
    ): PixelPicture =>
      solidPic(region.width, region.height, (x, y) => {
        const gx = region.x + x;
        const gy = region.y + y;
        if (gx < 20 || gx > maxX || Math.abs(gy - 30) > 6) return [0, 0, 0, 0];
        if (Math.abs(gx - elbow.x) <= 2 && Math.abs(gy - elbow.y) <= 2) {
          return [255, 255, 255, 255];
        }
        return [...rgb, 255];
      });
    const armPic1 = drawArm([50, 140, 190], 80);
    const armPic2Prepared = drawArm([230, 130, 40], 80);
    const variant = {
      id: "arm-len-v",
      assetId: "arm-len-a",
      sourceId: "arm-len-s",
      crop: { source: size, region: { x: 0, y: 0, ...size }, output: size },
      pivot: shoulder,
    };
    const bones = [
      { id: "upper", name: "Upper", joint: shoulder, tip: elbow },
      { id: "forearm", name: "Forearm", parentId: "upper", joint: elbow, tip },
    ];
    const { rig, packed } = buildRig({
      target,
      variant,
      picture: solidPic(size.width, size.height, (x, y) =>
        x >= 20 && x <= 80 && Math.abs(y - 30) <= 6
          ? [50, 140, 190, 255]
          : [0, 0, 0, 0],
      ),
      bones,
      cuts: {
        pictureId: "atlas",
        parts: [
          {
            id: "arm",
            region,
            picture: armPic1,
            pictures: { palm: armPic2Prepared },
            boneIds: ["upper", "forearm"],
          },
        ],
      },
    });

    // Twist over 100 ms (t = 100..200 ms, picture changes at t = 150 ms) while arm raises steadily.
    // Along-arm scaleX goes 1.0 -> 0.89 -> 0.80 across the twist; across-arm scaleY goes 1 -> 0.6 -> 1.
    const clip: Movement = {
      kind: "movement",
      id: "unequal-twist",
      name: "unequal-twist",
      target,
      length: 300,
      strength: 1,
      hold: 0,
      easing: "even",
      bones: [
        {
          boneId: "upper",
          keys: [
            { at: 0, pose: pose(0, 0, rad(30), 1, 1) },
            { at: 1 / 3, pose: pose(0, 0, rad(10), 1, 1) },
            { at: 0.5, pose: pose(0, 0, rad(0), 0.89, 0.6) },
            { at: 2 / 3, pose: pose(0, 0, rad(-10), 0.8, 1) },
            { at: 1, pose: pose(0, 0, rad(-30), 0.8, 1) },
          ],
        },
      ],
      pictures: [{ partId: "arm", keys: [{ at: 0.5, picture: "palm" }] }],
    };
    const motion = readMotion({ schemaVersion: 1, rigs: [rig], clips: [clip] });
    expect(problems(motion)).toEqual([]);

    const measureDrawn = (frame: PixelPicture) => {
      // Measure tip (farthest drawn visible pixels from shoulder), elbow landmark centroid,
      // shoulder anchor (nearest drawn pixel), and drawn arm length & cross-axis thickness.
      let maxDist = 0;
      let minDist = Infinity;
      let elbowSumX = 0;
      let elbowSumY = 0;
      let elbowCount = 0;
      const visible: { x: number; y: number; d: number }[] = [];
      for (let y = 0; y < frame.height; y++) {
        for (let x = 0; x < frame.width; x++) {
          const i = (y * frame.width + x) * 4;
          if (frame.data[i + 3]! < 128) continue;
          const px = x + 0.5;
          const py = y + 0.5;
          const d = Math.hypot(px - shoulder.x, py - shoulder.y);
          if (d > maxDist) maxDist = d;
          if (d < minDist) minDist = d;
          visible.push({ x: px, y: py, d });
          if (
            frame.data[i]! > 220 &&
            frame.data[i + 1]! > 220 &&
            frame.data[i + 2]! > 220
          ) {
            elbowSumX += px;
            elbowSumY += py;
            elbowCount++;
          }
        }
      }
      // Centroid of pixels within 1.5 px of the farthest drawn extent gives a subpixel-stable tip.
      const tipPixels = visible.filter((p) => p.d >= maxDist - 1.5);
      const tipX =
        tipPixels.reduce((sum, p) => sum + p.x, 0) / tipPixels.length;
      const tipY =
        tipPixels.reduce((sum, p) => sum + p.y, 0) / tipPixels.length;
      // Compute drawn thickness perpendicular to the shoulder->tip axis around the midpoint.
      const ux =
        (tipX - shoulder.x) / Math.hypot(tipX - shoulder.x, tipY - shoulder.y);
      const uy =
        (tipY - shoulder.y) / Math.hypot(tipX - shoulder.x, tipY - shoulder.y);
      const vx = -uy;
      const vy = ux;
      let minW = Infinity;
      let maxW = -Infinity;
      for (const p of visible) {
        const along = (p.x - shoulder.x) * ux + (p.y - shoulder.y) * uy;
        if (along > maxDist * 0.3 && along < maxDist * 0.7) {
          const w = (p.x - shoulder.x) * vx + (p.y - shoulder.y) * vy;
          if (w < minW) minW = w;
          if (w > maxW) maxW = w;
        }
      }
      return {
        tip: [tipX, tipY] as [number, number],
        elbow: [elbowSumX / elbowCount, elbowSumY / elbowCount] as [
          number,
          number,
        ],
        elbowCount,
        length: maxDist,
        minDist,
        thickness: maxW - minW + 1,
      };
    };

    const atlasMap = new Map([["atlas", packed!.picture]]);
    const restDrawn = measureDrawn(
      renderMomentPixels(rig, atlasMap, momentAt(motion, clip, 100)!),
    );

    // Step every 5 ms across the whole twist (100..200 ms): measure the DRAWN tip and elbow landmark.
    let prevTip: [number, number] | undefined;
    let prevElbow: [number, number] | undefined;
    for (let t = 100; t <= 200; t += 5) {
      const m = momentAt(motion, clip, t)!;
      expect(m.parts[0]!.picture).toBe(t >= 150 ? "palm" : undefined);
      const drawn = measureDrawn(renderMomentPixels(rig, atlasMap, m));
      expect(drawn.elbowCount, `elbow visible at t=${t}`).toBeGreaterThan(0);
      expect(drawn.minDist, `shoulder anchor at t=${t}`).toBeLessThan(1.5);
      if (prevTip && prevElbow) {
        const tipStep = Math.hypot(
          drawn.tip[0] - prevTip[0],
          drawn.tip[1] - prevTip[1],
        );
        const elbowStep = Math.hypot(
          drawn.elbow[0] - prevElbow[0],
          drawn.elbow[1] - prevElbow[1],
        );
        expect(
          tipStep,
          `drawn tip jump between t=${t - 5} and t=${t}`,
        ).toBeLessThan(2.5);
        expect(
          elbowStep,
          `drawn elbow jump between t=${t - 5} and t=${t}`,
        ).toBeLessThan(1.5);
      }
      prevTip = drawn.tip;
      prevElbow = drawn.elbow;
    }

    // At the end of the twist (t = 200 ms), the drawn palm picture has its true proportions:
    // length = 0.8 * rest length and thickness = 1.0 * rest thickness.
    const endDrawn = measureDrawn(
      renderMomentPixels(rig, atlasMap, momentAt(motion, clip, 200)!),
    );
    expect(endDrawn.length / restDrawn.length).toBeCloseTo(0.8, 1);
    expect(Math.abs(endDrawn.length / restDrawn.length - 0.8)).toBeLessThan(
      0.03,
    );
    expect(
      Math.abs(endDrawn.thickness / restDrawn.thickness - 1.0),
    ).toBeLessThan(0.1);
  });

  it("drops old named pictures on refit to new artwork so problems() flags clips, and rebuilds them when supplied", () => {
    const { spec, original, parts, headClosed } = loadFrogWithClosedHead();
    const variant = {
      id: "frog-v1",
      assetId: "frog-a",
      sourceId: "frog-s1",
      crop: {
        source: spec.size,
        region: { x: 0, y: 0, ...spec.size },
        output: spec.size,
      },
      pivot: { x: 128, y: 252 },
    };
    const buildInput = {
      target,
      variant,
      picture: original,
      bones: spec.bones,
      cuts: {
        pictureId: "atlas-v1",
        parts: parts.map((p) => ({
          id: p.id,
          region: p.region,
          picture: p.picture,
          boneIds: p.bones,
          ...(p.id === "head" && { pictures: { closed: headClosed } }),
        })),
      },
    };
    const built = buildRig(buildInput);
    const blink = makeBlinkClip();
    expect(
      problems(
        readMotion({ schemaVersion: 1, rigs: [built.rig], clips: [blink] }),
      ),
    ).toEqual([]);

    // Refit to new artwork without named pictures: old named pictures are dropped!
    const refitNew = refitRig(built.rig, {
      variant: { ...variant, id: "frog-v2" },
      picture: original,
      joints: spec.bones.map(({ name, joint, tip }) => ({ name, joint, tip })),
      cuts: {
        pictureId: "atlas-v2",
        parts: parts.map((p) => ({
          id: p.id,
          region: p.region,
          picture: p.picture,
        })),
      },
    });
    const refitHead = refitNew.rig.parts.find((p) => p.id === "head")!;
    expect(refitHead.pictures).toBeUndefined();
    const motionAfterRefit = readMotion({
      schemaVersion: 1,
      rigs: [refitNew.rig],
      clips: [blink],
    });
    expect(problems(motionAfterRefit).map((i) => i.code)).toEqual([
      "missing-part-picture",
    ]);
    // Playback never draws an old picture; it shows the new artwork's own head while still moving.
    expect(
      momentAt(motionAfterRefit, blink, 250)?.parts.find((p) => p.id === "head")
        ?.picture,
    ).toBeUndefined();

    // Round-trip refit when the caller supplies the named pictures gives the exact same rig.
    const roundTrip = refitRig(built.rig, {
      ...buildInput,
      joints: spec.bones.map(({ name, joint, tip }) => ({ name, joint, tip })),
    });
    expect(roundTrip).toEqual(built);
  });

  it("leaves rigs without named pictures identical to before when built, checked, played and refitted", async () => {
    const size = { width: 24, height: 16 };
    const bodyData = new Uint8Array(13 * 11 * 4);
    for (let y = 0; y < 11; y++) {
      for (let x = 0; x < 13; x++) {
        bodyData.set([20 + x * 10, 40 + y * 10, 180, 255], (y * 13 + x) * 4);
      }
    }
    const armData = new Uint8Array(9 * 7 * 4);
    for (let y = 0; y < 7; y++) {
      for (let x = 0; x < 9; x++) {
        armData.set([220, 60 + x * 10, 30 + y * 15, 255], (y * 9 + x) * 4);
      }
    }
    const input = {
      target: { kind: "element" as const, id: "legacy" },
      variant: {
        id: "legacy-v",
        assetId: "legacy-a",
        sourceId: "legacy-s",
        crop: { source: size, region: { x: 0, y: 0, ...size }, output: size },
        pivot: { x: 10, y: 14 },
      },
      picture: { ...size, data: new Uint8Array(24 * 16 * 4).fill(255) },
      bones: [
        { id: "b0", name: "b0", joint: { x: 6, y: 8 }, tip: { x: 6, y: 2 } },
        {
          id: "b1",
          name: "b1",
          parentId: "b0",
          joint: { x: 13, y: 6 },
          tip: { x: 20, y: 6 },
        },
      ],
      cuts: {
        pictureId: "legacy-atlas",
        parts: [
          {
            id: "body",
            region: { x: 1, y: 2, width: 13, height: 11 },
            picture: { width: 13, height: 11, data: bodyData },
            boneIds: ["b0"],
          },
          {
            id: "arm",
            region: { x: 13, y: 3, width: 9, height: 7 },
            picture: { width: 9, height: 7, data: armData },
            boneIds: ["b1"],
          },
        ],
      },
    };
    const { rig, packed } = buildRig(input);
    expect(rig.parts.every((p) => p.pictures === undefined)).toBe(true);
    expect(
      createHash("sha256").update(packed!.picture.data).digest("hex"),
    ).toBe("ea3a385469adb52d6f3c7b1ab1af3c6724f026e7cc256ed13b62b062bd4df67a");
    expect(
      createHash("sha256")
        .update(
          JSON.stringify([
            rig.parts[0]!.mesh.vertices,
            rig.parts[0]!.mesh.indices,
          ]),
        )
        .digest("hex"),
    ).toBe("5c9bd30408e6eb8af5d9884dcd7e76109df55b1f9a008c3a67f095a0275ffc10");
    const doc = readMotion({ schemaVersion: 1, rigs: [rig], clips: [] });
    expect(doc.schemaVersion).toBe(1);
    expect(await motionChecksum(doc)).toHaveLength(64);
    expect(refitRig(rig, { ...input, joints: rig.bones }).rig).toEqual(rig);
  });

  it("rejects decreasing picture key times and reports duplicate picture tracks and stance picture aliases", async () => {
    const rig = makeSimpleRig({ closed: { pictureId: "head-closed" } });
    // Decreasing key times are rejected by schema.
    expect(() =>
      readMotion({
        schemaVersion: 1,
        rigs: [rig],
        clips: [
          makeBlinkClip({
            pictures: [
              {
                partId: "head",
                keys: [
                  { at: 0.5, picture: "closed" },
                  { at: 0.3, picture: null },
                ],
              },
            ],
          }),
        ],
      }),
    ).toThrow();

    // Duplicate picture tracks for the same part are reported by problems() and refused by momentAt.
    const dupClip = makeBlinkClip({
      pictures: [
        { partId: "head", keys: [{ at: 0.2, picture: "closed" }] },
        { partId: "head", keys: [{ at: 0.5, picture: null }] },
      ],
    });
    const dupDoc = readMotion({
      schemaVersion: 1,
      rigs: [rig],
      clips: [dupClip],
    });
    expect(problems(dupDoc).map(({ code, path }) => [code, path])).toEqual([
      ["duplicate-picture-track", ["clips", 0, "pictures", 1, "partId"]],
    ]);
    expect(momentAt(dupDoc, dupClip, 250)).toBeUndefined();

    // Stance rig whose alternate picture aliases variant.id is caught by problems(scene, motion).
    const size = { width: 40, height: 40 };
    const rect = { x: 0, y: 0, ...size };
    const scene = BuiltScene.parse({
      projectId: "p",
      sceneId: "s",
      state: "built",
      schemaVersion: 1,
      revisionId: "r1",
      hierarchy: {
        roots: ["bg", "hero", "reels"],
        elements: [
          {
            id: "bg",
            name: "BG",
            kind: "background",
            assetId: "bg-a",
            variantId: "bg-v",
          },
          {
            id: "hero",
            name: "Hero",
            kind: "frame",
            assetId: "hero-a",
            variantId: "hero-v",
          },
          { id: "reels", name: "Reels", kind: "reels" },
        ],
      },
      layouts: {
        landscape: {
          size,
          safeArea: rect,
          placements: {
            bg: {
              position: { x: 0, y: 0 },
              scaleX: 1,
              scaleY: 1,
              rotation: 0,
              visible: true,
              opacity: 1,
            },
            hero: {
              position: { x: 0, y: 0 },
              scaleX: 1,
              scaleY: 1,
              rotation: 0,
              visible: true,
              opacity: 1,
            },
            reels: {
              position: { x: 0, y: 0 },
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
        opening: { x: 0, y: 0, width: 10, height: 10 },
        columns: 1,
        rows: 1,
        symbols: ["sun"],
      },
      variants: [
        {
          id: "bg-v",
          assetId: "bg-a",
          sourceId: "bg-s",
          crop: { source: size, region: rect, output: size },
          pivot: { x: 0, y: 0 },
        },
        {
          id: "hero-v",
          assetId: "hero-a",
          sourceId: "hero-s",
          crop: { source: size, region: rect, output: size },
          pivot: { x: 20, y: 38 },
        },
      ],
    });
    const stanceRig: Rig = {
      ...rig,
      stance: { size, offset: { x: 0, y: 0 }, scale: 1, turns: {} },
      parts: rig.parts.map((p) => ({
        ...p,
        pictureId: "atlas",
        packed: { size, region: p.region },
        ...(p.id === "head" && {
          pictures: { closed: { pictureId: "hero-v" } },
        }),
      })),
    };
    const stanceDoc: MotionDocument = readMotion({
      schemaVersion: 1,
      rigs: [stanceRig],
      clips: [makeBlinkClip()],
    });
    const checksum = await motionChecksum(stanceDoc);
    scene.animation = {
      motion: checksum,
      pictures: [],
      fitted: [{ target, variant: "hero-v" }],
    };
    const stanceProblems = problems(scene, { document: stanceDoc, checksum });
    expect(stanceProblems.map(({ code, path }) => [code, path])).toEqual([
      [
        "stance-picture-alias",
        ["rigs", 0, "parts", 1, "pictures", "closed", "pictureId"],
      ],
    ]);
  });

  it("ignores prototype keys like constructor or toString when checking part pictures", () => {
    const rig = makeSimpleRig({ closed: { pictureId: "head-closed" } });
    const clip = makeBlinkClip({
      pictures: [
        {
          partId: "head",
          keys: [
            { at: 0.1, picture: "constructor" },
            { at: 0.4, picture: "toString" },
          ],
        },
      ],
    });
    const motion = readMotion({ schemaVersion: 1, rigs: [rig], clips: [clip] });
    expect(momentAt(motion, clip, 150)?.parts[1]?.picture).toBeUndefined();
    expect(momentAt(motion, clip, 450)?.parts[1]?.picture).toBeUndefined();
    expect(problems(motion).map(({ code, path }) => [code, path])).toEqual([
      [
        "missing-part-picture",
        ["clips", 0, "pictures", 0, "keys", 0, "picture"],
      ],
      [
        "missing-part-picture",
        ["clips", 0, "pictures", 0, "keys", 1, "picture"],
      ],
    ]);
  });

  it("builds, checks, packs and draws a part with an empty own picture or empty named picture, and switches arm and vest-edge together", () => {
    const size = { width: 80, height: 60 };
    const bodyRegion = { x: 8, y: 8, width: 28, height: 44 };
    const armRegion = { x: 24, y: 20, width: 48, height: 20 };
    const edgeRegion = { x: 24, y: 18, width: 14, height: 24 };
    const emptyEdge = solidPic(edgeRegion.width, edgeRegion.height, () => [
      0, 0, 0, 0,
    ]);
    const visibleEdge = solidPic(edgeRegion.width, edgeRegion.height, (x, y) =>
      x >= 2 && x < 12 && y >= 4 && y < 20 ? [230, 30, 60, 255] : [0, 0, 0, 0],
    );
    const bodyPic = solidPic(bodyRegion.width, bodyRegion.height, () => [
      50, 90, 170, 255,
    ]);
    const armBack = solidPic(armRegion.width, armRegion.height, () => [
      40, 160, 150, 255,
    ]);
    const armPalm = solidPic(armRegion.width, armRegion.height, () => [
      235, 170, 40, 255,
    ]);
    const whole = solidPic(size.width, size.height, (x, y) =>
      x >= 8 && x < 72 && y >= 8 && y < 52 ? [50, 90, 170, 255] : [0, 0, 0, 0],
    );
    const variant = {
      id: "turtle-v",
      assetId: "turtle-a",
      sourceId: "turtle-s",
      crop: { source: size, region: { x: 0, y: 0, ...size }, output: size },
      pivot: { x: 22, y: 50 },
    };
    const bones = [
      {
        id: "body",
        name: "Body",
        joint: { x: 22, y: 48 },
        tip: { x: 22, y: 12 },
      },
      {
        id: "arm",
        name: "Arm",
        parentId: "body",
        joint: { x: 30, y: 30 },
        tip: { x: 68, y: 30 },
      },
    ];

    // 1) Own picture empty, named picture "palm" has the vest edge above the arm.
    const { rig, packed } = buildRig({
      target,
      variant,
      picture: whole,
      bones,
      cuts: {
        pictureId: "atlas",
        parts: [
          {
            id: "body",
            region: bodyRegion,
            picture: bodyPic,
            boneIds: ["body"],
          },
          {
            id: "arm",
            region: armRegion,
            picture: armBack,
            pictures: { palm: armPalm },
            boneIds: ["arm"],
          },
          {
            id: "vest-edge",
            region: edgeRegion,
            picture: emptyEdge,
            pictures: { palm: visibleEdge },
            boneIds: ["body"],
          },
        ],
      },
    });
    const edgePart = rig.parts.find((p) => p.id === "vest-edge")!;
    assertCovers(edgePart.mesh, visibleEdge, edgeRegion.x, edgeRegion.y);

    // Both arm and vest-edge switch together at 0.35 and back at 0.75.
    const clip: Movement = {
      kind: "movement",
      id: "twist-with-vest",
      name: "twist-with-vest",
      target,
      length: 1000,
      strength: 1,
      hold: 0,
      easing: "even",
      bones: [
        {
          boneId: "arm",
          keys: [
            { at: 0, pose: pose(0, 0, rad(20)) },
            { at: 0.5, pose: pose(0, 0, rad(-20)) },
            { at: 1, pose: pose(0, 0, rad(20)) },
          ],
        },
      ],
      pictures: [
        {
          partId: "arm",
          keys: [
            { at: 0.35, picture: "palm" },
            { at: 0.75, picture: null },
          ],
        },
        {
          partId: "vest-edge",
          keys: [
            { at: 0.35, picture: "palm" },
            { at: 0.75, picture: null },
          ],
        },
      ],
    };
    const motion = readMotion({ schemaVersion: 1, rigs: [rig], clips: [clip] });
    expect(problems(motion)).toEqual([]);

    const bodyRestPoints = rig.parts[0]!.mesh.vertices.map(([x, y]) => [x, y]);
    const baselineFrame = renderMomentPixels(
      rig,
      new Map([["atlas", packed!.picture]]),
      momentAt(motion, clip, 0)!,
    );
    const times = [
      ...Array.from({ length: 101 }, (_, i) => i * 10),
      349,
      749,
    ].sort((a, b) => a - b);
    for (const t of times) {
      const m = momentAt(motion, clip, t)!;
      // Body vertices never move during the arm twist + vest-edge switch.
      expect(m.parts[0]!.points, `body points at t=${t}`).toEqual(
        bodyRestPoints,
      );
      const armPic = m.parts[1]!.picture;
      const edgePic = m.parts[2]!.picture;
      // Never one changed without the other.
      expect(armPic, `t=${t}`).toBe(edgePic);
      const wantPalm = t >= 350 && t < 750;
      expect(armPic, `t=${t}`).toBe(wantPalm ? "palm" : undefined);

      const frame = renderMomentPixels(
        rig,
        new Map([["atlas", packed!.picture]]),
        m,
      );
      // Compare every pixel outside the arm sweep and vest-edge (x < 20, covering x=8..19 y=8..51 on the body):
      // nothing else on the body moves or changes at any frame or across the switch.
      let maxBodyDiff = 0;
      let checkedBodyPixels = 0;
      for (let y = 0; y < size.height; y++) {
        for (let x = 0; x < 20; x++) {
          const idx = (y * size.width + x) * 4;
          if (baselineFrame.data[idx + 3]! > 128) checkedBodyPixels++;
          for (let c = 0; c < 4; c++) {
            maxBodyDiff = Math.max(
              maxBodyDiff,
              Math.abs(frame.data[idx + c]! - baselineFrame.data[idx + c]!),
            );
          }
        }
      }
      expect(checkedBodyPixels).toBeGreaterThan(400);
      expect(maxBodyDiff, `body pixels outside arm/edge at t=${t}`).toBe(0);

      // Sample shoulder overlap pixel (30, 30) and count part colors across the frame.
      const at = (x: number, y: number) => {
        const i = (y * size.width + x) * 4;
        return [
          frame.data[i]!,
          frame.data[i + 1]!,
          frame.data[i + 2]!,
        ] as const;
      };
      const [sr, sg, sb] = at(30, 30);
      let redEdge = 0;
      let goldPalm = 0;
      let tealBack = 0;
      for (let i = 0; i < frame.data.length; i += 4) {
        if (frame.data[i + 3]! < 128) continue;
        const r = frame.data[i]!;
        const g = frame.data[i + 1]!;
        const b = frame.data[i + 2]!;
        if (r > 200 && g < 60 && b < 90) redEdge++;
        if (r > 200 && g > 140 && b < 80) goldPalm++;
        if (r < 70 && g > 130 && b > 120) tealBack++;
      }
      if (wantPalm) {
        // Vest edge (red) covers the palm's shoulder at (30, 30), while gold palm shows outside it.
        expect(sr, `shoulder red at t=${t}`).toBeGreaterThan(200);
        expect(sg, `shoulder green at t=${t}`).toBeLessThan(60);
        expect(sb, `shoulder blue at t=${t}`).toBeLessThan(90);
        expect(redEdge, `red vest-edge pixels at t=${t}`).toBeGreaterThan(100);
        expect(goldPalm, `gold palm pixels at t=${t}`).toBeGreaterThan(200);
        expect(tealBack, `no back-of-hand pixels at t=${t}`).toBe(0);
      } else {
        // Vest edge is empty; back-of-hand (teal) shows at the shoulder and along the arm.
        expect(redEdge, `no vest-edge pixels at t=${t}`).toBe(0);
        expect(goldPalm, `no palm pixels at t=${t}`).toBe(0);
        expect(tealBack, `back-of-hand pixels at t=${t}`).toBeGreaterThan(200);
      }
    }

    // 2) Reverse: visible own picture, empty named picture "hidden".
    const { rig: revRig, packed: revPacked } = buildRig({
      target,
      variant,
      picture: whole,
      bones,
      cuts: {
        pictureId: "atlas",
        parts: [
          {
            id: "body",
            region: bodyRegion,
            picture: bodyPic,
            boneIds: ["body"],
          },
          {
            id: "vest-edge",
            region: edgeRegion,
            picture: visibleEdge,
            pictures: { hidden: emptyEdge },
            boneIds: ["body"],
          },
        ],
      },
    });
    const hideClip: Movement = {
      ...clip,
      id: "hide-edge",
      name: "hide-edge",
      bones: [],
      pictures: [
        {
          partId: "vest-edge",
          keys: [
            { at: 0.2, picture: "hidden" },
            { at: 0.6, picture: null },
          ],
        },
      ],
    };
    const revMotion = readMotion({
      schemaVersion: 1,
      rigs: [revRig],
      clips: [hideClip],
    });
    expect(problems(revMotion)).toEqual([]);
    const countRed = (t: number) => {
      const frame = renderMomentPixels(
        revRig,
        new Map([["atlas", revPacked!.picture]]),
        momentAt(revMotion, hideClip, t)!,
      );
      let red = 0;
      for (let i = 0; i < frame.data.length; i += 4) {
        if (
          frame.data[i + 3]! > 128 &&
          frame.data[i]! > 200 &&
          frame.data[i + 1]! < 60
        ) {
          red++;
        }
      }
      return red;
    };
    expect(countRed(100)).toBeGreaterThan(100);
    expect(countRed(300)).toBe(0);
    expect(countRed(700)).toBeGreaterThan(100);

    // 3) Refuses a part whose own picture AND named pictures are all empty, or without named pictures.
    expect(() =>
      buildRig({
        target,
        variant,
        picture: whole,
        bones,
        cuts: {
          pictureId: "atlas",
          parts: [
            {
              id: "vest-edge",
              region: edgeRegion,
              picture: emptyEdge,
              pictures: { alsoEmpty: emptyEdge },
              boneIds: ["body"],
            },
          ],
        },
      }),
    ).toThrow("no visible pixels");
    expect(() =>
      buildRig({
        target,
        variant,
        picture: whole,
        bones,
        cuts: {
          pictureId: "atlas",
          parts: [
            {
              id: "vest-edge",
              region: edgeRegion,
              picture: emptyEdge,
              boneIds: ["body"],
            },
          ],
        },
      }),
    ).toThrow("no visible pixels");
  });

  it("keeps a packed empty alternate picture completely transparent at one-third and quarter scale without neighbor bleed", () => {
    const size = { width: 16, height: 16 };
    const rect = { x: 0, y: 0, ...size };
    const red = solidPic(16, 16, () => [220, 30, 30, 255]);
    const empty = solidPic(16, 16, () => [0, 0, 0, 0]);
    const { rig, packed } = buildRig({
      target,
      variant: {
        id: "red-v",
        assetId: "red-a",
        sourceId: "red-s",
        crop: { source: size, region: rect, output: size },
        pivot: { x: 8, y: 8 },
      },
      picture: red,
      bones: [
        {
          id: "part",
          name: "Part",
          joint: { x: 8, y: 8 },
          tip: { x: 15, y: 8 },
        },
      ],
      cuts: {
        pictureId: "atlas",
        parts: [
          {
            id: "part",
            region: rect,
            picture: red,
            pictures: { empty },
            boneIds: ["part"],
          },
        ],
      },
    });
    for (const scaleY of [1 / 3, 0.25]) {
      const clip: Movement = {
        kind: "movement",
        id: "narrow",
        name: "narrow",
        target,
        length: 100,
        strength: 1,
        hold: 0,
        easing: "even",
        bones: [
          { boneId: "part", keys: [{ at: 0, pose: pose(0, 0, 0, 1, scaleY) }] },
        ],
        pictures: [{ partId: "part", keys: [{ at: 0, picture: "empty" }] }],
      };
      const motion = readMotion({
        schemaVersion: 1,
        rigs: [rig],
        clips: [clip],
      });
      const frame = renderMomentPixels(
        rig,
        new Map([["atlas", packed!.picture]]),
        momentAt(motion, clip, 0)!,
      );
      let maxAlpha = 0;
      for (let i = 3; i < frame.data.length; i += 4) {
        if (frame.data[i]! > maxAlpha) maxAlpha = frame.data[i]!;
      }
      expect(maxAlpha, `bleed at scaleY=${scaleY}`).toBe(0);
    }
  });

  it("rejects missing rig pictures upfront for symbols and multi-element scenes without attaching drawings or hiding rest artwork", () => {
    const size = { width: 32, height: 32 };
    const rect = { x: 0, y: 0, ...size };
    const scene = BuiltScene.parse({
      projectId: "p",
      sceneId: "s",
      state: "built",
      schemaVersion: 1,
      revisionId: "1",
      hierarchy: {
        roots: ["bg", "reels"],
        elements: [
          {
            id: "bg",
            name: "BG",
            kind: "background",
            assetId: "bg-a",
            variantId: "bg-v",
          },
          { id: "reels", name: "Reels", kind: "reels" },
        ],
      },
      layouts: {
        landscape: {
          size,
          safeArea: rect,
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
              position: { x: 0, y: 0 },
              scaleX: 1,
              scaleY: 1,
              rotation: 0,
              visible: true,
              opacity: 1,
            },
          },
        },
      },
      grid: { opening: rect, columns: 1, rows: 1, symbols: ["sym"] },
      variants: [
        {
          id: "bg-v",
          assetId: "bg-a",
          sourceId: "bg-s",
          crop: { source: size, region: rect, output: size },
          pivot: { x: 0, y: 0 },
        },
      ],
    });
    const layers = [
      {
        kind: "artwork" as const,
        transform: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
        opacity: 1,
        tint: "#ffffff",
      },
    ];
    const makeRigWithAlt = (
      rigTarget: Rig["target"],
      ownPic: string,
      altPic: string,
    ): Rig => ({
      target: rigTarget,
      variant: {
        id: `${rigTarget.id}-v`,
        assetId: `${rigTarget.id}-a`,
        sourceId: `${rigTarget.id}-s`,
        crop: { source: size, region: rect, output: size },
        pivot: { x: 16, y: 16 },
      },
      bones: [{ id: "root", name: "Root", joint: { x: 16, y: 16 } }],
      parts: [
        {
          id: "part",
          pictureId: ownPic,
          region: rect,
          pictures: { alt: { pictureId: altPic } },
          mesh: {
            vertices: [
              [0, 0, [["root", 1]]],
              [32, 0, [["root", 1]]],
              [0, 32, [["root", 1]]],
            ],
            indices: [0, 1, 2],
          },
        },
      ],
    });

    // 1) Symbol missing its alternate picture must fail at playMotion startup, not at draw(500).
    const symMotion = readMotion({
      schemaVersion: 1,
      rigs: [
        makeRigWithAlt(
          { kind: "symbol", id: "sym" },
          "sym-open",
          "sym-missing-alt",
        ),
      ],
      clips: [],
    });
    expect(() =>
      playMotion(
        {
          layout: scene,
          pictures: new Map([["sym-open", Texture.WHITE]]),
          front: () => undefined,
          artwork: () => undefined,
          rig: () => ({
            parent: new Container(),
            rest: new Container(),
            layers,
          }),
        },
        symMotion,
      ),
    ).toThrow(/sym-missing-alt/);

    // 2) Two elements where the second misses an alternate: 3 failed attempts leave element 1 untouched.
    const parent1 = new Container();
    const rest1 = new Container();
    const parent2 = new Container();
    const rest2 = new Container();
    const twoElemMotion = readMotion({
      schemaVersion: 1,
      rigs: [
        makeRigWithAlt(
          { kind: "element", id: "first" },
          "first-open",
          "first-alt",
        ),
        makeRigWithAlt(
          { kind: "element", id: "second" },
          "second-open",
          "second-missing-alt",
        ),
      ],
      clips: [],
    });
    const pics = new Map([
      ["first-open", Texture.WHITE],
      ["first-alt", Texture.WHITE],
      ["second-open", Texture.WHITE],
    ]);
    for (let attempt = 0; attempt < 3; attempt++) {
      expect(() =>
        playMotion(
          {
            layout: scene,
            pictures: pics,
            front: () => undefined,
            artwork: () => undefined,
            rig: (r) =>
              r.target.id === "first"
                ? { parent: parent1, rest: rest1, layers }
                : { parent: parent2, rest: rest2, layers },
          },
          twoElemMotion,
        ),
      ).toThrow(/second-missing-alt/);
    }
    expect(parent1.children).toHaveLength(0);
    expect(rest1.renderable).toBe(true);
    expect(parent2.children).toHaveLength(0);
    expect(rest2.renderable).toBe(true);

    // 3) Even a late effect-layer failure on element 2 rolls back element 1 completely across 3 retries.
    const secondWithShadow = makeRigWithAlt(
      { kind: "element", id: "second" },
      "second-open",
      "second-alt",
    );
    secondWithShadow.parts[0]!.effects = {
      shadow: "second-missing-shadow",
      glow: "second-open",
    };
    const shadowLayers = [
      {
        kind: "shadow" as const,
        transform: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
        opacity: 0.5,
        tint: "#000000",
      },
      ...layers,
    ];
    const shadowMotion = readMotion({
      schemaVersion: 1,
      rigs: [
        makeRigWithAlt(
          { kind: "element", id: "first" },
          "first-open",
          "first-alt",
        ),
        secondWithShadow,
      ],
      clips: [],
    });
    const picsWithSecondAlt = new Map([...pics, ["second-alt", Texture.WHITE]]);
    for (let attempt = 0; attempt < 3; attempt++) {
      expect(() =>
        playMotion(
          {
            layout: scene,
            pictures: picsWithSecondAlt,
            front: () => undefined,
            artwork: () => undefined,
            rig: (r) =>
              r.target.id === "first"
                ? { parent: parent1, rest: rest1, layers }
                : { parent: parent2, rest: rest2, layers: shadowLayers },
          },
          shadowMotion,
        ),
      ).toThrow(/second-missing-shadow/);
    }
    expect(parent1.children).toHaveLength(0);
    expect(rest1.renderable).toBe(true);
    expect(parent2.children).toHaveLength(0);
    expect(rest2.renderable).toBe(true);
  });

  it("reports duplicate picture tracks even when the rig is missing and names each variant lacking a tracked part or picture", () => {
    // 1) Duplicate picture track reported even when rig is missing.
    const noRigClip = makeBlinkClip({
      pictures: [
        { partId: "head", keys: [{ at: 0.2, picture: "closed" }] },
        { partId: "head", keys: [{ at: 0.5, picture: null }] },
      ],
    });
    const noRigDoc = readMotion({
      schemaVersion: 1,
      rigs: [],
      clips: [noRigClip],
    });
    expect(problems(noRigDoc).map(({ code, path }) => [code, path])).toEqual([
      ["missing-rig", ["clips", 0, "target"]],
      ["duplicate-picture-track", ["clips", 0, "pictures", 1, "partId"]],
    ]);

    // 2) Three variants: v-land has head+closed, v-port lacks head part entirely, v-bonus has head without closed.
    const rigLand = makeSimpleRig({ closed: { pictureId: "head-closed" } });
    rigLand.variant = { ...rigLand.variant, id: "v-land" };
    const rigPort = makeSimpleRig(undefined);
    rigPort.variant = { ...rigPort.variant, id: "v-port" };
    rigPort.parts = rigPort.parts.filter((p) => p.id !== "head");
    const rigBonus = makeSimpleRig(undefined);
    rigBonus.variant = { ...rigBonus.variant, id: "v-bonus" };

    const multiDoc = readMotion({
      schemaVersion: 1,
      rigs: [rigLand, rigPort, rigBonus],
      clips: [makeBlinkClip()],
    });
    const multiIssues = problems(multiDoc);
    expect(multiIssues.map(({ code, path }) => [code, path])).toEqual([
      ["missing-picture-part", ["clips", 0, "pictures", 0, "partId"]],
      [
        "missing-part-picture",
        ["clips", 0, "pictures", 0, "keys", 0, "picture"],
      ],
    ]);
    expect(multiIssues[0]!.message).toContain("v-port");
    expect(multiIssues[1]!.message).toContain("v-bonus");
  });

  it("refuses a named picture whose pictureId collides with the own picture, another named picture, shadow or glow, naming both places", () => {
    const size = { width: 16, height: 16 };
    const rect = { x: 0, y: 0, ...size };
    const red = solidPic(16, 16, () => [220, 30, 30, 255]);
    const green = solidPic(16, 16, () => [30, 200, 60, 255]);
    const blue = solidPic(16, 16, () => [30, 60, 220, 255]);
    const variant = {
      id: "own-id",
      assetId: "a",
      sourceId: "s",
      crop: { source: size, region: rect, output: size },
      pivot: { x: 8, y: 8 },
      effects: { shadow: "shadow-id", glow: "glow-id" },
    };
    const bones = [
      { id: "body", name: "Body", joint: { x: 8, y: 8 }, tip: { x: 8, y: 2 } },
    ];

    // Collides with own picture ID.
    expect(() =>
      buildRig({
        target,
        variant,
        picture: red,
        bones,
        pictures: { closed: { pictureId: "own-id", picture: green } },
      }),
    ).toThrow(/own-id.*own picture.*closed|own-id.*closed.*own picture/i);

    // Collides with another named picture ID.
    expect(() =>
      buildRig({
        target,
        variant,
        picture: red,
        bones,
        pictures: {
          closed: { pictureId: "shared-alt", picture: green },
          happy: { pictureId: "shared-alt", picture: blue },
        },
      }),
    ).toThrow(/shared-alt.*closed.*happy/i);

    // Collides with shadow ID.
    expect(() =>
      buildRig({
        target,
        variant,
        picture: red,
        bones,
        pictures: { closed: { pictureId: "shadow-id", picture: green } },
      }),
    ).toThrow(/shadow-id.*shadow.*closed/i);

    // Collides with glow ID.
    expect(() =>
      buildRig({
        target,
        variant,
        picture: red,
        bones,
        pictures: { closed: { pictureId: "glow-id", picture: green } },
      }),
    ).toThrow(/glow-id.*glow.*closed/i);
  });

  it("keeps bones and picture from the exact same decision at the end, after the end, with a hold, with a loop, and with a second clip", () => {
    const rig = makeSimpleRig({
      palm: { pictureId: "head-palm" },
      closed: { pictureId: "head-closed" },
    });
    const holdClip: Movement = {
      kind: "movement",
      id: "hold-clip",
      name: "hold-clip",
      target,
      length: 100,
      hold: 20,
      strength: 1,
      easing: "even",
      bones: [
        {
          boneId: "head",
          keys: [
            { at: 0, pose: pose() },
            { at: 1, pose: pose(0, 0, rad(30)) },
          ],
        },
      ],
      pictures: [{ partId: "head", keys: [{ at: 1, picture: "palm" }] }],
    };
    const loopClip: Movement = {
      ...holdClip,
      id: "loop-clip",
      name: "loop-clip",
      loop: { start: 0, end: 120 },
    };
    const baseClip: Movement = {
      kind: "movement",
      id: "base-clip",
      name: "base-clip",
      target,
      length: 1000,
      hold: 0,
      strength: 1,
      easing: "even",
      bones: [
        { boneId: "head", keys: [{ at: 0, pose: pose(0, 0, rad(-15)) }] },
      ],
      pictures: [{ partId: "head", keys: [{ at: 0, picture: "closed" }] }],
    };
    const motion = readMotion({
      schemaVersion: 1,
      rigs: [rig],
      clips: [holdClip, loopClip, baseClip],
    });
    const restHead = rig.parts[1]!.mesh.vertices.map(([x, y]) => [x, y]);
    const endHead = momentAt(motion, holdClip, 100)!.parts[1]!.points;

    // 1) Standalone momentAt with hold: at 119, 120 (end), 121 (+1 ms), 999 (far after),
    // BOTH bones AND picture stay at the clip's final state.
    for (const t of [119, 120, 121, 999]) {
      const m = momentAt(motion, holdClip, t)!;
      expect(m.parts[1]!.points, `standalone hold bones at t=${t}`).toEqual(
        endHead,
      );
      expect(m.parts[1]!.picture, `standalone hold picture at t=${t}`).toBe(
        "palm",
      );
    }

    // 2) Standalone momentAt with loop: at 119 both at end; at 120 (wrap) BOTH wrap to start!
    expect(momentAt(motion, loopClip, 119)!.parts[1]!.points).toEqual(endHead);
    expect(momentAt(motion, loopClip, 119)!.parts[1]!.picture).toBe("palm");
    expect(momentAt(motion, loopClip, 120)!.parts[1]!.points).toEqual(restHead);
    expect(momentAt(motion, loopClip, 120)!.parts[1]!.picture).toBeUndefined();
    expect(momentAt(motion, loopClip, 220)!.parts[1]!.points).toEqual(endHead);
    expect(momentAt(motion, loopClip, 220)!.parts[1]!.picture).toBe("palm");

    // 3) In sequence / player with finite clipEnd (120 ms), alone and over baseClip:
    const seqAlone: Sequence = {
      kind: "sequence",
      id: "seq-alone",
      name: "seq-alone",
      length: 1000,
      blocks: [{ id: "b1", clipId: "hold-clip", start: 0, length: 120 }],
      markers: [],
    };
    const seqWithBase: Sequence = {
      kind: "sequence",
      id: "seq-with-base",
      name: "seq-with-base",
      length: 1000,
      blocks: [
        { id: "bg", clipId: "base-clip", start: 0, length: 1000 },
        { id: "fg", clipId: "hold-clip", start: 0, length: 120 },
      ],
      markers: [],
    };
    const seqMotion = readMotion({
      schemaVersion: 1,
      rigs: [rig],
      clips: [holdClip, baseClip, seqAlone, seqWithBase],
    });
    // Alone: at 119 active (endHead + palm), at 120/121/999 ended (no block).
    const alone119 = momentAt(seqMotion, seqAlone, 119);
    expect(
      alone119.kind === "sequence" &&
        alone119.blocks[0]?.moment.kind === "movement" &&
        alone119.blocks[0].moment.parts[1]?.picture,
    ).toBe("palm");
    for (const t of [120, 121, 999]) {
      const m = momentAt(seqMotion, seqAlone, t);
      expect(m.kind === "sequence" && m.blocks).toEqual([]);
    }
    // With baseClip underneath: at 119 -> holdClip (endHead + palm);
    // at 120, 121, 999 -> baseClip wins (blending back from 120..240, baseClip's "closed" picture decides).
    const over119 = momentAt(seqMotion, seqWithBase, 119);
    expect(
      over119.kind === "sequence" &&
        over119.blocks[0]?.moment.kind === "movement" &&
        over119.blocks[0].moment.parts[1]?.picture,
    ).toBe("palm");
    for (const t of [120, 121, 999]) {
      const m = momentAt(seqMotion, seqWithBase, t);
      expect(
        m.kind === "sequence" &&
          m.blocks[0]?.moment.kind === "movement" &&
          m.blocks[0].moment.parts[1]?.picture,
      ).toBe("closed");
    }

    // 4) Negative time in sampleMovement agrees for bones and picture (clamped to 0).
    const neg = sampleMovement(baseClip, -50);
    expect(neg.bones.get("head")).toEqual(pose(0, 0, rad(-15)));
    expect(neg.pictures?.get("head")).toBe("closed");
  });

  it("allows reading empty pictures records and arrays while buildRig omits empty pictures", () => {
    const size = { width: 16, height: 16 };
    const rect = { x: 0, y: 0, ...size };
    const red = solidPic(16, 16, () => [220, 30, 30, 255]);
    const variant = {
      id: "empty-rec-v",
      assetId: "a",
      sourceId: "s",
      crop: { source: size, region: rect, output: size },
      pivot: { x: 8, y: 8 },
    };
    const bones = [
      { id: "body", name: "Body", joint: { x: 8, y: 8 }, tip: { x: 8, y: 2 } },
    ];

    // Builder omits part.pictures when given an empty record (both cut and uncut).
    const cutBuilt = buildRig({
      target,
      variant,
      picture: red,
      bones,
      cuts: {
        pictureId: "atlas",
        parts: [
          {
            id: "body",
            region: rect,
            picture: red,
            pictures: {},
            boneIds: ["body"],
          },
        ],
      },
    });
    expect(cutBuilt.rig.parts[0]!.pictures).toBeUndefined();
    const uncutBuilt = buildRig({
      target,
      variant,
      picture: red,
      bones,
      pictures: {},
    });
    expect(uncutBuilt.rig.parts[0]!.pictures).toBeUndefined();

    // Reading an empty pictures record on a part or empty pictures array on a clip stays allowed.
    const emptyClip = makeBlinkClip({ bones: [], pictures: [] });
    const parsed = readMotion({
      schemaVersion: 1,
      rigs: [
        {
          ...uncutBuilt.rig,
          parts: [{ ...uncutBuilt.rig.parts[0]!, pictures: {} }],
        },
      ],
      clips: [emptyClip],
    });
    expect(problems(parsed)).toEqual([]);
    expect(momentAt(parsed, emptyClip, 500)?.parts[0]?.picture).toBeUndefined();
  });

  it("keeps subject first-rig draw order (A2 then B for rigs A1, B, A2 when A2 is chosen)", () => {
    const size = { width: 16, height: 16 };
    const rect = { x: 0, y: 0, ...size };
    const orderScene = BuiltScene.parse({
      projectId: "p",
      sceneId: "s",
      state: "built",
      schemaVersion: 1,
      revisionId: "1",
      hierarchy: {
        roots: ["bg", "a", "b", "reels"],
        elements: [
          {
            id: "bg",
            name: "BG",
            kind: "background",
            assetId: "bg-a",
            variantId: "bg-v",
          },
          {
            id: "a",
            name: "A",
            kind: "prop",
            assetId: "a-a",
            variantId: "A1",
            children: ["a-art"],
          },
          { id: "a-art", name: "A art", kind: "artwork" },
          {
            id: "b",
            name: "B",
            kind: "prop",
            assetId: "b-a",
            variantId: "B1",
            children: ["b-art"],
          },
          { id: "b-art", name: "B art", kind: "artwork" },
          { id: "reels", name: "Reels", kind: "reels" },
        ],
      },
      layouts: {
        landscape: {
          size,
          safeArea: rect,
          placements: {
            bg: {
              position: { x: 0, y: 0 },
              scaleX: 1,
              scaleY: 1,
              rotation: 0,
              visible: true,
              opacity: 1,
            },
            a: {
              position: { x: 0, y: 0 },
              scaleX: 1,
              scaleY: 1,
              rotation: 0,
              visible: true,
              opacity: 1,
            },
            "a-art": {
              position: { x: 0, y: 0 },
              scaleX: 1,
              scaleY: 1,
              rotation: 0,
              visible: true,
              opacity: 1,
            },
            b: {
              position: { x: 0, y: 0 },
              scaleX: 1,
              scaleY: 1,
              rotation: 0,
              visible: true,
              opacity: 1,
            },
            "b-art": {
              position: { x: 0, y: 0 },
              scaleX: 1,
              scaleY: 1,
              rotation: 0,
              visible: true,
              opacity: 1,
            },
            reels: {
              position: { x: 0, y: 0 },
              scaleX: 1,
              scaleY: 1,
              rotation: 0,
              visible: true,
              opacity: 1,
            },
          },
        },
      },
      grid: { opening: rect, columns: 1, rows: 1, symbols: ["sym"] },
      variants: [
        {
          id: "bg-v",
          assetId: "bg-a",
          sourceId: "bg-s",
          crop: { source: size, region: rect, output: size },
          pivot: { x: 0, y: 0 },
        },
        {
          id: "A1",
          assetId: "a-a",
          sourceId: "a-s1",
          crop: { source: size, region: rect, output: size },
          pivot: { x: 8, y: 8 },
        },
        {
          id: "A2",
          assetId: "a-a",
          sourceId: "a-s2",
          crop: { source: size, region: rect, output: size },
          pivot: { x: 8, y: 8 },
        },
        {
          id: "B1",
          assetId: "b-a",
          sourceId: "b-s1",
          crop: { source: size, region: rect, output: size },
          pivot: { x: 8, y: 8 },
        },
      ],
    });
    const makeRig = (elId: string, varId: string): Rig => ({
      target: { kind: "element", id: elId },
      variant: {
        id: varId,
        assetId: `${elId}-a`,
        sourceId: `${varId}-s`,
        crop: { source: size, region: rect, output: size },
        pivot: { x: 8, y: 8 },
      },
      bones: [{ id: "root", name: "Root", joint: { x: 8, y: 8 } }],
      parts: [
        {
          id: "part",
          pictureId: varId,
          region: rect,
          mesh: {
            vertices: [
              [0, 0, [["root", 1]]],
              [16, 0, [["root", 1]]],
              [16, 16, [["root", 1]]],
              [0, 16, [["root", 1]]],
            ],
            indices: [0, 1, 2, 0, 2, 3],
          },
        },
      ],
    });
    const texA1 = new Texture({ label: "A1" });
    const texA2 = new Texture({ label: "A2" });
    const texB1 = new Texture({ label: "B1" });
    const sharedParent = new Container();
    const layers = [
      {
        kind: "artwork" as const,
        transform: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
        opacity: 1,
        tint: "#ffffff",
      },
    ];
    const doc = readMotion({
      schemaVersion: 1,
      // Exact order: A1, B, A2. With A2 chosen, A2 must still be attached before B!
      rigs: [makeRig("a", "A1"), makeRig("b", "B1"), makeRig("a", "A2")],
      clips: [],
    });
    const player = playMotion(
      {
        layout: orderScene,
        pictures: new Map([
          ["A1", texA1],
          ["A2", texA2],
          ["B1", texB1],
        ]),
        shownPictures: new Map([
          ["element:a", "A2"],
          ["element:b", "B1"],
        ]),
        front: () => undefined,
        artwork: () => undefined,
        rig: () => ({ parent: sharedParent, rest: new Container(), layers }),
      },
      doc,
    );
    const findMesh = (node: Container): Mesh | undefined => {
      if (node instanceof Mesh) return node;
      for (const child of node.children) {
        const found = findMesh(child);
        if (found) return found;
      }
      return undefined;
    };
    expect(sharedParent.children).toHaveLength(2);
    expect(findMesh(sharedParent.children[0]!)?.texture).toBe(texA2);
    expect(findMesh(sharedParent.children[1]!)?.texture).toBe(texB1);
    player.destroy();
  });

  it("checks shadow, glow, and unchosen-variant named pictures across every rig before attaching anything", () => {
    const size = { width: 32, height: 32 };
    const rect = { x: 0, y: 0, ...size };
    const checkScene = BuiltScene.parse({
      projectId: "p",
      sceneId: "s",
      state: "built",
      schemaVersion: 1,
      revisionId: "1",
      hierarchy: {
        roots: ["bg", "hero", "reels"],
        elements: [
          {
            id: "bg",
            name: "BG",
            kind: "background",
            assetId: "bg-a",
            variantId: "bg-v",
          },
          {
            id: "hero",
            name: "Hero",
            kind: "prop",
            assetId: "hero-a",
            variantId: "hero-land",
            children: ["hero-art"],
          },
          { id: "hero-art", name: "Art", kind: "artwork" },
          { id: "reels", name: "Reels", kind: "reels" },
        ],
      },
      layouts: {
        landscape: {
          size,
          safeArea: rect,
          placements: {
            bg: {
              position: { x: 0, y: 0 },
              scaleX: 1,
              scaleY: 1,
              rotation: 0,
              visible: true,
              opacity: 1,
            },
            hero: {
              position: { x: 0, y: 0 },
              scaleX: 1,
              scaleY: 1,
              rotation: 0,
              visible: true,
              opacity: 1,
            },
            "hero-art": {
              position: { x: 0, y: 0 },
              scaleX: 1,
              scaleY: 1,
              rotation: 0,
              visible: true,
              opacity: 1,
            },
            reels: {
              position: { x: 0, y: 0 },
              scaleX: 1,
              scaleY: 1,
              rotation: 0,
              visible: true,
              opacity: 1,
            },
          },
        },
      },
      grid: { opening: rect, columns: 1, rows: 1, symbols: ["sym"] },
      variants: [
        {
          id: "bg-v",
          assetId: "bg-a",
          sourceId: "bg-s",
          crop: { source: size, region: rect, output: size },
          pivot: { x: 0, y: 0 },
        },
        {
          id: "hero-land",
          assetId: "hero-a",
          sourceId: "h-s1",
          crop: { source: size, region: rect, output: size },
          pivot: { x: 16, y: 16 },
        },
        {
          id: "hero-port",
          assetId: "hero-a",
          sourceId: "h-s2",
          crop: { source: size, region: rect, output: size },
          pivot: { x: 16, y: 16 },
        },
      ],
    });
    const layers = [
      {
        kind: "artwork" as const,
        transform: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
        opacity: 1,
        tint: "#ffffff",
      },
    ];
    const baseRig = (
      rigTarget: Rig["target"],
      varId: string,
      opts?: {
        effects?: { shadow: string; glow: string };
        partEffects?: { shadow: string; glow: string };
        pictures?: Record<string, { pictureId: string }>;
      },
    ): Rig => ({
      target: rigTarget,
      variant: {
        id: varId,
        assetId: `${rigTarget.id}-a`,
        sourceId: `${varId}-s`,
        crop: { source: size, region: rect, output: size },
        pivot: { x: 16, y: 16 },
        ...(opts?.effects && { effects: opts.effects }),
      },
      bones: [{ id: "root", name: "Root", joint: { x: 16, y: 16 } }],
      parts: [
        {
          id: "part",
          pictureId: varId,
          region: rect,
          ...(opts?.partEffects && { effects: opts.partEffects }),
          ...(opts?.pictures && { pictures: opts.pictures }),
          mesh: {
            vertices: [
              [0, 0, [["root", 1]]],
              [32, 0, [["root", 1]]],
              [0, 32, [["root", 1]]],
            ],
            indices: [0, 1, 2],
          },
        },
      ],
    });

    const heroParent = new Container();
    const heroRest = new Container();

    // 1) Symbol missing its shadow texture (on variant.effects for lone full-output part) fails upfront.
    const symNoShadow = readMotion({
      schemaVersion: 1,
      rigs: [
        baseRig({ kind: "element", id: "hero" }, "hero-land"),
        baseRig({ kind: "symbol", id: "sym" }, "sym-v", {
          effects: { shadow: "sym-shadow-missing", glow: "sym-glow" },
        }),
      ],
      clips: [],
    });
    expect(() =>
      playMotion(
        {
          layout: checkScene,
          pictures: new Map([
            ["hero-land", Texture.WHITE],
            ["sym-v", Texture.WHITE],
            ["sym-glow", Texture.WHITE],
          ]),
          shownPictures: new Map([["element:hero", "hero-land"]]),
          front: () => undefined,
          artwork: () => undefined,
          rig: () => ({ parent: heroParent, rest: heroRest, layers }),
        },
        symNoShadow,
      ),
    ).toThrow(/sym-shadow-missing/);
    expect(heroParent.children).toHaveLength(0);
    expect(heroRest.renderable).toBe(true);

    // 2) Symbol missing its glow texture (on part.effects) fails upfront.
    const symNoGlow = readMotion({
      schemaVersion: 1,
      rigs: [
        baseRig({ kind: "element", id: "hero" }, "hero-land"),
        baseRig({ kind: "symbol", id: "sym" }, "sym-v", {
          partEffects: { shadow: "sym-shadow", glow: "sym-glow-missing" },
        }),
      ],
      clips: [],
    });
    expect(() =>
      playMotion(
        {
          layout: checkScene,
          pictures: new Map([
            ["hero-land", Texture.WHITE],
            ["sym-v", Texture.WHITE],
            ["sym-shadow", Texture.WHITE],
          ]),
          shownPictures: new Map([["element:hero", "hero-land"]]),
          front: () => undefined,
          artwork: () => undefined,
          rig: () => ({ parent: heroParent, rest: heroRest, layers }),
        },
        symNoGlow,
      ),
    ).toThrow(/sym-glow-missing/);
    expect(heroParent.children).toHaveLength(0);
    expect(heroRest.renderable).toBe(true);

    // 3) Named picture needed only by the unchosen Portrait variant still fails upfront so a screen turn cannot fail later.
    const portraitAltMissing = readMotion({
      schemaVersion: 1,
      rigs: [
        baseRig({ kind: "element", id: "hero" }, "hero-land", {
          pictures: { closed: { pictureId: "hero-land-closed" } },
        }),
        baseRig({ kind: "element", id: "hero" }, "hero-port", {
          pictures: { closed: { pictureId: "hero-port-closed-missing" } },
        }),
      ],
      clips: [],
    });
    expect(() =>
      playMotion(
        {
          layout: checkScene,
          pictures: new Map([
            ["hero-land", Texture.WHITE],
            ["hero-land-closed", Texture.WHITE],
            ["hero-port", Texture.WHITE],
          ]),
          shownPictures: new Map([["element:hero", "hero-land"]]),
          front: () => undefined,
          artwork: () => undefined,
          rig: () => ({ parent: heroParent, rest: heroRest, layers }),
        },
        portraitAltMissing,
      ),
    ).toThrow(/hero-port-closed-missing/);
    expect(heroParent.children).toHaveLength(0);
    expect(heroRest.renderable).toBe(true);
  });

  it("rebinds on update() when a named picture's texture changes and shows the right face after a look change", () => {
    const size = { width: 32, height: 32 };
    const rect = { x: 0, y: 0, ...size };
    const lookScene = BuiltScene.parse({
      projectId: "p",
      sceneId: "s",
      state: "built",
      schemaVersion: 1,
      revisionId: "1",
      hierarchy: {
        roots: ["bg", "hero", "reels"],
        elements: [
          {
            id: "bg",
            name: "BG",
            kind: "background",
            assetId: "bg-a",
            variantId: "bg-v",
          },
          {
            id: "hero",
            name: "Hero",
            kind: "prop",
            assetId: "hero-a",
            variantId: "hero-base",
            children: ["hero-art"],
          },
          { id: "hero-art", name: "Art", kind: "artwork" },
          { id: "reels", name: "Reels", kind: "reels" },
        ],
      },
      layouts: {
        landscape: {
          size,
          safeArea: rect,
          placements: {
            bg: {
              position: { x: 0, y: 0 },
              scaleX: 1,
              scaleY: 1,
              rotation: 0,
              visible: true,
              opacity: 1,
            },
            hero: {
              position: { x: 0, y: 0 },
              scaleX: 1,
              scaleY: 1,
              rotation: 0,
              visible: true,
              opacity: 1,
            },
            "hero-art": {
              position: { x: 0, y: 0 },
              scaleX: 1,
              scaleY: 1,
              rotation: 0,
              visible: true,
              opacity: 1,
            },
            reels: {
              position: { x: 0, y: 0 },
              scaleX: 1,
              scaleY: 1,
              rotation: 0,
              visible: true,
              opacity: 1,
            },
          },
        },
      },
      grid: { opening: rect, columns: 1, rows: 1, symbols: ["sym"] },
      variants: [
        {
          id: "bg-v",
          assetId: "bg-a",
          sourceId: "bg-s",
          crop: { source: size, region: rect, output: size },
          pivot: { x: 0, y: 0 },
        },
        {
          id: "hero-base",
          assetId: "hero-a",
          sourceId: "h-s1",
          crop: { source: size, region: rect, output: size },
          pivot: { x: 16, y: 16 },
        },
        {
          id: "hero-bonus",
          assetId: "hero-a",
          sourceId: "h-s2",
          crop: { source: size, region: rect, output: size },
          pivot: { x: 16, y: 16 },
        },
      ],
    });
    const makeRig = (varId: string, closedId: string): Rig => ({
      target: { kind: "element", id: "hero" },
      variant: {
        id: varId,
        assetId: "hero-a",
        sourceId: `${varId}-s`,
        crop: { source: size, region: rect, output: size },
        pivot: { x: 16, y: 16 },
      },
      bones: [{ id: "root", name: "Root", joint: { x: 16, y: 16 } }],
      parts: [
        {
          id: "head",
          pictureId: varId,
          region: rect,
          pictures: { closed: { pictureId: closedId } },
          mesh: {
            vertices: [
              [0, 0, [["root", 1]]],
              [32, 0, [["root", 1]]],
              [0, 32, [["root", 1]]],
            ],
            indices: [0, 1, 2],
          },
        },
      ],
    });
    const blink: Movement = {
      kind: "movement",
      id: "blink",
      name: "blink",
      target: { kind: "element", id: "hero" },
      length: 1000,
      strength: 1,
      hold: 0,
      easing: "even",
      bones: [],
      pictures: [
        {
          partId: "head",
          keys: [
            { at: 0.2, picture: "closed" },
            { at: 0.5, picture: null },
          ],
        },
      ],
    };
    const doc = readMotion({
      schemaVersion: 1,
      rigs: [
        makeRig("hero-base", "hero-base-closed"),
        makeRig("hero-bonus", "hero-bonus-closed"),
      ],
      clips: [blink],
    });
    const texBaseOpen = new Texture({ label: "hero-base" });
    const texBaseClosed1 = new Texture({ label: "hero-base-closed-1" });
    const texBaseClosed2 = new Texture({ label: "hero-base-closed-2" });
    const texBonusOpen = new Texture({ label: "hero-bonus" });
    const texBonusClosed = new Texture({ label: "hero-bonus-closed" });
    const pictures = new Map([
      ["hero-base", texBaseOpen],
      ["hero-base-closed", texBaseClosed1],
      ["hero-bonus", texBonusOpen],
      ["hero-bonus-closed", texBonusClosed],
    ]);
    const parent = new Container();
    const rest = new Container();
    const layers = [
      {
        kind: "artwork" as const,
        transform: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
        opacity: 1,
        tint: "#ffffff",
      },
    ];
    const motionScene = {
      layout: lookScene,
      pictures,
      shownPictures: new Map([["element:hero", "hero-base"]]),
      front: () => undefined,
      artwork: () => undefined,
      rig: () => ({ parent, rest, layers }),
    };
    const findMesh = (node: Container): Mesh | undefined => {
      if (node instanceof Mesh) return node;
      for (const child of node.children) {
        const found = findMesh(child);
        if (found) return found;
      }
      return undefined;
    };

    const player = playMotion(motionScene, doc);
    player.play("blink", 0, { target: { kind: "element", id: "hero" } });
    player.draw(250);
    const mesh1 = findMesh(parent);
    expect(mesh1?.texture).toBe(texBaseClosed1);

    // 1) Replace ONLY the named picture's Texture in `pictures` and call update(doc):
    // must rebind so the changed face does not stay stuck on texBaseClosed1!
    pictures.set("hero-base-closed", texBaseClosed2);
    player.update(doc);
    player.draw(300);
    const mesh2 = findMesh(parent);
    expect(mesh2).not.toBe(mesh1);
    expect(mesh2?.texture).toBe(texBaseClosed2);

    // 2) Switch look via shownPictures to hero-bonus and call update(doc) mid-blink:
    // must show the bonus look's closed face, then open bonus face after 500 ms.
    motionScene.shownPictures = new Map([["element:hero", "hero-bonus"]]);
    player.update(doc);
    player.draw(350);
    const meshBonus = findMesh(parent);
    expect(meshBonus?.texture).toBe(texBonusClosed);
    player.draw(600);
    expect(meshBonus?.texture).toBe(texBonusOpen);
    player.destroy();
  });

  it("preserves shared-parent depth order across update() for replaced texture, look change, middle of three, and checks pictures atomically before touching bindings", () => {
    const size = { width: 16, height: 16 };
    const rect = { x: 0, y: 0, ...size };
    const orderScene = BuiltScene.parse({
      projectId: "p",
      sceneId: "s",
      state: "built",
      schemaVersion: 1,
      revisionId: "1",
      hierarchy: {
        roots: ["bg", "a", "b", "c", "reels"],
        elements: [
          {
            id: "bg",
            name: "BG",
            kind: "background",
            assetId: "bg-a",
            variantId: "bg-v",
          },
          {
            id: "a",
            name: "A",
            kind: "prop",
            assetId: "a-a",
            variantId: "A1",
            children: ["a-art"],
          },
          { id: "a-art", name: "A art", kind: "artwork" },
          {
            id: "b",
            name: "B",
            kind: "prop",
            assetId: "b-a",
            variantId: "B1",
            children: ["b-art"],
          },
          { id: "b-art", name: "B art", kind: "artwork" },
          {
            id: "c",
            name: "C",
            kind: "prop",
            assetId: "c-a",
            variantId: "C1",
            children: ["c-art"],
          },
          { id: "c-art", name: "C art", kind: "artwork" },
          { id: "reels", name: "Reels", kind: "reels" },
        ],
      },
      layouts: {
        landscape: {
          size,
          safeArea: rect,
          placements: {
            bg: {
              position: { x: 0, y: 0 },
              scaleX: 1,
              scaleY: 1,
              rotation: 0,
              visible: true,
              opacity: 1,
            },
            a: {
              position: { x: 0, y: 0 },
              scaleX: 1,
              scaleY: 1,
              rotation: 0,
              visible: true,
              opacity: 1,
            },
            "a-art": {
              position: { x: 0, y: 0 },
              scaleX: 1,
              scaleY: 1,
              rotation: 0,
              visible: true,
              opacity: 1,
            },
            b: {
              position: { x: 0, y: 0 },
              scaleX: 1,
              scaleY: 1,
              rotation: 0,
              visible: true,
              opacity: 1,
            },
            "b-art": {
              position: { x: 0, y: 0 },
              scaleX: 1,
              scaleY: 1,
              rotation: 0,
              visible: true,
              opacity: 1,
            },
            c: {
              position: { x: 0, y: 0 },
              scaleX: 1,
              scaleY: 1,
              rotation: 0,
              visible: true,
              opacity: 1,
            },
            "c-art": {
              position: { x: 0, y: 0 },
              scaleX: 1,
              scaleY: 1,
              rotation: 0,
              visible: true,
              opacity: 1,
            },
            reels: {
              position: { x: 0, y: 0 },
              scaleX: 1,
              scaleY: 1,
              rotation: 0,
              visible: true,
              opacity: 1,
            },
          },
        },
      },
      grid: { opening: rect, columns: 1, rows: 1, symbols: ["sym"] },
      variants: [
        {
          id: "bg-v",
          assetId: "bg-a",
          sourceId: "bg-s",
          crop: { source: size, region: rect, output: size },
          pivot: { x: 0, y: 0 },
        },
        {
          id: "A1",
          assetId: "a-a",
          sourceId: "a-s1",
          crop: { source: size, region: rect, output: size },
          pivot: { x: 8, y: 8 },
        },
        {
          id: "A2",
          assetId: "a-a",
          sourceId: "a-s2",
          crop: { source: size, region: rect, output: size },
          pivot: { x: 8, y: 8 },
        },
        {
          id: "B1",
          assetId: "b-a",
          sourceId: "b-s1",
          crop: { source: size, region: rect, output: size },
          pivot: { x: 8, y: 8 },
        },
        {
          id: "C1",
          assetId: "c-a",
          sourceId: "c-s1",
          crop: { source: size, region: rect, output: size },
          pivot: { x: 8, y: 8 },
        },
      ],
    });
    const makeRig = (elId: string, varId: string, closedId?: string): Rig => ({
      target: { kind: "element", id: elId },
      variant: {
        id: varId,
        assetId: `${elId}-a`,
        sourceId: `${varId}-s`,
        crop: { source: size, region: rect, output: size },
        pivot: { x: 8, y: 8 },
      },
      bones: [{ id: "root", name: "Root", joint: { x: 8, y: 8 } }],
      parts: [
        {
          id: "part",
          pictureId: varId,
          region: rect,
          ...(closedId
            ? { pictures: { closed: { pictureId: closedId } } }
            : {}),
          mesh: {
            vertices: [
              [0, 0, [["root", 1]]],
              [16, 0, [["root", 1]]],
              [16, 16, [["root", 1]]],
              [0, 16, [["root", 1]]],
            ],
            indices: [0, 1, 2, 0, 2, 3],
          },
        },
      ],
    });
    const texA1 = new Texture({ label: "A1" });
    const texA1Closed1 = new Texture({ label: "A1-closed-1" });
    const texA1Closed2 = new Texture({ label: "A1-closed-2" });
    const texA2 = new Texture({ label: "A2" });
    const texB1 = new Texture({ label: "B1" });
    const texB1Closed1 = new Texture({ label: "B1-closed-1" });
    const texB1Closed2 = new Texture({ label: "B1-closed-2" });
    const texC1 = new Texture({ label: "C1" });
    const pictures = new Map([
      ["A1", texA1],
      ["A1-closed", texA1Closed1],
      ["A2", texA2],
      ["B1", texB1],
      ["B1-closed", texB1Closed1],
      ["C1", texC1],
    ]);
    const sharedParent = new Container();
    const rests = new Map([
      ["a", new Container()],
      ["b", new Container()],
      ["c", new Container()],
    ]);
    const layers = [
      {
        kind: "artwork" as const,
        transform: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
        opacity: 1,
        tint: "#ffffff",
      },
    ];
    const doc = readMotion({
      schemaVersion: 1,
      rigs: [
        makeRig("a", "A1", "A1-closed"),
        makeRig("b", "B1", "B1-closed"),
        makeRig("c", "C1"),
        makeRig("a", "A2"),
      ],
      clips: [],
    });
    const motionScene = {
      layout: orderScene,
      pictures,
      shownPictures: new Map([
        ["element:a", "A1"],
        ["element:b", "B1"],
        ["element:c", "C1"],
      ]),
      front: () => undefined,
      artwork: () => undefined,
      rig: (r: Rig) => ({
        parent: sharedParent,
        rest: rests.get(r.target.id)!,
        layers,
      }),
    };
    const childLabels = () => {
      const findMesh = (node: Container): Mesh | undefined => {
        if (node instanceof Mesh) return node;
        for (const child of node.children) {
          const found = findMesh(child);
          if (found) return found;
        }
        return undefined;
      };
      return sharedParent.children.map((c) => findMesh(c)?.texture.label);
    };

    const player = playMotion(motionScene, doc);
    expect(childLabels()).toEqual(["A1", "B1", "C1"]);

    // 1) Replace A's closed-eyes texture and update: order stays A1, B1, C1 (not B1, C1, A1).
    pictures.set("A1-closed", texA1Closed2);
    player.update(doc);
    expect(childLabels()).toEqual(["A1", "B1", "C1"]);

    // 2) Replace middle figure B's closed-eyes texture and update: order stays A1, B1, C1,
    // and A behind B is kept untouched.
    const aChildBeforeBUpdate = sharedParent.children[0];
    pictures.set("B1-closed", texB1Closed2);
    player.update(doc);
    expect(childLabels()).toEqual(["A1", "B1", "C1"]);
    expect(sharedParent.children[0]).toBe(aChildBeforeBUpdate);

    // 3) Look change switches A from A1 to A2: order stays A2, B1, C1.
    motionScene.shownPictures = new Map([
      ["element:a", "A2"],
      ["element:b", "B1"],
      ["element:c", "C1"],
    ]);
    player.update(doc);
    expect(childLabels()).toEqual(["A2", "B1", "C1"]);

    // 4) Reordering rigs in next doc updates shared-parent order to match a fresh start.
    const reorderedDoc = readMotion({
      schemaVersion: 1,
      rigs: [doc.rigs[2]!, doc.rigs[1]!, doc.rigs[0]!, doc.rigs[3]!],
      clips: [],
    });
    player.update(reorderedDoc);
    expect(childLabels()).toEqual(["C1", "B1", "A2"]);

    // 5) Atomic update: missing picture in next doc throws before touching existing bindings.
    const brokenDoc = readMotion({
      schemaVersion: 1,
      rigs: [...reorderedDoc.rigs, makeRig("a", "A3-missing")],
      clips: [],
    });
    const beforeChildren = [...sharedParent.children];
    expect(() => player.update(brokenDoc)).toThrow(/A3-missing/);
    expect(sharedParent.children).toEqual(beforeChildren);
    expect(childLabels()).toEqual(["C1", "B1", "A2"]);

    player.destroy();
  });
});
