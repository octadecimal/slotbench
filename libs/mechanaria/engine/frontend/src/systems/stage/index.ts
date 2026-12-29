import type { ReferenceTarget } from "mechanaria-engine-core/contract";
import type { Clock } from "mechanaria-engine-core/systems/clock";
import type { Assets } from "mechanaria-engine-core/systems/frontend/assets";
import {
  elementFinder,
  runStage,
  type StageRun,
} from "mechanaria-engine-core/systems/frontend/stage";
import { Container, WebGLRenderer } from "pixi.js";
import { fitScene, type Scene } from "../../scene/index.ts";
import { buildScene } from "./build-scene.ts";
import type { CanvasCorners } from "./drawn-part.ts";
import { loadTextures } from "./textures.ts";

export type { CanvasCorners };

export interface StageOptions {
  /** The stage fills it, at the size that the page gives it. */
  readonly canvas: HTMLCanvasElement;
  readonly clock: Clock;
  /** Must hold every image of the scenes. */
  readonly assets: Assets;
  /** Every scene that can be brought on, by the id that the game uses. */
  readonly scenes: Readonly<Record<string, Scene>>;
  /** The scenes that are on stage from the start, front first. */
  readonly onStage: readonly string[];
  /** A scene's starting look, when it starts away from normal. */
  readonly initialLooks?: ReadonlyMap<string, string>;
  /** Called after the stage renders, including on resize and context restoration. */
  readonly afterDraw?: () => void;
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
    scenes,
    onStage,
    initialLooks,
    afterDraw,
  }: StageOptions,
  taken: (() => void)[],
): Promise<Omit<PageStage, "stop">> {
  const { textures, reelMasks, close } = await loadTextures(
    Object.values(scenes),
    assets,
  );
  taken.push(close);
  if (used.has(canvas)) {
    throw new Error(
      "The canvas has had a stage, and the browser draws for one only. Give the next stage a new canvas.",
    );
  }
  used.add(canvas);
  const renderer = await createRenderer(canvas);
  let stopped = false;
  taken.push(() => {
    stopped = true;
    renderer.destroy();
  });
  const root = new Container();

  let waiting = false;
  const draw = () => {
    waiting = false;
    if (stopped) return;
    renderer.render(root);
    if (afterDraw && !renderer.context.isLost) afterDraw();
  };
  // Draws once for everything that changes together, before the page is shown.
  const changed = () => {
    if (waiting) return;
    waiting = true;
    queueMicrotask(() => {
      if (waiting) draw();
    });
  };

  // The browser may take the graphics away for a while, and phones often do. What it
  // gives back is blank. Pixi listens first, so it is ready to draw again by now.
  canvas.addEventListener("webglcontextrestored", changed);
  taken.push(() => canvas.removeEventListener("webglcontextrestored", changed));

  const portrait =
    canvas.clientWidth > 0 && canvas.clientHeight > canvas.clientWidth;
  const built = new Map(
    Object.entries(scenes).map(([id, scene]) => {
      const maskId = scene.reelClip?.imageId;
      return [
        id,
        {
          fillsSafeArea: scene.portrait !== undefined,
          built: buildScene(
            scene,
            textures,
            changed,
            maskId === undefined ? undefined : reelMasks.get(maskId),
            portrait,
          ),
        },
      ] as const;
    }),
  );
  const element = elementFinder(
    new Map([...built].map(([id, { built }]) => [id, built.elements])),
  );

  const fit = () => {
    const { clientWidth: width, clientHeight: height } = canvas;
    // A canvas that is not shown has no size, and WebGL needs one.
    renderer.resize(Math.max(1, width), Math.max(1, height), devicePixelRatio);
    if (width === 0 || height === 0) return;
    const turned = [...built.values()].filter(({ built }) =>
      built.turn(height > width),
    );
    for (const { fillsSafeArea, built: scene } of built.values()) {
      const { size, safeArea } = scene.layout;
      const { scale, x, y } = fitScene(
        { width, height },
        size,
        fillsSafeArea ? safeArea : undefined,
      );
      const { container } = scene;
      container.scale.set(scale);
      container.position.set(x, y);
    }
    changed();
    for (const { built } of turned) built.layoutChanged();
  };
  fit();
  const resizes = new ResizeObserver(fit);
  taken.push(() => resizes.disconnect());
  resizes.observe(canvas);

  const media =
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-reduced-motion: reduce)")
      : undefined;
  let reduced = media?.matches ?? false;
  if (media) {
    const onMotionChange = (event: MediaQueryListEvent) => {
      reduced = event.matches;
    };
    media.addEventListener("change", onMotionChange);
    taken.push(() => media.removeEventListener("change", onMotionChange));
  }

  const stage = runStage({
    element,
    clock,
    scenes: Object.keys(scenes),
    onStage,
    reducedMotion: () => reduced,
    ...(initialLooks && { initialLooks }),
    looks: new Map(
      Object.entries(scenes).map(([id, scene]) => [
        id,
        new Set(scene.looks?.keys()),
      ]),
    ),
    showLook(id, look) {
      built.get(id)?.built.setLook(look);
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

  // Ends its motions, so that the clock can rest.
  taken.push(() => stage.running.snap());

  return {
    ...stage,
    draw() {
      draw();
      if (!stopped && renderer.context.isLost) {
        throw new Error("The browser has taken the graphics context away.");
      }
    },
    corners(reference) {
      if (stopped || !("element" in reference)) return undefined;
      return built
        .get(reference.scene)
        ?.built.elements.get(reference.element)
        ?.corners(root);
    },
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
      antialias: true,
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
