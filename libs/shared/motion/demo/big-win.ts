import { Application, Container, Matrix, Sprite, Texture } from "pixi.js";
import { readMotion, type Clip } from "@slotbench/motion";
import { playMotion, type MotionScene } from "@slotbench/motion/pixi";
import { drawScene } from "@slotbench/scene";
import { picturesFor } from "./drawing.js";
import { demoScene, fixture, panel, sceneLayers } from "./fixture.js";

export const moments = [0, 180, 350, 510, 720, 950];

const colors = ["#ffb019", "#ff7045", "#ffdb67"];
function sheet(scale: number, burst: boolean) {
  const canvas = document.createElement("canvas");
  canvas.width = 96 * scale;
  canvas.height = 64 * scale;
  const context = canvas.getContext("2d")!;
  context.scale(scale, scale);
  for (const [index, color] of colors.entries()) {
    context.save();
    context.translate((index % 2) * 48 + 24, Math.floor(index / 2) * 32 + 16);
    context.fillStyle = color;
    context.beginPath();
    if (burst) {
      for (let point = 0; point < 16; point++) {
        const angle = (point * Math.PI) / 8;
        const radius = point % 2 ? 3 : 8 + index * 2;
        context.lineTo(radius * Math.cos(angle), radius * Math.sin(angle));
      }
    } else {
      context.ellipse(0, 0, 19 - index * 6, 12, 0, 0, Math.PI * 2);
    }
    context.fill();
    context.restore();
  }
  return Texture.from(canvas, true);
}

export async function openBigWin(
  resolution = 1,
  sheetScale = 0.5,
  antialias = true,
) {
  const app = new Application();
  await app.init({
    ...panel,
    resolution,
    antialias,
    preference: "webgl",
    autoStart: false,
    preserveDrawingBuffer: true,
    backgroundColor: "#292535",
  });
  const scene = demoScene(true);
  scene.hierarchy.roots = ["kite", "reels", "background"];
  scene.layouts.landscape.placements.reels = {
    ...scene.layouts.landscape.placements.reels!,
    position: { x: 25, y: 72 },
    visible: true,
  };
  scene.grid.columns = 3;
  scene.grid.symbols = ["sun", "sun", "sun"];
  const { rig, clip } = fixture(true);
  const pictures = picturesFor(true, sheetScale);
  pictures.set("coin", sheet(sheetScale, false));
  pictures.set("burst", sheet(sheetScale, true));
  const definition: Clip[] = [
    clip,
    {
      ...clip,
      id: "idle",
      name: "idle",
      strength: 0.25,
      loop: { start: 0, end: clip.length },
    },
    {
      ...clip,
      id: "hop",
      name: "Hop",
      whole: [
        { at: 0, pose: [0, -15, -0.12, 1, 1] },
        { at: 1, pose: [0, 0, 0, 1, 1] },
      ],
    },
    {
      kind: "effect",
      id: "coins",
      name: "Coins",
      place: { kind: "game" },
      length: 850,
      recipe: {
        kind: "particles",
        emission: { kind: "burst", count: 28, duration: 240 },
        life: [500, 670],
        speed: [65, 125],
        angle: [-2.9, -0.15],
        drag: 0.8,
        gravity: 210,
        spin: [-7, 7],
        spread: [16, 4],
        size: [
          [0, 10],
          [1, 4],
        ],
        opacity: [
          [0, 1],
          [0.8, 1],
          [1, 0],
        ],
        color: [[0, 0xffffff]],
        sprite: {
          kind: "frames",
          sheet: "coin",
          count: 3,
          columns: 2,
          fps: 12,
        },
      },
    },
    {
      kind: "effect",
      id: "sheen",
      name: "Sheen",
      place: { kind: "element", id: "kite" },
      length: 900,
      recipe: {
        kind: "sheen",
        angle: 0.4,
        width: 0.36,
        color: 0xfff1c4,
        opacity: 0.9,
        period: 700,
      },
    },
    {
      kind: "effect",
      id: "glow",
      name: "Glow",
      place: { kind: "element", id: "kite" },
      length: 900,
      recipe: { kind: "glow", color: 0xffc365, opacity: 0.7, radius: 3 },
    },
    {
      kind: "effect",
      id: "sparkle",
      name: "Sparkle",
      place: { kind: "game" },
      length: 400,
      recipe: {
        kind: "particles",
        emission: { kind: "burst", count: 3 },
        life: [400, 400],
        speed: [4, 8],
        angle: [-3, -1],
        drag: 0,
        gravity: 0,
        spin: [1, 2],
        spread: [4, 4],
        size: [[0, 7]],
        opacity: [
          [0, 1],
          [1, 0],
        ],
        color: [[0, 0xffd779]],
        sprite: { kind: "shape", shape: "star" },
      },
    },
    {
      kind: "frames",
      id: "burst",
      name: "Burst",
      place: { kind: "screen" },
      sheet: "burst",
      count: 3,
      columns: 2,
      fps: 6,
      length: 500,
      repeat: false,
    },
    {
      kind: "sequence",
      id: "big-win",
      name: "Big win",
      length: 1050,
      markers: [],
      blocks: [
        { id: "first", clipId: clip.id, start: 0, length: 1050 },
        { id: "second", clipId: "hop", start: 285, length: 765 },
        { id: "coins", clipId: "coins", start: 100, length: 850 },
        { id: "sheen", clipId: "sheen", start: 0, length: 900 },
        { id: "burst", clipId: "burst", start: 280, length: 500 },
      ],
    },
  ];
  const motion = readMotion({
    schemaVersion: 1,
    rigs: [rig],
    clips: definition,
  });
  const layers = sceneLayers(true);
  const restTextures = picturesFor(false);
  const kite = new Container();
  const rest = kite.addChild(new Container());
  let artwork: Sprite | undefined;
  for (const layer of layers) {
    const sprite = rest.addChild(new Sprite(restTextures.get(layer.imageId)));
    const { a, b, c, d, tx, ty } = layer.transform;
    sprite.setFromMatrix(new Matrix(a, b, c, d, tx, ty));
    sprite.tint = layer.tint;
    sprite.alpha = layer.opacity;
    if (layer.kind === "artwork") artwork = sprite;
  }
  const reels = app.stage.addChild(new Container());
  const reel = drawScene(scene).sprites.find(({ kind }) => kind === "reels")!;
  const reelPicture = reels.addChild(new Sprite(Texture.WHITE));
  reelPicture.tint = "#534566";
  reelPicture.width = reel.size.width;
  reelPicture.height = reel.size.height;
  const { a, b, c, d, tx, ty } = reel.transform;
  reelPicture.setFromMatrix(new Matrix(a, b, c, d, tx, ty));
  const reelFront = app.stage.addChild(new Container());
  app.stage.addChild(kite);
  const kiteFront = app.stage.addChild(new Container());
  const screenFront = app.stage.addChild(new Container());
  const bindings: MotionScene = {
    layout: scene,
    pictures,
    rig: () => ({ parent: kite, rest, layers }),
    artwork: (place) =>
      place.kind === "element"
        ? artwork
        : place.kind === "reel"
          ? reelPicture
          : undefined,
    front: (id) =>
      id === "kite" ? kiteFront : id === "reels" ? reelFront : screenFront,
  };
  return {
    app,
    pictures,
    bindings,
    motion,
    reelFront,
    kite,
    rest,
    screenFront,
    player: () => playMotion(bindings, motion),
    destroy() {
      app.destroy({ removeView: true }, { children: true });
      for (const texture of [...pictures.values(), ...restTextures.values()])
        texture.destroy(true);
    },
  };
}
