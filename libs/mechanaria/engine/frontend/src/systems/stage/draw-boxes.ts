import {
  roundedRectPerimeter,
  type Box,
  type ColorStop,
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
  Rectangle,
  Sprite,
  Texture,
} from "pixi.js";

const stampScale = 2;
const glowStampScale = 0.5;
const ringSegments = 96;
const maxSheenVerts = 24;
const cornerArcSteps = 4;

type ClipBox = Box & { readonly corner?: number };

interface RingSamples {
  readonly innerX: Float32Array;
  readonly innerY: Float32Array;
  readonly centerX: Float32Array;
  readonly centerY: Float32Array;
  readonly outerX: Float32Array;
  readonly outerY: Float32Array;
}

function stampScaleFor(stamp: Extract<Shape, { shape: "stamp" }>): number {
  return stamp.key.startsWith("glow:") ? glowStampScale : stampScale;
}

function sameClip(a: ClipBox | undefined, b: ClipBox | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.x === b.x &&
    a.y === b.y &&
    a.width === b.width &&
    a.height === b.height &&
    (a.corner ?? 0) === (b.corner ?? 0)
  );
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
 * Draws plain shapes via Pixi Graphics (redrawn only when shape references change)
 * and enhanced shapes via cached stamps and GPU meshes under normal premultiplied blending.
 */
// Cache rule: every texture and geometry key must include every input painted or built into it, and nothing that varies per frame.
export class BoxLayer {
  readonly container = new Container();
  readonly #sheet = new Graphics();
  #clipMask: Graphics | undefined;
  #lastClip: ClipBox | undefined;
  readonly #stamps = new Map<
    string,
    { readonly texture: Texture; readonly sizeToken: string }
  >();
  readonly #sprites: Sprite[] = [];
  readonly #revealMeshes: Mesh[] = [];
  readonly #cornerRevealMeshes: Mesh[] = [];
  readonly #clippedSprites: {
    readonly sprite: Sprite;
    texture: Texture;
    source: Texture["source"];
  }[] = [];
  readonly #revealRings = new Map<string, RingSamples>();
  readonly #lightMeshes: Mesh[] = [];
  readonly #lightStripBases = new Map<string, RingSamples>();
  readonly #lightTextures = new Map<string, Texture>();
  readonly #sheenMeshes: Mesh[] = [];
  readonly #sheenTextures = new Map<string, Texture>();
  readonly #drawSimple: (graphics: Graphics, shape: Shape) => void;
  #lastSimple: readonly Shape[] = [];
  #destroyed = false;

  constructor(drawSimple: (graphics: Graphics, shape: Shape) => void) {
    this.#drawSimple = drawSimple;
    this.container.sortableChildren = true;
    this.#sheet.zIndex = 0;
    this.container.addChild(this.#sheet);
    this.container.once("destroyed", () => this.destroy());
  }

  draw(shapes: readonly Shape[]): void {
    if (this.#destroyed) return;
    let spriteIndex = 0;
    let revealIndex = 0;
    let cornerRevealIndex = 0;
    let clippedStampIndex = 0;
    let lightIndex = 0;
    let sheenIndex = 0;
    let zOrderDirty = false;
    const prevStampCount = this.#stamps.size;

    const firstClip = shapes[0]?.shape === "stamp" ? shapes[0].clip : undefined;
    // Axis-aligned rectangular clips (corner === 0) are cropped per-quad via UV after scaling
    // with zero stencil masks; only rounded shared clips need a container mask.
    const sharedClip =
      firstClip !== undefined &&
      (firstClip.corner ?? 0) > 0 &&
      shapes.every((s) => s.shape === "stamp" && sameClip(s.clip, firstClip));
    const nextClip: ClipBox | undefined = sharedClip
      ? {
          x: firstClip.x,
          y: firstClip.y,
          width: firstClip.width,
          height: firstClip.height,
          ...(firstClip.corner !== undefined
            ? { corner: firstClip.corner }
            : {}),
        }
      : undefined;
    if (!sameClip(nextClip, this.#lastClip)) {
      this.#lastClip = nextClip;
      if (!nextClip) {
        this.container.mask = null;
        if (this.#clipMask) {
          this.#clipMask.clear();
          this.#clipMask.visible = false;
        }
      } else {
        if (!this.#clipMask) {
          this.#clipMask = new Graphics();
          this.#clipMask.zIndex = 0;
          this.container.addChild(this.#clipMask);
          zOrderDirty = true;
        }
        this.#clipMask
          .clear()
          .roundRect(
            nextClip.x,
            nextClip.y,
            nextClip.width,
            nextClip.height,
            nextClip.corner ?? 0,
          )
          .fill("#ffffff");
        this.#clipMask.visible = true;
        this.container.mask = this.#clipMask;
      }
    }

    const usedStampSizes = new Set<string>();
    const simpleShapes: Shape[] = [];

    for (const shape of shapes) {
      if (isSimpleShape(shape)) {
        simpleShapes.push(shape);
        continue;
      }
      if (shape.shape === "stamp") {
        usedStampSizes.add(shape.key.split(":")[1] ?? shape.key);
        if (shape.reveal) {
          if (shape.reveal.kind === "corner") {
            if (this.#drawCornerRevealMesh(cornerRevealIndex++, shape)) {
              zOrderDirty = true;
            }
            continue;
          }
          if (shape.reveal.progress < 1) {
            if (this.#drawRevealMesh(revealIndex++, shape)) {
              zOrderDirty = true;
            }
            continue;
          }
        }
        if (shape.clip && (shape.clip.corner ?? 0) <= 0) {
          if (this.#drawClippedStampSprite(clippedStampIndex++, shape)) {
            zOrderDirty = true;
          }
          continue;
        }
        const sprite = this.#acquireSprite(spriteIndex++);
        const texture = this.#getStampTexture(shape);
        const res = stampScaleFor(shape);
        const sx = shape.scaleX ?? 1;
        const sy = shape.scaleY ?? 1;
        const isAdd = shape.blend === "add" || shape.key.startsWith("glow:");
        const wantedZ = isAdd ? 2 : 1;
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
        if (sprite.zIndex !== wantedZ) {
          sprite.zIndex = wantedZ;
          zOrderDirty = true;
        }
        sprite.visible = true;
        if (sprite.parent !== this.container) {
          this.container.addChild(sprite);
          zOrderDirty = true;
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
        if (this.#drawLightMesh(lightIndex++, shape)) {
          zOrderDirty = true;
        }
        continue;
      }
      if (
        shape.shape === "rectangle" &&
        shape.blend === "add" &&
        typeof shape.fill === "object" &&
        shape.fill.kind === "linear"
      ) {
        if (this.#drawSheenMesh(sheenIndex++, shape)) {
          zOrderDirty = true;
        }
      }
    }

    const simpleUnchanged =
      simpleShapes.length === this.#lastSimple.length &&
      simpleShapes.every((s, i) => s === this.#lastSimple[i]);
    if (!simpleUnchanged) {
      this.#lastSimple = simpleShapes;
      this.#sheet.clear();
      for (const s of simpleShapes) this.#drawSimple(this.#sheet, s);
    }

    for (let i = spriteIndex; i < this.#sprites.length; i++) {
      this.#sprites[i]!.visible = false;
    }
    for (let i = revealIndex; i < this.#revealMeshes.length; i++) {
      this.#revealMeshes[i]!.visible = false;
    }
    for (let i = cornerRevealIndex; i < this.#cornerRevealMeshes.length; i++) {
      this.#cornerRevealMeshes[i]!.visible = false;
    }
    for (let i = clippedStampIndex; i < this.#clippedSprites.length; i++) {
      this.#clippedSprites[i]!.sprite.visible = false;
    }
    for (let i = lightIndex; i < this.#lightMeshes.length; i++) {
      this.#lightMeshes[i]!.visible = false;
    }
    for (let i = sheenIndex; i < this.#sheenMeshes.length; i++) {
      this.#sheenMeshes[i]!.visible = false;
    }

    if (zOrderDirty) {
      this.container.sortChildren();
    }

    if (this.#stamps.size > prevStampCount && usedStampSizes.size > 0) {
      for (const [key, entry] of this.#stamps) {
        if (!usedStampSizes.has(entry.sizeToken)) {
          entry.texture.destroy(true);
          this.#stamps.delete(key);
        }
      }
    }
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.container.mask = null;
    this.#lastClip = undefined;
    this.#lastSimple = [];
    for (const mesh of this.#revealMeshes) {
      mesh.geometry.destroy(true);
    }
    this.#revealMeshes.length = 0;
    for (const mesh of this.#cornerRevealMeshes) {
      mesh.geometry.destroy(true);
    }
    this.#cornerRevealMeshes.length = 0;
    for (const entry of this.#clippedSprites) {
      entry.texture.destroy(false);
    }
    this.#clippedSprites.length = 0;
    for (const mesh of this.#lightMeshes) {
      mesh.geometry.destroy(true);
    }
    this.#lightMeshes.length = 0;
    for (const mesh of this.#sheenMeshes) {
      mesh.geometry.destroy(true);
    }
    this.#sheenMeshes.length = 0;
    for (const entry of this.#stamps.values()) {
      entry.texture.destroy(true);
    }
    this.#stamps.clear();
    for (const texture of this.#lightTextures.values()) {
      texture.destroy(true);
    }
    this.#lightTextures.clear();
    for (const texture of this.#sheenTextures.values()) {
      texture.destroy(true);
    }
    this.#sheenTextures.clear();
    this.#lightStripBases.clear();
    this.#revealRings.clear();
    this.#sprites.length = 0;
    this.#clipMask = undefined;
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
    const res = stampScaleFor(stamp);
    const cacheKey = `${stamp.key}:${stamp.bounds.x.toFixed(2)},${stamp.bounds.y.toFixed(2)},${stamp.bounds.width.toFixed(2)},${stamp.bounds.height.toFixed(2)}:${res}`;
    const existing = this.#stamps.get(cacheKey);
    if (existing) return existing.texture;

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
    this.#stamps.set(cacheKey, {
      texture,
      sizeToken: stamp.key.split(":")[1] ?? stamp.key,
    });
    return texture;
  }

  #drawRevealMesh(
    index: number,
    stamp: Extract<Shape, { shape: "stamp" }>,
  ): boolean {
    const rev = stamp.reveal;
    if (!rev || rev.kind === "corner" || rev.progress <= 0.001) {
      const existing = this.#revealMeshes[index];
      if (existing) existing.visible = false;
      return false;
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

    let added = false;
    let mesh = this.#revealMeshes[index];
    if (!mesh) {
      const indices = new Uint32Array(ringSegments * 12);
      for (let i = 0; i < ringSegments; i++) {
        const v0 = i * 3;
        const v1 = (i + 1) * 3;
        const t = i * 12;
        // Inner band (center -> inner)
        indices[t] = v0 + 1;
        indices[t + 1] = v1 + 1;
        indices[t + 2] = v0;
        indices[t + 3] = v1 + 1;
        indices[t + 4] = v1;
        indices[t + 5] = v0;
        // Outer band (outer -> center)
        indices[t + 6] = v0 + 2;
        indices[t + 7] = v1 + 2;
        indices[t + 8] = v0 + 1;
        indices[t + 9] = v1 + 2;
        indices[t + 10] = v1 + 1;
        indices[t + 11] = v0 + 1;
      }
      const geo = new MeshGeometry({
        positions: new Float32Array((ringSegments + 1) * 6),
        uvs: new Float32Array((ringSegments + 1) * 6),
        indices,
      });
      mesh = new Mesh({ geometry: geo, texture });
      mesh.blendMode = "normal";
      mesh.zIndex = 1;
      this.#revealMeshes[index] = mesh;
      this.container.addChild(mesh);
      added = true;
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
    let lastCx = 0;
    let lastCy = 0;
    let lastOx = 0;
    let lastOy = 0;
    const writeSample = (
      k: number,
      ix: number,
      iy: number,
      cx: number,
      cy: number,
      ox: number,
      oy: number,
    ) => {
      const pIdx = k * 6;
      pos[pIdx] = ix;
      pos[pIdx + 1] = iy;
      pos[pIdx + 2] = cx;
      pos[pIdx + 3] = cy;
      pos[pIdx + 4] = ox;
      pos[pIdx + 5] = oy;
      uvs[pIdx] = (ix - bx) / bw;
      uvs[pIdx + 1] = (iy - by) / bh;
      uvs[pIdx + 2] = (cx - bx) / bw;
      uvs[pIdx + 3] = (cy - by) / bh;
      uvs[pIdx + 4] = (ox - bx) / bw;
      uvs[pIdx + 5] = (oy - by) / bh;
    };

    for (let k = 0; k <= fullSteps; k++) {
      const rIdx = k % ringSegments;
      lastIx = ring.innerX[rIdx]!;
      lastIy = ring.innerY[rIdx]!;
      lastCx = ring.centerX[rIdx]!;
      lastCy = ring.centerY[rIdx]!;
      lastOx = ring.outerX[rIdx]!;
      lastOy = ring.outerY[rIdx]!;
      writeSample(k, lastIx, lastIy, lastCx, lastCy, lastOx, lastOy);
    }
    let nextStart = fullSteps + 1;
    if (frac > 0.001 && fullSteps < ringSegments) {
      const nIdx = (fullSteps + 1) % ringSegments;
      lastIx = lastIx + frac * (ring.innerX[nIdx]! - lastIx);
      lastIy = lastIy + frac * (ring.innerY[nIdx]! - lastIy);
      lastCx = lastCx + frac * (ring.centerX[nIdx]! - lastCx);
      lastCy = lastCy + frac * (ring.centerY[nIdx]! - lastCy);
      lastOx = lastOx + frac * (ring.outerX[nIdx]! - lastOx);
      lastOy = lastOy + frac * (ring.outerY[nIdx]! - lastOy);
      writeSample(nextStart, lastIx, lastIy, lastCx, lastCy, lastOx, lastOy);
      nextStart++;
    }
    for (let k = nextStart; k <= ringSegments; k++) {
      writeSample(k, lastIx, lastIy, lastCx, lastCy, lastOx, lastOy);
    }
    mesh.geometry.getBuffer("aPosition").update();
    mesh.geometry.getBuffer("aUV").update();
    mesh.position.set(stamp.x, stamp.y);
    mesh.scale.set(stamp.scaleX ?? 1, stamp.scaleY ?? 1);
    mesh.alpha = stamp.opacity ?? 1;
    mesh.visible = true;
    if (mesh.parent !== this.container) {
      this.container.addChild(mesh);
      added = true;
    }
    return added;
  }

  #drawCornerRevealMesh(
    index: number,
    stamp: Extract<Shape, { shape: "stamp" }>,
  ): boolean {
    const rev = stamp.reveal;
    if (!rev || rev.kind !== "corner") {
      const existing = this.#cornerRevealMeshes[index];
      if (existing) existing.visible = false;
      return false;
    }
    const texture = this.#getStampTexture(stamp);
    let added = false;
    let mesh = this.#cornerRevealMeshes[index];
    if (!mesh) {
      // 5 quads (hub, horizontal body, horizontal cap, vertical body, vertical cap) = 20 verts, 10 tris
      const indices = new Uint32Array(30);
      for (let q = 0; q < 5; q++) {
        const v = q * 4;
        const t = q * 6;
        indices[t] = v;
        indices[t + 1] = v + 1;
        indices[t + 2] = v + 2;
        indices[t + 3] = v;
        indices[t + 4] = v + 2;
        indices[t + 5] = v + 3;
      }
      const geo = new MeshGeometry({
        positions: new Float32Array(40),
        uvs: new Float32Array(40),
        indices,
      });
      mesh = new Mesh({ geometry: geo, texture });
      mesh.blendMode = "normal";
      mesh.zIndex = 1;
      this.#cornerRevealMeshes[index] = mesh;
      this.container.addChild(mesh);
      added = true;
    } else if (mesh.texture !== texture) {
      mesh.texture = texture;
    }

    const bx = stamp.bounds.x;
    const by = stamp.bounds.y;
    const bw = stamp.bounds.width;
    const bh = stamp.bounds.height;
    const sx = rev.corner === "tl" || rev.corner === "bl" ? 1 : -1;
    const sy = rev.corner === "tl" || rev.corner === "tr" ? 1 : -1;
    const ox = rev.originX;
    const oy = rev.originY;
    const bx0 = sx > 0 ? bx : bx + bw;
    const bx1 = sx > 0 ? bx + bw : bx;
    const by0 = sy > 0 ? by : by + bh;
    const by1 = sy > 0 ? by + bh : by;
    const r = Math.min(rev.radius, rev.arm);
    const arm = Math.min(rev.arm, rev.fullArm);
    const fullArm = rev.fullArm;
    const endX = Math.max(0, (bx1 - (ox + sx * fullArm)) * sx);
    const endY = Math.max(0, (by1 - (oy + sy * fullArm)) * sy);
    const xAt = (d: number) => ox + sx * d;
    const yAt = (d: number) => oy + sy * d;
    const uOf = (px: number) => (px - bx) / bw;
    const vOf = (py: number) => (py - by) / bh;

    const pos = mesh.geometry.positions;
    const uvs = mesh.geometry.uvs;
    const writeQuad = (
      q: number,
      p0x: number,
      p0y: number,
      u0x: number,
      u0y: number,
      p1x: number,
      p1y: number,
      u1x: number,
      u1y: number,
      p2x: number,
      p2y: number,
      u2x: number,
      u2y: number,
      p3x: number,
      p3y: number,
      u3x: number,
      u3y: number,
    ) => {
      const o = q * 8;
      pos[o] = p0x;
      pos[o + 1] = p0y;
      pos[o + 2] = p1x;
      pos[o + 3] = p1y;
      pos[o + 4] = p2x;
      pos[o + 5] = p2y;
      pos[o + 6] = p3x;
      pos[o + 7] = p3y;
      uvs[o] = uOf(u0x);
      uvs[o + 1] = vOf(u0y);
      uvs[o + 2] = uOf(u1x);
      uvs[o + 3] = vOf(u1y);
      uvs[o + 4] = uOf(u2x);
      uvs[o + 5] = vOf(u2y);
      uvs[o + 6] = uOf(u3x);
      uvs[o + 7] = vOf(u3y);
    };

    const xr = xAt(r);
    const yr = yAt(r);
    const xa = xAt(arm);
    const ya = yAt(arm);
    const xf = xAt(fullArm);
    const yf = yAt(fullArm);
    const hCapX = xAt(arm + endX);
    const hCapY = yAt(Math.min(arm + endX, fullArm + endY));
    const vCapY = yAt(arm + endY);
    const vCapX = xAt(Math.min(arm + endY, fullArm + endX));

    // 1. Corner hub + pearl rivet (fixed 1:1)
    writeQuad(
      0,
      bx0,
      by0,
      bx0,
      by0,
      xr,
      by0,
      xr,
      by0,
      xr,
      yr,
      xr,
      yr,
      bx0,
      yr,
      bx0,
      yr,
    );
    // 2. Horizontal arm body (1:1 up to arm, bounded below by 45-deg diagonal)
    writeQuad(
      1,
      xr,
      by0,
      xr,
      by0,
      xa,
      by0,
      xa,
      by0,
      xa,
      ya,
      xa,
      ya,
      xr,
      yr,
      xr,
      yr,
    );
    // 3. Horizontal arm rounded end cap + end shadow (slides from fullArm to arm)
    writeQuad(
      2,
      xa,
      by0,
      xf,
      by0,
      hCapX,
      by0,
      bx1,
      by0,
      hCapX,
      hCapY,
      bx1,
      hCapY,
      xa,
      ya,
      xf,
      ya,
    );
    // 4. Vertical arm body (1:1 up to arm, bounded right by 45-deg diagonal)
    writeQuad(
      3,
      bx0,
      yr,
      bx0,
      yr,
      xr,
      yr,
      xr,
      yr,
      xa,
      ya,
      xa,
      ya,
      bx0,
      ya,
      bx0,
      ya,
    );
    // 5. Vertical arm rounded end cap + end shadow (slides from fullArm to arm)
    writeQuad(
      4,
      bx0,
      ya,
      bx0,
      yf,
      xa,
      ya,
      xa,
      yf,
      vCapX,
      vCapY,
      vCapX,
      by1,
      bx0,
      vCapY,
      bx0,
      by1,
    );

    mesh.geometry.getBuffer("aPosition").update();
    mesh.geometry.getBuffer("aUV").update();
    mesh.position.set(stamp.x, stamp.y);
    mesh.scale.set(stamp.scaleX ?? 1, stamp.scaleY ?? 1);
    mesh.alpha = stamp.opacity ?? 1;
    mesh.visible = true;
    if (mesh.parent !== this.container) {
      this.container.addChild(mesh);
      added = true;
    }
    return added;
  }

  #drawClippedStampSprite(
    index: number,
    stamp: Extract<Shape, { shape: "stamp" }>,
  ): boolean {
    const clip = stamp.clip;
    if (!clip) return false;
    const sx = stamp.scaleX ?? 1;
    const sy = stamp.scaleY ?? 1;
    const x0 = stamp.x + stamp.bounds.x * sx;
    const y0 = stamp.y + stamp.bounds.y * sy;
    const w = stamp.bounds.width * sx;
    const h = stamp.bounds.height * sy;
    const cx0 = Math.max(x0, clip.x);
    const cy0 = Math.max(y0, clip.y);
    const cx1 = Math.min(x0 + w, clip.x + clip.width);
    const cy1 = Math.min(y0 + h, clip.y + clip.height);
    if (cx1 <= cx0 || cy1 <= cy0 || w <= 0 || h <= 0) {
      const existing = this.#clippedSprites[index];
      if (existing) existing.sprite.visible = false;
      return false;
    }

    const baseTexture = this.#getStampTexture(stamp);
    const res = stampScaleFor(stamp);
    const srcW = baseTexture.source.pixelWidth || baseTexture.width;
    const srcH = baseTexture.source.pixelHeight || baseTexture.height;
    const fx = Math.max(0, Math.min(srcW, ((cx0 - x0) / sx) * res));
    const fy = Math.max(0, Math.min(srcH, ((cy0 - y0) / sy) * res));
    const fx1 = Math.max(fx, Math.min(srcW, ((cx1 - x0) / sx) * res));
    const fy1 = Math.max(fy, Math.min(srcH, ((cy1 - y0) / sy) * res));
    const fw = Math.max(0.01, fx1 - fx);
    const fh = Math.max(0.01, fy1 - fy);

    const isAdd = stamp.blend === "add" || stamp.key.startsWith("glow:");
    const wantedZ = isAdd ? 2 : 1;
    let added = false;
    let entry = this.#clippedSprites[index];
    if (!entry) {
      const texture = new Texture({
        source: baseTexture.source,
        frame: new Rectangle(fx, fy, fw, fh),
      });
      const sprite = new Sprite(texture);
      sprite.zIndex = wantedZ;
      entry = { sprite, texture, source: baseTexture.source };
      this.#clippedSprites[index] = entry;
      this.container.addChild(sprite);
      added = true;
    } else if (entry.source !== baseTexture.source) {
      const oldTex = entry.texture;
      const texture = new Texture({
        source: baseTexture.source,
        frame: new Rectangle(fx, fy, fw, fh),
      });
      entry.sprite.texture = texture;
      entry.texture = texture;
      entry.source = baseTexture.source;
      oldTex.destroy(false);
    } else {
      const fr = entry.texture.frame;
      if (
        Math.abs(fr.x - fx) > 1e-4 ||
        Math.abs(fr.y - fy) > 1e-4 ||
        Math.abs(fr.width - fw) > 1e-4 ||
        Math.abs(fr.height - fh) > 1e-4
      ) {
        fr.set(fx, fy, fw, fh);
        entry.texture.updateUvs();
      }
    }

    const { sprite } = entry;
    sprite.position.set(cx0, cy0);
    sprite.scale.set((cx1 - cx0) / fw, (cy1 - cy0) / fh);
    sprite.blendMode = stamp.key.startsWith("glow:")
      ? "normal"
      : stamp.blend === "add"
        ? "add"
        : "normal";
    if (sprite.zIndex !== wantedZ) {
      sprite.zIndex = wantedZ;
      added = true;
    }
    sprite.alpha = stamp.opacity ?? 1;
    sprite.visible = true;
    if (sprite.parent !== this.container) {
      this.container.addChild(sprite);
      added = true;
    }
    return added;
  }

  #drawLightMesh(
    index: number,
    shape: Extract<Shape, { shape: "rectangle" }>,
  ): boolean {
    const w = shape.width;
    const h = shape.height;
    const r = Math.min(shape.corner ?? 0, w / 2, h / 2);
    const per = roundedRectPerimeter(w, h, r);
    const onLen = shape.dash?.[0] ?? 0;
    if (
      per <= 0 ||
      onLen <= 0 ||
      !shape.shadow ||
      typeof shape.line !== "string"
    ) {
      const existing = this.#lightMeshes[index];
      if (existing) existing.visible = false;
      return false;
    }
    const coreW = shape.lineWidth ?? 1;
    const blur = shape.shadow.blur;
    const halfStrip = Math.max(0.5, coreW * 0.5 + blur * 1.25);
    const endPad = blur * 0.9;
    const totalLen = Math.min(per, onLen + 2 * endPad);
    const totalRatio = totalLen / per;
    const padBefore = (totalLen - onLen) * 0.5;
    const stripKey = `${w.toFixed(2)}:${h.toFixed(2)}:${r.toFixed(2)}:${halfStrip.toFixed(2)}`;
    let base = this.#lightStripBases.get(stripKey);
    if (!base) {
      if (this.#lightStripBases.size >= 8) this.#lightStripBases.clear();
      base = buildRingSamples(w, h, r, halfStrip, halfStrip);
      this.#lightStripBases.set(stripKey, base);
    }

    const coreRatio = coreW / halfStrip;
    const blurRatio = blur / halfStrip;
    const dashRatio = onLen / halfStrip;
    const totalRatioOfHalf = totalLen / halfStrip;
    const texKey = `${shape.line}:${shape.shadow.color}:${coreRatio.toFixed(3)}:${blurRatio.toFixed(3)}:${dashRatio.toFixed(2)}:${totalRatioOfHalf.toFixed(2)}`;
    let texture = this.#lightTextures.get(texKey);
    if (!texture) {
      if (this.#lightTextures.size >= 8) {
        for (const t of this.#lightTextures.values()) t.destroy(true);
        this.#lightTextures.clear();
      }
      texture = buildLightTexture(
        shape.line,
        shape.shadow.color,
        coreRatio,
        blurRatio,
        dashRatio,
        totalRatioOfHalf,
      );
      this.#lightTextures.set(texKey, texture);
    }

    const span = Math.min(
      ringSegments,
      Math.ceil(totalRatio * ringSegments) + 1,
    );
    const sampleCount = span + 1;
    const wantedPosLen = sampleCount * 6;
    let added = false;
    let mesh = this.#lightMeshes[index];
    if (!mesh || mesh.geometry.positions.length !== wantedPosLen) {
      const indices = new Uint32Array(span * 12);
      for (let i = 0; i < span; i++) {
        const v0 = i * 3;
        const v1 = (i + 1) * 3;
        const t = i * 12;
        // Inner band: (center0, center1, inner0), (center1, inner1, inner0)
        indices[t] = v0 + 1;
        indices[t + 1] = v1 + 1;
        indices[t + 2] = v0;
        indices[t + 3] = v1 + 1;
        indices[t + 4] = v1;
        indices[t + 5] = v0;
        // Outer band: (outer0, outer1, center0), (outer1, center1, center0)
        indices[t + 6] = v0 + 2;
        indices[t + 7] = v1 + 2;
        indices[t + 8] = v0 + 1;
        indices[t + 9] = v1 + 2;
        indices[t + 10] = v1 + 1;
        indices[t + 11] = v0 + 1;
      }
      const geo = new MeshGeometry({
        positions: new Float32Array(wantedPosLen),
        uvs: new Float32Array(wantedPosLen),
        indices,
      });
      if (mesh) {
        const oldGeo = mesh.geometry;
        mesh.geometry = geo;
        oldGeo.destroy(true);
        if (mesh.texture !== texture) mesh.texture = texture;
      } else {
        mesh = new Mesh({ geometry: geo, texture });
        mesh.blendMode = "normal";
        mesh.zIndex = 2;
        this.#lightMeshes[index] = mesh;
        this.container.addChild(mesh);
        added = true;
      }
    } else if (mesh.texture !== texture) {
      mesh.texture = texture;
    }

    const uDashStart = (((-(shape.dashOffset ?? 0) % per) + per) % per) / per;
    const uStart = (((uDashStart - padBefore / per) % 1) + 1) % 1;
    const sample0 = Math.floor(uStart * ringSegments);
    const pos = mesh.geometry.positions;
    const uvs = mesh.geometry.uvs;
    for (let k = 0; k <= span; k++) {
      const ringIdx = (sample0 + k) % ringSegments;
      const pIdx = k * 6;
      pos[pIdx] = base.innerX[ringIdx]!;
      pos[pIdx + 1] = base.innerY[ringIdx]!;
      pos[pIdx + 2] = base.centerX[ringIdx]!;
      pos[pIdx + 3] = base.centerY[ringIdx]!;
      pos[pIdx + 4] = base.outerX[ringIdx]!;
      pos[pIdx + 5] = base.outerY[ringIdx]!;
      const u = ((sample0 + k) / ringSegments - uStart) / totalRatio;
      uvs[pIdx] = u;
      uvs[pIdx + 1] = 0;
      uvs[pIdx + 2] = u;
      uvs[pIdx + 3] = 0.5;
      uvs[pIdx + 4] = u;
      uvs[pIdx + 5] = 1;
    }
    mesh.geometry.getBuffer("aPosition").update();
    mesh.geometry.getBuffer("aUV").update();
    mesh.position.set(shape.x + w / 2, shape.y + h / 2);
    mesh.alpha = shape.opacity ?? 1;
    mesh.visible = true;
    if (mesh.parent !== this.container) {
      this.container.addChild(mesh);
      added = true;
    }
    return added;
  }

  #drawSheenMesh(
    index: number,
    shape: Extract<Shape, { shape: "rectangle" }>,
  ): boolean {
    const fill = shape.fill;
    if (typeof fill !== "object" || fill.kind !== "linear") return false;
    const peakAlpha = fill.stops.reduce(
      (max, s) => Math.max(max, s.opacity ?? 1),
      0,
    );
    if (peakAlpha <= 0) {
      const existing = this.#sheenMeshes[index];
      if (existing) existing.visible = false;
      return false;
    }

    const x = shape.x;
    const y = shape.y;
    const w = shape.width;
    const h = shape.height;
    const r = Math.min(shape.corner ?? 0, w / 2, h / 2);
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
      return false;
    }

    const poly = clipBandPoly(buildRoundedRectPoly(x, y, w, h, r, uAt));
    if (poly.length < 3) {
      const existing = this.#sheenMeshes[index];
      if (existing) existing.visible = false;
      return false;
    }

    const texKey = fill.stops
      .map(
        (s) =>
          `${s.offset.toFixed(3)}:${s.color}:${((s.opacity ?? 1) / peakAlpha).toFixed(3)}`,
      )
      .join("|");
    let texture = this.#sheenTextures.get(texKey);
    if (!texture) {
      if (this.#sheenTextures.size >= 8) {
        for (const t of this.#sheenTextures.values()) t.destroy(true);
        this.#sheenTextures.clear();
      }
      texture = buildSheenTexture(fill.stops, peakAlpha);
      this.#sheenTextures.set(texKey, texture);
    }

    let added = false;
    let mesh = this.#sheenMeshes[index];
    if (!mesh) {
      const indices = new Uint32Array((maxSheenVerts - 2) * 3);
      for (let i = 0; i < maxSheenVerts - 2; i++) {
        indices[i * 3] = 0;
        indices[i * 3 + 1] = i + 1;
        indices[i * 3 + 2] = i + 2;
      }
      const geo = new MeshGeometry({
        positions: new Float32Array(maxSheenVerts * 2),
        uvs: new Float32Array(maxSheenVerts * 2),
        indices,
      });
      mesh = new Mesh({ geometry: geo, texture });
      mesh.blendMode = "normal";
      mesh.zIndex = 2;
      this.#sheenMeshes[index] = mesh;
      this.container.addChild(mesh);
      added = true;
    } else if (mesh.texture !== texture) {
      mesh.texture = texture;
    }

    const pos = mesh.geometry.positions;
    const uvs = mesh.geometry.uvs;
    const count = Math.min(poly.length, maxSheenVerts);
    const last = poly[count - 1]!;
    for (let i = 0; i < maxSheenVerts; i++) {
      const p = i < count ? poly[i]! : last;
      pos[i * 2] = p[0];
      pos[i * 2 + 1] = p[1];
      uvs[i * 2] = p[2];
      uvs[i * 2 + 1] = 0.5;
    }
    mesh.geometry.getBuffer("aPosition").update();
    mesh.geometry.getBuffer("aUV").update();
    mesh.alpha = peakAlpha * (shape.opacity ?? 1);
    mesh.visible = true;
    if (mesh.parent !== this.container) {
      this.container.addChild(mesh);
      added = true;
    }
    return added;
  }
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

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function buildRingSamples(
  w: number,
  h: number,
  r: number,
  halfIn: number,
  halfOut: number,
): RingSamples {
  const per = roundedRectPerimeter(w, h, r);
  const innerX = new Float32Array(ringSegments);
  const innerY = new Float32Array(ringSegments);
  const centerX = new Float32Array(ringSegments);
  const centerY = new Float32Array(ringSegments);
  const outerX = new Float32Array(ringSegments);
  const outerY = new Float32Array(ringSegments);
  const sw = Math.max(0, w - 2 * r);
  const sh = Math.max(0, h - 2 * r);
  const arc = (Math.PI / 2) * r;
  // Clamp inner offset to the non-self-intersecting inner rectangle so corners never fold over.
  const ixMax = Math.max(0, w / 2 - halfIn);
  const iyMax = Math.max(0, h / 2 - halfIn);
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
    innerX[i] = clamp(pos.px - pos.nx * halfIn, -ixMax, ixMax);
    innerY[i] = clamp(pos.py - pos.ny * halfIn, -iyMax, iyMax);
    centerX[i] = pos.px;
    centerY[i] = pos.py;
    outerX[i] = pos.px + pos.nx * halfOut;
    outerY[i] = pos.py + pos.ny * halfOut;
  }

  return { innerX, innerY, centerX, centerY, outerX, outerY };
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

function erf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const y =
    1 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) *
      t +
      0.254829592) *
      t *
      Math.exp(-ax * ax);
  return sign * y;
}

function buildLightTexture(
  lineColor: string,
  shadowColor: string,
  coreRatio: number,
  blurRatio: number,
  dashRatio: number,
  totalRatioOfHalf: number,
): Texture {
  const width = 128;
  const height = 64;
  const data = new Uint8Array(width * height * 4);
  const [lr, lg, lb] = parseHexRgb(lineColor);
  const [sr, sg, sb] = parseHexRgb(shadowColor);
  // Canvas2D shadowBlur uses sigma = blur / 2; compute exact 2D Gaussian convolution of the dash.
  const coreHalf = coreRatio * 0.5;
  const sigma = Math.max(0.01, blurRatio * 0.5);
  const invSqrt2Sigma = 1 / (Math.SQRT2 * sigma);
  const pad = (totalRatioOfHalf - dashRatio) * 0.5;
  const aa = 1 / height;
  const smoothstep01 = (t: number) => {
    const c = Math.max(0, Math.min(1, t));
    return c * c * (3 - 2 * c);
  };

  for (let y = 0; y < height; y++) {
    const v = (y + 0.5) / height;
    const d = (v - 0.5) * 2;
    const across =
      0.5 *
      (erf((d + coreHalf) * invSqrt2Sigma) -
        erf((d - coreHalf) * invSqrt2Sigma));
    for (let x = 0; x < width; x++) {
      const u = x / (width - 1);
      const s = u * totalRatioOfHalf - pad;
      const ds = s < 0 ? -s : s > dashRatio ? s - dashRatio : 0;
      const dist = Math.hypot(ds, d);
      const core = smoothstep01((coreHalf + aa - dist) / (2 * aa));
      const along =
        0.5 * (erf(s * invSqrt2Sigma) - erf((s - dashRatio) * invSqrt2Sigma));
      const halo = along * across;
      const idx = (y * width + x) * 4;
      data[idx] = Math.min(255, Math.round(lr * core + sr * halo * (1 - core)));
      data[idx + 1] = Math.min(
        255,
        Math.round(lg * core + sg * halo * (1 - core)),
      );
      data[idx + 2] = Math.min(
        255,
        Math.round(lb * core + sb * halo * (1 - core)),
      );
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

function buildSheenTexture(
  stops: readonly ColorStop[],
  peakAlpha: number,
): Texture {
  const width = 64;
  const height = 1;
  const data = new Uint8Array(width * height * 4);
  const sorted = [...stops].sort((a, b) => a.offset - b.offset);
  const parsed = sorted.map((s) => ({
    offset: s.offset,
    rgb: parseHexRgb(s.color),
    alpha: (s.opacity ?? 1) / peakAlpha,
  }));

  for (let x = 0; x < width; x++) {
    const u = x / (width - 1);
    let r = 255;
    let g = 255;
    let b = 255;
    let a = 0;
    if (parsed.length === 1) {
      [r, g, b] = parsed[0]!.rgb;
      a = parsed[0]!.alpha;
    } else if (parsed.length > 1) {
      let lo = parsed[0]!;
      let hi = parsed[parsed.length - 1]!;
      if (u <= lo.offset) {
        [r, g, b] = lo.rgb;
        a = lo.alpha;
      } else if (u >= hi.offset) {
        [r, g, b] = hi.rgb;
        a = hi.alpha;
      } else {
        for (let i = 0; i < parsed.length - 1; i++) {
          const s0 = parsed[i]!;
          const s1 = parsed[i + 1]!;
          if (u >= s0.offset && u <= s1.offset) {
            lo = s0;
            hi = s1;
            break;
          }
        }
        const span = hi.offset - lo.offset || 1;
        const t = (u - lo.offset) / span;
        r = lo.rgb[0] + t * (hi.rgb[0] - lo.rgb[0]);
        g = lo.rgb[1] + t * (hi.rgb[1] - lo.rgb[1]);
        b = lo.rgb[2] + t * (hi.rgb[2] - lo.rgb[2]);
        a = lo.alpha + t * (hi.alpha - lo.alpha);
      }
    }
    const idx = x * 4;
    data[idx] = Math.min(255, Math.round(r * a));
    data[idx + 1] = Math.min(255, Math.round(g * a));
    data[idx + 2] = Math.min(255, Math.round(b * a));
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

function buildRoundedRectPoly(
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  uAt: (px: number, py: number) => number,
): [number, number, number][] {
  if (r <= 0.5) {
    return [
      [x, y, uAt(x, y)],
      [x + w, y, uAt(x + w, y)],
      [x + w, y + h, uAt(x + w, y + h)],
      [x, y + h, uAt(x, y + h)],
    ];
  }
  const pts: [number, number, number][] = [];
  const addArc = (cx: number, cy: number, a0: number, a1: number) => {
    for (let i = 0; i <= cornerArcSteps; i++) {
      const a = a0 + (i / cornerArcSteps) * (a1 - a0);
      const px = cx + Math.cos(a) * r;
      const py = cy + Math.sin(a) * r;
      pts.push([px, py, uAt(px, py)]);
    }
  };
  addArc(x + w - r, y + r, -Math.PI / 2, 0);
  addArc(x + w - r, y + h - r, 0, Math.PI / 2);
  addArc(x + r, y + h - r, Math.PI / 2, Math.PI);
  addArc(x + r, y + r, Math.PI, (3 * Math.PI) / 2);
  return pts;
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
