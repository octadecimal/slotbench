import {
  motionChecksum,
  type Clip,
  type MotionDocument,
  type Rig,
} from "@slotbench/motion";
import { BuiltScene } from "@slotbench/scene";
import { mustPass, type Data } from "mechanaria-engine-core/contract";
import { engineFields } from "mechanaria-engine-core/engine";
import { buildGraph } from "mechanaria-engine-core/graph";
import { createStandInClock } from "mechanaria-engine-core/systems/clock";
import {
  createStandInStage,
  elementFinder,
  runStage,
  type StageRun,
  type SymbolClipHost,
} from "mechanaria-engine-core/systems/frontend/stage";
import { Container, Mesh, MeshGeometry, Texture } from "pixi.js";
import { describe, expect, it } from "vitest";
import { extractClipFacts, loadSceneMotion } from "../../motion/index.ts";
import { readScene, type Scene } from "../../scene/index.ts";
import { buildScene, type BuiltStageScene } from "./build-scene.ts";
import { scaleHexTint } from "./drawn-part.ts";
import { createStageMotion, type StageMotion } from "./motion.ts";

const settle = async () => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
};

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
  pivot: { x: width / 2, y: height },
  ...more,
});

/** Single-picture mesh with root + upper body bones for crouch/push-off/fly/land/settle. */
function figureRig(
  elementId: string,
  variant: BuiltScene["variants"][number],
): Rig {
  const { width: w, height: h } = variant.crop.output;
  return {
    target: { kind: "element", id: elementId },
    variant,
    bones: [
      { id: "root", name: "root", joint: { x: w / 2, y: h } },
      {
        id: "torso",
        name: "torso",
        parentId: "root",
        joint: { x: w / 2, y: h * 0.5 },
      },
    ],
    parts: [
      {
        id: "body",
        pictureId: variant.id,
        region: { x: 0, y: 0, width: w, height: h },
        mesh: {
          vertices: [
            [0, 0, [["torso", 1]]],
            [w, 0, [["torso", 1]]],
            [w, h, [["root", 1]]],
            [0, h, [["root", 1]]],
          ],
          indices: [0, 1, 2, 0, 2, 3],
        },
      },
    ],
  };
}

/**
 * Jump fixture: two standing figures (hero-a with own-picture ground shadow, hero-b with
 * its own picture), plus a hidden second pose element `hero-air` for pose-swap tests,
 * portrait layout, and bonus look.
 */
async function buildJumpFixture(options?: {
  replacePropPicture?: boolean;
  swapLayers?: boolean;
  portraitNoRigForHeroA?: boolean;
  bonusNoRigForHeroA?: boolean;
  portraitHeroBonus?: boolean;
  portraitOnlyHeroBonus?: boolean;
  heroAPortraitScale?: { readonly x: number; readonly y: number };
  cheerPicture?: boolean;
  heroBShadowLook?: boolean;
  staticBannerLook?: boolean;
}) {
  const heroALand = makeVariant("hero-a-land", 80, 120, { assetId: "hero-a" });
  const heroAPort = makeVariant("hero-a-port", 80, 120, { assetId: "hero-a" });
  const heroABonus = makeVariant("hero-a-bonus", 80, 120, {
    assetId: "hero-a",
  });
  const heroANew = makeVariant("hero-a-new", 80, 120, { assetId: "hero-a" });
  const heroAir = makeVariant("hero-air-1", 80, 120, { assetId: "hero-air" });
  const heroB = makeVariant("hero-b-1", 80, 120, { assetId: "hero-b" });
  const groundShadow = makeVariant("ground-shadow-1", 70, 20, {
    assetId: "ground-shadow",
    pivot: { x: 35, y: 10 },
  });
  const heroBShadowNormal = makeVariant("hero-b-shadow-normal", 70, 20, {
    assetId: "hero-b-shadow",
    pivot: { x: 35, y: 10 },
  });
  const heroBShadowBonus = makeVariant("hero-b-shadow-bonus", 70, 20, {
    assetId: "hero-b-shadow",
    pivot: { x: 5, y: 2 },
  });
  const bg1 = makeVariant("bg-1", 640, 360, {
    assetId: "bg",
    pivot: { x: 0, y: 0 },
  });
  const bg2 = makeVariant("bg-2", 640, 360, {
    assetId: "bg",
    pivot: { x: 0, y: 0 },
  });
  const banner1 = makeVariant("banner-1", 120, 40, {
    assetId: "banner",
    pivot: { x: 0, y: 0 },
  });
  const banner2 = makeVariant("banner-2", 120, 40, {
    assetId: "banner",
    pivot: { x: 0, y: 0 },
  });
  const frame1 = makeVariant("frame-1", 300, 200, {
    assetId: "frame",
    pivot: { x: 150, y: 100 },
  });
  const frame2 = makeVariant("frame-2", 300, 200, {
    assetId: "frame",
    pivot: { x: 150, y: 100 },
  });
  const fg1 = makeVariant("fg-1", 640, 360, {
    assetId: "fg",
    pivot: { x: 0, y: 0 },
    maskId: "fg-mask-1",
  });
  const fg2 = makeVariant("fg-2", 640, 360, {
    assetId: "fg",
    pivot: { x: 0, y: 0 },
    maskId: "fg-mask-2",
  });

  const withCheer = (rig: Rig): Rig =>
    options?.cheerPicture &&
    rig.target.kind === "element" &&
    rig.target.id === "hero-a"
      ? {
          ...rig,
          parts: rig.parts.map((part) => ({
            ...part,
            pictures: { cheer: { pictureId: "hero-a-cheer" } },
          })),
        }
      : rig;

  const rigs: Rig[] = [
    withCheer(figureRig("hero-a", heroALand)),
    ...(options?.portraitNoRigForHeroA
      ? []
      : [withCheer(figureRig("hero-a", heroAPort))]),
    ...(options?.bonusNoRigForHeroA
      ? []
      : [withCheer(figureRig("hero-a", heroABonus))]),
    figureRig("hero-air", heroAir),
    figureRig("hero-b", heroB),
    figureRig("bg", bg1),
    figureRig("frame", frame1),
    figureRig("fg", fg1),
  ];

  // Crouch -> push off -> fly -> land -> settle, 1200 ms.
  const jumpMoveA: Clip = {
    kind: "movement",
    id: "hero-a-jump-move",
    name: "jump",
    target: { kind: "element", id: "hero-a" },
    length: 1200,
    hold: 0,
    strength: 1,
    easing: "even",
    whole: [
      { at: 0, pose: [0, 0, 0, 1, 1] },
      { at: 0.2, pose: [0, 8, 0, 1.06, 0.9] },
      { at: 0.55, pose: [0, -72, 0, 0.96, 1.08] },
      { at: 0.82, pose: [0, 6, 0, 1.05, 0.92] },
      { at: 1, pose: [0, 0, 0, 1, 1] },
    ],
    bones: [
      {
        boneId: "torso",
        keys: [
          { at: 0, pose: [0, 0, 0, 1, 1] },
          { at: 0.2, pose: [0, 10, -0.15, 1, 1] },
          { at: 0.55, pose: [0, -6, 0.1, 1, 1] },
          { at: 0.82, pose: [0, 8, -0.1, 1, 1] },
          { at: 1, pose: [0, 0, 0, 1, 1] },
        ],
      },
    ],
  };

  // Bone-only idle sway (whole stays identity so own-picture ground shadow stays still!).
  const idleMoveA: Clip = {
    kind: "movement",
    id: "hero-a-idle",
    name: "idle",
    target: { kind: "element", id: "hero-a" },
    length: 800,
    hold: 0,
    strength: 1,
    easing: "even",
    loop: { start: 0, end: 800 },
    bones: [
      {
        boneId: "torso",
        keys: [
          { at: 0, pose: [0, 0, 0.12, 1, 1] },
          { at: 0.5, pose: [0, 0, -0.12, 1, 1] },
          { at: 1, pose: [0, 0, 0.12, 1, 1] },
        ],
      },
    ],
  };

  const breatheMoveA: Clip = {
    ...idleMoveA,
    id: "hero-a-breathe",
    name: "breathe",
  };

  const loopMoveA: Clip = {
    ...idleMoveA,
    id: "hero-a-spin-loop",
    name: "spin-loop",
  };

  const airMove: Clip = {
    kind: "movement",
    id: "hero-air-fly",
    name: "fly",
    target: { kind: "element", id: "hero-air" },
    length: 1200,
    hold: 0,
    strength: 1,
    easing: "even",
    whole: [
      { at: 0, pose: [0, 0, 0, 1, 1] },
      { at: 0.5, pose: [0, -90, 0.2, 1, 1] },
      { at: 1, pose: [0, 0, 0, 1, 1] },
    ],
    bones: [],
  };

  const jumpMoveB: Clip = {
    ...jumpMoveA,
    id: "hero-b-jump-move",
    name: "jump",
    target: { kind: "element", id: "hero-b" },
    length: 700,
  };

  const idleMoveB: Clip = {
    ...idleMoveA,
    id: "hero-b-idle",
    name: "idle",
    target: { kind: "element", id: "hero-b" },
  };

  const layerSway = (id: string): Clip => ({
    kind: "movement",
    id: `${id}-sway`,
    name: "sway",
    target: { kind: "element", id },
    length: 600,
    hold: 0,
    strength: 1,
    easing: "even",
    whole: [
      { at: 0, pose: [10, 0, 0, 1, 1] },
      { at: 1, pose: [10, 0, 0, 1, 1] },
    ],
    bones: [],
  });

  const sparkleEffect: Clip = {
    kind: "effect",
    id: "sparkle-effect",
    name: "sparkle",
    place: { kind: "game" },
    length: 400,
    recipe: {
      kind: "particles",
      emission: { kind: "burst", count: 6 },
      life: [400, 400],
      speed: [10, 20],
      angle: [-Math.PI, 0],
      drag: 0,
      gravity: 0,
      spin: [0, 1],
      spread: [4, 4],
      size: [[0, 6]],
      opacity: [
        [0, 1],
        [1, 0],
      ],
      color: [[0, 0xffd779]],
      sprite: { kind: "picture", pictureId: "hero-a-land" },
    },
  };

  const elementBurst: Clip = {
    ...sparkleEffect,
    id: "hero-burst",
    name: "hero-burst",
    place: { kind: "element", id: "hero-a" },
  };

  const screenBurst: Clip = {
    ...sparkleEffect,
    id: "screen-burst",
    name: "screen-burst",
    place: { kind: "screen" },
  };

  const jumpSequence: Clip = {
    kind: "sequence",
    id: "jump-seq",
    name: "jump-seq",
    length: 1200,
    markers: [
      { name: "takeoff", at: 260 },
      { name: "landing", at: 920 },
    ],
    blocks: [
      { id: "b-hero", clipId: "hero-a-jump-move", start: 0, length: 1200 },
    ],
  };

  // How the first game uses it: win-small / win-medium / win-big sequence with a
  // movement block for each of two elements (hero-a and hidden hero-air), both starting
  // at t=0, with marker `takeoff` to swap visibility.
  const winBigSequence: Clip = {
    kind: "sequence",
    id: "win-big",
    name: "win-big",
    length: 1200,
    markers: [
      { name: "takeoff", at: 240 },
      { name: "landing", at: 900 },
    ],
    blocks: [
      { id: "b-ground", clipId: "hero-a-jump-move", start: 0, length: 1200 },
      { id: "b-air", clipId: "hero-air-fly", start: 0, length: 1200 },
    ],
  };

  const cheerClips: Clip[] = options?.cheerPicture
    ? [
        {
          kind: "movement",
          id: "hero-a-win-cheer",
          name: "win-cheer",
          target: { kind: "element", id: "hero-a" },
          length: 420,
          hold: 10_000,
          strength: 1,
          easing: "even",
          keepPictures: true,
          pictures: [
            {
              partId: "body",
              keys: [
                { at: 0, picture: null },
                { at: 0.2, picture: "cheer" },
              ],
            },
          ],
          bones: [],
        },
        {
          kind: "movement",
          id: "hero-a-way-back",
          name: "way-back",
          target: { kind: "element", id: "hero-a" },
          length: 360,
          hold: 0,
          strength: 1,
          easing: "even",
          keepPictures: true,
          pictures: [
            {
              partId: "body",
              keys: [
                { at: 0, picture: "cheer" },
                { at: 0.45, picture: null },
              ],
            },
          ],
          bones: [
            {
              boneId: "torso",
              keys: [
                { at: 0, pose: [0, 0, 0, 1, 1] },
                { at: 0.45, pose: [0, 8, 0, 1.06, 0.9] },
                { at: 1, pose: [0, 0, 0, 1, 1] },
              ],
            },
          ],
        },
      ]
    : [];

  const motionDoc: MotionDocument = {
    schemaVersion: 1,
    rigs,
    clips: [
      idleMoveA,
      breatheMoveA,
      loopMoveA,
      jumpMoveA,
      airMove,
      idleMoveB,
      jumpMoveB,
      layerSway("bg"),
      layerSway("frame"),
      layerSway("fg"),
      sparkleEffect,
      elementBurst,
      screenBurst,
      jumpSequence,
      winBigSequence,
      ...cheerClips,
    ],
  };
  const checksum = await motionChecksum(motionDoc);

  const rawScene = BuiltScene.parse({
    projectId: "test",
    sceneId: "arena",
    state: "built",
    schemaVersion: 1,
    revisionId: "1",
    hierarchy: {
      roots: [
        "fg",
        "frame",
        "hero-b",
        ...(options?.heroBShadowLook ? ["hero-b-shadow"] : []),
        ...(options?.staticBannerLook ? ["banner"] : []),
        "hero-air",
        "hero-a",
        "ground-shadow",
        "reels",
        "bg",
      ],
      elements: [
        {
          id: "fg",
          name: "fg",
          kind: "foreground",
          assetId: "fg",
          variantId: options?.swapLayers ? "fg-2" : "fg-1",
        },
        {
          id: "frame",
          name: "frame",
          kind: "frame",
          assetId: "frame",
          variantId: options?.swapLayers ? "frame-2" : "frame-1",
        },
        {
          id: "hero-b",
          name: "hero b",
          kind: "prop",
          assetId: "hero-b",
          variantId: "hero-b-1",
          children: ["hero-b-art"],
        },
        { id: "hero-b-art", name: "artwork", kind: "artwork" },
        ...(options?.heroBShadowLook
          ? [
              {
                id: "hero-b-shadow",
                name: "hero b shadow",
                kind: "shadow" as const,
                tint: "#000000",
                assetId: "hero-b-shadow",
                variantId: "hero-b-shadow-normal",
                castBy: "hero-b",
              },
            ]
          : []),
        ...(options?.staticBannerLook
          ? [
              {
                id: "banner",
                name: "banner",
                kind: "prop" as const,
                assetId: "banner",
                variantId: "banner-1",
                children: ["banner-art"],
              },
              { id: "banner-art", name: "artwork", kind: "artwork" as const },
            ]
          : []),
        {
          id: "hero-air",
          name: "hero air",
          kind: "prop",
          assetId: "hero-air",
          variantId: "hero-air-1",
          children: ["hero-air-art"],
        },
        { id: "hero-air-art", name: "artwork", kind: "artwork" },
        {
          id: "hero-a",
          name: "hero a",
          kind: "prop",
          assetId: "hero-a",
          variantId: options?.replacePropPicture ? "hero-a-new" : "hero-a-land",
          children: ["hero-a-art"],
        },
        { id: "hero-a-art", name: "artwork", kind: "artwork" },
        {
          id: "ground-shadow",
          name: "ground shadow",
          kind: "shadow",
          tint: "#000000",
          assetId: "ground-shadow",
          variantId: "ground-shadow-1",
          castBy: "hero-a",
        },
        { id: "reels", name: "cells", kind: "reels" },
        {
          id: "bg",
          name: "bg",
          kind: "background",
          assetId: "bg",
          variantId: options?.swapLayers ? "bg-2" : "bg-1",
        },
      ],
    },
    layouts: {
      landscape: {
        size: { width: 640, height: 360 },
        safeArea: { x: 0, y: 0, width: 640, height: 360 },
        placements: {
          fg: place(0, 0),
          frame: place(320, 180),
          "hero-b": place(520, 300),
          "hero-b-art": place(0, 0),
          ...(options?.heroBShadowLook && {
            "hero-b-shadow": place(520, 300, { opacity: 0.5 }),
          }),
          ...(options?.staticBannerLook && {
            banner: place(40, 20),
            "banner-art": place(0, 0),
          }),
          "hero-air": place(120, 300, { visible: false }),
          "hero-air-art": place(0, 0),
          "hero-a": place(120, 300),
          "hero-a-art": place(0, 0),
          "ground-shadow": place(120, 300, { opacity: 0.5 }),
          reels: place(0, 0),
          bg: place(0, 0),
        },
      },
      portrait: {
        size: { width: 360, height: 640 },
        safeArea: { x: 0, y: 0, width: 360, height: 640 },
        pictures: { "hero-a": "hero-a-port" },
        placements: {
          fg: place(0, 0),
          frame: place(180, 320),
          "hero-b": place(280, 520),
          "hero-b-art": place(0, 0),
          ...(options?.heroBShadowLook && {
            "hero-b-shadow": place(280, 520, { opacity: 0.5 }),
          }),
          ...(options?.staticBannerLook && {
            banner: place(20, 20),
            "banner-art": place(0, 0),
          }),
          "hero-air": place(80, 520, { visible: false }),
          "hero-air-art": place(0, 0),
          "hero-a": place(80, 520),
          "hero-a-art": place(
            0,
            0,
            options?.heroAPortraitScale
              ? {
                  scaleX: options.heroAPortraitScale.x,
                  scaleY: options.heroAPortraitScale.y,
                }
              : {},
          ),
          "ground-shadow": place(80, 520, { opacity: 0.5 }),
          reels: place(0, 0),
          bg: place(0, 0),
        },
      },
    },
    grid: {
      opening: { x: 170, y: 80, width: 300, height: 200 },
      columns: 3,
      rows: 2,
      symbols: ["sun", "moon", "star", "sun", "moon", "star"],
    },
    looks: [
      {
        id: "bonus",
        name: "Bonus",
        pictures: {
          ...(!options?.portraitOnlyHeroBonus && { "hero-a": "hero-a-bonus" }),
          ...(options?.heroBShadowLook && {
            "hero-b-shadow": "hero-b-shadow-bonus",
          }),
          ...(options?.staticBannerLook && { banner: "banner-2" }),
        },
        ...((options?.portraitHeroBonus || options?.portraitOnlyHeroBonus) && {
          portraitPictures: { "hero-a": "hero-a-bonus" },
        }),
      },
    ],
    variants: [
      ...(options?.replacePropPicture ? [heroANew] : [heroALand]),
      heroAPort,
      heroABonus,
      heroAir,
      heroB,
      groundShadow,
      ...(options?.heroBShadowLook
        ? [heroBShadowNormal, heroBShadowBonus]
        : []),
      ...(options?.swapLayers ? [bg2, frame2, fg2] : [bg1, frame1, fg1]),
      ...(options?.staticBannerLook ? [banner1, banner2] : []),
    ],
    animation: {
      motion: checksum,
      pictures: [
        ...(options?.replacePropPicture ? ["hero-a-land"] : []),
        ...(options?.cheerPicture ? ["hero-a-cheer"] : []),
      ],
      fitted: [
        {
          target: { kind: "element", id: "hero-a" },
          variant: "hero-a-land",
          ...(options?.replacePropPicture && { kept: "hero-a-new" }),
        },
        ...(options?.portraitNoRigForHeroA
          ? []
          : [
              {
                target: { kind: "element" as const, id: "hero-a" },
                layout: "portrait" as const,
                variant: "hero-a-port",
              },
            ]),
        ...(options?.bonusNoRigForHeroA
          ? []
          : [
              {
                target: { kind: "element" as const, id: "hero-a" },
                look: "bonus",
                variant: "hero-a-bonus",
              },
            ]),
        { target: { kind: "element", id: "bg" }, variant: "bg-1" },
        { target: { kind: "element", id: "frame" }, variant: "frame-1" },
        { target: { kind: "element", id: "fg" }, variant: "fg-1" },
      ],
    },
  });

  const scene = await loadSceneMotion(readScene(rawScene), motionDoc);
  const textures = new Map<string, Texture>();
  for (const id of [
    "hero-a-land",
    "hero-a-port",
    "hero-a-bonus",
    "hero-a-cheer",
    "hero-a-new",
    "hero-air-1",
    "hero-b-1",
    "ground-shadow-1",
    "hero-b-shadow-normal",
    "hero-b-shadow-bonus",
    "bg-1",
    "bg-2",
    "frame-1",
    "frame-2",
    "fg-1",
    "fg-2",
    "banner-1",
    "banner-2",
  ]) {
    textures.set(id, new Texture({ label: id }));
  }
  return { scene, textures, motionDoc };
}

function openRealStage(
  scene: Scene,
  textures: ReadonlyMap<string, Texture>,
  options?: {
    idle?: Readonly<Record<string, string | null>>;
    useMicrotaskDraw?: boolean;
    onDraw?: () => void;
  },
) {
  const clock = createStandInClock();
  let draws = 0;
  let waiting = false;
  let afterDrawTask: (() => void) | undefined;
  const draw = () => {
    waiting = false;
    afterDrawTask = undefined;
    stageMotion.drawNow();
    draws += 1;
    options?.onDraw?.();
  };
  const changed = () => {
    if (waiting) return;
    waiting = true;
    if (options?.useMicrotaskDraw) {
      queueMicrotask(() => {
        if (waiting) draw();
      });
    } else {
      afterDrawTask = () => {
        if (waiting) draw();
      };
    }
  };
  /** Advances the clock, drains all microtasks, then runs the end-of-frame draw slot. */
  const stepFrame = async (ms: number) => {
    clock.advance(ms);
    await settle();
    afterDrawTask?.();
  };
  let symbolHost: SymbolClipHost | undefined;
  const built = buildScene(
    scene,
    textures,
    changed,
    undefined,
    false,
    scene.id,
    () => symbolHost,
    undefined,
    undefined,
    // A glow as large as its picture, so that it has the size of its symbol.
    (imageIds) =>
      new Map(
        [...imageIds].map((id) => [
          id,
          {
            texture: Texture.WHITE,
            coreWidth: 1,
            coreHeight: 1,
            padX: 0,
            padY: 0,
          },
        ]),
      ),
  );
  const builtMap = new Map([[scene.id, { built }]]);
  const stageMotion: StageMotion = createStageMotion(
    { [scene.id]: scene },
    builtMap,
    textures,
    changed,
    () => clock.system.now(),
  );
  const stage = runStage({
    element: elementFinder(new Map([[scene.id, built.elements]])),
    clock: clock.system,
    scenes: [scene.id],
    onStage: [scene.id],
    looks: new Map([[scene.id, new Set(scene.looks?.keys())]]),
    createClips: stageMotion.createClips(
      options?.idle ? new Map([[scene.id, options.idle]]) : undefined,
    ),
    bindSymbolClips(host) {
      symbolHost = host;
    },
    setSymbolLifted(id, position, lifted) {
      stageMotion.setSymbolLifted(id, position, lifted);
    },
    arrange() {},
    showLook(id, look, progress) {
      if (progress !== undefined && progress > 0) {
        built.stepLook(progress);
        stageMotion.stepLook(id, progress);
        return;
      }
      const apply =
        progress === 0
          ? () => built.startLook(look)
          : () => built.setLook(look);
      stageMotion.changeLook(id, look, apply, progress === 0);
    },
  });
  const turn = (tall: boolean) => {
    stageMotion?.beforeViewChange(scene.id);
    if (built.turn(tall)) {
      stageMotion?.afterViewChange(scene.id);
      built.layoutChanged();
    }
  };
  const dispose = () => {
    stage.dispose?.();
    stageMotion?.destroy();
    afterDrawTask = undefined;
  };
  return {
    clock,
    stage,
    built,
    stageMotion,
    turn,
    draw,
    stepFrame,
    draws: () => draws,
    dispose,
  };
}

function meshOf(built: BuiltStageScene, elementId: string): Mesh | undefined {
  const container = built.elements.get(elementId)?.container;
  if (!container) return undefined;
  const search = (node: Container): Mesh | undefined => {
    if (node instanceof Mesh) return node;
    for (const child of node.children) {
      const found = search(child);
      if (found) return found;
    }
    return undefined;
  };
  return search(container);
}

function firstVertexY(built: BuiltStageScene, elementId: string) {
  const mesh = meshOf(built, elementId);
  if (!mesh || !(mesh.geometry instanceof MeshGeometry)) return undefined;
  return mesh.geometry.positions[1];
}

function firstVertexX(built: BuiltStageScene, elementId: string) {
  const mesh = meshOf(built, elementId);
  if (!mesh || !(mesh.geometry instanceof MeshGeometry)) return undefined;
  return mesh.geometry.positions[0];
}

describe.each(["stand-in", "real"] as const)(
  "shared stage clip contract (%s)",
  (kind) => {
    async function setup(idle?: Readonly<Record<string, string | null>>) {
      const { scene, textures } = await buildJumpFixture();
      if (kind === "real") {
        const opened = openRealStage(scene, textures, idle ? { idle } : {});
        const heard: [string, Data][] = [];
        opened.stage.running.listen((event, data) => heard.push([event, data]));
        return {
          clock: opened.clock,
          stage: opened.stage,
          heard,
          turn: opened.turn,
          dispose: opened.dispose,
        };
      }
      const clock = createStandInClock();
      const stage = createStandInStage(
        clock.system,
        {
          arena: {
            looks: ["bonus"],
            elements: {
              "hero-a": { x: 120, y: 300, width: 80, height: 120 },
              "hero-air": {
                x: 120,
                y: 300,
                width: 80,
                height: 120,
                visible: false,
              },
              "hero-b": { x: 520, y: 300, width: 80, height: 120 },
              reels: { x: 0, y: 0, width: 300, height: 200 },
            },
            portrait: {
              elements: {
                "hero-a": { x: 80, y: 520, width: 80, height: 120 },
                "hero-air": {
                  x: 80,
                  y: 520,
                  width: 80,
                  height: 120,
                  visible: false,
                },
                "hero-b": { x: 280, y: 520, width: 80, height: 120 },
                reels: { x: 0, y: 0, width: 300, height: 200 },
              },
            },
            reels: {
              element: "reels",
              opening: { x: 170, y: 80, width: 300, height: 200 },
              columns: 3,
              rows: 2,
            },
            clips: scene.motion!.clips,
            ...(idle && { idle }),
          },
        },
        ["arena"],
      );
      const heard: [string, Data][] = [];
      stage.running.listen((event, data) => heard.push([event, data]));
      return {
        clock,
        stage: stage as StageRun,
        heard,
        turn: (tall: boolean) => stage.turn(tall),
        dispose: () => stage.dispose?.(),
      };
    }

    it("plays a clip on an element, fires markers, ends once, and restarts idle on snap", async () => {
      const { clock, stage, heard, dispose } = await setup();
      try {
        expect(stage.running.read("idle")).toEqual([
          { scene: "arena", element: "hero-a", clip: "idle" },
          { scene: "arena", element: "hero-b", clip: "idle" },
        ]);
        const done = stage.running.call("playSceneClip", {
          scene: "arena",
          clip: "jump-seq",
        });
        clock.advance(300);
        await settle();
        expect(
          heard.filter(([e]) => e === "clipMarker").map(([, d]) => d["marker"]),
        ).toEqual(["takeoff"]);
        clock.advance(700);
        await settle();
        expect(
          heard.filter(([e]) => e === "clipMarker").map(([, d]) => d["marker"]),
        ).toEqual(["takeoff", "landing"]);
        clock.advance(300);
        await expect(done).resolves.toMatchObject({
          clip: "jump-seq",
          reason: "finished",
        });
        expect(heard.filter(([e]) => e === "clipEnded")).toHaveLength(1);

        // Missing clip finishes at once.
        const missing = await stage.running.call("playClip", {
          element: { scene: "arena", element: "hero-a" },
          clip: "no-such-clip",
        });
        expect(missing).toMatchObject({
          clip: "no-such-clip",
          reason: "missing",
        });

        // Snap cancels a running clip and keeps idle running.
        void stage.running.call("playClip", {
          element: { scene: "arena", element: "hero-a" },
          clip: "spin-loop",
        });
        clock.advance(64);
        stage.running.snap();
        expect(stage.running.read("playing")).toEqual([]);
        expect(stage.running.read("idle")).toHaveLength(2);
      } finally {
        dispose();
      }
    });

    it("stops two copies of one clip apart and keeps clips running across turn and look switch", async () => {
      const { clock, stage, turn, dispose } = await setup();
      try {
        const a = stage.running.call("playSceneClip", {
          scene: "arena",
          clip: "sparkle",
          position: { column: 0, row: 0 },
        });
        const b = stage.running.call("playSceneClip", {
          scene: "arena",
          clip: "sparkle",
          position: { column: 1, row: 1 },
        });
        const playing = stage.running.read("playing") as readonly Data[];
        expect(playing).toHaveLength(2);
        await stage.running.call("stopClip", {
          play: playing[0]!["play"] as number,
        });
        await expect(a).resolves.toMatchObject({
          position: { column: 0, row: 0 },
          reason: "stopped",
        });
        clock.advance(100);
        turn(true);
        await stage.running.call("setLook", { scene: "arena", look: "bonus" });
        expect(stage.running.read("playing")).toHaveLength(1);
        clock.advance(350);
        await expect(b).resolves.toMatchObject({
          position: { column: 1, row: 1 },
          reason: "finished",
        });
      } finally {
        dispose();
      }
    });
  },
);

describe("real Pixi stage motion behavior", () => {
  it("plays the 1.2s jump over idle, moves ground shadow only on whole movement, blends back to idle, and ends two figures apart", async () => {
    const { scene, textures } = await buildJumpFixture();
    const { clock, stage, built, draw, dispose } = openRealStage(
      scene,
      textures,
    );
    try {
      const shadowSprite = built.art.get("ground-shadow")!;
      draw();
      const shadowRestY = shadowSprite.position.y;
      // Idle is bone-only: hero-a moves (torso rotates) while ground shadow stays still!
      const idleStartX = firstVertexX(built, "hero-a")!;
      clock.advance(200);
      draw();
      expect(firstVertexX(built, "hero-a")).not.toBeCloseTo(idleStartX, 1);
      expect(shadowSprite.position.y).toBeCloseTo(shadowRestY, 4);

      // Start jump sequence on hero-a and shorter jump on hero-b simultaneously.
      const markers: string[] = [];
      stage.running.listen((event, data) => {
        if (event === "clipMarker") markers.push(data["marker"] as string);
      });
      const seq = stage.running.call("playSceneClip", {
        scene: "arena",
        clip: "jump-seq",
      });
      const jumpB = stage.running.call("playClip", {
        element: { scene: "arena", element: "hero-b" },
        clip: "jump",
      });

      // Mid-air (t = 660 ms from jump start): hero-a lifted upward AND ground shadow followed whole!
      clock.advance(660);
      draw();
      expect(markers).toEqual(["takeoff"]);
      expect(firstVertexY(built, "hero-a")!).toBeLessThan(-30);
      expect(shadowSprite.position.y).toBeLessThan(shadowRestY - 30);

      // hero-b finishes at 700 ms while hero-a is still in flight.
      clock.advance(60);
      await expect(jumpB).resolves.toMatchObject({
        clip: "jump",
        subject: { kind: "element", scene: "arena", element: "hero-b" },
        reason: "finished",
      });
      expect(stage.running.read("playing")).toHaveLength(1);

      // Landing marker at 920 ms and finish at 1200 ms.
      clock.advance(500);
      await expect(seq).resolves.toMatchObject({
        clip: "jump-seq",
        reason: "finished",
      });
      expect(markers).toEqual(["takeoff", "landing"]);
      draw();
      // Shadow returns to rest when whole returns to identity.
      expect(shadowSprite.position.y).toBeCloseTo(shadowRestY, 2);

      // Blend back to idle: idle keeps moving hero-a afterwards.
      clock.advance(160);
      draw();
      const postA = firstVertexX(built, "hero-a")!;
      clock.advance(200);
      draw();
      expect(firstVertexX(built, "hero-a")).not.toBeCloseTo(postA, 1);
    } finally {
      dispose();
    }
  });

  it("holds drawing back across a marker-driven hide then show so every drawn frame shows exactly one of the two elements (including 50 ms frames)", async () => {
    const { scene, textures } = await buildJumpFixture();
    // Run the exact win-big sequence (both hero-a and hidden hero-air start at t=0;
    // at takeoff marker, orchestration calls stage.hide(hero-a) then stage.show(hero-air)).
    for (const stepMs of [16, 50]) {
      const seenVisibility: [boolean, boolean][] = [];
      const opened = openRealStage(scene, textures, {
        onDraw() {
          const a = opened.built.elements.get("hero-a")!.container.visible;
          const air = opened.built.elements.get("hero-air")!.container.visible;
          seenVisibility.push([a, air]);
        },
      });
      try {
        const graph = mustPass(
          "graph",
          buildGraph({
            game: {
              schemaVersion: 1,
              title: "Pose swap",
              math: { identity: "0".repeat(64) },
              scenes: { arena: { revision: "1", plays: [] } },
              stage: ["arena"],
              sounds: {},
              text: {},
              frontend: {
                locked: false,
                children: {},
                fields: {},
                triggers: {},
                exposes: {
                  reads: {},
                  settings: {},
                  triggers: {},
                  events: {},
                  children: {},
                },
                orchestrations: {
                  swapAtTakeoff: {
                    title: "Swap figure at takeoff",
                    on: { target: "stage", event: "clipMarker" },
                    phase: "main",
                    do: [
                      {
                        block: "if",
                        condition: {
                          left: { from: "event.marker" },
                          is: "equal",
                          right: { value: "takeoff" },
                        },
                        then: [
                          {
                            block: "call",
                            target: "stage",
                            trigger: "hide",
                            wait: true,
                            with: {
                              element: {
                                value: { scene: "arena", element: "hero-a" },
                              },
                            },
                          },
                          {
                            block: "call",
                            target: "stage",
                            trigger: "show",
                            wait: true,
                            with: {
                              element: {
                                value: { scene: "arena", element: "hero-air" },
                              },
                            },
                          },
                        ],
                      },
                    ],
                  },
                },
              },
              backend: {
                locked: false,
                children: {},
                fields: {},
                triggers: {},
                exposes: {
                  reads: {},
                  settings: {},
                  triggers: {},
                  events: {},
                  children: {},
                },
                orchestrations: {},
              },
            },
            side: "frontend",
            libraries: [],
            systems: [opened.clock, opened.stage],
            engineFields,
            scenes: { arena: scene },
            report(err) {
              throw err;
            },
          }),
        );
        const done = opened.stage.running.call("playSceneClip", {
          scene: "arena",
          clip: "win-big",
        });
        await opened.stepFrame(0);
        for (let elapsed = 0; elapsed < 600; elapsed += stepMs) {
          await opened.stepFrame(stepMs);
        }
        // By t=600 ms, hero-air is visible AND already at its mid-air height (was animated while hidden!).
        expect(opened.built.elements.get("hero-a")!.container.visible).toBe(
          false,
        );
        expect(opened.built.elements.get("hero-air")!.container.visible).toBe(
          true,
        );
        expect(firstVertexY(opened.built, "hero-air")!).toBeLessThan(-60);
        // Every single drawn frame had EXACTLY one of [hero-a, hero-air] visible!
        expect(seenVisibility.length).toBeGreaterThan(2);
        for (const [a, air] of seenVisibility) {
          expect(a !== air, `step=${stepMs} saw [${a}, ${air}]`).toBe(true);
        }
        expect(seenVisibility).toContainEqual([true, false]);
        expect(seenVisibility).toContainEqual([false, true]);
        opened.clock.advance(700);
        await expect(done).resolves.toMatchObject({
          clip: "win-big",
          reason: "finished",
        });
        graph.stop();
      } finally {
        opened.dispose();
      }
    }
  });

  it("proves queueMicrotask drawing would have drawn a broken both-hidden frame between hide and show", async () => {
    const { scene, textures } = await buildJumpFixture();
    const seenVisibility: [boolean, boolean][] = [];
    const opened = openRealStage(scene, textures, {
      useMicrotaskDraw: true,
      onDraw() {
        const a = opened.built.elements.get("hero-a")!.container.visible;
        const air = opened.built.elements.get("hero-air")!.container.visible;
        seenVisibility.push([a, air]);
      },
    });
    try {
      opened.stage.running.listen((event, data) => {
        if (event === "clipMarker" && data["marker"] === "takeoff") {
          void (async () => {
            await opened.stage.running.call("hide", {
              element: { scene: "arena", element: "hero-a" },
            });
            await opened.stage.running.call("show", {
              element: { scene: "arena", element: "hero-air" },
            });
          })();
        }
      });
      void opened.stage.running.call("playSceneClip", {
        scene: "arena",
        clip: "win-big",
      });
      await settle();
      opened.clock.advance(300);
      await settle();
      expect(seenVisibility).toContainEqual([false, false]);
    } finally {
      opened.dispose();
    }
  });

  it("keeps a prop's older fitted picture and moves it while swapped layers show new pictures and rest", async () => {
    const { scene, textures } = await buildJumpFixture({
      replacePropPicture: true,
      swapLayers: true,
    });
    const { clock, stage, built, draw, dispose } = openRealStage(
      scene,
      textures,
    );
    try {
      draw();
      // Prop hero-a has a bound rig using its OLD fitted picture (hero-a-land), not hero-a-new!
      const propMesh = meshOf(built, "hero-a");
      expect(propMesh).toBeDefined();
      expect(propMesh?.texture.label).toBe("hero-a-land");
      expect(built.art.get("hero-a-art")?.renderable).toBe(false);

      // The three swapped layers (bg, frame, fg) have NO active rig and show their NEW pictures!
      for (const [id, expected] of [
        ["bg", "bg-2"],
        ["frame", "frame-2"],
        ["fg", "fg-2"],
      ] as const) {
        expect(meshOf(built, id)).toBeUndefined();
        expect(built.art.get(id)?.texture.label).toBe(expected);
        expect(built.art.get(id)?.renderable).toBe(true);
      }

      // Playing clips: prop moves, swapped layers rest.
      void stage.running.call("playClip", {
        element: { scene: "arena", element: "hero-a" },
        clip: "jump",
      });
      void stage.running.call("playClip", {
        element: { scene: "arena", element: "bg" },
        clip: "sway",
      });
      clock.advance(660);
      draw();
      expect(firstVertexY(built, "hero-a")!).toBeLessThan(-30);
      expect(meshOf(built, "bg")).toBeUndefined();
      expect(built.art.get("bg")?.renderable).toBe(true);
    } finally {
      dispose();
    }
  });

  it("continues a clip across a turn and look switch even when the new picture has no rig and rests", async () => {
    const { scene, textures } = await buildJumpFixture({
      portraitNoRigForHeroA: true,
      bonusNoRigForHeroA: true,
    });
    const { clock, stage, built, turn, draw, dispose } = openRealStage(
      scene,
      textures,
    );
    try {
      const done = stage.running.call("playClip", {
        element: { scene: "arena", element: "hero-a" },
        clip: "jump",
      });
      clock.advance(300);
      draw();
      expect(meshOf(built, "hero-a")?.texture.label).toBe("hero-a-land");

      // Turn to portrait (no rig for hero-a-port): rests with portrait picture, clip keeps time!
      turn(true);
      draw();
      expect(meshOf(built, "hero-a")).toBeUndefined();
      expect(built.art.get("hero-a-art")?.texture.label).toBe("hero-a-port");
      expect(built.art.get("hero-a-art")?.renderable).toBe(true);

      // Advance 360 ms while resting in portrait, then turn back to landscape: at t=660 ms (mid-air)!
      clock.advance(360);
      turn(false);
      draw();
      expect(meshOf(built, "hero-a")?.texture.label).toBe("hero-a-land");
      expect(firstVertexY(built, "hero-a")!).toBeLessThan(-30);

      // Switch to bonus look (no rig for hero-a-bonus): rests with bonus picture, reusing mesh.
      await stage.running.call("setLook", { scene: "arena", look: "bonus" });
      draw();
      expect(meshOf(built, "hero-a")?.parent?.parent?.parent?.visible).toBe(
        false,
      );
      expect(built.art.get("hero-a-art")?.texture.label).toBe("hero-a-bonus");
      expect(built.art.get("hero-a-art")?.renderable).toBe(true);

      clock.advance(600);
      await expect(done).resolves.toMatchObject({
        clip: "jump",
        reason: "finished",
      });
    } finally {
      dispose();
    }
  });

  it("places element effects directly in front of the element (behind foreground) and screen effects in front of everything, while element pose holds for bent rigs", async () => {
    const { scene, textures } = await buildJumpFixture();
    const { clock, stage, built, draw, dispose } = openRealStage(
      scene,
      textures,
    );
    try {
      // Moving/fading/hiding the element applies to its bent drawing too.
      const hero = built.elements.get("hero-a")!;
      hero.move(25, -15);
      hero.fade(0.4);
      draw();
      const heroMesh = meshOf(built, "hero-a")!;
      expect(hero.container.position.x).toBe(145);
      expect(hero.container.position.y).toBe(285);
      expect(hero.container.alpha).toBeCloseTo(0.4);
      // Mesh sits inside hero's container so it inherits move/fade/hide.
      let cur: Container | null = heroMesh;
      let underHero = false;
      while (cur) {
        if (cur === hero.container) {
          underHero = true;
          break;
        }
        cur = cur.parent;
      }
      expect(underHero).toBe(true);

      // Element effect sits inside hero-a (behind fg in scene.container), screen effect is last in scene.container.
      void stage.running.call("playSceneClip", {
        scene: "arena",
        clip: "hero-burst",
      });
      void stage.running.call("playSceneClip", {
        scene: "arena",
        clip: "screen-burst",
      });
      clock.advance(100);
      draw();
      const elementFront = built.frontContainer("hero-a")!;
      const screenFront = built.frontContainer()!;
      expect(elementFront.parent).toBe(hero.container);
      expect(elementFront.mask).toBeFalsy();
      expect(elementFront.children.length).toBeGreaterThan(0);
      expect(screenFront.parent).toBe(built.container);
      expect(built.container.children.at(-1)).toBe(screenFront);
      expect(screenFront.children.length).toBeGreaterThan(0);
      const heroIndex = built.container.children.indexOf(hero.container);
      const fgIndex = built.container.children.indexOf(
        built.elements.get("fg")!.container,
      );
      expect(heroIndex).toBeLessThan(fgIndex);
    } finally {
      dispose();
    }
  });

  it("forwards blend and strength from play triggers through the real stage player", async () => {
    const { scene, textures } = await buildJumpFixture();
    const { clock, stage, built, draw, dispose } = openRealStage(
      scene,
      textures,
      { idle: { "hero-a": null, "hero-b": null } },
    );
    try {
      // Strength 0 holds the rest pose for movements while keeping clip end time.
      const zeroDone = stage.running.call("playClip", {
        element: { scene: "arena", element: "hero-a" },
        clip: "jump",
        strength: 0,
      });
      clock.advance(660);
      draw();
      expect(firstVertexY(built, "hero-a")!).toBeCloseTo(0);
      clock.advance(600);
      await expect(zeroDone).resolves.toMatchObject({
        clip: "jump",
        reason: "finished",
      });

      // Half strength halves the movement displacement compared to full strength.
      const halfDone = stage.running.call("playClip", {
        element: { scene: "arena", element: "hero-a" },
        clip: "jump",
        strength: 0.5,
        blend: 0,
      });
      clock.advance(660);
      draw();
      const halfY = firstVertexY(built, "hero-a")!;
      expect(halfY).toBeLessThan(-15);
      clock.advance(600);
      await expect(halfDone).resolves.toMatchObject({ reason: "finished" });

      const fullDone = stage.running.call("playClip", {
        element: { scene: "arena", element: "hero-a" },
        clip: "jump",
        strength: 1,
        blend: 0,
      });
      clock.advance(660);
      draw();
      const fullY = firstVertexY(built, "hero-a")!;
      // Scale and rotation compose slightly non-linearly, so full is ~2x half within 1 px.
      expect(fullY).toBeLessThan(halfY - 30);
      expect(Math.abs(fullY - halfY * 2)).toBeLessThan(1);
      clock.advance(600);
      await expect(fullDone).resolves.toMatchObject({ reason: "finished" });

      // Overlapping blend comparison: mid-blend at +200 ms with blend: 400 differs from default 120 ms,
      // and blend: 0 snaps immediately at +0 ms instead of holding the previous pose.
      void stage.running.call("playClip", {
        element: { scene: "arena", element: "hero-a" },
        clip: "jump",
        blend: 0,
      });
      clock.advance(600);
      draw();
      const midAirY = firstVertexY(built, "hero-a")!;
      expect(midAirY).toBeLessThan(-40);

      // Start `idle` (near rest, y ~ 0) over `jump` with blend: 400 and sample at +200 ms (past default 120 ms).
      const slowIdle = stage.running.call("playClip", {
        element: { scene: "arena", element: "hero-a" },
        clip: "idle",
        blend: 400,
      });
      clock.advance(200);
      draw();
      const midBlendY = firstVertexY(built, "hero-a")!;
      // Halfway between mid-air jump and idle: clearly still elevated (default 120 ms would already be at idle ~0).
      expect(midBlendY).toBeLessThan(-10);
      await stage.running.call("stopClip", {
        element: { scene: "arena", element: "hero-a" },
      });
      await slowIdle;

      // Now compare blend: 0 at +0 ms over `jump`: jumps immediately to idle (~0) instead of staying in mid-air.
      void stage.running.call("playClip", {
        element: { scene: "arena", element: "hero-a" },
        clip: "jump",
        blend: 0,
      });
      clock.advance(600);
      draw();
      expect(firstVertexY(built, "hero-a")!).toBeLessThan(-40);
      const instantIdle = stage.running.call("playClip", {
        element: { scene: "arena", element: "hero-a" },
        clip: "idle",
        blend: 0,
      });
      draw();
      expect(firstVertexY(built, "hero-a")!).toBeGreaterThan(-10);
      await stage.running.call("stopClip", {
        element: { scene: "arena", element: "hero-a" },
      });
      await instantIdle;

      // Strength 0 draws no particles for effects while keeping clip end time.
      const zeroEffect = stage.running.call("playSceneClip", {
        scene: "arena",
        clip: "hero-burst",
        strength: 0,
      });
      clock.advance(100);
      draw();
      expect(built.frontContainer("hero-a")!.children).toHaveLength(0);
      clock.advance(350);
      await expect(zeroEffect).resolves.toMatchObject({
        clip: "hero-burst",
        reason: "finished",
      });
    } finally {
      dispose();
    }
  });

  it("lets a clipStarted listener stop, takeOff, or snap the play on the real stage without hanging", async () => {
    const { scene, textures } = await buildJumpFixture();
    const { stage, draw, dispose } = openRealStage(scene, textures);
    try {
      let stopDone: Promise<Record<string, unknown>> | undefined;
      const unlisten = stage.running.listen((event, data) => {
        if (event === "clipStarted" && data["clip"] === "idle") {
          stopDone = stage.running.call("stopClip", {
            play: data["play"] as number,
          });
        }
      });
      const playDone = stage.running.call("playClip", {
        element: { scene: "arena", element: "hero-a" },
        clip: "idle",
      });
      expect((await stopDone)?.["problem"]).toBeUndefined();
      await expect(playDone).resolves.toMatchObject({
        clip: "idle",
        reason: "stopped",
      });
      expect(stage.running.read("playing")).toEqual([]);
      draw();
      unlisten();
    } finally {
      dispose();
    }
  });

  it("reflects hide, fade, and move of a child artwork on the rig's band and reuses the same mesh across look changes", async () => {
    const { scene, textures } = await buildJumpFixture({
      bonusNoRigForHeroA: true,
    });
    const { clock, stage, built, draw, dispose } = openRealStage(
      scene,
      textures,
    );
    try {
      void stage.running.call("playClip", {
        element: { scene: "arena", element: "hero-a" },
        clip: "jump",
        blend: 0,
      });
      clock.advance(400);
      draw();
      const meshBefore = meshOf(built, "hero-a")!;
      expect(meshBefore).toBeDefined();
      const artBand = meshBefore.parent!;

      // Hiding, fading, and moving the child artwork element must apply to the rig band.
      const heroArt = { scene: "arena", element: "hero-a-art" };
      await stage.running.call("hide", { element: heroArt });
      draw();
      expect(artBand.visible).toBe(false);

      await stage.running.call("show", { element: heroArt });
      await stage.running.call("fade", { element: heroArt, to: 0 });
      draw();
      expect(artBand.visible).toBe(true);
      expect(artBand.alpha).toBe(0);

      await stage.running.call("fade", { element: heroArt, to: 1 });
      await stage.running.call("move", { element: heroArt, x: 110, y: -20 });
      draw();
      expect(artBand.alpha).toBe(1);
      expect(artBand.position.x).toBe(110);
      expect(artBand.position.y).toBe(-20);

      // Switching to bonus look (no rig -> rests) and back reuses the exact same Mesh node.
      const countNodes = (node: Container): number =>
        1 + node.children.reduce((sum, child) => sum + countNodes(child), 0);
      const nodesBefore = countNodes(built.container);

      await stage.running.call("setLook", { scene: "arena", look: "bonus" });
      draw();
      expect(built.art.get("hero-a-art")?.renderable).toBe(true);
      expect(built.art.get("hero-a-art")?.texture.label).toBe("hero-a-bonus");
      expect(meshBefore.destroyed).toBe(false);
      // Mesh must not be visible while resting in bonus look.
      let visibleInChain = true;
      for (let cur: Container | null = meshBefore; cur; cur = cur.parent) {
        if (!cur.visible) {
          visibleInChain = false;
          break;
        }
      }
      expect(visibleInChain).toBe(false);
      expect(countNodes(built.container)).toBe(nodesBefore);

      await stage.running.call("setLook", { scene: "arena" });
      draw();
      expect(meshOf(built, "hero-a")).toBe(meshBefore);
      expect(meshBefore.destroyed).toBe(false);
      expect(countNodes(built.container)).toBe(nodesBefore);
    } finally {
      dispose();
    }
  });

  it("plays a replacement clip with the same name on the same element without changing the trigger call", async () => {
    const first = await buildJumpFixture();
    // Replace the `jump` clip on `hero-a` with a new clip id and opposite displacement (downward +40 px).
    const replacedDoc: MotionDocument = {
      ...first.motionDoc,
      clips: first.motionDoc.clips.map((clip) =>
        clip.kind === "movement" &&
        clip.target.kind === "element" &&
        clip.target.id === "hero-a" &&
        clip.name === "jump"
          ? {
              ...clip,
              id: "hero-a-jump-v2",
              whole: [
                { at: 0, pose: [0, 0, 0, 1, 1] },
                { at: 0.5, pose: [0, 40, 0, 1, 1] },
                { at: 1, pose: [0, 0, 0, 1, 1] },
              ],
              bones: [],
            }
          : clip,
      ),
    };
    const checksum = await motionChecksum(replacedDoc);
    const secondScene = await loadSceneMotion(
      readScene({
        ...first.scene.document,
        animation: { ...first.scene.document.animation!, motion: checksum },
      }),
      replacedDoc,
    );

    const call = {
      element: { scene: "arena", element: "hero-a" },
      clip: "jump",
      blend: 0,
    };
    const stage1 = openRealStage(first.scene, first.textures, {
      idle: { "hero-a": null, "hero-b": null },
    });
    const stage2 = openRealStage(secondScene, first.textures, {
      idle: { "hero-a": null, "hero-b": null },
    });
    try {
      void stage1.stage.running.call("playClip", call);
      void stage2.stage.running.call("playClip", call);
      stage1.clock.advance(600);
      stage2.clock.advance(600);
      stage1.draw();
      stage2.draw();
      // Original jump rises (y < -40); replacement clip with the same name drops (y > +30).
      expect(firstVertexY(stage1.built, "hero-a")!).toBeLessThan(-40);
      expect(firstVertexY(stage2.built, "hero-a")!).toBeGreaterThan(30);
    } finally {
      stage1.dispose();
      stage2.dispose();
    }
  });

  it("clears retained stopped poses on snap so the first drawing matches a clean snap", async () => {
    const { scene, textures } = await buildJumpFixture();
    const dirty = openRealStage(scene, textures);
    const clean = openRealStage(scene, textures);
    try {
      void dirty.stage.running.call("playClip", {
        element: { scene: "arena", element: "hero-a" },
        clip: "jump",
        blend: 0,
      });
      dirty.clock.advance(608);
      clean.clock.advance(608);
      dirty.draw();
      await dirty.stage.running.call("stopClip", {
        element: { scene: "arena", element: "hero-a" },
      });

      // Immediate snap on both stages; the first drawing and subsequent frames must match cleanly.
      dirty.stage.running.snap();
      clean.stage.running.snap();
      for (let frame = 0; frame < 4; frame += 1) {
        if (frame > 0) {
          dirty.clock.advance(16);
          clean.clock.advance(16);
        }
        dirty.draw();
        clean.draw();
        expect(firstVertexY(dirty.built, "hero-a")!).toBeCloseTo(
          firstVertexY(clean.built, "hero-a")!,
          4,
        );
      }
    } finally {
      dirty.dispose();
      clean.dispose();
    }
  });

  it("keeps unchanged hero-b mesh, play, and place when switching to a rigged bonus look for hero-a", async () => {
    const { scene, textures } = await buildJumpFixture();
    const { clock, stage, built, draw, dispose } = openRealStage(
      scene,
      textures,
    );
    try {
      void stage.running.call("playClip", {
        element: { scene: "arena", element: "hero-a" },
        clip: "jump",
        blend: 0,
      });
      clock.advance(608);
      draw();
      const heroBMeshBefore = meshOf(built, "hero-b")!;
      const heroBYBefore = firstVertexY(built, "hero-b")!;
      expect(heroBMeshBefore).toBeDefined();

      // Switch to bonus look where hero-a has a different rigged picture and hero-b is unchanged.
      await stage.running.call("setLook", { scene: "arena", look: "bonus" });
      draw();
      expect(meshOf(built, "hero-b")).toBe(heroBMeshBefore);
      expect(heroBMeshBefore.destroyed).toBe(false);
      expect(firstVertexY(built, "hero-b")!).toBeCloseTo(heroBYBefore, 4);
      // Neither element shows its rest sprite while its rig is active.
      expect(built.art.get("hero-a-art")?.renderable).toBe(false);
      expect(built.art.get("hero-b-art")?.renderable).toBe(false);

      // Return to normal look: hero-b still keeps the exact same mesh.
      await stage.running.call("setLook", { scene: "arena" });
      draw();
      expect(meshOf(built, "hero-b")).toBe(heroBMeshBefore);
      expect(heroBMeshBefore.destroyed).toBe(false);
      expect(built.art.get("hero-a-art")?.renderable).toBe(false);
      expect(built.art.get("hero-b-art")?.renderable).toBe(false);
    } finally {
      dispose();
    }
  });

  it("refreshes a kept element's own-picture shadow rest position when a look changes it at rest or mid-movement", async () => {
    // 1. Switch look at rest, then play a whole-element movement on hero-b.
    {
      const { scene, textures } = await buildJumpFixture({
        heroBShadowLook: true,
      });
      const { clock, stage, built, draw, dispose } = openRealStage(
        scene,
        textures,
      );
      try {
        draw();
        const meshBefore = meshOf(built, "hero-b")!;
        const shadow = built.art.get("hero-b-shadow")!;
        expect(shadow.position.x).toBeCloseTo(-35);
        expect(shadow.position.y).toBeCloseTo(-10);

        await stage.running.call("setLook", { scene: "arena", look: "bonus" });
        draw();
        expect(meshOf(built, "hero-b")).toBe(meshBefore);
        expect(shadow.position.x).toBeCloseTo(-5);
        expect(shadow.position.y).toBeCloseTo(-2);

        const done = stage.running.call("playClip", {
          element: { scene: "arena", element: "hero-b" },
          clip: "jump",
          blend: 0,
        });
        clock.advance(385);
        draw();
        // Mid-movement: shadow moved upward from (-5, -2) with whole element.
        expect(shadow.position.y).toBeLessThan(-30);

        clock.advance(450);
        draw();
        await done;
        // After movement ends: shadow rests at bonus pivot (-5, -2), NOT old (-35, -10).
        expect(shadow.position.x).toBeCloseTo(-5);
        expect(shadow.position.y).toBeCloseTo(-2);
        expect(meshOf(built, "hero-b")).toBe(meshBefore);
      } finally {
        dispose();
      }
    }

    // 2. Switch look in the middle of hero-b's whole-element movement.
    {
      const { scene, textures } = await buildJumpFixture({
        heroBShadowLook: true,
      });
      const { clock, stage, built, draw, dispose } = openRealStage(
        scene,
        textures,
      );
      try {
        const done = stage.running.call("playClip", {
          element: { scene: "arena", element: "hero-b" },
          clip: "jump",
          blend: 0,
        });
        clock.advance(385);
        draw();
        const meshBefore = meshOf(built, "hero-b")!;
        const heroBYBefore = firstVertexY(built, "hero-b")!;
        const shadow = built.art.get("hero-b-shadow")!;
        expect(shadow.position.y).toBeLessThan(-30);

        // Switch to bonus look mid-movement: hero-b keeps its mesh, play, and place.
        await stage.running.call("setLook", { scene: "arena", look: "bonus" });
        draw();
        expect(meshOf(built, "hero-b")).toBe(meshBefore);
        expect(firstVertexY(built, "hero-b")!).toBeCloseTo(heroBYBefore, 4);

        // Finish movement: shadow must settle at bonus rest (-5, -2), NOT (-35, -10) or a moved pose.
        clock.advance(450);
        draw();
        await done;
        expect(shadow.position.x).toBeCloseTo(-5);
        expect(shadow.position.y).toBeCloseTo(-2);
        expect(meshOf(built, "hero-b")).toBe(meshBefore);
      } finally {
        dispose();
      }
    }
  });

  it("switches motion-driven elements and their followers at once during timed look transitions while other pieces ease softly", async () => {
    const restPos = (look: "normal" | "bonus") =>
      look === "bonus" ? { x: -5, y: -2 } : { x: -35, y: -10 };

    const playJump = (stage: ReturnType<typeof openRealStage>["stage"]) =>
      stage.running.call("playClip", {
        element: { scene: "arena", element: "hero-b" },
        clip: "jump",
        blend: 0,
      });

    for (const kind of ["in", "out", "reverse"] as const) {
      for (const timing of ["before", "during", "after"] as const) {
        const { scene, textures } = await buildJumpFixture({
          heroBShadowLook: true,
          staticBannerLook: true,
        });
        const { clock, stage, built, draw, dispose } = openRealStage(
          scene,
          textures,
        );
        try {
          draw();
          const shadow = built.art.get("hero-b-shadow")!;
          if (kind === "out") {
            await stage.running.call("setLook", {
              scene: "arena",
              look: "bonus",
            });
            draw();
          }

          let firstJump: Promise<unknown> | undefined;
          if (timing === "before") {
            firstJump = playJump(stage);
            clock.advance(200);
            draw();
          }

          const expectedFinalLook = kind === "in" ? "bonus" : "normal";
          const expectedMidLook = kind === "out" ? "normal" : "bonus";
          const firstLookCall = stage.running.call("setLook", {
            scene: "arena",
            ...(expectedMidLook === "bonus" && { look: "bonus" }),
            ms: 600,
          });
          draw();

          // At t = 0 of the timed look change, follower takes new rest immediately (when not mid-jump)
          // and never gets a blend overlay.
          if (timing !== "before") {
            expect(shadow.position.x, `${kind}/${timing} at t=0 x`).toBeCloseTo(
              restPos(expectedMidLook).x,
            );
            expect(shadow.position.y, `${kind}/${timing} at t=0 y`).toBeCloseTo(
              restPos(expectedMidLook).y,
            );
          }

          // Advance to 304 ms (mid-transition).
          clock.advance(304);
          draw();
          const blendsAt304 = built.activeBlendIds();
          expect(
            blendsAt304,
            `${kind}/${timing} static banner eases softly`,
          ).toContain("banner-art");
          expect(
            blendsAt304,
            `${kind}/${timing} shadow gets no blend sprite`,
          ).not.toContain("hero-b-shadow");
          expect(
            blendsAt304,
            `${kind}/${timing} hero-b-art gets no blend sprite`,
          ).not.toContain("hero-b-art");

          if (timing === "during") {
            firstJump = playJump(stage);
            clock.advance(16);
            draw();
          }

          let finalLookCall: Promise<unknown> = firstLookCall;
          if (kind === "reverse") {
            finalLookCall = stage.running.call("setLook", {
              scene: "arena",
              ms: 600,
            });
            draw();
            clock.advance(304);
            draw();
            expect(built.activeBlendIds()).toContain("banner-art");
            expect(built.activeBlendIds()).not.toContain("hero-b-shadow");
          }

          // Finish the timed look transition.
          clock.advance(640);
          draw();
          await finalLookCall;
          expect(built.activeBlendIds()).toEqual([]);

          // Wait for any active first jump to complete.
          if (firstJump) {
            clock.advance(900);
            draw();
            await firstJump;
          }

          const finalRest = restPos(expectedFinalLook);
          expect(
            shadow.position.x,
            `${kind}/${timing} after look+first jump x`,
          ).toBeCloseTo(finalRest.x);
          expect(
            shadow.position.y,
            `${kind}/${timing} after look+first jump y`,
          ).toBeCloseTo(finalRest.y);

          // Start a second jump later: moves upward mid-jump and returns to exact finalRest.
          const secondJump = playJump(stage);
          clock.advance(385);
          draw();
          expect(shadow.position.y).toBeLessThan(finalRest.y - 20);
          clock.advance(500);
          draw();
          await secondJump;
          expect(
            shadow.position.x,
            `${kind}/${timing} after second jump x`,
          ).toBeCloseTo(finalRest.x);
          expect(
            shadow.position.y,
            `${kind}/${timing} after second jump y`,
          ).toBeCloseTo(finalRest.y);
        } finally {
          dispose();
        }
      }
    }
  });

  it("softly fades a rigged figure across a timed look transition with the same curve as static pieces, surviving reversal and layout turn with matching transforms", async () => {
    const smoothstep = (x: number) => x * x * (3 - 2 * x);
    const curveAlphas = (u: number) => {
      const split = 2 / 3;
      const clamped = Math.min(1, Math.max(0, u));
      return {
        topAlpha: clamped >= split ? 1 : smoothstep(clamped / split),
        baseAlpha:
          clamped <= split
            ? 1
            : 1 - smoothstep((clamped - split) / (1 - split)),
      };
    };
    const isMesh = (node: Container): node is Mesh => node instanceof Mesh;
    const rawMeshesOf = (built: BuiltStageScene, elementId: string): Mesh[] => {
      const container = built.elements.get(elementId)?.container;
      if (!container) return [];
      const out: Mesh[] = [];
      const walk = (node: Container) => {
        if (isMesh(node)) out.push(node);
        for (const child of node.children) walk(child);
      };
      walk(container);
      return out;
    };
    const meshesOf = (built: BuiltStageScene, elementId: string) =>
      rawMeshesOf(built, elementId).map((mesh) => ({
        mesh,
        label: mesh.texture.label,
        alpha: mesh.alpha,
        renderable: mesh.renderable,
        x: mesh.position.x,
        y: mesh.position.y,
        sx: mesh.scale.x,
        sy: mesh.scale.y,
        rotation: mesh.rotation,
        skewX: mesh.skew.x,
        skewY: mesh.skew.y,
        pivotX: mesh.pivot.x,
        pivotY: mesh.pivot.y,
      }));
    const expectSameTransform = (
      pair: ReturnType<typeof meshesOf>,
      label: string,
    ) => {
      expect(pair, `${label}: expected 2 meshes`).toHaveLength(2);
      const [a, b] = pair;
      expect(b!.x, `${label}: x`).toBeCloseTo(a!.x, 4);
      expect(b!.y, `${label}: y`).toBeCloseTo(a!.y, 4);
      expect(b!.sx, `${label}: scale.x`).toBeCloseTo(a!.sx, 4);
      expect(b!.sy, `${label}: scale.y`).toBeCloseTo(a!.sy, 4);
      expect(b!.rotation, `${label}: rotation`).toBeCloseTo(a!.rotation, 4);
      expect(b!.skewX, `${label}: skew.x`).toBeCloseTo(a!.skewX, 4);
      expect(b!.skewY, `${label}: skew.y`).toBeCloseTo(a!.skewY, 4);
      expect(b!.pivotX, `${label}: pivot.x`).toBeCloseTo(a!.pivotX, 4);
      expect(b!.pivotY, `${label}: pivot.y`).toBeCloseTo(a!.pivotY, 4);
    };

    // 1. Curve parity + matching place/scale/rotation/skew/pivot at start, middle,
    //    after turn to portrait (distinct scale), reversal, and turn back to landscape.
    {
      const { scene, textures } = await buildJumpFixture({
        portraitHeroBonus: true,
        heroAPortraitScale: { x: 0.75, y: 0.85 },
      });
      const { clock, stage, built, turn, draw, dispose } = openRealStage(
        scene,
        textures,
      );
      try {
        draw();
        expect(meshesOf(built, "hero-a")).toHaveLength(1);
        expect(meshesOf(built, "hero-a")[0]?.label).toBe("hero-a-land");

        const toBonus = stage.running.call("setLook", {
          scene: "arena",
          look: "bonus",
          ms: 600,
        });
        draw();
        const atStart = meshesOf(built, "hero-a");
        expectSameTransform(atStart, "start");
        expect(atStart[0]?.x).toBeCloseTo(-40, 4);
        expect(atStart[0]?.y).toBeCloseTo(-120, 4);
        expect(atStart[0]?.label).toBe("hero-a-land");
        expect(atStart[0]?.alpha).toBe(1);
        expect(atStart[1]?.label).toBe("hero-a-bonus");
        expect(atStart[1]?.alpha).toBe(0);

        clock.advance(16);
        draw();
        const at16 = meshesOf(built, "hero-a");
        expectSameTransform(at16, "16 ms");
        expect(at16[0]?.label).toBe("hero-a-land");
        expect(at16[0]?.alpha).toBe(1);
        expect(at16[1]?.label).toBe("hero-a-bonus");
        expect(at16[1]!.alpha).toBeCloseTo(curveAlphas(16 / 600).topAlpha, 4);
        expect(at16[1]!.alpha).toBeLessThan(0.01);

        clock.advance(288);
        draw();
        const atMid = meshesOf(built, "hero-a");
        expectSameTransform(atMid, "middle");
        expect(atMid[0]?.label).toBe("hero-a-land");
        expect(atMid[0]?.alpha).toBe(1);
        expect(atMid[1]?.label).toBe("hero-a-bonus");
        expect(atMid[1]!.alpha).toBeCloseTo(curveAlphas(304 / 600).topAlpha, 4);

        // Turn to portrait mid-transition: continues along the curve with portrait scale/place on both meshes.
        turn(true);
        draw();
        const afterTurn = meshesOf(built, "hero-a");
        expectSameTransform(afterTurn, "after turn to portrait");
        expect(afterTurn[0]?.sx).toBeCloseTo(0.75, 4);
        expect(afterTurn[0]?.sy).toBeCloseTo(0.85, 4);
        expect(afterTurn[0]?.label).toBe("hero-a-port");
        expect(afterTurn[0]?.alpha).toBe(1);
        expect(afterTurn[1]?.label).toBe("hero-a-bonus");
        expect(afterTurn[1]!.alpha).toBeCloseTo(atMid[1]!.alpha, 4);

        // At 496 ms (final third): new picture whole on top, old fades out underneath.
        clock.advance(192);
        draw();
        const at496 = meshesOf(built, "hero-a");
        expectSameTransform(at496, "496 ms");
        expect(at496[0]?.label).toBe("hero-a-port");
        expect(at496[0]!.alpha).toBeCloseTo(
          curveAlphas(496 / 600).baseAlpha,
          4,
        );
        expect(at496[1]?.label).toBe("hero-a-bonus");
        expect(at496[1]?.alpha).toBe(1);

        // Reverse mid-transition and turn back to landscape: both meshes still share place and scale!
        const backNormal = stage.running.call("setLook", {
          scene: "arena",
          ms: 600,
        });
        draw();
        const onReverse = meshesOf(built, "hero-a");
        expectSameTransform(onReverse, "on reverse");
        expect(onReverse[0]?.label).toBe("hero-a-port");
        expect(onReverse[0]!.alpha).toBeCloseTo(at496[0]!.alpha, 4);
        expect(onReverse[1]?.label).toBe("hero-a-bonus");
        expect(onReverse[1]!.alpha).toBeCloseTo(at496[1]!.alpha, 4);

        turn(false);
        draw();
        const afterTurnBack = meshesOf(built, "hero-a");
        expectSameTransform(afterTurnBack, "after turning back to landscape");
        expect(afterTurnBack[0]?.x).toBeCloseTo(-40, 4);
        expect(afterTurnBack[0]?.y).toBeCloseTo(-120, 4);
        expect(afterTurnBack[0]?.sx).toBeCloseTo(1, 4);
        expect(afterTurnBack[0]?.sy).toBeCloseTo(1, 4);

        // If the rig's own mesh transform changes mid-fade, the sibling follows on the next draw.
        afterTurnBack[0]!.mesh.rotation = 0.25;
        afterTurnBack[0]!.mesh.skew.set(0.1, -0.05);
        afterTurnBack[0]!.mesh.pivot.set(3, 5);
        draw();
        expectSameTransform(
          meshesOf(built, "hero-a"),
          "mid-fade transform follow",
        );

        clock.advance(640);
        draw();
        await Promise.all([toBonus, backNormal]);
        const atEnd = meshesOf(built, "hero-a");
        expect(atEnd).toHaveLength(1);
        expect(atEnd[0]?.label).toBe("hero-a-land");
        expect(atEnd[0]?.alpha).toBe(1);
        expect(atEnd[0]?.renderable).toBe(true);
      } finally {
        dispose();
      }
    }
  });

  it("keeps the cheering pose whole during a special-win look fade until the squash swap, then resumes the resting fade along the curve", async () => {
    const smoothstep = (x: number) => x * x * (3 - 2 * x);
    const curveAlphas = (u: number) => {
      const split = 2 / 3;
      const clamped = Math.min(1, Math.max(0, u));
      return {
        topAlpha: clamped >= split ? 1 : smoothstep(clamped / split),
        baseAlpha:
          clamped <= split
            ? 1
            : 1 - smoothstep((clamped - split) / (1 - split)),
      };
    };
    const meshesOf = (built: BuiltStageScene, elementId: string) => {
      const container = built.elements.get(elementId)?.container;
      if (!container) return [];
      const out: {
        readonly mesh: Mesh;
        readonly label: string | undefined;
        readonly alpha: number;
        readonly renderable: boolean;
        readonly x: number;
        readonly y: number;
        readonly sx: number;
        readonly sy: number;
      }[] = [];
      const isMesh = (node: Container): node is Mesh => node instanceof Mesh;
      const walk = (node: Container) => {
        if (isMesh(node)) {
          out.push({
            mesh: node,
            label: node.texture.label,
            alpha: node.alpha,
            renderable: node.renderable,
            x: node.position.x,
            y: node.position.y,
            sx: node.scale.x,
            sy: node.scale.y,
          });
        }
        for (const child of node.children) walk(child);
      };
      walk(container);
      return out;
    };

    // 2. End of a special win with a second picture and cheering pose: every 16 ms of way-back
    //    shows exactly one pose, cheer stays whole until the squash swap, then the resting fade
    //    resumes from the current time with no opacity jump beyond the curve.
    {
      const { scene, textures } = await buildJumpFixture({
        portraitHeroBonus: true,
        cheerPicture: true,
      });
      const { clock, stage, built, draw, dispose } = openRealStage(
        scene,
        textures,
      );
      try {
        await stage.running.call("setLook", { scene: "arena", look: "bonus" });
        void stage.running.call("playClip", {
          element: { scene: "arena", element: "hero-a" },
          clip: "win-cheer",
        });
        clock.advance(200);
        draw();
        expect(meshesOf(built, "hero-a")[0]?.label).toBe("hero-a-cheer");

        // Special win ends: look fades back over 600 ms while way-back (360 ms, swaps at 162 ms) runs.
        const toNormal = stage.running.call("setLook", {
          scene: "arena",
          ms: 600,
        });
        await stage.running.call("stopClip", {
          element: { scene: "arena", element: "hero-a" },
          clip: "win-cheer",
          quiet: true,
        });
        const wayBack = stage.running.call("playClip", {
          element: { scene: "arena", element: "hero-a" },
          clip: "way-back",
        });

        let swapCount = 0;
        let prevPoseKind: "cheer" | "rest" | undefined;
        let prevBonusAlpha: number | undefined;
        let prevLandAlpha: number | undefined;
        let prevU = 0;

        for (let t = 0; t <= 640; t += 16) {
          if (t > 0) clock.advance(16);
          draw();
          const all = meshesOf(built, "hero-a");
          const visible = all.filter((m) => m.renderable && m.alpha > 0);
          const cheerVis = visible.filter((m) => m.label === "hero-a-cheer");
          const restVis = visible.filter((m) => m.label !== "hero-a-cheer");
          expect(
            cheerVis.length > 0 && restVis.length > 0,
            `t=${t} ms: cheer and rest must never show together`,
          ).toBe(false);
          const poseKind: "cheer" | "rest" =
            cheerVis.length > 0 ? "cheer" : "rest";
          if (prevPoseKind !== undefined && prevPoseKind !== poseKind) {
            swapCount += 1;
          }

          if (t < 162) {
            expect(poseKind, `t=${t} ms: must still show cheer`).toBe("cheer");
            expect(cheerVis).toHaveLength(1);
            expect(cheerVis[0]!.alpha, `t=${t} ms: cheer must be whole`).toBe(
              1,
            );
          } else if (t < 600) {
            expect(poseKind, `t=${t} ms: must show resting pose`).toBe("rest");
            expect(all, `special-win end t=${t} ms`).toHaveLength(2);
            expect(all[1]!.x).toBeCloseTo(all[0]!.x, 4);
            expect(all[1]!.y).toBeCloseTo(all[0]!.y, 4);
            expect(all[1]!.sx).toBeCloseTo(all[0]!.sx, 4);
            expect(all[1]!.sy).toBeCloseTo(all[0]!.sy, 4);
            const u = t / 600;
            const expected = curveAlphas(u);
            const bonus = all.find((m) => m.label === "hero-a-bonus");
            const land = all.find((m) => m.label === "hero-a-land");
            expect(bonus?.alpha, `t=${t} ms: bonus alpha`).toBeCloseTo(
              expected.baseAlpha,
              4,
            );
            expect(land?.alpha, `t=${t} ms: land alpha`).toBeCloseTo(
              expected.topAlpha,
              4,
            );
            if (prevPoseKind === "rest") {
              const prevExpected = curveAlphas(prevU);
              const maxBonusDelta =
                Math.abs(expected.baseAlpha - prevExpected.baseAlpha) + 1e-4;
              const maxLandDelta =
                Math.abs(expected.topAlpha - prevExpected.topAlpha) + 1e-4;
              expect(
                Math.abs(bonus!.alpha - prevBonusAlpha!),
                `t=${t} ms: bonus alpha step`,
              ).toBeLessThanOrEqual(maxBonusDelta);
              expect(
                Math.abs(land!.alpha - prevLandAlpha!),
                `t=${t} ms: land alpha step`,
              ).toBeLessThanOrEqual(maxLandDelta);
            }
            prevBonusAlpha = bonus!.alpha;
            prevLandAlpha = land!.alpha;
          } else {
            expect(all, `t=${t} ms: only one mesh after end`).toHaveLength(1);
            expect(all[0]?.label).toBe("hero-a-land");
            expect(all[0]?.alpha).toBe(1);
            expect(all[0]?.renderable).toBe(true);
          }
          prevPoseKind = poseKind;
          prevU = Math.min(1, t / 600);
        }
        expect(swapCount).toBe(1);
        await Promise.all([toNormal, wayBack]);
      } finally {
        dispose();
      }
    }
  });

  it("keeps look transition progress on repeated timed requests and across turns from equal-picture layouts into differing layouts", async () => {
    const smoothstep = (x: number) => x * x * (3 - 2 * x);
    const curveAlphas = (u: number) => {
      const split = 2 / 3;
      const clamped = Math.min(1, Math.max(0, u));
      return {
        topAlpha: clamped >= split ? 1 : smoothstep(clamped / split),
        baseAlpha:
          clamped <= split
            ? 1
            : 1 - smoothstep((clamped - split) / (1 - split)),
      };
    };
    const meshesOf = (built: BuiltStageScene, elementId: string) => {
      const container = built.elements.get(elementId)?.container;
      if (!container) return [];
      const out: {
        readonly mesh: Mesh;
        readonly label: string | undefined;
        readonly alpha: number;
        readonly renderable: boolean;
        readonly x: number;
        readonly y: number;
        readonly sx: number;
        readonly sy: number;
      }[] = [];
      const isMesh = (node: Container): node is Mesh => node instanceof Mesh;
      const walk = (node: Container) => {
        if (isMesh(node)) {
          out.push({
            mesh: node,
            label: node.texture.label,
            alpha: node.alpha,
            renderable: node.renderable,
            x: node.position.x,
            y: node.position.y,
            sx: node.scale.x,
            sy: node.scale.y,
          });
        }
        for (const child of node.children) walk(child);
      };
      walk(container);
      return out;
    };

    // 3. Same timed request 16 ms later AND turn from equal-picture layout into differing layout.
    {
      const { scene, textures } = await buildJumpFixture({
        portraitHeroBonus: true,
      });
      const { clock, stage, built, draw, dispose } = openRealStage(
        scene,
        textures,
      );
      try {
        draw();
        const first = stage.running.call("setLook", {
          scene: "arena",
          look: "bonus",
          ms: 600,
        });
        clock.advance(16);
        draw();
        const beforeRepeat = meshesOf(built, "hero-a");
        expect(beforeRepeat).toHaveLength(2);
        const u16 = 16 / 600;
        expect(beforeRepeat[1]!.alpha).toBeCloseTo(
          curveAlphas(u16).topAlpha,
          4,
        );

        // Asking for the same timed look 16 ms later must NOT snap bonus to alpha 1.
        const second = stage.running.call("setLook", {
          scene: "arena",
          look: "bonus",
          ms: 600,
        });
        draw();
        const onRepeat = meshesOf(built, "hero-a");
        expect(onRepeat, "on repeated timed setLook").toHaveLength(2);
        expect(onRepeat[1]!.x).toBeCloseTo(onRepeat[0]!.x, 4);
        expect(onRepeat[1]!.y).toBeCloseTo(onRepeat[0]!.y, 4);
        expect(onRepeat[0]?.label).toBe("hero-a-land");
        expect(onRepeat[0]?.alpha).toBe(1);
        expect(onRepeat[1]?.label).toBe("hero-a-bonus");
        expect(onRepeat[1]!.alpha).toBeCloseTo(curveAlphas(u16).topAlpha, 4);

        clock.advance(16);
        draw();
        const uAfter = u16 + (1 - u16) * (16 / 600);
        const afterRepeat = meshesOf(built, "hero-a");
        expect(afterRepeat[1]!.alpha).toBeCloseTo(
          curveAlphas(uAfter).topAlpha,
          4,
        );

        clock.advance(600);
        draw();
        await Promise.all([first, second]);
        expect(meshesOf(built, "hero-a")).toHaveLength(1);
      } finally {
        dispose();
      }
    }
    {
      const { scene, textures } = await buildJumpFixture({
        portraitOnlyHeroBonus: true,
      });
      const { clock, stage, built, turn, draw, dispose } = openRealStage(
        scene,
        textures,
      );
      try {
        draw();
        // Landscape: normal and bonus both use hero-a-land (no pair needed there).
        const toBonus = stage.running.call("setLook", {
          scene: "arena",
          look: "bonus",
          ms: 600,
        });
        clock.advance(304);
        draw();
        expect(meshesOf(built, "hero-a")).toHaveLength(1);
        expect(meshesOf(built, "hero-a")[0]?.label).toBe("hero-a-land");

        // Turn to portrait where normal (hero-a-port) and bonus (hero-a-bonus) differ:
        // transition progress must continue at u = 304/600 along the curve.
        turn(true);
        draw();
        const inPortrait = meshesOf(built, "hero-a");
        expect(inPortrait, "turn from equal layout to differing").toHaveLength(
          2,
        );
        expect(inPortrait[1]!.x).toBeCloseTo(inPortrait[0]!.x, 4);
        expect(inPortrait[1]!.y).toBeCloseTo(inPortrait[0]!.y, 4);
        expect(inPortrait[0]?.label).toBe("hero-a-port");
        expect(inPortrait[0]?.alpha).toBe(1);
        expect(inPortrait[1]?.label).toBe("hero-a-bonus");
        expect(inPortrait[1]!.alpha).toBeCloseTo(
          curveAlphas(304 / 600).topAlpha,
          4,
        );

        clock.advance(320);
        draw();
        await toBonus;
        const done = meshesOf(built, "hero-a");
        expect(done).toHaveLength(1);
        expect(done[0]?.label).toBe("hero-a-bonus");
        expect(done[0]?.alpha).toBe(1);
      } finally {
        dispose();
      }
    }
  });

  it("clears the look transition on skip, jump, and motion clear, leaving one whole mesh with no second behind", async () => {
    const meshesOf = (built: BuiltStageScene, elementId: string) => {
      const container = built.elements.get(elementId)?.container;
      if (!container) return [];
      const out: {
        readonly mesh: Mesh;
        readonly label: string | undefined;
        readonly alpha: number;
        readonly renderable: boolean;
      }[] = [];
      const isMesh = (node: Container): node is Mesh => node instanceof Mesh;
      const walk = (node: Container) => {
        if (isMesh(node)) {
          out.push({
            mesh: node,
            label: node.texture.label,
            alpha: node.alpha,
            renderable: node.renderable,
          });
        }
        for (const child of node.children) walk(child);
      };
      walk(container);
      return out;
    };

    // 4. Skip, jump (replay), and lost graphics in the middle leave one mesh, whole, with no second behind.
    {
      const { scene, textures } = await buildJumpFixture({
        portraitHeroBonus: true,
      });
      const { clock, stage, built, stageMotion, draw, dispose } = openRealStage(
        scene,
        textures,
      );
      try {
        draw();
        // 4a. Skip (snap) mid-transition.
        void stage.running.call("setLook", {
          scene: "arena",
          look: "bonus",
          ms: 600,
        });
        clock.advance(300);
        draw();
        const beforeSnap = meshesOf(built, "hero-a");
        expect(beforeSnap).toHaveLength(2);
        const oldSibling = beforeSnap[0]!.mesh;
        stage.running.snap();
        draw();
        const afterSnap = meshesOf(built, "hero-a");
        expect(afterSnap).toHaveLength(1);
        expect(afterSnap[0]?.label).toBe("hero-a-bonus");
        expect(afterSnap[0]?.alpha).toBe(1);
        expect(afterSnap[0]?.renderable).toBe(true);
        expect(oldSibling.destroyed).toBe(true);

        // 4b. Jump (replay rewind) mid-transition.
        await stage.running.call("setLook", { scene: "arena" });
        draw();
        const unwind = stage.running.replay!.remember();
        void stage.running.call("setLook", {
          scene: "arena",
          look: "bonus",
          ms: 600,
        });
        clock.advance(300);
        draw();
        expect(meshesOf(built, "hero-a")).toHaveLength(2);
        unwind();
        draw();
        const afterJump = meshesOf(built, "hero-a");
        expect(afterJump).toHaveLength(1);
        expect(afterJump[0]?.label).toBe("hero-a-land");
        expect(afterJump[0]?.alpha).toBe(1);
        expect(afterJump[0]?.renderable).toBe(true);

        // 4c. Request without time clears transition immediately.
        void stage.running.call("setLook", {
          scene: "arena",
          look: "bonus",
          ms: 600,
        });
        clock.advance(304);
        draw();
        expect(meshesOf(built, "hero-a")).toHaveLength(2);
        await stage.running.call("setLook", { scene: "arena" });
        draw();
        const afterInstant = meshesOf(built, "hero-a");
        expect(afterInstant).toHaveLength(1);
        expect(afterInstant[0]?.label).toBe("hero-a-land");
        expect(afterInstant[0]?.alpha).toBe(1);
        expect(afterInstant[0]?.renderable).toBe(true);

        // 4d. Direct motion clear (reset) and lost-graphics restore mid-transition
        //     both leave one whole mesh with no second mesh behind.
        void stage.running.call("setLook", {
          scene: "arena",
          look: "bonus",
          ms: 600,
        });
        clock.advance(304);
        draw();
        expect(meshesOf(built, "hero-a")).toHaveLength(2);
        stageMotion.hooks.clear?.("arena");
        draw();
        const afterClear = meshesOf(built, "hero-a");
        expect(afterClear).toHaveLength(1);
        expect(afterClear[0]?.label).toBe("hero-a-bonus");
        expect(afterClear[0]?.alpha).toBe(1);
        expect(afterClear[0]?.renderable).toBe(true);

        await stage.running.call("setLook", { scene: "arena" });
        const toBonusRestore = stage.running.call("setLook", {
          scene: "arena",
          look: "bonus",
          ms: 600,
        });
        clock.advance(304);
        draw();
        expect(meshesOf(built, "hero-a")).toHaveLength(2);
        stageMotion.prepare();
        draw();
        clock.advance(320);
        draw();
        await toBonusRestore;
        const afterRestoreFinish = meshesOf(built, "hero-a");
        expect(afterRestoreFinish).toHaveLength(1);
        expect(afterRestoreFinish[0]?.label).toBe("hero-a-bonus");
        expect(afterRestoreFinish[0]?.alpha).toBe(1);
        expect(afterRestoreFinish[0]?.renderable).toBe(true);
      } finally {
        dispose();
      }
    }
  });

  it("changes look in one picture (no blend pair) for packed poses, differently packed or different-region looks, and multi-part figures", async () => {
    const isMesh = (node: Container): node is Mesh => node instanceof Mesh;
    const meshesOf = (built: BuiltStageScene, elementId: string) => {
      const container = built.elements.get(elementId)?.container;
      if (!container) return [];
      const out: {
        readonly label: string | undefined;
        readonly alpha: number;
        readonly renderable: boolean;
        readonly u0: number;
        readonly u1: number;
      }[] = [];
      const walk = (node: Container) => {
        if (isMesh(node)) {
          const uvs = node.geometry.uvs;
          out.push({
            label: node.texture.label,
            alpha: node.alpha,
            renderable: node.renderable,
            u0: uvs[0] ?? 0,
            u1: uvs[2] ?? 0,
          });
        }
        for (const child of node.children) walk(child);
      };
      walk(container);
      return out;
    };

    const withCustomHeroRigs = async (
      buildRigs: (base: {
        readonly land: Rig;
        readonly bonus: Rig;
      }) => readonly Rig[],
      extraTextures: readonly string[],
      cheerClips = false,
    ) => {
      const {
        scene: baseScene,
        textures,
        motionDoc,
      } = await buildJumpFixture({
        portraitHeroBonus: true,
        cheerPicture: cheerClips,
      });
      const land = motionDoc.rigs.find(
        (r) => r.target.kind === "element" && r.variant.id === "hero-a-land",
      )!;
      const bonus = motionDoc.rigs.find(
        (r) => r.target.kind === "element" && r.variant.id === "hero-a-bonus",
      )!;
      const nextRigs = [
        ...motionDoc.rigs.filter(
          (r) =>
            !(
              r.target.kind === "element" &&
              r.target.id === "hero-a" &&
              (r.variant.id === "hero-a-land" ||
                r.variant.id === "hero-a-bonus")
            ),
        ),
        ...buildRigs({ land, bonus }),
      ];
      const nextDoc: MotionDocument = { ...motionDoc, rigs: nextRigs };
      const nextChecksum = await motionChecksum(nextDoc);
      const patchedDoc = {
        ...baseScene.document,
        animation: {
          ...baseScene.document.animation!,
          motion: nextChecksum,
          pictures: [
            ...(baseScene.document.animation?.pictures ?? []),
            ...extraTextures,
          ],
        },
      };
      const scene = await loadSceneMotion(readScene(patchedDoc), nextDoc);
      for (const id of extraTextures) {
        const tex = new Texture();
        tex.label = id;
        textures.set(id, tex);
      }
      return { scene, textures };
    };

    // 1. Two poses packed in one texture: cheer stays whole until way-back swaps it,
    //    and every 16 ms frame draws exactly one whole mesh with its own sub-region UVs.
    {
      const atlasSize = { width: 160, height: 120 };
      const restPacked = {
        size: atlasSize,
        region: { x: 0, y: 0, width: 80, height: 120 },
      };
      const cheerPacked = {
        size: atlasSize,
        region: { x: 80, y: 0, width: 80, height: 120 },
      };
      const { scene, textures } = await withCustomHeroRigs(
        ({ land, bonus }) => [
          {
            ...land,
            parts: land.parts.map((p) => ({
              ...p,
              pictureId: "hero-a-land-sheet",
              packed: restPacked,
              pictures: {
                cheer: { pictureId: "hero-a-land-sheet", packed: cheerPacked },
              },
            })),
          },
          {
            ...bonus,
            parts: bonus.parts.map((p) => ({
              ...p,
              pictureId: "hero-a-bonus-sheet",
              packed: restPacked,
              pictures: {
                cheer: { pictureId: "hero-a-bonus-sheet", packed: cheerPacked },
              },
            })),
          },
        ],
        ["hero-a-land-sheet", "hero-a-bonus-sheet"],
        true,
      );
      const { clock, stage, built, draw, dispose } = openRealStage(
        scene,
        textures,
      );
      try {
        await stage.running.call("setLook", { scene: "arena", look: "bonus" });
        void stage.running.call("playClip", {
          element: { scene: "arena", element: "hero-a" },
          clip: "win-cheer",
        });
        clock.advance(200);
        draw();

        const toNormal = stage.running.call("setLook", {
          scene: "arena",
          ms: 600,
        });
        await stage.running.call("stopClip", {
          element: { scene: "arena", element: "hero-a" },
          clip: "win-cheer",
          quiet: true,
        });
        const wayBack = stage.running.call("playClip", {
          element: { scene: "arena", element: "hero-a" },
          clip: "way-back",
        });

        for (let t = 0; t <= 640; t += 16) {
          if (t > 0) clock.advance(16);
          draw();
          const all = meshesOf(built, "hero-a");
          expect(all, `packed poses t=${t} ms: one mesh only`).toHaveLength(1);
          expect(all[0]!.alpha, `packed poses t=${t} ms: whole`).toBe(1);
          expect(all[0]!.renderable, `packed poses t=${t} ms: visible`).toBe(
            true,
          );
          expect(all[0]!.label).toBe("hero-a-land-sheet");
          if (t < 162) {
            expect(all[0]!.u0, `t=${t} ms: cheer sub-region`).toBeCloseTo(
              0.5,
              4,
            );
            expect(all[0]!.u1, `t=${t} ms: cheer sub-region`).toBeCloseTo(1, 4);
          } else {
            expect(all[0]!.u0, `t=${t} ms: rest sub-region`).toBeCloseTo(0, 4);
            expect(all[0]!.u1, `t=${t} ms: rest sub-region`).toBeCloseTo(
              0.5,
              4,
            );
          }
        }
        await Promise.all([toNormal, wayBack]);
      } finally {
        dispose();
      }
    }

    // 2a. Two looks packed differently in their textures: single whole mesh with its own UVs.
    {
      const atlasSize = { width: 160, height: 120 };
      const { scene, textures } = await withCustomHeroRigs(
        ({ land, bonus }) => [
          {
            ...land,
            parts: land.parts.map((p) => ({
              ...p,
              packed: {
                size: atlasSize,
                region: { x: 0, y: 0, width: 80, height: 120 },
              },
            })),
          },
          {
            ...bonus,
            parts: bonus.parts.map((p) => ({
              ...p,
              packed: {
                size: atlasSize,
                region: { x: 80, y: 0, width: 80, height: 120 },
              },
            })),
          },
        ],
        [],
      );
      const { clock, stage, built, draw, dispose } = openRealStage(
        scene,
        textures,
      );
      try {
        draw();
        const toBonus = stage.running.call("setLook", {
          scene: "arena",
          look: "bonus",
          ms: 600,
        });
        for (const step of [0, 16, 288, 192, 128]) {
          if (step > 0) clock.advance(step);
          draw();
          const all = meshesOf(built, "hero-a");
          expect(all, `differently packed step=${step}`).toHaveLength(1);
          expect(all[0]!.label).toBe("hero-a-bonus");
          expect(all[0]!.alpha).toBe(1);
          expect(all[0]!.renderable).toBe(true);
          expect(all[0]!.u0).toBeCloseTo(0.5, 4);
          expect(all[0]!.u1).toBeCloseTo(1, 4);
        }
        await toBonus;
      } finally {
        dispose();
      }
    }

    // 2b. Unpacked single-part looks with differing part regions: no fade pair (shared geometry would mismatch).
    {
      const { scene, textures } = await withCustomHeroRigs(
        ({ land, bonus }) => [
          land,
          {
            ...bonus,
            parts: bonus.parts.map((p) => ({
              ...p,
              region: { x: 0, y: 0, width: 80, height: 100 },
            })),
          },
        ],
        [],
      );
      const { clock, stage, built, draw, dispose } = openRealStage(
        scene,
        textures,
      );
      try {
        draw();
        const toBonus = stage.running.call("setLook", {
          scene: "arena",
          look: "bonus",
          ms: 600,
        });
        for (const step of [0, 304, 320]) {
          if (step > 0) clock.advance(step);
          draw();
          const all = meshesOf(built, "hero-a");
          expect(all, `different region step=${step}`).toHaveLength(1);
          expect(all[0]!.label).toBe("hero-a-bonus");
          expect(all[0]!.alpha).toBe(1);
          expect(all[0]!.renderable).toBe(true);
        }
        await toBonus;
      } finally {
        dispose();
      }
    }

    // 3. Multi-part figure where one look has an extra part (normal: body + hat, bonus: body only):
    //    never creates a blend pair or squeezes the whole picture onto the unmatched part.
    {
      const { scene, textures } = await withCustomHeroRigs(
        ({ land, bonus }) => [
          {
            ...land,
            parts: [
              land.parts[0]!,
              {
                id: "hat",
                pictureId: "hero-a-hat",
                region: { x: 10, y: 0, width: 60, height: 30 },
                mesh: {
                  vertices: [
                    [10, 0, [["torso", 1]]],
                    [70, 0, [["torso", 1]]],
                    [70, 30, [["torso", 1]]],
                    [10, 30, [["torso", 1]]],
                  ],
                  indices: [0, 1, 2, 0, 2, 3],
                },
              },
            ],
          },
          bonus,
        ],
        ["hero-a-hat"],
      );
      const { clock, stage, built, draw, dispose } = openRealStage(
        scene,
        textures,
      );
      try {
        draw();
        expect(meshesOf(built, "hero-a").map((m) => m.label)).toEqual([
          "hero-a-land",
          "hero-a-hat",
        ]);

        // Normal (2 parts) -> Bonus (1 part): only bonus's single part, whole.
        const toBonus = stage.running.call("setLook", {
          scene: "arena",
          look: "bonus",
          ms: 600,
        });
        for (const step of [0, 16, 288, 320]) {
          if (step > 0) clock.advance(step);
          draw();
          const all = meshesOf(built, "hero-a");
          expect(all, `2-part -> 1-part step=${step}`).toHaveLength(1);
          expect(all[0]!.label).toBe("hero-a-bonus");
          expect(all[0]!.alpha).toBe(1);
          expect(all[0]!.renderable).toBe(true);
        }
        await toBonus;

        // Bonus (1 part) -> Normal (2 parts): only normal's 2 parts, whole, zero blend meshes.
        const toNormal = stage.running.call("setLook", {
          scene: "arena",
          ms: 600,
        });
        for (const step of [0, 16, 288, 320]) {
          if (step > 0) clock.advance(step);
          draw();
          const all = meshesOf(built, "hero-a");
          expect(all, `1-part -> 2-part step=${step}`).toHaveLength(2);
          expect(all.map((m) => m.label)).toEqual([
            "hero-a-land",
            "hero-a-hat",
          ]);
          for (const m of all) {
            expect(m.alpha).toBe(1);
            expect(m.renderable).toBe(true);
          }
        }
        await toNormal;
      } finally {
        dispose();
      }
    }
  });

  it("plays a named-picture clip on the stage, switches faces across a look change, and includes portrait named pictures in required animation pictures", async () => {
    const { scene, textures, motionDoc } = await buildJumpFixture();
    const withNamed: MotionDocument = {
      ...motionDoc,
      rigs: motionDoc.rigs.map((rig) => {
        if (rig.target.kind !== "element" || rig.target.id !== "hero-a") {
          return rig;
        }
        return {
          ...rig,
          parts: rig.parts.map((part) => ({
            ...part,
            pictures: { closed: { pictureId: `${rig.variant.id}-closed` } },
          })),
        };
      }),
      clips: [
        ...motionDoc.clips,
        {
          kind: "movement",
          id: "hero-a-blink",
          name: "blink",
          target: { kind: "element", id: "hero-a" },
          length: 1000,
          hold: 0,
          strength: 1,
          easing: "even",
          bones: [],
          pictures: [
            {
              partId: "body",
              keys: [
                { at: 0.2, picture: "closed" },
                { at: 0.6, picture: null },
              ],
            },
          ],
        },
      ],
    };
    const nextHash = await motionChecksum(withNamed);
    const updatedDoc = {
      ...scene.document,
      animation: {
        ...scene.document.animation!,
        motion: nextHash,
      },
    };
    const namedScene = await loadSceneMotion(readScene(updatedDoc), withNamed);
    // Portrait named picture is collected by loadSceneMotion so missing portrait pictures disable animation cleanly with a warning.
    expect(namedScene.motion?.pictures).toContain("hero-a-port-closed");

    const texLandClosed = new Texture({ label: "hero-a-land-closed" });
    const texPortClosed = new Texture({ label: "hero-a-port-closed" });
    const texBonusClosed = new Texture({ label: "hero-a-bonus-closed" });
    const namedTextures = new Map(textures);
    namedTextures.set("hero-a-land-closed", texLandClosed);
    namedTextures.set("hero-a-port-closed", texPortClosed);
    namedTextures.set("hero-a-bonus-closed", texBonusClosed);

    const { clock, stage, built, draw, dispose } = openRealStage(
      namedScene,
      namedTextures,
    );
    try {
      const done = stage.running.call("playClip", {
        element: { scene: "arena", element: "hero-a" },
        clip: "blink",
        blend: 0,
      });
      clock.advance(100);
      draw();
      expect(meshOf(built, "hero-a")?.texture).toBe(
        namedTextures.get("hero-a-land"),
      );

      clock.advance(200); // t = 300 ms: closed eyes in base look
      draw();
      expect(meshOf(built, "hero-a")?.texture).toBe(texLandClosed);

      // Switch to bonus look mid-blink: stage updates and shows the bonus look's closed face,
      // while hero-b (whose picture stays) keeps the exact same Mesh node with no new nodes created.
      const heroBMeshBefore = meshOf(built, "hero-b");
      expect(heroBMeshBefore).toBeDefined();
      await stage.running.call("setLook", { scene: "arena", look: "bonus" });
      draw();
      expect(meshOf(built, "hero-a")?.texture).toBe(texBonusClosed);
      expect(meshOf(built, "hero-b")).toBe(heroBMeshBefore);

      // Past 600 ms: returns to bonus look's open face.
      clock.advance(400); // t = 700 ms
      draw();
      expect(meshOf(built, "hero-a")?.texture).toBe(
        namedTextures.get("hero-a-bonus"),
      );

      clock.advance(400);
      draw();
      await done;
    } finally {
      dispose();
    }

    // Missing Portrait named picture causes createStageMotion to fail cleanly so stage/index.ts warns and rests.
    const withoutPortraitClosed = new Map(namedTextures);
    withoutPortraitClosed.delete("hero-a-port-closed");
    const builtMissing = buildScene(
      namedScene,
      withoutPortraitClosed,
      () => {},
    );
    expect(() =>
      createStageMotion(
        { [namedScene.id]: namedScene },
        new Map([[namedScene.id, { built: builtMissing }]]),
        withoutPortraitClosed,
        () => {},
        () => 0,
      ),
    ).toThrow(/hero-a-port-closed/);
  });
});

describe("symbol clips on real Pixi stage", () => {
  async function buildSymbolFixture() {
    const cherryV = makeVariant("cherry-1", 100, 100, {
      assetId: "cherry",
      pivot: { x: 50, y: 50 },
    });
    const cherryBonusV = makeVariant("cherry-bonus", 100, 100, {
      assetId: "cherry",
      pivot: { x: 50, y: 50 },
    });
    const cherryShadowV = makeVariant("cherry-shadow-1", 100, 100, {
      assetId: "cherry-shadow",
      pivot: { x: 50, y: 50 },
    });
    const lemonV = makeVariant("lemon-1", 100, 100, {
      assetId: "lemon",
      pivot: { x: 50, y: 50 },
    });
    const overlayV = makeVariant("overlay-1", 500, 300, {
      assetId: "overlay",
      pivot: { x: 0, y: 0 },
    });
    const frameV = makeVariant("frame-1", 540, 340, {
      assetId: "frame",
      pivot: { x: 270, y: 170 },
    });
    const bgV = makeVariant("bg-1", 640, 360, {
      assetId: "bg",
      pivot: { x: 0, y: 0 },
    });
    const symRig = (
      id: string,
      variant: BuiltScene["variants"][number],
    ): Rig => ({
      target: { kind: "symbol", id },
      variant,
      bones: [{ id: "root", name: "root", joint: { x: 50, y: 50 } }],
      parts: [
        {
          id: "body",
          pictureId: variant.id,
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
    });
    const motionDoc: MotionDocument = {
      schemaVersion: 1,
      rigs: [symRig("cherry", cherryV), symRig("lemon", lemonV)],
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
            { at: 0.35, pose: [0, 14, 0, 1.24, 0.74] },
            { at: 1, pose: [0, 0, 0, 1, 1] },
          ],
          bones: [],
        },
        {
          kind: "movement",
          id: "cherry-win",
          name: "win",
          target: { kind: "symbol", id: "cherry" },
          length: 900,
          strength: 1,
          hold: 0,
          easing: "even",
          whole: [
            { at: 0, pose: [0, 0, 0, 1, 1] },
            { at: 0.5, pose: [0, -30, 0, 1.5, 1.5] },
            { at: 1, pose: [0, 0, 0, 1, 1] },
          ],
          bones: [],
        },
        {
          kind: "movement",
          id: "lemon-win",
          name: "win",
          target: { kind: "symbol", id: "lemon" },
          length: 600,
          strength: 1,
          hold: 0,
          easing: "even",
          whole: [
            { at: 0, pose: [0, 0, 0, 1, 1] },
            { at: 0.5, pose: [0, -20, 0, 1.3, 1.3] },
            { at: 1, pose: [0, 0, 0, 1, 1] },
          ],
          bones: [],
        },
      ],
    };
    const checksum = await motionChecksum(motionDoc);
    const raw = BuiltScene.parse({
      projectId: "sym-arena",
      sceneId: "sym-arena",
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
            assetId: "frame",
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
            assetId: "overlay",
            variantId: "overlay-1",
          },
          { id: "reels", name: "cells", kind: "reels" },
          {
            id: "bg",
            name: "bg",
            kind: "background",
            assetId: "bg",
            variantId: "bg-1",
          },
        ],
      },
      layouts: {
        landscape: {
          size: { width: 640, height: 360 },
          safeArea: { x: 0, y: 0, width: 640, height: 360 },
          placements: {
            frame: place(320, 180),
            "reel-area": place(0, 0),
            overlay: place(70, 30),
            reels: place(0, 0),
            bg: place(0, 0),
          },
        },
        portrait: {
          size: { width: 360, height: 640 },
          safeArea: { x: 0, y: 0, width: 360, height: 640 },
          placements: {
            frame: place(180, 320),
            "reel-area": place(0, 0),
            overlay: place(20, 100),
            reels: place(0, 0),
            bg: place(0, 0),
          },
        },
      },
      grid: {
        opening: { x: 70, y: 30, width: 500, height: 300 },
        columns: 5,
        rows: 3,
        symbols: Array.from({ length: 15 }, (_, i) =>
          i % 2 === 0 ? "cherry" : "lemon",
        ),
      },
      symbols: [
        {
          id: "cherry",
          name: "Cherry",
          assetId: "cherry",
          variantId: "cherry-1",
          shadow: { assetId: "cherry-shadow", variantId: "cherry-shadow-1" },
        },
        {
          id: "lemon",
          name: "Lemon",
          assetId: "lemon",
          variantId: "lemon-1",
        },
      ],
      looks: [
        {
          id: "bonus",
          name: "Bonus",
          symbols: [{ id: "cherry", variantId: "cherry-bonus" }],
        },
      ],
      variants: [
        cherryV,
        cherryBonusV,
        cherryShadowV,
        lemonV,
        overlayV,
        frameV,
        bgV,
      ],
      animation: {
        motion: checksum,
        pictures: [],
        fitted: [
          { target: { kind: "symbol", id: "cherry" }, variant: "cherry-1" },
          { target: { kind: "symbol", id: "lemon" }, variant: "lemon-1" },
        ],
      },
    });
    const scene = await loadSceneMotion(readScene(raw), motionDoc);
    const textures = new Map<string, Texture>([
      ["cherry-1", new Texture({ source: Texture.WHITE.source })],
      ["cherry-bonus", new Texture({ source: Texture.WHITE.source })],
      ["cherry-shadow-1", new Texture({ source: Texture.WHITE.source })],
      ["lemon-1", new Texture({ source: Texture.WHITE.source })],
      ["overlay-1", new Texture({ source: Texture.WHITE.source })],
      ["frame-1", new Texture({ source: Texture.WHITE.source })],
      ["bg-1", new Texture({ source: Texture.WHITE.source })],
    ]);
    return { scene, textures };
  }

  function symbolMesh(built: BuiltStageScene, col: number, row: number) {
    const slot = built.symbolSlot(col, row);
    const root = slot?.rigParent.children[0];
    const band = root?.children[0];
    const mesh = band?.children[0];
    return mesh instanceof Mesh ? mesh : undefined;
  }

  it("dims a losing symbol once, by its color, also while its clip takes over and hands back", async () => {
    const { scene, textures } = await buildSymbolFixture();
    const { clock, stage, built, draw, dispose } = openRealStage(
      scene,
      textures,
    );
    try {
      const area = stage.system.element({
        scene: "sym-arena",
        element: "reels",
      });
      const reel = area.reel(0);
      const nodes = [80, 180, 280].map((y, row) => {
        const node = reel.attachSymbol({ x: 120, y }, row);
        node.show("cherry");
        return node;
      });
      /** The share of its red that a picture keeps: its own tint and every one above. */
      const share = (node: Container | null): number =>
        node ? ((node.tint >> 16) / 255) * share(node.parent) : 1;
      const slot = (row: number) => built.symbolSlot(0, row)!;
      const shadows = () =>
        built.elements
          .get("reels")!
          .container.children[0]!.children[1]!.children[0]!.children.filter(
            (child) => child.visible,
          );
      // The shadow lies in a layer of its own.
      const untouched = shadows().map((shadow) => shadow.tint);
      area.setSymbolWin!({
        sheetOpacity: 0,
        nonWinnerScale: 0.95,
        othersBrightness: 0.6,
        winners: [{ reel: 0, row: 0, brightness: 1, glowOpacity: 0 }],
      });
      draw();
      expect(share(slot(1).sprite)).toBeCloseTo(0.6, 2);
      expect(share(slot(0).cell)).toBe(1);
      expect(shadows().map((shadow) => shadow.tint)).toEqual(
        untouched.map((tint, row) => scaleHexTint(tint, row === 0 ? 1 : 0.6)),
      );

      const done = nodes[1]!.playClip("win");
      clock.advance(100);
      draw();
      expect(share(symbolMesh(built, 0, 1)!)).toBeCloseTo(0.6, 2);
      clock.advance(1000);
      await done;
      draw();
      expect(share(slot(1).sprite)).toBeCloseTo(0.6, 2);

      area.setSymbolWin!(undefined);
      draw();
      expect(share(slot(1).sprite)).toBe(1);
    } finally {
      dispose();
    }
  });

  it("leaves a winner that a clip draws at its own size, with no light and no still picture", async () => {
    const { scene, textures } = await buildSymbolFixture();
    const { clock, stage, built, draw, dispose } = openRealStage(
      scene,
      textures,
    );
    try {
      const area = stage.system.element({
        scene: "sym-arena",
        element: "reels",
      });
      const reel = area.reel(0);
      const nodes = [80, 180, 280].map((y, row) => {
        const node = reel.attachSymbol({ x: 120, y }, row);
        node.show("cherry");
        return node;
      });
      const win = () =>
        area.setSymbolWin?.({
          sheetOpacity: 0,
          nonWinnerScale: 1,
          othersBrightness: 0.55,
          winners: [0, 1].map((row) => ({
            reel: 0,
            row,
            brightness: 1,
            glowOpacity: 0.5,
            light: 0.22,
            scale: 1.1,
          })),
        });
      const winnersLayer = () => {
        const layer = built.elements
          .get("reels")
          ?.container.children[0]?.children.at(-1);
        if (!layer) throw new Error("The winners' layer is missing.");
        return layer;
      };
      /** The added light that is drawn: the third group of the winners' layer. */
      const lights = () => {
        const winners = winnersLayer();
        return winners.children[2]?.children.filter((child) => child.visible);
      };
      /** The glows of winners: the first group of the winners' layer. */
      const glows = () =>
        winnersLayer().children[0]?.children.filter((child) => child.visible);
      area.prepareSymbolGlows?.();
      win();
      draw();
      const grownGlows = glows()?.map((glow) => glow.scale.x) ?? [];
      expect(grownGlows).toHaveLength(2);
      expect(lights()?.map((light) => light.alpha)).toEqual([0.22, 0.22]);
      expect(lights()?.map((light) => light.blendMode)).toEqual(["add", "add"]);

      /** The still pictures of winners: the second group of the winners' layer. */
      const stills = () => {
        const winners = winnersLayer();
        return winners.children[1]?.children.filter((child) => child.visible);
      };
      const [grown, second] = stills()?.map((still) => still.scale.x) ?? [];
      expect(second).toBe(grown);
      const done = nodes[1]?.playClip("win");
      clock.advance(100);
      // Whether the resting picture shows is the clip's choice, and the win leaves it so.
      const own = built.symbolSlot(0, 1)?.sprite.renderable;
      win();
      draw();
      // The clip draws the second winner: no still picture lies behind or over it.
      const clipped = built.symbolSlot(0, 1);
      const lifted = built.liftedLayer;
      if (!clipped || !lifted) throw new Error("The clip's cell is missing.");
      expect(clipped.cell.parent).toBe(lifted);
      // Its glow is at its own size from this first picture on.
      expect(glows()?.map((glow) => glow.scale.x)).toEqual([
        grownGlows[0],
        expect.closeTo((grownGlows[1] ?? 0) / 1.1, 6),
      ]);
      expect(lights()).toHaveLength(1);
      expect(stills()).toHaveLength(1);
      expect(clipped.sprite.renderable).toBe(own);
      expect(clipped.cell.scale.x).toBe(1);
      clock.advance(1000);
      await done;
      win();
      draw();
      expect(lights()).toHaveLength(1);
      // Its still picture is back, at the size the clip had, and stays without the light.
      expect(stills()).toHaveLength(2);
      expect(stills()?.map((still) => still.scale.x)).toEqual([
        grown,
        expect.closeTo((second ?? 0) / 1.1, 6),
      ]);
      const layer = winnersLayer();
      area.setSymbolWin?.(undefined);
      draw();
      expect(layer.visible).toBe(false);
    } finally {
      dispose();
    }
  });

  it("lifts the whole cell out of the mask behind overlay and frame, keeps shadow inside mask, preserves order, and puts it back", async () => {
    const { scene, textures } = await buildSymbolFixture();
    const { clock, stage, built, draw, dispose } = openRealStage(
      scene,
      textures,
    );
    try {
      const area = stage.system.element({
        scene: "sym-arena",
        element: "reels",
      });
      const r0 = area.reel(0);
      const cell0 = r0.attachSymbol({ x: 120, y: 80 }, 0);
      const cell1 = r0.attachSymbol({ x: 120, y: 180 }, 1);
      const cell2 = r0.attachSymbol({ x: 120, y: 280 }, 2);
      cell0.show("cherry");
      cell1.show("cherry");
      cell2.show("cherry");

      const reelsContainer = built.elements.get("reels")!.container;
      const reelAreaContainer = built.elements.get("reel-area")!.container;
      const overlayContainer = built.elements.get("overlay")!.container;
      const frameContainer = built.elements.get("frame")!.container;
      const liftedLayer = built.liftedLayer!;
      const strips = reelsContainer.children[0]!;
      const shadowLayer = strips.children[1]!;

      // Lifted layer is unmasked, after strips inside reels, behind overlay and frame.
      expect(strips.mask).toBeTruthy();
      expect(liftedLayer.mask).toBeFalsy();
      expect(reelsContainer.getChildIndex(liftedLayer)).toBeGreaterThan(
        reelsContainer.getChildIndex(strips),
      );
      expect(reelAreaContainer.getChildIndex(overlayContainer)).toBeGreaterThan(
        reelAreaContainer.getChildIndex(reelsContainer),
      );
      expect(built.container.getChildIndex(frameContainer)).toBeGreaterThan(
        built.container.getChildIndex(reelAreaContainer),
      );

      const homeSlot0 = built.symbolSlot(0, 0)!.cell.parent!;
      const homeSlot2 = built.symbolSlot(0, 2)!.cell.parent!;
      const reel0Attached = homeSlot0.parent!;
      const initialOrder = [...reel0Attached.children];

      // Lift row 2 first, then row 0: lower row (2) must stay in front of row 0!
      const p2 = cell2.playClip("win");
      const p0 = cell0.playClip("win");
      draw();

      expect(built.symbolSlot(0, 0)!.cell.parent).toBe(liftedLayer);
      expect(built.symbolSlot(0, 2)!.cell.parent).toBe(liftedLayer);
      expect(
        liftedLayer.getChildIndex(built.symbolSlot(0, 2)!.cell),
      ).toBeGreaterThan(
        liftedLayer.getChildIndex(built.symbolSlot(0, 0)!.cell),
      );
      // Shadow stays inside shadowLayer (inside the mask)!
      expect(shadowLayer.parent).toBe(strips);
      expect(shadowLayer.children[0]!.children).toHaveLength(3);
      // Rest sprite is hidden while rig plays so symbol is never drawn twice.
      expect(built.symbolSlot(0, 0)!.cell.children[0]!.renderable).toBe(false);

      // Hide and fade on reel-area hold for lifted symbols too.
      await stage.running.call("hide", {
        element: { scene: "sym-arena", element: "reel-area" },
      });
      expect(reelAreaContainer.visible).toBe(false);
      await stage.running.call("show", {
        element: { scene: "sym-arena", element: "reel-area" },
      });
      await stage.running.call("fade", {
        element: { scene: "sym-arena", element: "reel-area" },
        to: 0.4,
      });
      expect(reelAreaContainer.alpha).toBeCloseTo(0.4);

      // Finish clips: cells return to their exact original homeSlots and order!
      clock.advance(950);
      draw();
      await Promise.all([p0, p2]);
      expect(built.symbolSlot(0, 0)!.cell.parent).toBe(homeSlot0);
      expect(built.symbolSlot(0, 2)!.cell.parent).toBe(homeSlot2);
      expect(liftedLayer.children).toHaveLength(0);
      expect(reel0Attached.children).toEqual(initialOrder);
      expect(built.symbolSlot(0, 0)!.cell.children[0]!.renderable).toBe(true);
    } finally {
      dispose();
    }
  });

  it("shares textures across five cells of one symbol while each copy has its own time, and never double-draws across symbol swaps", async () => {
    const { scene, textures } = await buildSymbolFixture();
    const { clock, stage, built, draw, dispose } = openRealStage(
      scene,
      textures,
    );
    try {
      const area = stage.system.element({
        scene: "sym-arena",
        element: "reels",
      });
      const nodes = [0, 1, 2, 3, 4].map((col) => {
        const node = area
          .reel(col)
          .attachSymbol({ x: 120 + col * 100, y: 80 }, 0);
        node.show("cherry");
        return node;
      });
      const plays = nodes.map((node, col) => {
        if (col > 0) clock.advance(100);
        return node.playClip("win", { blend: 0 });
      });
      // Advance 50 ms so t = 450 ms: col 0 is at peak (450 ms, scale 1.5), col 4 is at 50 ms!
      clock.advance(50);
      draw();

      const meshes = [0, 1, 2, 3, 4].map((col) => symbolMesh(built, col, 0)!);
      expect(meshes.every((m) => m !== undefined)).toBe(true);
      // All five copies share the exact same Texture instance.
      const cherryTex = textures.get("cherry-1");
      expect(meshes.every((m) => m.texture === cherryTex)).toBe(true);
      // Each copy has its own deformed vertex positions (different times -> different Y)!
      const ys = meshes.map((m) => (m.geometry as MeshGeometry).positions[1]!);
      expect(new Set(ys.map((y) => y.toFixed(2))).size).toBe(5);
      expect(ys[0]!).toBeLessThan(ys[4]!);

      clock.advance(1000);
      draw();
      await Promise.all(plays);

      // Swap cell (0, 0): cherry -> lemon -> cherry; rest sprite must never re-enable while cherry plays!
      nodes[0]!.show("lemon");
      const lemonPlay = nodes[0]!.playClip("win", { blend: 0 });
      clock.advance(300);
      draw();
      expect(built.symbolSlot(0, 0)!.cell.children[0]!.renderable).toBe(false);
      clock.advance(400);
      draw();
      await lemonPlay;
      expect(built.symbolSlot(0, 0)!.cell.children[0]!.renderable).toBe(true);

      nodes[0]!.show("cherry");
      const cherryAgain = nodes[0]!.playClip("win", { blend: 0 });
      clock.advance(300);
      draw();
      expect(built.symbolSlot(0, 0)!.cell.children[0]!.renderable).toBe(false);
      clock.advance(700);
      draw();
      await cherryAgain;
      expect(built.symbolSlot(0, 0)!.cell.children[0]!.renderable).toBe(true);
    } finally {
      dispose();
    }
  });

  it("rests when a look switches to a symbol variant without a rig and resumes when switched back", async () => {
    const { scene, textures } = await buildSymbolFixture();
    const { clock, stage, built, draw, dispose } = openRealStage(
      scene,
      textures,
    );
    try {
      const area = stage.system.element({
        scene: "sym-arena",
        element: "reels",
      });
      const cell = area.reel(0).attachSymbol({ x: 120, y: 80 }, 0);
      cell.show("cherry");
      const play = cell.playClip("win", { blend: 0 });
      clock.advance(300);
      draw();
      expect(built.symbolSlot(0, 0)!.cell.children[0]!.renderable).toBe(false);

      // Bonus look gives cherry "cherry-bonus" (no rig) -> rests while play keeps ticking!
      await stage.running.call("setLook", {
        scene: "sym-arena",
        look: "bonus",
      });
      draw();
      expect(built.symbolSlot(0, 0)!.cell.children[0]!.renderable).toBe(true);
      expect(stage.running.read("playing")).toHaveLength(1);

      // Back to normal look at t=450 -> resumes moving at peak with no jump in time!
      clock.advance(150);
      await stage.running.call("setLook", { scene: "sym-arena" });
      draw();
      expect(built.symbolSlot(0, 0)!.cell.children[0]!.renderable).toBe(false);
      const mesh = symbolMesh(built, 0, 0)!;
      expect((mesh.geometry as MeshGeometry).positions[1]!).toBeLessThan(-40);

      clock.advance(500);
      draw();
      await play;
      expect(built.symbolSlot(0, 0)!.cell.children[0]!.renderable).toBe(true);
    } finally {
      dispose();
    }
  });

  it("eases an interrupted land or win clip smoothly back to rest inside the mask over 120 ms at 16 ms and 50 ms frames, cuts on snap, and never bends another symbol", async () => {
    const { scene, textures } = await buildSymbolFixture();
    const speed = 28 / 1000; // default 28 cells/s
    const speedUpMs = 250;
    const cellHeight = 100;
    const travelCells = (ms: number) =>
      ms < speedUpMs
        ? (speed * ms * ms) / (2 * speedUpMs)
        : speed * (ms - speedUpMs / 2);

    for (const scenario of [
      { clip: "land", interruptAt: 105, restHeight: 100, peakDelta: 26 },
      { clip: "win", interruptAt: 450, restHeight: 100, peakDelta: 50 },
    ] as const) {
      for (const frameMs of [16, 50] as const) {
        const { clock, stage, built, draw, dispose } = openRealStage(
          scene,
          textures,
        );
        try {
          const area = stage.system.element({
            scene: "sym-arena",
            element: "reels",
          });
          const reel0 = area.reel(0);
          const cell0 = reel0.attachSymbol({ x: 120, y: 80 }, 0);
          const cell1 = reel0.attachSymbol({ x: 120, y: 180 }, 1);
          cell0.show("cherry");
          cell1.show("lemon");
          const slot0 = built.symbolSlot(0, 0)!;
          const slot1 = built.symbolSlot(0, 1)!;
          const homeSlot0 = slot0.cell.parent!;
          const sprite0 = slot0.cell.children[0]!;
          const sprite1 = slot1.cell.children[0]!;

          const play = cell0.playClip(scenario.clip, { blend: 0 });
          clock.advance(scenario.interruptAt);
          draw();
          expect(slot0.cell.parent).toBe(built.liftedLayer);

          const measureCell0 = () => {
            const mesh = symbolMesh(built, 0, 0);
            let meshVisible = mesh !== undefined;
            for (
              let cur = mesh as
                { visible: boolean; parent?: unknown } | undefined;
              cur && cur !== slot0.rigParent;
              cur = cur.parent as typeof cur
            ) {
              if (!cur.visible) {
                meshVisible = false;
                break;
              }
            }
            // Never both drawn and never neither drawn.
            expect(sprite0.renderable !== meshVisible).toBe(true);
            // Sibling symbol on the same strip stays unbent at rest.
            expect(sprite1.renderable).toBe(true);
            expect(symbolMesh(built, 0, 1)).toBeUndefined();
            if (!meshVisible || !mesh) {
              return { height: scenario.restHeight, centerY: 80 };
            }
            const pos = (mesh.geometry as MeshGeometry).positions;
            const ys = [pos[1]!, pos[3]!, pos[5]!, pos[7]!];
            const minY = Math.min(...ys);
            const maxY = Math.max(...ys);
            return {
              height: maxY - minY,
              centerY: (minY + maxY) / 2,
            };
          };

          const beforeStop = measureCell0();
          expect(
            Math.abs(beforeStop.height - scenario.restHeight),
          ).toBeGreaterThan(20);

          // Timed stop on a single cell: clip ends immediately, playing is empty,
          // and the cell stays lifted above the mask until its 120 ms ease-out ends.
          cell0.stopClips();
          const result = await play;
          expect(result.reason).toBe("stopped");
          expect(stage.running.read("playing")).toEqual([]);
          expect(slot0.cell.parent).toBe(built.liftedLayer);
          draw();

          // Frame 0 (same frame as stop): pose has not jumped!
          const atStop = measureCell0();
          expect(Math.abs(atStop.height - beforeStop.height)).toBeLessThan(1);
          expect(Math.abs(atStop.centerY - beforeStop.centerY)).toBeLessThan(1);

          // Step frame by frame while the strip travels down during the 120 ms ease-out.
          let prev = atStop;
          let elapsed = 0;
          const maxStep = scenario.peakDelta * (frameMs / 120) * 1.45 + 2;
          while (elapsed < 120) {
            clock.advance(frameMs);
            elapsed += frameMs;
            const cellsMoved = travelCells(elapsed);
            if (elapsed < 120) {
              // At default 28 cells/s the strip has not moved a full cell before 120 ms.
              expect(cellsMoved).toBeLessThan(1);
            }
            reel0.move(0, cellsMoved * cellHeight);
            draw();
            const cur = measureCell0();
            const deltaH = Math.abs(cur.height - prev.height);
            expect(deltaH).toBeLessThanOrEqual(maxStep);
            if (elapsed < 120) {
              // Still easing toward rest, not yet snapped to rest!
              expect(
                Math.abs(cur.height - scenario.restHeight),
              ).toBeGreaterThan(0.5);
              expect(sprite0.renderable).toBe(false);
              expect(slot0.cell.parent).toBe(built.liftedLayer);
            }
            prev = cur;
          }
          // First clock frame >= 120 ms: completely back at rest sprite and inside homeSlot.
          clock.advance(16);
          draw();
          expect(sprite0.renderable).toBe(true);
          expect(slot0.cell.parent).toBe(homeSlot0);
          expect(measureCell0().height).toBe(scenario.restHeight);
        } finally {
          dispose();
        }
      }
    }

    // Snap, explicit cut, and spin start (column stop) lower the cell back into
    // the mask immediately; snap and cut also clear the pose immediately while
    // spin start continues easing inside the mask.
    const { clock, stage, built, draw, dispose } = openRealStage(
      scene,
      textures,
    );
    try {
      const area = stage.system.element({
        scene: "sym-arena",
        element: "reels",
      });
      const cell0 = area.reel(0).attachSymbol({ x: 120, y: 80 }, 0);
      cell0.show("cherry");
      const slot0 = built.symbolSlot(0, 0)!;
      const homeSlot0 = slot0.homeSlot;
      const sprite0 = slot0.cell.children[0]!;

      const p1 = cell0.playClip("win", { blend: 0 });
      clock.advance(450);
      draw();
      cell0.stopClips();
      await p1;
      clock.advance(40);
      draw();
      expect(sprite0.renderable).toBe(false);
      expect(slot0.cell.parent).toBe(built.liftedLayer);
      stage.running.snap();
      draw();
      expect(sprite0.renderable).toBe(true);
      expect(slot0.cell.parent).toBe(homeSlot0);

      const p2 = cell0.playClip("win", { blend: 0 });
      clock.advance(450);
      draw();
      cell0.stopClips();
      await p2;
      clock.advance(40);
      draw();
      expect(sprite0.renderable).toBe(false);
      expect(slot0.cell.parent).toBe(built.liftedLayer);
      cell0.stopClips(undefined, { cut: true });
      draw();
      expect(sprite0.renderable).toBe(true);
      expect(slot0.cell.parent).toBe(homeSlot0);

      const p3 = cell0.playClip("win", { blend: 0 });
      clock.advance(450);
      draw();
      area.stopSymbolClips({ columns: [0] });
      await p3;
      draw();
      expect(slot0.cell.parent).toBe(homeSlot0);
      expect(sprite0.renderable).toBe(false);
      clock.advance(120);
      draw();
      expect(sprite0.renderable).toBe(true);
    } finally {
      dispose();
    }
  });

  it("adds zero extra containers when a scene has no symbol clips and still ends symbol clips as missing", async () => {
    const cherryV = makeVariant("cherry-1", 100, 100, {
      assetId: "cherry",
      pivot: { x: 50, y: 50 },
    });
    const bgV = makeVariant("bg-1", 640, 360, {
      assetId: "bg",
      pivot: { x: 0, y: 0 },
    });
    const raw = BuiltScene.parse({
      projectId: "no-sym-clips",
      sceneId: "no-sym-clips",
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
            assetId: "bg",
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
        opening: { x: 0, y: 0, width: 500, height: 300 },
        columns: 5,
        rows: 3,
        symbols: Array.from({ length: 15 }, () => "cherry"),
      },
      symbols: [
        {
          id: "cherry",
          name: "Cherry",
          assetId: "cherry",
          variantId: "cherry-1",
        },
      ],
      variants: [bgV, cherryV],
    });
    const scene = readScene(raw);
    const textures = new Map<string, Texture>([
      ["bg-1", Texture.EMPTY],
      ["cherry-1", Texture.EMPTY],
    ]);
    const { stage, built, dispose } = openRealStage(scene, textures);
    try {
      const area = stage.system.element({
        scene: "no-sym-clips",
        element: "reels",
      });
      const countNodes = (node: Container): number =>
        1 + node.children.reduce((sum, child) => sum + countNodes(child), 0);
      const beforeAttach = countNodes(built.container);
      // Attach 5x3 grid cells: on main each cell adds only 2 sprites (symbol + shadow), 0 wrapper containers!
      const nodes = area.grid.cells.map((col, c) =>
        col.map((box, r) => {
          const n = area
            .reel(c)
            .attachSymbol(
              { x: box.x + box.width / 2, y: box.y + box.height / 2 },
              r,
            );
          n.show("cherry");
          return n;
        }),
      );
      expect(built.liftedLayer).toBeUndefined();
      // Exactly 3 nodes (symbolSprite + blurSprite + shadowSprite) per attached cell, 0 extra wrapper containers!
      expect(countNodes(built.container) - beforeAttach).toBe(15 * 3);
      const res = await nodes[0]![0]!.playClip("win");
      expect(res).toMatchObject({ clip: "win", reason: "missing" });
    } finally {
      dispose();
    }
  });

  it("rebinds cleanly when a symbol node is removed and a new node is attached at the same cell", async () => {
    const { scene, textures } = await buildSymbolFixture();
    const { clock, stage, built, draw, dispose } = openRealStage(
      scene,
      textures,
    );
    try {
      const area = stage.system.element({
        scene: "sym-arena",
        element: "reels",
      });
      const first = area.reel(0).attachSymbol({ x: 120, y: 80 }, 0);
      first.show("cherry");
      const p1 = first.playClip("win", { blend: 0 });
      clock.advance(200);
      draw();
      expect(built.symbolSlot(0, 0)!.cell.children[0]!.renderable).toBe(false);
      first.remove();
      await p1;

      // Attach a brand-new symbol node at the exact same cell (0, 0) and play again!
      const second = area.reel(0).attachSymbol({ x: 120, y: 80 }, 0);
      second.show("cherry");
      const p2 = second.playClip("win", { blend: 0 });
      clock.advance(450);
      draw();
      expect(stage.running.read("playing")).toHaveLength(1);
      // Must hide the new node's rest sprite and draw the rig mesh on the new node!
      expect(built.symbolSlot(0, 0)!.cell.children[0]!.renderable).toBe(false);
      const mesh = symbolMesh(built, 0, 0);
      expect(mesh).toBeDefined();
      expect((mesh!.geometry as MeshGeometry).positions[1]!).toBeLessThan(-40);
      clock.advance(500);
      draw();
      await p2;
      expect(built.symbolSlot(0, 0)!.cell.children[0]!.renderable).toBe(true);
    } finally {
      dispose();
    }
  });

  it("keeps an active symbol ease-out running when another scene is taken off and requests no frames after easing finishes", async () => {
    const { scene: symScene, textures: symTextures } =
      await buildSymbolFixture();
    const lowerRaw = BuiltScene.parse({
      projectId: "lower",
      sceneId: "lower",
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
            assetId: "bg",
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
        opening: { x: 0, y: 0, width: 100, height: 100 },
        columns: 1,
        rows: 1,
        symbols: ["cherry"],
      },
      symbols: [
        {
          id: "cherry",
          name: "Cherry",
          assetId: "cherry",
          variantId: "cherry-1",
        },
      ],
      variants: [
        makeVariant("bg-1", 640, 360, { assetId: "bg", pivot: { x: 0, y: 0 } }),
        makeVariant("cherry-1", 100, 100, {
          assetId: "cherry",
          pivot: { x: 50, y: 50 },
        }),
      ],
    });
    const lowerScene = readScene(lowerRaw);
    const upperScene: Scene = { ...symScene, id: "upper" };

    const rawClock = createStandInClock();
    let activeFrameListeners = 0;
    let totalFrameTicks = 0;
    const countedClock = {
      now: () => rawClock.system.now(),
      after: (ms: number, run: () => void) => rawClock.system.after(ms, run),
      eachFrame(listener: (now: number) => void) {
        activeFrameListeners += 1;
        let removed = false;
        const off = rawClock.system.eachFrame((now) => {
          totalFrameTicks += 1;
          listener(now);
        });
        return () => {
          if (removed) return;
          removed = true;
          activeFrameListeners -= 1;
          off();
        };
      },
    };

    let symbolHost: SymbolClipHost | undefined;
    let dirty = false;
    const changed = () => {
      dirty = true;
    };
    const upperBuilt = buildScene(
      upperScene,
      symTextures,
      changed,
      undefined,
      false,
      "upper",
      () => symbolHost,
    );
    const lowerBuilt = buildScene(
      lowerScene,
      symTextures,
      changed,
      undefined,
      false,
      "lower",
      () => symbolHost,
    );
    const stageMotion = createStageMotion(
      { upper: upperScene, lower: lowerScene },
      new Map([
        ["upper", { built: upperBuilt }],
        ["lower", { built: lowerBuilt }],
      ]),
      symTextures,
      changed,
      () => countedClock.now(),
    );
    const draw = () => {
      if (dirty) {
        dirty = false;
        stageMotion.drawNow();
      }
    };
    const stage = runStage({
      element: elementFinder(
        new Map([
          ["upper", upperBuilt.elements],
          ["lower", lowerBuilt.elements],
        ]),
      ),
      clock: countedClock,
      scenes: ["upper", "lower"],
      onStage: ["upper", "lower"],
      createClips: stageMotion.createClips(),
      bindSymbolClips(host) {
        symbolHost = host;
      },
      setSymbolLifted(id, position, lifted) {
        stageMotion.setSymbolLifted(id, position, lifted);
      },
      arrange() {},
    });

    try {
      const area = stage.system.element({ scene: "upper", element: "reels" });
      const cell0 = area.reel(0).attachSymbol({ x: 120, y: 80 }, 0);
      cell0.show("cherry");

      const playDone = cell0.playClip("win", { blend: 0 });
      rawClock.advance(360);
      draw();
      const mesh = symbolMesh(upperBuilt, 0, 0);
      expect(mesh).toBeDefined();
      const bentY = (mesh!.geometry as MeshGeometry).positions[1]!;
      expect(bentY).toBeLessThan(-40);

      // Stop win at 360 ms (starts 120 ms ease-out until 480 ms).
      await stage.running.call("stopClip", {
        scene: "upper",
        clip: "win",
        position: [0, 0],
      });
      await playDone;
      rawClock.advance(40);
      draw();
      const midEaseY = (mesh!.geometry as MeshGeometry).positions[1]!;
      expect(midEaseY).toBeGreaterThan(bentY);

      // Take the unrelated lower scene off 40 ms into upper's ease-out.
      await stage.running.call("takeOff", { scene: "lower" });

      // Advance past 480 ms (16 ms frames): upper must finish easing back to rest!
      for (let t = 0; t < 8; t += 1) {
        rawClock.advance(16);
        draw();
      }
      expect(upperBuilt.symbolSlot(0, 0)!.cell.children[0]!.renderable).toBe(
        true,
      );

      // Once easing has finished, no frame listener remains active and no frames are requested.
      expect(activeFrameListeners).toBe(0);
      const ticksAfterEase = totalFrameTicks;
      rawClock.advance(160);
      expect(totalFrameTicks).toBe(ticksAfterEase);
    } finally {
      stage.dispose?.();
      stageMotion.destroy();
    }
  });

  it("stops only pre-existing symbol plays in a multi-column sweep on the real stage, letting plays started from clipEnded finish", async () => {
    const { scene, textures } = await buildSymbolFixture();
    const { clock, stage, built, draw, dispose } = openRealStage(
      scene,
      textures,
    );
    try {
      const area = stage.system.element({
        scene: "sym-arena",
        element: "reels",
      });
      const c00 = area.reel(0).attachSymbol({ x: 120, y: 80 }, 0);
      const c10 = area.reel(1).attachSymbol({ x: 220, y: 80 }, 0);
      const c01 = area.reel(0).attachSymbol({ x: 120, y: 180 }, 1);
      c00.show("cherry");
      c10.show("cherry");
      c01.show("cherry");

      const ended: Data[] = [];
      let retriggered = false;
      stage.running.listen((event, data) => {
        if (event !== "clipEnded") return;
        ended.push(data);
        if (
          !retriggered &&
          data["clip"] === "win" &&
          data["reason"] === "stopped"
        ) {
          retriggered = true;
          void c00.playClip("land");
          void c10.playClip("land");
          void c01.playClip("land");
        }
      });

      const winDone = c00.playClip("win", { blend: 0 });
      clock.advance(200);
      draw();

      // Atomic sweep across columns 0 and 1 stops only the pre-existing win on (0,0),
      // NOT the new land clips started synchronously on (0,0), (1,0), and (0,1).
      area.stopSymbolClips({ columns: [0, 1], cut: true });
      await winDone;
      draw();

      const active = stage.running.read("playing") as readonly Data[];
      expect(active).toHaveLength(3);
      expect(active.map((p) => p["position"])).toEqual([
        { column: 0, row: 0 },
        { column: 1, row: 0 },
        { column: 0, row: 1 },
      ]);
      expect(built.symbolSlot(0, 0)!.cell.children[0]!.renderable).toBe(false);
      expect(built.symbolSlot(1, 0)!.cell.children[0]!.renderable).toBe(false);
      expect(built.symbolSlot(0, 1)!.cell.children[0]!.renderable).toBe(false);

      clock.advance(320);
      draw();
      await settle();
      const landEnds = ended.filter((e) => e["clip"] === "land");
      expect(landEnds).toHaveLength(3);
      for (const end of landEnds) {
        expect(end["reason"]).toBe("finished");
      }
      expect(built.symbolSlot(0, 0)!.cell.children[0]!.renderable).toBe(true);
      expect(built.symbolSlot(1, 0)!.cell.children[0]!.renderable).toBe(true);
      expect(built.symbolSlot(0, 1)!.cell.children[0]!.renderable).toBe(true);
    } finally {
      dispose();
    }
  });

  it("requests no frames after a snap triggered inside clipEnded from stopSymbolClips", async () => {
    const { scene, textures } = await buildSymbolFixture();
    const rawClock = createStandInClock();
    let activeFrameListeners = 0;
    let totalFrameTicks = 0;
    const countedClock = {
      now: () => rawClock.system.now(),
      after: (ms: number, run: () => void) => rawClock.system.after(ms, run),
      eachFrame(listener: (now: number) => void) {
        activeFrameListeners += 1;
        let removed = false;
        const off = rawClock.system.eachFrame((now) => {
          totalFrameTicks += 1;
          listener(now);
        });
        return () => {
          if (removed) return;
          removed = true;
          activeFrameListeners -= 1;
          off();
        };
      },
    };
    let symbolHost: SymbolClipHost | undefined;
    const changed = () => {};
    const built = buildScene(
      scene,
      textures,
      changed,
      undefined,
      false,
      scene.id,
      () => symbolHost,
    );
    const stageMotion = createStageMotion(
      { [scene.id]: scene },
      new Map([[scene.id, { built }]]),
      textures,
      changed,
      () => countedClock.now(),
    );
    const stage = runStage({
      element: elementFinder(new Map([[scene.id, built.elements]])),
      clock: countedClock,
      scenes: [scene.id],
      onStage: [scene.id],
      createClips: stageMotion.createClips(),
      bindSymbolClips(host) {
        symbolHost = host;
      },
      setSymbolLifted(id, position, lifted) {
        stageMotion.setSymbolLifted(id, position, lifted);
      },
      arrange() {},
    });
    try {
      const area = stage.system.element({ scene: scene.id, element: "reels" });
      const cell0 = area.reel(0).attachSymbol({ x: 120, y: 80 }, 0);
      cell0.show("cherry");

      let snapped = false;
      stage.running.listen((event, data) => {
        if (!snapped && event === "clipEnded" && data["reason"] === "stopped") {
          snapped = true;
          stage.running.snap();
        }
      });

      const winDone = cell0.playClip("win", { blend: 0 });
      rawClock.advance(200);
      stageMotion.drawNow();

      area.stopSymbolClips({ columns: [0] });
      await winDone;

      expect(snapped).toBe(true);
      expect(activeFrameListeners).toBe(0);
      const ticksAfterSnap = totalFrameTicks;
      rawClock.advance(200);
      expect(totalFrameTicks).toBe(ticksAfterSnap);
    } finally {
      stage.dispose?.();
      stageMotion.destroy();
    }
  });

  it("eases an element clip smoothly back to rest over 120 ms when stopped early by stopClip without an idle clip, and stops ticking frames once at rest", async () => {
    const { scene, textures } = await buildJumpFixture();
    const rawClock = createStandInClock();
    let activeFrameListeners = 0;
    let totalFrameTicks = 0;
    const countedClock = {
      now: () => rawClock.system.now(),
      after: (ms: number, run: () => void) => rawClock.system.after(ms, run),
      eachFrame(listener: (now: number) => void) {
        activeFrameListeners += 1;
        let removed = false;
        const off = rawClock.system.eachFrame((now) => {
          totalFrameTicks += 1;
          listener(now);
        });
        return () => {
          if (removed) return;
          removed = true;
          activeFrameListeners -= 1;
          off();
        };
      },
    };
    const changed = () => {};
    const built = buildScene(
      scene,
      textures,
      changed,
      undefined,
      false,
      scene.id,
    );
    const draw = () => {
      stageMotion.drawNow();
    };
    const stageMotion = createStageMotion(
      { [scene.id]: scene },
      new Map([[scene.id, { built }]]),
      textures,
      () => draw(),
      () => countedClock.now(),
    );
    const stage = runStage({
      element: elementFinder(new Map([[scene.id, built.elements]])),
      clock: countedClock,
      scenes: [scene.id],
      onStage: [scene.id],
      createClips: stageMotion.createClips(
        new Map([[scene.id, { "hero-a": null, "hero-b": null }]]),
      ),
      arrange() {},
    });
    const heroMesh = () => {
      const container = built.elements.get("hero-a")!.container;
      for (const child of container.children) {
        const search = (n: typeof child): Mesh | undefined => {
          if (n instanceof Mesh) return n;
          for (const c of n.children) {
            const f = search(c);
            if (f) return f;
          }
          return undefined;
        };
        const m = search(child);
        if (m) return m;
      }
      return undefined;
    };
    try {
      const restY = heroMesh()!.geometry.positions[1]!;
      const done = stage.running.call("playClip", {
        element: { scene: scene.id, element: "hero-a" },
        clip: "jump",
        blend: 0,
      });
      rawClock.advance(200);
      const peakY = heroMesh()!.geometry.positions[1]!;
      expect(peakY).toBeGreaterThan(restY + 5);

      await stage.running.call("stopClip", {
        scene: scene.id,
        element: { scene: scene.id, element: "hero-a" },
        clip: "jump",
      });
      await done;

      expect(activeFrameListeners).toBe(1);
      rawClock.advance(40);
      const midEaseY = heroMesh()!.geometry.positions[1]!;
      expect(midEaseY).toBeLessThan(peakY);
      expect(midEaseY).toBeGreaterThan(restY);

      rawClock.advance(80);
      expect(heroMesh()!.geometry.positions[1]!).toBeCloseTo(restY, 3);
      expect(activeFrameListeners).toBe(0);
      const ticksAfter = totalFrameTicks;
      rawClock.advance(160);
      expect(totalFrameTicks).toBe(ticksAfter);
    } finally {
      stage.dispose?.();
      stageMotion.destroy();
    }
  });

  it("eases a stopped scene sequence with an element movement to rest over 120 ms without idle and stops ticking frames", async () => {
    const { scene, textures } = await buildJumpFixture();
    const rawClock = createStandInClock();
    let activeFrameListeners = 0;
    let totalFrameTicks = 0;
    const countedClock = {
      now: () => rawClock.system.now(),
      after: (ms: number, run: () => void) => rawClock.system.after(ms, run),
      eachFrame(listener: (now: number) => void) {
        activeFrameListeners += 1;
        let removed = false;
        const off = rawClock.system.eachFrame((now) => {
          totalFrameTicks += 1;
          listener(now);
        });
        return () => {
          if (removed) return;
          removed = true;
          activeFrameListeners -= 1;
          off();
        };
      },
    };
    const changed = () => {};
    const built = buildScene(
      scene,
      textures,
      changed,
      undefined,
      false,
      scene.id,
    );
    const draw = () => {
      stageMotion.drawNow();
    };
    const stageMotion = createStageMotion(
      { [scene.id]: scene },
      new Map([[scene.id, { built }]]),
      textures,
      () => draw(),
      () => countedClock.now(),
    );
    const stage = runStage({
      element: elementFinder(new Map([[scene.id, built.elements]])),
      clock: countedClock,
      scenes: [scene.id],
      onStage: [scene.id],
      createClips: stageMotion.createClips(
        new Map([[scene.id, { "hero-a": null, "hero-b": null }]]),
      ),
      arrange() {},
    });
    const heroMesh = () => {
      const container = built.elements.get("hero-a")!.container;
      for (const child of container.children) {
        const search = (n: typeof child): Mesh | undefined => {
          if (n instanceof Mesh) return n;
          for (const c of n.children) {
            const f = search(c);
            if (f) return f;
          }
          return undefined;
        };
        const m = search(child);
        if (m) return m;
      }
      return undefined;
    };
    try {
      const restY = heroMesh()!.geometry.positions[1]!;
      const done = stage.running.call("playSceneClip", {
        scene: scene.id,
        clip: "jump-seq",
        blend: 0,
      });
      rawClock.advance(200);
      const peakY = heroMesh()!.geometry.positions[1]!;
      expect(peakY).toBeGreaterThan(restY + 5);

      await stage.running.call("stopClip", {
        scene: scene.id,
        clip: "jump-seq",
      });
      await done;

      expect(activeFrameListeners).toBe(1);
      rawClock.advance(40);
      const midEaseY = heroMesh()!.geometry.positions[1]!;
      expect(midEaseY).toBeLessThan(peakY);
      expect(midEaseY).toBeGreaterThan(restY);

      rawClock.advance(80);
      expect(heroMesh()!.geometry.positions[1]!).toBeCloseTo(restY, 3);
      expect(activeFrameListeners).toBe(0);
      const ticksAfter = totalFrameTicks;
      rawClock.advance(160);
      expect(totalFrameTicks).toBe(ticksAfter);
    } finally {
      stage.dispose?.();
      stageMotion.destroy();
    }
  });

  it("eases a stopped scene sequence with a symbol movement and lets a spin cut one column only", async () => {
    const { scene: baseScene, textures } = await buildSymbolFixture();
    const symSeq: Clip = {
      kind: "sequence",
      id: "seq-sym-0",
      name: "seq-sym-0",
      length: 1000,
      markers: [],
      blocks: [
        {
          id: "b0",
          clipId: "cherry-win",
          start: 0,
          length: 900,
          place: { kind: "reel", column: 0, row: 0 },
        },
      ],
    };
    const motionDoc: MotionDocument = {
      ...baseScene.motion!.document,
      clips: [...baseScene.motion!.document.clips, symSeq],
    };
    const scene: Scene = {
      ...baseScene,
      motion: {
        ...baseScene.motion!,
        document: motionDoc,
        clips: [
          ...baseScene.motion!.clips,
          {
            name: "seq-sym-0",
            subject: { kind: "scene" },
            length: 1000,
            repeating: false,
          },
        ],
      },
    };
    const rawClock = createStandInClock();
    let activeFrameListeners = 0;
    const countedClock = {
      now: () => rawClock.system.now(),
      after: (ms: number, run: () => void) => rawClock.system.after(ms, run),
      eachFrame(listener: (now: number) => void) {
        activeFrameListeners += 1;
        let removed = false;
        const off = rawClock.system.eachFrame((now) => listener(now));
        return () => {
          if (removed) return;
          removed = true;
          activeFrameListeners -= 1;
          off();
        };
      },
    };
    let symbolHost: SymbolClipHost | undefined;
    const built = buildScene(
      scene,
      textures,
      () => {},
      undefined,
      false,
      scene.id,
      () => symbolHost,
    );
    const draw = () => {
      stageMotion.drawNow();
    };
    const stageMotion = createStageMotion(
      { [scene.id]: scene },
      new Map([[scene.id, { built }]]),
      textures,
      () => draw(),
      () => countedClock.now(),
    );
    const stage = runStage({
      element: elementFinder(new Map([[scene.id, built.elements]])),
      clock: countedClock,
      scenes: [scene.id],
      onStage: [scene.id],
      createClips: stageMotion.createClips(),
      bindSymbolClips(host) {
        symbolHost = host;
      },
      setSymbolLifted(id, position, lifted) {
        stageMotion.setSymbolLifted(id, position, lifted);
      },
      arrange() {},
    });
    try {
      const area = stage.system.element({ scene: scene.id, element: "reels" });
      const c0 = area.reel(0).attachSymbol({ x: 120, y: 80 }, 0);
      const c1 = area.reel(1).attachSymbol({ x: 220, y: 80 }, 0);
      c0.show("cherry");
      c1.show("cherry");

      const doneSeq = stage.running.call("playSceneClip", {
        scene: scene.id,
        clip: "seq-sym-0",
        blend: 0,
      });
      const doneCol1 = c1.playClip("win", { blend: 0 });
      rawClock.advance(360);
      const mesh0 = symbolMesh(built, 0, 0);
      const mesh1 = symbolMesh(built, 1, 0);
      expect((mesh0!.geometry as MeshGeometry).positions[1]!).toBeLessThan(-40);
      expect((mesh1!.geometry as MeshGeometry).positions[1]!).toBeLessThan(-40);

      await stage.running.call("stopClip", {
        scene: scene.id,
        clip: "seq-sym-0",
      });
      await doneSeq;
      c0.stopClips(); // nothing active on c0 directly; c1 is still active
      await stage.running.call("stopClip", {
        scene: scene.id,
        clip: "win",
        position: [1, 0],
      });
      await doneCol1;
      expect(activeFrameListeners).toBe(1);

      // Cut column 0 only (spin starts on column 0): column 0 cuts to rest immediately,
      // while column 1 keeps easing!
      area.stopSymbolClips({ columns: [0], cut: true });
      expect(built.symbolSlot(0, 0)!.cell.children[0]!.renderable).toBe(true);
      expect(built.symbolSlot(1, 0)!.cell.children[0]!.renderable).toBe(false);
      const peak1Y = (symbolMesh(built, 1, 0)!.geometry as MeshGeometry)
        .positions[1]!;

      // Mid-ease (~64 ms after stop) reached ONLY through motion.step(now): must move toward rest.
      rawClock.advance(64);
      const mid1Y = (symbolMesh(built, 1, 0)!.geometry as MeshGeometry)
        .positions[1]!;
      expect(mid1Y).toBeGreaterThan(peak1Y + 5);
      expect(mid1Y).toBeLessThan(0);

      rawClock.advance(64);
      expect(built.symbolSlot(1, 0)!.cell.children[0]!.renderable).toBe(true);
      expect(activeFrameListeners).toBe(0);
    } finally {
      stage.dispose?.();
      stageMotion.destroy();
    }
  });

  it("finding 3: cutting one column of a multi-column sequence cuts only that column and leaves other column and element easing", async () => {
    const { scene: baseScene, textures } = await buildSymbolFixture();
    const frameRig: MotionDocument["rigs"][number] = {
      ...baseScene.motion!.document.rigs[0]!,
      target: { kind: "element", id: "frame" },
      variant: {
        ...baseScene.motion!.document.rigs[0]!.variant,
        id: "frame-1",
      },
      parts: baseScene.motion!.document.rigs[0]!.parts.map((p) => ({
        ...p,
        pictureId: "frame-1",
      })),
    };
    const frameMove: Clip = {
      kind: "movement",
      id: "frame-shift",
      name: "shift",
      target: { kind: "element", id: "frame" },
      length: 900,
      hold: 0,
      easing: "even",
      strength: 1,
      whole: [
        { at: 0, pose: [0, 0, 0, 1, 1] },
        { at: 400 / 900, pose: [80, 0, 0, 1, 1] },
        { at: 1, pose: [80, 0, 0, 1, 1] },
      ],
      bones: [],
    };
    const multiSeq: Clip = {
      kind: "sequence",
      id: "seq-multi",
      name: "seq-multi",
      length: 900,
      markers: [],
      blocks: [
        {
          id: "b0",
          clipId: "cherry-win",
          start: 0,
          length: 900,
          place: { kind: "reel", column: 0, row: 0 },
        },
        {
          id: "b1",
          clipId: "cherry-win",
          start: 0,
          length: 900,
          place: { kind: "reel", column: 1, row: 0 },
        },
        {
          id: "b2",
          clipId: "frame-shift",
          start: 0,
          length: 900,
        },
      ],
    };
    const motionDoc: MotionDocument = {
      ...baseScene.motion!.document,
      rigs: [...baseScene.motion!.document.rigs, frameRig],
      clips: [...baseScene.motion!.document.clips, frameMove, multiSeq],
    };
    const scene: Scene = {
      ...baseScene,
      motion: {
        ...baseScene.motion!,
        document: motionDoc,
        clips: [
          ...baseScene.motion!.clips,
          {
            name: "shift",
            subject: { kind: "element", id: "frame" },
            length: 900,
            repeating: false,
          },
          {
            name: "seq-multi",
            subject: { kind: "scene" },
            length: 900,
            repeating: false,
          },
        ],
      },
    };
    const { clock, stage, built, draw, dispose } = openRealStage(
      scene,
      textures,
    );
    try {
      const area = stage.system.element({ scene: scene.id, element: "reels" });
      const c0 = area.reel(0).attachSymbol({ x: 120, y: 80 }, 0);
      const c1 = area.reel(1).attachSymbol({ x: 220, y: 80 }, 0);
      c0.show("cherry");
      c1.show("cherry");
      const frameX = () => {
        const mesh = built.rigParent("frame")?.children[0]?.children[0]
          ?.children[0] as Mesh | undefined;
        return mesh!.geometry.positions[0]!;
      };
      const restFrameX = frameX();

      const done = stage.running.call("playSceneClip", {
        scene: scene.id,
        clip: "seq-multi",
        blend: 0,
      });
      clock.advance(400);
      draw();
      expect(built.symbolSlot(0, 0)!.cell.children[0]!.renderable).toBe(false);
      expect(built.symbolSlot(1, 0)!.cell.children[0]!.renderable).toBe(false);
      expect(frameX() - restFrameX).toBeCloseTo(80, 1);
      await stage.running.call("stopClip", {
        scene: scene.id,
        clip: "seq-multi",
      });
      await done;

      clock.advance(60);
      area.stopSymbolClips({ columns: [0], cut: true });
      draw();
      expect(built.symbolSlot(0, 0)!.cell.children[0]!.renderable).toBe(true);
      expect(built.symbolSlot(1, 0)!.cell.children[0]!.renderable).toBe(false);
      expect(frameX() - restFrameX).toBeCloseTo(40, 1);

      clock.advance(60);
      draw();
      expect(built.symbolSlot(1, 0)!.cell.children[0]!.renderable).toBe(true);
      expect(frameX() - restFrameX).toBeCloseTo(0, 1);
    } finally {
      dispose();
    }
  });

  it("finding 4: a newer play and column cut never revive an older stopped symbol easing, including after swap to lemon", async () => {
    const { scene, textures } = await buildSymbolFixture();
    const { clock, stage, built, draw, dispose } = openRealStage(
      scene,
      textures,
    );
    try {
      const area = stage.system.element({ scene: scene.id, element: "reels" });
      const c0 = area.reel(0).attachSymbol({ x: 120, y: 80 }, 0);
      c0.show("cherry");

      const pWin = c0.playClip("win", { blend: 0 });
      clock.advance(450);
      draw();
      expect(built.symbolSlot(0, 0)!.cell.children[0]!.renderable).toBe(false);
      c0.stopClips();
      await pWin;

      clock.advance(20); // t=470
      draw();
      const pLand = c0.playClip("land");
      c0.stopClips(); // starts and stops at 470
      await pLand;
      draw();

      clock.advance(40); // t=510
      area.stopSymbolClips({ columns: [0], cut: true });
      draw();
      expect(built.symbolSlot(0, 0)!.cell.children[0]!.renderable).toBe(true);

      c0.show("lemon");
      clock.advance(16);
      draw();
      expect(built.symbolSlot(0, 0)!.cell.children[0]!.renderable).toBe(true);
    } finally {
      dispose();
    }
  });

  it("finding 5: reducedMotion swap never leaves cherry hiding lemon, strength-0 mid-blend eases to exact rest, and cutting last ease stops ticker", async () => {
    const { scene, textures } = await buildSymbolFixture();
    // 5(a): reduced motion, win stopped at 450, swapped to lemon at 470 -> lemon visible, no frames after.
    let reduced = true;
    const rawClock = createStandInClock();
    let activeFrameListeners = 0;
    const countedClock = {
      now: () => rawClock.system.now(),
      after: (ms: number, run: () => void) => rawClock.system.after(ms, run),
      eachFrame(listener: (now: number) => void) {
        activeFrameListeners += 1;
        let removed = false;
        const off = rawClock.system.eachFrame((now) => listener(now));
        return () => {
          if (removed) return;
          removed = true;
          activeFrameListeners -= 1;
          off();
        };
      },
    };
    let symbolHost: SymbolClipHost | undefined;
    const built = buildScene(
      scene,
      textures,
      () => {},
      undefined,
      false,
      scene.id,
      () => symbolHost,
    );
    const stageMotion = createStageMotion(
      { [scene.id]: scene },
      new Map([[scene.id, { built }]]),
      textures,
      () => stageMotion.drawNow(),
      () => countedClock.now(),
    );
    const stage = runStage({
      element: elementFinder(new Map([[scene.id, built.elements]])),
      clock: countedClock,
      scenes: [scene.id],
      onStage: [scene.id],
      reducedMotion: () => reduced,
      createClips: stageMotion.createClips(),
      bindSymbolClips(host) {
        symbolHost = host;
      },
      setSymbolLifted(id, position, lifted) {
        stageMotion.setSymbolLifted(id, position, lifted);
      },
      arrange() {},
    });
    try {
      const area = stage.system.element({ scene: scene.id, element: "reels" });
      const c0 = area.reel(0).attachSymbol({ x: 120, y: 80 }, 0);
      c0.show("cherry");

      const p1 = c0.playClip("win", { blend: 0 });
      rawClock.advance(450);
      c0.stopClips();
      await p1;
      expect(activeFrameListeners).toBe(0);
      rawClock.advance(20);
      c0.show("lemon");
      expect(built.symbolSlot(0, 0)!.cell.children[0]!.renderable).toBe(true);

      // 5(b): win (strength 1) stopped at 450, land (strength 0) at 470 stopped at 510 -> eases to 630, exact rest, ticker stops.
      reduced = false;
      c0.show("cherry");
      const p2 = c0.playClip("win", { blend: 0 });
      rawClock.advance(450);
      c0.stopClips();
      await p2;
      rawClock.advance(20);
      reduced = true;
      const p3 = c0.playClip("land");
      rawClock.advance(40);
      c0.stopClips();
      await p3;
      expect(activeFrameListeners).toBe(1);
      // First 16 ms clock frame at or after stop + 120 ms draws exact rest and stops ticking.
      rawClock.advance(136);
      expect(built.symbolSlot(0, 0)!.cell.children[0]!.renderable).toBe(true);
      expect(activeFrameListeners).toBe(0);

      // Cutting the last easing stops the ticker immediately.
      reduced = false;
      const p4 = c0.playClip("win", { blend: 0 });
      rawClock.advance(450);
      c0.stopClips();
      await p4;
      expect(activeFrameListeners).toBe(1);
      area.stopSymbolClips({ columns: [0], cut: true });
      expect(activeFrameListeners).toBe(0);
    } finally {
      stage.dispose?.();
      stageMotion.destroy();
    }
  });

  it("finding 6: replacing a cell while its clip plays renews binding, rest handles, and lift without a second play", async () => {
    const { scene, textures } = await buildSymbolFixture();
    const { clock, stage, built, draw, dispose } = openRealStage(
      scene,
      textures,
    );
    try {
      const area = stage.system.element({ scene: scene.id, element: "reels" });
      const first = area.reel(0).attachSymbol({ x: 120, y: 80 }, 0);
      first.show("cherry");
      const firstSlot = built.symbolSlot(0, 0)!;
      const firstHome = firstSlot.homeSlot;

      const done = first.playClip("win", { blend: 0 });
      clock.advance(200);
      draw();
      expect(firstSlot.cell.parent).toBe(built.liftedLayer);
      expect(firstSlot.sprite.renderable).toBe(false);

      // Replace cell (0, 0) while `win` is STILL playing, without calling play again!
      const second = area.reel(0).attachSymbol({ x: 120, y: 80 }, 0);
      second.show("cherry");
      const secondSlot = built.symbolSlot(0, 0)!;
      const secondHome = secondSlot.homeSlot;

      clock.advance(250);
      draw();
      expect(firstSlot.cell.parent).toBe(firstHome);
      expect(firstSlot.sprite.renderable).toBe(true);
      expect(secondSlot.cell.parent).toBe(built.liftedLayer);
      expect(secondSlot.sprite.renderable).toBe(false);
      const mesh = symbolMesh(built, 0, 0);
      expect(mesh).toBeDefined();
      expect((mesh!.geometry as MeshGeometry).positions[1]!).toBeLessThan(-40);

      clock.advance(500);
      draw();
      await done;
      expect(secondSlot.cell.parent).toBe(secondHome);
      expect(secondSlot.sprite.renderable).toBe(true);
    } finally {
      dispose();
    }
  });

  it("review-2 finding 3 & small things: removing a replaced old cell keeps the new cell's clip running and destroys the old drawing; removing the registered cell cuts its clip; zero-length stop keeps earlier lift; cutting 5x3 draws once", async () => {
    const { scene, textures } = await buildSymbolFixture();
    let drawCalls = 0;
    const { clock, stage, built, draw, dispose } = openRealStage(
      scene,
      textures,
      {
        onDraw: () => {
          drawCalls += 1;
        },
      },
    );
    try {
      const area = stage.system.element({ scene: scene.id, element: "reels" });
      const first = area.reel(0).attachSymbol({ x: 120, y: 80 }, 0);
      first.show("cherry");
      const firstSlot = built.symbolSlot(0, 0)!;

      // Replace cell (0, 0) with a second cell, start a clip on the second cell,
      // then remove the old first cell: the second cell's clip must play on and
      // the first cell's drawing must be completely gone.
      const second = area.reel(0).attachSymbol({ x: 120, y: 80 }, 0);
      second.show("cherry");
      const secondSlot = built.symbolSlot(0, 0)!;
      const playOnSecond = second.playClip("win", { blend: 0 });
      clock.advance(200);
      draw();
      expect(secondSlot.cell.parent).toBe(built.liftedLayer);
      expect(secondSlot.sprite.renderable).toBe(false);

      first.remove();
      expect(firstSlot.cell.destroyed).toBe(true);
      expect(firstSlot.homeSlot.destroyed).toBe(true);
      expect(stage.running.read("playing")).toHaveLength(1);
      clock.advance(200);
      draw();
      expect(secondSlot.cell.parent).toBe(built.liftedLayer);
      expect(secondSlot.sprite.renderable).toBe(false);

      // Removing the CURRENTLY REGISTERED cell while its clip plays still cuts it.
      second.remove();
      const res = await playOnSecond;
      expect(res.reason).toBe("stopped");
      expect(secondSlot.cell.destroyed).toBe(true);

      // Also when an old cell was lifted during its clip and replaced, removing it destroys its drawing cleanly.
      const third = area.reel(0).attachSymbol({ x: 120, y: 80 }, 0);
      third.show("cherry");
      const thirdSlot = built.symbolSlot(0, 0)!;
      const playThird = third.playClip("win", { blend: 0 });
      clock.advance(200);
      draw();
      expect(thirdSlot.cell.parent).toBe(built.liftedLayer);
      const fourth = area.reel(0).attachSymbol({ x: 120, y: 80 }, 0);
      fourth.show("cherry");
      third.remove();
      expect(thirdSlot.cell.destroyed).toBe(true);
      expect(stage.running.read("playing")).toHaveLength(1);
      fourth.stopClips(undefined, { cut: true });
      await playThird;

      // Zero-length stop (land starts and stops immediately at 470 while win eases 450..570)
      // must keep the cell lifted until win's ease finishes at 570.
      const pWin = fourth.playClip("win", { blend: 0 });
      clock.advance(450);
      draw();
      fourth.stopClips();
      await pWin;
      const fourthSlot = built.symbolSlot(0, 0)!;
      expect(fourthSlot.cell.parent).toBe(built.liftedLayer);
      clock.advance(20);
      const pLand = fourth.playClip("land");
      fourth.stopClips();
      await pLand;
      expect(fourthSlot.cell.parent).toBe(built.liftedLayer);
      clock.advance(136);
      draw();
      expect(fourthSlot.cell.parent).toBe(fourthSlot.homeSlot);

      // Cutting all 5 columns (5x3 cells x 2 symbols = 30 cuts) draws once both when at rest and when all 15 cells play.
      const allCells = [fourth];
      for (let col = 0; col < 5; col += 1) {
        for (let row = 0; row < 3; row += 1) {
          if (col === 0 && row === 0) continue;
          const cell = area
            .reel(col)
            .attachSymbol({ x: 120 + col * 100, y: 80 + row * 100 }, row);
          cell.show(row % 2 === 0 ? "cherry" : "lemon");
          allCells.push(cell);
        }
      }
      const pAll = fourth.playClip("win", { blend: 0 });
      clock.advance(200);
      draw();
      fourth.stopClips();
      await pAll;
      let playerDraws = 0;
      let sprRenderable = fourthSlot.sprite.renderable;
      Object.defineProperty(fourthSlot.sprite, "renderable", {
        get: () => sprRenderable,
        set: (v: boolean) => {
          playerDraws += 1;
          sprRenderable = v;
        },
        configurable: true,
      });
      const rigSpies = drawCalls;
      area.stopSymbolClips({ columns: [0, 1, 2, 3, 4], cut: true });
      expect(playerDraws).toBe(1);
      draw();
      expect(drawCalls - rigSpies).toBe(1);

      // Now with ALL 15 cells actively playing: the batch of 15 stops + 30 cuts still draws only ONCE.
      const playingAll = allCells.map((cell) =>
        cell.playClip("win", { blend: 0 }),
      );
      clock.advance(200);
      draw();
      playerDraws = 0;
      area.stopSymbolClips({ columns: [0, 1, 2, 3, 4], cut: true });
      await Promise.all(playingAll);
      expect(playerDraws).toBe(1);
      expect(stage.running.read("playing")).toEqual([]);
    } finally {
      dispose();
    }
  });

  it("warns once per scene and clip when a game-placed clip or sequence block gets no position, keeps the whole sequence hidden, and does not warn when a position is given", async () => {
    const { scene: baseScene, textures } = await buildSymbolFixture();
    const gameEffect: Clip = {
      kind: "effect",
      id: "game-sparkle",
      name: "game-sparkle",
      length: 400,
      place: { kind: "game" },
      recipe: {
        kind: "particles",
        emission: { kind: "burst", count: 6 },
        life: [200, 300],
        speed: [20, 40],
        angle: [0, 6.28],
        spread: [10, 10],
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
    };
    const frameRig: MotionDocument["rigs"][number] = {
      ...baseScene.motion!.document.rigs[0]!,
      target: { kind: "element", id: "frame" },
      variant: {
        ...baseScene.motion!.document.rigs[0]!.variant,
        id: "frame-1",
      },
      parts: baseScene.motion!.document.rigs[0]!.parts.map((p) => ({
        ...p,
        pictureId: "frame-1",
      })),
    };
    const frameMove: Clip = {
      kind: "movement",
      id: "frame-nudge",
      name: "frame-nudge",
      target: { kind: "element", id: "frame" },
      length: 600,
      hold: 0,
      easing: "even",
      strength: 1,
      whole: [
        { at: 0, pose: [0, 0, 0, 1, 1] },
        { at: 0.5, pose: [60, 0, 0, 1, 1] },
        { at: 1, pose: [60, 0, 0, 1, 1] },
      ],
      bones: [],
    };
    const seqWithGameBlock: Clip = {
      kind: "sequence",
      id: "seq-missing-pos",
      name: "seq-missing-pos",
      length: 600,
      markers: [],
      blocks: [
        {
          id: "move-block",
          clipId: "frame-nudge",
          start: 0,
          length: 600,
        },
        {
          id: "sparkle-block",
          clipId: "game-sparkle",
          start: 0,
          length: 400,
        },
      ],
    };
    const motionDoc: MotionDocument = {
      ...baseScene.motion!.document,
      rigs: [...baseScene.motion!.document.rigs, frameRig],
      clips: [
        ...baseScene.motion!.document.clips,
        gameEffect,
        frameMove,
        seqWithGameBlock,
      ],
    };
    const scene: Scene = {
      ...baseScene,
      motion: {
        ...baseScene.motion!,
        document: motionDoc,
        clips: extractClipFacts(motionDoc),
      },
    };

    const warnings: string[] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args.map(String).join(" "));
    };
    const { clock, stage, built, draw, dispose } = openRealStage(
      scene,
      textures,
    );
    try {
      const area = stage.system.element({ scene: scene.id, element: "reels" });
      const c0 = area.reel(0).attachSymbol({ x: 120, y: 80 }, 0);
      c0.show("cherry");
      const frameX = () => {
        const mesh = built.rigParent("frame")?.children[0]?.children[0]
          ?.children[0] as Mesh | undefined;
        return mesh!.geometry.positions[0]!;
      };
      const restFrameX = frameX();

      // 1. Position given -> no warning.
      const withPos = stage.running.call("playSceneClip", {
        scene: scene.id,
        clip: "game-sparkle",
        position: { column: 0, row: 0 },
      });
      clock.advance(100);
      draw();
      expect(warnings).toEqual([]);
      clock.advance(400);
      await withPos;

      // 2. Own place missing -> refused & warns naming scene and clip; started twice -> one warning.
      const own1 = stage.running.call("playSceneClip", {
        scene: scene.id,
        clip: "game-sparkle",
      });
      const own2 = stage.running.call("playSceneClip", {
        scene: scene.id,
        clip: "game-sparkle",
      });
      clock.advance(500);
      const [ownRes1, ownRes2] = await Promise.all([own1, own2]);
      expect(ownRes1).toMatchObject({ reason: "refused" });
      expect(ownRes2).toMatchObject({ reason: "refused" });
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain(scene.id);
      expect(warnings[0]).toContain("game-sparkle");
      expect(warnings[0]).toMatch(/position/i);

      // 3. Sequence with one missing-position block -> refused & warns once naming scene, clip, and block;
      // whole sequence stays hidden (even move-block), while other clips in the scene go on.
      const seq1 = stage.running.call("playSceneClip", {
        scene: scene.id,
        clip: "seq-missing-pos",
      });
      const otherSym = c0.playClip("win", { blend: 0 });
      clock.advance(300);
      draw();
      expect(frameX() - restFrameX).toBeCloseTo(0, 1);
      expect(built.symbolSlot(0, 0)!.sprite.renderable).toBe(false);
      const seq2 = stage.running.call("playSceneClip", {
        scene: scene.id,
        clip: "seq-missing-pos",
      });
      clock.advance(700);
      const [seqRes1, seqRes2] = await Promise.all([seq1, seq2, otherSym]);
      expect(seqRes1).toMatchObject({ reason: "refused" });
      expect(seqRes2).toMatchObject({ reason: "refused" });
      expect(warnings).toHaveLength(2);
      expect(warnings[1]).toContain(scene.id);
      expect(warnings[1]).toContain("seq-missing-pos");
      expect(warnings[1]).toContain("sparkle-block");
    } finally {
      console.warn = origWarn;
      dispose();
    }
  });

  it("stops standalone reel and game glow/sheen clips on stopped columns and cells, keeps element/scene lights and sequences running", async () => {
    const { scene: baseScene, textures } = await buildSymbolFixture();
    const gameGlow: Clip = {
      kind: "effect",
      id: "game-glow",
      name: "game-glow",
      length: 800,
      place: { kind: "game" },
      recipe: { kind: "glow", color: 0xffb52e, opacity: 0.7, radius: 16 },
    };
    const gameSheen: Clip = {
      kind: "effect",
      id: "game-sheen",
      name: "game-sheen",
      length: 800,
      place: { kind: "game" },
      recipe: {
        kind: "sheen",
        angle: 0.3,
        width: 0.25,
        color: 0xffffff,
        opacity: 0.8,
        period: 800,
      },
    };
    const fixedReelGlow: Clip = {
      kind: "effect",
      id: "fixed-reel-glow",
      name: "fixed-reel-glow",
      length: 800,
      place: { kind: "reel", column: 0, row: 0 },
      recipe: { kind: "glow", color: 0xffb52e, opacity: 0.7, radius: 16 },
    };
    const elemGlow: Clip = {
      kind: "effect",
      id: "elem-glow",
      name: "elem-glow",
      length: 800,
      place: { kind: "element", id: "frame" },
      recipe: { kind: "glow", color: 0xffb52e, opacity: 0.7, radius: 16 },
    };
    const sceneGlow: Clip = {
      kind: "effect",
      id: "scene-glow",
      name: "scene-glow",
      length: 800,
      place: { kind: "screen" },
      recipe: { kind: "glow", color: 0xffb52e, opacity: 0.7, radius: 16 },
    };
    const seqWithReelBlock: Clip = {
      kind: "sequence",
      id: "seq-reel-glow",
      name: "seq-reel-glow",
      length: 600,
      blocks: [
        {
          id: "b-glow",
          clipId: "game-glow",
          start: 0,
          length: 600,
          place: { kind: "reel", column: 0, row: 0 },
        },
      ],
      markers: [],
    };
    const motionDoc: MotionDocument = {
      ...baseScene.motion!.document,
      clips: [
        ...baseScene.motion!.document.clips,
        gameGlow,
        gameSheen,
        fixedReelGlow,
        elemGlow,
        sceneGlow,
        seqWithReelBlock,
      ],
    };
    const scene: Scene = {
      ...baseScene,
      motion: {
        ...baseScene.motion!,
        document: motionDoc,
        clips: extractClipFacts(motionDoc),
      },
    };

    const { clock, stage, built, dispose } = openRealStage(scene, textures);
    try {
      const area = stage.system.element({ scene: scene.id, element: "reels" });
      const c0 = area.reel(0).attachSymbol({ x: 120, y: 80 }, 0);
      const c1 = area.reel(1).attachSymbol({ x: 220, y: 80 }, 0);
      c0.show("cherry");
      c1.show("cherry");

      // 1. stopSymbolClips({ columns: [0] }) stops standalone game glow, game sheen, and fixed reel glow on col 0,
      // while col 1, element glow, scene glow, and sequence with a col 0 block keep running.
      const pGameGlow0 = stage.running.call("playSceneClip", {
        scene: scene.id,
        clip: "game-glow",
        position: { column: 0, row: 0 },
      });
      const pGameSheen0 = stage.running.call("playSceneClip", {
        scene: scene.id,
        clip: "game-sheen",
        position: { column: 0, row: 0 },
      });
      const pFixed0 = stage.running.call("playSceneClip", {
        scene: scene.id,
        clip: "fixed-reel-glow",
      });
      const pGameGlow1 = stage.running.call("playSceneClip", {
        scene: scene.id,
        clip: "game-glow",
        position: { column: 1, row: 0 },
      });
      const pElem = stage.running.call("playSceneClip", {
        scene: scene.id,
        clip: "elem-glow",
      });
      const pScene = stage.running.call("playSceneClip", {
        scene: scene.id,
        clip: "scene-glow",
      });
      let seqEndedCount = 0;
      let seqEndedReason: unknown;
      const pSeq = stage.running
        .call("playSceneClip", {
          scene: scene.id,
          clip: "seq-reel-glow",
        })
        .then((res) => {
          seqEndedCount += 1;
          seqEndedReason = res["reason"];
          return res;
        });

      clock.advance(100);
      area.stopSymbolClips({ columns: [0] });

      // Col 0 standalone plays must be removed from `playing` immediately.
      const stillPlaying = (
        stage.running.read("playing") as readonly { clip: string }[]
      ).map((p) => p.clip);
      expect(stillPlaying).not.toContain("fixed-reel-glow");
      expect(stillPlaying).not.toContain("game-sheen");
      expect(stillPlaying.filter((c) => c === "game-glow")).toHaveLength(1);

      const [rGlow0, rSheen0, rFixed0] = await Promise.all([
        pGameGlow0,
        pGameSheen0,
        pFixed0,
      ]);
      expect(rGlow0).toMatchObject({ reason: "stopped" });
      expect(rSheen0).toMatchObject({ reason: "stopped" });
      expect(rFixed0).toMatchObject({ reason: "stopped" });

      // Col 1, element glow, scene glow, and sequence are still playing.
      expect(stillPlaying).toEqual(
        expect.arrayContaining([
          "game-glow",
          "elem-glow",
          "scene-glow",
          "seq-reel-glow",
        ]),
      );
      expect(seqEndedCount).toBe(0);

      // 2. cut: true also stops standalone glow on col 1.
      area.stopSymbolClips({ columns: [1], cut: true });
      const rGlow1 = await pGameGlow1;
      expect(rGlow1).toMatchObject({ reason: "stopped" });

      // 3. cell.stopClips() stops standalone glow at that specific cell.
      const pCellGlow = stage.running.call("playSceneClip", {
        scene: scene.id,
        clip: "game-glow",
        position: { column: 0, row: 0 },
      });
      c0.stopClips();
      expect(await pCellGlow).toMatchObject({ reason: "stopped" });

      // 4. Known limit: sequence finishes on its own and reports clipEnded once.
      clock.advance(800);
      await Promise.all([pElem, pScene, pSeq]);
      expect(seqEndedCount).toBe(1);
      expect(seqEndedReason).toBe("finished");

      // 5. Removing and replacing a lit cell during a running sequence leaves no destroyed sprites in reelGlowLayer.
      const pSeqReplace = stage.running.call("playSceneClip", {
        scene: scene.id,
        clip: "seq-reel-glow",
      });
      clock.advance(100);
      c0.remove();
      clock.advance(10);
      const c0Next = area.reel(0).attachSymbol({ x: 120, y: 80 }, 0);
      c0Next.show("cherry");
      clock.advance(50);
      expect(
        built.reelGlowLayer?.renderLayerChildren.every((c) => !c.destroyed),
      ).toBe(true);
      clock.advance(600);
      await pSeqReplace;
      expect(
        built.reelGlowLayer?.renderLayerChildren.every((c) => !c.destroyed),
      ).toBe(true);
    } finally {
      dispose();
    }
  });

  it("keeps the clock/meter moving during #908's 120 ms ease-to-rest and stops once it finishes", async () => {
    const { scene, textures } = await buildJumpFixture();
    const { stage, clock, draw, dispose } = openRealStage(scene, textures, {
      idle: { "hero-a": null, "hero-b": null },
    });
    try {
      expect(clock.waiting()).toBe(0);
      void stage.running.call("playClip", {
        element: { scene: "arena", element: "hero-a" },
        clip: "jump",
        blend: 0,
      });
      clock.advance(400);
      draw();
      expect(clock.waiting()).toBeGreaterThan(0);

      // Stop mid-clip -> triggers 120 ms ease-to-rest.
      await stage.running.call("stopClip", {
        element: { scene: "arena", element: "hero-a" },
      });
      // Clock listener stays active throughout the 120 ms ease (so frame-meter counts it as movement).
      clock.advance(48);
      draw();
      expect(clock.waiting()).toBeGreaterThan(0);
      clock.advance(48);
      draw();
      expect(clock.waiting()).toBeGreaterThan(0);

      // Once 120 ms have elapsed, the ease finishes and the clock listener unsubscribes (meter rests).
      clock.advance(48);
      draw();
      expect(clock.waiting()).toBe(0);
    } finally {
      dispose();
    }
  });

  it("leaves no eachFrame listener and draws nothing further after glow or sheen ends, is stopped, is stopped by spin, or has its cell replaced", async () => {
    const { scene: baseScene, textures } = await buildSymbolFixture();
    const gameGlow: Clip = {
      kind: "effect",
      id: "game-glow",
      name: "game-glow",
      length: 300,
      place: { kind: "game" },
      recipe: { kind: "glow", color: 0xffb52e, opacity: 0.7, radius: 16 },
    };
    const gameSheen: Clip = {
      kind: "effect",
      id: "game-sheen",
      name: "game-sheen",
      length: 300,
      place: { kind: "game" },
      recipe: {
        kind: "sheen",
        angle: 0,
        width: 0.5,
        color: 0xffffff,
        opacity: 0.6,
        period: 300,
      },
    };
    const seqGlow: Clip = {
      kind: "sequence",
      id: "seq-glow",
      name: "seq-glow",
      length: 300,
      blocks: [
        {
          id: "b-glow",
          clipId: "game-glow",
          start: 0,
          length: 300,
          place: { kind: "reel", column: 0, row: 0 },
        },
      ],
      markers: [],
    };
    const motionDoc: MotionDocument = {
      ...baseScene.motion!.document,
      clips: [
        ...baseScene.motion!.document.clips,
        gameGlow,
        gameSheen,
        seqGlow,
      ],
    };
    const scene: Scene = {
      ...baseScene,
      motion: {
        ...baseScene.motion!,
        document: motionDoc,
        clips: extractClipFacts(motionDoc),
      },
    };

    const { clock, stage, stepFrame, draws, dispose } = openRealStage(
      scene,
      textures,
    );
    try {
      const area = stage.system.element({ scene: scene.id, element: "reels" });
      let c0 = area.reel(0).attachSymbol({ x: 120, y: 80 }, 0);
      const c1 = area.reel(1).attachSymbol({ x: 220, y: 80 }, 0);
      c0.show("cherry");
      c1.show("cherry");
      await stepFrame(0);
      expect(clock.waiting()).toBe(0);

      const assertIdle = async (label: string) => {
        expect(clock.waiting(), `${label}: no eachFrame listener`).toBe(0);
        const before = draws();
        for (let i = 0; i < 6; i += 1) {
          await stepFrame(50);
        }
        expect(draws(), `${label}: no further drawing after end`).toBe(before);
      };

      // 1. Standalone glow plays alone while nothing else moves, draws every step, then rests.
      const pGlow = stage.running.call("playSceneClip", {
        scene: scene.id,
        clip: "game-glow",
        position: { column: 0, row: 0 },
      });
      await stepFrame(0);
      expect(clock.waiting()).toBeGreaterThan(0);
      const beforePlayDraws = draws();
      for (let i = 0; i < 5; i += 1) {
        await stepFrame(50);
      }
      expect(draws()).toBe(beforePlayDraws + 5);
      await stepFrame(60);
      await pGlow;
      await assertIdle("standalone glow finished");

      // 2. Standalone sheen finishes -> no eachFrame listener and no further draws (browser R3.1 tests WebGL draw too).
      const pSheen = stage.running.call("playSceneClip", {
        scene: scene.id,
        clip: "game-sheen",
        position: { column: 0, row: 0 },
      });
      expect(clock.waiting()).toBeGreaterThan(0);
      clock.advance(350);
      await pSheen;
      await stepFrame(0);
      await assertIdle("standalone sheen finished");

      // 3. Sequence with glow finishes -> rests cleanly.
      const pSeq = stage.running.call("playSceneClip", {
        scene: scene.id,
        clip: "seq-glow",
      });
      await stepFrame(100);
      await stepFrame(250);
      await pSeq;
      await assertIdle("sequence glow finished");

      // 4. Standalone glow stopped via stopClip -> final draw then rests cleanly.
      const pStopGlow = stage.running.call("playSceneClip", {
        scene: scene.id,
        clip: "game-glow",
        position: { column: 0, row: 0 },
      });
      await stepFrame(100);
      await stage.running.call("stopClip", {
        scene: scene.id,
        clip: "game-glow",
      });
      await pStopGlow;
      await stepFrame(0);
      await assertIdle("standalone glow stopClip");

      // 5. Standalone glow + sheen stopped by spin (stopSymbolClips) -> final draw then rests cleanly.
      const pSpinGlow = stage.running.call("playSceneClip", {
        scene: scene.id,
        clip: "game-glow",
        position: { column: 0, row: 0 },
      });
      const pSpinSheen = stage.running.call("playSceneClip", {
        scene: scene.id,
        clip: "game-sheen",
        position: { column: 0, row: 0 },
      });
      clock.advance(100);
      area.stopSymbolClips({ columns: [0] });
      await Promise.all([pSpinGlow, pSpinSheen]);
      await stepFrame(0);
      await assertIdle("spin-stopped glow+sheen");

      // 6. Glow whose cell is removed and replaced mid-play, then ends -> rests cleanly.
      const pReplace = stage.running.call("playSceneClip", {
        scene: scene.id,
        clip: "seq-glow",
      });
      await stepFrame(100);
      c0.remove();
      await stepFrame(20);
      c0 = area.reel(0).attachSymbol({ x: 120, y: 80 }, 0);
      c0.show("cherry");
      await stepFrame(200);
      await pReplace;
      await assertIdle("cell-replaced glow finished");
    } finally {
      dispose();
    }
  });

  it("never plays effects on the real on-screen player during prepare even if an exception is thrown at any step", async () => {
    const motionDoc: MotionDocument = {
      schemaVersion: 1,
      rigs: [],
      clips: [
        {
          id: "game-sheet",
          name: "game-sheet",
          kind: "frames",
          length: 400,
          place: { kind: "game" },
          sheet: "fx-sheet",
          columns: 2,
          count: 4,
          fps: 12,
          repeat: false,
        },
        {
          id: "game-particles",
          name: "game-particles",
          kind: "effect",
          length: 400,
          place: { kind: "game" },
          recipe: {
            kind: "particles",
            emission: { kind: "burst", count: 6 },
            life: [200, 300],
            speed: [20, 40],
            angle: [-1, 1],
            drag: 0,
            gravity: 0,
            spin: [0, 0],
            size: [
              [0, 12],
              [1, 6],
            ],
            opacity: [
              [0, 1],
              [1, 0],
            ],
            color: [
              [0, 0xffdd44],
              [1, 0xffffff],
            ],
            sprite: { kind: "shape", shape: "star" },
          },
        },
      ],
    };
    const sha = await motionChecksum(motionDoc);
    const doc = BuiltScene.parse({
      projectId: "p",
      sceneId: "s",
      state: "built",
      schemaVersion: 1,
      revisionId: "1",
      animation: { motion: sha, pictures: ["fx-sheet"], fitted: [] },
      hierarchy: {
        roots: ["reels", "bg"],
        elements: [
          {
            id: "bg",
            name: "bg",
            kind: "background",
            assetId: "bg",
            variantId: "bg",
          },
          { id: "reels", name: "cells", kind: "reels" },
        ],
      },
      layouts: {
        landscape: {
          size: { width: 400, height: 300 },
          safeArea: { x: 0, y: 0, width: 400, height: 300 },
          placements: { bg: place(0, 0), reels: place(0, 0) },
        },
      },
      grid: {
        opening: { x: 20, y: 20, width: 200, height: 100 },
        columns: 2,
        rows: 1,
        symbols: ["a", "a"],
      },
      symbols: [{ id: "a", name: "a", assetId: "a", variantId: "a", scale: 1 }],
      variants: [makeVariant("bg", 400, 300), makeVariant("a", 80, 80)],
    });
    const scene = await loadSceneMotion(readScene(doc), motionDoc);
    const textures = new Map<string, Texture>([
      ["bg", Texture.WHITE],
      ["a", Texture.WHITE],
      ["fx-sheet", Texture.WHITE],
    ]);
    const built = buildScene(
      scene,
      textures,
      () => {},
      undefined,
      false,
      "s",
      () => undefined,
    );
    const realFrontCalls: string[] = [];
    const origFrontContainer = built.frontContainer.bind(built);
    const spiedBuilt: BuiltStageScene = {
      ...built,
      frontContainer(elementId?: string) {
        realFrontCalls.push(elementId ?? "screen");
        if (realFrontCalls.length === 2) {
          throw new Error("injected failure before clear");
        }
        return origFrontContainer(elementId);
      },
    };
    const countSprites = (root: Container): number => {
      let n = 0;
      const walk = (c: Container) => {
        for (const ch of c.children) {
          if (ch.visible && ch.renderable) {
            if ("texture" in ch) n += 1;
            if (ch instanceof Container) walk(ch);
          }
        }
      };
      walk(root);
      return n;
    };

    const baseSprites = countSprites(built.container);
    const motion = createStageMotion(
      { s: scene },
      new Map([["s", { built: spiedBuilt }]]),
      textures,
      () => {},
      () => 0,
    );
    try {
      try {
        motion.prepare();
      } catch {
        // An exception inside prepare must NEVER leave anything on the real stage.
      }
      motion.beforeViewChange("s");
      motion.afterViewChange("s");
      motion.drawNow(0);

      expect(
        countSprites(built.container),
        "first visible frame after failed prepare must have zero celebration sprites",
      ).toBe(baseSprites);
      expect(
        realFrontCalls,
        "prepare() and afterViewChange() must never touch the real stage front containers",
      ).toEqual([]);
    } finally {
      motion.destroy();
      built.container.destroy({ children: true });
    }
  });
});
