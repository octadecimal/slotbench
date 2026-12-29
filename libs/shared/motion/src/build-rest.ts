import { checkPixels, type PixelPicture } from "./build-silhouette.js";
import { drawMovement, type MovementMoment } from "./moment.js";
import type { Rig } from "./rig.js";

type MipLevel = {
  width: number;
  height: number;
  /** Premultiplied RGBA in [0, 1]. */
  data: Float32Array;
};

function buildPyramid(picture: PixelPicture): MipLevel[] {
  checkPixels(picture);
  const { width, height, data } = picture;
  const level0 = new Float32Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const p = i * 4;
    const a = data[p + 3]! / 255;
    level0[p] = (data[p]! / 255) * a;
    level0[p + 1] = (data[p + 1]! / 255) * a;
    level0[p + 2] = (data[p + 2]! / 255) * a;
    level0[p + 3] = a;
  }
  const levels: MipLevel[] = [{ width, height, data: level0 }];
  let prev = levels[0]!;
  while (prev.width > 1 || prev.height > 1) {
    const w = Math.max(1, Math.floor(prev.width / 2));
    const h = Math.max(1, Math.floor(prev.height / 2));
    const next = new Float32Array(w * h * 4);
    for (let y = 0; y < h; y++) {
      const y0 = y * 2;
      const y1 = Math.min(prev.height - 1, y0 + 1);
      const y2 = Math.min(prev.height - 1, y0 + 2);
      // Odd-size polyphase halving for non-stance rigs whose texture shrinks.
      const oddH = prev.height > 1 && prev.height % 2 === 1;
      const wy0 = prev.height === 1 ? 1 : oddH ? (h - y) / prev.height : 0.5;
      const wy1 = prev.height === 1 ? 0 : oddH ? h / prev.height : 0.5;
      const wy2 = oddH ? (y + 1) / prev.height : 0;
      for (let x = 0; x < w; x++) {
        const x0 = x * 2;
        const x1 = Math.min(prev.width - 1, x0 + 1);
        const x2 = Math.min(prev.width - 1, x0 + 2);
        const oddW = prev.width > 1 && prev.width % 2 === 1;
        const wx0 = prev.width === 1 ? 1 : oddW ? (w - x) / prev.width : 0.5;
        const wx1 = prev.width === 1 ? 0 : oddW ? w / prev.width : 0.5;
        const wx2 = oddW ? (x + 1) / prev.width : 0;
        const dst = (y * w + x) * 4;
        const ys = [
          [y0, wy0],
          [y1, wy1],
          [y2, wy2],
        ] as const;
        const xs = [
          [x0, wx0],
          [x1, wx1],
          [x2, wx2],
        ] as const;
        for (const [ry, wy] of ys) {
          if (wy === 0) continue;
          for (const [rx, wx] of xs) {
            if (wx === 0) continue;
            const src = (ry * prev.width + rx) * 4;
            const weight = wx * wy;
            for (let c = 0; c < 4; c++) {
              next[dst + c] = next[dst + c]! + prev.data[src + c]! * weight;
            }
          }
        }
      }
    }
    prev = { width: w, height: h, data: next };
    levels.push(prev);
  }
  return levels;
}

function sampleLevel(
  level: MipLevel,
  tx: number,
  ty: number,
  out: [number, number, number, number],
) {
  const { width, height, data } = level;
  const sx = Math.max(0, Math.min(width - 1, tx - 0.5));
  const sy = Math.max(0, Math.min(height - 1, ty - 0.5));
  const x0 = Math.floor(sx);
  const y0 = Math.floor(sy);
  const x1 = Math.min(width - 1, x0 + 1);
  const y1 = Math.min(height - 1, y0 + 1);
  const dx = sx - x0;
  const dy = sy - y0;
  const w00 = (1 - dx) * (1 - dy);
  const w10 = dx * (1 - dy);
  const w01 = (1 - dx) * dy;
  const w11 = dx * dy;
  const i00 = (y0 * width + x0) * 4;
  const i10 = (y0 * width + x1) * 4;
  const i01 = (y1 * width + x0) * 4;
  const i11 = (y1 * width + x1) * 4;
  for (let c = 0; c < 4; c++) {
    out[c] =
      data[i00 + c]! * w00 +
      data[i10 + c]! * w10 +
      data[i01 + c]! * w01 +
      data[i11 + c]! * w11;
  }
}

function sampleTrilinear(
  levels: readonly MipLevel[],
  tx: number,
  ty: number,
  lod: number,
  sample0: [number, number, number, number],
  sample1: [number, number, number, number],
) {
  const base = levels[0]!;
  const maxLod = levels.length - 1;
  const clamped = Math.max(0, Math.min(maxLod, lod));
  const l0 = Math.floor(clamped);
  const l1 = Math.min(maxLod, l0 + 1);
  const frac = clamped - l0;
  const level0 = levels[l0]!;
  sampleLevel(
    level0,
    tx * (level0.width / base.width),
    ty * (level0.height / base.height),
    sample0,
  );
  if (l0 === l1 || frac === 0) return sample0;
  const level1 = levels[l1]!;
  sampleLevel(
    level1,
    tx * (level1.width / base.width),
    ty * (level1.height / base.height),
    sample1,
  );
  for (let c = 0; c < 4; c++) {
    sample0[c] = sample0[c]! * (1 - frac) + sample1[c]! * frac;
  }
  return sample0;
}

const SUBPIXEL = 16;
const snap = (v: number) => Math.round(v * SUBPIXEL);

const isTopLeft = (ax: number, ay: number, bx: number, by: number): boolean =>
  by < ay || (by === ay && bx > ax);

const edge = (
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);

/**
 * Draw a rig at rest (applying its stance and placement, with no clip active)
 * into plain RGBA pixels of `rig.variant.crop.output` dimensions.
 */
export function renderRigRest(
  rig: Rig,
  pictures: ReadonlyMap<string, PixelPicture>,
): PixelPicture {
  const moment = drawMovement(rig, [], 0, undefined, undefined, true);
  if (!moment) throw new Error("Unable to compute rest moment for rig");
  return renderMomentPixels(rig, pictures, moment);
}

/** Rasterize a calculated movement moment into RGBA pixels using bind UVs and the chosen part pictures. */
export function renderMomentPixels(
  rig: Rig,
  pictures: ReadonlyMap<string, PixelPicture>,
  moment: MovementMoment,
): PixelPicture {
  const { width, height } = rig.variant.crop.output;
  const pyramids = new Map<string, MipLevel[]>();
  const resolved = rig.parts.map((part, partIndex) => {
    const chosen = moment.parts[partIndex]!.picture;
    const alt =
      chosen !== undefined &&
      part.pictures !== undefined &&
      Object.hasOwn(part.pictures, chosen)
        ? part.pictures[chosen]
        : undefined;
    const pictureId = alt?.pictureId ?? part.pictureId;
    const packed = alt ? alt.packed : part.packed;
    if (!pyramids.has(pictureId)) {
      const pic = pictures.get(pictureId);
      if (!pic) throw new RangeError(`Missing rig picture "${pictureId}"`);
      pyramids.set(pictureId, buildPyramid(pic));
    }
    return { part, pictureId, packed };
  });

  const out = new Float32Array(width * height * 4);
  const sample0: [number, number, number, number] = [0, 0, 0, 0];
  const sample1: [number, number, number, number] = [0, 0, 0, 0];

  for (const [partIndex, { part, pictureId, packed }] of resolved.entries()) {
    const levels = pyramids.get(pictureId)!;
    const points = moment.parts[partIndex]!.points;
    const { region, mesh } = part;
    const { vertices, indices } = mesh;
    const texCoords = vertices.map(([vx, vy]): [number, number] => {
      const u = (vx - region.x) / region.width;
      const v = (vy - region.y) / region.height;
      return packed
        ? [
            packed.region.x + u * packed.region.width,
            packed.region.y + v * packed.region.height,
          ]
        : [u * region.width, v * region.height];
    });

    for (let i = 0; i < indices.length; i += 3) {
      const i0 = indices[i]!;
      const i1 = indices[i + 1]!;
      const i2 = indices[i + 2]!;
      const a = points[i0]!;
      let b = points[i1]!;
      let c = points[i2]!;
      const [tx0, ty0] = texCoords[i0]!;
      let [tx1, ty1] = texCoords[i1]!;
      let [tx2, ty2] = texCoords[i2]!;
      const ax = snap(a[0]);
      const ay = snap(a[1]);
      let bx = snap(b[0]);
      let by = snap(b[1]);
      let cx = snap(c[0]);
      let cy = snap(c[1]);
      const sArea = edge(ax, ay, bx, by, cx, cy);
      if (sArea === 0) continue;
      if (sArea < 0) {
        [b, c] = [c, b];
        [bx, by, cx, cy] = [cx, cy, bx, by];
        [tx1, ty1, tx2, ty2] = [tx2, ty2, tx1, ty1];
      }
      const area = edge(a[0], a[1], b[0], b[1], c[0], c[1]);
      if (Math.abs(area) < 1e-9) continue;
      const dtxDx =
        ((tx1 - tx0) * (c[1] - a[1]) - (tx2 - tx0) * (b[1] - a[1])) / area;
      const dtxDy =
        ((tx2 - tx0) * (b[0] - a[0]) - (tx1 - tx0) * (c[0] - a[0])) / area;
      const dtyDx =
        ((ty1 - ty0) * (c[1] - a[1]) - (ty2 - ty0) * (b[1] - a[1])) / area;
      const dtyDy =
        ((ty2 - ty0) * (b[0] - a[0]) - (ty1 - ty0) * (c[0] - a[0])) / area;
      const rho = Math.max(Math.hypot(dtxDx, dtyDx), Math.hypot(dtxDy, dtyDy));
      const lod = rho > 0 ? Math.max(0, Math.log2(rho)) : 0;

      const tl0 = isTopLeft(bx, by, cx, cy);
      const tl1 = isTopLeft(cx, cy, ax, ay);
      const tl2 = isTopLeft(ax, ay, bx, by);

      const left = Math.max(0, Math.floor(Math.min(ax, bx, cx) / SUBPIXEL));
      const right = Math.min(width, Math.ceil(Math.max(ax, bx, cx) / SUBPIXEL));
      const top = Math.max(0, Math.floor(Math.min(ay, by, cy) / SUBPIXEL));
      const bottom = Math.min(
        height,
        Math.ceil(Math.max(ay, by, cy) / SUBPIXEL),
      );

      for (let y = top; y < bottom; y++) {
        const py = y + 0.5;
        const sy = y * SUBPIXEL + SUBPIXEL / 2;
        for (let x = left; x < right; x++) {
          const sx = x * SUBPIXEL + SUBPIXEL / 2;
          const se0 = edge(bx, by, cx, cy, sx, sy);
          if (tl0 ? se0 < 0 : se0 <= 0) continue;
          const se1 = edge(cx, cy, ax, ay, sx, sy);
          if (tl1 ? se1 < 0 : se1 <= 0) continue;
          const se2 = edge(ax, ay, bx, by, sx, sy);
          if (tl2 ? se2 < 0 : se2 <= 0) continue;
          const px = x + 0.5;
          const w0 = edge(b[0], b[1], c[0], c[1], px, py) / area;
          const w1 = edge(c[0], c[1], a[0], a[1], px, py) / area;
          const w2 = 1 - w0 - w1;
          const rgba = sampleTrilinear(
            levels,
            w0 * tx0 + w1 * tx1 + w2 * tx2,
            w0 * ty0 + w1 * ty1 + w2 * ty2,
            lod,
            sample0,
            sample1,
          );
          const srcA = rgba[3];
          if (srcA <= 0) continue;
          const dst = (y * width + x) * 4;
          const invA = 1 - srcA;
          out[dst] = rgba[0] + out[dst]! * invA;
          out[dst + 1] = rgba[1] + out[dst + 1]! * invA;
          out[dst + 2] = rgba[2] + out[dst + 2]! * invA;
          out[dst + 3] = srcA + out[dst + 3]! * invA;
        }
      }
    }
  }

  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const p = i * 4;
    const a = out[p + 3]!;
    if (a <= 0) continue;
    data[p] = Math.min(255, Math.round((out[p]! / a) * 255));
    data[p + 1] = Math.min(255, Math.round((out[p + 1]! / a) * 255));
    data[p + 2] = Math.min(255, Math.round((out[p + 2]! / a) * 255));
    data[p + 3] = Math.min(255, Math.round(a * 255));
  }
  return { width, height, data };
}
