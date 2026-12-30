import {
  roundedRectPerimeter,
  type ColorStop,
  type Paint,
  type Shape,
  type ShapeOpening,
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
const openingArcSteps = 6;
const openingFringeWidth = 1.0;
const maxOpeningFringeQuads = 256;
const maxStampCache = 64;
const maxStampTextureSize = 4096;
const additiveZBase = 1_000_000;

type SimpleStampInput = Extract<
  Shape,
  { shape: "rectangle" | "ellipse" | "polygon" }
>;

function r2Key(n: number): number {
  return Math.round(n * 100);
}

/**
 * Converts curved or slanted simple shapes (rounded rectangles without openings, ellipses,
 * polygons) into cached 2x Canvas2D stamps so they stay anti-aliased when WebGL MSAA is off.
 * Position and opacity are kept on the sprite so moving or fading reuses one GPU texture.
 */
function asSimpleStamp(
  shape: SimpleStampInput,
): Extract<Shape, { shape: "stamp" }> | undefined {
  if (typeof document === "undefined") return undefined;
  const fill = typeof shape.fill === "string" ? shape.fill : "";
  const line = typeof shape.line === "string" ? shape.line : "";
  if (fill === "" && line === "") return undefined;
  const lineWidth = line !== "" ? (shape.lineWidth ?? 1) : 0;
  const pad = Math.ceil(lineWidth * 0.5) + 2;

  if (shape.shape === "rectangle") {
    if (shape.openings && shape.openings.length > 0) return undefined;
    const corner = shape.corner ?? 0;
    if (corner <= 0) return undefined;
    if (shape.width <= 0 || shape.height <= 0) return undefined;
    const sizeToken = `${shape.width.toFixed(2)}x${shape.height.toFixed(2)}`;
    return {
      shape: "stamp",
      key: `simple-rect:${sizeToken}:${r2Key(corner)}:${fill}:${line}:${r2Key(lineWidth)}`,
      bounds: {
        x: -pad,
        y: -pad,
        width: shape.width + 2 * pad,
        height: shape.height + 2 * pad,
      },
      x: shape.x,
      y: shape.y,
      ...(shape.opacity !== undefined && { opacity: shape.opacity }),
      shapes: [
        {
          shape: "rectangle",
          x: 0,
          y: 0,
          width: shape.width,
          height: shape.height,
          corner,
          ...(fill !== "" && { fill }),
          ...(line !== "" && { line, lineWidth }),
          opacity: 1,
        },
      ],
    };
  }

  if (shape.shape === "ellipse") {
    if (shape.width <= 0 || shape.height <= 0) return undefined;
    const sizeToken = `${shape.width.toFixed(2)}x${shape.height.toFixed(2)}`;
    return {
      shape: "stamp",
      key: `simple-ellipse:${sizeToken}:${fill}:${line}:${r2Key(lineWidth)}`,
      bounds: {
        x: -pad,
        y: -pad,
        width: shape.width + 2 * pad,
        height: shape.height + 2 * pad,
      },
      x: shape.x,
      y: shape.y,
      ...(shape.opacity !== undefined && { opacity: shape.opacity }),
      shapes: [
        {
          shape: "ellipse",
          x: 0,
          y: 0,
          width: shape.width,
          height: shape.height,
          ...(fill !== "" && { fill }),
          ...(line !== "" && { line, lineWidth }),
          opacity: 1,
        },
      ],
    };
  }

  if (shape.points.length < 3) return undefined;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of shape.points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  const w = maxX - minX;
  const h = maxY - minY;
  if (w <= 0 || h <= 0) return undefined;
  const localPoints = shape.points.map((p) => ({
    x: p.x - minX,
    y: p.y - minY,
  }));
  const ptsKey = localPoints
    .map((p) => `${r2Key(p.x)},${r2Key(p.y)}`)
    .join(";");
  const sizeToken = `${w.toFixed(2)}x${h.toFixed(2)}`;
  return {
    shape: "stamp",
    key: `simple-poly:${sizeToken}:${ptsKey}:${fill}:${line}:${r2Key(lineWidth)}`,
    bounds: {
      x: -pad,
      y: -pad,
      width: w + 2 * pad,
      height: h + 2 * pad,
    },
    x: minX,
    y: minY,
    ...(shape.opacity !== undefined && { opacity: shape.opacity }),
    shapes: [
      {
        shape: "polygon",
        points: localPoints,
        ...(fill !== "" && { fill }),
        ...(line !== "" && { line, lineWidth }),
        opacity: 1,
      },
    ],
  };
}

interface RingSamples {
  readonly innerX: Float32Array;
  readonly innerY: Float32Array;
  readonly centerX: Float32Array;
  readonly centerY: Float32Array;
  readonly outerX: Float32Array;
  readonly outerY: Float32Array;
}

class Pool<T> {
  readonly items: T[] = [];
  used = 0;

  reset(): void {
    this.used = 0;
  }

  /** Claims the next slot only once the caller is certain an item will be drawn. */
  take(create: () => T): { readonly item: T; readonly created: boolean } {
    const existing = this.items[this.used];
    if (existing !== undefined) {
      this.used++;
      return { item: existing, created: false };
    }
    const item = create();
    this.items.push(item);
    this.used++;
    return { item, created: true };
  }

  hideUnused(hide: (item: T) => void): void {
    for (let i = this.used; i < this.items.length; i++) {
      hide(this.items[i]!);
    }
  }

  clear(dispose?: (item: T) => void): void {
    if (dispose) {
      for (const item of this.items) dispose(item);
    }
    this.items.length = 0;
    this.used = 0;
  }
}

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
 * Draws plain shapes via Pixi Graphics (redrawn only when shape references change)
 * and enhanced shapes via cached stamps and GPU meshes under normal premultiplied blending.
 */
// Cache rule: every texture and geometry key must include every input painted or built into it, and nothing that varies per frame.
export class BoxLayer {
  readonly container = new Container();
  readonly #sheet = new Graphics();
  readonly #stamps = new Map<
    string,
    { readonly texture: Texture; readonly sizeToken: string }
  >();
  readonly #sprites = new Pool<Sprite>();
  readonly #revealMeshes = new Pool<Mesh>();
  readonly #cornerRevealMeshes = new Pool<Mesh>();
  readonly #clippedSprites = new Pool<{
    readonly sprite: Sprite;
    texture: Texture;
    source: Texture["source"];
  }>();
  readonly #revealRings = new Map<string, RingSamples>();
  readonly #lightMeshes = new Pool<Mesh>();
  readonly #lightStripBases = new Map<string, RingSamples>();
  readonly #lightTextures = new Map<string, Texture>();
  readonly #sheenMeshes = new Pool<Mesh>();
  readonly #sheenTextures = new Map<string, Texture>();
  readonly #openingFringeMeshes = new Pool<Mesh>();
  #openingFringeTexture: Texture | undefined;
  readonly #drawSimple: (graphics: Graphics, shape: Shape) => void;
  readonly #maxTextureSize: () => number;
  #lastSimple: readonly Shape[] = [];
  #destroyed = false;

  constructor(
    drawSimple: (graphics: Graphics, shape: Shape) => void,
    maxTextureSize: () => number = () => maxStampTextureSize,
  ) {
    this.#drawSimple = drawSimple;
    this.#maxTextureSize = maxTextureSize;
    this.container.sortableChildren = true;
    this.#sheet.zIndex = 0;
    this.container.addChild(this.#sheet);
    this.container.once("destroyed", () => this.destroy());
  }

  draw(shapes: readonly Shape[]): void {
    if (this.#destroyed) return;
    this.#sprites.reset();
    this.#revealMeshes.reset();
    this.#cornerRevealMeshes.reset();
    this.#clippedSprites.reset();
    this.#lightMeshes.reset();
    this.#sheenMeshes.reset();
    this.#openingFringeMeshes.reset();
    let zOrderDirty = false;

    const usedStampKeys = new Set<string>();
    const usedLightKeys = new Set<string>();
    const usedSheenKeys = new Set<string>();
    const simpleShapes: Shape[] = [];
    let normalOrder = 0;
    let additiveOrder = 0;

    for (let shapeIndex = 0; shapeIndex < shapes.length; shapeIndex++) {
      const rawShape = shapes[shapeIndex]!;
      let shape = rawShape;
      let prebuiltStampTexture: Texture | undefined;
      if (isSimpleShape(rawShape)) {
        const stamped = asSimpleStamp(rawShape as SimpleStampInput);
        if (stamped) {
          prebuiltStampTexture = this.#getStampTexture(stamped, usedStampKeys);
          if (prebuiltStampTexture) {
            shape = stamped;
          }
        }
        if (shape === rawShape) {
          simpleShapes.push(rawShape);
          if (
            rawShape.shape === "rectangle" &&
            typeof rawShape.fill === "string" &&
            rawShape.openings &&
            rawShape.openings.length > 0 &&
            this.#drawOpeningFringe(
              rawShape.openings,
              rawShape.fill,
              rawShape.opacity ?? 1,
            )
          ) {
            zOrderDirty = true;
          }
          continue;
        }
      }
      if (shape.shape === "stamp") {
        const isAdd = shape.blend === "add" || shape.key.startsWith("glow:");
        const wantedZ = isAdd ? additiveZBase + ++additiveOrder : ++normalOrder;
        if (shape.reveal) {
          if (shape.reveal.kind === "corner") {
            if (this.#drawCornerRevealMesh(shape, wantedZ, usedStampKeys)) {
              zOrderDirty = true;
            }
            continue;
          }
          if (shape.reveal.progress < 1) {
            if (this.#drawRevealMesh(shape, wantedZ, usedStampKeys)) {
              zOrderDirty = true;
            }
            continue;
          }
        }
        if (shape.clip) {
          if (this.#drawClippedStampSprite(shape, wantedZ, usedStampKeys)) {
            zOrderDirty = true;
          }
          continue;
        }
        const texture =
          prebuiltStampTexture ?? this.#getStampTexture(shape, usedStampKeys);
        if (!texture) continue;
        const { item: sprite, created } = this.#sprites.take(
          () => new Sprite(),
        );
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
        if (sprite.zIndex !== wantedZ) {
          sprite.zIndex = wantedZ;
          zOrderDirty = true;
        }
        sprite.visible = true;
        if (created || sprite.parent !== this.container) {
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
        if (
          this.#drawLightMesh(
            shape,
            additiveZBase + ++additiveOrder,
            usedLightKeys,
          )
        ) {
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
        if (
          this.#drawSheenMesh(
            shape,
            additiveZBase + ++additiveOrder,
            usedSheenKeys,
          )
        ) {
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
      for (const s of simpleShapes) {
        if (
          s.shape === "rectangle" &&
          typeof s.fill === "string" &&
          s.openings &&
          s.openings.length > 0
        ) {
          this.#drawSimple(this.#sheet, {
            ...s,
            openings: s.openings.map(normalizeOpeningOutline),
          });
        } else {
          this.#drawSimple(this.#sheet, s);
        }
      }
    }

    this.#sprites.hideUnused((s) => {
      s.visible = false;
    });
    this.#revealMeshes.hideUnused((m) => {
      m.visible = false;
    });
    this.#cornerRevealMeshes.hideUnused((m) => {
      m.visible = false;
    });
    this.#clippedSprites.hideUnused((e) => {
      e.sprite.visible = false;
    });
    this.#lightMeshes.hideUnused((m) => {
      m.visible = false;
    });
    this.#sheenMeshes.hideUnused((m) => {
      m.visible = false;
    });
    this.#openingFringeMeshes.hideUnused((m) => {
      m.visible = false;
    });

    if (zOrderDirty) {
      this.container.sortChildren();
    }

    // Evict least-recently-used stamps not currently on screen when cache exceeds the cap.
    if (this.#stamps.size > maxStampCache) {
      const evictedSources = new Set<Texture["source"]>();
      for (const [key, entry] of this.#stamps) {
        if (this.#stamps.size <= maxStampCache) break;
        if (usedStampKeys.has(key)) continue;
        evictedSources.add(entry.texture.source);
        this.#stamps.delete(key);
      }
      if (evictedSources.size > 0) {
        for (let i = this.#sprites.used; i < this.#sprites.items.length; i++) {
          const sp = this.#sprites.items[i]!;
          if (evictedSources.has(sp.texture.source)) sp.texture = Texture.EMPTY;
        }
        for (
          let i = this.#revealMeshes.used;
          i < this.#revealMeshes.items.length;
          i++
        ) {
          const m = this.#revealMeshes.items[i]!;
          if (evictedSources.has(m.texture.source)) m.texture = Texture.EMPTY;
        }
        for (
          let i = this.#cornerRevealMeshes.used;
          i < this.#cornerRevealMeshes.items.length;
          i++
        ) {
          const m = this.#cornerRevealMeshes.items[i]!;
          if (evictedSources.has(m.texture.source)) m.texture = Texture.EMPTY;
        }
        for (
          let i = this.#clippedSprites.used;
          i < this.#clippedSprites.items.length;
          i++
        ) {
          const e = this.#clippedSprites.items[i]!;
          if (evictedSources.has(e.source)) {
            e.sprite.texture = Texture.EMPTY;
            e.texture.destroy(false);
            e.texture = Texture.EMPTY;
            e.source = Texture.EMPTY.source;
          }
        }
        for (const source of evictedSources) {
          source.destroy();
        }
      }
    }

    this.#evictMeshTextures(
      this.#lightTextures,
      8,
      usedLightKeys,
      this.#lightMeshes,
    );
    this.#evictMeshTextures(
      this.#sheenTextures,
      8,
      usedSheenKeys,
      this.#sheenMeshes,
    );
  }

  #evictMeshTextures(
    cache: Map<string, Texture>,
    maxSize: number,
    usedKeys: ReadonlySet<string>,
    meshes: Pool<Mesh>,
  ): void {
    if (cache.size <= maxSize) return;
    const inUse = new Set<Texture>();
    for (const m of meshes.items) {
      if (m.visible) inUse.add(m.texture);
    }
    const evicted: Texture[] = [];
    for (const [key, texture] of cache) {
      if (cache.size <= maxSize) break;
      if (usedKeys.has(key) || inUse.has(texture)) continue;
      evicted.push(texture);
      cache.delete(key);
    }
    if (evicted.length === 0) return;
    const evictedSet = new Set(evicted);
    for (const m of meshes.items) {
      if (evictedSet.has(m.texture)) m.texture = Texture.EMPTY;
    }
    for (const texture of evicted) {
      texture.destroy(true);
    }
  }

  /**
   * Prebuilds cached stamp, running-light, reveal-ring, and sheen textures/geometry
   * for `shapes` without making anything visible. Returns every prepared texture so
   * the stage can upload it.
   */
  prepare(shapes: readonly Shape[]): readonly Texture[] {
    if (this.#destroyed) return [];
    const prepared = new Set<Texture>();
    const preparedLightKeys = new Set<string>();
    const preparedSheenKeys = new Set<string>();
    for (const rawShape of shapes) {
      const shape = isSimpleShape(rawShape)
        ? (asSimpleStamp(rawShape as SimpleStampInput) ?? rawShape)
        : rawShape;
      if (
        shape.shape === "rectangle" &&
        shape.openings &&
        shape.openings.length > 0
      ) {
        prepared.add(this.#getOpeningFringeTexture());
        continue;
      }
      if (shape.shape === "stamp") {
        const tex = this.#getStampTexture(shape);
        if (tex) prepared.add(tex);
        const rev = shape.reveal;
        if (rev && rev.kind !== "corner") {
          const outset = Math.max(0, -shape.bounds.x - rev.width / 2);
          this.#getRevealRing(
            rev.width,
            rev.height,
            rev.corner,
            rev.inset,
            outset,
          );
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
        const tex = this.#getLightTexture(shape, preparedLightKeys);
        if (tex) prepared.add(tex);
        if (shape.width > 0 && shape.height > 0) {
          const r = Math.min(
            shape.corner ?? 0,
            shape.width / 2,
            shape.height / 2,
          );
          const { halfIn, halfOut } = lightHalfStrips(shape);
          this.#getLightStripBase(
            shape.width,
            shape.height,
            r,
            halfIn,
            halfOut,
          );
        }
        continue;
      }
      if (
        shape.shape === "rectangle" &&
        shape.blend === "add" &&
        typeof shape.fill === "object" &&
        shape.fill.kind === "linear"
      ) {
        const tex = this.#getSheenTexture(shape.fill.stops, preparedSheenKeys);
        if (tex) prepared.add(tex);
      }
    }
    this.#evictMeshTextures(
      this.#lightTextures,
      8,
      preparedLightKeys,
      this.#lightMeshes,
    );
    this.#evictMeshTextures(
      this.#sheenTextures,
      8,
      preparedSheenKeys,
      this.#sheenMeshes,
    );
    return [...prepared];
  }

  /** Returns every cached GPU texture currently owned by this layer (for context restore). */
  textures(): readonly Texture[] {
    if (this.#destroyed) return [];
    return [
      ...[...this.#stamps.values()].map((e) => e.texture),
      ...this.#lightTextures.values(),
      ...this.#sheenTextures.values(),
      ...(this.#openingFringeTexture ? [this.#openingFringeTexture] : []),
    ];
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.#lastSimple = [];
    // Detach textures from meshes and destroy children before destroying cached textures
    // so no shader BindGroup keeps referencing a destroyed textureSource.
    const detachMesh = (m: Mesh) => {
      if (!m.destroyed) {
        m.texture = Texture.EMPTY;
      }
      m.geometry.destroy(true);
    };
    this.#revealMeshes.clear(detachMesh);
    this.#cornerRevealMeshes.clear(detachMesh);
    this.#clippedSprites.clear((e) => {
      if (!e.sprite.destroyed) e.sprite.texture = Texture.EMPTY;
      e.texture.destroy(false);
    });
    this.#lightMeshes.clear(detachMesh);
    this.#sheenMeshes.clear(detachMesh);
    this.#openingFringeMeshes.clear(detachMesh);
    this.#sprites.clear((s) => {
      if (!s.destroyed) s.texture = Texture.EMPTY;
    });
    if (!this.container.destroyed) {
      this.container.destroy({ children: true });
    }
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
    this.#openingFringeTexture?.destroy(true);
    this.#openingFringeTexture = undefined;
    this.#lightStripBases.clear();
    this.#revealRings.clear();
  }

  #getOpeningFringeTexture(): Texture {
    if (!this.#openingFringeTexture) {
      this.#openingFringeTexture = buildOpeningFringeTexture();
    }
    return this.#openingFringeTexture;
  }

  #drawOpeningFringe(
    openings: readonly ShapeOpening[],
    fill: string,
    opacity: number,
  ): boolean {
    if (opacity <= 0) return false;
    const quads: OpeningFringeQuad[] = [];
    for (const opening of openings) {
      collectSlantedOpeningQuads(opening, quads);
      if (quads.length >= maxOpeningFringeQuads) break;
    }
    if (quads.length === 0) return false;

    const texture = this.#getOpeningFringeTexture();
    let added = false;
    const { item: mesh, created } = this.#openingFringeMeshes.take(() => {
      const indices = new Uint32Array(maxOpeningFringeQuads * 6);
      for (let q = 0; q < maxOpeningFringeQuads; q++) {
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
        positions: new Float32Array(maxOpeningFringeQuads * 8),
        uvs: new Float32Array(maxOpeningFringeQuads * 8),
        indices,
      });
      const createdMesh = new Mesh({ geometry: geo, texture });
      createdMesh.blendMode = "normal";
      createdMesh.zIndex = 0;
      return createdMesh;
    });
    if (created || mesh.parent !== this.container) {
      this.container.addChild(mesh);
      added = true;
    } else if (mesh.texture !== texture) {
      mesh.texture = texture;
    }
    const pos = mesh.geometry.positions;
    const uvs = mesh.geometry.uvs;
    const count = Math.min(quads.length, maxOpeningFringeQuads);
    for (let q = 0; q < count; q++) {
      const quad = quads[q]!;
      const o = q * 8;
      pos[o] = quad.ax;
      pos[o + 1] = quad.ay;
      pos[o + 2] = quad.bx;
      pos[o + 3] = quad.by;
      pos[o + 4] = quad.jx;
      pos[o + 5] = quad.jy;
      pos[o + 6] = quad.ix;
      pos[o + 7] = quad.iy;
      uvs[o] = 0;
      uvs[o + 1] = 0.5;
      uvs[o + 2] = 0;
      uvs[o + 3] = 0.5;
      uvs[o + 4] = 1;
      uvs[o + 5] = 0.5;
      uvs[o + 6] = 1;
      uvs[o + 7] = 0.5;
    }
    for (let q = count; q < maxOpeningFringeQuads; q++) {
      const o = q * 8;
      pos.fill(0, o, o + 8);
      uvs.fill(0, o, o + 8);
    }
    mesh.geometry.getBuffer("aPosition").update();
    mesh.geometry.getBuffer("aUV").update();
    const [r, g, b] = parseHexRgb(fill);
    mesh.tint = (r << 16) | (g << 8) | b;
    mesh.alpha = opacity;
    mesh.visible = true;
    return added;
  }

  #getStampTexture(
    stamp: Extract<Shape, { shape: "stamp" }>,
    usedStampKeys?: Set<string>,
  ): Texture | undefined {
    const res = stampScaleFor(stamp);
    const r2 = (n: number) => Math.round(n * 100);
    const cacheKey = `${stamp.key}:${r2(stamp.bounds.x)},${r2(stamp.bounds.y)},${r2(stamp.bounds.width)},${r2(stamp.bounds.height)}:${res}`;
    const existing = this.#stamps.get(cacheKey);
    if (existing) {
      // Refresh LRU position by re-inserting at the end of the Map.
      this.#stamps.delete(cacheKey);
      this.#stamps.set(cacheKey, existing);
      usedStampKeys?.add(cacheKey);
      return existing.texture;
    }

    const width = Math.max(1, Math.ceil(stamp.bounds.width * res));
    const height = Math.max(1, Math.ceil(stamp.bounds.height * res));
    const limit = Math.min(maxStampTextureSize, this.#maxTextureSize());
    if (width > limit || height > limit) return undefined;

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const isGlow = stamp.key.startsWith("glow:");
    const ctx = isGlow
      ? canvas.getContext("2d", { willReadFrequently: true })
      : canvas.getContext("2d");
    if (!ctx) return undefined;
    ctx.save();
    if (
      !isGlow &&
      width > 2 &&
      height > 2 &&
      typeof ctx.rect === "function" &&
      typeof ctx.clip === "function"
    ) {
      // Keep a 1-canvas-px transparent guard border so shadows never spill outside stamp.bounds.
      ctx.beginPath();
      ctx.rect(1, 1, width - 2, height - 2);
      ctx.clip();
    }
    ctx.scale(res, res);
    ctx.translate(-stamp.bounds.x, -stamp.bounds.y);
    for (const child of stamp.shapes) {
      drawCanvasShape(ctx, child, res);
    }
    ctx.restore();
    const texture = isGlow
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
    usedStampKeys?.add(cacheKey);
    return texture;
  }

  #getRevealRing(
    width: number,
    height: number,
    corner: number,
    inset: number,
    outset: number,
  ): RingSamples {
    const ringKey = `${width}:${height}:${corner}:${inset}:${outset}`;
    let ring = this.#revealRings.get(ringKey);
    if (!ring) {
      if (this.#revealRings.size >= 16) this.#revealRings.clear();
      ring = buildRingSamples(width, height, corner, inset, outset);
      this.#revealRings.set(ringKey, ring);
    }
    return ring;
  }

  #getLightStripBase(
    w: number,
    h: number,
    r: number,
    halfIn: number,
    halfOut: number,
  ): RingSamples {
    const aspect = h / w;
    const rNorm = r / w;
    const halfInNorm = halfIn / w;
    const halfOutNorm = halfOut / w;
    // Normalize by width so uniform box arrival/leave scaling hits the prebuilt ring cache.
    const stripKey = `${aspect.toFixed(6)}:${rNorm.toFixed(6)}:${halfInNorm.toFixed(6)}:${halfOutNorm.toFixed(6)}`;
    let base = this.#lightStripBases.get(stripKey);
    if (!base) {
      if (this.#lightStripBases.size >= 16) this.#lightStripBases.clear();
      base = buildRingSamples(1, aspect, rNorm, halfInNorm, halfOutNorm);
      this.#lightStripBases.set(stripKey, base);
    }
    return base;
  }

  #drawRevealMesh(
    stamp: Extract<Shape, { shape: "stamp" }>,
    wantedZ: number,
    usedStampKeys?: Set<string>,
  ): boolean {
    const rev = stamp.reveal;
    if (!rev || rev.kind === "corner" || rev.progress <= 0.001) {
      return false;
    }
    const texture = this.#getStampTexture(stamp, usedStampKeys);
    if (!texture) return false;
    const outset = Math.max(0, -stamp.bounds.x - rev.width / 2);
    const ring = this.#getRevealRing(
      rev.width,
      rev.height,
      rev.corner,
      rev.inset,
      outset,
    );

    let added = false;
    const { item: mesh, created } = this.#revealMeshes.take(() => {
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
      const createdMesh = new Mesh({ geometry: geo, texture });
      createdMesh.blendMode = "normal";
      createdMesh.zIndex = wantedZ;
      return createdMesh;
    });
    if (created) {
      this.container.addChild(mesh);
      added = true;
    } else if (mesh.texture !== texture) {
      mesh.texture = texture;
    }
    if (mesh.zIndex !== wantedZ) {
      mesh.zIndex = wantedZ;
      added = true;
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
    stamp: Extract<Shape, { shape: "stamp" }>,
    wantedZ: number,
    usedStampKeys?: Set<string>,
  ): boolean {
    const rev = stamp.reveal;
    if (!rev || rev.kind !== "corner") {
      return false;
    }
    const texture = this.#getStampTexture(stamp, usedStampKeys);
    if (!texture) return false;
    let added = false;
    const { item: mesh, created } = this.#cornerRevealMeshes.take(() => {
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
      const createdMesh = new Mesh({ geometry: geo, texture });
      createdMesh.blendMode = "normal";
      createdMesh.zIndex = wantedZ;
      return createdMesh;
    });
    if (created) {
      this.container.addChild(mesh);
      added = true;
    } else if (mesh.texture !== texture) {
      mesh.texture = texture;
    }
    if (mesh.zIndex !== wantedZ) {
      mesh.zIndex = wantedZ;
      added = true;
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
    stamp: Extract<Shape, { shape: "stamp" }>,
    wantedZ: number,
    usedStampKeys?: Set<string>,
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
      return false;
    }

    const baseTexture = this.#getStampTexture(stamp, usedStampKeys);
    if (!baseTexture) return false;
    const res = stampScaleFor(stamp);
    const srcW = baseTexture.source.pixelWidth || baseTexture.width;
    const srcH = baseTexture.source.pixelHeight || baseTexture.height;
    const fx = Math.max(0, Math.min(srcW, ((cx0 - x0) / sx) * res));
    const fy = Math.max(0, Math.min(srcH, ((cy0 - y0) / sy) * res));
    const fx1 = Math.max(fx, Math.min(srcW, ((cx1 - x0) / sx) * res));
    const fy1 = Math.max(fy, Math.min(srcH, ((cy1 - y0) / sy) * res));
    const fw = Math.max(0.01, fx1 - fx);
    const fh = Math.max(0.01, fy1 - fy);

    let added = false;
    const { item: entry, created } = this.#clippedSprites.take(() => {
      const texture = new Texture({
        source: baseTexture.source,
        frame: new Rectangle(fx, fy, fw, fh),
        dynamic: true,
      });
      const sprite = new Sprite(texture);
      sprite.zIndex = wantedZ;
      return { sprite, texture, source: baseTexture.source };
    });
    if (created) {
      this.container.addChild(entry.sprite);
      added = true;
    } else if (entry.source !== baseTexture.source) {
      const oldTex = entry.texture;
      const texture = new Texture({
        source: baseTexture.source,
        frame: new Rectangle(fx, fy, fw, fh),
        dynamic: true,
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
        entry.texture.update();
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

  #getLightTexture(
    shape: Extract<Shape, { shape: "rectangle" }>,
    usedLightKeys?: Set<string>,
  ): Texture | undefined {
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
      return undefined;
    }
    const coreW = shape.lineWidth ?? 1;
    const blur = shape.shadow.blur;
    const { rawHalfIn, rawHalfOut } = lightHalfStrips(shape);
    if (rawHalfIn <= 0) return undefined;
    const endPad = blur * 0.9;
    const totalLen = Math.min(per, onLen + 2 * endPad);
    const coreRatio = coreW / rawHalfIn;
    const blurRatio = blur / rawHalfIn;
    const outRatio = rawHalfOut / rawHalfIn;
    const dashRatio = onLen / rawHalfIn;
    const totalRatioOfHalf = totalLen / rawHalfIn;
    const texKey = `${shape.line}:${shape.shadow.color}:${coreRatio.toFixed(3)}:${blurRatio.toFixed(3)}:${outRatio.toFixed(3)}:${dashRatio.toFixed(2)}:${totalRatioOfHalf.toFixed(2)}`;
    usedLightKeys?.add(texKey);
    let texture = this.#lightTextures.get(texKey);
    if (texture) {
      this.#lightTextures.delete(texKey);
      this.#lightTextures.set(texKey, texture);
      return texture;
    }
    texture = buildLightTexture(
      shape.line,
      shape.shadow.color,
      coreRatio,
      blurRatio,
      outRatio,
      dashRatio,
      totalRatioOfHalf,
    );
    this.#lightTextures.set(texKey, texture);
    return texture;
  }

  #getSheenTexture(
    stops: readonly ColorStop[],
    usedSheenKeys?: Set<string>,
  ): Texture | undefined {
    const peakAlpha = stops.reduce(
      (max, s) => Math.max(max, s.opacity ?? 1),
      0,
    );
    if (peakAlpha <= 0) return undefined;
    const texKey = stops
      .map(
        (s) =>
          `${s.offset.toFixed(3)}:${s.color}:${((s.opacity ?? 1) / peakAlpha).toFixed(3)}`,
      )
      .join("|");
    usedSheenKeys?.add(texKey);
    let texture = this.#sheenTextures.get(texKey);
    if (texture) {
      this.#sheenTextures.delete(texKey);
      this.#sheenTextures.set(texKey, texture);
      return texture;
    }
    texture = buildSheenTexture(stops, peakAlpha);
    this.#sheenTextures.set(texKey, texture);
    return texture;
  }

  #drawLightMesh(
    shape: Extract<Shape, { shape: "rectangle" }>,
    wantedZ: number,
    usedLightKeys?: Set<string>,
  ): boolean {
    const texture = this.#getLightTexture(shape, usedLightKeys);
    if (!texture) return false;
    const w = shape.width;
    const h = shape.height;
    if (w <= 0 || h <= 0) return false;
    const r = Math.min(shape.corner ?? 0, w / 2, h / 2);
    const per = roundedRectPerimeter(w, h, r);
    const onLen = shape.dash?.[0] ?? 0;
    const blur = shape.shadow!.blur;
    const { halfIn, halfOut } = lightHalfStrips(shape);
    const endPad = blur * 0.9;
    const totalLen = Math.min(per, onLen + 2 * endPad);
    const totalRatio = totalLen / per;
    const padBefore = (totalLen - onLen) * 0.5;
    const base = this.#getLightStripBase(w, h, r, halfIn, halfOut);

    const span = Math.min(
      ringSegments,
      Math.ceil(totalRatio * ringSegments) + 1,
    );
    const sampleCount = span + 1;
    const wantedPosLen = sampleCount * 6;
    const makeLightGeo = () => {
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
      return new MeshGeometry({
        positions: new Float32Array(wantedPosLen),
        uvs: new Float32Array(wantedPosLen),
        indices,
      });
    };
    let added = false;
    const { item: mesh, created } = this.#lightMeshes.take(() => {
      const createdMesh = new Mesh({ geometry: makeLightGeo(), texture });
      createdMesh.blendMode = "normal";
      createdMesh.zIndex = wantedZ;
      return createdMesh;
    });
    if (created) {
      this.container.addChild(mesh);
      added = true;
    } else if (mesh.geometry.positions.length !== wantedPosLen) {
      const oldGeo = mesh.geometry;
      mesh.geometry = makeLightGeo();
      oldGeo.destroy(true);
      if (mesh.texture !== texture) mesh.texture = texture;
    } else if (mesh.texture !== texture) {
      mesh.texture = texture;
    }
    if (mesh.zIndex !== wantedZ) {
      mesh.zIndex = wantedZ;
      added = true;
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
    mesh.scale.set(w, w);
    mesh.alpha = shape.opacity ?? 1;
    mesh.visible = true;
    if (mesh.parent !== this.container) {
      this.container.addChild(mesh);
      added = true;
    }
    return added;
  }

  #drawSheenMesh(
    shape: Extract<Shape, { shape: "rectangle" }>,
    wantedZ: number,
    usedSheenKeys?: Set<string>,
  ): boolean {
    const fill = shape.fill;
    if (typeof fill !== "object" || fill.kind !== "linear") return false;
    const peakAlpha = fill.stops.reduce(
      (max, s) => Math.max(max, s.opacity ?? 1),
      0,
    );
    if (peakAlpha <= 0) {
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
      return false;
    }

    const poly = clipBandPoly(buildRoundedRectPoly(x, y, w, h, r, uAt));
    if (poly.length < 3) {
      return false;
    }

    const texture = this.#getSheenTexture(fill.stops, usedSheenKeys);
    if (!texture) return false;

    let added = false;
    const { item: mesh, created } = this.#sheenMeshes.take(() => {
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
      const createdMesh = new Mesh({ geometry: geo, texture });
      createdMesh.blendMode = "normal";
      createdMesh.zIndex = wantedZ;
      return createdMesh;
    });
    if (created) {
      this.container.addChild(mesh);
      added = true;
    } else if (mesh.texture !== texture) {
      mesh.texture = texture;
    }
    if (mesh.zIndex !== wantedZ) {
      mesh.zIndex = wantedZ;
      added = true;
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

function lightHalfStrips(shape: Extract<Shape, { shape: "rectangle" }>): {
  readonly rawHalfIn: number;
  readonly rawHalfOut: number;
  readonly halfIn: number;
  readonly halfOut: number;
} {
  const coreW = shape.lineWidth ?? 1;
  const blur = shape.shadow?.blur ?? 0;
  const rawHalfIn = coreW * 0.5 + blur * 1.25;
  const halfIn = Math.max(0.5, rawHalfIn);
  if (!shape.clip) {
    return {
      rawHalfIn,
      rawHalfOut: rawHalfIn,
      halfIn,
      halfOut: halfIn,
    };
  }
  const avail = Math.min(
    shape.x - shape.clip.x,
    shape.clip.x + shape.clip.width - (shape.x + shape.width),
    shape.y - shape.clip.y,
    shape.clip.y + shape.clip.height - (shape.y + shape.height),
  );
  const rawHalfOut = Math.max(coreW * 0.5, Math.min(rawHalfIn, avail));
  const halfOut = Math.max(coreW * 0.5, Math.min(halfIn, avail));
  return { rawHalfIn, rawHalfOut, halfIn, halfOut };
}

function buildLightTexture(
  lineColor: string,
  shadowColor: string,
  coreRatio: number,
  blurRatio: number,
  outRatio: number,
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
    const d = v < 0.5 ? (v - 0.5) * 2 : (v - 0.5) * 2 * outRatio;
    const outerFade =
      outRatio < 0.999 ? smoothstep01((height - 1 - y) / (height * 0.22)) : 1;
    const across =
      0.5 *
      (erf((d + coreHalf) * invSqrt2Sigma) -
        erf((d - coreHalf) * invSqrt2Sigma)) *
      outerFade;
    for (let x = 0; x < width; x++) {
      const u = x / (width - 1);
      const s = u * totalRatioOfHalf - pad;
      const ds = s < 0 ? -s : s > dashRatio ? s - dashRatio : 0;
      const dist = Math.hypot(ds, d);
      const core = smoothstep01((coreHalf + aa - dist) / (2 * aa)) * outerFade;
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

function buildOpeningFringeTexture(): Texture {
  const width = 16;
  const data = new Uint8Array(width * 4);
  for (let x = 0; x < width; x++) {
    const u = x / (width - 1);
    const a = Math.round((1 - u) * 255);
    const idx = x * 4;
    data[idx] = a;
    data[idx + 1] = a;
    data[idx + 2] = a;
    data[idx + 3] = a;
  }
  return new Texture({
    source: new BufferImageSource({
      resource: data,
      width,
      height: 1,
      format: "rgba8unorm",
      alphaMode: "premultiplied-alpha",
      scaleMode: "linear",
      addressModeU: "clamp-to-edge",
      addressModeV: "clamp-to-edge",
    }),
  });
}

interface OpeningFringeQuad {
  readonly ax: number;
  readonly ay: number;
  readonly bx: number;
  readonly by: number;
  readonly ix: number;
  readonly iy: number;
  readonly jx: number;
  readonly jy: number;
}

function normalizeOpeningOutline(opening: ShapeOpening): ShapeOpening {
  if (opening.shape === "rectangle") {
    const r = Math.min(
      opening.corner ?? 0,
      opening.width / 2,
      opening.height / 2,
    );
    if (r <= 0.5) return opening;
    const { x, y, width: w, height: h } = opening;
    const corners: readonly (readonly [number, number, number, number])[] = [
      [x + w - r, y + r, -Math.PI / 2, 0],
      [x + w - r, y + h - r, 0, Math.PI / 2],
      [x + r, y + h - r, Math.PI / 2, Math.PI],
      [x + r, y + r, Math.PI, (3 * Math.PI) / 2],
    ];
    const points: { readonly x: number; readonly y: number }[] = [];
    for (const [cx, cy, a0, a1] of corners) {
      for (let i = 0; i <= openingArcSteps; i++) {
        const t = a0 + (i / openingArcSteps) * (a1 - a0);
        const px = cx + Math.cos(t) * r;
        const py = cy + Math.sin(t) * r;
        const prev = points.at(-1);
        if (!prev || Math.hypot(px - prev.x, py - prev.y) > 1e-4) {
          points.push({ x: px, y: py });
        }
      }
    }
    while (
      points.length > 2 &&
      Math.hypot(
        points[0]!.x - points.at(-1)!.x,
        points[0]!.y - points.at(-1)!.y,
      ) <= 1e-4
    ) {
      points.pop();
    }
    return { shape: "polygon", points };
  }
  const cleaned: { readonly x: number; readonly y: number }[] = [];
  for (const pt of opening.points) {
    const prev = cleaned.at(-1);
    if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) > 1e-4) {
      cleaned.push(pt);
    }
  }
  while (
    cleaned.length > 2 &&
    Math.hypot(
      cleaned[0]!.x - cleaned.at(-1)!.x,
      cleaned[0]!.y - cleaned.at(-1)!.y,
    ) <= 1e-4
  ) {
    cleaned.pop();
  }
  return { shape: "polygon", points: cleaned };
}

function collectSlantedOpeningQuads(
  opening: ShapeOpening,
  out: OpeningFringeQuad[],
): void {
  const normalized = normalizeOpeningOutline(opening);
  if (normalized.shape !== "polygon") return;
  const pts = normalized.points;
  const n = pts.length;
  if (n < 3) return;

  // Compute one shared inward miter vertex per outline corner so the sheet cut and
  // every neighboring fringe quad meet on identical shared vertices (no gaps, no overlap).
  const inner: { readonly x: number; readonly y: number }[] = [];
  for (let i = 0; i < n; i++) {
    const prev = pts[(i - 1 + n) % n]!;
    const curr = pts[i]!;
    const next = pts[(i + 1) % n]!;
    const dx1 = curr.x - prev.x;
    const dy1 = curr.y - prev.y;
    const len1 = Math.hypot(dx1, dy1);
    const dx2 = next.x - curr.x;
    const dy2 = next.y - curr.y;
    const len2 = Math.hypot(dx2, dy2);
    if (len1 <= 1e-4 || len2 <= 1e-4) {
      inner.push(curr);
      continue;
    }
    // Both CW openings and CCW inner islands place the hole on the right side of each edge
    // in screen coordinates (y-down), so (-dy/len, dx/len) always points into the opening.
    const nx1 = -dy1 / len1;
    const ny1 = dx1 / len1;
    const nx2 = -dy2 / len2;
    const ny2 = dx2 / len2;
    const bx = nx1 + nx2;
    const by = ny1 + ny2;
    const denom = 1 + nx1 * nx2 + ny1 * ny2;
    const scale =
      denom > 0.25 ? openingFringeWidth / denom : openingFringeWidth / 0.25;
    const mx = bx * scale;
    const my = by * scale;
    const mLen = Math.hypot(mx, my);
    const cap = Math.min(2 * openingFringeWidth, Math.min(len1, len2) * 0.45);
    const k = mLen > cap && mLen > 1e-6 ? cap / mLen : 1;
    inner.push({ x: curr.x + mx * k, y: curr.y + my * k });
  }

  for (let i = 0; i < n; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % n]!;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    // Skip axis-aligned segments so straight borders stay pixel-crisp.
    if (Math.abs(dx) <= 0.05 || Math.abs(dy) <= 0.05) continue;
    const ia = inner[i]!;
    const ib = inner[(i + 1) % n]!;
    out.push({
      ax: a.x,
      ay: a.y,
      bx: b.x,
      by: b.y,
      ix: ia.x,
      iy: ia.y,
      jx: ib.x,
      jy: ib.y,
    });
  }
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
