import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";

export const FIXED_RIGBUILD_OPTIONS = Object.freeze({
  size: 1024,
  soft: true,
  bodyCap: 0,
  erosionRatio: 0.6,
  armsOrder: "front" as const,
  fade: false,
  besideRadius: 0,
  poseName: "pose-1",
  noheadName: "nohead-1",
  headonlyName: "headonly-1",
});

export type RigBuildOptions = {
  /** Image size (width and height in pixels). Defaults to 1024. */
  size?: number;
  /** Soft-joint mode: no body cap, arm cap clamped to [y0, y1], speck cleanup. */
  soft?: boolean;
  /** Body shoulder cap ratio when not soft. Defaults to 0 in soft mode, 0.35 otherwise. */
  bodyCap?: number;
  /** Erosion ratio for torso core. Defaults to 0.6. */
  erosionRatio?: number;
  /** Draw order for arms: 'front' or 'back'. Defaults to 'front'. */
  armsOrder?: "front" | "back";
  /** Fade arm cap toward its rim when not soft. */
  fade?: boolean;
  /** Radius in pixels outside the head to paint over. Defaults to 8 (0 disables). */
  besideRadius?: number;
  /** Base filename for pose image. Defaults to 'pose-1'. */
  poseName?: string;
  /** Base filename for no-head image. Defaults to 'nohead-1'. */
  noheadName?: string;
  /** Base filename for head-only image. Defaults to 'headonly-1'. */
  headonlyName?: string;
  /**
   * Optional explicit verified paths supplied by `EvidenceDoor` (Review-4 point 4).
   * When set, `tryBuildRigFromDir` reads ONLY these verified files and never probes
   * the directory for optional/unscheduled inputs like `find-tail.png`.
   */
  verifiedInputs?: {
    posePath: string;
    outlinePath: string;
    findHeadPath: string;
    noheadPath: string;
    noheadOutlinePath: string;
    headonlyPath: string;
    findTailPath: string | null;
  };
};

export type ComponentInfo = {
  label: number;
  pixels: number[];
  area: number;
  cx: number;
  cy: number;
};

export type LimbBuild = {
  id: "left-arm" | "right-arm";
  y0: number;
  y1: number;
  mask: Uint8Array;
  joint: [number, number];
  tip: [number, number];
  cap: number;
  area: number;
};

export type RigJsonPart = {
  id: string;
  file: string;
  bones: string[];
};

export type RigJsonBone = {
  id: string;
  name: string;
  joint: [number, number];
  tip: [number, number];
  parentId?: string;
};

export type RigJsonSwap = {
  part: "head";
  id: string;
  file: string;
};

export type RigJson = {
  size: [number, number];
  parts: RigJsonPart[];
  bones: RigJsonBone[];
  swaps: RigJsonSwap[];
  made: unknown[];
};

export type RigBuildStats = {
  figure: number;
  inscribed: number;
  r: number;
  shift: { e: number; dx: number; dy: number; sampledPixels: number };
  limbs: Array<{
    id: "left-arm" | "right-arm";
    joint: [number, number];
    tip: [number, number];
    cap: number;
    area: number;
  }>;
  neck: [number, number];
  neckInfo: {
    scale?: number;
    ox?: number;
    oy?: number;
    pixels?: number;
  };
  closedInPlace: number | null;
  feet: [number, number];
  top: number;
  bottom: number;
  residue: Array<[number, number, number]>;
  besideFixed: number;
  backEmpty: boolean;
};

export type IntentionalOverlapMasks = {
  neckUnderMask: Uint8Array;
  armCapMasks: Readonly<Record<string, Uint8Array>>;
};

export type RigBuildOutputs = {
  original: Buffer;
  parts: Record<string, Buffer>;
  retainedParts: Record<string, Buffer>;
  headSwaps: Record<string, Buffer>;
  rig: RigJson;
  stats: RigBuildStats;
  intentionalOverlap: IntentionalOverlapMasks;
};

/**
 * Chamfer distance (1, 1.414) to the nearest 0 of a binary mask.
 */
export function chamferDistance(mask: Uint8Array, size: number): Float32Array {
  const n = size * size;
  const d = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    d[i] = mask[i] ? 1e9 : 0;
  }
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      let v = d[i] ?? 0;
      if (v === 0) continue;
      if (x > 0) v = Math.min(v, (d[i - 1] ?? 0) + 1);
      if (y > 0) {
        v = Math.min(v, (d[i - size] ?? 0) + 1);
        if (x > 0) v = Math.min(v, (d[i - size - 1] ?? 0) + 1.414);
        if (x < size - 1) v = Math.min(v, (d[i - size + 1] ?? 0) + 1.414);
      }
      d[i] = v;
    }
  }
  for (let y = size - 1; y >= 0; y--) {
    for (let x = size - 1; x >= 0; x--) {
      const i = y * size + x;
      let v = d[i] ?? 0;
      if (v === 0) continue;
      if (x < size - 1) v = Math.min(v, (d[i + 1] ?? 0) + 1);
      if (y < size - 1) {
        v = Math.min(v, (d[i + size] ?? 0) + 1);
        if (x < size - 1) v = Math.min(v, (d[i + size + 1] ?? 0) + 1.414);
        if (x > 0) v = Math.min(v, (d[i + size - 1] ?? 0) + 1.414);
      }
      d[i] = v;
    }
  }
  return d;
}

/**
 * 4-connected components of a binary mask.
 */
export function connectedComponents(
  mask: Uint8Array,
  size: number,
): { lab: Int32Array; out: ComponentInfo[] } {
  const n = size * size;
  const lab = new Int32Array(n);
  const out: ComponentInfo[] = [];
  const dirs: ReadonlyArray<readonly [number, number]> = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];

  for (let s = 0; s < n; s++) {
    if (!mask[s] || lab[s]) continue;
    const label = out.length + 1;
    const q: number[] = [s];
    lab[s] = label;
    let sx = 0;
    let sy = 0;
    for (let k = 0; k < q.length; k++) {
      const p = q[k] ?? 0;
      const x = p % size;
      const y = (p / size) | 0;
      sx += x;
      sy += y;
      for (const [dx, dy] of dirs) {
        const X = x + dx;
        const Y = y + dy;
        if (X < 0 || Y < 0 || X >= size || Y >= size) continue;
        const t = Y * size + X;
        if (mask[t] && !lab[t]) {
          lab[t] = label;
          q.push(t);
        }
      }
    }
    out.push({
      label,
      pixels: q,
      area: q.length,
      cx: sx / q.length,
      cy: sy / q.length,
    });
  }
  return { lab, out };
}

function tightAlpha(raw: Uint8Array): Float32Array {
  return Float32Array.from(raw, (v) =>
    Math.max(0, Math.min(1, (v - 96) / 100)),
  );
}

async function readGray(path: string, size: number): Promise<Uint8Array> {
  const buf = await sharp(path)
    .resize(size, size, { fit: "fill" })
    .extractChannel(0)
    .raw()
    .toBuffer();
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

async function readRgb(path: string, size: number): Promise<Uint8Array> {
  const buf = await sharp(path)
    .resize(size, size, { fit: "fill" })
    .removeAlpha()
    .raw()
    .toBuffer();
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

function parseMadeJson(path: string): unknown[] {
  if (!existsSync(path)) return [];
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  return Array.isArray(parsed) ? parsed : [];
}

export type RigBuildResult =
  | { ok: true; outputs: RigBuildOutputs }
  | {
      ok: false;
      reason: "missing-arms" | "detached-arm" | "empty-head";
      foundArms: number;
      neck: [number, number];
      feet: [number, number];
      limbs?: RigBuildStats["limbs"];
      inPlaceShift: {
        e: number;
        dx: number;
        dy: number;
        sampledPixels: number;
      };
      figure: number;
      top: number;
      bottom: number;
      original?: Buffer;
      parts: Record<string, Buffer>;
      intentionalOverlap?: IntentionalOverlapMasks;
      backEmpty: boolean;
    };

function computeInPlaceShift(
  O: Uint8Array,
  B: Uint8Array,
  core: Uint8Array,
  dT: Float32Array,
  N: number,
): { e: number; dx: number; dy: number; sampledPixels: number } {
  let best = { e: Number.POSITIVE_INFINITY, dx: 0, dy: 0, sampledPixels: 0 };
  for (let dy = -6; dy <= 6; dy += 2) {
    for (let dx = -6; dx <= 6; dx += 2) {
      let e = 0;
      let c = 0;
      for (let y = 8; y < N - 8; y += 3) {
        for (let x = 8; x < N - 8; x += 3) {
          const i = y * N + x;
          if (!core[i] || (dT[i] ?? 0) < 12) continue;
          const ny = y + dy;
          const nx = x + dx;
          if (ny < 0 || ny >= N || nx < 0 || nx >= N) continue;
          const j = ny * N + nx;
          e +=
            Math.abs((O[i * 3] ?? 0) - (B[j * 3] ?? 0)) +
            Math.abs((O[i * 3 + 1] ?? 0) - (B[j * 3 + 1] ?? 0)) +
            Math.abs((O[i * 3 + 2] ?? 0) - (B[j * 3 + 2] ?? 0));
          c++;
        }
      }
      if (c === 0) continue;
      e /= c * 3;
      if (e < best.e) best = { e, dx, dy, sampledPixels: c };
    }
  }
  return best;
}

/**
 * Port of `f11-rigbuild-2eaad4f0.mjs` (the trial's E105 + E112 + E125 + E129 method)
 * to strict TypeScript. Rules are kept identical to the trial script.
 * Returns `{ ok: false, reason: "missing-arms", ... }` instead of throwing when
 * fewer than 2 arms are found, so the measurement pipeline can record the failure.
 */
export async function tryBuildRigFromDir(
  inputDir: string,
  options: RigBuildOptions = FIXED_RIGBUILD_OPTIONS,
): Promise<RigBuildResult> {
  const N = options.size ?? FIXED_RIGBUILD_OPTIONS.size;
  const SOFT = options.soft ?? FIXED_RIGBUILD_OPTIONS.soft;
  const BODYCAP = options.bodyCap ?? (SOFT ? 0 : 0.35);
  const R_RATIO = options.erosionRatio ?? FIXED_RIGBUILD_OPTIONS.erosionRatio;
  const ARMS = options.armsOrder ?? FIXED_RIGBUILD_OPTIONS.armsOrder;
  const FADE = options.fade ?? FIXED_RIGBUILD_OPTIONS.fade;
  const BESIDE = options.besideRadius ?? FIXED_RIGBUILD_OPTIONS.besideRadius;
  const POSE = options.poseName ?? FIXED_RIGBUILD_OPTIONS.poseName;
  const NOHEAD = options.noheadName ?? FIXED_RIGBUILD_OPTIONS.noheadName;
  const HO = options.headonlyName ?? FIXED_RIGBUILD_OPTIONS.headonlyName;

  const vIn = options.verifiedInputs;
  const [O, B, Araw, Hraw, Braw] = await Promise.all([
    readRgb(vIn ? vIn.posePath : join(inputDir, `${POSE}.png`), N),
    readRgb(vIn ? vIn.noheadPath : join(inputDir, `${NOHEAD}.png`), N),
    readGray(vIn ? vIn.outlinePath : join(inputDir, "outline.png"), N),
    readGray(vIn ? vIn.findHeadPath : join(inputDir, "find-head.png"), N),
    readGray(
      vIn ? vIn.noheadOutlinePath : join(inputDir, `${NOHEAD}-outline.png`),
      N,
    ),
  ]);

  const A = tightAlpha(Araw);
  const BA = tightAlpha(Braw);
  const n = N * N;

  const fig = Uint8Array.from(A, (v) => (v > 0.1 ? 1 : 0));
  const H = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    H[i] = (Hraw[i] ?? 0) > 128 && fig[i] ? 1 : 0;
  }

  let figure = 0;
  let top = N;
  let bottom = 0;
  for (let i = 0; i < n; i++) {
    if (fig[i]) {
      figure++;
      const y = (i / N) | 0;
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  }

  const torso = Uint8Array.from(fig, (v, i) => (v && !H[i] ? 1 : 0));
  const dT = chamferDistance(torso, N);
  let inscribed = 0;
  for (let i = 0; i < n; i++) {
    const v = dT[i] ?? 0;
    if (v < 1e8) inscribed = Math.max(inscribed, v);
  }

  const r = R_RATIO * inscribed;
  const eroded = Uint8Array.from(dT, (v) => (v > r ? 0 : 1));
  const dE = chamferDistance(eroded, N);
  const core = Uint8Array.from(torso, (v, i) =>
    v && (dE[i] ?? 0) <= r + 1 ? 1 : 0,
  );

  {
    let t0 = N;
    let b0 = 0;
    for (let i = 0; i < n; i++) {
      if (H[i]) {
        const y = (i / N) | 0;
        t0 = Math.min(t0, y);
        b0 = Math.max(b0, y);
      }
    }
    const dH0 = chamferDistance(
      Uint8Array.from(H, (v) => (v ? 0 : 1)),
      N,
    );
    const low = b0 - 0.25 * (b0 - t0);
    for (let i = 0; i < n; i++) {
      if (fig[i] && !H[i] && !core[i] && (dH0[i] ?? 0) <= 10 && i / N < low) {
        H[i] = 1;
        torso[i] = 0;
      }
    }
  }

  let coreSumX = 0;
  let coreCount = 0;
  for (let i = 0; i < n; i++) {
    if (core[i]) {
      coreSumX += i % N;
      coreCount++;
    }
  }
  const coreX = coreCount > 0 ? coreSumX / coreCount : N / 2;

  const rest = Uint8Array.from(torso, (v, i) => (v && !core[i] ? 1 : 0));
  const { out: found } = connectedComponents(rest, N);

  const arms = found
    .filter(
      (c) =>
        c.area > 0.02 * figure &&
        Math.abs(c.cx - coreX) > 0.5 * inscribed &&
        c.cy < top + 0.7 * (bottom - top),
    )
    .sort((a, b) => b.area - a.area)
    .slice(0, 2)
    .sort((a, b) => a.cx - b.cx);

  const shift = computeInPlaceShift(O, B, core, dT, N);

  const limbTouches = arms.map((c) => {
    const touch: Array<[number, number]> = [];
    for (const p of c.pixels) {
      const x = p % N;
      const y = (p / N) | 0;
      if (
        (x > 0 && core[p - 1]) ||
        (x < N - 1 && core[p + 1]) ||
        (y > 0 && core[p - N]) ||
        (y < N - 1 && core[p + N])
      ) {
        touch.push([x, y]);
      }
    }
    return touch;
  });

  const hasDetachedArm = limbTouches.some((t) => t.length === 0);

  if (arms.length !== 2 || hasDetachedArm) {
    let hx = 0;
    let hc = 0;
    let hTop = N;
    let hBottom = 0;
    for (let i = 0; i < n; i++) {
      if (H[i]) {
        const y = (i / N) | 0;
        hTop = Math.min(hTop, y);
        hBottom = Math.max(hBottom, y);
        hx += i % N;
        hc++;
      }
    }
    const neckFallback: [number, number] =
      hc > 0
        ? [Math.round(hx / hc), Math.round(hBottom - 0.12 * (hBottom - hTop))]
        : [Math.round(coreX), top];
    const feetFallback: [number, number] = [Math.round(coreX), bottom - 4];
    const headBuf = Buffer.alloc(n * 4);
    const bodyBuf = Buffer.alloc(n * 4);
    const partialArmMasks = new Uint8Array(n);
    const partialParts: Record<string, Buffer> = {};

    for (let idx = 0; idx < arms.length; idx++) {
      const arm = arms[idx];
      if (!arm) continue;
      const armId = arm.cx < coreX ? "left-arm" : "right-arm";
      const armBuf = Buffer.alloc(n * 4);
      for (const p of arm.pixels) {
        partialArmMasks[p] = 1;
        const a = A[p] ?? 0;
        if (a <= 0) continue;
        armBuf[p * 4] = O[p * 3] ?? 0;
        armBuf[p * 4 + 1] = O[p * 3 + 1] ?? 0;
        armBuf[p * 4 + 2] = O[p * 3 + 2] ?? 0;
        armBuf[p * 4 + 3] = Math.round(a * 255);
      }
      partialParts[armId] = armBuf;
    }

    for (let i = 0; i < n; i++) {
      const a = A[i] ?? 0;
      if (a <= 0) continue;
      if (H[i]) {
        headBuf[i * 4] = O[i * 3] ?? 0;
        headBuf[i * 4 + 1] = O[i * 3 + 1] ?? 0;
        headBuf[i * 4 + 2] = O[i * 3 + 2] ?? 0;
        headBuf[i * 4 + 3] = Math.round(a * 255);
      } else if (torso[i] && !partialArmMasks[i]) {
        bodyBuf[i * 4] = O[i * 3] ?? 0;
        bodyBuf[i * 4 + 1] = O[i * 3 + 1] ?? 0;
        bodyBuf[i * 4 + 2] = O[i * 3 + 2] ?? 0;
        bodyBuf[i * 4 + 3] = Math.round(a * 255);
      }
    }
    partialParts["head"] = headBuf;
    partialParts["body"] = bodyBuf;

    return {
      ok: false,
      reason: arms.length !== 2 ? "missing-arms" : "detached-arm",
      foundArms: arms.length,
      neck: neckFallback,
      feet: feetFallback,
      inPlaceShift: shift,
      figure,
      top,
      bottom,
      parts: partialParts,
      backEmpty: true,
    };
  }

  const limbs: LimbBuild[] = arms.map((c, k) => {
    const mask = new Uint8Array(n);
    for (const p of c.pixels) mask[p] = 1;
    const touch = limbTouches[k] ?? [];
    const jx = touch.reduce((a, t) => a + t[0], 0) / touch.length;
    const jy = touch.reduce((a, t) => a + t[1], 0) / touch.length;
    let half = 0;
    for (const t of touch) {
      half = Math.max(half, Math.hypot(t[0] - jx, t[1] - jy));
    }
    let far = 0;
    for (const p of c.pixels) {
      const d = Math.hypot((p % N) - jx, ((p / N) | 0) - jy);
      if (d > far) far = d;
    }
    const end = c.pixels.filter(
      (p) => Math.hypot((p % N) - jx, ((p / N) | 0) - jy) > far * 0.9,
    );
    const tipX = end.reduce((a, p) => a + (p % N), 0) / end.length;
    const tipY = end.reduce((a, p) => a + ((p / N) | 0), 0) / end.length;
    const ys = touch.map((t) => t[1]);
    return {
      id: k === 0 ? "left-arm" : "right-arm",
      y0: Math.min(...ys),
      y1: Math.max(...ys),
      mask,
      joint: [Math.round(jx), Math.round(jy)],
      tip: [Math.round(tipX), Math.round(tipY)],
      cap: Math.round(half * 1.1),
      area: c.area,
    };
  });

  const clean = (b: Buffer): Buffer => {
    if (!SOFT) return b;
    const m = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      m[i] = (b[i * 4 + 3] ?? 0) > 24 ? 1 : 0;
    }
    const { out } = connectedComponents(m, N);
    for (const c of out) {
      if (c.area < 0.001 * figure) {
        for (const p of c.pixels) {
          b[p * 4 + 3] = 0;
        }
      }
    }
    return b;
  };

  const part0 = (
    alphaOf: (i: number) => number,
    colour: (i: number) => Uint8Array = () => O,
  ): Buffer => {
    const b = Buffer.alloc(n * 4);
    for (let i = 0; i < n; i++) {
      const a = alphaOf(i);
      if (a <= 0) continue;
      const src = colour(i);
      const j = src === B ? i + shift.dy * N + shift.dx : i;
      b[i * 4] = src[j * 3] ?? 0;
      b[i * 4 + 1] = src[j * 3 + 1] ?? 0;
      b[i * 4 + 2] = src[j * 3 + 2] ?? 0;
      b[i * 4 + 3] = Math.round(a * 255);
    }
    return b;
  };

  const bleed = (b: Buffer): Buffer => {
    const src = Buffer.from(b);
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const i = y * N + x;
        const al = src[i * 4 + 3] ?? 0;
        if (al === 0 || al >= 250) continue;
        let best = 99;
        let j = -1;
        for (let dy = -4; dy <= 4; dy++) {
          for (let dx = -4; dx <= 4; dx++) {
            const X = x + dx;
            const Y = y + dy;
            if (X < 0 || Y < 0 || X >= N || Y >= N) continue;
            const t = Y * N + X;
            if ((src[t * 4 + 3] ?? 0) >= 250) {
              const d = dx * dx + dy * dy;
              if (d < best) {
                best = d;
                j = t;
              }
            }
          }
        }
        if (j >= 0) {
          b[i * 4] = src[j * 4] ?? 0;
          b[i * 4 + 1] = src[j * 4 + 1] ?? 0;
          b[i * 4 + 2] = src[j * 4 + 2] ?? 0;
        }
      }
    }
    return b;
  };

  const makePart = (
    alphaOf: (i: number) => number,
    colour?: (i: number) => Uint8Array,
  ): Buffer => bleed(clean(part0(alphaOf, colour)));

  const inCap = (l: LimbBuild, i: number): number =>
    Math.hypot((i % N) - l.joint[0], ((i / N) | 0) - l.joint[1]) / l.cap;

  const parts: Record<string, Buffer> = {};
  let hx = 0;
  let hc = 0;
  let hTop = N;
  let hBottom = 0;
  let hL = N;
  let hR = 0;
  for (let i = 0; i < n; i++) {
    if (H[i]) {
      const y = (i / N) | 0;
      const x = i % N;
      hTop = Math.min(hTop, y);
      hBottom = Math.max(hBottom, y);
      hL = Math.min(hL, x);
      hR = Math.max(hR, x);
      hx += x;
      hc++;
    }
  }

  const armCapMasks: Record<string, Uint8Array> = {};
  for (const l of limbs) {
    const capMask = new Uint8Array(n);
    parts[l.id] = makePart((i) => {
      if (l.mask[i]) return A[i] ?? 0;
      if (torso[i] && !limbs.some((o) => o !== l && o.mask[i])) {
        const d = inCap(l, i);
        if (d >= 1) return 0;
        const y = (i / N) | 0;
        if (SOFT) {
          if (y >= l.y0 && y <= l.y1) {
            capMask[i] = 1;
            return A[i] ?? 0;
          }
          return 0;
        }
        if (y < l.y0 - 3 || y > l.y1 + 3) return 0;
        capMask[i] = 1;
        return FADE
          ? (A[i] ?? 0) * Math.max(0.16, Math.min(1, (1 - d) / 0.45))
          : (A[i] ?? 0);
      }
      return 0;
    });
    armCapMasks[l.id] = capMask;
  }

  parts["body-back"] = makePart(
    (i) => (H[i] ? (BA[i + shift.dy * N + shift.dx] ?? 0) : 0),
    () => B,
  );

  let tail: {
    mask: Uint8Array;
    joint: [number, number];
    tip: [number, number];
    keep: number;
  } | null = null;

  const findTailPath = vIn ? vIn.findTailPath : join(inputDir, "find-tail.png");
  if (findTailPath && existsSync(findTailPath)) {
    const Tm = await readGray(findTailPath, N);
    const tm = new Uint8Array(n);
    let c = 0;
    let sy = 0;
    for (let i = 0; i < n; i++) {
      if ((Tm[i] ?? 0) > 128 && torso[i] && !limbs.some((l) => l.mask[i])) {
        tm[i] = 1;
        c++;
        sy += (i / N) | 0;
      }
    }
    if (c > 0.02 * figure) {
      const cy = sy / c;
      let best = 1e9;
      let j: [number, number] = [0, 0];
      let far = 0;
      let tip: [number, number] = [0, 0];
      for (let i = 0; i < n; i++) {
        if (tm[i]) {
          const d = Math.hypot((i % N) - coreX, ((i / N) | 0) - cy);
          if (d < best) {
            best = d;
            j = [i % N, (i / N) | 0];
          }
        }
      }
      for (let i = 0; i < n; i++) {
        if (tm[i]) {
          const d = Math.hypot((i % N) - j[0], ((i / N) | 0) - j[1]);
          if (d > far) {
            far = d;
            tip = [i % N, (i / N) | 0];
          }
        }
      }
      tail = { mask: tm, joint: j, tip, keep: 0.12 * far };
      parts["tail"] = makePart((i) => (tm[i] ? (A[i] ?? 0) : 0));
    }
  }

  const inTail = (i: number): boolean =>
    tail !== null &&
    Boolean(tail.mask[i]) &&
    Math.hypot((i % N) - tail.joint[0], ((i / N) | 0) - tail.joint[1]) >
      tail.keep;

  const front = (i: number): number =>
    torso[i] &&
    (!limbs.some((l) => l.mask[i]) ||
      limbs.some((l) => l.mask[i] && inCap(l, i) < BODYCAP))
      ? (A[i] ?? 0)
      : 0;

  parts["body"] = makePart(
    (i) =>
      H[i] || inTail(i)
        ? 0
        : torso[i] &&
            (!limbs.some((l) => l.mask[i]) ||
              limbs.some((l) => l.mask[i] && inCap(l, i) < BODYCAP))
          ? (A[i] ?? 0)
          : 0,
    (i) => (H[i] ? B : O),
  );

  const neckInfo: RigBuildStats["neckInfo"] = {};
  let under: Uint8Array | null = null;
  let underMask: Uint8Array | null = null;
  const headOnlyPath = vIn ? vIn.headonlyPath : join(inputDir, `${HO}.png`);
  if (existsSync(headOnlyPath)) {
    const P = await readRgb(headOnlyPath, N);
    const bg0 = P[30] ?? 0;
    const bg1 = P[31] ?? 0;
    const bg2 = P[32] ?? 0;
    const m2 = new Uint8Array(n);
    let T2 = N;
    let B2 = 0;
    for (let i = 0; i < n; i++) {
      if (
        Math.abs((P[i * 3] ?? 0) - bg0) +
          Math.abs((P[i * 3 + 1] ?? 0) - bg1) +
          Math.abs((P[i * 3 + 2] ?? 0) - bg2) >
        70
      ) {
        m2[i] = 1;
        const y = (i / N) | 0;
        T2 = Math.min(T2, y);
        B2 = Math.max(B2, y);
      }
    }
    const rows = (y0: number): [number, number] => {
      let L = N;
      let R = 0;
      for (let y = y0; y < y0 + 4; y++) {
        for (let x = 0; x < N; x++) {
          if (m2[y * N + x]) {
            L = Math.min(L, x);
            R = Math.max(R, x);
          }
        }
      }
      return [L, R];
    };
    let L2 = N;
    let R2 = 0;
    for (let y = T2; y < T2 + 0.4 * (B2 - T2); y += 4) {
      const [l, r2] = rows(y);
      L2 = Math.min(L2, l);
      R2 = Math.max(R2, r2);
    }
    const sc =
      hc > 0 && hR > hL && R2 > L2 && B2 > T2 ? (hR - hL) / (R2 - L2) : 0;
    const W2 = Math.round(N * sc);
    if (sc > 0 && W2 > 0) {
      const ox = Math.round(hL - L2 * sc);
      const oy = Math.round(hTop - T2 * sc);
      const scaledBuf = await sharp(headOnlyPath)
        .resize(N, N, { fit: "fill" })
        .removeAlpha()
        .resize(W2, W2)
        .raw()
        .toBuffer();
      const scaled = new Uint8Array(
        scaledBuf.buffer,
        scaledBuf.byteOffset,
        scaledBuf.byteLength,
      );
      under = new Uint8Array(n * 3);
      underMask = new Uint8Array(n);
      for (let y = 0; y < N; y++) {
        for (let x = 0; x < N; x++) {
          const sx = x - ox;
          const sy = y - oy;
          if (sx < 0 || sy < 0 || sx >= W2 || sy >= W2) continue;
          const j = (sy * W2 + sx) * 3;
          const i = y * N + x;
          const rVal = scaled[j] ?? 0;
          const gVal = scaled[j + 1] ?? 0;
          const bVal = scaled[j + 2] ?? 0;
          under[i * 3] = rVal;
          under[i * 3 + 1] = gVal;
          under[i * 3 + 2] = bVal;
          if (
            Math.abs(rVal - bg0) + Math.abs(gVal - bg1) + Math.abs(bVal - bg2) >
              70 &&
            !H[i] &&
            y > hTop + 0.5 * (hBottom - hTop) &&
            front(i) > 0.99
          ) {
            underMask[i] = 1;
          }
        }
      }
      Object.assign(neckInfo, {
        scale: Number(sc.toFixed(3)),
        ox,
        oy,
        pixels: underMask.reduce((a, v) => a + v, 0),
      });
    }
  }

  parts["head"] = makePart(
    (i) => (H[i] ? (A[i] ?? 0) : underMask?.[i] ? 1 : 0),
    (i) => (H[i] ? O : (under ?? O)),
  );

  let besideFixed = 0;
  {
    const dOut = chamferDistance(
      Uint8Array.from(H, (v) => (v ? 0 : 1)),
      N,
    );
    let hcx = 0;
    let hcy = 0;
    let c = 0;
    for (let i = 0; i < n; i++) {
      if (H[i]) {
        hcx += i % N;
        hcy += (i / N) | 0;
        c++;
      }
    }
    if (c > 0) {
      hcx /= c;
      hcy /= c;
      for (const k of Object.keys(parts)) {
        if (k === "head" || k === "body-back") continue;
        const b = parts[k];
        if (!b) continue;
        const src = Buffer.from(b);
        for (let i = 0; i < n; i++) {
          if (H[i] || (dOut[i] ?? 0) > BESIDE || (b[i * 4 + 3] ?? 0) < 25) {
            continue;
          }
          const x = i % N;
          const y = (i / N) | 0;
          const d = Math.hypot(x - hcx, y - hcy) || 1;
          const step = BESIDE + 3 - (dOut[i] ?? 0);
          const X = Math.round(x + ((x - hcx) / d) * step);
          const Y = Math.round(y + ((y - hcy) / d) * step);
          if (X < 0 || Y < 0 || X >= N || Y >= N) continue;
          const j = Y * N + X;
          if ((src[j * 4 + 3] ?? 0) < 200 || H[j]) continue;
          b[i * 4] = src[j * 4] ?? 0;
          b[i * 4 + 1] = src[j * 4 + 1] ?? 0;
          b[i * 4 + 2] = src[j * 4 + 2] ?? 0;
          besideFixed++;
        }
      }
    }
  }

  const original = makePart((i) => A[i] ?? 0);
  const headSwaps: Record<string, Buffer> = {};

  const happyPath = vIn ? null : join(inputDir, "happy-1.png");
  if (happyPath && existsSync(happyPath)) {
    const C = await readRgb(happyPath, N);
    headSwaps["happy"] = makePart(
      (i) => (H[i] ? (A[i] ?? 0) : underMask?.[i] ? 1 : 0),
      (i) => (H[i] ? C : (under ?? C)),
    );
  }

  let closed: number | null = null;
  const closedPath = vIn ? null : join(inputDir, "closed-1.png");
  if (closedPath && existsSync(closedPath)) {
    const C = await readRgb(closedPath, N);
    let e = 0;
    let c = 0;
    for (let i = 0; i < n; i += 7) {
      if (core[i] && (dT[i] ?? 0) > 12) {
        e +=
          Math.abs((O[i * 3] ?? 0) - (C[i * 3] ?? 0)) +
          Math.abs((O[i * 3 + 1] ?? 0) - (C[i * 3 + 1] ?? 0)) +
          Math.abs((O[i * 3 + 2] ?? 0) - (C[i * 3 + 2] ?? 0));
        c++;
      }
    }
    closed = Number((e / c / 3).toFixed(2));
    headSwaps["closed"] = makePart(
      (i) => (H[i] ? (A[i] ?? 0) : underMask?.[i] ? 1 : 0),
      (i) => (H[i] ? C : (under ?? C)),
    );
  }

  const neck: [number, number] =
    hc > 0
      ? [Math.round(hx / hc), Math.round(hBottom - 0.12 * (hBottom - hTop))]
      : [Math.round(coreX), top];
  const feet: [number, number] = [Math.round(coreX), bottom - 4];

  // E129: a character with nothing behind its head (no collar) has an empty body-back;
  // it is then left out of the list, since an empty part is not a valid part.
  const backEmpty = (() => {
    const b = parts["body-back"];
    if (!b) return true;
    let c = 0;
    for (let i = 3; i < b.length; i += 4) {
      if ((b[i] ?? 0) > 128) c++;
    }
    return c < 50;
  })();

  const rawOrder =
    ARMS === "front"
      ? [
          "body-back",
          ...(tail ? ["tail"] : []),
          "head",
          "body",
          "left-arm",
          "right-arm",
        ]
      : ["body-back", "left-arm", "right-arm", "head", "body"];
  const order = rawOrder.filter((p) => p !== "body-back" || !backEmpty);

  const made = vIn ? [] : parseMadeJson(join(inputDir, "made.json"));
  const swaps: RigJsonSwap[] = vIn
    ? []
    : (["closed", "happy"] as const)
        .filter(
          (k) =>
            headSwaps[k] !== undefined ||
            existsSync(join(inputDir, `${k}-1.png`)),
        )
        .map((k) => ({
          part: "head" as const,
          id: k,
          file: `parts-head-${k}.png`,
        }));

  const rig: RigJson = {
    size: [N, N],
    parts: order.map((p) => ({
      id: p,
      file: `parts/${p}.png`,
      bones: [p === "body-back" ? "body" : p],
    })),
    bones: [
      { id: "body", name: "Body", joint: feet, tip: [neck[0], hBottom] },
      ...limbs.map((l) => ({
        id: l.id,
        name: l.id === "left-arm" ? "Left arm" : "Right arm",
        joint: l.joint,
        tip: l.tip,
        parentId: "body",
      })),
      {
        id: "head",
        name: "Head",
        joint: neck,
        tip: [neck[0], hTop + 4],
        parentId: "body",
      },
      ...(tail
        ? [
            {
              id: "tail",
              name: "Tail",
              joint: tail.joint,
              tip: tail.tip,
              parentId: "body",
            },
          ]
        : []),
    ],
    swaps,
    made,
  };

  const stats: RigBuildStats = {
    figure,
    inscribed: Math.round(inscribed),
    r: Math.round(r),
    shift,
    limbs: limbs.map((l) => ({
      id: l.id,
      joint: l.joint,
      tip: l.tip,
      cap: l.cap,
      area: l.area,
    })),
    neck,
    neckInfo,
    closedInPlace: closed,
    feet,
    top,
    bottom,
    residue: found
      .filter((c) => c.area > 500)
      .map((c) => [c.area, Math.round(c.cx), Math.round(c.cy)]),
    besideFixed,
    backEmpty,
  };

  const retainedParts: Record<string, Buffer> = {};
  for (const id of order) {
    const buf = parts[id];
    if (buf) retainedParts[id] = buf;
  }

  let headHasVisiblePixels = false;
  const headPartBuf = parts["head"];
  if (headPartBuf) {
    for (let i = 3; i < headPartBuf.length; i += 4) {
      if ((headPartBuf[i] ?? 0) > 24) {
        headHasVisiblePixels = true;
        break;
      }
    }
  }
  if (hc === 0 || !headHasVisiblePixels) {
    return {
      ok: false,
      reason: "empty-head",
      foundArms: limbs.length,
      neck,
      feet,
      limbs: stats.limbs,
      inPlaceShift: shift,
      figure,
      top,
      bottom,
      original,
      parts: retainedParts,
      intentionalOverlap: {
        neckUnderMask: underMask ?? new Uint8Array(n),
        armCapMasks,
      },
      backEmpty,
    };
  }

  return {
    ok: true,
    outputs: {
      original,
      parts,
      retainedParts,
      headSwaps,
      rig,
      stats,
      intentionalOverlap: {
        neckUnderMask: underMask ?? new Uint8Array(n),
        armCapMasks,
      },
    },
  };
}

export async function buildRigFromDir(
  inputDir: string,
  options: RigBuildOptions = FIXED_RIGBUILD_OPTIONS,
): Promise<RigBuildOutputs> {
  const res = await tryBuildRigFromDir(inputDir, options);
  if (!res.ok) {
    throw new Error(
      res.reason === "empty-head"
        ? "head detection produced no visible pixels"
        : `found ${res.foundArms} arms, wanted 2`,
    );
  }
  return res.outputs;
}

/**
 * Write `buildRigFromDir` outputs to `outputDir` in the same folder layout as `rigbuild.mjs`.
 */
export async function writeRigBuildOutputs(
  outputDir: string,
  outputs: RigBuildOutputs,
): Promise<void> {
  const N = outputs.rig.size[0];
  mkdirSync(join(outputDir, "parts"), { recursive: true });
  const savePng = (b: Buffer, path: string) =>
    sharp(b, { raw: { width: N, height: N, channels: 4 } })
      .png()
      .toFile(path);

  await savePng(outputs.original, join(outputDir, "original.png"));
  for (const [k, b] of Object.entries(outputs.parts)) {
    await savePng(b, join(outputDir, "parts", `${k}.png`));
  }
  for (const [k, b] of Object.entries(outputs.headSwaps)) {
    await savePng(b, join(outputDir, `parts-head-${k}.png`));
  }
  writeFileSync(
    join(outputDir, "rig.json"),
    JSON.stringify(outputs.rig, null, 1),
  );
}
