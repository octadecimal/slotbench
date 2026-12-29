import { BuiltScene } from "@slotbench/scene";
import { createStandInClock } from "mechanaria-engine-core/systems/clock";
import type { Assets } from "mechanaria-engine-core/systems/frontend/assets";
import {
  loadSceneMotion,
  motionChecksum,
  type MotionDocument,
} from "mechanaria-engine-frontend/motion";
import { readScene } from "mechanaria-engine-frontend/scene";
import {
  createStage,
  type PageStage,
} from "mechanaria-engine-frontend/systems/stage";

declare global {
  interface Window {
    motionProof: {
      readonly stage: PageStage;
      readonly advance: (ms: number) => void;
      readonly draw: () => void;
      readonly pixelAt: (
        x: number,
        y: number,
      ) => readonly [number, number, number];
      readonly pixelNow: (
        x: number,
        y: number,
      ) => readonly [number, number, number];
    };
  }
}

async function solidPng(
  width: number,
  height: number,
  color: string,
): Promise<Uint8Array<ArrayBuffer>> {
  const off = new OffscreenCanvas(width, height);
  const ctx = off.getContext("2d")!;
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, width, height);
  const blob = await off.convertToBlob({ type: "image/png" });
  return new Uint8Array(await blob.arrayBuffer());
}

const place = (x: number, y: number, more: object = {}) => ({
  position: { x, y },
  scaleX: 1,
  scaleY: 1,
  rotation: 0,
  visible: true,
  opacity: 1,
  ...more,
});

const makeVariant = (
  id: string,
  width: number,
  height: number,
  more: object = {},
) => ({
  id,
  assetId: id,
  sourceId: `${id}-src`,
  crop: {
    source: { width, height },
    region: { x: 0, y: 0, width, height },
    output: { width, height },
  },
  pivot: { x: width / 2, y: height / 2 },
  ...more,
});

function boxRig(
  elementId: string,
  variant: BuiltScene["variants"][number],
): MotionDocument["rigs"][number] {
  const { width: w, height: h } = variant.crop.output;
  return {
    target: { kind: "element", id: elementId },
    variant,
    bones: [{ id: "root", name: "root", joint: { x: w / 2, y: h / 2 } }],
    parts: [
      {
        id: "body",
        pictureId: variant.id,
        region: { x: 0, y: 0, width: w, height: h },
        mesh: {
          vertices: [
            [0, 0, [["root", 1]]],
            [w, 0, [["root", 1]]],
            [w, h, [["root", 1]]],
            [0, h, [["root", 1]]],
          ],
          indices: [0, 1, 2, 0, 2, 3],
        },
      },
    ],
  };
}

const mode = new URLSearchParams(location.search).get("mode") ?? "prop-layers";
const canvas = document.querySelector("canvas");
if (!canvas) throw new Error("The page has no canvas.");

const heroOld = makeVariant("hero-old", 80, 80, { assetId: "hero" });
const heroNew = makeVariant("hero-new", 80, 80, { assetId: "hero" });
const heroPort = makeVariant("hero-port", 80, 80, { assetId: "hero" });
const heroBonus = makeVariant("hero-bonus", 80, 80, { assetId: "hero" });
const sidekickOld = makeVariant("sidekick-old", 80, 80, {
  assetId: "sidekick",
});
const bgOld = makeVariant("bg-old", 640, 360, {
  assetId: "bg",
  pivot: { x: 0, y: 0 },
});
const bgNew = makeVariant("bg-new", 640, 360, {
  assetId: "bg",
  pivot: { x: 0, y: 0 },
});
const bgPort = makeVariant("bg-port", 360, 640, {
  assetId: "bg",
  pivot: { x: 0, y: 0 },
});
const frameOld = makeVariant("frame-old", 80, 80, { assetId: "frame" });
const frameNew = makeVariant("frame-new", 80, 80, { assetId: "frame" });
const fgOld = makeVariant("fg-old", 80, 80, {
  assetId: "fg",
  maskId: "fg-mask-old",
});
const fgNew = makeVariant("fg-new", 80, 80, {
  assetId: "fg",
  maskId: "fg-mask-new",
});

const shiftClip = (
  id: string,
  name: string,
  elementId: string,
  dx: number,
  dy: number,
  length = 1200,
): MotionDocument["clips"][number] => ({
  kind: "movement",
  id,
  name,
  target: { kind: "element", id: elementId },
  length,
  hold: 0,
  strength: 1,
  easing: "even",
  whole: [
    { at: 0, pose: [0, 0, 0, 1, 1] },
    { at: 1, pose: [dx, dy, 0, 1, 1] },
  ],
  bones: [],
});

const isPropLayers = mode === "prop-layers";
const isRiggedLook = mode === "rigged-look";
const motionDoc: MotionDocument = {
  schemaVersion: 1,
  rigs: [
    boxRig("hero", heroOld),
    ...(isRiggedLook
      ? [boxRig("hero", heroBonus), boxRig("sidekick", sidekickOld)]
      : []),
    boxRig("bg", bgOld),
    boxRig("frame", frameOld),
    boxRig("fg", fgOld),
  ],
  clips: [
    shiftClip("hero-rise", "rise", "hero", 0, -160, 1200),
    ...(isRiggedLook
      ? [shiftClip("sidekick-rise", "rise", "sidekick", 0, -160, 1200)]
      : []),
    shiftClip("bg-shift", "shift", "bg", 100, 0, 1200),
    shiftClip("frame-shift", "shift", "frame", 100, 0, 1200),
    shiftClip("fg-shift", "shift", "fg", 100, 0, 1200),
  ],
};
const checksum = await motionChecksum(motionDoc);

const rawScene = BuiltScene.parse({
  projectId: "proof",
  sceneId: "proof",
  state: "built",
  schemaVersion: 1,
  revisionId: "1",
  hierarchy: {
    roots: [
      "fg",
      "frame",
      ...(isRiggedLook ? ["sidekick"] : []),
      "hero",
      "reels",
      "bg",
    ],
    elements: [
      {
        id: "fg",
        name: "fg",
        kind: "foreground",
        assetId: "fg",
        variantId: isPropLayers ? "fg-new" : "fg-old",
      },
      {
        id: "frame",
        name: "frame",
        kind: "frame",
        assetId: "frame",
        variantId: isPropLayers ? "frame-new" : "frame-old",
      },
      ...(isRiggedLook
        ? [
            {
              id: "sidekick",
              name: "sidekick",
              kind: "prop" as const,
              assetId: "sidekick",
              variantId: "sidekick-old",
              children: ["sidekick-art"],
            },
            {
              id: "sidekick-art",
              name: "artwork",
              kind: "artwork" as const,
            },
          ]
        : []),
      {
        id: "hero",
        name: "hero",
        kind: "prop",
        assetId: "hero",
        variantId: isPropLayers ? "hero-new" : "hero-old",
        children: ["hero-art"],
      },
      { id: "hero-art", name: "artwork", kind: "artwork" },
      { id: "reels", name: "cells", kind: "reels" },
      {
        id: "bg",
        name: "bg",
        kind: "background",
        assetId: "bg",
        variantId: isPropLayers ? "bg-new" : "bg-old",
      },
    ],
  },
  layouts: {
    landscape: {
      size: { width: 640, height: 360 },
      safeArea: { x: 0, y: 0, width: 640, height: 360 },
      placements: {
        fg: place(520, 180),
        frame: place(360, 180),
        ...(isRiggedLook
          ? {
              sidekick: place(260, 260),
              "sidekick-art": place(0, 0),
            }
          : {}),
        hero: place(160, 260),
        "hero-art": place(0, 0),
        reels: place(0, 0),
        bg: place(0, 0),
      },
    },
    portrait: {
      size: { width: 360, height: 640 },
      safeArea: { x: 0, y: 0, width: 360, height: 640 },
      pictures: { hero: "hero-port", bg: "bg-port" },
      placements: {
        fg: place(280, 500),
        frame: place(180, 500),
        ...(isRiggedLook
          ? {
              sidekick: place(260, 320),
              "sidekick-art": place(0, 0),
            }
          : {}),
        hero: place(180, 320),
        "hero-art": place(0, 0),
        reels: place(0, 0),
        bg: place(0, 0),
      },
    },
  },
  grid: {
    opening: { x: 20, y: 20, width: 60, height: 60 },
    columns: 1,
    rows: 1,
    symbols: ["sun"],
  },
  looks: [
    {
      id: "bonus",
      name: "Bonus",
      pictures: { hero: "hero-bonus" },
    },
  ],
  variants: [
    ...(isPropLayers ? [heroNew] : [heroOld]),
    heroPort,
    heroBonus,
    ...(isRiggedLook ? [sidekickOld] : []),
    ...(isPropLayers ? [bgNew, frameNew, fgNew] : [bgOld, frameOld, fgOld]),
    bgPort,
  ],
  animation: {
    motion: checksum,
    pictures: isPropLayers ? ["hero-old"] : [],
    fitted: [
      {
        target: { kind: "element", id: "hero" },
        variant: "hero-old",
        ...(isPropLayers && { kept: "hero-new" }),
      },
      ...(isRiggedLook
        ? [
            {
              target: { kind: "element" as const, id: "hero" },
              variant: "hero-bonus",
            },
            {
              target: { kind: "element" as const, id: "sidekick" },
              variant: "sidekick-old",
            },
          ]
        : []),
      { target: { kind: "element", id: "bg" }, variant: "bg-old" },
      { target: { kind: "element", id: "frame" }, variant: "frame-old" },
      { target: { kind: "element", id: "fg" }, variant: "fg-old" },
    ],
  },
});

const scene = await loadSceneMotion(readScene(rawScene), motionDoc);
const pngs = new Map<string, Uint8Array<ArrayBuffer>>([
  ["hero-old", await solidPng(80, 80, "#ff0000")],
  ["hero-new", await solidPng(80, 80, "#ffff00")],
  ["hero-port", await solidPng(80, 80, "#00ccff")],
  ["hero-bonus", await solidPng(80, 80, "#ff8800")],
  ["sidekick-old", await solidPng(80, 80, "#00aa00")],
  ["bg-old", await solidPng(640, 360, "#101820")],
  ["bg-new", await solidPng(640, 360, "#0044ff")],
  ["bg-port", await solidPng(360, 640, "#101820")],
  ["frame-old", await solidPng(80, 80, "#333333")],
  ["frame-new", await solidPng(80, 80, "#00aa00")],
  ["fg-old", await solidPng(80, 80, "#444444")],
  ["fg-new", await solidPng(80, 80, "#dd00dd")],
  ["fg-mask-old", await solidPng(80, 80, "#ffffff")],
  ["fg-mask-new", await solidPng(80, 80, "#ffffff")],
]);
const assets: Assets = {
  image: (id) => {
    const bytes = pngs.get(id);
    if (!bytes) throw new Error(`Missing test image "${id}".`);
    return bytes;
  },
  sound: (id) => {
    throw new Error(`Missing test sound "${id}".`);
  },
};

const clock = createStandInClock();
const stage = await createStage({
  canvas,
  clock: clock.system,
  assets,
  scenes: { proof: scene },
  onStage: ["proof"],
});
stage.draw();

function readCanvasPixel(
  canvas: HTMLCanvasElement,
  x: number,
  y: number,
): readonly [number, number, number] {
  const ctx = new OffscreenCanvas(canvas.width, canvas.height).getContext(
    "2d",
  )!;
  ctx.drawImage(canvas, 0, 0);
  const scale = canvas.width / canvas.clientWidth;
  const [r, g, b] = ctx.getImageData(
    Math.round(x * scale),
    Math.round(y * scale),
    1,
    1,
  ).data;
  return [r!, g!, b!];
}

window.motionProof = {
  stage,
  advance(ms) {
    clock.advance(ms);
  },
  draw() {
    stage.draw();
  },
  pixelAt(x, y) {
    stage.draw();
    return readCanvasPixel(canvas, x, y);
  },
  pixelNow(x, y) {
    return readCanvasPixel(canvas, x, y);
  },
};
document.title = "Ready";
