import {
  readMotion,
  type Movement,
  type Pose,
  type Rig,
} from "@slotbench/motion";
import {
  drawScene,
  type BuiltScene,
  type Placement,
  type Region,
} from "@slotbench/scene";
import type { RigLayer } from "@slotbench/motion/pixi";

export const panel = { width: 128, height: 112 };
const size = { width: 64, height: 48 };
const whole = { x: 0, y: 0, ...size };
const torso = { x: 0, y: 0, width: 40, height: 48 };
const wing = { x: 32, y: 0, width: 32, height: 48 };
const atlas = { width: 80, height: 48 };
const packedTorso = { ...torso, x: 2 };
const packedWing = { ...wing, x: 46 };
const target = { kind: "element", id: "kite" } as const;
const effects = { shadow: "shade", glow: "light" };
const packedEffects = { shadow: "packed-shade", glow: "packed-light" };
const variant = {
  id: "picture",
  assetId: "kite",
  sourceId: "source",
  crop: {
    source: { width: 96, height: 80 },
    region: { x: 6, y: 4, width: 80, height: 60 },
    output: size,
  },
  pivot: { x: 32, y: 24 },
  effects,
};

function patch({ x, y, width, height }: Region, split = x + width / 2) {
  const points = [x, split, x + width];
  const vertices = [y, y + height / 2, y + height].flatMap((v) =>
    points.map((u): Rig["parts"][number]["mesh"]["vertices"][number] => [
      u,
      v,
      u === 32
        ? [
            ["root", 0.45],
            ["wing", 0.55],
          ]
        : [[u < 32 ? "root" : "wing", 1]],
    ]),
  );
  return {
    vertices,
    indices: [
      0, 1, 3, 1, 4, 3, 1, 2, 4, 2, 5, 4, 3, 4, 6, 4, 7, 6, 4, 5, 7, 5, 8, 7,
    ],
  };
}

export function fixture(cut: boolean, outline = false) {
  const rig: Rig = {
    target,
    variant,
    bones: [
      { id: "root", name: "Body", joint: { x: 20, y: 24 } },
      { id: "wing", name: "Wing", parentId: "root", joint: { x: 34, y: 24 } },
    ],
    parts: cut
      ? [
          {
            id: "body",
            pictureId: "packed",
            region: torso,
            packed: { size: atlas, region: packedTorso },
            effects: packedEffects,
            mesh: patch(torso, 26),
          },
          {
            id: "wing",
            pictureId: "packed",
            region: wing,
            packed: { size: atlas, region: packedWing },
            effects: packedEffects,
            mesh: patch(wing),
          },
        ]
      : [
          {
            id: "whole",
            pictureId: variant.id,
            region: whole,
            mesh: patch(
              outline ? { x: 1, y: 1, width: 62, height: 46 } : whole,
              32,
            ),
          },
        ],
  };
  const rest: Pose = [0, 0, 0, 1, 1];
  const clip: Movement = {
    kind: "movement",
    id: "swing",
    name: "Swing",
    target,
    easing: "even",
    strength: 1,
    length: 1200,
    hold: 0,
    whole: [
      { at: 0, pose: rest },
      { at: 0.55, pose: [3, -9, 0.18, 1, 1] },
      { at: 1, pose: rest },
    ],
    bones: [
      {
        boneId: "wing",
        keys: [
          { at: 0, pose: rest },
          { at: 0.65, pose: [0, 0, 1.6, 1, 1] },
          { at: 1, pose: rest },
        ],
      },
    ],
  };
  return {
    rig,
    clip,
    motion: readMotion({ schemaVersion: 1, rigs: [rig], clips: [clip] }),
  };
}

function placed(x: number, y: number, opacity = 1, rotation = 0): Placement {
  return {
    position: { x, y },
    opacity,
    rotation,
    visible: true,
    scaleX: 1,
    scaleY: 1,
  };
}

export function demoScene(pixelAligned = false): BuiltScene {
  return {
    projectId: "demo",
    sceneId: "demo",
    revisionId: "1",
    state: "built",
    schemaVersion: 1,
    hierarchy: {
      roots: ["kite", "reels", "background"],
      elements: [
        {
          kind: "prop",
          id: "kite",
          name: "Kite",
          assetId: variant.assetId,
          variantId: variant.id,
          children: ["artwork", "glow", "shadow"],
          pivots: { [variant.id]: { x: 29, y: 25 } },
        },
        { kind: "artwork", id: "artwork", name: "Artwork" },
        { kind: "glow", id: "glow", name: "Glow", tint: "#ffc769" },
        { kind: "shadow", id: "shadow", name: "Shadow", tint: "#443368" },
        {
          kind: "background",
          id: "background",
          name: "Background",
          assetId: "sky",
          variantId: "sky",
        },
        { kind: "reels", id: "reels", name: "Reels" },
      ],
    },
    layouts: {
      landscape: {
        size: panel,
        safeArea: { x: 4, y: 2, width: 116, height: 108 },
        placements: {
          kite: placed(59, 53, 0.9, pixelAligned ? 0 : -0.15),
          artwork: placed(0, 0),
          glow: placed(-2, -3, 0.58),
          shadow: placed(5, 7, 0.8),
          reels: { ...placed(0, 0), visible: false },
          background: placed(0, 0),
        },
      },
    },
    grid: {
      opening: { x: 0, y: 0, width: 10, height: 10 },
      columns: 1,
      rows: 1,
      symbols: ["sun"],
    },
    variants: [
      pixelAligned
        ? {
            ...variant,
            crop: { ...variant.crop, region: { x: 6, y: 4, ...size } },
          }
        : variant,
      {
        id: "sky",
        assetId: "sky",
        sourceId: "sky",
        pivot: { x: 0, y: 0 },
        crop: {
          source: panel,
          region: { x: 0, y: 0, ...panel },
          output: panel,
        },
      },
    ],
  };
}

export function sceneLayers(pixelAligned = false) {
  return drawScene(demoScene(pixelAligned)).sprites.flatMap((sprite) => {
    const { kind } = sprite;
    if (kind !== "shadow" && kind !== "glow" && kind !== "artwork") return [];
    return [{ ...sprite, kind } satisfies RigLayer];
  });
}

export {
  atlas,
  effects,
  packedEffects,
  packedTorso,
  packedWing,
  size,
  torso,
  wing,
  variant,
};
