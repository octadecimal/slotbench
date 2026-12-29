import { BuiltScene } from "@slotbench/scene";
import { createStandInClock } from "mechanaria-engine-core/systems/clock";
import type { Assets } from "mechanaria-engine-core/systems/frontend/assets";
import type { SymbolNode } from "mechanaria-engine-core/systems/frontend/stage";
import {
  loadSceneMotion,
  motionChecksum,
  type MotionDocument,
} from "mechanaria-engine-frontend/motion";
import { readScene, type Scene } from "mechanaria-engine-frontend/scene";
import {
  createClock,
  type PageClock,
} from "mechanaria-engine-frontend/systems/clock";
import {
  createStage,
  type PageStage,
} from "mechanaria-engine-frontend/systems/stage";

async function fetchSceneJson(name: "pocket-lines" | "sample-six") {
  const res = await fetch(`/e2e/scene-json/${name}.json`);
  if (!res.ok) throw new Error(`Failed to load ${name} scene JSON.`);
  return BuiltScene.parse(await res.json());
}

async function loadRealGameAssets(name: "pocket-lines" | "sample-six") {
  const manifestRes = await fetch(`/e2e/game-assets/${name}/manifest.json`);
  if (!manifestRes.ok) throw new Error(`Failed to load ${name} manifest.`);
  const manifest = (await manifestRes.json()) as {
    images: Record<string, { levels: { file: string }[] }>;
  };
  await Promise.all(
    Object.entries(manifest.images).map(async ([id, entry]) => {
      const file = entry.levels[0]?.file;
      if (!file) return;
      const res = await fetch(`/e2e/game-assets/${name}/${file}`);
      if (!res.ok) throw new Error(`Failed to load ${name} asset ${file}`);
      pngs.set(id, new Uint8Array(await res.arrayBuffer()));
    }),
  );
}

declare global {
  interface Window {
    stageGlowProof: {
      readonly stage: PageStage;
      readonly canvas: HTMLCanvasElement;
      readonly cell: (col: number, row: number) => SymbolNode | undefined;
      readonly replaceCell: (
        sceneId: string,
        elementId: string,
        col: number,
        row: number,
        symbolId?: string,
      ) => void;
      readonly removeCell: (col: number, row: number) => void;
      readonly attachCell: (
        sceneId: string,
        elementId: string,
        col: number,
        row: number,
        symbolId?: string,
      ) => void;
      readonly advance: (ms: number) => void;
      readonly draw: () => void;
      readonly pixelAt: (
        x: number,
        y: number,
      ) => readonly [number, number, number];
      readonly pixelsAt: (
        points: readonly (readonly [number, number])[],
      ) => readonly (readonly [number, number, number])[];
      readonly cellCenterCss: (
        sceneId: string,
        elementId: string,
        col: number,
        row: number,
      ) => {
        readonly x: number;
        readonly y: number;
        readonly w: number;
        readonly h: number;
      };
      readonly elementCenterCss: (
        sceneId: string,
        elementId: string,
      ) => {
        readonly x: number;
        readonly y: number;
        readonly w: number;
        readonly h: number;
      };
      readonly resetCounters: () => void;
      readonly counters: () => {
        readonly canvases: number;
        readonly texCreates: number;
        readonly texUploads: number;
        readonly imageUploads: number;
        readonly canvasUploads: number;
        readonly uploads: readonly string[];
      };
      readonly drawCount: () => number;
      readonly resetDrawCount: () => void;
      readonly stopSpinColumn: (
        sceneId: string,
        elementId: string,
        col: number,
        cut?: boolean,
      ) => void;
      readonly loseAndRestoreContext: () => Promise<void>;
      readonly holdSeq: (promise: Promise<unknown>) => void;
      readonly awaitSeq: () => Promise<void>;
    };
  }
}

async function drawPng(
  width: number,
  height: number,
  paint: (ctx: OffscreenCanvasRenderingContext2D) => void,
): Promise<Uint8Array<ArrayBuffer>> {
  const off = new OffscreenCanvas(width, height);
  const ctx = off.getContext("2d")!;
  paint(ctx);
  const blob = await off.convertToBlob({ type: "image/png" });
  return new Uint8Array(await blob.arrayBuffer());
}

const solidPng = (w: number, h: number, color: string) =>
  drawPng(w, h, (ctx) => {
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, w, h);
  });

const insetBoxPng = (
  w: number,
  h: number,
  insetX: number,
  insetY: number,
  color: string,
) =>
  drawPng(w, h, (ctx) => {
    ctx.fillStyle = color;
    ctx.fillRect(insetX, insetY, w - 2 * insetX, h - 2 * insetY);
  });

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

const params = new URLSearchParams(location.search);
const mode = params.get("mode") ?? "sample-six-reels";
const useRealClock = params.get("clock") === "real";
const canvas = document.querySelector("canvas");
if (!canvas) throw new Error("The page has no canvas.");

const pngs = new Map<string, Uint8Array<ArrayBuffer>>();
const scenes: Record<string, Scene> = {};
let onStage: string[] = [];
const cells = new Map<string, SymbolNode>();

async function fillSceneVariants(
  doc: BuiltScene,
  overrides: ReadonlyMap<
    string,
    (w: number, h: number) => Promise<Uint8Array<ArrayBuffer>>
  >,
) {
  for (const v of doc.variants) {
    const { width, height } = v.crop.output;
    const custom = overrides.get(v.id);
    if (custom) {
      pngs.set(v.id, await custom(width, height));
    } else if (!pngs.has(v.id)) {
      pngs.set(v.id, await solidPng(width, height, "#102040"));
    }
    if (v.effects) {
      if (!pngs.has(v.effects.shadow))
        pngs.set(v.effects.shadow, await solidPng(width, height, "#000000"));
      if (!pngs.has(v.effects.glow))
        pngs.set(v.effects.glow, await solidPng(width, height, "#ffffff"));
    }
  }
  if (doc.grid.maskId && !pngs.has(doc.grid.maskId)) {
    const { width, height } = doc.layouts.landscape.size;
    pngs.set(doc.grid.maskId, await solidPng(width, height, "#ffffff"));
  }
}

if (mode === "sample-six-reels") {
  const base = await fetchSceneJson("sample-six");
  const motionDoc: MotionDocument = {
    schemaVersion: 1,
    rigs: [],
    clips: [
      {
        kind: "effect",
        id: "fixed-glow",
        name: "fixed-glow",
        length: 800,
        place: { kind: "reel", column: 0, row: 0 },
        recipe: { kind: "glow", color: 0xffb52e, opacity: 0.95, radius: 36 },
      },
      {
        kind: "effect",
        id: "game-glow",
        name: "game-glow",
        length: 800,
        place: { kind: "game" },
        recipe: { kind: "glow", color: 0xffb52e, opacity: 0.95, radius: 36 },
      },
      {
        kind: "effect",
        id: "fixed-sheen",
        name: "fixed-sheen",
        length: 800,
        place: { kind: "reel", column: 0, row: 0 },
        recipe: {
          kind: "sheen",
          angle: 0,
          width: 0.8,
          color: 0xffffff,
          opacity: 0.9,
          period: 800,
        },
      },
      {
        kind: "effect",
        id: "game-sheen",
        name: "game-sheen",
        length: 800,
        place: { kind: "game" },
        recipe: {
          kind: "sheen",
          angle: 0,
          width: 0.8,
          color: 0xffffff,
          opacity: 0.9,
          period: 800,
        },
      },
      {
        kind: "sequence",
        id: "seq-glow",
        name: "seq-glow",
        length: 800,
        blocks: [
          {
            id: "b1",
            clipId: "game-glow",
            start: 0,
            length: 800,
            place: { kind: "reel", column: 1, row: 0 },
          },
        ],
        markers: [],
      },
    ],
  };
  const sha = await motionChecksum(motionDoc);
  const patched = BuiltScene.parse({
    ...base,
    animation: { motion: sha, pictures: [], fitted: [] },
  });
  const symIds = new Set((patched.symbols ?? []).map((s) => s.variantId));
  const overrides = new Map<
    string,
    (w: number, h: number) => Promise<Uint8Array<ArrayBuffer>>
  >();
  for (const id of symIds) {
    overrides.set(id, (w, h) =>
      insetBoxPng(w, h, Math.floor(w * 0.25), Math.floor(h * 0.25), "#cc1010"),
    );
  }
  // Keep everything above reels transparent so the reels are clearly visible.
  for (const el of patched.hierarchy.elements) {
    if (
      el.id !== "game-background" &&
      el.id !== "reel-board" &&
      "variantId" in el &&
      typeof el.variantId === "string"
    ) {
      overrides.set(el.variantId, (w, h) => drawPng(w, h, () => {}));
    }
  }
  for (const pic of Object.values(patched.layouts.portrait?.pictures ?? {})) {
    if (!overrides.has(pic) && pic !== "game-background-2") {
      overrides.set(pic, (w, h) => drawPng(w, h, () => {}));
    }
  }
  await fillSceneVariants(patched, overrides);
  scenes["sample-six"] = await loadSceneMotion(readScene(patched), motionDoc);
  onStage = ["sample-six"];
} else if (mode === "reel-layer") {
  const bgV = makeVariant("bg-1", 640, 360, { pivot: { x: 0, y: 0 } });
  const cherryV = makeVariant("cherry-1", 100, 100);
  const shadowV = makeVariant("cherry-shadow-1", 130, 100, {
    pivot: { x: 65, y: 50 },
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
        id: "hold-lift",
        name: "hold-lift",
        target: { kind: "symbol", id: "cherry" },
        length: 800,
        strength: 1,
        hold: 0,
        easing: "even",
        whole: [
          { at: 0, pose: [0, 0, 0, 1, 1] },
          { at: 1, pose: [0, 0, 0, 1, 1] },
        ],
        bones: [],
      },
      {
        kind: "effect",
        id: "cell-glow",
        name: "cell-glow",
        length: 800,
        place: { kind: "game" },
        recipe: { kind: "glow", color: 0xffb52e, opacity: 0.9, radius: 48 },
      },
    ],
  };
  const sha = await motionChecksum(motionDoc);
  const raw = BuiltScene.parse({
    projectId: "layer-proof",
    sceneId: "layer-proof",
    state: "built",
    schemaVersion: 1,
    revisionId: "1",
    hierarchy: {
      roots: ["reels", "bg"],
      elements: [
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
        placements: { reels: place(0, 0), bg: place(0, 0) },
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
    variants: [bgV, cherryV, shadowV],
    animation: {
      motion: sha,
      pictures: [],
      fitted: [
        { target: { kind: "symbol", id: "cherry" }, variant: "cherry-1" },
      ],
    },
  });
  pngs.set("bg-1", await solidPng(640, 360, "#102040"));
  pngs.set("cherry-1", await solidPng(100, 100, "#ff2020"));
  pngs.set("cherry-shadow-1", await solidPng(130, 100, "#202020"));
  scenes["layer-proof"] = await loadSceneMotion(readScene(raw), motionDoc);
  onStage = ["layer-proof"];
} else if (mode === "rig-bands") {
  const bgV = makeVariant("bg-1", 640, 360, { pivot: { x: 0, y: 0 } });
  const faceV = makeVariant("spin-1", 100, 100, {
    assetId: "spin",
    effects: { shadow: "spin-shadow", glow: "spin-glow" },
  });
  const motionDoc: MotionDocument = {
    schemaVersion: 1,
    rigs: [
      {
        target: { kind: "element", id: "spin-face" },
        variant: faceV,
        bones: [{ id: "root", name: "root", joint: { x: 50, y: 50 } }],
        parts: [
          {
            id: "body",
            pictureId: "spin-1",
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
        kind: "effect",
        id: "face-glow",
        name: "face-glow",
        length: 1000,
        place: { kind: "element", id: "spin-face" },
        recipe: { kind: "glow", color: 0xffb52e, opacity: 0.9, radius: 28 },
      },
    ],
  };
  const sha = await motionChecksum(motionDoc);
  const raw = BuiltScene.parse({
    projectId: "bands-proof",
    sceneId: "bands-proof",
    state: "built",
    schemaVersion: 1,
    revisionId: "1",
    hierarchy: {
      roots: ["spin-face", "reels", "bg"],
      elements: [
        {
          id: "spin-face",
          name: "face",
          kind: "prop",
          assetId: "spin",
          variantId: "spin-1",
          children: ["spin-face-art", "spin-face-glow", "spin-face-shadow"],
        },
        { id: "spin-face-art", name: "artwork", kind: "artwork" },
        { id: "spin-face-glow", name: "glow", kind: "glow", tint: "#ffb35c" },
        {
          id: "spin-face-shadow",
          name: "shadow",
          kind: "shadow",
          tint: "#04090c",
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
          "spin-face": place(320, 180),
          "spin-face-art": place(0, 0),
          "spin-face-glow": place(0, 0, { opacity: 0 }),
          "spin-face-shadow": place(0, 0, { opacity: 0 }),
          reels: place(0, 0),
          bg: place(0, 0),
        },
      },
    },
    grid: {
      opening: { x: 10, y: 10, width: 40, height: 40 },
      columns: 1,
      rows: 1,
      symbols: ["sun"],
    },
    looks: [
      {
        id: "bonus",
        name: "Bonus",
        tints: { "spin-face": "#00ff00" },
      },
    ],
    variants: [bgV, faceV],
    animation: {
      motion: sha,
      pictures: [],
      fitted: [
        { target: { kind: "element", id: "spin-face" }, variant: "spin-1" },
      ],
    },
  });
  pngs.set("bg-1", await solidPng(640, 360, "#102040"));
  pngs.set("spin-1", await solidPng(100, 100, "#ffffff"));
  pngs.set("spin-shadow", await solidPng(100, 100, "#000000"));
  pngs.set("spin-glow", await solidPng(100, 100, "#ffffff"));
  scenes["bands-proof"] = await loadSceneMotion(readScene(raw), motionDoc);
  onStage = ["bands-proof"];
} else if (mode === "portrait-pocket") {
  const pocketBase = await fetchSceneJson("pocket-lines");
  const pocketMotion: MotionDocument = {
    schemaVersion: 1,
    rigs: [],
    clips: [
      {
        kind: "effect",
        id: "table-glow-leaf",
        name: "table-glow-leaf",
        length: 800,
        place: { kind: "element", id: "table" },
        recipe: { kind: "glow", color: 0xffb52e, opacity: 0.95, radius: 48 },
      },
      {
        kind: "sequence",
        id: "table-glow-seq",
        name: "table-glow-seq",
        length: 800,
        blocks: [
          {
            id: "b-table",
            clipId: "table-glow-leaf",
            start: 0,
            length: 800,
          },
        ],
        markers: [],
      },
    ],
  };
  const pocketSha = await motionChecksum(pocketMotion);
  const pocketDoc = BuiltScene.parse({
    ...pocketBase,
    animation: { motion: pocketSha, pictures: [], fitted: [] },
  });
  const pocketOverrides = new Map<
    string,
    (w: number, h: number) => Promise<Uint8Array<ArrayBuffer>>
  >();
  for (const v of pocketDoc.variants) {
    if (v.id === "table-1" || v.id === "table-upright-1") {
      pocketOverrides.set(v.id, (w, h) =>
        insetBoxPng(
          w,
          h,
          Math.floor(w * 0.25),
          Math.floor(h * 0.25),
          "#cc2020",
        ),
      );
    } else {
      pocketOverrides.set(v.id, (w, h) => drawPng(w, h, () => {}));
    }
  }
  await fillSceneVariants(pocketDoc, pocketOverrides);
  scenes["pocket-lines"] = await loadSceneMotion(
    readScene(pocketDoc),
    pocketMotion,
  );
  onStage = ["pocket-lines"];
} else if (mode === "portrait-sample") {
  const sampleBase = await fetchSceneJson("sample-six");
  const sampleMotion: MotionDocument = {
    schemaVersion: 1,
    rigs: [],
    clips: [
      {
        kind: "effect",
        id: "plate-glow-leaf",
        name: "plate-glow-leaf",
        length: 800,
        place: { kind: "element", id: "balance-plate" },
        recipe: { kind: "glow", color: 0xffb52e, opacity: 0.95, radius: 48 },
      },
      {
        kind: "sequence",
        id: "plate-glow-seq",
        name: "plate-glow-seq",
        length: 800,
        blocks: [
          {
            id: "b-plate",
            clipId: "plate-glow-leaf",
            start: 0,
            length: 800,
          },
        ],
        markers: [],
      },
    ],
  };
  const sampleSha = await motionChecksum(sampleMotion);
  const sampleDoc = BuiltScene.parse({
    ...sampleBase,
    animation: { motion: sampleSha, pictures: [], fitted: [] },
  });
  const sampleOverrides = new Map<
    string,
    (w: number, h: number) => Promise<Uint8Array<ArrayBuffer>>
  >();
  for (const v of sampleDoc.variants) {
    if (
      v.id === "balance-plate-landscape" ||
      v.id === "balance-plate-portrait"
    ) {
      sampleOverrides.set(v.id, (w, h) =>
        insetBoxPng(
          w,
          h,
          Math.floor(w * 0.25),
          Math.floor(h * 0.25),
          "#cc2020",
        ),
      );
    } else {
      sampleOverrides.set(v.id, (w, h) => drawPng(w, h, () => {}));
    }
  }
  await fillSceneVariants(sampleDoc, sampleOverrides);
  scenes["sample-six"] = await loadSceneMotion(
    readScene(sampleDoc),
    sampleMotion,
  );
  onStage = ["sample-six"];
} else if (mode === "real-sample-six" || mode === "real-pocket-lines") {
  const gameName = mode === "real-sample-six" ? "sample-six" : "pocket-lines";
  const base = await fetchSceneJson(gameName);
  await loadRealGameAssets(gameName);
  const firstSymId = base.grid.symbols[0]!;
  const firstSym = (base.symbols ?? []).find((s) => s.id === firstSymId)!;
  const firstVariant = base.variants.find((v) => v.id === firstSym.variantId)!;
  const { width: vw, height: vh } = firstVariant.crop.output;
  const motionDoc: MotionDocument = {
    schemaVersion: 1,
    rigs: [
      {
        target: { kind: "symbol", id: firstSymId },
        variant: firstVariant,
        bones: [{ id: "root", name: "root", joint: { x: vw / 2, y: vh / 2 } }],
        parts: [
          {
            id: "body",
            pictureId: firstVariant.id,
            region: { x: 0, y: 0, width: vw, height: vh },
            mesh: {
              vertices: [
                [0, 0, [["root", 1]]],
                [vw, 0, [["root", 1]]],
                [vw, vh, [["root", 1]]],
                [0, vh, [["root", 1]]],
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
        id: "hold-lift",
        name: "hold-lift",
        target: { kind: "symbol", id: firstSymId },
        length: 800,
        strength: 1,
        hold: 0,
        easing: "even",
        whole: [
          { at: 0, pose: [0, 0, 0, 1.25, 1.25] },
          { at: 1, pose: [0, 0, 0, 1.25, 1.25] },
        ],
        bones: [],
      },
      {
        kind: "effect",
        id: "reel-glow-leaf",
        name: "reel-glow",
        length: 800,
        place: { kind: "game" },
        recipe: { kind: "glow", color: 0xffffff, opacity: 1, radius: 60 },
      },
      {
        kind: "effect",
        id: "reel-sheen-leaf",
        name: "reel-sheen",
        length: 400,
        place: { kind: "game" },
        recipe: {
          kind: "sheen",
          angle: 0,
          width: 0.7,
          color: 0xffffff,
          opacity: 0.9,
          period: 400,
        },
      },
      {
        kind: "effect",
        id: "reel-glow-long",
        name: "reel-glow-long",
        length: 4000,
        place: { kind: "game" },
        recipe: { kind: "glow", color: 0xffffff, opacity: 1, radius: 60 },
      },
      {
        kind: "sequence",
        id: "seq-col1-long-glow",
        name: "seq-col1-long-glow",
        length: 4000,
        blocks: [
          {
            id: "b-col1-long",
            clipId: "reel-glow-long",
            start: 0,
            length: 4000,
            place: { kind: "reel", column: 1, row: 0 },
          },
        ],
        markers: [],
      },
      {
        kind: "sequence",
        id: "seq-col1-glow",
        name: "seq-col1-glow",
        length: 800,
        blocks: [
          {
            id: "b-col1",
            clipId: "reel-glow-leaf",
            start: 0,
            length: 800,
            place: { kind: "reel", column: 1, row: 0 },
          },
        ],
        markers: [],
      },
      {
        kind: "sequence",
        id: "seq-col0-glow",
        name: "seq-col0-glow",
        length: 800,
        blocks: [
          {
            id: "b-col0",
            clipId: "reel-glow-leaf",
            start: 0,
            length: 800,
            place: { kind: "reel", column: 0, row: 0 },
          },
        ],
        markers: [],
      },
    ],
  };
  const sha = await motionChecksum(motionDoc);
  const patched = BuiltScene.parse({
    ...base,
    animation: {
      motion: sha,
      pictures: [],
      fitted: [
        {
          target: { kind: "symbol", id: firstSymId },
          variant: firstVariant.id,
        },
      ],
    },
  });
  scenes[gameName] = await loadSceneMotion(readScene(patched), motionDoc);
  onStage = [gameName];
}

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

const standInClock = useRealClock ? undefined : createStandInClock();
const realClock: PageClock | undefined = useRealClock
  ? createClock()
  : undefined;
let draws = 0;
const stage = await createStage({
  canvas,
  clock: (realClock ?? standInClock!).system,
  assets,
  scenes,
  onStage,
  afterDraw: () => {
    draws += 1;
  },
});

// Attach symbols for reel-based modes.
if (mode === "sample-six-reels") {
  const area = stage.system.element({
    scene: "sample-six",
    element: "reel-cells",
  });
  const firstSym = [...area.grid.symbols][0]!;
  for (let col = 0; col < area.grid.columns; col += 1) {
    for (let row = 0; row < area.grid.rows; row += 1) {
      const box = area.grid.cells[col]![row]!;
      const node = area
        .reel(col)
        .attachSymbol(
          { x: box.x + box.width / 2, y: box.y + box.height / 2 },
          row,
        );
      node.show(firstSym);
      cells.set(`${col}:${row}`, node);
    }
  }
} else if (mode === "reel-layer") {
  const area = stage.system.element({
    scene: "layer-proof",
    element: "reels",
  });
  for (let col = 0; col < area.grid.columns; col += 1) {
    for (let row = 0; row < area.grid.rows; row += 1) {
      const box = area.grid.cells[col]![row]!;
      const node = area
        .reel(col)
        .attachSymbol(
          { x: box.x + box.width / 2, y: box.y + box.height / 2 },
          row,
        );
      node.show("cherry");
      cells.set(`${col}:${row}`, node);
    }
  }
} else if (mode === "real-sample-six" || mode === "real-pocket-lines") {
  const sceneId = mode === "real-sample-six" ? "sample-six" : "pocket-lines";
  const area = stage.system.element({
    scene: sceneId,
    element: "reel-cells",
  });
  for (let col = 0; col < area.grid.columns; col += 1) {
    for (let row = 0; row < area.grid.rows; row += 1) {
      const box = area.grid.cells[col]![row]!;
      const sym = area.grid.rest[col]?.[row] ?? [...area.grid.symbols][0]!;
      const node = area
        .reel(col)
        .attachSymbol(
          { x: box.x + box.width / 2, y: box.y + box.height / 2 },
          row,
        );
      node.show(sym);
      cells.set(`${col}:${row}`, node);
    }
  }
}

stage.draw();

const gl = canvas.getContext("webgl2");
if (!gl) throw new Error("Missing webgl2 context.");

let canvases = 0;
let texCreates = 0;
let texUploads = 0;
let imageUploads = 0;
let canvasUploads = 0;
const origCreate = document.createElement.bind(document);
Object.defineProperty(document, "createElement", {
  configurable: true,
  value: (tag: string, opts?: ElementCreationOptions) => {
    if (tag === "canvas") canvases += 1;
    return origCreate(tag, opts);
  },
});
const origCreateTex = gl.createTexture.bind(gl);
Object.defineProperty(gl, "createTexture", {
  configurable: true,
  value: () => {
    texCreates += 1;
    return origCreateTex();
  },
});
const uploadLog: string[] = [];
const origTex = gl.texImage2D.bind(gl);
Object.defineProperty(gl, "texImage2D", {
  configurable: true,
  value: (...args: unknown[]) => {
    texUploads += 1;
    const src = args.at(-1);
    const hasImage =
      src !== null &&
      typeof src === "object" &&
      "width" in src &&
      "height" in src;
    if (hasImage) imageUploads += 1;
    if (src instanceof HTMLCanvasElement) canvasUploads += 1;
    const desc = hasImage
      ? `${String((src as { width: unknown }).width)}x${String((src as { height: unknown }).height)}`
      : `${String(args[3])}x${String(args[4])}`;
    uploadLog.push(desc);
    Reflect.apply(origTex, gl, args);
  },
});

const readCanvasPixel = (
  x: number,
  y: number,
): readonly [number, number, number] => {
  const sx = canvas.clientWidth > 0 ? canvas.width / canvas.clientWidth : 1;
  const sy = canvas.clientHeight > 0 ? canvas.height / canvas.clientHeight : 1;
  const px = Math.max(0, Math.min(canvas.width - 1, Math.round(x * sx)));
  const py = Math.max(0, Math.min(canvas.height - 1, Math.round(y * sy)));
  const out = new Uint8Array(4);
  gl.readPixels(
    px,
    canvas.height - 1 - py,
    1,
    1,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    out,
  );
  return [out[0]!, out[1]!, out[2]!];
};

let heldSeq: Promise<unknown> | undefined;

window.stageGlowProof = {
  stage,
  canvas,
  cell: (col, row) => cells.get(`${col}:${row}`),
  removeCell(col, row) {
    const key = `${col}:${row}`;
    cells.get(key)?.remove();
    cells.delete(key);
  },
  attachCell(sceneId, elementId, col, row, symbolId) {
    const area = stage.system.element({ scene: sceneId, element: elementId });
    const box = area.grid.cells[col]![row]!;
    const sym =
      symbolId ?? area.grid.rest[col]?.[row] ?? [...area.grid.symbols][0]!;
    const node = area
      .reel(col)
      .attachSymbol(
        { x: box.x + box.width / 2, y: box.y + box.height / 2 },
        row,
      );
    node.show(sym);
    cells.set(`${col}:${row}`, node);
  },
  replaceCell(sceneId, elementId, col, row, symbolId) {
    window.stageGlowProof.removeCell(col, row);
    window.stageGlowProof.attachCell(sceneId, elementId, col, row, symbolId);
  },
  advance(ms) {
    standInClock?.advance(ms);
    stage.draw();
  },
  draw() {
    stage.draw();
  },
  pixelAt(x, y) {
    stage.draw();
    return readCanvasPixel(x, y);
  },
  pixelsAt(points) {
    stage.draw();
    return points.map(([x, y]) => readCanvasPixel(x, y));
  },
  cellCenterCss(sceneId, elementId, col, row) {
    const corners = stage.corners({ scene: sceneId, element: elementId });
    if (!corners)
      throw new Error(`Missing corners for ${sceneId}:${elementId}`);
    const [tl, , br] = corners;
    const area = stage.system.element({ scene: sceneId, element: elementId });
    const cellW = (br.x - tl.x) / area.grid.columns;
    const cellH = (br.y - tl.y) / area.grid.rows;
    return {
      x: tl.x + (col + 0.5) * cellW,
      y: tl.y + (row + 0.5) * cellH,
      w: cellW,
      h: cellH,
    };
  },
  elementCenterCss(sceneId, elementId) {
    const corners = stage.corners({ scene: sceneId, element: elementId });
    if (!corners)
      throw new Error(`Missing corners for ${sceneId}:${elementId}`);
    const [tl, , br] = corners;
    return {
      x: (tl.x + br.x) / 2,
      y: (tl.y + br.y) / 2,
      w: br.x - tl.x,
      h: br.y - tl.y,
    };
  },
  resetCounters() {
    canvases = 0;
    texCreates = 0;
    texUploads = 0;
    imageUploads = 0;
    canvasUploads = 0;
    uploadLog.length = 0;
  },
  counters() {
    return {
      canvases,
      texCreates,
      texUploads,
      imageUploads,
      canvasUploads,
      uploads: [...uploadLog],
    };
  },
  drawCount() {
    return draws;
  },
  resetDrawCount() {
    draws = 0;
  },
  stopSpinColumn(sceneId, elementId, col, cut) {
    stage.system
      .element({ scene: sceneId, element: elementId })
      .stopSymbolClips({ columns: [col], ...(cut && { cut }) });
  },
  async loseAndRestoreContext() {
    const ext = gl.getExtension("WEBGL_lose_context");
    if (!ext) throw new Error("Missing WEBGL_lose_context");
    const lost = new Promise<void>((resolve) => {
      canvas.addEventListener("webglcontextlost", () => resolve(), {
        once: true,
      });
    });
    const restored = new Promise<void>((resolve) => {
      canvas.addEventListener("webglcontextrestored", () => resolve(), {
        once: true,
      });
    });
    ext.loseContext();
    await lost;
    await new Promise<void>((resolve) => {
      const ch = new MessageChannel();
      ch.port1.onmessage = () => resolve();
      ch.port2.postMessage(0);
    });
    ext.restoreContext();
    await restored;
  },
  holdSeq(promise) {
    heldSeq = promise;
  },
  async awaitSeq() {
    await heldSeq;
    heldSeq = undefined;
  },
};

document.title = "Ready";
