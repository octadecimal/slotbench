// The demo scene twice, under two ids, and once with its reel area moved and at half
// its size. The test drives the stage from outside.
import pocketTable from "mechanaria-pocket-lines/scene/scene.json" with { type: "json" };
import {
  loadSceneMotion,
  motionChecksum,
  type MotionDocument,
} from "mechanaria-engine-frontend/motion";
import { readScene } from "mechanaria-engine-frontend/scene";
import type { Clock } from "mechanaria-engine-core/systems/clock";
import type { Assets } from "mechanaria-engine-core/systems/frontend/assets";
import { createAssets } from "mechanaria-engine-frontend/systems/assets";
import { createClock } from "mechanaria-engine-frontend/systems/clock";
import {
  buildSymbolBlur,
  createStage,
  type PageStage,
  type StageOptions,
} from "mechanaria-engine-frontend/systems/stage";
import manifest from "mechanaria-pocket-lines/assets/manifest.json" with { type: "json" };

declare global {
  interface Window {
    stage: PageStage;
    clock: Clock;
    stageDraws: number;
    openStage: (
      canvas: HTMLCanvasElement,
      change?: Partial<StageOptions>,
    ) => Promise<PageStage>;
    openMarkerStage: (
      canvas: HTMLCanvasElement,
      afterDraw: () => void,
    ) => Promise<{ readonly stage: PageStage; readonly stop: () => void }>;
    openBlurProofStage?: (
      canvas: HTMLCanvasElement,
      bgHex: string,
      symHex: string,
    ) => Promise<{
      readonly samplePoint: [number, number];
      readonly rollBlur: (blur: number) => void;
      readonly measureSmearStep: () => Promise<{
        readonly maxAlphaStep: number;
        readonly centerAlpha: number;
        readonly centerRgb: readonly [number, number, number];
        readonly fullTileTopAlpha: number;
        readonly fullTileBottomAlpha: number;
      }>;
      readonly stop: () => void;
    }>;
    images: Assets;
  }
}

const canvas = document.querySelector("canvas");
if (!canvas) throw new Error("The page has no canvas.");
const clock = createClock().system;
const assets = createAssets(
  manifest,
  new URL("../pocket-lines/assets/", location.href).href,
);
await assets.load();
const scene = readScene(pocketTable);
const moved = structuredClone(pocketTable);
const { placements } = moved.layouts.landscape;
placements["reel-area"].position = { x: 50, y: 20 };
Object.assign(placements["reel-cells"], { scaleX: 0.5, scaleY: 0.5 });
const turned = structuredClone(moved);
Object.assign(turned.layouts.landscape.placements["reel-area"], {
  position: { x: 450, y: 20 },
  rotation: Math.PI / 2,
});
const maskedDoc = structuredClone(pocketTable);
maskedDoc.layouts.landscape.placements["reel-frame"].visible = false;
const masked = readScene({
  ...maskedDoc,
  grid: { ...maskedDoc.grid, maskId: "reel-mask" },
});
const shiftedMaskedDoc = structuredClone(maskedDoc);
shiftedMaskedDoc.layouts.landscape.placements["reel-area"].position = {
  x: -500,
  y: 0,
};
const shiftedMasked = readScene({
  ...shiftedMaskedDoc,
  grid: { ...shiftedMaskedDoc.grid, maskId: "reel-mask" },
});

async function makeReelMaskPng() {
  const { width, height } = pocketTable.layouts.landscape.size;
  const { x, y, width: ow, height: oh } = pocketTable.grid.opening;
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("There is no 2D canvas.");
  context.fillStyle = "#000000";
  context.fillRect(0, 0, width, height);
  context.fillStyle = "#ffffff";
  context.fillRect(x, y, ow, oh);
  // Extends above the opening on reel 0.
  context.fillRect(x, y - 40, 160, 40);
  // Opaque cutout inside the opening on reel 0.
  context.fillStyle = "#000000";
  context.fillRect(x + 40, y + 70, 80, 80);
  const blob = await canvas.convertToBlob({ type: "image/png" });
  return new Uint8Array(await blob.arrayBuffer());
}

const maskPng = await makeReelMaskPng();
const stageAssets: Assets = {
  image: (id) => (id === "reel-mask" ? maskPng : assets.system.image(id)),
  sound: (id) => assets.system.sound(id),
};

window.clock = clock;
window.images = stageAssets;
window.openMarkerStage = async (targetCanvas, afterDraw) => {
  const localClock = createClock();
  const motionDoc: MotionDocument = {
    schemaVersion: 1,
    rigs: [],
    clips: [
      {
        kind: "sequence",
        id: "swap-seq",
        name: "swap",
        length: 600,
        markers: [{ name: "takeoff", at: 30 }],
        blocks: [],
      },
    ],
  };
  const checksum = await motionChecksum(motionDoc);
  const animatedDoc = structuredClone(pocketTable);
  animatedDoc.layouts.landscape.placements["bet-minus"].visible = false;
  const animatedScene = await loadSceneMotion(
    readScene({
      ...animatedDoc,
      animation: { motion: checksum, pictures: [], fitted: [] },
    }),
    motionDoc,
  );
  const localStage = await createStage({
    canvas: targetCanvas,
    clock: localClock.system,
    assets: stageAssets,
    scenes: { first: animatedScene },
    onStage: ["first"],
    afterDraw,
  });
  return {
    stage: localStage,
    stop() {
      localStage.stop();
      localClock.stop();
    },
  };
};
window.openStage = (canvas, change) =>
  createStage({
    canvas,
    clock,
    assets: stageAssets,
    scenes: {
      first: scene,
      second: scene,
      moved: readScene(moved),
      turned: readScene(turned),
      masked,
      maskedCopy: masked,
      shiftedMasked,
    },
    onStage: ["first", "second"],
    ...change,
  });
window.openBlurProofStage = async (targetCanvas, bgHex, symHex) => {
  const makeSolidPng = async (w: number, h: number, hex: string) => {
    const c = new OffscreenCanvas(w, h);
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = hex;
    ctx.fillRect(0, 0, w, h);
    const blob = await c.convertToBlob({ type: "image/png" });
    return new Uint8Array(await blob.arrayBuffer());
  };
  const doc = structuredClone(pocketTable);
  const bgVariant = doc.variants.find((v) => v.id === "table-1")!;
  const symSym = doc.symbols[0]!;
  const symVariant = doc.variants.find((v) => v.id === symSym.variantId)!;
  const bgSize = bgVariant.crop.source;
  const symSize = symVariant.crop.source;
  const bgBytes = await makeSolidPng(bgSize.width, bgSize.height, bgHex);
  const symBytes = await makeSolidPng(symSize.width, symSize.height, symHex);
  const symBitmap = await createImageBitmap(
    new Blob([symBytes], { type: "image/png" }),
  );
  const localClock = createClock();
  const customScene = readScene(doc);
  const bgAssetId = bgVariant.id;
  const symAssetIds = new Set(doc.symbols.map((s) => s.variantId));
  const localStage = await createStage({
    canvas: targetCanvas,
    clock: localClock.system,
    assets: {
      image: (id) =>
        id === bgAssetId
          ? bgBytes
          : symAssetIds.has(id)
            ? symBytes
            : stageAssets.image(id),
      sound: (id) => stageAssets.sound(id),
    },
    scenes: { [customScene.id]: customScene },
    onStage: [customScene.id],
  });
  const area = localStage.system.element({
    scene: customScene.id,
    element: "reel-cells",
  });
  const reel = area.reel(0);
  const sym = reel.attachSymbol({ x: 480, y: 370 }, 1);
  sym.show(symSym.id);
  localStage.draw();
  const samplePoint: [number, number] = [480, 370];
  return {
    samplePoint,
    rollBlur(blur: number) {
      reel.roll(0, { distance: 0, blur });
      localStage.draw();
    },
    async measureSmearStep() {
      // 1. Full-cell opaque square keeps full cover at top and bottom edges.
      const fullBuilt = buildSymbolBlur(
        symBitmap,
        symSize.width,
        symSize.height,
        20,
      );
      if (!fullBuilt) throw new Error("buildSymbolBlur returned undefined");
      const fullRaw = fullBuilt.texture.source.resource as Uint8Array;
      const fullMidX = Math.floor(fullBuilt.width / 2);
      const fullTileTopAlpha = fullRaw[fullMidX * 4 + 3]!;
      const fullTileBottomAlpha =
        fullRaw[((fullBuilt.height - 1) * fullBuilt.width + fullMidX) * 4 + 3]!;
      fullBuilt.texture.destroy(true);

      // 2. Padded opaque square (transparent top/bottom margin) verifies smooth smear.
      const padC = new OffscreenCanvas(symSize.width, symSize.height);
      const padCtx = padC.getContext("2d")!;
      const padY = Math.max(4, Math.floor(symSize.height / 8));
      padCtx.fillStyle = symHex;
      padCtx.fillRect(0, padY, symSize.width, symSize.height - padY * 2);
      const padBitmap = await createImageBitmap(padC);
      const built = buildSymbolBlur(
        padBitmap,
        symSize.width,
        symSize.height,
        20,
      );
      padBitmap.close();
      if (!built) throw new Error("buildSymbolBlur returned undefined");
      const raw = built.texture.source.resource as Uint8Array;
      const midX = Math.floor(built.width / 2);
      let maxAlphaStep = 0;
      for (let y = 1; y < built.height; y += 1) {
        const a0 = raw[(y * built.width + midX) * 4 + 3]!;
        const aPrev = raw[((y - 1) * built.width + midX) * 4 + 3]!;
        maxAlphaStep = Math.max(maxAlphaStep, Math.abs(a0 - aPrev));
      }
      const midIdx = (Math.floor(built.height / 2) * built.width + midX) * 4;
      const centerAlpha = raw[midIdx + 3]!;
      const centerRgb = [
        raw[midIdx]!,
        raw[midIdx + 1]!,
        raw[midIdx + 2]!,
      ] as const;
      built.texture.destroy(true);
      return {
        maxAlphaStep,
        centerAlpha,
        centerRgb,
        fullTileTopAlpha,
        fullTileBottomAlpha,
      };
    },
    stop() {
      symBitmap.close();
      localStage.stop();
      localClock.stop();
    },
  };
};
window.stageDraws = 0;
window.stage = await window.openStage(canvas, {
  afterDraw: () => {
    window.stageDraws += 1;
  },
});
document.title = "Ready";
