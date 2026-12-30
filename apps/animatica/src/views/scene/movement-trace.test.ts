import {
  momentAt,
  type MotionDocument,
  type Movement,
  type Pose,
  type Rig,
} from "@slotbench/motion";
import { describe, expect, it } from "vitest";
import { buildMotionTrace, poseTraceValue } from "./movement-trace.js";

function makeRig(): Rig {
  return {
    target: { kind: "symbol", id: "bee" },
    variant: {
      id: "bee-1",
      assetId: "bee",
      sourceId: "bee-1",
      crop: {
        source: { width: 156, height: 156 },
        region: { x: 0, y: 0, width: 156, height: 156 },
        output: { width: 156, height: 156 },
      },
      pivot: { x: 78, y: 78 },
    },
    bones: [
      { id: "root", name: "Body", joint: { x: 78, y: 78 } },
      {
        id: "arm",
        name: "Right arm",
        parentId: "root",
        joint: { x: 100, y: 80 },
      },
      { id: "wing", name: "Wings", parentId: "root", joint: { x: 60, y: 50 } },
    ],
    parts: [
      {
        id: "body",
        pictureId: "bee-1",
        region: { x: 0, y: 0, width: 156, height: 156 },
        mesh: {
          vertices: [
            [0, 0, [["root", 1]]],
            [156, 0, [["arm", 1]]],
            [78, 156, [["wing", 1]]],
          ],
          indices: [0, 1, 2],
        },
      },
    ],
  };
}

function parsePoints(points: string): { x: number; y: number }[] {
  if (!points.trim()) return [];
  return points.split(" ").map((pair) => {
    const [xStr, yStr] = pair.split(",");
    return { x: Number(xStr), y: Number(yStr) };
  });
}

describe("buildMotionTrace", () => {
  it("matches sampleMovement at five times for whole-only clips and fits 180% inside the track", () => {
    const rig = makeRig();
    const clip: Movement = {
      kind: "movement",
      id: "whole-only",
      name: "hop",
      target: rig.target,
      length: 1000,
      strength: 1,
      hold: 200,
      easing: "even",
      whole: [
        { at: 0, pose: [0, 0, 0, 1, 1] },
        { at: 0.5, pose: [0, -20, 0.2, 1, 1.1] },
        { at: 1, pose: [0, 0, 0, 1, 1] },
      ],
      bones: [],
    };

    const trace100 = buildMotionTrace(clip, rig, 1200);
    expect(trace100.legend).toBe("Thick: the whole picture.");
    expect(trace100.thinPoints).toBe("");

    const pts100 = parsePoints(trace100.thickPoints);
    const clip180: Movement = { ...clip, strength: 1.8 };
    const trace180 = buildMotionTrace(clip180, rig, 1200);
    const pts180 = parsePoints(trace180.thickPoints);

    // Every point at 180% stays within [2, 76]
    for (const p of pts180) {
      expect(p.y).toBeGreaterThanOrEqual(2);
      expect(p.y).toBeLessThanOrEqual(76);
    }

    // Peak at 180% hits 34 - 24 = 10 (or 34 + 24 = 58)
    const minY180 = Math.min(...pts180.map((p) => p.y));
    expect(minY180).toBeCloseTo(10, 0);

    // Check radians -> degrees weight (90 deg * 0.7 = 63)
    expect(poseTraceValue([0, 0, Math.PI / 2, 1, 1], 156)).toBeCloseTo(63, 4);

    // Check five times against momentAt
    const doc180: MotionDocument = {
      schemaVersion: 1,
      rigs: [rig],
      clips: [clip180],
    };
    const doc100: MotionDocument = {
      schemaVersion: 1,
      rigs: [rig],
      clips: [clip],
    };
    const wholePose = (
      doc: MotionDocument,
      targetClip: Movement,
      t: number,
    ): Pose => {
      const m = momentAt(doc, targetClip, t, { blend: 0 });
      if (!m) return [0, 0, 0, 1, 1];
      const { a, b, c, d, tx, ty } = m.whole;
      const pivot = rig.variant.pivot;
      return [
        tx - (1 - a) * pivot.x + c * pivot.y,
        ty + b * pivot.x - (1 - d) * pivot.y,
        Math.atan2(b, a),
        Math.hypot(a, b),
        Math.hypot(c, d),
      ];
    };
    const maxSampled = Math.abs(
      poseTraceValue(wholePose(doc180, clip180, 500), 156),
    );
    const scale = 24 / maxSampled;
    for (const t of [0, 250, 500, 750, 1000]) {
      const targetX = (t / 1200) * 1000;
      const nearest = pts100.reduce((best, p) =>
        Math.abs(p.x - targetX) < Math.abs(best.x - targetX) ? p : best,
      );
      const expectedY =
        34 - poseTraceValue(wholePose(doc100, clip, t), 156) * scale;
      expect(nearest.y).toBeCloseTo(expectedY, 0);
    }
  });

  it("picks nearest-to-root bone as thick and strongest other bone as thin for bones-only clips", () => {
    const rig = makeRig();
    const clip: Movement = {
      kind: "movement",
      id: "bones-only",
      name: "wave",
      target: rig.target,
      length: 1000,
      strength: 1,
      hold: 0,
      easing: "soft",
      bones: [
        {
          boneId: "root",
          keys: [
            { at: 0, pose: [0, 0, 0, 1, 1] },
            { at: 1, pose: [0, -5, 0, 1, 1] },
          ],
        },
        {
          boneId: "arm",
          keys: [
            { at: 0, pose: [0, 0, 0, 1, 1] },
            { at: 1, pose: [0, 0, 0.2, 1, 1] },
          ],
        },
        {
          boneId: "wing",
          keys: [
            { at: 0, pose: [0, 0, 0, 1, 1] },
            { at: 1, pose: [0, 0, 0.9, 1, 1] },
          ],
        },
      ],
    };

    const trace = buildMotionTrace(clip, rig, 1000);
    expect(trace.legend).toBe("Thick: body. Thin: wings.");
    expect(parsePoints(trace.thickPoints).length).toBeGreaterThan(10);
    expect(parsePoints(trace.thinPoints).length).toBeGreaterThan(10);
  });

  it("draws a stepped line with 'Steps: the picture changes.' for picture-swap-only clips", () => {
    const rig = makeRig();
    const clip: Movement = {
      kind: "movement",
      id: "pic-only",
      name: "blink",
      target: rig.target,
      length: 1000,
      strength: 1,
      hold: 0,
      easing: "even",
      bones: [],
      pictures: [
        {
          partId: "body",
          keys: [
            { at: 0, picture: null },
            { at: 0.3, picture: "closed" },
            { at: 0.6, picture: null },
          ],
        },
      ],
    };

    const trace = buildMotionTrace(clip, rig, 1000);
    expect(trace.legend).toBe("Steps: the picture changes.");
    expect(trace.thinPoints).toBe("");
    const pts = parsePoints(trace.thickPoints);
    expect(pts.some((p) => p.x === 300 && p.y === 29)).toBe(true);
    expect(pts.some((p) => p.x === 600 && p.y === 34)).toBe(true);
  });

  it("handles whole + bones + picture swaps together", () => {
    const rig = makeRig();
    const clip: Movement = {
      kind: "movement",
      id: "all-three",
      name: "cheer",
      target: rig.target,
      length: 1000,
      strength: 1,
      hold: 0,
      easing: "even",
      whole: [
        { at: 0, pose: [0, 0, 0, 1, 1] },
        { at: 1, pose: [0, -10, 0, 1, 1] },
      ],
      bones: [
        {
          boneId: "arm",
          keys: [
            { at: 0, pose: [0, 0, 0, 1, 1] },
            { at: 1, pose: [0, 0, 0.5, 1, 1] },
          ],
        },
      ],
      pictures: [
        {
          partId: "body",
          keys: [{ at: 0.5, picture: "happy" }],
        },
      ],
    };

    const trace = buildMotionTrace(clip, rig, 1000);
    expect(trace.legend).toBe("Thick: the whole picture. Thin: right arm.");
    const pts = parsePoints(trace.thickPoints);
    const swapPts = pts.filter((p) => p.x === 500);
    expect(swapPts.length).toBe(2);
    expect(swapPts[0]?.y).not.toBe(swapPts[1]?.y);
  });
});
