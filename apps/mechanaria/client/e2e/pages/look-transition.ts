import { BuiltScene } from "@slotbench/scene";
import {
  type Clock,
  type ClockFrame,
} from "mechanaria-engine-core/systems/clock";
import { assetManifestSchema } from "mechanaria-engine-core/systems/frontend/assets";
import { readScene } from "mechanaria-engine-frontend/scene";
import { createAssets } from "mechanaria-engine-frontend/systems/assets";
import {
  createStage,
  type PageStage,
} from "mechanaria-engine-frontend/systems/stage";

declare global {
  interface Window {
    lookProof: {
      readonly stage: PageStage;
      readonly sceneId: string;
      readonly advance: (ms: number) => void;
      readonly stepFrames: (count: number, stepMs: number) => void;
      readonly draws: () => number;
      readonly waitingListeners: () => number;
      readonly isMoving: () => boolean;
      readonly canvasPixels: () => {
        readonly width: number;
        readonly height: number;
        readonly data: number[];
      };
      readonly loseContext: () => boolean;
      readonly restoreContext: () => boolean;
      readonly decodes: () => number;
    };
  }
}

function createSteppableClock(defaultStepMs = 16) {
  let now = 0;
  let inFrame = false;
  let moving = false;
  const listeners = new Set<(now: number) => void>();
  const afters = new Set<(now: number) => void>();
  const timers = new Set<{ due: number; run: () => void }>();
  const movingObservers = new Set<(moving: boolean, atMs: number) => void>();
  const frameObservers = new Set<(frame: ClockFrame) => void>();

  const setMoving = (next: boolean) => {
    if (next === moving) return;
    moving = next;
    for (const obs of [...movingObservers]) obs(moving, now);
  };

  const runFrame = (nextNow: number) => {
    now = nextNow;
    for (const t of [...timers]) {
      if (t.due <= now) {
        timers.delete(t);
        t.run();
      }
    }
    inFrame = true;
    const frameMoving = listeners.size > 0;
    for (const run of [...listeners]) {
      if (listeners.has(run)) run(now);
    }
    inFrame = false;
    const pending = [...afters];
    afters.clear();
    for (const run of pending) run(now);
    for (const obs of [...frameObservers]) {
      obs({ startMs: now, endMs: now, moving: frameMoving, rafTime: now });
    }
    if (listeners.size === 0) setMoving(false);
  };

  const system: Clock = {
    now: () => now,
    after(ms, run) {
      const entry = { due: now + Math.max(0, ms), run };
      timers.add(entry);
      return () => void timers.delete(entry);
    },
    eachFrame(run) {
      const wrapped = (time: number) => run(time);
      listeners.add(wrapped);
      setMoving(true);
      return () => {
        listeners.delete(wrapped);
        if (listeners.size === 0 && !inFrame) setMoving(false);
      };
    },
    afterFrame(run) {
      if (!inFrame) return undefined;
      afters.add(run);
      return () => void afters.delete(run);
    },
    observeFrames(run) {
      frameObservers.add(run);
      return () => void frameObservers.delete(run);
    },
    observeMoving(run) {
      movingObservers.add(run);
      return () => void movingObservers.delete(run);
    },
  };

  return {
    system,
    waiting: () => listeners.size + timers.size,
    advance(ms: number) {
      const target = now + ms;
      while (now + defaultStepMs < target - 1e-6) {
        runFrame(now + defaultStepMs);
      }
      runFrame(target);
    },
    stepFrames(count: number, stepMs: number) {
      for (let i = 0; i < count; i++) {
        runFrame(now + stepMs);
      }
    },
  };
}

let decodeCount = 0;
const origDecode = window.createImageBitmap.bind(window);
window.createImageBitmap = ((...args: Parameters<typeof createImageBitmap>) => {
  decodeCount += 1;
  return origDecode(...args);
}) as typeof createImageBitmap;

const params = new URLSearchParams(location.search);
const mode = params.get("mode") ?? "sample-six";
const stepMs = Number(params.get("step") ?? "16");

const canvas = document.querySelector("canvas");
if (!canvas) throw new Error("The page has no canvas.");

const sceneUrl = new URL(
  "../../../../../libs/mechanaria/games/sample-six/scene/scene.json",
  import.meta.url,
);
const manifestUrl = new URL(
  "../../../../../libs/mechanaria/games/sample-six/assets/manifest.json",
  import.meta.url,
);
const rawScene = (await (await fetch(sceneUrl)).json()) as Record<
  string,
  unknown
>;
const rawManifest = (await (await fetch(manifestUrl)).json()) as unknown;

const doc = BuiltScene.parse(rawScene);
const manifest = assetManifestSchema.parse(rawManifest);
if (mode === "tint-only") {
  doc.looks = [
    {
      id: "second",
      name: "Second",
      tints: {
        "game-background": "#7a90c8",
        "reel-board": "#9ab2dc",
      },
    },
  ];
} else if (mode === "bg-only") {
  const existing = doc.looks?.[0];
  doc.looks = [
    {
      id: "second",
      name: "Second",
      pictures: {
        "game-background":
          existing?.pictures?.["game-background"] ?? "game-background-second",
      },
      portraitPictures: {
        "game-background":
          existing?.portraitPictures?.["game-background"] ??
          "game-background-second-upright",
      },
    },
  ];
} else if (mode === "multi-look") {
  const makeSolidBgUrl = async (
    width: number,
    height: number,
    fill: string,
  ) => {
    const off = new OffscreenCanvas(width, height);
    const ctx = off.getContext("2d")!;
    ctx.fillStyle = fill;
    ctx.fillRect(0, 0, width, height);
    const blob = await off.convertToBlob({ type: "image/png" });
    return URL.createObjectURL(blob);
  };
  const mainBg = doc.variants.find((v) => v.id === "game-background-1")!;
  const portBg =
    doc.variants.find(
      (v) => v.id === doc.layouts.portrait?.pictures?.["game-background"],
    ) ?? mainBg;
  const thirdLandUrl = await makeSolidBgUrl(
    mainBg.crop.output.width,
    mainBg.crop.output.height,
    "#9c5a3c",
  );
  const thirdPortUrl = await makeSolidBgUrl(
    portBg.crop.output.width,
    portBg.crop.output.height,
    "#9c5a3c",
  );
  manifest.images["game-background-third"] = {
    levels: [{ file: thirdLandUrl }],
  };
  manifest.images["game-background-third-portrait"] = {
    levels: [{ file: thirdPortUrl }],
  };
  doc.variants.push(
    {
      ...mainBg,
      id: "game-background-third",
    },
    {
      ...portBg,
      id: "game-background-third-portrait",
    },
  );
  const existing = doc.looks?.[0];
  doc.looks = [
    ...(existing ? [existing] : []),
    {
      id: "third-tint",
      name: "Third tint",
      tints: {
        "game-background": "#4a3c78",
        "reel-board": "#7c6aa8",
      },
    },
    {
      id: "third-bg",
      name: "Third background",
      pictures: {
        "game-background": "game-background-third",
      },
      portraitPictures: {
        "game-background": "game-background-third-portrait",
      },
      tints: {
        "reel-board": "#c04040",
      },
    },
    {
      id: "fourth",
      name: "Fourth",
      tints: {
        "game-background": "#2c6b5a",
        "reel-board": "#5d9e8e",
      },
    },
  ];
}

const scene = readScene(doc);
const assets = createAssets(manifest, manifestUrl.href);
await assets.load();

const clock = createSteppableClock(stepMs);
let draws = 0;
const stage = await createStage({
  canvas,
  clock: clock.system,
  assets: assets.system,
  scenes: { [scene.id]: scene },
  onStage: [scene.id],
  afterDraw: () => {
    draws += 1;
  },
});

// Place rest symbols on the reels so the full Sample Six scene is shown.
const reels = stage.system.element({ scene: scene.id, element: "reel-cells" });
const { cells, rest } = reels.grid;
for (const [col, columnCells] of cells.entries()) {
  const part = reels.reel(col);
  for (const [row, cell] of columnCells.entries()) {
    const id = rest[col]?.[row];
    if (id && reels.grid.symbols.has(id)) {
      part
        .attachSymbol({
          x: cell.x + cell.width / 2,
          y: cell.y + cell.height / 2,
        })
        .show(id);
    }
  }
}
stage.draw();

let loseExt: WEBGL_lose_context | null = null;
const getLoseExt = () => {
  if (loseExt) return loseExt;
  const gl =
    canvas.getContext("webgl2") ??
    canvas.getContext("webgl") ??
    canvas.getContext("experimental-webgl");
  if (gl && "getExtension" in gl) {
    loseExt = gl.getExtension("WEBGL_lose_context");
  }
  return loseExt;
};

window.lookProof = {
  stage,
  sceneId: scene.id,
  advance: (ms) => {
    clock.advance(ms);
    stage.draw();
  },
  stepFrames: (count, dt) => {
    clock.stepFrames(count, dt);
    stage.draw();
  },
  draws: () => draws,
  waitingListeners: () => clock.waiting(),
  isMoving: () => stage.meter.isMoving(),
  canvasPixels: () => {
    stage.draw();
    const off = new OffscreenCanvas(canvas.width, canvas.height);
    const ctx = off.getContext("2d")!;
    ctx.drawImage(canvas, 0, 0);
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    return { width: img.width, height: img.height, data: Array.from(img.data) };
  },
  loseContext: () => {
    const ext = getLoseExt();
    if (!ext) return false;
    ext.loseContext();
    return true;
  },
  restoreContext: () => {
    const ext = getLoseExt();
    if (!ext) return false;
    ext.restoreContext();
    return true;
  },
  decodes: () => decodeCount,
};

document.title = "Ready";
