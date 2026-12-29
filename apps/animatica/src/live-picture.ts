import {
  motionPictureIds,
  sceneArtworkPictureIds,
} from "@slotbench/animatica-document";
import {
  clipEnd,
  resolvePlace,
  scenePictures,
  targetKey,
  type Clip,
  type MotionDocument,
  type Place,
  type ReelPosition,
  type Rig,
  type RigTarget,
} from "@slotbench/motion";
import {
  playMotion,
  type MotionPlayer,
  type MotionScene,
  type RigLayer,
} from "@slotbench/motion/pixi";
import {
  coveragePicture,
  drawScene,
  lightEffectPixels,
  lightEffectSource,
  symbolImage,
  transformPoint,
  type BuiltScene,
  type Clip as SceneClip,
  type Sprite as SceneSprite,
} from "@slotbench/scene";
import {
  Application,
  BufferImageSource,
  Container,
  Graphics,
  ImageSource,
  Matrix,
  Sprite,
  Texture,
} from "pixi.js";
import { sceneForDrawing } from "./scene-model.ts";

export type LayoutName = "landscape" | "portrait";

export interface PictureLoadError {
  readonly pictureId: string;
  readonly label: string;
}

export interface LivePictureStatus {
  readonly pictureErrors: readonly PictureLoadError[];
  readonly canPlay: boolean;
  readonly drawError: string | null;
}

export interface LivePictureOptions {
  readonly container: HTMLElement;
  readonly scene: BuiltScene;
  readonly motion: MotionDocument | undefined;
  readonly playableClipIds: ReadonlySet<string>;
  readonly playableIdleClipIds: ReadonlySet<string>;
  readonly pictureLabels: ReadonlyMap<string, string>;
  readonly layout: LayoutName;
  readonly look?: string | undefined;
  readonly playing: boolean;
  readonly loadPicture: (pictureId: string) => Promise<Uint8Array>;
  readonly onStatus?: (status: LivePictureStatus) => void;
  readonly preserveDrawingBuffer?: boolean;
}

export interface LivePictureStats {
  readonly drawCount: number;
  readonly clockMs: number;
  readonly playing: boolean;
  readonly activeInstances: number;
  readonly frameIntervalsMs: readonly number[];
  readonly drawDurationsMs: readonly number[];
}

let activeLivePictureInstances = 0;

export interface LivePictureController {
  setPlaying(playing: boolean): void;
  setLayout(layout: LayoutName): void;
  update(
    motion: MotionDocument | undefined,
    playableClipIds: ReadonlySet<string>,
    playableIdleClipIds: ReadonlySet<string>,
  ): void;
  seek(timeMs: number): void;
  resize(): void;
  getStats(): LivePictureStats;
  resetStats(): void;
  getCanvas(): HTMLCanvasElement;
  destroy(): void;
}

interface ElementSlot {
  readonly parent: Container;
  readonly rest: Container;
  readonly front: Container;
  readonly layers: RigLayer[];
}

interface IdleScheduleEntry {
  readonly clip: Clip;
  readonly duration: number;
  readonly target?: {
    readonly kind: "element" | "symbol";
    readonly id: string;
  };
  readonly position?: ReelPosition;
  nextStartMs: number;
  activeId: number | undefined;
}

const IDENTITY_MATRIX = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 } as const;

function toPixiMatrix(m: {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  readonly tx: number;
  readonly ty: number;
}): Matrix {
  return new Matrix(m.a, m.b, m.c, m.d, m.tx, m.ty);
}

function activeLayoutSize(scene: BuiltScene, layout: LayoutName) {
  return layout === "portrait" && scene.layouts.portrait
    ? scene.layouts.portrait.size
    : scene.layouts.landscape.size;
}

function collectRequiredPictureIds(
  scene: BuiltScene,
  motion: MotionDocument | undefined,
): Set<string> {
  const ids = sceneArtworkPictureIds(scene);
  for (const id of scene.animation?.pictures ?? []) ids.add(id);
  for (const id of motionPictureIds(motion)) ids.add(id);
  return ids;
}

async function decodeBitmapTexture(
  bytes: Uint8Array,
  smooth: boolean,
  expectedSize?: { readonly width: number; readonly height: number },
): Promise<{ readonly texture: Texture; readonly bitmap: ImageBitmap }> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const bitmap = await createImageBitmap(
    new Blob([copy], { type: "image/png" }),
    {
      premultiplyAlpha: "premultiply",
      colorSpaceConversion: "none",
    },
  );
  if (
    expectedSize &&
    (bitmap.width !== expectedSize.width ||
      bitmap.height !== expectedSize.height)
  ) {
    const actualW = bitmap.width;
    const actualH = bitmap.height;
    bitmap.close();
    throw new Error(
      `Picture size mismatch (${actualW.toString()}x${actualH.toString()}, expected ${expectedSize.width.toString()}x${expectedSize.height.toString()}).`,
    );
  }
  const texture = new Texture({
    source: new ImageSource({
      resource: bitmap,
      alphaMode: "premultiplied-alpha",
      autoGenerateMipmaps: smooth,
      scaleMode: smooth ? "linear" : "nearest",
    }),
  });
  return { texture, bitmap };
}

async function decodeRawRgba(bytes: Uint8Array): Promise<{
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
}> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const bitmap = await createImageBitmap(
    new Blob([copy], { type: "image/png" }),
    {
      premultiplyAlpha: "none",
      colorSpaceConversion: "none",
    },
  );
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("2D canvas context is unavailable.");
    context.drawImage(bitmap, 0, 0);
    const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
    return {
      width: bitmap.width,
      height: bitmap.height,
      rgba: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
    };
  } finally {
    bitmap.close();
  }
}

async function buildMaskTexture(
  clip: SceneClip,
  bytes: Uint8Array,
): Promise<Texture> {
  const { width, height, rgba } = await decodeRawRgba(bytes);
  if (width !== clip.size.width || height !== clip.size.height) {
    throw new Error(
      `Reel mask "${clip.imageId ?? ""}" size mismatch (${width.toString()}x${height.toString()}).`,
    );
  }
  const coverage = coveragePicture(
    { ...clip, transform: IDENTITY_MATRIX },
    clip.size,
    new Map([[clip.imageId ?? "", rgba]]),
  );
  return new Texture({
    source: new BufferImageSource({
      width: clip.size.width,
      height: clip.size.height,
      resource: coverage,
      format: "rgba8unorm",
      scaleMode: "nearest",
    }),
  });
}

/**
 * Creates a live PixiJS scene canvas driven by `@slotbench/motion/pixi` and `@slotbench/scene`.
 * Single `requestAnimationFrame` clock, zero Pixi ticker, full cleanup on destroy.
 */
export async function createLivePicture(
  options: LivePictureOptions,
): Promise<LivePictureController> {
  const { container, scene, loadPicture, pictureLabels, onStatus } = options;
  let currentLayout: LayoutName =
    options.layout === "portrait" && scene.layouts.portrait
      ? "portrait"
      : "landscape";
  const currentLook = options.look;
  let currentMotion = options.motion;
  let currentPlayableClipIds = new Set(options.playableClipIds);
  let currentPlayableIdleIds = new Set(options.playableIdleClipIds);
  let playing = options.playing;
  let destroyed = false;
  let contextLost = false;

  const expectedVariantSize = new Map(
    scene.variants.map((v) => [v.id, v.crop.output] as const),
  );
  const pictureErrors = new Map<string, PictureLoadError>();
  const recordPictureError = (pictureId: string) => {
    if (pictureErrors.has(pictureId)) return;
    const label =
      pictureId === scene.grid.maskId
        ? "Reel mask"
        : (pictureLabels.get(pictureId) ?? pictureId);
    pictureErrors.set(pictureId, { pictureId, label });
  };

  // Determine smoothness from `drawScene`.
  const drawableScene = sceneForDrawing(scene);
  const initialDrawn = drawScene(drawableScene, 0, {
    layout: currentLayout,
    ...(currentLook !== undefined ? { look: currentLook } : {}),
  });
  const smooth = initialDrawn.smooth;

  // Track owned GPU/bitmap resources so destroy() releases every single one.
  const textures = new Map<string, Texture>();
  const bitmaps: ImageBitmap[] = [];
  const rawBytesCache = new Map<string, Uint8Array>();
  const rawRgbaCache = new Map<string, Uint8Array>();
  const maskTextures = new Map<string, Texture>();
  const generatedTextures = new Map<string, Texture>();

  const releaseAllTextures = () => {
    for (const tex of textures.values()) tex.destroy(true);
    textures.clear();
    for (const tex of maskTextures.values()) tex.destroy(true);
    maskTextures.clear();
    for (const tex of generatedTextures.values()) tex.destroy(true);
    generatedTextures.clear();
    for (const bmp of bitmaps.splice(0)) bmp.close();
    rawBytesCache.clear();
    rawRgbaCache.clear();
  };

  // Load every referenced picture once; one bad picture costs only itself and is recorded.
  const ensurePicturesLoaded = async (motion: MotionDocument | undefined) => {
    const ids = collectRequiredPictureIds(scene, motion);
    const missing = [...ids].filter(
      (id) => !textures.has(id) && !pictureErrors.has(id),
    );
    await Promise.all(
      missing.map(async (id) => {
        try {
          const bytes = await loadPicture(id);
          rawBytesCache.set(id, bytes);
          if (id === scene.grid.maskId) {
            // The reel mask is decoded and size-checked by buildMaskTexture below.
            return;
          }
          const { texture, bitmap } = await decodeBitmapTexture(
            bytes,
            smooth,
            expectedVariantSize.get(id),
          );
          textures.set(id, texture);
          bitmaps.push(bitmap);
        } catch {
          recordPictureError(id);
        }
      }),
    );

    if (
      scene.grid.maskId &&
      !maskTextures.has(scene.grid.maskId) &&
      !pictureErrors.has(scene.grid.maskId)
    ) {
      const maskId = scene.grid.maskId;
      const maskBytes = rawBytesCache.get(maskId);
      if (!maskBytes) {
        recordPictureError(maskId);
      } else {
        try {
          const clip: SceneClip = {
            transform: IDENTITY_MATRIX,
            size: scene.layouts.landscape.size,
            imageId: maskId,
          };
          const maskTex = await buildMaskTexture(clip, maskBytes);
          maskTextures.set(maskId, maskTex);
        } catch {
          recordPictureError(maskId);
        }
      }
    }
  };

  const ensureLightSourcesDecoded = async (sprites: readonly SceneSprite[]) => {
    for (const sprite of sprites) {
      if (sprite.kind !== "lightEffect") continue;
      const srcId = lightEffectSource(sprite);
      if (srcId && !rawRgbaCache.has(srcId) && !pictureErrors.has(srcId)) {
        const bytes = rawBytesCache.get(srcId);
        if (bytes) {
          try {
            const decoded = await decodeRawRgba(bytes);
            rawRgbaCache.set(srcId, decoded.rgba);
          } catch {
            recordPictureError(srcId);
          }
        }
      }
      if (!generatedTextures.has(sprite.imageId)) {
        try {
          const pixels = lightEffectPixels(sprite, rawRgbaCache);
          if (pixels) {
            const tex = new Texture({
              source: new BufferImageSource({
                width: sprite.size.width,
                height: sprite.size.height,
                resource: pixels,
                format: "rgba8unorm",
                scaleMode: smooth ? "linear" : "nearest",
              }),
            });
            generatedTextures.set(sprite.imageId, tex);
          }
        } catch {
          if (srcId) recordPictureError(srcId);
        }
      }
    }
  };

  const provisionalTexture = (symbolId: string): Texture | undefined => {
    const key = `:provisional:${symbolId}`;
    const cached = generatedTextures.get(key);
    if (cached) return cached;
    try {
      const { width, height, rgba } = symbolImage(symbolId);
      const tex = new Texture({
        source: new BufferImageSource({
          width,
          height,
          resource: rgba,
          format: "rgba8unorm",
          alphaMode: "no-premultiply-alpha",
          scaleMode: smooth ? "linear" : "nearest",
        }),
      });
      generatedTextures.set(key, tex);
      return tex;
    } catch {
      return undefined;
    }
  };

  await ensurePicturesLoaded(currentMotion);

  const sceneSize0 = activeLayoutSize(scene, currentLayout);
  const initialRect = container.getBoundingClientRect();
  const initWidth = Math.max(
    1,
    Math.round(initialRect.width) || sceneSize0.width,
  );
  const initHeight = Math.max(
    1,
    Math.round(initialRect.height) || sceneSize0.height,
  );
  const currentDpr = () => Math.min(window.devicePixelRatio || 1, 2);

  const app = new Application();
  try {
    await app.init({
      width: initWidth,
      height: initHeight,
      resolution: currentDpr(),
      autoDensity: true,
      autoStart: false,
      preference: "webgl",
      antialias: smooth,
      backgroundAlpha: 0,
      preserveDrawingBuffer: options.preserveDrawingBuffer ?? true,
    });
    if (app.renderer.name !== "webgl") {
      app.destroy(true, { children: true, texture: false });
      throw new Error("WebGL is unavailable in this browser.");
    }
  } catch (error) {
    releaseAllTextures();
    throw error;
  }
  activeLivePictureInstances += 1;

  // Stop Pixi's internal ticker completely so only our single rAF clock draws.
  app.ticker.stop();

  const canvas = app.canvas;
  canvas.style.display = "block";
  canvas.style.width = "100%";
  canvas.style.height = "100%";
  canvas.setAttribute("aria-hidden", "true");
  container.replaceChildren(canvas);

  // Scene graph & player state.
  let sceneRoot: Container | undefined;
  let player: MotionPlayer | undefined;
  let currentMotionScene: MotionScene | undefined;
  let idleSchedule: IdleScheduleEntry[] = [];
  let drawnCells: readonly { column: number; row: number; symbol: string }[] =
    [];
  let clockMs = 0;
  let lastFrameAt: number | undefined;
  let rafId: number | undefined;
  let drawCount = 0;
  const frameIntervalsMs: number[] = [];
  const drawDurationsMs: number[] = [];
  let lastMeasuredFrameAt: number | undefined;

  const propOwnerOfChild = new Map<string, string>();
  const parentGroupOf = new Map<string, string>();
  const elementsById = new Map(scene.hierarchy.elements.map((e) => [e.id, e]));
  for (const el of scene.hierarchy.elements) {
    if (el.kind === "prop") {
      for (const childId of el.children) {
        propOwnerOfChild.set(childId, el.id);
      }
    } else if (el.kind === "group") {
      for (const childId of el.children) {
        parentGroupOf.set(childId, el.id);
      }
    }
  }

  function makePixiSprite(sprite: SceneSprite, texture: Texture): Sprite {
    const display = new Sprite(texture);
    display.setFromMatrix(toPixiMatrix(sprite.transform));
    display.alpha = sprite.opacity;
    display.tint = sprite.tint;
    if (sprite.blend) display.blendMode = sprite.blend;
    return display;
  }

  function buildSceneGraph(layout: LayoutName): MotionScene {
    if (sceneRoot) {
      app.stage.removeChild(sceneRoot);
      sceneRoot.destroy({ children: true, texture: false });
    }
    sceneRoot = new Container();
    app.stage.addChild(sceneRoot);

    const drawn = drawScene(drawableScene, 0, {
      layout,
      ...(currentLook !== undefined ? { look: currentLook } : {}),
    });
    drawnCells = drawn.cells.map((c) => ({
      column: c.column,
      row: c.row,
      symbol: c.symbol,
    }));

    const elementSlots = new Map<string, ElementSlot>();
    const artworkByKey = new Map<string, Container>();
    const frontByElement = new Map<string, Container>();
    const registerFront = (elId: string, front: Container) => {
      frontByElement.set(elId, front);
      let parentId = parentGroupOf.get(elId);
      while (parentId !== undefined) {
        frontByElement.set(parentId, front);
        parentId = parentGroupOf.get(parentId);
      }
    };
    const reelCellSlots = new Map<
      string,
      { parent: Container; rest: Container; layers: RigLayer[] }
    >();
    const screenFront = new Container();

    const sprites = drawn.sprites;
    let index = 0;
    while (index < sprites.length) {
      const sprite = sprites[index];
      if (!sprite) break;

      // Group all consecutive reel shadow + symbol sprites under one masked reels band.
      if (sprite.kind === "symbolShadow" || sprite.kind === "reels") {
        const reelsElId = sprite.elementId;
        const bandGroup = new Container();
        const maskedBand = new Container();
        const clip = sprite.clip;
        if (clip) {
          if (clip.imageId) {
            const maskTex = maskTextures.get(clip.imageId);
            if (maskTex) {
              const maskSprite = new Sprite(maskTex);
              maskSprite.setFromMatrix(toPixiMatrix(clip.transform));
              bandGroup.addChild(maskSprite);
              maskedBand.mask = maskSprite;
            } else {
              // Reel mask could not be read: fall back to clipping to the opening rectangle.
              const { x, y, width, height } = scene.grid.opening;
              const maskGfx = new Graphics()
                .rect(x, y, width, height)
                .fill(0xffffff);
              maskGfx.setFromMatrix(toPixiMatrix(clip.transform));
              bandGroup.addChild(maskGfx);
              maskedBand.mask = maskGfx;
            }
          } else {
            const maskGfx = new Graphics()
              .rect(0, 0, clip.size.width, clip.size.height)
              .fill(0xffffff);
            maskGfx.setFromMatrix(toPixiMatrix(clip.transform));
            bandGroup.addChild(maskGfx);
            maskedBand.mask = maskGfx;
          }
        }
        bandGroup.addChild(maskedBand);
        const frontSlot = new Container();
        bandGroup.addChild(frontSlot);
        registerFront(reelsElId, frontSlot);
        sceneRoot.addChild(bandGroup);

        const cellCenters = drawn.cells.map((cell) => {
          const center = transformPoint(cell.transform, {
            x: cell.size.width / 2,
            y: cell.size.height / 2,
          });
          return { cell, cx: center.x, cy: center.y };
        });

        while (index < sprites.length) {
          const item = sprites[index];
          if (
            !item ||
            (item.kind !== "symbolShadow" && item.kind !== "reels") ||
            item.elementId !== reelsElId
          ) {
            break;
          }
          index += 1;
          const tex =
            item.kind === "reels" && !item.stored
              ? provisionalTexture(item.imageId)
              : textures.get(item.imageId);
          if (!tex) continue;
          const display = makePixiSprite(item, tex);
          if (item.kind === "reels" && !item.extra) {
            // Identify the cell by its (column, row) geometry, never by counting earlier drawn sprites.
            const center = transformPoint(item.transform, {
              x: item.size.width / 2,
              y: item.size.height / 2,
            });
            let matchedCell = cellCenters[0]?.cell;
            let bestDist = Infinity;
            for (const candidate of cellCenters) {
              const dist = Math.hypot(
                center.x - candidate.cx,
                center.y - candidate.cy,
              );
              if (dist < bestDist) {
                bestDist = dist;
                matchedCell = candidate.cell;
              }
            }
            const cellSlot = new Container();
            const cellRest = new Container();
            cellRest.addChild(display);
            cellSlot.addChild(cellRest);
            maskedBand.addChild(cellSlot);
            if (matchedCell) {
              const key = `${matchedCell.column.toString()},${matchedCell.row.toString()}`;
              reelCellSlots.set(key, {
                parent: cellSlot,
                rest: cellRest,
                layers: [
                  {
                    kind: "artwork",
                    transform: item.transform,
                    opacity: item.opacity,
                    tint: item.tint,
                  },
                ],
              });
              artworkByKey.set(`reel:${key}`, cellRest);
            }
          } else {
            maskedBand.addChild(display);
          }
        }
        continue;
      }

      if (sprite.kind === "lightEffect") {
        index += 1;
        const tex = generatedTextures.get(sprite.imageId);
        if (tex) sceneRoot.addChild(makePixiSprite(sprite, tex));
        continue;
      }

      // Check whether this sprite is a plain child of a prop (artwork, plain shadow, plain glow).
      const propId = propOwnerOfChild.get(sprite.elementId);
      const rawEl = elementsById.get(sprite.elementId);
      const isOwnPictureEffect =
        rawEl !== undefined &&
        (rawEl.kind === "shadow" || rawEl.kind === "glow") &&
        "variantId" in rawEl;

      if (propId !== undefined && !isOwnPictureEffect) {
        let slot = elementSlots.get(propId);
        if (!slot) {
          const wrapper = new Container();
          const parent = new Container();
          const rest = new Container();
          const front = new Container();
          parent.addChild(rest);
          wrapper.addChild(parent, front);
          sceneRoot.addChild(wrapper);
          slot = { parent, rest, front, layers: [] };
          elementSlots.set(propId, slot);
          registerFront(propId, front);
          artworkByKey.set(`element:${propId}`, rest);
        }
        const tex = textures.get(sprite.imageId);
        if (tex) {
          slot.rest.addChild(makePixiSprite(sprite, tex));
        }
        if (
          sprite.kind === "artwork" ||
          sprite.kind === "shadow" ||
          sprite.kind === "glow"
        ) {
          slot.layers.push({
            kind: sprite.kind,
            transform: sprite.transform,
            opacity: sprite.opacity,
            tint: sprite.tint,
          });
        }
        index += 1;
        continue;
      }

      // Standalone element (background, foreground, frame, panel, overlay, or own-picture shadow/glow).
      const elId = sprite.elementId;
      const wrapper = new Container();
      const parent = new Container();
      const rest = new Container();
      const front = new Container();
      const tex = textures.get(sprite.imageId);
      if (tex) {
        rest.addChild(makePixiSprite(sprite, tex));
      }
      parent.addChild(rest);
      wrapper.addChild(parent, front);
      sceneRoot.addChild(wrapper);
      elementSlots.set(elId, {
        parent,
        rest,
        front,
        layers: [
          {
            kind: "artwork",
            transform: sprite.transform,
            opacity: sprite.opacity,
            tint: sprite.tint,
          },
        ],
      });
      registerFront(elId, front);
      artworkByKey.set(`element:${elId}`, rest);
      index += 1;
    }

    sceneRoot.addChild(screenFront);
    applyScale();

    const builtMotionScene: MotionScene = {
      layout: drawableScene,
      pictures: textures,
      shownPictures: scenePictures(drawableScene, layout, currentLook),
      view: {
        layout,
        ...(currentLook !== undefined ? { look: currentLook } : {}),
      },
      front(elementId) {
        if (elementId === undefined) return screenFront;
        return frontByElement.get(elementId);
      },
      artwork(place) {
        if (place.kind === "element") {
          return artworkByKey.get(`element:${place.id}`);
        }
        if (place.kind === "reel") {
          return artworkByKey.get(
            `reel:${place.column.toString()},${place.row.toString()}`,
          );
        }
        return undefined;
      },
      rig(rig: Rig, position?: ReelPosition) {
        if (rig.target.kind === "element") {
          const slot = elementSlots.get(rig.target.id);
          if (!slot || slot.layers.length === 0) return undefined;
          return { parent: slot.parent, rest: slot.rest, layers: slot.layers };
        }
        if (position) {
          return reelCellSlots.get(
            `${position.column.toString()},${position.row.toString()}`,
          );
        }
        return undefined;
      },
    };
    currentMotionScene = builtMotionScene;
    return builtMotionScene;
  }

  function applyScale() {
    if (!sceneRoot) return;
    const size = activeLayoutSize(scene, currentLayout);
    const cssW = app.renderer.screen.width;
    const cssH = app.renderer.screen.height;
    sceneRoot.scale.set(cssW / size.width, cssH / size.height);
  }

  function findBoundRig(
    motionScene: MotionScene,
    motion: MotionDocument,
    target: RigTarget,
  ): Rig | undefined {
    const key = targetKey(target);
    const candidates = motion.rigs.filter((r) => targetKey(r.target) === key);
    if (motionScene.shownPictures) {
      const variantId = motionScene.shownPictures.get(key);
      if (variantId === undefined) return undefined;
      const matching = candidates.filter((r) => r.variant.id === variantId);
      return matching.length === 1 ? matching[0] : undefined;
    }
    return candidates.length === 1 ? candidates[0] : undefined;
  }

  function placedAtForArtwork(
    place: Place,
    position?: ReelPosition,
  ): Parameters<MotionScene["artwork"]>[0] | undefined {
    if (place.kind === "element" || place.kind === "reel") return place;
    if (place.kind === "game" && position) {
      return { kind: "reel", column: position.column, row: position.row };
    }
    return undefined;
  }

  /**
   * Single source of truth for whether a clip has at least one drawn target in
   * the currently active layout, matching `@slotbench/motion/pixi`'s own rules
   * across movements (element & symbol), frames, effects, and sequences.
   */
  function clipHasDrawnTarget(
    motionScene: MotionScene,
    motion: MotionDocument,
    clip: Clip,
    layout: LayoutName,
    placeOverride?: Place,
    position?: ReelPosition,
    visited?: ReadonlySet<string>,
  ): boolean {
    if (clip.kind === "movement") {
      const rig = findBoundRig(motionScene, motion, clip.target);
      if (!rig) return false;
      if (clip.target.kind === "element") {
        return motionScene.rig(rig) !== undefined;
      }
      if (position) {
        return motionScene.rig(rig, position) !== undefined;
      }
      return drawnCells.some(
        (cell) =>
          cell.symbol === clip.target.id &&
          motionScene.rig(rig, { column: cell.column, row: cell.row }) !==
            undefined,
      );
    }

    if (clip.kind === "frames" || clip.kind === "effect") {
      const place = placeOverride ?? clip.place;
      const resolved = resolvePlace(
        drawableScene,
        place,
        position,
        layout,
        currentLook,
      );
      if (resolved.kind !== "placed") return false;
      if (clip.kind === "effect" && clip.recipe.kind !== "particles") {
        const artPlace = placedAtForArtwork(place, position);
        return (
          artPlace !== undefined && motionScene.artwork(artPlace) !== undefined
        );
      }
      return motionScene.front(resolved.elementId) !== undefined;
    }

    const seen = visited ? new Set(visited) : new Set<string>();
    if (seen.has(clip.id)) return false;
    seen.add(clip.id);
    const clipsById = new Map(motion.clips.map((c) => [c.id, c]));
    return clip.blocks.some((block) => {
      const child = clipsById.get(block.clipId);
      if (!child) return false;
      return clipHasDrawnTarget(
        motionScene,
        motion,
        child,
        layout,
        block.place,
        position,
        seen,
      );
    });
  }

  function buildIdleSchedule(
    motionScene: MotionScene | undefined,
    motion: MotionDocument | undefined,
    playableIdleIds: ReadonlySet<string>,
  ): IdleScheduleEntry[] {
    if (!motionScene || !motion) return [];
    const entries: IdleScheduleEntry[] = [];
    for (const clip of motion.clips) {
      if (!playableIdleIds.has(clip.id)) continue;
      const duration = clipEnd(clip);
      if (duration <= 0) continue;
      if (!clipHasDrawnTarget(motionScene, motion, clip, currentLayout)) {
        continue;
      }
      if (clip.kind === "movement") {
        if (clip.target.kind === "element") {
          entries.push({
            clip,
            duration,
            target: clip.target,
            nextStartMs: 0,
            activeId: undefined,
          });
        } else {
          const rig = findBoundRig(motionScene, motion, clip.target);
          if (!rig) continue;
          for (const cell of drawnCells) {
            if (cell.symbol !== clip.target.id) continue;
            const pos = { column: cell.column, row: cell.row };
            if (!motionScene.rig(rig, pos)) continue;
            entries.push({
              clip,
              duration,
              target: clip.target,
              position: pos,
              nextStartMs: 0,
              activeId: undefined,
            });
          }
        }
      } else {
        entries.push({
          clip,
          duration,
          nextStartMs: 0,
          activeId: undefined,
        });
      }
    }
    return entries;
  }

  function startIdleEntry(entry: IdleScheduleEntry, startAt: number) {
    if (!player) return;
    const playOptions = {
      ...(entry.target ? { target: entry.target } : {}),
      ...(entry.position ? { position: entry.position } : {}),
    };
    entry.activeId = player.play(entry.clip.name, startAt, playOptions);
    entry.nextStartMs = startAt + entry.duration;
  }

  function syncIdlesAt(timeMs: number) {
    if (!player) return;
    let forgot = false;
    for (const entry of idleSchedule) {
      if (entry.activeId === undefined) {
        const startAt = Number.isFinite(entry.duration)
          ? Math.floor(timeMs / entry.duration) * entry.duration
          : 0;
        startIdleEntry(entry, startAt);
      } else if (
        Number.isFinite(entry.duration) &&
        timeMs >= entry.nextStartMs
      ) {
        if (!forgot) {
          player.forget(timeMs);
          forgot = true;
        }
        const startAt = Math.floor(timeMs / entry.duration) * entry.duration;
        startIdleEntry(entry, startAt);
      }
    }
  }

  function sanitizeMotionForPlayer(
    motion: MotionDocument,
    playableClipIds: ReadonlySet<string>,
  ): MotionDocument {
    // Only pass rigs whose referenced textures are loaded so one broken rig never throws in createRigDrawing.
    const safeRigs = motion.rigs.filter((rig) => {
      const output = rig.variant.crop.output;
      return rig.parts.every((part) => {
        if (!textures.has(part.pictureId)) return false;
        const { x, y, width, height } = part.region;
        const effects =
          part.effects ??
          (!part.packed &&
          rig.parts.length === 1 &&
          x === 0 &&
          y === 0 &&
          width === output.width &&
          height === output.height
            ? rig.variant.effects
            : undefined);
        if (effects) {
          if (!textures.has(effects.shadow) || !textures.has(effects.glow)) {
            return false;
          }
        }
        return true;
      });
    });
    const safeRigTargets = new Set(
      safeRigs.map((rig) => `${rig.target.kind}:${rig.target.id}`),
    );
    const leafClips = motion.clips.filter((clip) => {
      if (!playableClipIds.has(clip.id)) return false;
      if (clip.kind === "sequence") return false;
      if (clip.kind === "movement") {
        const key = `${clip.target.kind}:${clip.target.id}`;
        return safeRigTargets.has(key);
      }
      if (clip.kind === "frames") {
        return textures.has(clip.sheet);
      }
      if (
        clip.recipe.kind === "particles" &&
        clip.recipe.sprite.kind === "picture"
      ) {
        return textures.has(clip.recipe.sprite.pictureId);
      }
      return true;
    });
    const leafClipIds = new Set(leafClips.map((c) => c.id));
    const safeSequences = motion.clips.filter(
      (clip) =>
        clip.kind === "sequence" &&
        playableClipIds.has(clip.id) &&
        clip.blocks.some((b) => leafClipIds.has(b.clipId)),
    );
    return {
      schemaVersion: motion.schemaVersion,
      rigs: safeRigs,
      clips: [...leafClips, ...safeSequences],
    };
  }

  function hasActiveIdle(): boolean {
    return (
      !destroyed &&
      !contextLost &&
      idleSchedule.some((entry) => entry.activeId !== undefined)
    );
  }

  function emitStatus() {
    if (destroyed) return;
    onStatus?.({
      pictureErrors: [...pictureErrors.values()],
      canPlay: hasActiveIdle(),
      drawError: contextLost
        ? "The scene can’t be drawn in this browser."
        : null,
    });
  }

  function mountPlayer(motionScene: MotionScene) {
    if (player) {
      player.destroy();
      player = undefined;
    }
    idleSchedule = [];
    if (currentMotion && currentPlayableClipIds.size > 0) {
      const safeMotion = sanitizeMotionForPlayer(
        currentMotion,
        currentPlayableClipIds,
      );
      if (safeMotion.clips.length > 0) {
        player = playMotion(motionScene, safeMotion);
        idleSchedule = buildIdleSchedule(
          motionScene,
          safeMotion,
          currentPlayableIdleIds,
        );
        syncIdlesAt(clockMs);
      }
    }
  }

  let drawScheduled = false;

  function renderNow(recordDuration = false) {
    drawScheduled = false;
    if (destroyed || contextLost) return;
    const t0 = recordDuration ? performance.now() : 0;
    if (player) {
      syncIdlesAt(clockMs);
      player.draw(clockMs);
    }
    app.render();
    drawCount += 1;
    if (recordDuration) {
      drawDurationsMs.push(performance.now() - t0);
      if (drawDurationsMs.length > 600) drawDurationsMs.shift();
    }
  }

  /** Coalesces layout, resize, DPR, and update changes into one draw before paint. */
  function requestDraw() {
    if (destroyed || contextLost || drawScheduled) return;
    drawScheduled = true;
    queueMicrotask(() => {
      if (!drawScheduled) return;
      renderNow(false);
    });
  }

  function stopLoop() {
    if (rafId !== undefined) {
      cancelAnimationFrame(rafId);
      rafId = undefined;
    }
    lastFrameAt = undefined;
    lastMeasuredFrameAt = undefined;
  }

  function shouldRun(): boolean {
    return (
      !destroyed &&
      !contextLost &&
      playing &&
      !document.hidden &&
      hasActiveIdle()
    );
  }

  function scheduleNext() {
    if (!shouldRun() || rafId !== undefined) return;
    rafId = requestAnimationFrame(tick);
  }

  function tick(now: number) {
    rafId = undefined;
    if (!shouldRun()) {
      lastFrameAt = undefined;
      return;
    }
    if (lastMeasuredFrameAt !== undefined) {
      frameIntervalsMs.push(now - lastMeasuredFrameAt);
      if (frameIntervalsMs.length > 600) frameIntervalsMs.shift();
    }
    lastMeasuredFrameAt = now;

    if (lastFrameAt !== undefined) {
      const dt = Math.min(100, Math.max(0, now - lastFrameAt));
      clockMs += dt;
    }
    lastFrameAt = now;
    if (app.renderer.resolution !== currentDpr()) {
      watchDpr();
      syncRendererSize();
    }
    renderNow(true);
    scheduleNext();
  }

  function syncRendererSize(): boolean {
    if (destroyed) return false;
    const rect = container.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    const dpr = currentDpr();
    if (
      app.renderer.screen.width !== w ||
      app.renderer.screen.height !== h ||
      app.renderer.resolution !== dpr
    ) {
      app.renderer.resize(w, h, dpr);
      applyScale();
      return true;
    }
    return false;
  }

  function resizeToContainer() {
    if (syncRendererSize()) {
      requestDraw();
    }
  }

  await ensureLightSourcesDecoded(initialDrawn.sprites);
  if (scene.layouts.portrait) {
    const otherLayout: LayoutName =
      currentLayout === "portrait" ? "landscape" : "portrait";
    const otherDrawn = drawScene(drawableScene, 0, {
      layout: otherLayout,
      ...(currentLook !== undefined ? { look: currentLook } : {}),
    });
    await ensureLightSourcesDecoded(otherDrawn.sprites);
  }

  const initialMotionScene = buildSceneGraph(currentLayout);
  mountPlayer(initialMotionScene);
  renderNow(false);
  emitStatus();
  scheduleNext();

  let dprMediaQuery: MediaQueryList | undefined;
  const onDprChange = () => {
    watchDpr();
    resizeToContainer();
  };
  const watchDpr = () => {
    dprMediaQuery?.removeEventListener("change", onDprChange);
    dprMediaQuery = undefined;
    if (destroyed || typeof window.matchMedia !== "function") return;
    const dpr = window.devicePixelRatio || 1;
    dprMediaQuery = window.matchMedia(`(resolution: ${dpr.toString()}dppx)`);
    dprMediaQuery.addEventListener("change", onDprChange, { once: true });
  };
  watchDpr();

  const resizeObserver = new ResizeObserver(() => {
    watchDpr();
    resizeToContainer();
  });
  try {
    resizeObserver.observe(container, { box: "device-pixel-content-box" });
  } catch {
    resizeObserver.observe(container);
  }

  const onVisibilityChange = () => {
    if (document.hidden) {
      stopLoop();
    } else {
      scheduleNext();
    }
  };
  document.addEventListener("visibilitychange", onVisibilityChange);

  const onContextLost = (event: Event) => {
    event.preventDefault();
    if (destroyed) return;
    contextLost = true;
    drawScheduled = false;
    stopLoop();
    emitStatus();
  };
  const onContextRestored = () => {
    if (destroyed) return;
    contextLost = false;
    emitStatus();
    requestDraw();
    if (shouldRun()) scheduleNext();
  };
  canvas.addEventListener("webglcontextlost", onContextLost);
  canvas.addEventListener("webglcontextrestored", onContextRestored);

  return {
    setPlaying(nextPlaying) {
      if (destroyed || playing === nextPlaying) return;
      playing = nextPlaying;
      if (playing) {
        scheduleNext();
      } else {
        stopLoop();
      }
    },

    setLayout(nextLayout) {
      if (destroyed) return;
      const resolved: LayoutName =
        nextLayout === "portrait" && scene.layouts.portrait
          ? "portrait"
          : "landscape";
      if (resolved === currentLayout) return;
      currentLayout = resolved;
      const nextMotionScene = buildSceneGraph(currentLayout);
      mountPlayer(nextMotionScene);
      syncRendererSize();
      requestDraw();
      emitStatus();
      if (shouldRun()) scheduleNext();
      else stopLoop();
    },

    update(nextMotion, nextPlayableClipIds, nextPlayableIdleIds) {
      if (destroyed) return;
      currentMotion = nextMotion;
      currentPlayableClipIds = new Set(nextPlayableClipIds);
      currentPlayableIdleIds = new Set(nextPlayableIdleIds);
      if (player && nextMotion && currentPlayableClipIds.size > 0) {
        const safeMotion = sanitizeMotionForPlayer(
          nextMotion,
          currentPlayableClipIds,
        );
        for (const entry of idleSchedule) {
          if (entry.activeId !== undefined) {
            player.stop(entry.activeId);
            entry.activeId = undefined;
          }
        }
        player.update(safeMotion);
        idleSchedule = buildIdleSchedule(
          currentMotionScene,
          safeMotion,
          currentPlayableIdleIds,
        );
        syncIdlesAt(clockMs);
      } else if (nextMotion && currentPlayableClipIds.size > 0) {
        const nextMotionScene = buildSceneGraph(currentLayout);
        mountPlayer(nextMotionScene);
      } else if (player) {
        player.destroy();
        player = undefined;
        idleSchedule = [];
      }
      requestDraw();
      emitStatus();
      if (shouldRun()) scheduleNext();
      else stopLoop();
    },

    seek(timeMs) {
      if (destroyed || !Number.isFinite(timeMs) || timeMs < 0) return;
      clockMs = timeMs;
      // Reset finite idle entries so seeking backward or forward evaluates cleanly.
      if (player && currentMotion && currentPlayableIdleIds.size > 0) {
        for (const entry of idleSchedule) {
          if (entry.activeId !== undefined) {
            player.stop(entry.activeId);
            entry.activeId = undefined;
          }
        }
        syncIdlesAt(clockMs);
      }
      renderNow(false);
    },

    resize: resizeToContainer,

    getStats() {
      return {
        drawCount,
        clockMs,
        playing,
        activeInstances: activeLivePictureInstances,
        frameIntervalsMs: [...frameIntervalsMs],
        drawDurationsMs: [...drawDurationsMs],
      };
    },

    resetStats() {
      frameIntervalsMs.length = 0;
      drawDurationsMs.length = 0;
    },

    getCanvas() {
      return canvas;
    },

    destroy() {
      if (destroyed) return;
      destroyed = true;
      drawScheduled = false;
      activeLivePictureInstances = Math.max(0, activeLivePictureInstances - 1);
      stopLoop();
      resizeObserver.disconnect();
      dprMediaQuery?.removeEventListener("change", onDprChange);
      dprMediaQuery = undefined;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      canvas.removeEventListener("webglcontextlost", onContextLost);
      canvas.removeEventListener("webglcontextrestored", onContextRestored);
      if (player) {
        player.destroy();
        player = undefined;
      }
      idleSchedule = [];
      if (sceneRoot) {
        sceneRoot.destroy({ children: true, texture: false });
        sceneRoot = undefined;
      }
      app.destroy(true, { children: true, texture: false });
      releaseAllTextures();
      if (canvas.parentElement === container) {
        container.removeChild(canvas);
      }
    },
  };
}
