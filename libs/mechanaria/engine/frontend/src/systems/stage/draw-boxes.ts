import {
  roundedRectPerimeter,
  type Paint,
  type Shape,
} from "mechanaria-engine-core/systems/frontend/stage";
import {
  BufferImageSource,
  Container,
  Graphics,
  ImageSource,
  Mesh,
  MeshGeometry,
  Sprite,
  Texture,
} from "pixi.js";

const stampScale = 2;
const glowStampScale = 0.5;
const ringSegments = 144;

function stampScaleFor(stamp: Extract<Shape, { shape: "stamp" }>): number {
  return stamp.key.startsWith("glow:") ? glowStampScale : stampScale;
}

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
 * Draws plain shapes via Pixi Graphics (cached when unchanged) and enhanced
 * shapes via cached stamps and GPU meshes under normal premultiplied blending.
 */
export class BoxLayer {
  readonly container = new Container();
  readonly #sheet = new Graphics();
  #clipMask: Graphics | undefined;
  #clipKey = "";
  readonly #stamps = new Map<string, Texture>();
  readonly #sprites: Sprite[] = [];
  readonly #revealMeshes: Mesh[] = [];
  readonly #revealRings = new Map<
    string,
    {
      readonly innerX: Float32Array;
      readonly innerY: Float32Array;
      readonly outerX: Float32Array;
      readonly outerY: Float32Array;
    }
  >();
  readonly #lightMeshes: Mesh[] = [];
  readonly #lightStripBases = new Map<
    string,
    {
      readonly innerX: Float32Array;
      readonly innerY: Float32Array;
      readonly outerX: Float32Array;
      readonly outerY: Float32Array;
    }
  >();
  readonly #lightTextures = new Map<string, Texture>();
  readonly #sheenMeshes: Mesh[] = [];
  #sheenTexture: Texture | undefined;
  readonly #drawSimple: (graphics: Graphics, shape: Shape) => void;
  #sheetKey = "";
  #destroyed = false;

  constructor(drawSimple: (graphics: Graphics, shape: Shape) => void) {
    this.#drawSimple = drawSimple;
    this.container.addChild(this.#sheet);
    this.container.once("destroyed", () => this.destroy());
  }

  draw(shapes: readonly Shape[]): void {
    if (this.#destroyed) return;
    let spriteIndex = 0;
    let revealIndex = 0;
    let lightIndex = 0;
    let sheenIndex = 0;
    const prevStampCount = this.#stamps.size;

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
    const simpleShapes: Shape[] = [];

    for (const shape of shapes) {
      if (isSimpleShape(shape)) {
        simpleShapes.push(shape);
        continue;
      }
      if (shape.shape === "stamp") {
        usedStampKeys.add(shape.key);
        if (shape.reveal && shape.reveal.progress < 1) {
          this.#drawRevealMesh(revealIndex++, shape);
          continue;
        }
        const sprite = this.#acquireSprite(spriteIndex++);
        const texture = this.#getStampTexture(shape);
        const res = stampScaleFor(shape);
        const sx = shape.scaleX ?? 1;
        const sy = shape.scaleY ?? 1;
        sprite.texture = texture;
        sprite.position.set(
          shape.x + shape.bounds.x * sx,
          shape.y + shape.bounds.y * sy,
        );
        sprite.scale.set(sx / res, sy / res);
        sprite.alpha = shape.opacity ?? 1;
        sprite.blendMode = shape.key.startsWith("glow:")
          ? "normal"
          : shape.blend === "add"
            ? "add"
            : "normal";
        sprite.visible = true;
        if (sprite.parent !== this.container) {
          this.container.addChild(sprite);
        }
        continue;
      }
      if (
        shape.shape === "rectangle" &&
        shape.blend === "add" &&
        shape.dash &&
        shape.shadow &&
        typeof shape.line === "string"
      ) {
        this.#drawLightMesh(lightIndex++, shape);
        continue;
      }
      if (
        shape.shape === "rectangle" &&
        shape.blend === "add" &&
        typeof shape.fill === "object" &&
        shape.fill.kind === "linear"
      ) {
        this.#drawSheenMesh(sheenIndex++, shape);
      }
    }

    const nextSheetKey = computeSheetKey(simpleShapes);
    if (nextSheetKey !== this.#sheetKey) {
      this.#sheetKey = nextSheetKey;
      this.#sheet.clear();
      for (const s of simpleShapes) this.#drawSimple(this.#sheet, s);
    }

    for (let i = spriteIndex; i < this.#sprites.length; i++) {
      this.#sprites[i]!.visible = false;
    }
    for (let i = revealIndex; i < this.#revealMeshes.length; i++) {
      this.#revealMeshes[i]!.visible = false;
    }
    for (let i = lightIndex; i < this.#lightMeshes.length; i++) {
      this.#lightMeshes[i]!.visible = false;
    }
    for (let i = sheenIndex; i < this.#sheenMeshes.length; i++) {
      this.#sheenMeshes[i]!.visible = false;
    }

    if (this.#stamps.size > prevStampCount && usedStampKeys.size > 0) {
      const usedSizes = new Set<string>();
      for (const k of usedStampKeys) {
        usedSizes.add(k.split(":")[1] ?? k);
      }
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
    for (const texture of this.#stamps.values()) {
      texture.destroy(true);
    }
    this.#stamps.clear();
    for (const texture of this.#lightTextures.values()) {
      texture.destroy(true);
    }
    this.#lightTextures.clear();
    this.#lightStripBases.clear();
    this.#revealRings.clear();
    this.#sheenTexture?.destroy(true);
    this.#sheenTexture = undefined;
    this.#revealMeshes.length = 0;
    this.#lightMeshes.length = 0;
    this.#sheenMeshes.length = 0;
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

    const res = stampScaleFor(stamp);
    const width = Math.max(1, Math.ceil(stamp.bounds.width * res));
    const height = Math.max(1, Math.ceil(stamp.bounds.height * res));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.save();
      ctx.scale(res, res);
      ctx.translate(-stamp.bounds.x, -stamp.bounds.y);
      for (const child of stamp.shapes) {
        drawCanvasShape(ctx, child, res);
      }
      ctx.restore();
    }
    const texture =
      stamp.key.startsWith("glow:") && ctx
        ? (() => {
            const img = ctx.getImageData(0, 0, width, height);
            const data = img.data;
            for (let i = 0; i < data.length; i += 4) {
              const a = data[i + 3]! / 255;
              data[i] = Math.round(data[i]! * a);
              data[i + 1] = Math.round(data[i + 1]! * a);
              data[i + 2] = Math.round(data[i + 2]! * a);
              data[i + 3] = 0;
            }
            return new Texture({
              source: new BufferImageSource({
                resource: new Uint8Array(data.buffer),
                width,
                height,
                format: "rgba8unorm",
                alphaMode: "premultiplied-alpha",
              }),
            });
          })()
        : new Texture({
            source: new ImageSource({
              resource: canvas,
              autoGenerateMipmaps: false,
            }),
          });
    this.#stamps.set(stamp.key, texture);
    return texture;
  }

  #drawRevealMesh(
    index: number,
    stamp: Extract<Shape, { shape: "stamp" }>,
  ): void {
    const rev = stamp.reveal;
    if (!rev || rev.progress <= 0.001) {
      const existing = this.#revealMeshes[index];
      if (existing) existing.visible = false;
      return;
    }
    const texture = this.#getStampTexture(stamp);
    const outset = Math.max(0, -stamp.bounds.x - rev.width / 2);
    const ringKey = `${rev.width.toFixed(2)}:${rev.height.toFixed(2)}:${rev.corner.toFixed(2)}:${rev.inset.toFixed(2)}:${outset.toFixed(2)}`;
    let ring = this.#revealRings.get(ringKey);
    if (!ring) {
      if (this.#revealRings.size >= 8) this.#revealRings.clear();
      ring = buildRingSamples(
        rev.width,
        rev.height,
        rev.corner,
        rev.inset,
        outset,
      );
      this.#revealRings.set(ringKey, ring);
    }

    let mesh = this.#revealMeshes[index];
    if (!mesh) {
      const indices = new Uint32Array(ringSegments * 6);
      for (let i = 0; i < ringSegments; i++) {
        const v = i * 2;
        const t = i * 6;
        indices[t] = v;
        indices[t + 1] = v + 1;
        indices[t + 2] = v + 2;
        indices[t + 3] = v + 1;
        indices[t + 4] = v + 3;
        indices[t + 5] = v + 2;
      }
      const geo = new MeshGeometry({
        positions: new Float32Array((ringSegments + 1) * 4),
        uvs: new Float32Array((ringSegments + 1) * 4),
        indices,
      });
      mesh = new Mesh({ geometry: geo, texture });
      mesh.blendMode = "normal";
      this.#revealMeshes[index] = mesh;
      this.container.addChild(mesh);
    } else if (mesh.texture !== texture) {
      mesh.texture = texture;
    }

    const exact = Math.min(ringSegments, rev.progress * ringSegments);
    const fullSteps = Math.floor(exact);
    const frac = exact - fullSteps;
    const bx = stamp.bounds.x;
    const by = stamp.bounds.y;
    const bw = stamp.bounds.width;
    const bh = stamp.bounds.height;
    const pos = mesh.geometry.positions;
    const uvs = mesh.geometry.uvs;

    let lastIx = 0;
    let lastIy = 0;
    let lastOx = 0;
    let lastOy = 0;
    for (let k = 0; k <= fullSteps; k++) {
      const rIdx = k % ringSegments;
      lastIx = ring.innerX[rIdx]!;
      lastIy = ring.innerY[rIdx]!;
      lastOx = ring.outerX[rIdx]!;
      lastOy = ring.outerY[rIdx]!;
      const pIdx = k * 4;
      pos[pIdx] = lastIx;
      pos[pIdx + 1] = lastIy;
      pos[pIdx + 2] = lastOx;
      pos[pIdx + 3] = lastOy;
      uvs[pIdx] = (lastIx - bx) / bw;
      uvs[pIdx + 1] = (lastIy - by) / bh;
      uvs[pIdx + 2] = (lastOx - bx) / bw;
      uvs[pIdx + 3] = (lastOy - by) / bh;
    }
    let nextStart = fullSteps + 1;
    if (frac > 0.001 && fullSteps < ringSegments) {
      const nIdx = (fullSteps + 1) % ringSegments;
      lastIx = lastIx + frac * (ring.innerX[nIdx]! - lastIx);
      lastIy = lastIy + frac * (ring.innerY[nIdx]! - lastIy);
      lastOx = lastOx + frac * (ring.outerX[nIdx]! - lastOx);
      lastOy = lastOy + frac * (ring.outerY[nIdx]! - lastOy);
      const pIdx = nextStart * 4;
      pos[pIdx] = lastIx;
      pos[pIdx + 1] = lastIy;
      pos[pIdx + 2] = lastOx;
      pos[pIdx + 3] = lastOy;
      uvs[pIdx] = (lastIx - bx) / bw;
      uvs[pIdx + 1] = (lastIy - by) / bh;
      uvs[pIdx + 2] = (lastOx - bx) / bw;
      uvs[pIdx + 3] = (lastOy - by) / bh;
      nextStart++;
    }
    const lastU = (lastIx - bx) / bw;
    const lastV = (lastIy - by) / bh;
    const lastOU = (lastOx - bx) / bw;
    const lastOV = (lastOy - by) / bh;
    for (let k = nextStart; k <= ringSegments; k++) {
      const pIdx = k * 4;
      pos[pIdx] = lastIx;
      pos[pIdx + 1] = lastIy;
      pos[pIdx + 2] = lastOx;
      pos[pIdx + 3] = lastOy;
      uvs[pIdx] = lastU;
      uvs[pIdx + 1] = lastV;
      uvs[pIdx + 2] = lastOU;
      uvs[pIdx + 3] = lastOV;
    }
    mesh.geometry.getBuffer("aPosition").update();
    mesh.geometry.getBuffer("aUV").update();
    mesh.position.set(stamp.x, stamp.y);
    mesh.scale.set(stamp.scaleX ?? 1, stamp.scaleY ?? 1);
    mesh.alpha = stamp.opacity ?? 1;
    mesh.visible = true;
    if (mesh.parent !== this.container) {
      this.container.addChild(mesh);
    }
  }

  #drawLightMesh(
    index: number,
    shape: Extract<Shape, { shape: "rectangle" }>,
  ): void {
    const w = shape.width;
    const h = shape.height;
    const r = Math.min(shape.corner ?? 0, w / 2, h / 2);
    const per = roundedRectPerimeter(w, h, r);
    const onLen = shape.dash?.[0] ?? 0;
    if (per <= 0 || onLen <= 0 || !shape.shadow) return;
    const coreW = shape.lineWidth ?? 1;
    const blur = shape.shadow.blur;
    const halfStrip = coreW * 0.5 + blur * 1.4;
    const stripKey = `${w.toFixed(2)}:${h.toFixed(2)}:${r.toFixed(2)}:${halfStrip.toFixed(2)}`;
    let base = this.#lightStripBases.get(stripKey);
    if (!base) {
      if (this.#lightStripBases.size >= 8) this.#lightStripBases.clear();
      base = buildRingSamples(w, h, r, halfStrip, halfStrip);
      this.#lightStripBases.set(stripKey, base);
    }

    const lengthRatio = Math.min(1, onLen / per);
    const texKey = `${shape.shadow.color}:${(coreW / halfStrip).toFixed(3)}:${(blur / halfStrip).toFixed(3)}`;
    let texture = this.#lightTextures.get(texKey);
    if (!texture) {
      if (this.#lightTextures.size >= 8) {
        for (const t of this.#lightTextures.values()) t.destroy(true);
        this.#lightTextures.clear();
      }
      texture = buildLightTexture(
        shape.shadow.color,
        shape.shadow.opacity ?? 1,
        coreW,
        blur,
        halfStrip,
      );
      this.#lightTextures.set(texKey, texture);
    }

    const span = Math.min(
      ringSegments,
      Math.ceil(lengthRatio * ringSegments) + 1,
    );
    const vertPairs = span + 1;
    let mesh = this.#lightMeshes[index];
    if (!mesh || mesh.geometry.positions.length !== vertPairs * 4) {
      const indices = new Uint32Array(span * 6);
      for (let i = 0; i < span; i++) {
        const v = i * 2;
        const t = i * 6;
        indices[t] = v;
        indices[t + 1] = v + 1;
        indices[t + 2] = v + 2;
        indices[t + 3] = v + 1;
        indices[t + 4] = v + 3;
        indices[t + 5] = v + 2;
      }
      const geo = new MeshGeometry({
        positions: new Float32Array(vertPairs * 4),
        uvs: new Float32Array(vertPairs * 4),
        indices,
      });
      if (mesh) mesh.geometry.destroy();
      mesh = new Mesh({ geometry: geo, texture });
      mesh.blendMode = "normal";
      this.#lightMeshes[index] = mesh;
      this.container.addChild(mesh);
    } else if (mesh.texture !== texture) {
      mesh.texture = texture;
    }

    const uStart = (((-(shape.dashOffset ?? 0) % per) + per) % per) / per;
    const sample0 = Math.floor(uStart * ringSegments);
    const pos = mesh.geometry.positions;
    const uvs = mesh.geometry.uvs;
    for (let k = 0; k <= span; k++) {
      const ringIdx = (sample0 + k) % ringSegments;
      const pIdx = k * 4;
      pos[pIdx] = base.innerX[ringIdx]!;
      pos[pIdx + 1] = base.innerY[ringIdx]!;
      pos[pIdx + 2] = base.outerX[ringIdx]!;
      pos[pIdx + 3] = base.outerY[ringIdx]!;
      const u = ((sample0 + k) / ringSegments - uStart) / lengthRatio;
      uvs[pIdx] = u;
      uvs[pIdx + 1] = 0;
      uvs[pIdx + 2] = u;
      uvs[pIdx + 3] = 1;
    }
    mesh.geometry.getBuffer("aPosition").update();
    mesh.geometry.getBuffer("aUV").update();
    mesh.position.set(shape.x + w / 2, shape.y + h / 2);
    mesh.alpha = shape.opacity ?? 1;
    mesh.visible = true;
    if (mesh.parent !== this.container) {
      this.container.addChild(mesh);
    }
  }

  #drawSheenMesh(
    index: number,
    shape: Extract<Shape, { shape: "rectangle" }>,
  ): void {
    const fill = shape.fill;
    if (typeof fill !== "object" || fill.kind !== "linear") return;
    if (!this.#sheenTexture) {
      const peakAlpha =
        fill.stops.reduce((max, s) => Math.max(max, s.opacity ?? 0), 0) || 0.34;
      this.#sheenTexture = buildSheenTexture(peakAlpha);
    }
    const x = shape.x;
    const y = shape.y;
    const w = shape.width;
    const h = shape.height;
    const dx = fill.x1 - fill.x0;
    const dy = fill.y1 - fill.y0;
    const len2 = dx * dx + dy * dy || 1;
    const uAt = (px: number, py: number) =>
      ((px - fill.x0) * dx + (py - fill.y0) * dy) / len2;

    const u0 = uAt(x, y);
    const u1 = uAt(x + w, y);
    const u2 = uAt(x + w, y + h);
    const u3 = uAt(x, y + h);
    if (
      (u0 <= 0 && u1 <= 0 && u2 <= 0 && u3 <= 0) ||
      (u0 >= 1 && u1 >= 1 && u2 >= 1 && u3 >= 1)
    ) {
      const existing = this.#sheenMeshes[index];
      if (existing) existing.visible = false;
      return;
    }

    const poly = clipBandPoly([
      [x, y, u0],
      [x + w, y, u1],
      [x + w, y + h, u2],
      [x, y + h, u3],
    ]);
    if (poly.length < 3) {
      const existing = this.#sheenMeshes[index];
      if (existing) existing.visible = false;
      return;
    }

    let mesh = this.#sheenMeshes[index];
    if (!mesh) {
      const geo = new MeshGeometry({
        positions: new Float32Array(12),
        uvs: new Float32Array(12),
        indices: new Uint32Array([0, 1, 2, 0, 2, 3, 0, 3, 4, 0, 4, 5]),
      });
      mesh = new Mesh({ geometry: geo, texture: this.#sheenTexture });
      mesh.blendMode = "normal";
      this.#sheenMeshes[index] = mesh;
      this.container.addChild(mesh);
    }

    const pos = mesh.geometry.positions;
    const uvs = mesh.geometry.uvs;
    const last = poly[poly.length - 1]!;
    for (let i = 0; i < 6; i++) {
      const p = poly[i] ?? last;
      pos[i * 2] = p[0];
      pos[i * 2 + 1] = p[1];
      uvs[i * 2] = p[2];
      uvs[i * 2 + 1] = 0.5;
    }
    mesh.geometry.getBuffer("aPosition").update();
    mesh.geometry.getBuffer("aUV").update();
    mesh.alpha = shape.opacity ?? 1;
    mesh.visible = true;
    if (mesh.parent !== this.container) {
      this.container.addChild(mesh);
    }
  }
}

function computeSheetKey(simple: readonly Shape[]): string {
  if (simple.length === 0) return "";
  let key = `${simple.length}`;
  for (const s of simple) {
    const fill = typeof s.fill === "string" ? s.fill : "";
    const line = typeof s.line === "string" ? s.line : "";
    if (s.shape === "rectangle") {
      key += `;R:${s.x.toFixed(1)},${s.y.toFixed(1)},${s.width.toFixed(1)},${s.height.toFixed(1)},${(s.corner ?? 0).toFixed(1)},${fill},${line},${(s.lineWidth ?? 0).toFixed(2)},${(s.opacity ?? 1).toFixed(4)}`;
      if (s.openings) {
        for (const hole of s.openings) {
          if (hole.shape === "rectangle") {
            key += `,H:${hole.x.toFixed(1)},${hole.y.toFixed(1)},${hole.width.toFixed(1)},${hole.height.toFixed(1)},${(hole.corner ?? 0).toFixed(1)}`;
          } else {
            key += `,HP:${hole.points.length}`;
          }
        }
      }
    } else if (s.shape === "ellipse") {
      key += `;E:${s.x.toFixed(1)},${s.y.toFixed(1)},${s.width.toFixed(1)},${s.height.toFixed(1)},${fill},${(s.opacity ?? 1).toFixed(4)}`;
    } else if (s.shape === "polygon") {
      key += `;P:${s.points.length},${fill},${(s.opacity ?? 1).toFixed(4)}`;
    }
  }
  return key;
}

function drawCanvasShape(
  ctx: CanvasRenderingContext2D,
  shape: Shape,
  scale = 1,
): void {
  if (shape.shape === "stamp") return;
  ctx.save();
  if (shape.opacity !== undefined && shape.opacity < 1) {
    ctx.globalAlpha *= shape.opacity;
  }
  if (shape.blend === "add") {
    ctx.globalCompositeOperation = "lighter";
  }
  if (shape.shadow) {
    ctx.shadowColor = colorWithOpacity(
      shape.shadow.color,
      shape.shadow.opacity ?? 1,
    );
    ctx.shadowBlur = shape.shadow.blur * scale;
    ctx.shadowOffsetX = (shape.shadow.offsetX ?? 0) * scale;
    ctx.shadowOffsetY = (shape.shadow.offsetY ?? 0) * scale;
  }

  ctx.beginPath();
  traceCanvasShape(ctx, shape);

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
    ctx.lineCap = shape.lineCap ?? "butt";
    ctx.lineJoin = shape.lineJoin ?? "miter";
    ctx.stroke();
  }
  ctx.restore();
}

function traceCanvasShape(ctx: CanvasRenderingContext2D, shape: Shape): void {
  switch (shape.shape) {
    case "rectangle": {
      const r = shape.corner ?? 0;
      ctx.roundRect(shape.x, shape.y, shape.width, shape.height, r);
      if (shape.openings) {
        for (const hole of shape.openings) {
          if (hole.shape === "rectangle") {
            ctx.roundRect(
              hole.x,
              hole.y,
              hole.width,
              hole.height,
              hole.corner ?? 0,
            );
          } else {
            const [first, ...rest] = hole.points;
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

function buildRingSamples(
  w: number,
  h: number,
  r: number,
  halfIn: number,
  halfOut: number,
): {
  readonly innerX: Float32Array;
  readonly innerY: Float32Array;
  readonly outerX: Float32Array;
  readonly outerY: Float32Array;
} {
  const per = roundedRectPerimeter(w, h, r);
  const innerX = new Float32Array(ringSegments);
  const innerY = new Float32Array(ringSegments);
  const outerX = new Float32Array(ringSegments);
  const outerY = new Float32Array(ringSegments);
  const sw = Math.max(0, w - 2 * r);
  const sh = Math.max(0, h - 2 * r);
  const arc = (Math.PI / 2) * r;
  for (let i = 0; i < ringSegments; i++) {
    const pos = pointNormalOnRoundedRect(
      w,
      h,
      r,
      sw,
      sh,
      arc,
      ((i / ringSegments) * per) % per,
    );
    innerX[i] = pos.px - pos.nx * halfIn;
    innerY[i] = pos.py - pos.ny * halfIn;
    outerX[i] = pos.px + pos.nx * halfOut;
    outerY[i] = pos.py + pos.ny * halfOut;
  }

  return { innerX, innerY, outerX, outerY };
}

function pointNormalOnRoundedRect(
  w: number,
  h: number,
  r: number,
  sw: number,
  sh: number,
  arc: number,
  dist: number,
): {
  readonly px: number;
  readonly py: number;
  readonly nx: number;
  readonly ny: number;
} {
  const hw = w / 2;
  const hh = h / 2;
  let d = dist;
  if (d < sw) return { px: -hw + r + d, py: -hh, nx: 0, ny: -1 };
  d -= sw;
  if (d < arc) {
    const a = -Math.PI / 2 + (d / arc) * (Math.PI / 2);
    const nx = Math.cos(a);
    const ny = Math.sin(a);
    return { px: hw - r + nx * r, py: -hh + r + ny * r, nx, ny };
  }
  d -= arc;
  if (d < sh) return { px: hw, py: -hh + r + d, nx: 1, ny: 0 };
  d -= sh;
  if (d < arc) {
    const a = (d / arc) * (Math.PI / 2);
    const nx = Math.cos(a);
    const ny = Math.sin(a);
    return { px: hw - r + nx * r, py: hh - r + ny * r, nx, ny };
  }
  d -= arc;
  if (d < sw) return { px: hw - r - d, py: hh, nx: 0, ny: 1 };
  d -= sw;
  if (d < arc) {
    const a = Math.PI / 2 + (d / arc) * (Math.PI / 2);
    const nx = Math.cos(a);
    const ny = Math.sin(a);
    return { px: -hw + r + nx * r, py: hh - r + ny * r, nx, ny };
  }
  d -= arc;
  if (d < sh) return { px: -hw, py: hh - r - d, nx: -1, ny: 0 };
  d -= sh;
  const a = Math.PI + (arc > 0 ? (d / arc) * (Math.PI / 2) : 0);
  const nx = Math.cos(a);
  const ny = Math.sin(a);
  return { px: -hw + r + nx * r, py: -hh + r + ny * r, nx, ny };
}

function buildLightTexture(
  shadowColor: string,
  shadowOpacity: number,
  coreW: number,
  blur: number,
  halfStrip: number,
): Texture {
  const width = 64;
  const height = 32;
  const data = new Uint8Array(width * height * 4);
  const [sr, sg, sb] = parseHexRgb(shadowColor);
  const sigma = Math.max(0.5, blur * 0.65);
  const coreHalf = coreW * 0.5;
  const edgeU = 0.2;
  const smoothstep01 = (t: number) => {
    const c = Math.max(0, Math.min(1, t));
    return c * c * (3 - 2 * c);
  };

  for (let y = 0; y < height; y++) {
    const v = (y + 0.5) / height;
    const distPx = Math.abs(v - 0.5) * 2 * halfStrip;
    const haloBase =
      0.75 * shadowOpacity * Math.exp(-(distPx * distPx) / (2 * sigma * sigma));
    const coreBase = smoothstep01((coreHalf + 0.9 - distPx) / 1.8);
    for (let x = 0; x < width; x++) {
      const u = x / (width - 1);
      const endTaper = smoothstep01(u / edgeU) * smoothstep01((1 - u) / edgeU);
      const halo = haloBase * endTaper;
      const core = coreBase * endTaper;
      const idx = (y * width + x) * 4;
      data[idx] = Math.min(255, Math.round(sr * halo + 255 * core));
      data[idx + 1] = Math.min(255, Math.round(sg * halo + 255 * core));
      data[idx + 2] = Math.min(255, Math.round(sb * halo + 255 * core));
      data[idx + 3] = 0;
    }
  }

  return new Texture({
    source: new BufferImageSource({
      resource: data,
      width,
      height,
      format: "rgba8unorm",
      alphaMode: "premultiplied-alpha",
      scaleMode: "linear",
      addressModeU: "clamp-to-edge",
      addressModeV: "clamp-to-edge",
    }),
  });
}

function buildSheenTexture(peakAlpha: number): Texture {
  const width = 64;
  const height = 1;
  const data = new Uint8Array(width * height * 4);
  for (let x = 0; x < width; x++) {
    const u = x / (width - 1);
    const s = Math.sin(Math.PI * u);
    const v = Math.min(255, Math.round(255 * peakAlpha * s * s));
    const idx = x * 4;
    data[idx] = v;
    data[idx + 1] = v;
    data[idx + 2] = v;
    data[idx + 3] = 0;
  }
  return new Texture({
    source: new BufferImageSource({
      resource: data,
      width,
      height,
      format: "rgba8unorm",
      alphaMode: "premultiplied-alpha",
      scaleMode: "linear",
      addressModeU: "clamp-to-edge",
      addressModeV: "clamp-to-edge",
    }),
  });
}

function parseHexRgb(hex: string): readonly [number, number, number] {
  if (hex.startsWith("#") && hex.length === 7) {
    return [
      Number.parseInt(hex.slice(1, 3), 16),
      Number.parseInt(hex.slice(3, 5), 16),
      Number.parseInt(hex.slice(5, 7), 16),
    ];
  }
  return [255, 255, 255];
}

function clipBandPoly(
  pts: readonly (readonly [number, number, number])[],
): [number, number, number][] {
  const clipHalf = (
    input: readonly (readonly [number, number, number])[],
    inside: (u: number) => boolean,
    targetU: number,
  ): [number, number, number][] => {
    const out: [number, number, number][] = [];
    for (let i = 0; i < input.length; i++) {
      const cur = input[i]!;
      const prev = input[(i + input.length - 1) % input.length]!;
      const curIn = inside(cur[2]);
      const prevIn = inside(prev[2]);
      if (curIn) {
        if (!prevIn) {
          const t = (targetU - prev[2]) / (cur[2] - prev[2]);
          out.push([
            prev[0] + t * (cur[0] - prev[0]),
            prev[1] + t * (cur[1] - prev[1]),
            targetU,
          ]);
        }
        out.push([cur[0], cur[1], cur[2]]);
      } else if (prevIn) {
        const t = (targetU - prev[2]) / (cur[2] - prev[2]);
        out.push([
          prev[0] + t * (cur[0] - prev[0]),
          prev[1] + t * (cur[1] - prev[1]),
          targetU,
        ]);
      }
    }
    return out;
  };
  return clipHalf(
    clipHalf(pts, (u) => u >= 0, 0),
    (u) => u <= 1,
    1,
  );
}
