import {
  roundedRectPerimeter,
  type Box,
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
  readonly #lightMeshes: Mesh[] = [];
  readonly #lightStripKeys: string[] = [];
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
  #hasAddGraphics = false;
  #destroyed = false;

  constructor(drawSimple: (graphics: Graphics, shape: Shape) => void) {
    this.#drawSimple = drawSimple;
    this.container.addChild(this.#sheet);
    this.container.once("destroyed", () => this.destroy());
  }

  draw(shapes: readonly Shape[]): void {
    if (this.#destroyed) return;
    if (this.#hasAddGraphics) {
      this.#addGraphics.clear();
      this.#hasAddGraphics = false;
    }
    let spriteIndex = 0;
    let dynamicIndex = 0;
    let lightIndex = 0;
    let sheenIndex = 0;
    let hasAddGraphics = false;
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
    const normalDashShapes: Extract<Shape, { shape: "rectangle" }>[] = [];
    const addDashShapes: Extract<Shape, { shape: "rectangle" }>[] = [];
    const cornerShapes: Extract<Shape, { shape: "corners" }>[] = [];
    const flushDashes = (
      graphics: Graphics,
      list: Extract<Shape, { shape: "rectangle" }>[],
    ) => {
      if (list.length === 0) return;
      drawBatchedDashedRects(graphics, list);
      list.length = 0;
    };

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
      if (isSimpleShape(shape) && dynamicRuns.length === 0) {
        simpleShapes.push(shape);
        continue;
      }
      if (shape.shape === "stamp") {
        flushDynamic();
        usedStampKeys.add(shape.key);
        const sIdx = spriteIndex++;
        const sprite = this.#acquireSprite(sIdx);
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
        if (sprite.parent !== this.container) {
          this.container.addChild(sprite);
        }
        continue;
      }
      if (
        shape.shape === "corners" &&
        typeof shape.line === "string" &&
        !shape.shadow &&
        !shape.clip
      ) {
        cornerShapes.push(shape);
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
        continue;
      }
      if (
        shape.shape === "rectangle" &&
        shape.dash &&
        typeof shape.line === "string"
      ) {
        if (shape.blend === "add") {
          addDashShapes.push(shape);
          hasAddGraphics = true;
        } else {
          normalDashShapes.push(shape);
        }
        continue;
      }
      if (
        shape.blend === "add" &&
        shape.shape === "polygon" &&
        typeof shape.fill === "string" &&
        !shape.clip
      ) {
        this.#addGraphics.poly(
          shape.points.map(([px, py]) => ({ x: px, y: py })),
        );
        this.#addGraphics.fill({
          color: shape.fill,
          alpha: shape.opacity ?? 1,
        });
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
    const nextSheetKey = computeSheetKey(
      simpleShapes,
      cornerShapes,
      normalDashShapes,
    );
    if (nextSheetKey !== this.#sheetKey) {
      this.#sheetKey = nextSheetKey;
      this.#sheet.clear();
      for (const s of simpleShapes) this.#drawSimple(this.#sheet, s);
      drawBatchedCorners(this.#sheet, cornerShapes);
      flushDashes(this.#sheet, normalDashShapes);
    }
    flushDashes(this.#addGraphics, addDashShapes);
    this.#hasAddGraphics = hasAddGraphics;
    if (hasAddGraphics && this.#addGraphics.parent !== this.container) {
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
    for (const s of this.#sprites) {
      s.mask = null;
    }
    for (const texture of this.#stamps.values()) {
      texture.destroy(true);
    }
    this.#stamps.clear();
    for (const texture of this.#lightTextures.values()) {
      texture.destroy(true);
    }
    this.#lightTextures.clear();
    this.#lightStripBases.clear();
    this.#sheenTexture?.destroy(true);
    this.#sheenTexture = undefined;
    for (const sprite of this.#dynamicSprites) {
      sprite.texture.destroy(true);
    }
    this.#spriteMasks.length = 0;
    this.#spriteMaskKeys.length = 0;
    this.#dynamicSprites.length = 0;
    this.#dynamicCanvases.length = 0;
    this.#lightMeshes.length = 0;
    this.#lightStripKeys.length = 0;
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
        drawCanvasShape(ctx, child);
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
      base = buildLightStripBase(w, h, r, halfStrip);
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

    const n = 72;
    const span = Math.min(n, Math.ceil(lengthRatio * n) + 1);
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
      this.#lightStripKeys[index] = stripKey;
      this.container.addChild(mesh);
    } else if (mesh.texture !== texture) {
      mesh.texture = texture;
    }

    const uStart = (((-(shape.dashOffset ?? 0) % per) + per) % per) / per;
    const sample0 = Math.floor(uStart * n);
    const pos = mesh.geometry.positions;
    const uvs = mesh.geometry.uvs;
    for (let k = 0; k <= span; k++) {
      const ringIdx = (sample0 + k) % n;
      const pIdx = k * 4;
      pos[pIdx] = base.innerX[ringIdx]!;
      pos[pIdx + 1] = base.innerY[ringIdx]!;
      pos[pIdx + 2] = base.outerX[ringIdx]!;
      pos[pIdx + 3] = base.outerY[ringIdx]!;
      const u = ((sample0 + k) / n - uStart) / lengthRatio;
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

    let mesh = this.#sheenMeshes[index];
    if (!mesh) {
      const geo = new MeshGeometry({
        positions: new Float32Array([x, y, x + w, y, x + w, y + h, x, y + h]),
        uvs: new Float32Array([
          uAt(x, y),
          0.5,
          uAt(x + w, y),
          0.5,
          uAt(x + w, y + h),
          0.5,
          uAt(x, y + h),
          0.5,
        ]),
        indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      });
      mesh = new Mesh({ geometry: geo, texture: this.#sheenTexture });
      mesh.blendMode = "normal";
      this.#sheenMeshes[index] = mesh;
      this.container.addChild(mesh);
    } else {
      const pos = mesh.geometry.positions;
      pos[0] = x;
      pos[1] = y;
      pos[2] = x + w;
      pos[3] = y;
      pos[4] = x + w;
      pos[5] = y + h;
      pos[6] = x;
      pos[7] = y + h;
      mesh.geometry.getBuffer("aPosition").update();
      const uvs = mesh.geometry.uvs;
      uvs[0] = uAt(x, y);
      uvs[1] = 0.5;
      uvs[2] = uAt(x + w, y);
      uvs[3] = 0.5;
      uvs[4] = uAt(x + w, y + h);
      uvs[5] = 0.5;
      uvs[6] = uAt(x, y + h);
      uvs[7] = 0.5;
      mesh.geometry.getBuffer("aUV").update();
    }
    mesh.alpha = shape.opacity ?? 1;
    mesh.visible = true;
    if (mesh.parent !== this.container) {
      this.container.addChild(mesh);
    }
  }

  #renderDynamicRun(
    index: number,
    shapes: readonly Shape[],
    blend: "normal" | "add",
  ): Sprite | undefined {
    const bounds = measureShapes(shapes);
    if (!bounds || bounds.width <= 0 || bounds.height <= 0) return undefined;

    const width = Math.max(1, Math.ceil(bounds.width));
    const height = Math.max(1, Math.ceil(bounds.height));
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
    sprite.scale.set(1, 1);
    sprite.alpha = 1;
    sprite.blendMode = blend;
    sprite.visible = true;
    return sprite;
  }
}

/**
 * Traces dashed rounded-rect segments directly into Pixi Graphics on the GPU,
 * grouping strokes by style so all boxes' running lights build in 1-2 meshes.
 */
function drawBatchedDashedRects(
  graphics: Graphics,
  shapes: readonly Extract<Shape, { shape: "rectangle" }>[],
): void {
  const steps = 6;
  const first = shapes[0];
  if (!first) return;

  // Fast path: check if all shapes share style (true for all 15 lights in a held line).
  const firstColor = typeof first.line === "string" ? first.line : "#ffffff";
  const firstW = first.lineWidth ?? 1;
  const firstA = first.opacity ?? 1;
  const firstCap = first.lineCap ?? "round";
  const firstShadow = first.shadow;
  let uniform = true;
  for (let i = 1; i < shapes.length; i++) {
    const s = shapes[i]!;
    if (
      (typeof s.line === "string" ? s.line : "#ffffff") !== firstColor ||
      (s.lineWidth ?? 1) !== firstW ||
      (s.opacity ?? 1) !== firstA ||
      (s.lineCap ?? "round") !== firstCap ||
      (s.shadow !== undefined) !== (firstShadow !== undefined) ||
      (s.shadow &&
        firstShadow &&
        (s.shadow.color !== firstShadow.color ||
          s.shadow.blur !== firstShadow.blur ||
          (s.shadow.opacity ?? s.opacity ?? 1) !==
            (firstShadow.opacity ?? firstA)))
    ) {
      uniform = false;
      break;
    }
  }

  if (uniform) {
    if (firstShadow) {
      for (const s of shapes) traceDashRect(graphics, s, steps);
      graphics.stroke({
        color: firstShadow.color,
        width: firstW + firstShadow.blur * 1.35,
        alpha: (firstShadow.opacity ?? firstA) * 0.09,
        cap: firstCap,
        join: "round",
      });
    }
    for (const s of shapes) traceDashRect(graphics, s, steps);
    graphics.stroke({
      color: firstColor,
      width: firstW,
      alpha: firstA,
      cap: firstCap,
      join: "round",
    });
    return;
  }

  const groups = new Map<
    string,
    {
      color: string;
      width: number;
      alpha: number;
      cap: "butt" | "round" | "square";
      items: Extract<Shape, { shape: "rectangle" }>[];
      shadowColor?: string;
      shadowWidth?: number;
      shadowAlpha?: number;
    }
  >();
  for (const s of shapes) {
    const color = typeof s.line === "string" ? s.line : "#ffffff";
    const width = s.lineWidth ?? 1;
    const alpha = s.opacity ?? 1;
    const cap = s.lineCap ?? "round";
    const key = `${color}:${width.toFixed(1)}:${alpha.toFixed(2)}:${cap}:${s.shadow ? s.shadow.color : ""}`;
    let g = groups.get(key);
    if (!g) {
      g = {
        color,
        width,
        alpha,
        cap,
        items: [],
        ...(s.shadow
          ? {
              shadowColor: s.shadow.color,
              shadowWidth: width + s.shadow.blur * 1.35,
              shadowAlpha: (s.shadow.opacity ?? alpha) * 0.09,
            }
          : {}),
      };
      groups.set(key, g);
    }
    g.items.push(s);
  }
  for (const g of groups.values()) {
    if (g.shadowColor !== undefined) {
      for (const s of g.items) traceDashRect(graphics, s, steps);
      graphics.stroke({
        color: g.shadowColor,
        width: g.shadowWidth!,
        alpha: g.shadowAlpha!,
        cap: g.cap,
        join: "round",
      });
    }
    for (const s of g.items) traceDashRect(graphics, s, steps);
    graphics.stroke({
      color: g.color,
      width: g.width,
      alpha: g.alpha,
      cap: g.cap,
      join: "round",
    });
  }
}

function drawBatchedCorners(
  graphics: Graphics,
  shapes: readonly Extract<Shape, { shape: "corners" }>[],
): void {
  if (shapes.length === 0) return;
  const groups = new Map<
    string,
    {
      color: string;
      width: number;
      alpha: number;
      cap: "butt" | "round" | "square";
      join: "miter" | "round" | "bevel";
      items: Extract<Shape, { shape: "corners" }>[];
    }
  >();
  for (const s of shapes) {
    const color = typeof s.line === "string" ? s.line : "#ffffff";
    const width = s.lineWidth ?? 1;
    const alpha = s.opacity ?? 1;
    const cap = s.lineCap ?? "round";
    const join = s.lineJoin ?? "round";
    const key = `${color}:${width.toFixed(1)}:${alpha.toFixed(2)}:${cap}:${join}`;
    let g = groups.get(key);
    if (!g) {
      g = { color, width, alpha, cap, join, items: [] };
      groups.set(key, g);
    }
    g.items.push(s);
  }
  for (const g of groups.values()) {
    for (const s of g.items) {
      traceCornersPath(graphics, s.x, s.y, s.width, s.height, s.corner, s.arm);
    }
    graphics.stroke({
      color: g.color,
      width: g.width,
      alpha: g.alpha,
      cap: g.cap,
      join: g.join,
    });
  }
}

function traceDashRect(
  graphics: Graphics,
  shape: Extract<Shape, { shape: "rectangle" }>,
  steps: number,
): void {
  const { x, y, width: w, height: h, corner = 0, dash, dashOffset = 0 } = shape;
  const onLen = dash?.[0] ?? 0;
  if (onLen <= 0 || w <= 0 || h <= 0) return;
  const r = Math.min(corner, w / 2, h / 2);
  const per = roundedRectPerimeter(w, h, r);
  if (per <= 0) return;
  const start = ((-dashOffset % per) + per) % per;
  const stepLen = Math.min(onLen, per) / steps;
  const sw = Math.max(0, w - 2 * r);
  const sh = Math.max(0, h - 2 * r);
  const arc = (Math.PI / 2) * r;
  for (let i = 0; i <= steps; i++) {
    let d = (start + i * stepLen) % per;
    let px = x;
    let py = y;
    if (d < sw) {
      px = x + r + d;
      py = y;
    } else if ((d -= sw) < arc) {
      const a = -Math.PI / 2 + (d / arc) * (Math.PI / 2);
      px = x + w - r + Math.cos(a) * r;
      py = y + r + Math.sin(a) * r;
    } else if ((d -= arc) < sh) {
      px = x + w;
      py = y + r + d;
    } else if ((d -= sh) < arc) {
      const a = (d / arc) * (Math.PI / 2);
      px = x + w - r + Math.cos(a) * r;
      py = y + h - r + Math.sin(a) * r;
    } else if ((d -= arc) < sw) {
      px = x + w - r - d;
      py = y + h;
    } else if ((d -= sw) < arc) {
      const a = Math.PI / 2 + (d / arc) * (Math.PI / 2);
      px = x + r + Math.cos(a) * r;
      py = y + h - r + Math.sin(a) * r;
    } else if ((d -= arc) < sh) {
      px = x;
      py = y + h - r - d;
    } else {
      d -= sh;
      const a = Math.PI + (arc > 0 ? (d / arc) * (Math.PI / 2) : 0);
      px = x + r + Math.cos(a) * r;
      py = y + r + Math.sin(a) * r;
    }
    if (i === 0) graphics.moveTo(px, py);
    else graphics.lineTo(px, py);
  }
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

function traceCornersPath(
  graphics: Graphics,
  x: number,
  y: number,
  w: number,
  h: number,
  corner: number,
  arm: number,
): void {
  const r = Math.min(corner, w / 2, h / 2);
  const L = Math.max(r + 0.5, arm);
  graphics.moveTo(x, y + L);
  graphics.lineTo(x, y + r);
  graphics.quadraticCurveTo(x, y, x + r, y);
  graphics.lineTo(x + L, y);

  graphics.moveTo(x + w - L, y);
  graphics.lineTo(x + w - r, y);
  graphics.quadraticCurveTo(x + w, y, x + w, y + r);
  graphics.lineTo(x + w, y + L);

  graphics.moveTo(x + w, y + h - L);
  graphics.lineTo(x + w, y + h - r);
  graphics.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  graphics.lineTo(x + w - L, y + h);

  graphics.moveTo(x + L, y + h);
  graphics.lineTo(x + r, y + h);
  graphics.quadraticCurveTo(x, y + h, x, y + h - r);
  graphics.lineTo(x, y + h - L);
}

function computeSheetKey(
  simple: readonly Shape[],
  corners: readonly Extract<Shape, { shape: "corners" }>[],
  dashes: readonly Extract<Shape, { shape: "rectangle" }>[],
): string {
  if (simple.length === 0 && corners.length === 0 && dashes.length === 0) {
    return "";
  }
  let key = `${simple.length}|${corners.length}|${dashes.length}`;
  for (const s of simple) {
    if (s.shape === "rectangle") {
      key += `;R:${s.x.toFixed(1)},${s.y.toFixed(1)},${s.width.toFixed(1)},${s.height.toFixed(1)},${(s.corner ?? 0).toFixed(1)},${String(s.fill ?? "")},${String(s.line ?? "")},${(s.lineWidth ?? 0).toFixed(2)},${(s.opacity ?? 1).toFixed(4)}`;
      if (s.holes) {
        for (const hole of s.holes) {
          key += `,H:${hole.x.toFixed(1)},${hole.y.toFixed(1)},${hole.width.toFixed(1)},${hole.height.toFixed(1)},${(hole.corner ?? 0).toFixed(1)}`;
        }
      }
    } else if (s.shape === "ellipse") {
      key += `;E:${s.x.toFixed(1)},${s.y.toFixed(1)},${s.width.toFixed(1)},${s.height.toFixed(1)},${String(s.fill ?? "")},${(s.opacity ?? 1).toFixed(4)}`;
    } else if (s.shape === "polygon") {
      key += `;P:${s.points.length},${String(s.fill ?? "")},${(s.opacity ?? 1).toFixed(4)}`;
    }
  }
  for (const c of corners) {
    key += `;C:${c.x.toFixed(1)},${c.y.toFixed(1)},${c.width.toFixed(1)},${c.height.toFixed(1)},${c.arm.toFixed(2)},${String(c.line ?? "")},${(c.opacity ?? 1).toFixed(4)}`;
  }
  for (const d of dashes) {
    key += `;D:${d.x.toFixed(1)},${d.y.toFixed(1)},${d.width.toFixed(1)},${d.height.toFixed(1)},${(d.dash?.[0] ?? 0).toFixed(2)},${(d.dashOffset ?? 0).toFixed(2)},${String(d.line ?? "")},${(d.opacity ?? 1).toFixed(4)}`;
  }
  return key;
}

function buildLightStripBase(
  w: number,
  h: number,
  r: number,
  halfStrip: number,
): {
  readonly innerX: Float32Array;
  readonly innerY: Float32Array;
  readonly outerX: Float32Array;
  readonly outerY: Float32Array;
} {
  const n = 72;
  const per = roundedRectPerimeter(w, h, r);
  const innerX = new Float32Array(n);
  const innerY = new Float32Array(n);
  const outerX = new Float32Array(n);
  const outerY = new Float32Array(n);
  const sw = Math.max(0, w - 2 * r);
  const sh = Math.max(0, h - 2 * r);
  const arc = (Math.PI / 2) * r;
  const hw = w / 2;
  const hh = h / 2;

  for (let i = 0; i < n; i++) {
    let d = ((i / n) * per) % per;
    let px = 0;
    let py = 0;
    let nx = 0;
    let ny = -1;
    if (d < sw) {
      px = -hw + r + d;
      py = -hh;
      nx = 0;
      ny = -1;
    } else if ((d -= sw) < arc) {
      const a = -Math.PI / 2 + (d / arc) * (Math.PI / 2);
      nx = Math.cos(a);
      ny = Math.sin(a);
      px = hw - r + nx * r;
      py = -hh + r + ny * r;
    } else if ((d -= arc) < sh) {
      px = hw;
      py = -hh + r + d;
      nx = 1;
      ny = 0;
    } else if ((d -= sh) < arc) {
      const a = (d / arc) * (Math.PI / 2);
      nx = Math.cos(a);
      ny = Math.sin(a);
      px = hw - r + nx * r;
      py = hh - r + ny * r;
    } else if ((d -= arc) < sw) {
      px = hw - r - d;
      py = hh;
      nx = 0;
      ny = 1;
    } else if ((d -= sw) < arc) {
      const a = Math.PI / 2 + (d / arc) * (Math.PI / 2);
      nx = Math.cos(a);
      ny = Math.sin(a);
      px = -hw + r + nx * r;
      py = hh - r + ny * r;
    } else if ((d -= arc) < sh) {
      px = -hw;
      py = hh - r - d;
      nx = -1;
      ny = 0;
    } else {
      d -= sh;
      const a = Math.PI + (arc > 0 ? (d / arc) * (Math.PI / 2) : 0);
      nx = Math.cos(a);
      ny = Math.sin(a);
      px = -hw + r + nx * r;
      py = -hh + r + ny * r;
    }
    innerX[i] = px - nx * halfStrip;
    innerY[i] = py - ny * halfStrip;
    outerX[i] = px + nx * halfStrip;
    outerY[i] = py + ny * halfStrip;
  }

  return { innerX, innerY, outerX, outerY };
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
  const sigma = Math.max(0.5, blur * 0.45);
  const coreHalf = coreW * 0.5;
  const edgeU = 0.14;
  const smoothstep01 = (t: number) => {
    const c = Math.max(0, Math.min(1, t));
    return c * c * (3 - 2 * c);
  };

  for (let y = 0; y < height; y++) {
    const v = (y + 0.5) / height;
    const distPx = Math.abs(v - 0.5) * 2 * halfStrip;
    const haloBase =
      shadowOpacity * Math.exp(-(distPx * distPx) / (2 * sigma * sigma));
    const coreBase = smoothstep01((coreHalf + 0.65 - distPx) / 1.3);
    for (let x = 0; x < width; x++) {
      const u = x / (width - 1);
      const endTaper =
        smoothstep01(u / edgeU) * smoothstep01((1 - u) / edgeU);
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
