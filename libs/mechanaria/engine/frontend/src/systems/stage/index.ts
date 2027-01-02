import type { ReferenceTarget } from "mechanaria-engine-core/contract";
import {
  createFrameMeter,
  type Clock,
  type FrameMeter,
} from "mechanaria-engine-core/systems/clock";
import type { Assets } from "mechanaria-engine-core/systems/frontend/assets";
import {
  elementFinder,
  runStage,
  type StageRun,
  type SymbolClipHost,
} from "mechanaria-engine-core/systems/frontend/stage";
import {
  Container,
  Graphics,
  Mesh,
  MeshGeometry,
  RenderTexture,
  Sprite,
  Text,
  Texture,
  WebGLRenderer,
  type Filter,
} from "pixi.js";
import { fitScene, type Scene } from "../../scene/index.ts";
export { buildSymbolBlur, type SymbolBlur } from "./textures.ts";
import { buildScene } from "./build-scene.ts";
import { BoxLayer } from "./draw-boxes.ts";
import type { CanvasCorners, DrawnPartGpuHooks } from "./drawn-part.ts";
import type { StageMotion } from "./motion.ts";
import {
  defaultPreloadTimeoutMs,
  runPreloadStep,
  runSyncPreloadStep,
} from "./preload.ts";
import {
  computeResolution,
  createSharpnessController,
  type MaxSharpness,
} from "./sharpness.ts";
import {
  loadTextures,
  symbolGlowDimensions,
  symbolGlowPadRatio,
} from "./textures.ts";

export { symbolGlowDimensions, symbolGlowPadRatio };
export type { CanvasCorners, MaxSharpness };

export interface StageOptions {
  /** The stage fills it, at the size that the page gives it. */
  readonly canvas: HTMLCanvasElement;
  readonly clock: Clock;
  /** Must hold every required image of the scenes. */
  readonly assets: Assets;
  /** Optional on-demand image loader for animation-only pictures. */
  readonly loadImage?: (id: string) => Promise<Uint8Array<ArrayBuffer>>;
  /** Every scene that can be brought on, by the id that the game uses. */
  readonly scenes: Readonly<Record<string, Scene>>;
  /** The scenes that are on stage from the start, front first. */
  readonly onStage: readonly string[];
  /** A scene's starting look, when it starts away from normal. */
  readonly initialLooks?: ReadonlyMap<string, string>;
  /** Per-scene idle clip overrides by element id. Null disables idle; omitted defaults to `idle`. */
  readonly idle?: ReadonlyMap<string, Readonly<Record<string, string | null>>>;
  /** Called after the stage renders, including on resize and context restoration. */
  readonly afterDraw?: () => void;
  /** Optional frame rate limit, used as the baseline for sharpness stepping. */
  readonly maxFrameRate?: number | undefined;
  /** Optional sharpness limits per device class. */
  readonly maxSharpness?: MaxSharpness | undefined;
  /** Maximum time to wait for an optional preload step before opening anyway. */
  readonly preloadTimeoutMs?: number | undefined;
  /** Optional progress callback called as existing startup steps complete. */
  readonly onProgress?: (done: number, total: number) => void;
}

export interface PageStage extends StageRun {
  /**
   * Of these elements, the one in front at a point of the page, as a pointer event gives
   * it. Only those that are on stage and shown count, each with its whole rest box.
   */
  frontAt(
    elements: readonly ReferenceTarget[],
    point: { readonly clientX: number; readonly clientY: number },
  ): ReferenceTarget | undefined;
  /** An element's transformed rest box in CSS pixels from the canvas's top left. */
  corners(reference: ReferenceTarget): CanvasCorners | undefined;
  /**
   * Draws now what it shows, and not only just before the page is next shown. Throws when
   * the drawing fails, also because the browser has taken the graphics context away. Does
   * nothing once it was stopped.
   */
  readonly draw: () => void;
  /** Current canvas pixels per scene pixel. */
  readonly sharpness: () => number;
  /** Optional frame rate limit configured for this stage. */
  readonly maxFrameRate: number | undefined;
  /** Locks or unlocks adaptive sharpness stepping (used by Part 2 measurements). */
  readonly setSharpnessLocked: (locked: boolean) => void;
  /** Shared movement and draw meter for `?fps`, `?check`, and speed checks. */
  readonly meter: FrameMeter;
  /** Visible text currently shown by stage text and digit layers. */
  readonly texts: () => readonly string[];
  /** Dev-only live motion state (rig pictures, top Y, active particle sprites, and clip times) for a scene. */
  readonly motionState?: (sceneId: string) =>
    | {
        readonly pictures: Readonly<Record<string, string>>;
        readonly rigTopY: Readonly<Record<string, number>>;
        readonly particles: number;
        readonly clips: readonly {
          readonly clip: string;
          readonly elapsed: number;
        }[];
      }
    | undefined;
  /**
   * Draws nothing more, and lets go of the images and the canvas. The browser does not
   * draw on that canvas again, so the next stage needs a new one.
   */
  readonly stop: () => void;
}

/**
 * Every canvas that a stage has tried to draw on. None of them can have another stage,
 * also when the first one failed after it took the canvas. A stage that fails earlier,
 * because of its images, leaves the canvas as it was.
 */
const used = new WeakSet<HTMLCanvasElement>();

/**
 * Draws scenes on a canvas, and keeps what it draws so that parts can move. When it
 * rejects, it has let go of everything.
 */
export async function createStage(options: StageOptions): Promise<PageStage> {
  const taken: (() => void)[] = [];
  // The last first, as each may need those before it.
  const stop = () => {
    for (const letGo of taken.splice(0).toReversed()) letGo();
  };
  try {
    return { ...(await openStage(options, taken)), stop };
  } catch (error) {
    stop();
    throw error;
  }
}

/** Adds how to let go of each thing to `taken`, as soon as it has the thing. */
async function openStage(
  {
    canvas,
    clock,
    assets,
    loadImage,
    scenes,
    onStage,
    initialLooks,
    idle,
    afterDraw,
    maxFrameRate,
    maxSharpness,
    preloadTimeoutMs,
    onProgress,
  }: StageOptions,
  taken: (() => void)[],
): Promise<Omit<PageStage, "stop">> {
  const hasAnimations = Object.values(scenes).some(
    (scene) => scene.motion !== undefined,
  );
  const totalSteps = hasAnimations ? 6 : 5;
  let doneSteps = 0;
  const reportStep = () => {
    doneSteps += 1;
    onProgress?.(doneSteps, totalSteps);
  };
  const {
    textures,
    emptyImages,
    reelMasks,
    prepareSymbolGlows,
    prepareSymbolBlurs,
    close,
    decodeExtra,
  } = await loadTextures(Object.values(scenes), assets);
  taken.push(close);
  reportStep();
  if (used.has(canvas)) {
    throw new Error(
      "The canvas has had a stage, and the browser draws for one only. Give the next stage a new canvas.",
    );
  }
  used.add(canvas);
  const renderer = await createRenderer(canvas);
  let stopped = false;
  let disposeBuilt = () => {};
  taken.push(() => disposeBuilt());
  taken.push(() => {
    stopped = true;
    renderer.destroy();
  });
  reportStep();
  const root = new Container();

  let stageMotion: StageMotion | undefined;
  let stageReady = false;
  let waiting = false;
  let drawing = false;
  let dirtyWhileHidden = false;
  let stepTime: number | undefined;
  let cancelDraw: (() => void) | undefined;
  let lastWidth = -1;
  let lastHeight = -1;
  let lastDpr = -1;
  let currentFitScale = 1;
  let currentResolution = devicePixelRatio;
  let sharpnessLocked = false;
  // Read once at stage creation; a tablet gaining a mouse mid-session is left as-is.
  const coarsePointer =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(pointer: coarse)").matches;
  const sharpnessController = createSharpnessController(
    maxFrameRate !== undefined ? { maxFrameRate } : undefined,
  );
  const isHidden = () =>
    typeof document !== "undefined" && document.hidden === true;
  const meter = createFrameMeter(() => clock.now());
  if (isHidden()) {
    meter.onHiddenChange(true, clock.now());
  }
  if (clock.observeMoving) {
    taken.push(
      clock.observeMoving((isMoving, atMs) => {
        meter.onMovingChange(isMoving, atMs);
        if (!isMoving) sharpnessController.onMoveEnd();
      }),
    );
  }
  if (clock.observeRestOnly) {
    taken.push(
      clock.observeRestOnly((restOnly, atMs) => {
        meter.onRestOnlyChange(restOnly, atMs);
      }),
    );
  }
  if (clock.observeFrames) {
    taken.push(
      clock.observeFrames((frame) => {
        meter.onClockFrame(frame);
      }),
    );
  }
  const applyResolutionForStep = () => {
    if (stopped || renderer.context.isLost || lastWidth <= 0 || lastHeight <= 0)
      return;
    currentResolution = computeResolution({
      width: lastWidth,
      height: lastHeight,
      dpr: lastDpr,
      fitScale: currentFitScale,
      coarsePointer,
      maxSharpness,
      step: sharpnessLocked ? 0 : sharpnessController.step(),
    });
    // `renderer.resize` clears the WebGL canvas; draw immediately in the same
    // frame so the player never sees a blank frame after a sharpness step.
    renderer.resize(
      Math.max(1, lastWidth),
      Math.max(1, lastHeight),
      currentResolution,
    );
    renderer.render(root);
  };
  taken.push(
    meter.subscribeFrame((sample) => {
      if (
        stopped ||
        sharpnessLocked ||
        isHidden() ||
        lastWidth <= 0 ||
        lastHeight <= 0
      ) {
        return;
      }
      if (
        sharpnessController.onMoveFrame(
          sample,
          currentResolution,
          Math.min(1, lastDpr > 0 ? lastDpr : devicePixelRatio),
        )
      ) {
        applyResolutionForStep();
      }
    }),
  );
  const sizeChanged = () =>
    canvas.clientWidth !== lastWidth ||
    canvas.clientHeight !== lastHeight ||
    devicePixelRatio !== lastDpr;
  let applyFit = () => {};
  let lastRenderTime: number | undefined;
  const draw = (time?: number) => {
    waiting = false;
    cancelDraw?.();
    cancelDraw = undefined;
    const drawTime = time ?? stepTime;
    stepTime = undefined;
    if (stopped || renderer.context.isLost) return;
    if (isHidden()) {
      dirtyWhileHidden = true;
      return;
    }
    dirtyWhileHidden = false;
    drawing = true;
    const renderTime = drawTime ?? clock.now();
    lastRenderTime = renderTime;
    try {
      if (sizeChanged()) {
        try {
          applyFit();
        } finally {
          stageMotion?.drawNow(renderTime);
          renderer.render(root);
        }
      } else {
        stageMotion?.drawNow(renderTime);
        renderer.render(root);
      }
    } finally {
      drawing = false;
    }
    if (!renderer.context.isLost) {
      meter.onStageDraw();
      afterDraw?.();
    }
  };
  const flushDraw = (frameTime?: number) => {
    cancelDraw = undefined;
    if (waiting) draw(frameTime);
  };
  taken.push(() => {
    cancelDraw?.();
    cancelDraw = undefined;
  });
  // Draw once per frame, in the same frame after `eachFrame` listeners and all of their
  // microtasks have run, and before the browser paints, at that frame's timestamp.
  // Changes outside a frame coalesce into one microtask so they draw once before the next
  // paint (and without needing time to advance when tests hold the clock).
  const changed = (at?: number) => {
    if (stopped || drawing || renderer.context.isLost) return;
    if (at !== undefined) stepTime = at;
    if (isHidden()) {
      dirtyWhileHidden = true;
      return;
    }
    if (waiting) return;
    waiting = true;
    const cancel = clock.afterFrame?.(flushDraw);
    if (cancel) {
      cancelDraw = cancel;
    } else {
      queueMicrotask(() => flushDraw());
    }
  };

  if (typeof document !== "undefined") {
    const onVisibilityChange = () => {
      const hidden = isHidden();
      meter.onHiddenChange(hidden, clock.now());
      if (hidden) {
        sharpnessController.onMoveEnd();
      } else if (!stopped && dirtyWhileHidden) {
        draw();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    taken.push(() =>
      document.removeEventListener("visibilitychange", onVisibilityChange),
    );
  }

  const textureProviders = new Set<() => readonly Texture[]>();
  const restoreHooks = new Set<() => void>();
  const textReaders = new Set<() => string>();
  const maxTextureSize = (): number => {
    if (stopped || renderer.context.isLost) return 4096;
    try {
      const gl = renderer.gl;
      const limit = gl.getParameter(gl.MAX_TEXTURE_SIZE) as unknown;
      if (typeof limit === "number" && Number.isFinite(limit) && limit >= 64) {
        return limit;
      }
    } catch {
      // Fall back to a conservative texture limit when WebGL parameters cannot be queried.
    }
    return 4096;
  };
  const uploadTextures = (
    list: Iterable<Texture>,
    checkGlError = false,
  ): boolean => {
    if (stopped || renderer.context.isLost) return false;
    let allOk = true;
    const seen = new Set<Texture["source"]>();
    for (const tex of list) {
      if (stopped || renderer.context.isLost) return false;
      if (tex.destroyed || seen.has(tex.source)) continue;
      seen.add(tex.source);
      // Preloaded game textures stay resident across turns, looks, and long sessions.
      tex.source.autoGarbageCollect = false;
      const ok = runSyncPreloadStep("Texture preload", () => {
        const gl = checkGlError ? renderer.gl : undefined;
        if (gl) {
          // Clear older WebGL errors before uploading digits so they aren't blamed on the atlas.
          for (let i = 0; i < 32 && gl.getError() !== gl.NO_ERROR; i++) {
            // drain
          }
        }
        try {
          renderer.texture.initSource(tex.source);
          if (gl && gl.getError() !== gl.NO_ERROR) {
            tex.source.unload();
            renderer.texture.resetState();
            return false;
          }
          return true;
        } catch (error) {
          // Discard any half-initialized GPU texture entry so first real use retries cleanly.
          tex.source.unload();
          renderer.texture.resetState();
          throw error;
        }
      });
      if (ok !== true) allOk = false;
    }
    return allOk;
  };
  const gpuHooks: DrawnPartGpuHooks = {
    registerTextures(getTextures) {
      textureProviders.add(getTextures);
      return () => {
        textureProviders.delete(getTextures);
      };
    },
    registerRestore(onRestore) {
      restoreHooks.add(onRestore);
      return () => {
        restoreHooks.delete(onRestore);
      };
    },
    uploadTextures,
    maxTextureSize,
    warm(node) {
      runSyncPreloadStep("Shader preload", () => {
        if (renderer.context.isLost) return;
        const scratch = RenderTexture.create({
          width: 64,
          height: 64,
          resolution: 1,
        });
        const holder = new Container({ children: [node] });
        try {
          renderer.render({ container: holder, target: scratch });
        } finally {
          holder.destroy({ children: true });
          scratch.destroy(true);
        }
      });
    },
    tallClips: (sceneId, elementId) => stageMotion?.tall(sceneId, elementId),
    registerText(read) {
      textReaders.add(read);
      return () => {
        textReaders.delete(read);
      };
    },
  };

  /**
   * Uploads every texture for all layouts, looks, masks, motion effects, prepared
   * win-box layers, and digit atlases, then renders one unseen offscreen big win into a
   * scratch RenderTexture so every WebGL shader program is compiled and linked before the
   * first spin (and again after graphics context restoration). Never touches the visible
   * canvas, sound, round, balance, or clock.
   */
  const prepareGpu = () => {
    if (stopped || renderer.context.isLost) return;
    const motion = stageMotion;
    const motionPrepared = motion
      ? runSyncPreloadStep("Motion preload", () => motion.prepare())
      : undefined;
    const visibleTextures: Texture[] = [];
    for (const [id, tex] of textures) {
      if (!emptyImages.has(id)) visibleTextures.push(tex);
    }
    const maskTextures = [...reelMasks.values()].map((m) => m.texture);
    const allTextures: Texture[] = [
      ...visibleTextures,
      ...maskTextures,
      ...(motionPrepared?.textures ?? []),
    ];
    for (const getTextures of textureProviders) {
      const provided = runSyncPreloadStep("Layer texture preload", getTextures);
      if (provided) allTextures.push(...provided);
    }
    uploadTextures(allTextures);
    for (const onRestore of restoreHooks) {
      runSyncPreloadStep("Layer restore", onRestore);
    }
    runSyncPreloadStep("Shader preload", () =>
      warmWinProgramsOffscreen(
        renderer,
        visibleTextures,
        maskTextures,
        motionPrepared?.filters ?? [],
      ),
    );
  };

  // The browser may take the graphics away for a while, and phones often do. What it
  // gives back is blank. Pixi listens first, so it is ready to draw again by now.
  const onContextRestored = () => {
    if (stopped || renderer.context.isLost) return;
    // Pixi 8.24.0's GlTextureSystem.contextChange only clears texture units 0..15.
    // On WebGL contexts with more than 16 units, units 16+ keep stale pre-loss
    // TextureSource references, so any texture landing on the same unit skips rebinding
    // and samples an unbound texture (solid black). Resetting the texture system's
    // bound-unit cache covers all units without rebuilding textures or shaders; this
    // line becomes unnecessary once Pixi clears all maxTextures units on contextChange.
    renderer.texture.resetState();
    if (!stageReady) return;
    prepareGpu();
    lastWidth = -1;
    draw(lastRenderTime);
  };
  canvas.addEventListener("webglcontextrestored", onContextRestored);
  taken.push(() =>
    canvas.removeEventListener("webglcontextrestored", onContextRestored),
  );

  const portrait =
    canvas.clientWidth > 0 && canvas.clientHeight > canvas.clientWidth;
  let symbolHost: SymbolClipHost | undefined;
  const host = () => symbolHost;
  const built = new Map(
    Object.entries(scenes).map(([id, scene]) => {
      const maskId = scene.reelClip?.imageId;
      return [
        id,
        {
          id,
          fillsSafeArea: scene.portrait !== undefined,
          built: buildScene(
            scene,
            textures,
            changed,
            maskId === undefined ? undefined : reelMasks.get(maskId),
            portrait,
            id,
            host,
            gpuHooks,
            emptyImages,
            prepareSymbolGlows,
            prepareSymbolBlurs,
          ),
        },
      ] as const;
    }),
  );
  const element = elementFinder(
    new Map([...built].map(([id, { built }]) => [id, built.elements])),
  );
  reportStep();

  // Only load animation pictures and the motion player when a scene carries validated
  // animations. All optional steps run in parallel under one shared deadline so loading
  // never waits longer than the budget and late arrivals are discarded cleanly.
  const animatedEntries = Object.entries(scenes).filter(
    ([, scene]) => scene.motion !== undefined,
  );
  if (animatedEntries.length > 0) {
    const fetchOptional =
      loadImage ?? ((id: string) => Promise.resolve(assets.image(id)));
    const budgetMs = preloadTimeoutMs ?? defaultPreloadTimeoutMs;
    const deadline = Date.now() + budgetMs;
    const remainingMs = () => Math.max(0, deadline - Date.now());
    const [sceneResults, motionModule] = await Promise.all([
      Promise.all(
        animatedEntries.map(async ([id, scene]) => {
          const extraIds = new Set<string>([
            ...(scene.document.animation?.pictures ?? []),
            ...(scene.motion?.pictures ?? []),
          ]);
          const ok = await runPreloadStep(
            `Animation disabled for scene "${id}"`,
            async (signal) => {
              await decodeExtra(
                extraIds,
                fetchOptional,
                () => signal.cancelled || stopped,
                (cleanup) => signal.onCancel(cleanup),
              );
              return !signal.cancelled && !stopped;
            },
            { timeoutMs: remainingMs() },
          );
          return ok && !stopped ? ([id, scene] as const) : undefined;
        }),
      ),
      runPreloadStep(
        "Animation disabled",
        async (signal) => {
          const mod = await import("./motion.ts");
          return signal.cancelled || stopped ? undefined : mod;
        },
        { timeoutMs: remainingMs() },
      ),
    ]);
    const motionScenes: Record<string, Scene> = {};
    for (const item of sceneResults) {
      if (item) motionScenes[item[0]] = item[1];
    }
    if (motionModule && Object.keys(motionScenes).length > 0 && !stopped) {
      const created = runSyncPreloadStep("Animation disabled", () =>
        motionModule.createStageMotion(
          motionScenes,
          built,
          textures,
          changed,
          () => clock.now(),
        ),
      );
      if (created) {
        if (stopped) {
          created.destroy();
        } else {
          stageMotion = created;
          taken.push(() => stageMotion?.destroy());
        }
      }
    }
    reportStep();
  }

  applyFit = () => {
    const { clientWidth: width, clientHeight: height } = canvas;
    const dpr = devicePixelRatio;
    lastWidth = width;
    lastHeight = height;
    lastDpr = dpr;
    if (width === 0 || height === 0) {
      renderer.resize(1, 1, dpr);
      return;
    }
    const turned: {
      readonly id: string;
      readonly built: ReturnType<typeof buildScene>;
    }[] = [];
    for (const entry of built.values()) {
      const tall = height > width;
      const next =
        tall && scenes[entry.id]?.portrait ? "portrait" : "landscape";
      if (entry.built.layoutName !== next) {
        stageMotion?.beforeViewChange(entry.id);
        if (entry.built.turn(tall)) {
          stageMotion?.afterViewChange(entry.id);
          turned.push(entry);
        }
      }
    }
    let primaryFitScale: number | undefined;
    for (const { fillsSafeArea, built: scene } of built.values()) {
      const { size, safeArea } = scene.layout;
      const { scale, x, y } = fitScene(
        { width, height },
        size,
        fillsSafeArea ? safeArea : undefined,
      );
      primaryFitScale ??= scale;
      const { container } = scene;
      container.scale.set(scale);
      container.position.set(x, y);
    }
    currentFitScale = primaryFitScale ?? 1;
    sharpnessController.reset(clock.now());
    currentResolution = computeResolution({
      width,
      height,
      dpr,
      fitScale: currentFitScale,
      coarsePointer,
      maxSharpness,
      step: 0,
    });
    // A canvas that is not shown has no size, and WebGL needs one.
    if (renderer.context.isLost) {
      lastWidth = -1;
      return;
    }
    renderer.resize(Math.max(1, width), Math.max(1, height), currentResolution);
    for (const { built } of turned) built.layoutChanged();
  };
  prepareGpu();
  reportStep();
  applyFit();
  changed();
  const resizes = new ResizeObserver(() => {
    if (!sizeChanged()) return;
    if (canvas.clientWidth === 0 || canvas.clientHeight === 0) {
      applyFit();
      return;
    }
    // `renderer.resize` clears the canvas; draw synchronously inside the ResizeObserver
    // callback so the browser never paints an empty frame on resize or turn.
    draw();
  });
  taken.push(() => resizes.disconnect());
  resizes.observe(canvas);

  const media =
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-reduced-motion: reduce)")
      : undefined;
  const reducedMotion = () => media?.matches ?? false;

  const stage = runStage({
    element,
    clock,
    scenes: Object.keys(scenes),
    onStage,
    reducedMotion,
    findReels: (id) => built.get(id)?.built.reelsElement,
    ...(initialLooks && { initialLooks }),
    ...(stageMotion && {
      createClips: stageMotion.createClips(idle),
    }),
    bindSymbolClips(nextHost) {
      symbolHost = nextHost;
    },
    ...(stageMotion && {
      setSymbolLifted(id, position, lifted) {
        stageMotion.setSymbolLifted(id, position, lifted);
      },
    }),
    looks: new Map(
      Object.entries(scenes).map(([id, scene]) => [
        id,
        new Set(scene.looks?.keys()),
      ]),
    ),
    showLook(id, look, progress) {
      const entry = built.get(id);
      if (!entry) return;
      if (progress !== undefined && progress > 0) {
        entry.built.stepLook(progress);
        stageMotion?.stepLook(id, progress);
        return;
      }
      const apply =
        progress === 0
          ? () => entry.built.startLook(look)
          : () => entry.built.setLook(look);
      if (stageMotion) {
        stageMotion.changeLook(id, look, apply, progress === 0);
      } else {
        apply();
      }
    },
    report(failure) {
      console.error(failure);
    },
    arrange(ids) {
      root.removeChildren();
      for (const id of ids.toReversed()) {
        const scene = built.get(id);
        if (scene) root.addChild(scene.built.container);
      }
      changed();
    },
  });

  // Ends its motions, clips and idle loops, so that the clock can rest.
  if (media && typeof media.addEventListener === "function") {
    const onMediaChange = () => {
      stage.syncReducedMotion?.();
    };
    media.addEventListener("change", onMediaChange);
    taken.push(() => media.removeEventListener("change", onMediaChange));
  }
  taken.push(() => {
    stage.dispose?.();
  });
  disposeBuilt = () => {
    for (const entry of built.values()) entry.built.dispose();
  };
  stageReady = true;
  if (!renderer.context.isLost) {
    draw();
  }
  reportStep();

  return {
    ...stage,
    draw() {
      draw();
      if (!stopped && renderer.context.isLost) {
        throw new Error("The browser has taken the graphics context away.");
      }
    },
    sharpness: () => currentResolution * currentFitScale,
    maxFrameRate,
    setSharpnessLocked(locked) {
      sharpnessLocked = locked;
      if (locked && sharpnessController.step() !== 0) {
        sharpnessController.reset(clock.now());
        applyResolutionForStep();
      }
    },
    meter,
    texts() {
      const shown: string[] = [];
      for (const read of textReaders) {
        const value = read();
        if (value !== "") shown.push(value);
      }
      return shown;
    },
    corners(reference) {
      if (stopped || !("element" in reference)) return undefined;
      return built
        .get(reference.scene)
        ?.built.elements.get(reference.element)
        ?.corners(root);
    },
    ...(import.meta.env.DEV
      ? {
          motionState(sceneId: string) {
            return stopped ? undefined : stageMotion?.inspect?.(sceneId);
          },
        }
      : {}),
    frontAt(references, { clientX, clientY }) {
      const { left, top } = canvas.getBoundingClientRect();
      const there = new Map(
        references
          .map((one) => [element(one), one] as const)
          .filter(([one]) => one.isAt(root, clientX - left, clientY - top)),
      );
      return (stage.running.read("scenes") as readonly string[])
        .flatMap((id) => [...(built.get(id)?.built.elements.values() ?? [])])
        .filter((one) => one.pickable)
        .map((one) => there.get(one))
        .find((one) => one !== undefined);
    },
  };
}

async function createRenderer(canvas: HTMLCanvasElement) {
  const renderer = new WebGLRenderer();
  try {
    await renderer.init({
      canvas,
      backgroundAlpha: 0,
      antialias: false,
      resolution: devicePixelRatio,
    });
    return renderer;
  } catch (error) {
    // `renderer.destroy` gives up at the first system that never started, such as the
    // one for WebGL. Those that did start would go on, and ask for every frame.
    for (const system of renderer.runners.destroy.items.toReversed()) {
      try {
        (system as { destroy(): void }).destroy();
      } catch {
        // It never started.
      }
    }
    throw error;
  }
}

/**
 * Draws one unseen offscreen big win into a scratch RenderTexture so every GPU shader
 * program used by wins (normal and additive sprites, reel mask, Graphics dark sheet with
 * hole, reveal/corner-reveal/running-light/sheen meshes, AlphaFilter, motion sheen
 * filter, and text) is compiled and linked before the first spin.
 */
function warmWinProgramsOffscreen(
  renderer: WebGLRenderer,
  textures: readonly Texture[],
  reelMasks: readonly Texture[],
  motionFilters: readonly Filter[],
) {
  if (renderer.context.isLost) return;
  const scratchRt = RenderTexture.create({
    width: 64,
    height: 64,
    resolution: 1,
  });
  const scratch = new Container();
  const sampleTexture = textures[0] ?? Texture.WHITE;
  const boxLayer = new BoxLayer((g, shape) => {
    if (shape.shape === "rectangle") {
      g.roundRect(shape.x, shape.y, shape.width, shape.height, 0);
      if (typeof shape.fill === "string") {
        g.fill({ color: shape.fill, alpha: shape.opacity ?? 1 });
      }
      if (shape.openings?.length) {
        for (const hole of shape.openings) {
          if (hole.shape === "rectangle") {
            g.roundRect(
              hole.x,
              hole.y,
              hole.width,
              hole.height,
              hole.corner ?? 0,
            );
          }
        }
        g.cut();
      }
    }
  });
  const warmText = new Text({
    text: "€999.00",
    resolution: 2,
    style: {
      fontFamily: "system-ui, sans-serif",
      fontWeight: "bold",
      fontSize: 34,
      fill: "#ffffff",
    },
  });
  const filteredSprites: Sprite[] = [];
  try {
    // 1. Normal & additive sprites
    const normalSprite = new Sprite(sampleTexture);
    normalSprite.width = 16;
    normalSprite.height = 16;
    normalSprite.blendMode = "normal";

    const addSprite = new Sprite(sampleTexture);
    addSprite.width = 16;
    addSprite.height = 16;
    addSprite.blendMode = "add";

    // 2. Masked reels container (AlphaMask if a scene has a reelMask, else Graphics stencil mask)
    const firstMask = reelMasks[0];
    const maskedContainer = new Container();
    const maskedInner = new Sprite(sampleTexture);
    maskedInner.width = 16;
    maskedInner.height = 16;
    if (firstMask) {
      const maskSprite = new Sprite(firstMask);
      maskSprite.width = 16;
      maskSprite.height = 16;
      scratch.addChild(maskSprite);
      maskedContainer.mask = maskSprite;
      maskedContainer.addChild(maskedInner);
    } else {
      const maskGfx = new Graphics().rect(0, 0, 16, 16).fill("#ffffff");
      maskedContainer.mask = maskGfx;
      maskedContainer.addChild(maskGfx, maskedInner);
    }

    // 3. Motion filters (AlphaFilter for multi-part rigs, plus sheen/outline filters)
    for (const filter of motionFilters) {
      const sp = new Sprite(sampleTexture);
      sp.width = 16;
      sp.height = 16;
      sp.filters = [filter];
      filteredSprites.push(sp);
      scratch.addChild(sp);
    }

    // 5. BoxLayer: dark sheet with enough rounded openings to exceed Pixi's batch limit
    // (warms both batched and unbatched graphics shaders) + reveal/corner/light/sheen meshes.
    boxLayer.draw([
      {
        shape: "rectangle",
        x: 0,
        y: 0,
        width: 64,
        height: 64,
        fill: "#000000",
        opacity: 0.4,
        openings: Array.from({ length: 6 }, (_, i) => ({
          shape: "rectangle" as const,
          x: 4 + (i % 3) * 18,
          y: 8 + Math.floor(i / 3) * 24,
          width: 14,
          height: 18,
          corner: 3,
        })),
      },
      {
        shape: "stamp",
        key: "warm:gilded",
        bounds: { x: -16, y: -16, width: 32, height: 32 },
        x: 32,
        y: 32,
        reveal: { width: 24, height: 24, corner: 4, inset: 4, progress: 0.5 },
        shapes: [
          {
            shape: "rectangle",
            x: -12,
            y: -12,
            width: 24,
            height: 24,
            line: "#ffd700",
            lineWidth: 2,
          },
        ],
      },
      {
        shape: "stamp",
        key: "warm:corner",
        bounds: { x: -16, y: -16, width: 20, height: 20 },
        x: 32,
        y: 32,
        reveal: {
          kind: "corner",
          corner: "tl",
          originX: -12,
          originY: -12,
          radius: 4,
          arm: 6,
          fullArm: 10,
        },
        shapes: [
          {
            shape: "corners",
            x: -12,
            y: -12,
            width: 24,
            height: 24,
            corner: 4,
            arm: 10,
            line: "#ffd700",
            lineWidth: 2,
          },
        ],
      },
      {
        shape: "rectangle",
        x: 16,
        y: 16,
        width: 32,
        height: 32,
        corner: 4,
        line: "#ffffff",
        lineWidth: 2,
        dash: [16, 100],
        dashOffset: 0,
        blend: "add",
        shadow: { color: "#ffd700", blur: 6 },
        clip: { x: 14, y: 14, width: 36, height: 36 },
      },
      {
        shape: "rectangle",
        x: 16,
        y: 16,
        width: 32,
        height: 32,
        corner: 4,
        blend: "add",
        fill: {
          kind: "linear",
          x0: 16,
          y0: 16,
          x1: 48,
          y1: 32,
          stops: [
            { offset: 0, color: "#ffffff", opacity: 0 },
            { offset: 0.5, color: "#ffffff", opacity: 0.34 },
            { offset: 1, color: "#ffffff", opacity: 0 },
          ],
        },
      },
    ]);

    // Warm unbatched Graphics shader (used by multi-opening dark sheets exceeding Pixi's batch limit).
    const unbatchedGfx = new Graphics()
      .rect(0, 0, 16, 16)
      .fill({ color: "#000000", alpha: 0.4 });
    unbatchedGfx.context.batchMode = "no-batch";

    // Unbind GlMeshAdaptor's shared shader from BoxLayer's temporary textures before BoxLayer is destroyed.
    const unbindGeo = new MeshGeometry({
      positions: new Float32Array([0, 0, 1, 0, 1, 1]),
      uvs: new Float32Array([0, 0, 1, 0, 1, 1]),
      indices: new Uint32Array([0, 1, 2]),
    });
    unbindGeo.batchMode = "no-batch";
    const unbindMesh = new Mesh({
      geometry: unbindGeo,
      texture: Texture.WHITE,
    });

    scratch.addChild(
      normalSprite,
      addSprite,
      maskedContainer,
      boxLayer.container,
      unbatchedGfx,
      unbindMesh,
      warmText,
    );
    if (!renderer.context.isLost) {
      renderer.render({ container: scratch, target: scratchRt });
    }
  } finally {
    // Detach shared motion filters before destroying temporary sprites so pooled filters stay intact.
    for (const sp of filteredSprites) sp.filters = [];
    boxLayer.destroy();
    warmText.destroy();
    scratch.destroy({ children: true });
    scratchRt.destroy(true);
  }
}
