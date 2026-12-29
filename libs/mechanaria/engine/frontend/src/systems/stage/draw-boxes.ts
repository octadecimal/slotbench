import {
  roundedRectPerimeter,
  type Box,
  type Paint,
  type Shape,
} from "mechanaria-engine-core/systems/frontend/stage";
import { Container, Graphics, ImageSource, Sprite, Texture } from "pixi.js";

const stampScale = 2;

export function isSimpleShape(shape: Shape): boolean {
  return (
    (shape.shape === "rectangle" ||
      shape.shape === "ellipse" ||
      shape.shape === "polygon") &&
    (shape.fill === undefined || typeof shape.fill === "string") &&
    (shape.line === undefined || typeof shape.line === "string") &&
    shape.blend === undefined &&
    shape.lineCap === undefined &&
    shape.lineJoin === undefined &&
    shape.dash === undefined &&
    shape.shadow === undefined &&
    shape.clip === undefined
  );
}

/**
 * Draws plain shapes via Pixi Graphics and enhanced/cached shapes (gradients,
 * shadows, dashes, additive blend, corners, and stamps) via cached 2D canvas
 * textures + GPU additive Graphics so repeated boxes only move and fade sprites each frame.
 */
export class BoxLayer {
  readonly container = new Container();
  readonly #sheet = new Graphics();
  readonly #addGraphics = new Graphics({ blendMode: "add" });
  #clipMask: Graphics | undefined;
  #clipKey = "";
  readonly #stamps = new Map<string, Texture>();
  readonly #sprites: Sprite[] = [];
  readonly #spriteMasks: (Graphics | undefined)[] = [];
  readonly #spriteMaskKeys: string[] = [];
  readonly #dynamicSprites: Sprite[] = [];
  readonly #dynamicCanvases: HTMLCanvasElement[] = [];
  readonly #drawSimple: (graphics: Graphics, shape: Shape) => void;
  #destroyed = false;

  constructor(drawSimple: (graphics: Graphics, shape: Shape) => void) {
    this.#drawSimple = drawSimple;
    this.container.addChild(this.#sheet);
    this.container.once("destroyed", () => this.destroy());
  }

  draw(shapes: readonly Shape[]): void {
    if (this.#destroyed) return;
    this.#sheet.clear();
    this.#addGraphics.clear();
    let spriteIndex = 0;
    let dynamicIndex = 0;
    let hasAddGraphics = false;

    const firstClip = shapes[0]?.shape === "stamp" ? shapes[0].clip : undefined;
    const firstClipKey = firstClip
      ? `${firstClip.x},${firstClip.y},${firstClip.width},${firstClip.height},${firstClip.corner ?? 0}`
      : "";
    const sharedClip =
      firstClip !== undefined &&
      shapes.every(
        (s) =>
          s.shape === "stamp" &&
          s.clip !== undefined &&
          `${s.clip.x},${s.clip.y},${s.clip.width},${s.clip.height},${s.clip.corner ?? 0}` ===
            firstClipKey,
      );
    const nextClipKey = sharedClip ? firstClipKey : "";
    if (nextClipKey !== this.#clipKey) {
      this.#clipKey = nextClipKey;
      if (!sharedClip || !firstClip) {
        this.container.mask = null;
        if (this.#clipMask) {
          this.#clipMask.clear();
          this.#clipMask.visible = false;
        }
      } else {
        if (!this.#clipMask) {
          this.#clipMask = new Graphics();
          this.container.addChild(this.#clipMask);
        }
        this.#clipMask
          .clear()
          .roundRect(
            firstClip.x,
            firstClip.y,
            firstClip.width,
            firstClip.height,
            firstClip.corner ?? 0,
          )
          .fill("#ffffff");
        this.#clipMask.visible = true;
        this.container.mask = this.#clipMask;
      }
    }

    const usedStampKeys = new Set<string>();

    const dynamicRuns: {
      blend: "normal" | "add";
      shapes: Shape[];
    }[] = [];

    const flushDynamic = () => {
      for (const run of dynamicRuns) {
        const sprite = this.#renderDynamicRun(
          dynamicIndex++,
          run.shapes,
          run.blend,
        );
        if (sprite) {
          this.container.addChild(sprite);
        }
      }
      dynamicRuns.length = 0;
    };

    for (const shape of shapes) {
      if (
        isSimpleShape(shape) &&
        spriteIndex === 0 &&
        dynamicRuns.length === 0
      ) {
        this.#drawSimple(this.#sheet, shape);
        continue;
      }
      if (shape.shape === "stamp") {
        flushDynamic();
        usedStampKeys.add(shape.key);
        const sIdx = spriteIndex++;
        const sprite = this.#acquireSprite(sIdx);
        const texture = this.#getStampTexture(shape);
        const sx = shape.scaleX ?? 1;
        const sy = shape.scaleY ?? 1;
        sprite.texture = texture;
        sprite.position.set(
          shape.x + shape.bounds.x * sx,
          shape.y + shape.bounds.y * sy,
        );
        sprite.scale.set(sx / stampScale, sy / stampScale);
        sprite.alpha = shape.opacity ?? 1;
        sprite.blendMode = shape.blend === "add" ? "add" : "normal";
        sprite.visible = true;
        if (shape.clip && !sharedClip) {
          let mask = this.#spriteMasks[sIdx];
          if (!mask) {
            mask = new Graphics();
            this.#spriteMasks[sIdx] = mask;
          }
          const key = `${shape.clip.x},${shape.clip.y},${shape.clip.width},${shape.clip.height},${shape.clip.corner ?? 0}`;
          if (this.#spriteMaskKeys[sIdx] !== key) {
            this.#spriteMaskKeys[sIdx] = key;
            mask
              .clear()
              .roundRect(
                shape.clip.x,
                shape.clip.y,
                shape.clip.width,
                shape.clip.height,
                shape.clip.corner ?? 0,
              )
              .fill("#ffffff");
          }
          mask.visible = true;
          this.container.addChild(mask);
          sprite.mask = mask;
        } else {
          sprite.mask = null;
          const mask = this.#spriteMasks[sIdx];
          if (mask) {
            mask.clear();
            mask.visible = false;
            this.#spriteMaskKeys[sIdx] = "";
          }
        }
        this.container.addChild(sprite);
        continue;
      }
      if (
        shape.blend === "add" &&
        shape.shape === "rectangle" &&
        shape.dash &&
        typeof shape.line === "string"
      ) {
        drawFastDashedRect(this.#addGraphics, shape);
        hasAddGraphics = true;
        continue;
      }
      const blend = shape.blend === "add" ? "add" : "normal";
      const last = dynamicRuns.at(-1);
      if (last && last.blend === blend) {
        last.shapes.push(shape);
      } else {
        dynamicRuns.push({ blend, shapes: [shape] });
      }
    }
    flushDynamic();
    if (hasAddGraphics) {
      this.container.addChild(this.#addGraphics);
    }

    for (let i = spriteIndex; i < this.#sprites.length; i++) {
      const s = this.#sprites[i]!;
      s.mask = null;
      s.visible = false;
      const m = this.#spriteMasks[i];
      if (m) {
        m.clear();
        m.visible = false;
        this.#spriteMaskKeys[i] = "";
      }
    }
    for (let i = dynamicIndex; i < this.#dynamicSprites.length; i++) {
      this.#dynamicSprites[i]!.visible = false;
    }
    if (usedStampKeys.size > 0) {
      const usedSizes = new Set(
        [...usedStampKeys].map((k) => k.split(":")[1] ?? k),
      );
      for (const [key, texture] of this.#stamps) {
        if (!usedSizes.has(key.split(":")[1] ?? key)) {
          texture.destroy(true);
          this.#stamps.delete(key);
        }
      }
    }
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.container.mask = null;
    for (const s of this.#sprites) {
      s.mask = null;
    }
    for (const texture of this.#stamps.values()) {
      texture.destroy(true);
    }
    this.#stamps.clear();
    for (const sprite of this.#dynamicSprites) {
      sprite.texture.destroy(true);
    }
    this.#spriteMasks.length = 0;
    this.#spriteMaskKeys.length = 0;
    this.#dynamicSprites.length = 0;
    this.#dynamicCanvases.length = 0;
    this.#sprites.length = 0;
    if (!this.container.destroyed) {
      this.container.destroy({ children: true });
    }
  }

  #acquireSprite(index: number): Sprite {
    let sprite = this.#sprites[index];
    if (!sprite) {
      sprite = new Sprite();
      this.#sprites.push(sprite);
    }
    return sprite;
  }

  #getStampTexture(stamp: Extract<Shape, { shape: "stamp" }>): Texture {
    const existing = this.#stamps.get(stamp.key);
    if (existing) return existing;

    const width = Math.max(1, Math.ceil(stamp.bounds.width * stampScale));
    const height = Math.max(1, Math.ceil(stamp.bounds.height * stampScale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.save();
      ctx.scale(stampScale, stampScale);
      ctx.translate(-stamp.bounds.x, -stamp.bounds.y);
      for (const child of stamp.shapes) {
        drawCanvasShape(ctx, child);
      }
      ctx.restore();
    }
    const texture = new Texture({
      source: new ImageSource({
        resource: canvas,
        autoGenerateMipmaps: false,
      }),
    });
    this.#stamps.set(stamp.key, texture);
    return texture;
  }

  #renderDynamicRun(
    index: number,
    shapes: readonly Shape[],
    blend: "normal" | "add",
  ): Sprite | undefined {
    const bounds = measureShapes(shapes);
    if (!bounds || bounds.width <= 0 || bounds.height <= 0) return undefined;

    const width = Math.max(1, Math.ceil(bounds.width * stampScale));
    const height = Math.max(1, Math.ceil(bounds.height * stampScale));
    let canvas = this.#dynamicCanvases[index];
    let sprite = this.#dynamicSprites[index];
    if (!canvas) {
      canvas = document.createElement("canvas");
      this.#dynamicCanvases[index] = canvas;
    }
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      if (sprite) {
        sprite.texture.destroy(true);
        sprite.texture = new Texture({
          source: new ImageSource({
            resource: canvas,
            autoGenerateMipmaps: false,
          }),
        });
      }
    }
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.clearRect(0, 0, width, height);
      ctx.save();
      ctx.scale(stampScale, stampScale);
      ctx.translate(-bounds.x, -bounds.y);
      for (const shape of shapes) {
        drawCanvasShape(ctx, shape);
      }
      ctx.restore();
    }
    if (!sprite) {
      sprite = new Sprite({
        texture: new Texture({
          source: new ImageSource({
            resource: canvas,
            autoGenerateMipmaps: false,
          }),
        }),
      });
      this.#dynamicSprites[index] = sprite;
    } else {
      sprite.texture.source.update();
    }
    sprite.position.set(bounds.x, bounds.y);
    sprite.scale.set(1 / stampScale, 1 / stampScale);
    sprite.alpha = 1;
    sprite.blendMode = blend;
    sprite.visible = true;
    return sprite;
  }
}

/**
 * Traces a dashed rounded-rect segment directly into Pixi Graphics on the GPU
 * (with layered glow strokes when a shadow is requested) so per-frame running
 * lights do not allocate or upload 2D canvases.
 */
function drawFastDashedRect(
  graphics: Graphics,
  shape: Extract<Shape, { shape: "rectangle" }>,
): void {
  const { x, y, width: w, height: h, corner = 0, dash, dashOffset = 0 } = shape;
  const lineColor = typeof shape.line === "string" ? shape.line : "#ffffff";
  const lineWidth = shape.lineWidth ?? 1;
  const alpha = shape.opacity ?? 1;
  const cap = shape.lineCap ?? "round";
  const onLen = dash?.[0] ?? 0;
  if (onLen <= 0 || w <= 0 || h <= 0) return;

  const r = Math.min(corner, w / 2, h / 2);
  const per = roundedRectPerimeter(w, h, r);
  if (per <= 0) return;

  const start = ((-dashOffset % per) + per) % per;
  const end = start + Math.min(onLen, per);

  const traceSubpath = () => {
    const steps = 24;
    const stepLen = (end - start) / steps;
    for (let i = 0; i <= steps; i++) {
      const p = pointOnRoundedRect(x, y, w, h, r, (start + i * stepLen) % per);
      if (i === 0) graphics.moveTo(p.x, p.y);
      else graphics.lineTo(p.x, p.y);
    }
  };

  if (shape.shadow) {
    const glowAlpha = shape.shadow.opacity ?? alpha;
    const blur = shape.shadow.blur;
    for (const [spread, weight] of [
      [2.0, 0.012],
      [1.45, 0.022],
      [1.0, 0.036],
      [0.6, 0.055],
      [0.3, 0.08],
    ] as const) {
      traceSubpath();
      graphics.stroke({
        color: shape.shadow.color,
        width: lineWidth + blur * spread,
        alpha: glowAlpha * weight,
        cap,
        join: "round",
      });
    }
  }
  traceSubpath();
  graphics.stroke({
    color: lineColor,
    width: lineWidth,
    alpha,
    cap,
    join: "round",
  });
}

function pointOnRoundedRect(
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  dist: number,
): { readonly x: number; readonly y: number } {
  const sw = Math.max(0, w - 2 * r);
  const sh = Math.max(0, h - 2 * r);
  const arc = (Math.PI / 2) * r;
  let d = dist;
  if (d < sw) return { x: x + r + d, y };
  d -= sw;
  if (d < arc) {
    const a = -Math.PI / 2 + (d / arc) * (Math.PI / 2);
    return { x: x + w - r + Math.cos(a) * r, y: y + r + Math.sin(a) * r };
  }
  d -= arc;
  if (d < sh) return { x: x + w, y: y + r + d };
  d -= sh;
  if (d < arc) {
    const a = (d / arc) * (Math.PI / 2);
    return { x: x + w - r + Math.cos(a) * r, y: y + h - r + Math.sin(a) * r };
  }
  d -= arc;
  if (d < sw) return { x: x + w - r - d, y: y + h };
  d -= sw;
  if (d < arc) {
    const a = Math.PI / 2 + (d / arc) * (Math.PI / 2);
    return { x: x + r + Math.cos(a) * r, y: y + h - r + Math.sin(a) * r };
  }
  d -= arc;
  if (d < sh) return { x, y: y + h - r - d };
  d -= sh;
  const a = Math.PI + (arc > 0 ? (d / arc) * (Math.PI / 2) : 0);
  return { x: x + r + Math.cos(a) * r, y: y + r + Math.sin(a) * r };
}

function measureShapes(shapes: readonly Shape[]): Box | undefined {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const shape of shapes) {
    if (shape.shape === "stamp") continue;
    const pad =
      (shape.lineWidth ?? 0) +
      (shape.shadow
        ? shape.shadow.blur * 2 +
          Math.abs(shape.shadow.offsetY ?? 0) +
          Math.abs(shape.shadow.offsetX ?? 0)
        : 0) +
      4;
    if (shape.shape === "polygon") {
      for (const p of shape.points) {
        minX = Math.min(minX, p.x - pad);
        minY = Math.min(minY, p.y - pad);
        maxX = Math.max(maxX, p.x + pad);
        maxY = Math.max(maxY, p.y + pad);
      }
    } else {
      minX = Math.min(minX, shape.x - pad);
      minY = Math.min(minY, shape.y - pad);
      maxX = Math.max(maxX, shape.x + shape.width + pad);
      maxY = Math.max(maxY, shape.y + shape.height + pad);
    }
  }
  if (!Number.isFinite(minX)) return undefined;
  return {
    x: Math.floor(minX),
    y: Math.floor(minY),
    width: Math.ceil(maxX - Math.floor(minX)),
    height: Math.ceil(maxY - Math.floor(minY)),
  };
}

function drawCanvasShape(ctx: CanvasRenderingContext2D, shape: Shape): void {
  if (shape.shape === "stamp") return;
  ctx.save();
  if (shape.opacity !== undefined) {
    ctx.globalAlpha *= shape.opacity;
  }
  if (shape.blend === "add") {
    ctx.globalCompositeOperation = "lighter";
  }
  if (shape.clip) {
    ctx.beginPath();
    ctx.roundRect(
      shape.clip.x,
      shape.clip.y,
      shape.clip.width,
      shape.clip.height,
      shape.clip.corner ?? 0,
    );
    ctx.clip();
  }
  if (shape.shadow) {
    ctx.shadowColor = colorWithOpacity(
      shape.shadow.color,
      shape.shadow.opacity ?? 1,
    );
    ctx.shadowBlur = shape.shadow.blur * stampScale;
    ctx.shadowOffsetX = (shape.shadow.offsetX ?? 0) * stampScale;
    ctx.shadowOffsetY = (shape.shadow.offsetY ?? 0) * stampScale;
  }

  tracePath(ctx, shape);

  if (shape.fill !== undefined) {
    ctx.fillStyle = toCanvasPaint(ctx, shape.fill);
    if (shape.shape === "rectangle" && shape.openings?.length) {
      ctx.fill("evenodd");
    } else {
      ctx.fill();
    }
  }
  if (shape.line !== undefined) {
    ctx.strokeStyle = toCanvasPaint(ctx, shape.line);
    ctx.lineWidth = shape.lineWidth ?? 1;
    if (shape.lineCap) ctx.lineCap = shape.lineCap;
    if (shape.lineJoin) ctx.lineJoin = shape.lineJoin;
    if (shape.dash) {
      ctx.setLineDash([...shape.dash]);
      ctx.lineDashOffset = shape.dashOffset ?? 0;
    }
    ctx.stroke();
  }
  ctx.restore();
}

function tracePath(ctx: CanvasRenderingContext2D, shape: Shape): void {
  ctx.beginPath();
  switch (shape.shape) {
    case "rectangle": {
      ctx.roundRect(
        shape.x,
        shape.y,
        shape.width,
        shape.height,
        shape.corner ?? 0,
      );
      if (shape.openings) {
        for (const opening of shape.openings) {
          if (opening.shape === "rectangle") {
            ctx.roundRect(
              opening.x,
              opening.y,
              opening.width,
              opening.height,
              opening.corner ?? 0,
            );
          } else {
            const [first, ...rest] = opening.points;
            if (first) {
              ctx.moveTo(first.x, first.y);
              for (const p of rest) ctx.lineTo(p.x, p.y);
              ctx.closePath();
            }
          }
        }
      }
      break;
    }
    case "ellipse": {
      ctx.ellipse(
        shape.x + shape.width / 2,
        shape.y + shape.height / 2,
        shape.width / 2,
        shape.height / 2,
        0,
        0,
        Math.PI * 2,
      );
      break;
    }
    case "polygon": {
      const [first, ...rest] = shape.points;
      if (first) {
        ctx.moveTo(first.x, first.y);
        for (const p of rest) ctx.lineTo(p.x, p.y);
        ctx.closePath();
      }
      break;
    }
    case "corners": {
      const { x, y, width: w, height: h, corner: r, arm } = shape;
      const L = Math.max(r + 0.5, arm);
      ctx.moveTo(x, y + L);
      ctx.lineTo(x, y + r);
      ctx.quadraticCurveTo(x, y, x + r, y);
      ctx.lineTo(x + L, y);

      ctx.moveTo(x + w - L, y);
      ctx.lineTo(x + w - r, y);
      ctx.quadraticCurveTo(x + w, y, x + w, y + r);
      ctx.lineTo(x + w, y + L);

      ctx.moveTo(x + w, y + h - L);
      ctx.lineTo(x + w, y + h - r);
      ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
      ctx.lineTo(x + w - L, y + h);

      ctx.moveTo(x + L, y + h);
      ctx.lineTo(x + r, y + h);
      ctx.quadraticCurveTo(x, y + h, x, y + h - r);
      ctx.lineTo(x, y + h - L);
      break;
    }
  }
}

function toCanvasPaint(
  ctx: CanvasRenderingContext2D,
  paint: Paint,
): string | CanvasGradient {
  if (typeof paint === "string") return paint;
  const gradient =
    paint.kind === "linear"
      ? ctx.createLinearGradient(paint.x0, paint.y0, paint.x1, paint.y1)
      : ctx.createRadialGradient(
          paint.x0,
          paint.y0,
          paint.r0,
          paint.x1,
          paint.y1,
          paint.r1,
        );
  for (const stop of paint.stops) {
    gradient.addColorStop(
      stop.offset,
      colorWithOpacity(stop.color, stop.opacity ?? 1),
    );
  }
  return gradient;
}

function colorWithOpacity(color: string, opacity: number): string {
  if (opacity >= 1) return color;
  if (color.startsWith("#") && color.length === 7) {
    const r = Number.parseInt(color.slice(1, 3), 16);
    const g = Number.parseInt(color.slice(3, 5), 16);
    const b = Number.parseInt(color.slice(5, 7), 16);
    return `rgba(${r},${g},${b},${opacity})`;
  }
  return color;
}
