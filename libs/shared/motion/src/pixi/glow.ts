import { Container, Matrix, Sprite, Texture } from "pixi.js";
import type { MovementMoment } from "../moment.js";
import type { Rig } from "../rig.js";

export type GlowEntry = {
  texture: Texture;
  scale: number;
};

export const glowKey = (source: Texture, radius: number) =>
  `${source.uid}:${radius}`;

const mkCanvas = (w: number, h: number) => {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return [c, c.getContext("2d")!] as const;
};

export function buildGlowTexture(
  source: Texture,
  radius: number,
): GlowEntry | undefined {
  const { x: fx, y: fy, width: w, height: h } = source.frame;
  if (w <= 0 || h <= 0 || radius <= 0 || typeof document === "undefined")
    return undefined;
  const fullMax = Math.max(w + 2 * radius, h + 2 * radius);
  const s = Math.min(1, 128 / fullMax);
  const sw = Math.max(1, Math.floor(w * s));
  const sh = Math.max(1, Math.floor(h * s));
  const pad = Math.max(1, Math.floor(radius * s));
  const gw = sw + 2 * pad;
  const gh = sh + 2 * pad;
  const res = source.source.resolution;
  const resource: unknown = source.source.resource;
  if (!(
    (typeof HTMLCanvasElement !== "undefined" &&
      resource instanceof HTMLCanvasElement) ||
    (typeof HTMLImageElement !== "undefined" &&
      resource instanceof HTMLImageElement) ||
    (typeof ImageBitmap !== "undefined" && resource instanceof ImageBitmap) ||
    (typeof OffscreenCanvas !== "undefined" &&
      resource instanceof OffscreenCanvas)
  )) {
    return undefined;
  }
  const [sil, sCtx] = mkCanvas(sw, sh);
  sCtx.drawImage(resource, fx * res, fy * res, w * res, h * res, 0, 0, sw, sh);
  sCtx.globalCompositeOperation = "source-in";
  sCtx.fillStyle = "#fff";
  sCtx.fillRect(0, 0, sw, sh);

  const [glowCanvas, ctx] = mkCanvas(gw, gh);
  ctx.shadowColor = "#fff";
  ctx.shadowBlur = Math.max(0.5, radius * s * 0.55);
  ctx.drawImage(sil, pad, pad);
  ctx.drawImage(sil, pad, pad);

  return {
    texture: Texture.from(glowCanvas, true),
    scale: 1 / s,
  };
}

export function glowDrawing() {
  const sprite = new Sprite();
  sprite.blendMode = "add";
  sprite.anchor.set(0.5);
  const m = new Matrix();
  return {
    hide() {
      sprite.visible = false;
    },
    draw(
      entry: GlowEntry,
      color: number,
      opacity: number,
      parent: Container,
      before: Container,
      b: Matrix,
      cx: number,
      cy: number,
    ) {
      const idx = parent.getChildIndex(before);
      const cur = sprite.parent === parent ? parent.getChildIndex(sprite) : -1;
      if (sprite.parent !== parent || cur !== idx - 1)
        parent.addChildAt(sprite, cur >= 0 && cur < idx ? idx - 1 : idx);
      sprite.texture = entry.texture;
      sprite.tint = color;
      sprite.alpha = opacity;
      sprite.visible = true;
      const { scale: s } = entry;
      sprite.setFromMatrix(
        m.set(
          b.a * s,
          b.b * s,
          b.c * s,
          b.d * s,
          b.tx + b.a * cx + b.c * cy,
          b.ty + b.b * cx + b.d * cy,
        ),
      );
    },
    destroy() {
      if (!sprite.destroyed) sprite.destroy();
    },
  };
}

export function fitRigTransform(
  rig: Rig,
  moment: MovementMoment,
  out = new Matrix(),
): Matrix {
  let n = 0,
    sx0 = 0,
    sy0 = 0,
    sx1 = 0,
    sy1 = 0,
    r2 = 0,
    dot = 0,
    cross = 0;
  for (let i = 0; i < rig.parts.length; i++) {
    const rest = rig.parts[i]!.mesh.vertices;
    const pts = moment.parts[i]?.points;
    if (!pts || pts.length !== rest.length) continue;
    for (let j = 0; j < rest.length; j++) {
      const rx = rest[j]![0],
        ry = rest[j]![1],
        px = pts[j]![0],
        py = pts[j]![1];
      sx0 += rx;
      sy0 += ry;
      sx1 += px;
      sy1 += py;
      r2 += rx * rx + ry * ry;
      dot += rx * px + ry * py;
      cross += rx * py - ry * px;
      n++;
    }
  }
  if (!n) return out.identity();
  const cx0 = sx0 / n,
    cy0 = sy0 / n,
    cx1 = sx1 / n,
    cy1 = sy1 / n;
  const rr = r2 - n * (cx0 * cx0 + cy0 * cy0);
  const a = rr > 1e-6 ? (dot - n * (cx0 * cx1 + cy0 * cy1)) / rr : 1;
  const b = rr > 1e-6 ? (cross - n * (cx0 * cy1 - cy0 * cx1)) / rr : 0;
  return out.set(
    a,
    b,
    -b,
    a,
    cx1 - (a * cx0 - b * cy0),
    cy1 - (b * cx0 + a * cy0),
  );
}
