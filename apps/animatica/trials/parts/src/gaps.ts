import { momentAt, type Movement, type Rig } from "@slotbench/motion";
import { connectedComponents } from "./rigbuild.js";

export type RgbaPicture = {
  width: number;
  height: number;
  data: Uint8Array;
};

export type GapStepResult = {
  boneId: string;
  angleDeg: number;
  maxNewHolePixels: number;
  newHolesCount: number;
  openNotchPixels: number;
  passed: boolean;
};

export type GapCheckResult = {
  passed: boolean;
  maxNewHolePixels: number;
  restHoleCount: number;
  stepsChecked: number;
  worstStep: GapStepResult | null;
  steps: GapStepResult[];
  reason?: string;
};

export const MAX_ALLOWED_HOLE_PIXELS = 4;
export const VISIBLE_ALPHA_THRESHOLD = 24;

/**
 * Apply the trial's `play-parts/soft-joint.mjs` smoothstep weights to a Rig.
 */
export function applySoftJointWeights(rig: Rig, bandScale = 1): Rig {
  const soft: Rig = structuredClone(rig);
  for (let i = 0; i < soft.parts.length; i++) {
    const part = soft.parts[i];
    if (!part) continue;
    const boneId = part.id;
    const bone = soft.bones.find((b) => b.id === boneId);
    if (!bone?.parentId) continue;
    const parentId = bone.parentId;
    const jx = bone.joint.x;
    const jy = bone.joint.y;
    const tx = bone.tip?.x ?? jx;
    const ty = bone.tip?.y ?? jy + 1;
    const L = Math.hypot(tx - jx, ty - jy) || 1;
    const ux = (tx - jx) / L;
    const uy = (ty - jy) / L;
    const [from, to] =
      boneId === "head"
        ? [-40 * bandScale, 60 * bandScale]
        : [-45 * bandScale, 75 * bandScale];

    for (const v of part.mesh.vertices) {
      const s = (v[0] - jx) * ux + (v[1] - jy) * uy;
      let t = Math.min(1, Math.max(0, (s - from) / (to - from)));
      t = t * t * (3 - 2 * t);
      if (t <= 0) {
        v[2] = [[parentId, 1]];
      } else if (t >= 1) {
        v[2] = [[boneId, 1]];
      } else {
        v[2] = [
          [parentId, 1 - t],
          [boneId, t],
        ];
      }
    }
  }
  return soft;
}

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

function sampleRgbaNearestOrBilinear(
  tex: RgbaPicture,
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

/**
 * Software-rasterize a Rig at a given Movement moment using `@slotbench/motion`'s `momentAt`.
 */
export function rasterizeRigAtMoment(
  rig: Rig,
  partPictures: Readonly<Record<string, RgbaPicture>>,
  clip: Movement,
  timeMs: number,
  width: number,
  height: number,
): Uint8Array {
  const moment = momentAt(
    { schemaVersion: 1, rigs: [rig], clips: [clip] },
    clip,
    timeMs,
  );
  if (!moment || moment.kind !== "movement") {
    throw new Error(`Expected movement moment`);
  }

  const out = new Uint8Array(width * height * 4);

  for (const drawn of moment.parts) {
    const rigPart = rig.parts.find((p) => p.id === drawn.id);
    const tex = partPictures[drawn.id];
    if (!rigPart || !tex) continue;

    const verts = rigPart.mesh.vertices;
    const indices = rigPart.mesh.indices;
    const pts = drawn.points;

    for (let t = 0; t + 2 < indices.length; t += 3) {
      const i0 = indices[t] ?? 0;
      const i1 = indices[t + 1] ?? 0;
      const i2 = indices[t + 2] ?? 0;
      const p0 = pts[i0];
      const p1 = pts[i1];
      const p2 = pts[i2];
      const v0 = verts[i0];
      const v1 = verts[i1];
      const v2 = verts[i2];
      if (!p0 || !p1 || !p2 || !v0 || !v1 || !v2) continue;

      const area = edgeFn(p0[0], p0[1], p1[0], p1[1], p2[0], p2[1]);
      if (Math.abs(area) < 1e-4) continue;

      const minX = Math.max(0, Math.floor(Math.min(p0[0], p1[0], p2[0])));
      const maxX = Math.min(
        width - 1,
        Math.ceil(Math.max(p0[0], p1[0], p2[0])),
      );
      const minY = Math.max(0, Math.floor(Math.min(p0[1], p1[1], p2[1])));
      const maxY = Math.min(
        height - 1,
        Math.ceil(Math.max(p0[1], p1[1], p2[1])),
      );

      for (let y = minY; y <= maxY; y++) {
        for (let x = minX; x <= maxX; x++) {
          const px = x + 0.5;
          const py = y + 0.5;
          const w0 = edgeFn(p1[0], p1[1], p2[0], p2[1], px, py) / area;
          const w1 = edgeFn(p2[0], p2[1], p0[0], p0[1], px, py) / area;
          const w2 = edgeFn(p0[0], p0[1], p1[0], p1[1], px, py) / area;
          if (w0 < -1e-4 || w1 < -1e-4 || w2 < -1e-4) continue;

          const u = w0 * v0[0] + w1 * v1[0] + w2 * v2[0];
          const v = w0 * v0[1] + w1 * v1[1] + w2 * v2[1];
          const [sr, sg, sb, sa] = sampleRgbaNearestOrBilinear(tex, u, v);
          if (sa <= 0) continue;

          const idx = (y * width + x) * 4;
          const srcA = sa / 255;
          const dstA = (out[idx + 3] ?? 0) / 255;
          const outA = srcA + dstA * (1 - srcA);
          if (outA <= 0) continue;

          const dstR = ((out[idx] ?? 0) * dstA) / 1;
          const dstG = ((out[idx + 1] ?? 0) * dstA) / 1;
          const dstB = ((out[idx + 2] ?? 0) * dstA) / 1;

          out[idx] = Math.round(Math.min(255, (sr + dstR * (1 - srcA)) / outA));
          out[idx + 1] = Math.round(
            Math.min(255, (sg + dstG * (1 - srcA)) / outA),
          );
          out[idx + 2] = Math.round(
            Math.min(255, (sb + dstB * (1 - srcA)) / outA),
          );
          out[idx + 3] = Math.round(Math.min(255, outA * 255));
        }
      }
    }
  }
  return out;
}

function findEnclosedHoles(
  rgba: Uint8Array,
  size: number,
  alphaThreshold = VISIBLE_ALPHA_THRESHOLD,
): {
  holes: Array<{ pixels: number[]; area: number }>;
  holePixelSet: Uint8Array;
} {
  const n = size * size;
  const transparent = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    transparent[i] = (rgba[i * 4 + 3] ?? 0) <= alphaThreshold ? 1 : 0;
  }
  const { out } = connectedComponents(transparent, size);
  const holes: Array<{ pixels: number[]; area: number }> = [];
  const holePixelSet = new Uint8Array(n);

  for (const comp of out) {
    let touchesBorder = false;
    for (const p of comp.pixels) {
      const x = p % size;
      const y = (p / size) | 0;
      if (x === 0 || y === 0 || x === size - 1 || y === size - 1) {
        touchesBorder = true;
        break;
      }
    }
    if (!touchesBorder) {
      holes.push({ pixels: comp.pixels, area: comp.area });
      for (const p of comp.pixels) holePixelSet[p] = 1;
    }
  }
  return { holes, holePixelSet };
}

/**
 * Count open notches near a joint: transparent pixels within `radius` of the joint
 * that are NOT enclosed holes, yet have solid pixels on at least two opposite sides
 * (horizontal or vertical) of the character silhouette.
 */
function countOpenNotchPixels(
  rgba: Uint8Array,
  holePixelSet: Uint8Array,
  size: number,
  joint: readonly [number, number],
  radius = 24,
): number {
  const [jx, jy] = joint;
  const x0 = Math.max(1, Math.floor(jx - radius));
  const x1 = Math.min(size - 2, Math.ceil(jx + radius));
  const y0 = Math.max(1, Math.floor(jy - radius));
  const y1 = Math.min(size - 2, Math.ceil(jy + radius));
  let count = 0;

  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if (Math.hypot(x - jx, y - jy) > radius) continue;
      const i = y * size + x;
      if ((rgba[i * 4 + 3] ?? 0) > VISIBLE_ALPHA_THRESHOLD) continue;
      if (holePixelSet[i]) continue;
      const leftSolid = (rgba[(i - 1) * 4 + 3] ?? 0) > VISIBLE_ALPHA_THRESHOLD;
      const rightSolid = (rgba[(i + 1) * 4 + 3] ?? 0) > VISIBLE_ALPHA_THRESHOLD;
      const upSolid = (rgba[(i - size) * 4 + 3] ?? 0) > VISIBLE_ALPHA_THRESHOLD;
      const downSolid =
        (rgba[(i + size) * 4 + 3] ?? 0) > VISIBLE_ALPHA_THRESHOLD;
      if ((leftSolid && rightSolid) || (upSolid && downSolid)) {
        count++;
      }
    }
  }
  return count;
}

function makeTurnClip(rig: Rig, boneId: string, angleDeg: number): Movement {
  const rad = (angleDeg * Math.PI) / 180;
  return {
    id: `gap-turn-${boneId}`,
    name: `gap-turn-${boneId}`,
    kind: "movement",
    target: rig.target,
    length: 1000,
    strength: 1,
    hold: 0,
    easing: "even",
    bones: [
      {
        boneId,
        keys: [
          { at: 0, pose: [0, 0, rad, 1, 1] },
          { at: 1, pose: [0, 0, rad, 1, 1] },
        ],
      },
    ],
  };
}

/**
 * Plan's gap/hole row:
 * No new enclosed hole > 4 pixels, in steps of 5 degrees:
 * arms/wings 75° down to 60° up, head 20° both ways, drawn with `soft-joint.mjs` weights.
 * Holes already present in the rest picture are excluded by overlap; open notches are
 * counted separately.
 */
export function checkSoftJointGaps(params: {
  rig: Rig;
  partPictures: Readonly<Record<string, RgbaPicture>>;
  restPicture: RgbaPicture;
  size: number;
  maxHolePixels?: number;
  stepDeg?: number;
  bandScale?: number;
}): GapCheckResult {
  const maxHolePixels = params.maxHolePixels ?? MAX_ALLOWED_HOLE_PIXELS;
  const stepDeg = params.stepDeg ?? 5;
  const softRig = applySoftJointWeights(params.rig, params.bandScale ?? 1);
  const restHoles = findEnclosedHoles(params.restPicture.data, params.size);

  const boneSweeps: Array<{ boneId: string; angles: number[] }> = [];
  for (const bone of softRig.bones) {
    if (bone.id === "left-arm" || bone.id === "left-wing") {
      const angles: number[] = [];
      for (let a = -75; a <= 60; a += stepDeg) angles.push(a);
      boneSweeps.push({ boneId: bone.id, angles });
    } else if (bone.id === "right-arm" || bone.id === "right-wing") {
      const angles: number[] = [];
      for (let a = -60; a <= 75; a += stepDeg) angles.push(a);
      boneSweeps.push({ boneId: bone.id, angles });
    } else if (bone.id === "head") {
      const angles: number[] = [];
      for (let a = -20; a <= 20; a += stepDeg) angles.push(a);
      boneSweeps.push({ boneId: bone.id, angles });
    }
  }

  if (boneSweeps.length === 0) {
    return {
      passed: false,
      maxNewHolePixels: 0,
      restHoleCount: restHoles.holes.length,
      stepsChecked: 0,
      worstStep: null,
      steps: [],
      reason: "no movable arm, wing, or head bones found",
    };
  }

  const steps: GapStepResult[] = [];
  let worstStep: GapStepResult | null = null;
  let globalMaxNewHole = 0;

  for (const sweep of boneSweeps) {
    const bone = softRig.bones.find((b) => b.id === sweep.boneId);
    const joint: readonly [number, number] = bone
      ? [bone.joint.x, bone.joint.y]
      : [params.size / 2, params.size / 2];

    for (const angleDeg of sweep.angles) {
      const clip = makeTurnClip(softRig, sweep.boneId, angleDeg);
      const rendered = rasterizeRigAtMoment(
        softRig,
        params.partPictures,
        clip,
        0,
        params.size,
        params.size,
      );
      const turned = findEnclosedHoles(rendered, params.size);

      let stepMaxNew = 0;
      let newHolesCount = 0;

      for (const h of turned.holes) {
        let overlapsRest = false;
        for (const p of h.pixels) {
          if (restHoles.holePixelSet[p]) {
            overlapsRest = true;
            break;
          }
        }
        if (!overlapsRest) {
          newHolesCount++;
          if (h.area > stepMaxNew) stepMaxNew = h.area;
        }
      }

      const openNotchPixels = countOpenNotchPixels(
        rendered,
        turned.holePixelSet,
        params.size,
        joint,
      );

      const stepRes: GapStepResult = {
        boneId: sweep.boneId,
        angleDeg,
        maxNewHolePixels: stepMaxNew,
        newHolesCount,
        openNotchPixels,
        passed: stepMaxNew <= maxHolePixels,
      };
      steps.push(stepRes);

      if (stepMaxNew > globalMaxNewHole || worstStep === null) {
        globalMaxNewHole = Math.max(globalMaxNewHole, stepMaxNew);
        if (!worstStep || stepMaxNew >= worstStep.maxNewHolePixels) {
          worstStep = stepRes;
        }
      }
    }
  }

  return {
    passed: globalMaxNewHole <= maxHolePixels,
    maxNewHolePixels: globalMaxNewHole,
    restHoleCount: restHoles.holes.length,
    stepsChecked: steps.length,
    worstStep,
    steps,
  };
}
