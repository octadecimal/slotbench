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
window.stageDraws = 0;
window.stage = await window.openStage(canvas, {
  afterDraw: () => {
    window.stageDraws += 1;
  },
});
document.title = "Ready";
