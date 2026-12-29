import { momentAt, type Movement, type Rig } from "@slotbench/motion";
import {
  CHARACTER_KINDS,
  getMovableBoneIdsForKind,
  normalizePartId,
  type CharacterKind,
} from "./kinds.js";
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
  widthPx?: number;
};

export type GapStepResult = {
  boneId: string;
  angleDeg: number;
  maxNewGapPixels: number;
  maxNewGapWidthPx: number;
  newGapPlace: RegionPlace | null;
  poseSpacePixels: number;
  poseSpacePlace: RegionPlace | null;
  openNotchPixels: number;
  openNotchPlace: RegionPlace | null;
  /** Populated only on `worstStep` and `worstNotchStep` when `keepWorstRendered !== false`. */
  rendered?: Uint8Array;
  passed: boolean;
};

export type GapCheckResult = {
  passed: boolean;
  maxNewGapPixels: number;
  maxNewGapWidthPx: number;
  maxNewGapByBone: Record<string, number>;
  maxNewGapPlaceByBone: Record<string, RegionPlace | null>;
  maxNewGapAngleByBone: Record<string, number | null>;
  poseSpacePixels: number;
  openNotchPixels: number;
  stepsChecked: number;
  worstStep: GapStepResult | null;
  worstNotchStep: GapStepResult | null;
  steps: GapStepResult[];
  reason?: string;
};

export const MAX_ALLOWED_HOLE_PIXELS = 4;
export const VISIBLE_ALPHA_THRESHOLD = 24;

/**
 * Apply the trial's `play-parts/soft-joint.mjs` smoothstep weights to a Rig.
 */
export function applySoftJointWeights(
  rig: Rig,
  bandScale = 1,
  kind: CharacterKind = "upright",
): Rig {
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
      normalizePartId(boneId, kind) === "head"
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

          // Match frozen core.mjs order: mark destination pixel painted ONLY after confirming non-zero source alpha.
          partPainted[pixelIdx] = 1;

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

export function computeGapWidthPx(pixels: number[], size: number): number {
  if (pixels.length === 0) return 0;
  const gapSet = new Set<number>(pixels);
  let maxMinDist = 0;
  for (const p of pixels) {
    const gx = p % size;
    const gy = (p / size) | 0;
    let bestD2 = Infinity;
    for (let r = 1; ; r++) {
      const maxCheck = r * r;
      if (maxCheck >= bestD2) break;
      for (let dy = -r; dy <= r; dy++) {
        const ny = gy + dy;
        for (let dx = -r; dx <= r; dx++) {
          if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
          const nx = gx + dx;
          const outOfBounds = nx < 0 || ny < 0 || nx >= size || ny >= size;
          if (outOfBounds || !gapSet.has(ny * size + nx)) {
            const d2 = dx * dx + dy * dy;
            if (d2 < bestD2) bestD2 = d2;
          }
        }
      }
      if (bestD2 <= r * r) break;
    }
    maxMinDist = Math.max(maxMinDist, Math.sqrt(bestD2));
  }
  return Math.round(maxMinDist * 2);
}

export function measurePartWidthAtJoint(
  pic: RgbaPicture,
  joint: { x: number; y: number },
  tip?: { x: number; y: number },
): number {
  const dx = (tip?.x ?? joint.x) - joint.x;
  const dy = (tip?.y ?? joint.y - 1) - joint.y;
  const len = Math.hypot(dx, dy);
  // Perpendicular unit vector across the part at the joint (horizontal for vertical head/neck)
  const px = len > 1e-6 ? -dy / len : 1;
  const py = len > 1e-6 ? dx / len : 0;
  let minProj = Infinity;
  let maxProj = -Infinity;
  const maxScan = Math.max(pic.width, pic.height);
  for (let s = -maxScan; s <= maxScan; s++) {
    const x = Math.round(joint.x + px * s);
    const y = Math.round(joint.y + py * s);
    if (x < 0 || y < 0 || x >= pic.width || y >= pic.height) continue;
    if (
      (pic.data[(y * pic.width + x) * 4 + 3] ?? 0) > VISIBLE_ALPHA_THRESHOLD
    ) {
      minProj = Math.min(minProj, s);
      maxProj = Math.max(maxProj, s);
    }
  }
  if (!Number.isFinite(minProj) || !Number.isFinite(maxProj)) return 24;
  return Math.max(12, Math.round(maxProj - minProj + 1));
}

/**
 * Measure contiguous visible width across a joint on an uncut picture (single-body refits),
 * sampling perpendicular scans at t in [0, 0.15, 0.25, 0.35, 0.5] along `joint -> tip` and
 * taking the narrowest cross-section so a shoulder embedded in the torso measures the limb's
 * actual width rather than the full torso height.
 */
export function measureContiguousPartWidthAtJoint(
  pic: RgbaPicture,
  joint: { x: number; y: number },
  tip?: { x: number; y: number },
): number {
  const dx = (tip?.x ?? joint.x) - joint.x;
  const dy = (tip?.y ?? joint.y - 1) - joint.y;
  const len = Math.hypot(dx, dy);
  const px = len > 1e-6 ? -dy / len : 1;
  const py = len > 1e-6 ? dx / len : 0;
  const maxScan = Math.max(pic.width, pic.height);

  const scanAt = (cx: number, cy: number): number | null => {
    const isVis = (s: number): boolean => {
      const x = Math.round(cx + px * s);
      const y = Math.round(cy + py * s);
      if (x < 0 || y < 0 || x >= pic.width || y >= pic.height) return false;
      return (
        (pic.data[(y * pic.width + x) * 4 + 3] ?? 0) > VISIBLE_ALPHA_THRESHOLD
      );
    };
    let seed: number | null = null;
    for (let d = 0; d <= 6; d++) {
      if (isVis(d)) {
        seed = d;
        break;
      }
      if (d > 0 && isVis(-d)) {
        seed = -d;
        break;
      }
    }
    if (seed === null) return null;
    let lo = seed;
    while (lo > -maxScan && isVis(lo - 1)) lo--;
    let hi = seed;
    while (hi < maxScan && isVis(hi + 1)) hi++;
    return Math.round(hi - lo + 1);
  };

  const fractions = len > 1e-6 ? [0, 0.15, 0.25, 0.35, 0.5] : [0];
  let best = Number.POSITIVE_INFINITY;
  for (const t of fractions) {
    const w = scanAt(joint.x + dx * t, joint.y + dy * t);
    if (w !== null && w < best) best = w;
  }
  if (!Number.isFinite(best)) return 24;
  return Math.max(12, best);
}

export function classifyTransparentSpaces(
  rendered: Uint8Array,
  restData: Uint8Array,
  size: number,
  alphaThreshold = VISIBLE_ALPHA_THRESHOLD,
  notchNeighborhood?: { cx: number; cy: number; radius: number },
): {
  maxNewGapPixels: number;
  maxNewGapWidthPx: number;
  newGapPlace: RegionPlace | null;
  poseSpacePixels: number;
  poseSpacePlace: RegionPlace | null;
  openNotchPixels: number;
  openNotchPlace: RegionPlace | null;
} {
  const n = size * size;
  const transparent = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    transparent[i] = (rendered[i * 4 + 3] ?? 0) <= alphaThreshold ? 1 : 0;
  }
  const { out } = connectedComponents(transparent, size);

  let maxNewGapPixels = 0;
  let maxNewGapPixelsList: number[] = [];
  let newGapPlace: RegionPlace | null = null;
  const posePixelsAll: number[] = [];
  const notchMask = new Uint8Array(n);
  let hasNotchPixels = false;

  for (const comp of out) {
    let touchesBorder = false;
    let hasRestBackground = false;
    for (const p of comp.pixels) {
      const x = p % size;
      const y = (p / size) | 0;
      if (x === 0 || y === 0 || x === size - 1 || y === size - 1) {
        touchesBorder = true;
      }
      if ((restData[p * 4 + 3] ?? 0) <= alphaThreshold) {
        hasRestBackground = true;
      }
    }

    if (!touchesBorder && !hasRestBackground) {
      // Connected empty space, surrounded by character, every pixel visible at rest => gap.
      if (comp.area > maxNewGapPixels) {
        maxNewGapPixels = comp.area;
        maxNewGapPixelsList = comp.pixels;
        newGapPlace = summarizePixels(comp.pixels, size);
      }
    } else {
      // Touches background at rest (open or enclosed by pose):
      // - background-at-rest pixels inside an enclosed space => pose space
      // - formerly-visible pixels within joint neighborhood => notch
      for (const p of comp.pixels) {
        if ((restData[p * 4 + 3] ?? 0) <= alphaThreshold) {
          if (!touchesBorder) {
            posePixelsAll.push(p);
          }
        } else {
          if (notchNeighborhood) {
            const x = p % size;
            const y = (p / size) | 0;
            if (
              Math.hypot(x - notchNeighborhood.cx, y - notchNeighborhood.cy) >
              notchNeighborhood.radius
            ) {
              continue;
            }
          }
          notchMask[p] = 1;
          hasNotchPixels = true;
        }
      }
    }
  }

  const maxNewGapWidthPx =
    maxNewGapPixels > 0 ? computeGapWidthPx(maxNewGapPixelsList, size) : 0;
  if (newGapPlace) {
    newGapPlace = { ...newGapPlace, widthPx: maxNewGapWidthPx };
  }

  let openNotchPixels = 0;
  let openNotchPlace: RegionPlace | null = null;
  if (hasNotchPixels) {
    const { out: notchComps } = connectedComponents(notchMask, size);
    for (const comp of notchComps) {
      if (comp.area > openNotchPixels) {
        openNotchPixels = comp.area;
        openNotchPlace = summarizePixels(comp.pixels, size);
      }
    }
  }

  const poseSpacePixels = posePixelsAll.length;
  const poseSpacePlace =
    poseSpacePixels > 0 ? summarizePixels(posePixelsAll, size) : null;

  return {
    maxNewGapPixels,
    maxNewGapWidthPx,
    newGapPlace,
    poseSpacePixels,
    poseSpacePlace,
    openNotchPixels,
    openNotchPlace,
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
  kind?: CharacterKind;
  maxHolePixels?: number;
  stepDeg?: number;
  bandScale?: number;
  requireAllMovableBones?: boolean;
  /** @deprecated Alias for `requireAllMovableBones`. */
  requireArmOrWingBones?: boolean;
  notchRadii?: Readonly<Record<string, number>>;
  /** Keep the rendered RGBA buffer on `worstStep` and `worstNotchStep` only (default true; false keeps none). */
  keepWorstRendered?: boolean;
}): GapCheckResult {
  const kind = params.kind ?? "upright";
  const maxHolePixels = params.maxHolePixels ?? MAX_ALLOWED_HOLE_PIXELS;
  const stepDeg = params.stepDeg ?? 5;
  const requireAllMovable =
    params.requireAllMovableBones ?? params.requireArmOrWingBones ?? true;
  const keepWorstRendered = params.keepWorstRendered ?? true;

  const emptyFail = (reason: string): GapCheckResult => ({
    passed: false,
    maxNewGapPixels: 0,
    maxNewGapWidthPx: 0,
    maxNewGapByBone: {},
    maxNewGapPlaceByBone: {},
    maxNewGapAngleByBone: {},
    poseSpacePixels: 0,
    openNotchPixels: 0,
    stepsChecked: 0,
    worstStep: null,
    worstNotchStep: null,
    steps: [],
    reason,
  });

  if (
    params.restPicture.width !== params.size ||
    params.restPicture.height !== params.size ||
    params.restPicture.data.length !== params.size * params.size * 4
  ) {
    return emptyFail("rest picture dimensions or buffer size do not match");
  }

  for (const part of params.rig.parts) {
    const tex = params.partPictures[part.id];
    if (!tex) {
      return emptyFail(`missing texture for rig part "${part.id}"`);
    }
    if (
      tex.width !== part.region.width ||
      tex.height !== part.region.height ||
      tex.data.length !== tex.width * tex.height * 4
    ) {
      return emptyFail(`invalid texture dimensions for rig part "${part.id}"`);
    }
    if (part.mesh.indices.length === 0 || part.mesh.vertices.length === 0) {
      return emptyFail(`empty mesh geometry for rig part "${part.id}"`);
    }
    let hasVisiblePixel = false;
    for (let i = 3; i < tex.data.length; i += 4) {
      if ((tex.data[i] ?? 0) > VISIBLE_ALPHA_THRESHOLD) {
        hasVisiblePixel = true;
        break;
      }
    }
    if (!hasVisiblePixel) {
      return emptyFail(`part "${part.id}" texture has no visible pixels`);
    }
  }

  const softRig = applySoftJointWeights(
    params.rig,
    params.bandScale ?? 1,
    kind,
  );
  const [leftCanon, rightCanon] = CHARACTER_KINDS[kind].limbPair;
  const boneSweeps: Array<{
    boneId: string;
    canonicalId: string;
    angles: number[];
  }> = [];
  const sweptCanonical = new Set<string>();

  for (const bone of softRig.bones) {
    const canon = normalizePartId(bone.id, kind);
    if (canon === leftCanon) {
      sweptCanonical.add(canon);
      const angles: number[] = [];
      for (let a = -75; a <= 60; a += stepDeg) angles.push(a);
      boneSweeps.push({ boneId: bone.id, canonicalId: canon, angles });
    } else if (canon === rightCanon) {
      sweptCanonical.add(canon);
      const angles: number[] = [];
      for (let a = -60; a <= 75; a += stepDeg) angles.push(a);
      boneSweeps.push({ boneId: bone.id, canonicalId: canon, angles });
    } else if (canon === "head") {
      sweptCanonical.add(canon);
      const angles: number[] = [];
      for (let a = -20; a <= 20; a += stepDeg) angles.push(a);
      boneSweeps.push({ boneId: bone.id, canonicalId: canon, angles });
    }
  }

  const requiredMovable = getMovableBoneIdsForKind(kind, false);
  const missingMovable = requiredMovable.filter(
    (id) => !sweptCanonical.has(id),
  );
  if (
    boneSweeps.length === 0 ||
    (requireAllMovable && missingMovable.length > 0)
  ) {
    return emptyFail(
      missingMovable.length > 0
        ? `missing required movable bones for kind "${kind}": ${missingMovable.join(", ")}`
        : "missing required movable bones for gap sweep",
    );
  }

  const steps: GapStepResult[] = [];
  let worstStep: GapStepResult | null = null;
  let worstNotchStep: GapStepResult | null = null;
  let globalMaxNewGap = 0;
  let globalMaxNewGapWidth = 0;
  let globalMaxPoseSpace = 0;
  let globalMaxNotch = 0;
  const maxNewGapByBone: Record<string, number> = {};
  const maxNewGapPlaceByBone: Record<string, RegionPlace | null> = {};
  const maxNewGapAngleByBone: Record<string, number | null> = {};

  for (const sweep of boneSweeps) {
    if (!Object.hasOwn(maxNewGapByBone, sweep.canonicalId)) {
      maxNewGapByBone[sweep.canonicalId] = 0;
      maxNewGapPlaceByBone[sweep.canonicalId] = null;
      maxNewGapAngleByBone[sweep.canonicalId] = null;
    }
    const bone = softRig.bones.find((b) => b.id === sweep.boneId);
    const partPic = params.partPictures[sweep.boneId];
    const notchRadius =
      params.notchRadii?.[sweep.boneId] ??
      params.notchRadii?.[sweep.canonicalId] ??
      (bone && partPic
        ? measurePartWidthAtJoint(partPic, bone.joint, bone.tip)
        : bone
          ? measureContiguousPartWidthAtJoint(
              params.restPicture,
              bone.joint,
              bone.tip,
            )
          : undefined);
    const notchNeighborhood =
      bone && notchRadius !== undefined
        ? { cx: bone.joint.x, cy: bone.joint.y, radius: notchRadius }
        : undefined;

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
      const classified = classifyTransparentSpaces(
        rendered,
        params.restPicture.data,
        params.size,
        VISIBLE_ALPHA_THRESHOLD,
        notchNeighborhood,
      );

      const stepRes: GapStepResult = {
        boneId: sweep.boneId,
        angleDeg,
        maxNewGapPixels: classified.maxNewGapPixels,
        maxNewGapWidthPx: classified.maxNewGapWidthPx,
        newGapPlace: classified.newGapPlace,
        poseSpacePixels: classified.poseSpacePixels,
        poseSpacePlace: classified.poseSpacePlace,
        openNotchPixels: classified.openNotchPixels,
        openNotchPlace: classified.openNotchPlace,
        passed: classified.maxNewGapPixels <= maxHolePixels,
      };
      steps.push(stepRes);
      const prevBoneMax = maxNewGapByBone[sweep.canonicalId] ?? 0;
      if (
        classified.maxNewGapPixels > prevBoneMax ||
        (classified.maxNewGapPixels === prevBoneMax &&
          maxNewGapPlaceByBone[sweep.canonicalId] === null &&
          classified.newGapPlace !== null)
      ) {
        maxNewGapByBone[sweep.canonicalId] = classified.maxNewGapPixels;
        maxNewGapPlaceByBone[sweep.canonicalId] = classified.newGapPlace;
        maxNewGapAngleByBone[sweep.canonicalId] = angleDeg;
      }

      globalMaxPoseSpace = Math.max(
        globalMaxPoseSpace,
        classified.poseSpacePixels,
      );

      if (
        worstNotchStep === null ||
        classified.openNotchPixels > globalMaxNotch
      ) {
        globalMaxNotch = Math.max(globalMaxNotch, classified.openNotchPixels);
        worstNotchStep = keepWorstRendered ? { ...stepRes, rendered } : stepRes;
      }

      if (
        worstStep === null ||
        classified.maxNewGapPixels > globalMaxNewGap ||
        (classified.maxNewGapPixels === globalMaxNewGap &&
          classified.poseSpacePixels > worstStep.poseSpacePixels)
      ) {
        globalMaxNewGap = Math.max(globalMaxNewGap, classified.maxNewGapPixels);
        globalMaxNewGapWidth = classified.maxNewGapWidthPx;
        worstStep = keepWorstRendered ? { ...stepRes, rendered } : stepRes;
      } else {
        globalMaxNewGap = Math.max(globalMaxNewGap, classified.maxNewGapPixels);
      }
    }
  }

  return {
    passed: globalMaxNewGap <= maxHolePixels,
    maxNewGapPixels: globalMaxNewGap,
    maxNewGapWidthPx: globalMaxNewGapWidth,
    maxNewGapByBone,
    maxNewGapPlaceByBone,
    maxNewGapAngleByBone,
    poseSpacePixels: globalMaxPoseSpace,
    openNotchPixels: globalMaxNotch,
    stepsChecked: steps.length,
    worstStep,
    worstNotchStep,
    steps,
  };
}
