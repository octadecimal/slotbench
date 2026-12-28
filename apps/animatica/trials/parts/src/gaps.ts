import { momentAt, type Movement, type Rig } from "@slotbench/motion";
import { connectedComponents } from "./rigbuild.js";

export type RgbaPicture = {
  width: number;
  height: number;
  data: Uint8Array;
};

export type RegionPlace = {
  cx: number;
  cy: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  pixels: number;
};

export type GapStepResult = {
  boneId: string;
  angleDeg: number;
  maxNewGapPixels: number;
  newGapPlace: RegionPlace | null;
  poseSpacePixels: number;
  poseSpacePlace: RegionPlace | null;
  openNotchPixels: number;
  openNotchPlace: RegionPlace | null;
  rendered: Uint8Array;
  passed: boolean;
};

export type GapCheckResult = {
  passed: boolean;
  maxNewGapPixels: number;
  poseSpacePixels: number;
  openNotchPixels: number;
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

/**
 * Software-rasterize a Rig at a given Movement moment using `@slotbench/motion`'s `momentAt`
 * and the trial's drawing rule: nearest-pixel sampling (with part region offset) and
 * painting each pixel of each part at most once.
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
    throw new Error("Expected movement moment");
  }

  const out = new Uint8Array(width * height * 4);

  for (const drawn of moment.parts) {
    const rigPart = rig.parts.find((p) => p.id === drawn.id);
    const tex = partPictures[drawn.id];
    if (!rigPart || !tex) continue;

    const verts = rigPart.mesh.vertices;
    const indices = rigPart.mesh.indices;
    const pts = drawn.points;
    const rx = rigPart.region.x;
    const ry = rigPart.region.y;
    const partPainted = new Uint8Array(width * height);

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
          const pixelIdx = y * width + x;
          if (partPainted[pixelIdx]) continue;

          const px = x + 0.5;
          const py = y + 0.5;
          const w0 = edgeFn(p1[0], p1[1], p2[0], p2[1], px, py) / area;
          const w1 = edgeFn(p2[0], p2[1], p0[0], p0[1], px, py) / area;
          const w2 = edgeFn(p0[0], p0[1], p1[0], p1[1], px, py) / area;
          if (w0 < -1e-4 || w1 < -1e-4 || w2 < -1e-4) continue;

          partPainted[pixelIdx] = 1;

          const u = w0 * v0[0] + w1 * v1[0] + w2 * v2[0];
          const v = w0 * v0[1] + w1 * v1[1] + w2 * v2[1];
          const tx = Math.round(u - 0.5) - rx;
          const ty = Math.round(v - 0.5) - ry;
          if (tx < 0 || ty < 0 || tx >= tex.width || ty >= tex.height) {
            continue;
          }

          const srcIdx = (ty * tex.width + tx) * 4;
          const saByte = tex.data[srcIdx + 3] ?? 0;
          if (saByte <= 0) continue;

          const sr = tex.data[srcIdx] ?? 0;
          const sg = tex.data[srcIdx + 1] ?? 0;
          const sb = tex.data[srcIdx + 2] ?? 0;

          const dstIdx = pixelIdx * 4;
          const srcA = saByte / 255;
          const dstA = (out[dstIdx + 3] ?? 0) / 255;
          const outA = srcA + dstA * (1 - srcA);
          if (outA <= 0) continue;

          out[dstIdx] = Math.round(
            Math.min(
              255,
              (sr * srcA + (out[dstIdx] ?? 0) * dstA * (1 - srcA)) / outA,
            ),
          );
          out[dstIdx + 1] = Math.round(
            Math.min(
              255,
              (sg * srcA + (out[dstIdx + 1] ?? 0) * dstA * (1 - srcA)) / outA,
            ),
          );
          out[dstIdx + 2] = Math.round(
            Math.min(
              255,
              (sb * srcA + (out[dstIdx + 2] ?? 0) * dstA * (1 - srcA)) / outA,
            ),
          );
          out[dstIdx + 3] = Math.round(Math.min(255, outA * 255));
        }
      }
    }
  }
  return out;
}

function summarizePixels(pixels: readonly number[], size: number): RegionPlace {
  let sx = 0;
  let sy = 0;
  let minX = size;
  let minY = size;
  let maxX = 0;
  let maxY = 0;
  for (const p of pixels) {
    const x = p % size;
    const y = (p / size) | 0;
    sx += x;
    sy += y;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const n = pixels.length || 1;
  return {
    cx: Math.round(sx / n),
    cy: Math.round(sy / n),
    minX,
    minY,
    maxX,
    maxY,
    pixels: pixels.length,
  };
}

function findEnclosedTransparentSpaces(
  rgba: Uint8Array,
  size: number,
  alphaThreshold = VISIBLE_ALPHA_THRESHOLD,
): { spaces: number[][]; enclosedPixelSet: Uint8Array } {
  const n = size * size;
  const transparent = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    transparent[i] = (rgba[i * 4 + 3] ?? 0) <= alphaThreshold ? 1 : 0;
  }
  const { out } = connectedComponents(transparent, size);
  const spaces: number[][] = [];
  const enclosedPixelSet = new Uint8Array(n);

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
      spaces.push(comp.pixels);
      for (const p of comp.pixels) enclosedPixelSet[p] = 1;
    }
  }
  return { spaces, enclosedPixelSet };
}

/**
 * Measure open notches near a joint against the resting silhouette:
 * transparent pixels within `radius` of the joint that are NOT enclosed holes
 * yet were visible in the resting picture (`restAlpha > 24`).
 */
function measureOpenNotchNearJoint(
  rendered: Uint8Array,
  restData: Uint8Array,
  enclosedPixelSet: Uint8Array,
  size: number,
  joint: readonly [number, number],
  radius = 24,
): { pixels: number; place: RegionPlace | null } {
  const [jx, jy] = joint;
  const x0 = Math.max(0, Math.floor(jx - radius));
  const x1 = Math.min(size - 1, Math.ceil(jx + radius));
  const y0 = Math.max(0, Math.floor(jy - radius));
  const y1 = Math.min(size - 1, Math.ceil(jy + radius));
  const notchPixels: number[] = [];

  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if (Math.hypot(x - jx, y - jy) > radius) continue;
      const i = y * size + x;
      if ((rendered[i * 4 + 3] ?? 0) > VISIBLE_ALPHA_THRESHOLD) continue;
      if (enclosedPixelSet[i]) continue;
      if ((restData[i * 4 + 3] ?? 0) > VISIBLE_ALPHA_THRESHOLD) {
        notchPixels.push(i);
      }
    }
  }

  return {
    pixels: notchPixels.length,
    place: notchPixels.length > 0 ? summarizePixels(notchPixels, size) : null,
  };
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
 * Plan's gap/hole row (with coordinator's "Holes" decision):
 * - Sweeps arms/wings -75°..60° / -60°..75° and head -20°..20° in 5° steps with soft-joint weights.
 * - Validates all required parts, textures, geometry, and sizes before scoring.
 * - In each enclosed space, counts formerly-visible (`restAlpha > 24`) 4-connected pixels;
 *   more than 4 connected pixels is a gap at the joint and fails.
 * - Background pixels at rest enclosed by the pose are reported separately as pose space.
 * - Open intrusions near joints against the resting silhouette are reported separately as notches.
 */
export function checkSoftJointGaps(params: {
  rig: Rig;
  partPictures: Readonly<Record<string, RgbaPicture>>;
  restPicture: RgbaPicture;
  size: number;
  maxHolePixels?: number;
  stepDeg?: number;
  bandScale?: number;
  requireArmOrWingBones?: boolean;
}): GapCheckResult {
  const maxHolePixels = params.maxHolePixels ?? MAX_ALLOWED_HOLE_PIXELS;
  const stepDeg = params.stepDeg ?? 5;

  if (
    params.restPicture.width !== params.size ||
    params.restPicture.height !== params.size ||
    params.restPicture.data.length !== params.size * params.size * 4
  ) {
    return {
      passed: false,
      maxNewGapPixels: 0,
      poseSpacePixels: 0,
      openNotchPixels: 0,
      stepsChecked: 0,
      worstStep: null,
      steps: [],
      reason: "rest picture dimensions or buffer size do not match",
    };
  }

  for (const part of params.rig.parts) {
    const tex = params.partPictures[part.id];
    if (!tex) {
      return {
        passed: false,
        maxNewGapPixels: 0,
        poseSpacePixels: 0,
        openNotchPixels: 0,
        stepsChecked: 0,
        worstStep: null,
        steps: [],
        reason: `missing texture for rig part "${part.id}"`,
      };
    }
    if (
      tex.width !== part.region.width ||
      tex.height !== part.region.height ||
      tex.data.length !== tex.width * tex.height * 4
    ) {
      return {
        passed: false,
        maxNewGapPixels: 0,
        poseSpacePixels: 0,
        openNotchPixels: 0,
        stepsChecked: 0,
        worstStep: null,
        steps: [],
        reason: `invalid texture dimensions for rig part "${part.id}"`,
      };
    }
    if (part.mesh.indices.length === 0 || part.mesh.vertices.length === 0) {
      return {
        passed: false,
        maxNewGapPixels: 0,
        poseSpacePixels: 0,
        openNotchPixels: 0,
        stepsChecked: 0,
        worstStep: null,
        steps: [],
        reason: `empty mesh geometry for rig part "${part.id}"`,
      };
    }
  }

  const softRig = applySoftJointWeights(params.rig, params.bandScale ?? 1);
  const boneSweeps: Array<{ boneId: string; angles: number[] }> = [];
  let hasLeftLimb = false;
  let hasRightLimb = false;
  let hasHead = false;

  for (const bone of softRig.bones) {
    if (
      bone.id === "left-arm" ||
      bone.id === "left-wing" ||
      bone.id === "left-front-leg"
    ) {
      hasLeftLimb = true;
      const angles: number[] = [];
      for (let a = -75; a <= 60; a += stepDeg) angles.push(a);
      boneSweeps.push({ boneId: bone.id, angles });
    } else if (
      bone.id === "right-arm" ||
      bone.id === "right-wing" ||
      bone.id === "right-front-leg"
    ) {
      hasRightLimb = true;
      const angles: number[] = [];
      for (let a = -60; a <= 75; a += stepDeg) angles.push(a);
      boneSweeps.push({ boneId: bone.id, angles });
    } else if (bone.id === "head") {
      hasHead = true;
      const angles: number[] = [];
      for (let a = -20; a <= 20; a += stepDeg) angles.push(a);
      boneSweeps.push({ boneId: bone.id, angles });
    }
  }

  if (
    boneSweeps.length === 0 ||
    (params.requireArmOrWingBones &&
      (!hasLeftLimb || !hasRightLimb || !hasHead))
  ) {
    return {
      passed: false,
      maxNewGapPixels: 0,
      poseSpacePixels: 0,
      openNotchPixels: 0,
      stepsChecked: 0,
      worstStep: null,
      steps: [],
      reason: "missing required movable bones for gap sweep",
    };
  }

  const steps: GapStepResult[] = [];
  let worstStep: GapStepResult | null = null;
  let globalMaxNewGap = 0;
  let globalMaxPoseSpace = 0;
  let globalMaxNotch = 0;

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
      const { spaces, enclosedPixelSet } = findEnclosedTransparentSpaces(
        rendered,
        params.size,
      );

      let stepMaxNewGap = 0;
      let stepNewGapPlace: RegionPlace | null = null;
      const posePixelsAll: number[] = [];

      if (spaces.length > 0) {
        const formerlyVisibleMask = new Uint8Array(params.size * params.size);
        for (const space of spaces) {
          for (const p of space) {
            if (
              (params.restPicture.data[p * 4 + 3] ?? 0) >
              VISIBLE_ALPHA_THRESHOLD
            ) {
              formerlyVisibleMask[p] = 1;
            } else {
              posePixelsAll.push(p);
            }
          }
        }
        const { out: gapComps } = connectedComponents(
          formerlyVisibleMask,
          params.size,
        );
        for (const comp of gapComps) {
          if (comp.area > stepMaxNewGap) {
            stepMaxNewGap = comp.area;
            stepNewGapPlace = summarizePixels(comp.pixels, params.size);
          }
        }
      }

      const poseSpacePixels = posePixelsAll.length;
      const poseSpacePlace =
        poseSpacePixels > 0
          ? summarizePixels(posePixelsAll, params.size)
          : null;

      const notch = measureOpenNotchNearJoint(
        rendered,
        params.restPicture.data,
        enclosedPixelSet,
        params.size,
        joint,
      );

      const stepRes: GapStepResult = {
        boneId: sweep.boneId,
        angleDeg,
        maxNewGapPixels: stepMaxNewGap,
        newGapPlace: stepNewGapPlace,
        poseSpacePixels,
        poseSpacePlace,
        openNotchPixels: notch.pixels,
        openNotchPlace: notch.place,
        rendered,
        passed: stepMaxNewGap <= maxHolePixels,
      };
      steps.push(stepRes);

      globalMaxPoseSpace = Math.max(globalMaxPoseSpace, poseSpacePixels);
      globalMaxNotch = Math.max(globalMaxNotch, notch.pixels);

      if (
        worstStep === null ||
        stepMaxNewGap > globalMaxNewGap ||
        (stepMaxNewGap === globalMaxNewGap &&
          poseSpacePixels > worstStep.poseSpacePixels)
      ) {
        globalMaxNewGap = Math.max(globalMaxNewGap, stepMaxNewGap);
        worstStep = stepRes;
      } else {
        globalMaxNewGap = Math.max(globalMaxNewGap, stepMaxNewGap);
      }
    }
  }

  return {
    passed: globalMaxNewGap <= maxHolePixels,
    maxNewGapPixels: globalMaxNewGap,
    poseSpacePixels: globalMaxPoseSpace,
    openNotchPixels: globalMaxNotch,
    stepsChecked: steps.length,
    worstStep,
    steps,
  };
}
