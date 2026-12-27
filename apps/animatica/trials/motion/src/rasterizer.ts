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
  data: Uint8Array;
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

export function rasterizeMovementMoment(
  rig: Rig,
  moment: MovementMoment,
  size = 192,
  textures?: ReadonlyMap<string, FrameBuffer>,
): FrameBuffer {
  const data = new Uint8Array(size * size * 4);
  const scale = size / 768;

  for (let pIdx = 0; pIdx < rig.parts.length; pIdx++) {
    const rigPart = rig.parts[pIdx]!;
    const momPart = moment.parts.find((p) => p.id === rigPart.id);
    if (!momPart) continue;

    const tex = textures?.get(rigPart.pictureId);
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
      const maxX = Math.min(size - 1, Math.ceil(Math.max(ax, bx, cx)));
      const minY = Math.max(0, Math.floor(Math.min(ay, by, cy)));
      const maxY = Math.min(size - 1, Math.ceil(Math.max(ay, by, cy)));

      const sign = area > 0 ? 1 : -1;
      for (let py = minY; py <= maxY; py++) {
        for (let px = minX; px <= maxX; px++) {
          const sx = px + 0.5;
          const sy = py + 0.5;
          const w0 = edgeFn(bx, by, cx, cy, sx, sy) * sign;
          const w1 = edgeFn(cx, cy, ax, ay, sx, sy) * sign;
          const w2 = edgeFn(ax, ay, bx, by, sx, sy) * sign;
          if (w0 < 0 || w1 < 0 || w2 < 0) continue;

          const inv = 1 / Math.abs(area);
          const b0 = w0 * inv;
          const b1 = w1 * inv;
          const b2 = w2 * inv;

          const u = b0 * v0[0] + b1 * v1[0] + b2 * v2[0];
          const v = b0 * v0[1] + b1 * v1[1] + b2 * v2[1];

          let sr: number;
          let sg: number;
          let sb: number;
          let sa = 255;

          if (tex) {
            const tx = Math.max(0, Math.min(tex.width - 1, Math.round(u)));
            const ty = Math.max(0, Math.min(tex.height - 1, Math.round(v)));
            const ti = (ty * tex.width + tx) * 4;
            sr = tex.data[ti] ?? 0;
            sg = tex.data[ti + 1] ?? 0;
            sb = tex.data[ti + 2] ?? 0;
            sa = tex.data[ti + 3] ?? 0;
          } else {
            // Deterministic procedural pattern in rest space so rotations/stretches are visible.
            const cell = (Math.floor(u / 32) + Math.floor(v / 32)) & 1;
            sr = cell ? 220 : 120;
            sg = Math.min(255, Math.floor((u / 768) * 200 + 40));
            sb = Math.min(255, Math.floor((v / 768) * 200 + 40));
          }

          if (sa === 0) continue;
          const dst = (py * size + px) * 4;
          const alpha = sa / 255;
          const invA = 1 - alpha;
          data[dst] = Math.round(sr * alpha + (data[dst] ?? 0) * invA);
          data[dst + 1] = Math.round(sg * alpha + (data[dst + 1] ?? 0) * invA);
          data[dst + 2] = Math.round(sb * alpha + (data[dst + 2] ?? 0) * invA);
          data[dst + 3] = Math.min(
            255,
            Math.round(sa + (data[dst + 3] ?? 0) * invA),
          );
        }
      }
    }
  }

  return { width: size, height: size, data };
}

export function framesDifferVisibly(a: FrameBuffer, b: FrameBuffer): boolean {
  const len = Math.min(a.data.length, b.data.length);
  const totalPixels = len / 4;
  if (totalPixels === 0) return false;

  let changedPixels = 0;
  let activePixels = 0;
  let activeDiffSum = 0;

  for (let i = 0; i < len; i += 4) {
    const da = Math.abs((a.data[i] ?? 0) - (b.data[i] ?? 0));
    const dg = Math.abs((a.data[i + 1] ?? 0) - (b.data[i + 1] ?? 0));
    const db = Math.abs((a.data[i + 2] ?? 0) - (b.data[i + 2] ?? 0));
    const dAlpha = Math.abs((a.data[i + 3] ?? 0) - (b.data[i + 3] ?? 0));
    const mean = (da + dg + db + dAlpha) / 4;
    if ((a.data[i + 3] ?? 0) > 0 || (b.data[i + 3] ?? 0) > 0) {
      activePixels++;
      activeDiffSum += mean;
    }
    if (mean > 12) changedPixels++;
  }

  const changedFraction = changedPixels / totalPixels;
  const activeMad = activePixels > 0 ? activeDiffSum / activePixels : 0;
  return changedFraction >= 0.01 || activeMad >= 6;
}

export function clipsDifferVisibly(
  rig: Rig,
  clipA: Movement,
  clipB: Movement,
  textures?: ReadonlyMap<string, FrameBuffer>,
): boolean {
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

  for (let k = 0; k < 8; k++) {
    const t = (k * maxDur) / 8;
    const mA = momentAt(docA, clipA, t);
    const mB = momentAt(docB, clipB, t);
    if (!mA || !mB) continue;
    const fA = rasterizeMovementMoment(rig, mA, 192, textures);
    const fB = rasterizeMovementMoment(rig, mB, 192, textures);
    if (framesDifferVisibly(fA, fB)) return true;
  }
  return false;
}
