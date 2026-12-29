import { BuiltScene } from "@slotbench/scene";
import { createStandInClock } from "mechanaria-engine-core/systems/clock";
import type { Assets } from "mechanaria-engine-core/systems/frontend/assets";
import type { SymbolNode } from "mechanaria-engine-core/systems/frontend/stage";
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
    symbolMotionProof: {
      readonly stage: PageStage;
      readonly cell: (col: number, row: number) => SymbolNode;
      readonly stopSpin: (columns: readonly number[]) => void;
      readonly moveReel: (col: number, dy: number) => void;
      readonly advance: (ms: number) => void;
      readonly draw: () => void;
      readonly pixelAt: (
        x: number,
        y: number,
      ) => readonly [number, number, number];
      readonly redBounds: (
        xMin: number,
        xMax: number,
        yMin: number,
        yMax: number,
      ) => {
        readonly minX: number;
        readonly maxX: number;
        readonly minY: number;
        readonly maxY: number;
        readonly width: number;
        readonly height: number;
      } | null;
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

const canvas = document.querySelector("canvas");
if (!canvas) throw new Error("The page has no canvas.");

const bgV = makeVariant("bg-1", 640, 360, { pivot: { x: 0, y: 0 } });
// Overlay sits over x=150..210, y=50..90 (covering part of the area above cell (0,0)).
const overlayV = makeVariant("overlay-1", 60, 40, { pivot: { x: 0, y: 0 } });
// Frame sits at x=520..560, y=60..300 (right outside the opening's right edge).
const frameV = makeVariant("frame-1", 40, 240, { pivot: { x: 0, y: 0 } });
const cherryV = makeVariant("cherry-1", 100, 100);
// Shadow is wider and shifted left (pivot at x=120) so it extends well left of cell (0,0).
const shadowV = makeVariant("cherry-shadow-1", 160, 100, {
  pivot: { x: 120, y: 50 },
});

const motionDoc: MotionDocument = {
  schemaVersion: 1,
  rigs: [
    {
      target: { kind: "symbol", id: "cherry" },
      variant: cherryV,
      bones: [{ id: "root", name: "root", joint: { x: 50, y: 50 } }],
      parts: [
        {
          id: "body",
          pictureId: "cherry-1",
          region: { x: 0, y: 0, width: 100, height: 100 },
          mesh: {
            vertices: [
              [0, 0, [["root", 1]]],
              [100, 0, [["root", 1]]],
              [100, 100, [["root", 1]]],
              [0, 100, [["root", 1]]],
            ],
            indices: [0, 1, 2, 0, 2, 3],
          },
        },
      ],
    },
  ],
  clips: [
    {
      kind: "movement",
      id: "cherry-land",
      name: "land",
      target: { kind: "symbol", id: "cherry" },
      length: 300,
      strength: 1,
      hold: 0,
      easing: "even",
      whole: [
        { at: 0, pose: [0, 0, 0, 1, 1] },
        { at: 0.35, pose: [0, 12, 0, 1.25, 0.7] },
        { at: 1, pose: [0, 0, 0, 1, 1] },
      ],
      bones: [],
    },
    {
      kind: "movement",
      id: "cherry-grow",
      name: "grow",
      target: { kind: "symbol", id: "cherry" },
      length: 800,
      strength: 1,
      hold: 0,
      easing: "even",
      whole: [
        { at: 0, pose: [0, 0, 0, 1, 1] },
        { at: 0.5, pose: [0, 0, 0, 1.8, 1.8] },
        { at: 1, pose: [0, 0, 0, 1, 1] },
      ],
      bones: [],
    },
    {
      kind: "movement",
      id: "cherry-rise",
      name: "rise",
      target: { kind: "symbol", id: "cherry" },
      length: 800,
      strength: 1,
      hold: 0,
      easing: "even",
      whole: [
        { at: 0, pose: [0, 0, 0, 1, 1] },
        { at: 0.5, pose: [0, -60, 0, 1, 1] },
        { at: 1, pose: [0, 0, 0, 1, 1] },
      ],
      bones: [],
    },
    {
      kind: "effect",
      id: "game-sparkle",
      name: "game-sparkle",
      length: 300,
      place: { kind: "game" },
      recipe: {
        kind: "particles",
        emission: { kind: "burst", count: 4 },
        life: [150, 200],
        speed: [10, 20],
        angle: [0, 6.28],
        spread: [4, 4],
        drag: 0,
        gravity: 0,
        spin: [0, 0],
        size: [[0, 6]],
        opacity: [
          [0, 1],
          [1, 0],
        ],
        color: [[0, 0xffffff]],
        sprite: { kind: "picture", pictureId: "cherry-1" },
      },
    },
  ],
};
const checksum = await motionChecksum(motionDoc);

const rawScene = BuiltScene.parse({
  projectId: "sym-proof",
  sceneId: "sym-proof",
  state: "built",
  schemaVersion: 1,
  revisionId: "1",
  hierarchy: {
    roots: ["frame", "reel-area", "bg"],
    elements: [
      {
        id: "frame",
        name: "frame",
        kind: "frame",
        assetId: "frame-1",
        variantId: "frame-1",
      },
      {
        id: "reel-area",
        name: "reel area",
        kind: "group",
        children: ["overlay", "reels"],
      },
      {
        id: "overlay",
        name: "overlay",
        kind: "overlay",
        assetId: "overlay-1",
        variantId: "overlay-1",
      },
      { id: "reels", name: "cells", kind: "reels" },
      {
        id: "bg",
        name: "bg",
        kind: "background",
        assetId: "bg-1",
        variantId: "bg-1",
      },
    ],
  },
  layouts: {
    landscape: {
      size: { width: 640, height: 360 },
      safeArea: { x: 0, y: 0, width: 640, height: 360 },
      placements: {
        frame: place(520, 60),
        "reel-area": place(0, 0),
        overlay: place(150, 50),
        reels: place(0, 0),
        bg: place(0, 0),
      },
    },
  },
  grid: {
    opening: { x: 120, y: 80, width: 400, height: 200 },
    columns: 4,
    rows: 2,
    symbols: Array.from({ length: 8 }, () => "cherry"),
    symbolScale: 0.8,
  },
  symbols: [
    {
      id: "cherry",
      name: "Cherry",
      assetId: "cherry-1",
      variantId: "cherry-1",
      shadow: { assetId: "cherry-shadow-1", variantId: "cherry-shadow-1" },
    },
  ],
  variants: [bgV, overlayV, frameV, cherryV, shadowV],
  animation: {
    motion: checksum,
    pictures: [],
    fitted: [{ target: { kind: "symbol", id: "cherry" }, variant: "cherry-1" }],
  },
});

const scene = await loadSceneMotion(readScene(rawScene), motionDoc);
const pngs = new Map<string, Uint8Array<ArrayBuffer>>([
  ["bg-1", await solidPng(640, 360, "#102040")],
  ["overlay-1", await solidPng(60, 40, "#00cc44")],
  ["frame-1", await solidPng(40, 240, "#8800aa")],
  ["cherry-1", await solidPng(100, 100, "#ff2020")],
  ["cherry-shadow-1", await solidPng(160, 100, "#000000")],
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
  scenes: { "sym-proof": scene },
  onStage: ["sym-proof"],
});

const area = stage.system.element({ scene: "sym-proof", element: "reels" });
const cells = area.grid.cells.map((col, column) =>
  col.map((box, row) => {
    const node = area
      .reel(column)
      .attachSymbol(
        { x: box.x + box.width / 2, y: box.y + box.height / 2 },
        row,
      );
    node.show("cherry");
    return node;
  }),
);
stage.draw();

function readCanvasPixel(
  x: number,
  y: number,
): readonly [number, number, number] {
  const ctx = new OffscreenCanvas(canvas!.width, canvas!.height).getContext(
    "2d",
  )!;
  ctx.drawImage(canvas!, 0, 0);
  const scale = canvas!.width / canvas!.clientWidth;
  const [r, g, b] = ctx.getImageData(
    Math.round(x * scale),
    Math.round(y * scale),
    1,
    1,
  ).data;
  return [r!, g!, b!];
}

function measureRedBounds(
  xMin: number,
  xMax: number,
  yMin: number,
  yMax: number,
) {
  const ctx = new OffscreenCanvas(canvas!.width, canvas!.height).getContext(
    "2d",
  )!;
  ctx.drawImage(canvas!, 0, 0);
  const scale = canvas!.width / canvas!.clientWidth;
  const sx = Math.max(0, Math.floor(xMin * scale));
  const sy = Math.max(0, Math.floor(yMin * scale));
  const sw = Math.min(canvas!.width - sx, Math.ceil((xMax - xMin) * scale));
  const sh = Math.min(canvas!.height - sy, Math.ceil((yMax - yMin) * scale));
  const data = ctx.getImageData(sx, sy, sw, sh).data;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let py = 0; py < sh; py += 1) {
    for (let px = 0; px < sw; px += 1) {
      const i = (py * sw + px) * 4;
      if (data[i]! > 200 && data[i + 1]! < 80 && data[i + 2]! < 80) {
        const cx = (sx + px) / scale;
        const cy = (sy + py) / scale;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;
      }
    }
  }
  if (!Number.isFinite(minX)) return null;
  return {
    minX,
    maxX,
    minY,
    maxY,
    width: maxX - minX + 1,
    height: maxY - minY + 1,
  };
}

window.symbolMotionProof = {
  stage,
  cell: (col, row) => cells[col]![row]!,
  stopSpin(columns) {
    area.stopSymbolClips({ columns });
  },
  moveReel(col, dy) {
    area.reel(col).move(0, dy);
  },
  advance(ms) {
    clock.advance(ms);
  },
  draw() {
    stage.draw();
  },
  pixelAt(x, y) {
    stage.draw();
    return readCanvasPixel(x, y);
  },
  redBounds(xMin, xMax, yMin, yMax) {
    stage.draw();
    return measureRedBounds(xMin, xMax, yMin, yMax);
  },
};
document.title = "Ready";
