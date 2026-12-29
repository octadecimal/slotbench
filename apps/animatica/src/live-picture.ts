import {
  motionPictureIds,
  sceneArtworkPictureIds,
} from "@slotbench/animatica-document";
import {
  clipEnd,
  scenePictures,
  type Clip,
  type MotionDocument,
  type ReelPosition,
  type Rig,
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

export type LayoutName = "landscape" | "portrait";

export interface LivePictureOptions {
  readonly container: HTMLElement;
  readonly scene: BuiltScene;
  readonly motion: MotionDocument | undefined;
  readonly playableIdleClipIds: ReadonlySet<string>;
  readonly layout: LayoutName;
  readonly look?: string | undefined;
  readonly playing: boolean;
  readonly loadPicture: (pictureId: string) => Promise<Uint8Array>;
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
  const { container, scene, loadPicture } = options;
  let currentLayout: LayoutName =
    options.layout === "portrait" && scene.layouts.portrait
      ? "portrait"
      : "landscape";
  const currentLook = options.look;
  let currentMotion = options.motion;
  let currentPlayableIds = new Set(options.playableIdleClipIds);
  let playing = options.playing;
  let destroyed = false;

  // Determine smoothness from `drawScene`.
  const initialDrawn = drawScene(scene, 0, {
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

  // Load every referenced picture once; skip missing ones cleanly so broken clips never crash the scene.
  const ensurePicturesLoaded = async (motion: MotionDocument | undefined) => {
    const ids = collectRequiredPictureIds(scene, motion);
    const missing = [...ids].filter((id) => !textures.has(id));
    await Promise.all(
      missing.map(async (id) => {
        try {
          const bytes = await loadPicture(id);
          rawBytesCache.set(id, bytes);
          const { texture, bitmap } = await decodeBitmapTexture(bytes, smooth);
          textures.set(id, texture);
          bitmaps.push(bitmap);
        } catch {
          // A missing animation picture is already reported by document.problems;
          // rest artwork continues to render without throwing.
        }
      }),
    );

    if (scene.grid.maskId && !maskTextures.has(scene.grid.maskId)) {
      const maskBytes = rawBytesCache.get(scene.grid.maskId);
      if (maskBytes) {
        const clip: SceneClip = {
          transform: IDENTITY_MATRIX,
          size: scene.layouts.landscape.size,
          imageId: scene.grid.maskId,
        };
        const maskTex = await buildMaskTexture(clip, maskBytes);
        maskTextures.set(scene.grid.maskId, maskTex);
      }
    }
  };

  const ensureLightSourcesDecoded = async (sprites: readonly SceneSprite[]) => {
    for (const sprite of sprites) {
      if (sprite.kind !== "lightEffect") continue;
      const srcId = lightEffectSource(sprite);
      if (srcId && !rawRgbaCache.has(srcId)) {
        const bytes = rawBytesCache.get(srcId);
        if (bytes) {
          const decoded = await decodeRawRgba(bytes);
          rawRgbaCache.set(srcId, decoded.rgba);
        }
      }
      if (!generatedTextures.has(sprite.imageId)) {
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
  const elementsById = new Map(scene.hierarchy.elements.map((e) => [e.id, e]));
  for (const el of scene.hierarchy.elements) {
    if (el.kind === "prop") {
      for (const childId of el.children) {
        propOwnerOfChild.set(childId, el.id);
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

    const drawn = drawScene(scene, 0, {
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
        frontByElement.set(reelsElId, frontSlot);
        sceneRoot.addChild(bandGroup);

        let nonExtraIndex = 0;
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
            const cell = drawn.cells[nonExtraIndex];
            nonExtraIndex += 1;
            const cellSlot = new Container();
            const cellRest = new Container();
            cellRest.addChild(display);
            cellSlot.addChild(cellRest);
            maskedBand.addChild(cellSlot);
            if (cell) {
              const key = `${cell.column.toString()},${cell.row.toString()}`;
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
          frontByElement.set(propId, front);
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
      frontByElement.set(elId, front);
      artworkByKey.set(`element:${elId}`, rest);
      index += 1;
    }

    sceneRoot.addChild(screenFront);
    applyScale();

    return {
      layout: scene,
      pictures: textures,
      shownPictures: scenePictures(scene, layout, currentLook),
      view: {
        layout,
        ...(currentLook !== undefined ? { look: currentLook } : {}),
      },
      front(elementId) {
        if (elementId === undefined) return screenFront;
        return frontByElement.get(elementId) ?? screenFront;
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
  }

  function applyScale() {
    if (!sceneRoot) return;
    const size = activeLayoutSize(scene, currentLayout);
    const cssW = app.renderer.screen.width;
    const cssH = app.renderer.screen.height;
    sceneRoot.scale.set(cssW / size.width, cssH / size.height);
  }

  function buildIdleSchedule(
    motion: MotionDocument | undefined,
    playableIds: ReadonlySet<string>,
  ): IdleScheduleEntry[] {
    if (!motion) return [];
    const entries: IdleScheduleEntry[] = [];
    for (const clip of motion.clips) {
      if (!playableIds.has(clip.id)) continue;
      if (clip.name.trim() !== "idle") continue;
      const duration = clipEnd(clip);
      if (duration <= 0) continue;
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
          for (const cell of drawnCells) {
            if (cell.symbol !== clip.target.id) continue;
            entries.push({
              clip,
              duration,
              target: clip.target,
              position: { column: cell.column, row: cell.row },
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

  function syncIdlesAt(timeMs: number) {
    if (!player) return;
    let forgot = false;
    for (const entry of idleSchedule) {
      if (entry.activeId === undefined) {
        const startAt = Number.isFinite(entry.duration)
          ? Math.floor(timeMs / entry.duration) * entry.duration
          : 0;
        const playOptions = {
          ...(entry.target ? { target: entry.target } : {}),
          ...(entry.position ? { position: entry.position } : {}),
        };
        entry.activeId = player.play(entry.clip.name, startAt, playOptions);
        entry.nextStartMs = startAt + entry.duration;
      } else if (
        Number.isFinite(entry.duration) &&
        timeMs >= entry.nextStartMs
      ) {
        if (!forgot) {
          player.forget(timeMs);
          forgot = true;
        }
        const startAt = Math.floor(timeMs / entry.duration) * entry.duration;
        const playOptions = {
          ...(entry.target ? { target: entry.target } : {}),
          ...(entry.position ? { position: entry.position } : {}),
        };
        entry.activeId = player.play(entry.clip.name, startAt, playOptions);
        entry.nextStartMs = startAt + entry.duration;
      }
    }
  }

  function sanitizeMotionForPlayer(
    motion: MotionDocument,
    playableIds: ReadonlySet<string>,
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
    const safeClips = motion.clips.filter((clip) => playableIds.has(clip.id));
    return {
      schemaVersion: motion.schemaVersion,
      rigs: safeRigs,
      clips: safeClips,
    };
  }

  function mountPlayer(motionScene: MotionScene) {
    if (player) {
      player.destroy();
      player = undefined;
    }
    idleSchedule = [];
    if (currentMotion && currentPlayableIds.size > 0) {
      const safeMotion = sanitizeMotionForPlayer(
        currentMotion,
        currentPlayableIds,
      );
      if (safeMotion.clips.length > 0) {
        player = playMotion(motionScene, safeMotion);
        idleSchedule = buildIdleSchedule(safeMotion, currentPlayableIds);
        syncIdlesAt(clockMs);
      }
    }
  }

  function renderNow(recordDuration = false) {
    if (destroyed) return;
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

  function stopLoop() {
    if (rafId !== undefined) {
      cancelAnimationFrame(rafId);
      rafId = undefined;
    }
    lastFrameAt = undefined;
    lastMeasuredFrameAt = undefined;
  }

  function shouldRun(): boolean {
    return !destroyed && playing && !document.hidden && idleSchedule.length > 0;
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
    renderNow(true);
    scheduleNext();
  }

  function resizeToContainer() {
    if (destroyed) return;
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
      renderNow(false);
    }
  }

  await ensureLightSourcesDecoded(initialDrawn.sprites);
  if (scene.layouts.portrait) {
    const otherLayout: LayoutName =
      currentLayout === "portrait" ? "landscape" : "portrait";
    const otherDrawn = drawScene(scene, 0, {
      layout: otherLayout,
      ...(currentLook !== undefined ? { look: currentLook } : {}),
    });
    await ensureLightSourcesDecoded(otherDrawn.sprites);
  }

  const initialMotionScene = buildSceneGraph(currentLayout);
  mountPlayer(initialMotionScene);
  renderNow(false);
  scheduleNext();

  const resizeObserver = new ResizeObserver(() => {
    resizeToContainer();
  });
  resizeObserver.observe(container);

  const onVisibilityChange = () => {
    if (document.hidden) {
      stopLoop();
    } else {
      scheduleNext();
    }
  };
  document.addEventListener("visibilitychange", onVisibilityChange);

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
      resizeToContainer();
      renderNow(false);
      if (shouldRun()) scheduleNext();
      else stopLoop();
    },

    update(nextMotion, nextPlayableIds) {
      if (destroyed) return;
      currentMotion = nextMotion;
      currentPlayableIds = new Set(nextPlayableIds);
      if (player && nextMotion && currentPlayableIds.size > 0) {
        const safeMotion = sanitizeMotionForPlayer(
          nextMotion,
          currentPlayableIds,
        );
        // Update in-place without recreating canvas or jumping the clock.
        const existingByKey = new Map<string, IdleScheduleEntry>();
        for (const entry of idleSchedule) {
          const posKey = entry.position
            ? `${entry.position.column.toString()},${entry.position.row.toString()}`
            : "";
          existingByKey.set(`${entry.clip.id}:${posKey}`, entry);
        }
        player.update(safeMotion);
        const nextSchedule = buildIdleSchedule(safeMotion, currentPlayableIds);
        for (const entry of nextSchedule) {
          const posKey = entry.position
            ? `${entry.position.column.toString()},${entry.position.row.toString()}`
            : "";
          const prev = existingByKey.get(`${entry.clip.id}:${posKey}`);
          if (prev && prev.activeId !== undefined) {
            entry.activeId = prev.activeId;
            entry.nextStartMs = prev.nextStartMs;
          }
        }
        idleSchedule = nextSchedule;
      } else if (nextMotion && currentPlayableIds.size > 0) {
        const nextMotionScene = buildSceneGraph(currentLayout);
        mountPlayer(nextMotionScene);
      } else if (player) {
        player.destroy();
        player = undefined;
        idleSchedule = [];
      }
      renderNow(false);
      if (shouldRun()) scheduleNext();
      else stopLoop();
    },

    seek(timeMs) {
      if (destroyed || !Number.isFinite(timeMs) || timeMs < 0) return;
      clockMs = timeMs;
      // Reset finite idle entries so seeking backward or forward evaluates cleanly.
      if (player && currentMotion && currentPlayableIds.size > 0) {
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
      activeLivePictureInstances = Math.max(0, activeLivePictureInstances - 1);
      stopLoop();
      resizeObserver.disconnect();
      document.removeEventListener("visibilitychange", onVisibilityChange);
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
