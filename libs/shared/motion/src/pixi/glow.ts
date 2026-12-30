import { Container, Matrix, Sprite, Texture, type RenderLayer } from "pixi.js";
import { drawMovement, type MovementMoment } from "../moment.js";
import type { Rig } from "../rig.js";

export type GlowEntry = {
  texture: Texture;
  scale: number;
};

const mkCanvas = (w: number, h: number) => {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return [c, c.getContext("2d")!] as const;
};

const isDrawable = (v: unknown): v is CanvasImageSource =>
  typeof v === "object" && v !== null && "width" in v;

/**
 * Builds a soft white glow texture capped at about 128 px on its longer side.
 * Drawn behind the artwork with additive blending so opaque pixels keep their
 * color while half-transparent pixels may brighten (never darken) as light shines through.
 */
export function buildGlowTexture(
  source: Texture,
  radius: number,
): GlowEntry | undefined {
  const { x: fx, y: fy, width: w, height: h } = source.frame;
  const resource: unknown = source.source.resource;
  if (
    w <= 0 ||
    h <= 0 ||
    radius <= 0 ||
    typeof document > "t" ||
    !isDrawable(resource)
  )
    return undefined;
  const s = Math.min(1, 128 / (Math.max(w, h) + 2 * radius));
  const px = (v: number) => Math.max(1, Math.floor(v * s));
  const sw = px(w),
    sh = px(h),
    pad = px(radius);
  const res = source.source.resolution;
  const [sil, sCtx] = mkCanvas(sw, sh);
  sCtx.drawImage(resource, fx * res, fy * res, w * res, h * res, 0, 0, sw, sh);
  sCtx.globalCompositeOperation = "source-in";
  sCtx.fillStyle = "#fff";
  sCtx.fillRect(0, 0, sw, sh);

  const [glowCanvas, ctx] = mkCanvas(sw + 2 * pad, sh + 2 * pad);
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
    view: sprite,
    draw(
      entry: GlowEntry,
      color: number,
      opacity: number,
      parent: Container,
      before: Container,
      b: Matrix,
      cx: number,
      cy: number,
      layer?: RenderLayer,
    ) {
      const idx = parent.getChildIndex(before);
      const cur = sprite.parent === parent ? parent.getChildIndex(sprite) : -2;
      if (cur !== idx - 1)
        parent.addChildAt(sprite, cur >= 0 && cur < idx ? idx - 1 : idx);
      if (layer) layer.attach(sprite);
      else sprite.parentRenderLayer?.detach(sprite);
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
  out: Matrix,
  rest = rig.stance
    ? drawMovement(rig, [], 0, undefined, undefined, true)
    : undefined,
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
    const base = rest?.parts[i]?.points ?? rig.parts[i]!.mesh.vertices;
    const pts = moment.parts[i]?.points;
    if (pts?.length !== base.length) continue;
    for (let j = 0; j < base.length; j++) {
      const rx = base[j]![0],
        ry = base[j]![1],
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
  const rr = r2 - (sx0 * cx0 + sy0 * cy0);
  const a = rr > 1e-6 ? (dot - (sx0 * cx1 + sy0 * cy1)) / rr : 1;
  const b = rr > 1e-6 ? (cross - (sx0 * cy1 - sy0 * cx1)) / rr : 0;
  return out.set(
    a,
    b,
    -b,
    a,
    cx1 - (a * cx0 - b * cy0),
    cy1 - (b * cx0 + a * cy0),
  );
}
