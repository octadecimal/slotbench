import {
  clipEnd,
  momentAt,
  type MotionDocument,
  type Movement,
  type MovementMoment,
  type Rig,
} from "@slotbench/motion";

export type FrameBuffer = {
  width: number;
  height: number;
  /** Premultiplied RGBA bytes (width * height * 4). */
  data: Uint8Array | Uint8ClampedArray;
};

function edgeFn(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
): number {
  return (cx - ax) * (by - ay) - (cy - ay) * (bx - ax);
}

function sampleBilinearPremul(
  tex: FrameBuffer,
  u: number,
  v: number,
): [number, number, number, number] {
  const x = Math.max(0, Math.min(tex.width - 1, u));
  const y = Math.max(0, Math.min(tex.height - 1, v));
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(tex.width - 1, x0 + 1);
  const y1 = Math.min(tex.height - 1, y0 + 1);
  const fx = x - x0;
  const fy = y - y0;

  const at = (px: number, py: number) => {
    const i = (py * tex.width + px) * 4;
    const a = (tex.data[i + 3] ?? 0) / 255;
    return [
      (tex.data[i] ?? 0) * a,
      (tex.data[i + 1] ?? 0) * a,
      (tex.data[i + 2] ?? 0) * a,
      tex.data[i + 3] ?? 0,
    ] as const;
  };

  const c00 = at(x0, y0);
  const c10 = at(x1, y0);
  const c01 = at(x0, y1);
  const c11 = at(x1, y1);

  const w00 = (1 - fx) * (1 - fy);
  const w10 = fx * (1 - fy);
  const w01 = (1 - fx) * fy;
  const w11 = fx * fy;

  return [
    c00[0] * w00 + c10[0] * w10 + c01[0] * w01 + c11[0] * w11,
    c00[1] * w00 + c10[1] * w10 + c01[1] * w01 + c11[1] * w11,
    c00[2] * w00 + c10[2] * w10 + c01[2] * w01 + c11[2] * w11,
    c00[3] * w00 + c10[3] * w10 + c01[3] * w01 + c11[3] * w11,
  ];
}

function downsample4x(hi: FrameBuffer): FrameBuffer {
  const outSize = hi.width / 4;
  const out = new Uint8Array(outSize * outSize * 4);
  for (let y = 0; y < outSize; y++) {
    for (let x = 0; x < outSize; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let dy = 0; dy < 4; dy++) {
        for (let dx = 0; dx < 4; dx++) {
          const i = ((y * 4 + dy) * hi.width + (x * 4 + dx)) * 4;
          r += hi.data[i] ?? 0;
          g += hi.data[i + 1] ?? 0;
          b += hi.data[i + 2] ?? 0;
          a += hi.data[i + 3] ?? 0;
        }
      }
      const dst = (y * outSize + x) * 4;
      out[dst] = Math.round(r / 16);
      out[dst + 1] = Math.round(g / 16);
      out[dst + 2] = Math.round(b / 16);
      out[dst + 3] = Math.round(a / 16);
    }
  }
  return { width: outSize, height: outSize, data: out };
}

/** Draw at 384x384 with bilinear sampling and premultiplied alpha, then box-average 4x4 down to 96x96. */
export function rasterizeMovementMoment(
  rig: Rig,
  moment: MovementMoment,
  textures: ReadonlyMap<string, FrameBuffer>,
): FrameBuffer {
  const hiSize = 384;
  const data = new Float32Array(hiSize * hiSize * 4);
  const scale = hiSize / 768;

  for (const rigPart of rig.parts) {
    const momPart = moment.parts.find((p) => p.id === rigPart.id);
    if (!momPart) continue;
    const tex = textures.get(rigPart.id);
    if (!tex) throw new Error(`Missing texture for rig part "${rigPart.id}"`);

    const { indices, vertices } = rigPart.mesh;
    const pts = momPart.points;

    for (let t = 0; t + 2 < indices.length; t += 3) {
      const i0 = indices[t]!;
      const i1 = indices[t + 1]!;
      const i2 = indices[t + 2]!;
      const p0 = pts[i0];
      const p1 = pts[i1];
      const p2 = pts[i2];
      const v0 = vertices[i0];
      const v1 = vertices[i1];
      const v2 = vertices[i2];
      if (!p0 || !p1 || !p2 || !v0 || !v1 || !v2) continue;

      const ax = p0[0] * scale;
      const ay = p0[1] * scale;
      const bx = p1[0] * scale;
      const by = p1[1] * scale;
      const cx = p2[0] * scale;
      const cy = p2[1] * scale;

      const area = edgeFn(ax, ay, bx, by, cx, cy);
      if (Math.abs(area) < 1e-4) continue;

      const minX = Math.max(0, Math.floor(Math.min(ax, bx, cx)));
      const maxX = Math.min(hiSize - 1, Math.ceil(Math.max(ax, bx, cx)));
      const minY = Math.max(0, Math.floor(Math.min(ay, by, cy)));
      const maxY = Math.min(hiSize - 1, Math.ceil(Math.max(ay, by, cy)));
      const sign = area > 0 ? 1 : -1;
      const inv = 1 / Math.abs(area);

      for (let py = minY; py <= maxY; py++) {
        for (let px = minX; px <= maxX; px++) {
          const sx = px + 0.5;
          const sy = py + 0.5;
          const w0 = edgeFn(bx, by, cx, cy, sx, sy) * sign;
          const w1 = edgeFn(cx, cy, ax, ay, sx, sy) * sign;
          const w2 = edgeFn(ax, ay, bx, by, sx, sy) * sign;
          if (w0 < 0 || w1 < 0 || w2 < 0) continue;

          const b0 = w0 * inv;
          const b1 = w1 * inv;
          const b2 = w2 * inv;
          const u = b0 * v0[0] + b1 * v1[0] + b2 * v2[0];
          const v = b0 * v0[1] + b1 * v1[1] + b2 * v2[1];

          const [pr, pg, pb, sa] = sampleBilinearPremul(tex, u, v);
          if (sa <= 0) continue;
          const alpha = sa / 255;
          const invA = 1 - alpha;
          const dst = (py * hiSize + px) * 4;
          data[dst] = pr + (data[dst] ?? 0) * invA;
          data[dst + 1] = pg + (data[dst + 1] ?? 0) * invA;
          data[dst + 2] = pb + (data[dst + 2] ?? 0) * invA;
          data[dst + 3] = sa + (data[dst + 3] ?? 0) * invA;
        }
      }
    }
  }

  const hiUint8 = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) {
    hiUint8[i] = Math.max(0, Math.min(255, Math.round(data[i] ?? 0)));
  }
  return downsample4x({ width: hiSize, height: hiSize, data: hiUint8 });
}

function frameAbsDiff(a: FrameBuffer, b: FrameBuffer): number {
  let sum = 0;
  for (let i = 0; i < a.data.length; i++) {
    sum += Math.abs((a.data[i] ?? 0) - (b.data[i] ?? 0));
  }
  return sum;
}

function subjectMass(restFrame: FrameBuffer): number {
  let mass = 0;
  for (let i = 3; i < restFrame.data.length; i += 4) {
    if ((restFrame.data[i] ?? 0) > 0) mass += 4 * 255;
  }
  return Math.max(1, mass);
}

export type ClipDiffMetrics = {
  r: number;
  maxFloor: number;
  differ: boolean;
};

// Calibrated thresholds on 4 subjects (384->96 bilinear premultiplied RGBA):
// Among cases passing the 0.020 floor, non-different cases have R up to 0.1819 (0.182) and different cases start at 0.4940 (0.494, floor >= 0.0222); 0.35 is the midpoint.
export const DIFFER_R_THRESHOLD = 0.35;
export const DIFFER_FLOOR_THRESHOLD = 0.02;

export function measureClipDifference(
  rig: Rig,
  clipA: Movement,
  clipB: Movement,
  textures: ReadonlyMap<string, FrameBuffer>,
  rThreshold = DIFFER_R_THRESHOLD,
  floorThreshold = DIFFER_FLOOR_THRESHOLD,
): ClipDiffMetrics {
  const restClip: Movement = {
    kind: "movement",
    id: "__rest__",
    name: "rest",
    target: rig.target,
    length: 1000,
    strength: 1,
    hold: 0,
    easing: "even",
    bones: [],
  };
  const docRest: MotionDocument = {
    schemaVersion: 1,
    rigs: [rig],
    clips: [restClip],
  };
  const restMoment = momentAt(docRest, restClip, 0);
  if (!restMoment) return { r: 0, maxFloor: 0, differ: false };
  const restFrame = rasterizeMovementMoment(rig, restMoment, textures);
  const mass = subjectMass(restFrame);

  const docA: MotionDocument = {
    schemaVersion: 1,
    rigs: [rig],
    clips: [clipA],
  };
  const docB: MotionDocument = {
    schemaVersion: 1,
    rigs: [rig],
    clips: [clipB],
  };
  const durA = Math.min(
    4000,
    Number.isFinite(clipEnd(clipA))
      ? clipEnd(clipA)
      : clipA.length + clipA.hold,
  );
  const durB = Math.min(
    4000,
    Number.isFinite(clipEnd(clipB))
      ? clipEnd(clipB)
      : clipB.length + clipB.hold,
  );
  const maxDur = Math.max(durA, durB, 200);

  let abSum = 0;
  let restMoveSum = 0;
  let maxFloor = 0;

  for (let k = 0; k < 8; k++) {
    const t = (k * maxDur) / 8;
    const mA = momentAt(docA, clipA, t);
    const mB = momentAt(docB, clipB, t);
    if (!mA || !mB) continue;
    const fA = rasterizeMovementMoment(rig, mA, textures);
    const fB = rasterizeMovementMoment(rig, mB, textures);
    const diffAB = frameAbsDiff(fA, fB);
    abSum += diffAB;
    restMoveSum += frameAbsDiff(fA, restFrame) + frameAbsDiff(fB, restFrame);
    maxFloor = Math.max(maxFloor, diffAB / mass);
  }

  const denom = 0.5 * restMoveSum;
  const r = denom > 0 ? abSum / denom : 0;
  return {
    r,
    maxFloor,
    differ: r >= rThreshold && maxFloor >= floorThreshold,
  };
}

export function clipsDifferVisibly(
  rig: Rig,
  clipA: Movement,
  clipB: Movement,
  textures: ReadonlyMap<string, FrameBuffer>,
  rThreshold = DIFFER_R_THRESHOLD,
  floorThreshold = DIFFER_FLOOR_THRESHOLD,
): boolean {
  return measureClipDifference(
    rig,
    clipA,
    clipB,
    textures,
    rThreshold,
    floorThreshold,
  ).differ;
}

const restFrameCache = new WeakMap<
  Rig,
  { restFrame: FrameBuffer; mass: number }
>();

export function measureClipMotionFromRest(
  rig: Rig,
  clip: Movement,
  textures: ReadonlyMap<string, FrameBuffer>,
  floorThreshold = DIFFER_FLOOR_THRESHOLD,
): { maxFloor: number; still: boolean } {
  let cached = restFrameCache.get(rig);
  if (!cached) {
    const restClip: Movement = {
      kind: "movement",
      id: "__rest__",
      name: "rest",
      target: rig.target,
      length: 1000,
      strength: 1,
      hold: 0,
      easing: "even",
      bones: [],
    };
    const docRest: MotionDocument = {
      schemaVersion: 1,
      rigs: [rig],
      clips: [restClip],
    };
    const restMoment = momentAt(docRest, restClip, 0);
    if (!restMoment) return { maxFloor: 0, still: true };
    const restFrame = rasterizeMovementMoment(rig, restMoment, textures);
    const mass = subjectMass(restFrame);
    cached = { restFrame, mass };
    restFrameCache.set(rig, cached);
  }
  const { restFrame, mass } = cached;

  const doc: MotionDocument = {
    schemaVersion: 1,
    rigs: [rig],
    clips: [clip],
  };
  const dur = Math.min(
    4000,
    Number.isFinite(clipEnd(clip)) ? clipEnd(clip) : clip.length + clip.hold,
  );
  const maxDur = Math.max(dur, 200);
  let maxFloor = 0;
  for (let k = 0; k < 8; k++) {
    const t = (k * maxDur) / 8;
    const m = momentAt(doc, clip, t);
    if (!m) continue;
    const f = rasterizeMovementMoment(rig, m, textures);
    maxFloor = Math.max(maxFloor, frameAbsDiff(f, restFrame) / mass);
  }
  return { maxFloor, still: maxFloor < floorThreshold };
}
