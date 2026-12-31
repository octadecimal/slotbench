import {
  Application,
  CanvasSource,
  Container,
  Graphics,
  Matrix,
  Mesh,
  MeshGeometry,
  Sprite,
  Texture,
} from "pixi.js";
import { moments, openBigWin } from "../demo/big-win.js";
import { previewProof, stageProof } from "../demo/examples.js";
import {
  momentAt,
  readMotion,
  scenePictures,
  targetKey,
  type Movement,
  type Pose,
  type Rig,
  type Sequence,
} from "@slotbench/motion";
import { playMotion, type MotionScene } from "@slotbench/motion/pixi";
import { BuiltScene, drawScene } from "@slotbench/scene";

export async function winFrames(density: number, scale: number) {
  const win = await openBigWin(density, scale);
  const player = win.player();
  const id = player.play("Big win", 0, { position: { column: 0, row: 0 } });
  const take = (time: number) => {
    player.draw(time);
    win.app.render();
    return win.app.canvas.toDataURL();
  };
  const expected = moments.map(take);
  const order = [4, 1, 5, 0, 3, 2];
  const identical = order.every(
    (index) => take(moments[index]!) === expected[index],
  );
  const distinct = new Set(expected).size;
  take(680);
  const burst = win.screenFront.children[0];
  const coin = win.reelFront.children[0]?.children[0];
  const frame = burst instanceof Sprite && [
    burst.texture.uvs.x0,
    burst.texture.uvs.y0,
    burst.texture.uvs.x2,
    burst.texture.uvs.y2,
  ];
  const coinSize = coin instanceof Sprite && [
    coin.width / coin.height,
    coin.texture.width / coin.texture.height,
  ];
  const depth =
    win.app.stage.getChildIndex(win.reelFront) <
    win.app.stage.getChildIndex(win.kite);
  const another = player.play("Big win", 100, {
    position: { column: 0, row: 0 },
    seed: 2,
  });
  take(680);
  const two = win.screenFront.children.filter(({ visible }) => visible).length;
  player.stop(another!);
  const afterStop = win.screenFront.children.filter(
    ({ visible }) => visible,
  ).length;
  const stillPlaying = !win.rest.renderable;
  player.stop(id!);
  const restRig = !win.rest.renderable;
  player.destroy();
  const restored = win.rest.renderable && restRig;
  win.destroy();
  return {
    identical,
    distinct,
    frame,
    coinSize,
    depth,
    two,
    afterStop,
    stillPlaying,
    restored,
  };
}

export async function particleCalls() {
  const win = await openBigWin();
  for (const child of win.app.stage.children)
    child.visible = child === win.reelFront;
  const player = win.player();
  player.play("Coins", 0, { position: { column: 0, row: 0 } });
  player.draw(300);
  const gl = win.app.canvas.getContext("webgl2")!;
  const drawElements = gl.drawElements.bind(gl);
  const sizes: number[] = [];
  gl.drawElements = (mode, count, type, offset) => {
    sizes.push(count);
    drawElements(mode, count, type, offset);
  };
  win.app.render();
  player.destroy();
  win.destroy();
  return sizes;
}

export async function updateAndForget() {
  const win = await openBigWin();
  const player = win.player();
  const target = { kind: "element", id: "kite" } as const;
  const image = (time: number) => {
    player.draw(time);
    win.app.render();
    return win.app.canvas.toDataURL();
  };
  const idle = player.play("Swing", 0, { target })!;
  const baseline = image(310);
  const document = structuredClone(win.motion);
  const mesh = document.rigs[0]!.parts[0]!.mesh;
  mesh.vertices.push(mesh.vertices[0]!);
  const movement = document.clips.find((clip) => clip.name === "Swing");
  if (movement?.kind !== "movement") throw new Error("Missing movement");
  movement.strength = 0;
  const frames = document.clips.find((clip) => clip.name === "Burst");
  if (frames?.kind !== "frames") throw new Error("Missing frames");
  frames.sheet = "coin";
  player.play("Burst", 0);
  player.update(document);
  const edited = image(310);
  const sprite = win.screenFront.children[0];
  const changedSheet =
    sprite instanceof Sprite &&
    sprite.texture.source === win.pictures.get("coin")?.source;
  const rigMesh = win.kite.children[1]?.children[0]?.children[0];
  const changedMesh =
    rigMesh instanceof Mesh &&
    rigMesh.geometry instanceof MeshGeometry &&
    rigMesh.geometry.positions.length === mesh.vertices.length * 2;
  player.stop(idle, 400);
  const beforeEnd = image(310);
  player.update({
    ...document,
    clips: document.clips.filter((clip) => clip !== frames),
  });
  image(310);
  const removed = win.screenFront.children.length === 0;
  player.update(document);
  player.forget(600);
  const objects = () =>
    win.kite.children.length + win.screenFront.children.length;
  function run(round: number) {
    const start = round * 2000 + 2000;
    player.play("Swing", start, { target });
    player.play("Burst", start);
    player.draw(start + 310);
    player.forget(start + 1900);
  }
  for (let round = 0; round < 10; round++) run(round);
  const warm = objects();
  function measure(round: number) {
    const time = round * 2000 + 2000;
    const play = player.play("Swing", time, { target })!;
    const begin = performance.now();
    for (let index = 0; index < 100; index++) player.draw(time + 310);
    const elapsed = performance.now() - begin;
    player.stop(play);
    player.forget(time);
    return elapsed;
  }
  const initialDraw = measure(10);
  const begin = performance.now();
  for (let round = 10; round < 2010; round++) run(round);
  const elapsed = performance.now() - begin;
  const final = objects();
  const finalDraw = measure(2010);
  player.destroy();
  win.destroy();
  return {
    edited: edited !== baseline,
    preserved: edited === beforeEnd,
    warm,
    final,
    elapsed,
    changedSheet,
    changedMesh,
    removed,
    initialDraw,
    finalDraw,
  };
}

export async function productExamples() {
  const win = await openBigWin();
  const clip = win.motion.clips.find(({ name }) => name === "Big win")!;
  const stage = win.player();
  const finished: number[] = [];
  const missing = stageProof(stage, clip, 180, (id) => finished.push(id));
  stage.destroy();
  const preview = win.player();
  previewProof(preview, win.motion);
  preview.destroy();
  const shape = win.player();
  shape.play("Sparkle", 0, { position: { column: 0, row: 0 } });
  shape.draw(100);
  const star = win.reelFront.children[0]?.children[0];
  const mipmaps =
    star instanceof Sprite && star.texture.source.autoGenerateMipmaps;
  const size = star instanceof Sprite && star.texture.width;
  shape.destroy();
  win.destroy();
  return { finished, missing, mipmaps, size };
}

export async function symbolCells() {
  const win = await openBigWin();
  const target = { kind: "symbol", id: "kite" } as const;
  const rig = { ...win.motion.rigs[0]!, target };
  const source = win.motion.clips.find(
    (clip): clip is Movement => clip.kind === "movement",
  )!;
  const movement = (name: string, x: number): Movement => ({
    ...source,
    id: name,
    name,
    target,
    length: 200,
    bones: [],
    whole: [{ at: 0, pose: [x, 0, 0, 1, 1] satisfies Pose }],
  });
  const idle = { ...movement("idle", 10), loop: { start: 0, end: 200 } };
  const slots = Array.from({ length: 3 }, () => {
    const parent = win.app.stage.addChild(new Container());
    return { parent, rest: parent.addChild(new Container()) };
  });
  const layers = win.bindings.rig(win.motion.rigs[0]!)!.layers;
  win.bindings.rig = (_, position) => ({
    ...slots[position?.column ?? 2]!,
    layers,
  });
  const player = win.player();
  player.update({
    ...win.motion,
    rigs: [rig],
    clips: [movement("win", 100), idle],
  });
  player.play("win", 0, { target, position: { column: 0, row: 0 } });
  player.play("idle", 0, { target, position: { column: 1, row: 0 } });
  player.play("win", 50, { target });
  player.draw(100);
  const positions = slots.map(({ parent }) => {
    const mesh = parent.children[1]?.children[0]?.children[0];
    return mesh instanceof Mesh && mesh.geometry instanceof MeshGeometry
      ? mesh.geometry.positions[0]
      : undefined;
  });
  player.draw(300);
  const restored = slots[2]!.rest.renderable;
  const rejects = [NaN, Infinity, -Infinity].map((time) => {
    try {
      player.forget(time);
      return false;
    } catch (error) {
      return error instanceof RangeError;
    }
  });
  player.destroy();
  win.destroy();
  return { positions, restored, rejects };
}

export async function releasePlayer(density: number) {
  const win = await openBigWin(density);
  const gl = win.app.canvas.getContext("webgl2")!;
  const buffers = new Set<WebGLBuffer>();
  const arrays = new Set<WebGLVertexArrayObject>();
  const textures = new Set<WebGLTexture>();
  let framebuffersCreated = 0;
  const createBuffer = gl.createBuffer.bind(gl);
  const deleteBuffer = gl.deleteBuffer.bind(gl);
  const createArray = gl.createVertexArray.bind(gl);
  const deleteArray = gl.deleteVertexArray.bind(gl);
  const createTexture = gl.createTexture.bind(gl);
  const deleteTexture = gl.deleteTexture.bind(gl);
  const createFramebuffer = gl.createFramebuffer.bind(gl);
  gl.createBuffer = () => {
    const item = createBuffer();
    if (item) buffers.add(item);
    return item;
  };
  gl.deleteBuffer = (item) => {
    if (item) buffers.delete(item);
    deleteBuffer(item);
  };
  gl.createVertexArray = () => {
    const item = createArray();
    if (item) arrays.add(item);
    return item;
  };
  gl.deleteVertexArray = (item) => {
    if (item) arrays.delete(item);
    deleteArray(item);
  };
  gl.createTexture = () => {
    const item = createTexture();
    if (item) textures.add(item);
    return item;
  };
  gl.deleteTexture = (item) => {
    if (item) textures.delete(item);
    deleteTexture(item);
  };
  gl.createFramebuffer = () => {
    framebuffersCreated++;
    return createFramebuffer();
  };
  function round() {
    const player = win.player();
    player.play("Big win", 0, { position: { column: 0, row: 0 } });
    player.play("Glow", 0);
    for (const time of [180, 510, 720, 1040]) {
      player.draw(time);
      win.app.render();
    }
    player.destroy();
    player.destroy();
  }
  round();
  const warm = [buffers.size, arrays.size, textures.size, framebuffersCreated];
  for (let index = 0; index < 40; index++) round();
  const after = [buffers.size, arrays.size, textures.size, framebuffersCreated];
  const childrenReleased =
    win.reelFront.children.length === 0 &&
    win.screenFront.children.length === 0 &&
    win.kite.children.length === 1 &&
    win.rest.renderable;
  const texturesIntact = [...win.pictures.values()].every(
    ({ destroyed, source }) => !destroyed && !source.destroyed,
  );
  win.destroy();
  return { warm, after, childrenReleased, texturesIntact };
}

export async function outlineCheck(density: number, name: "Sheen" | "Glow") {
  const win = await openBigWin(density);
  win.bindings.rig = () => undefined;
  const player = win.player();
  const gl = win.app.canvas.getContext("webgl2")!;
  const { width, height } = win.app.canvas;
  const take = () => {
    win.app.render();
    const pixels = new Uint8Array(width * height * 4);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    return pixels;
  };
  const artwork = win.bindings.artwork({ kind: "element", id: "kite" });
  if (!(artwork instanceof Container)) throw new Error("Missing demo artwork");
  const before = take();
  artwork.renderable = false;
  const withoutArt = take();
  artwork.renderable = true;
  const play = player.play(name, 0)!;
  const clip = win.motion.clips.find((clip) => clip.name === name);
  if (!clip || clip.kind !== "effect") throw new Error("Missing demo effect");
  if (clip.recipe.kind === "particles")
    throw new Error("Expected an outline effect");
  const opacity = clip.recipe.opacity;
  clip.recipe.opacity = 0;
  player.draw(350);
  const neutral = take();
  clip.recipe.opacity = opacity;
  player.draw(350);
  const after = take();
  const filter = artwork.filters?.[0];
  let changed = 0;
  let outside = 0;
  let neutralDiff = 0;
  let deltaSum = 0;
  for (let index = 0; index < before.length; index += 4) {
    if (
      [0, 1, 2].some(
        (channel) =>
          Math.abs(neutral[index + channel]! - before[index + channel]!) > 4,
      )
    )
      neutralDiff++;
    if (
      [0, 1, 2].some(
        (channel) =>
          Math.abs(after[index + channel]! - before[index + channel]!) > 4,
      )
    ) {
      changed++;
      deltaSum +=
        Math.abs(after[index]! - before[index]!) +
        Math.abs(after[index + 1]! - before[index + 1]!) +
        Math.abs(after[index + 2]! - before[index + 2]!);
      if (
        [0, 1, 2].every(
          (channel) => before[index + channel] === withoutArt[index + channel],
        )
      )
        outside++;
    }
  }
  player.stop(play);
  const restored = take().every((byte, index) => byte === before[index]);
  player.destroy();
  win.destroy();
  return {
    changed,
    outside,
    neutralDiff,
    deltaSum,
    resolution: filter?.resolution,
    antialias: filter?.antialias,
    restored,
  };
}

export async function translucentGlow(
  density: number,
  scale: number,
  resolution = 1,
) {
  const win = await openBigWin(density);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 32 * resolution;
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#bbb";
  context.fillRect(0, 0, canvas.width, canvas.height);
  const texture = new Texture({
    source: new CanvasSource({ resource: canvas, resolution }),
  });
  const art = win.app.stage.addChild(new Sprite(texture));
  art.alpha = 0.5;
  art.position.set(44, 32);
  art.scale.set(scale);
  win.rest.visible = false;
  win.bindings.rig = () => undefined;
  win.bindings.artwork = () => art;
  const player = win.player();
  const gl = win.app.canvas.getContext("webgl2")!;
  function line() {
    win.app.render();
    const row = new Uint8Array(32 * scale * density * 4);
    gl.readPixels(
      44 * density,
      win.app.canvas.height - 1 - (32 + 16 * scale) * density,
      row.length / 4,
      1,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      row,
    );
    return row;
  }
  const before = line();
  player.play("Glow", 0);
  player.draw(310);
  const after = line();
  let changed = 0;
  for (let index = 0; index < before.length; index += 4) {
    if (Math.abs(before[index]! - after[index]!) > 8) changed++;
  }
  const middle = Math.floor(before.length / 8) * 4;
  const center =
    [...after.slice(middle, middle + 4)].join() ===
    [...before.slice(middle, middle + 4)].join();
  player.destroy();
  win.destroy();
  texture.destroy(true);
  return { changed, center };
}

export async function groupedSheet() {
  const win = await openBigWin(2, 0.5);
  const group = win.app.stage.addChild(new Container());
  const transform = new Matrix().scale(1.2, 0.8).rotate(0.4).translate(11, 4);
  group.setFromMatrix(transform);
  const front = group.addChild(new Container());
  front.setFromMatrix(transform.clone().invert());
  win.bindings.front = () => front;
  win.bindings.rig = () => undefined;
  win.rest.visible = false;
  const player = win.player();
  player.play("Burst", 10);
  player.draw(220);
  const second = front.children[0];
  if (!(second instanceof Sprite)) throw new Error("Missing frame sprite");
  const marker = front.addChild(new Container());
  player.play("Burst", 0);
  player.draw(220);
  const first = front.children[0];
  if (!(first instanceof Sprite)) throw new Error("Missing earlier frame");
  const ordered = front.children[1] === second && front.children[2] === marker;
  second.visible = false;
  first.rotation = Math.PI / 4;
  first.scale.set(1.7);
  const { x, y } = first.getGlobalPosition();
  win.app.render();
  const gl = win.app.canvas.getContext("webgl2")!;
  const pixels = new Uint8Array(
    win.app.canvas.width * win.app.canvas.height * 4,
  );
  gl.readPixels(
    0,
    0,
    win.app.canvas.width,
    win.app.canvas.height,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    pixels,
  );
  let orange = 0;
  let yellow = 0;
  for (let index = 0; index < pixels.length; index += 4) {
    if (pixels[index]! > 160 && pixels[index + 2]! < 120) {
      if (pixels[index + 1]! > 140) yellow++;
      else orange++;
    }
  }
  player.destroy();
  win.destroy();
  return { ordered, x, y, orange, yellow };
}

function makeRigFixtureScene() {
  const size = { width: 200, height: 200 };
  const crop = {
    source: size,
    region: { x: 0, y: 0, ...size },
    output: size,
  };
  return BuiltScene.parse({
    projectId: "p",
    sceneId: "s",
    state: "built",
    schemaVersion: 1,
    revisionId: "r1",
    hierarchy: {
      roots: ["bg", "hero", "hero-shadow", "reels"],
      elements: [
        {
          id: "bg",
          name: "BG",
          kind: "background",
          assetId: "bg-a",
          variantId: "bg-v",
        },
        {
          id: "hero",
          name: "Hero",
          kind: "frame",
          assetId: "hero-a",
          variantId: "hero-land",
        },
        {
          id: "hero-shadow",
          name: "Hero Shadow",
          kind: "shadow",
          tint: "#000000",
          assetId: "sh-a",
          variantId: "sh-v",
          castBy: "hero",
        },
        { id: "reels", name: "Reels", kind: "reels" },
      ],
    },
    layouts: {
      landscape: {
        size,
        safeArea: { x: 0, y: 0, ...size },
        placements: {
          bg: {
            position: { x: 0, y: 0 },
            scaleX: 1,
            scaleY: 1,
            rotation: 0,
            visible: true,
            opacity: 1,
          },
          hero: {
            position: { x: 50, y: 60 },
            scaleX: 1,
            scaleY: 1,
            rotation: 0,
            visible: true,
            opacity: 1,
          },
          "hero-shadow": {
            position: { x: 55, y: 70 },
            scaleX: 1,
            scaleY: 1,
            rotation: 0,
            visible: true,
            opacity: 0.5,
          },
          reels: {
            position: { x: 0, y: 0 },
            scaleX: 1,
            scaleY: 1,
            rotation: 0,
            visible: true,
            opacity: 1,
          },
        },
      },
      portrait: {
        size: { width: 120, height: 240 },
        safeArea: { x: 0, y: 0, width: 120, height: 240 },
        pictures: { hero: "hero-port" },
        placements: {
          bg: {
            position: { x: 0, y: 0 },
            scaleX: 1,
            scaleY: 1,
            rotation: 0,
            visible: true,
            opacity: 1,
          },
          hero: {
            position: { x: 30, y: 100 },
            scaleX: 1,
            scaleY: 1,
            rotation: 0,
            visible: true,
            opacity: 1,
          },
          "hero-shadow": {
            position: { x: 35, y: 110 },
            scaleX: 1,
            scaleY: 1,
            rotation: 0,
            visible: true,
            opacity: 0.5,
          },
          reels: {
            position: { x: 0, y: 0 },
            scaleX: 1,
            scaleY: 1,
            rotation: 0,
            visible: true,
            opacity: 1,
          },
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
      {
        id: "bg-v",
        assetId: "bg-a",
        sourceId: "bg-s",
        crop,
        pivot: { x: 0, y: 0 },
      },
      {
        id: "hero-land",
        assetId: "hero-a",
        sourceId: "hero-s1",
        crop,
        pivot: { x: 10, y: 10 },
      },
      {
        id: "hero-port",
        assetId: "hero-a",
        sourceId: "hero-s2",
        crop,
        pivot: { x: 10, y: 10 },
      },
      {
        id: "hero-bonus",
        assetId: "hero-a",
        sourceId: "hero-s3",
        crop,
        pivot: { x: 10, y: 10 },
      },
      {
        id: "sh-v",
        assetId: "sh-a",
        sourceId: "sh-s",
        crop,
        pivot: { x: 10, y: 10 },
      },
    ],
    looks: [
      {
        id: "bonus",
        name: "Bonus",
        pictures: { hero: "hero-bonus" },
      },
    ],
  });
}

function makeRigFor(variant: BuiltScene["variants"][number]): Rig {
  return {
    target: { kind: "element", id: "hero" },
    variant,
    bones: [{ id: "root", name: "Root", joint: { x: 10, y: 10 } }],
    parts: [
      {
        id: "body",
        pictureId: variant.id,
        region: {
          x: 0,
          y: 0,
          width: variant.crop.output.width,
          height: variant.crop.output.height,
        },
        mesh: {
          vertices: [
            [0, 0, [["root", 1]]],
            [20, 0, [["root", 1]]],
            [0, 20, [["root", 1]]],
          ],
          indices: [0, 1, 2],
        },
      },
    ],
  };
}

export function layoutAndRigChoice() {
  const scene = makeRigFixtureScene();
  const vLand = scene.variants.find((v) => v.id === "hero-land")!;
  const vPort = scene.variants.find((v) => v.id === "hero-port")!;
  const move: Movement = {
    kind: "movement",
    id: "hop",
    name: "Hop",
    target: { kind: "element", id: "hero" },
    length: 1000,
    strength: 1,
    hold: 0,
    easing: "even",
    whole: [
      { at: 0, pose: [20, -10, 0, 1, 1] },
      { at: 1, pose: [20, -10, 0, 1, 1] },
    ],
    bones: [],
  };
  const pictures = new Map<string, Texture>([
    ["hero-land", Texture.WHITE],
    ["hero-port", Texture.WHITE],
  ]);

  function runWith(
    rigs: Rig[],
    layout: "landscape" | "portrait",
    look?: string,
  ) {
    const motion = readMotion({ schemaVersion: 1, rigs, clips: [move] });
    const rest = new Container();
    const parent = new Container();
    let boundVariant: string | undefined;
    const bindings: MotionScene = {
      layout: scene,
      pictures,
      shownPictures: scenePictures(scene, layout, look),
      front: () => undefined,
      artwork: () => undefined,
      rig: (rig) => {
        boundVariant = rig.variant.id;
        return {
          parent,
          rest,
          layers: [
            {
              kind: "artwork",
              transform: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
              opacity: 1,
              tint: "#ffffff",
            },
          ],
        };
      },
    };
    const player = playMotion(bindings, motion);
    player.play("Hop", 0, { target: { kind: "element", id: "hero" } });
    player.draw(0);
    const restVisible = rest.renderable;
    player.destroy();
    return { boundVariant, restVisible };
  }

  // 1) One picture in both layouts (portrait shares hero-land when portrait.pictures omitted)
  const sharedScene = makeRigFixtureScene();
  delete sharedScene.layouts.portrait!.pictures;
  const sharedRest = new Container();
  const sharedParent = new Container();
  let sharedBound: string | undefined;
  const sharedPlayer = playMotion(
    {
      layout: sharedScene,
      pictures,
      shownPictures: scenePictures(sharedScene, "portrait"),
      front: () => undefined,
      artwork: () => undefined,
      rig: (rig) => {
        sharedBound = rig.variant.id;
        return {
          parent: sharedParent,
          rest: sharedRest,
          layers: [
            {
              kind: "artwork",
              transform: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
              opacity: 1,
              tint: "#ffffff",
            },
          ],
        };
      },
    },
    readMotion({
      schemaVersion: 1,
      rigs: [makeRigFor(vLand)],
      clips: [move],
    }),
  );
  sharedPlayer.draw(0);
  sharedPlayer.destroy();

  // 2) Two rigs: landscape vs portrait
  const twoRigs = [makeRigFor(vLand), makeRigFor(vPort)];
  const inLand = runWith(twoRigs, "landscape");
  const inPort = runWith(twoRigs, "portrait");

  // 3) Second picture with no rig -> rests
  const missingPort = runWith([makeRigFor(vLand)], "portrait");

  return {
    sharedBound,
    inLand,
    inPort,
    missingPort,
  };
}

export function wholePieceShadow() {
  const scene = makeRigFixtureScene();
  const vLand = scene.variants.find((v) => v.id === "hero-land")!;
  const vPort = scene.variants.find((v) => v.id === "hero-port")!;
  const vBonus = scene.variants.find((v) => v.id === "hero-bonus")!;
  const move: Movement = {
    kind: "movement",
    id: "hop",
    name: "Hop",
    target: { kind: "element", id: "hero" },
    length: 1000,
    strength: 1,
    hold: 0,
    easing: "even",
    whole: [
      { at: 0, pose: [20, -10, 0, 1, 1] },
      { at: 1, pose: [20, -10, 0, 1, 1] },
    ],
    bones: [
      {
        boneId: "root",
        keys: [
          { at: 0, pose: [0, 0, 0.5, 1, 1] },
          { at: 1, pose: [0, 0, 0.5, 1, 1] },
        ],
      },
    ],
  };
  const motion = readMotion({
    schemaVersion: 1,
    rigs: [makeRigFor(vLand), makeRigFor(vPort), makeRigFor(vBonus)],
    clips: [move],
  });
  const pictures = new Map<string, Texture>([
    ["hero-land", Texture.WHITE],
    ["hero-port", Texture.WHITE],
    ["hero-bonus", Texture.WHITE],
  ]);

  function testCombo(layout: "landscape" | "portrait", look?: string) {
    const drawn = drawScene(scene, 0, { layout, look });
    const restHero = drawn.sprites.find(
      (s) => s.elementId === "hero",
    )!.transform;
    const restShadow = drawn.sprites.find(
      (s) => s.elementId === "hero-shadow",
    )!.transform;
    const stage = new Container();
    const shadowBox = stage.addChild(new Container());
    shadowBox.setFromMatrix(
      new Matrix(
        restShadow.a,
        restShadow.b,
        restShadow.c,
        restShadow.d,
        restShadow.tx,
        restShadow.ty,
      ),
    );
    const rest = new Container();
    const parent = stage.addChild(new Container());
    const player = playMotion(
      {
        layout: scene,
        pictures,
        shownPictures: scenePictures(scene, layout, look),
        front: () => undefined,
        artwork: (place) =>
          place.kind === "element" && place.id === "hero-shadow"
            ? shadowBox
            : undefined,
        rig: () => ({
          parent,
          rest,
          layers: [
            {
              kind: "artwork",
              transform: restHero,
              opacity: 1,
              tint: "#ffffff",
            },
          ],
        }),
      },
      motion,
    );
    // Without a playing caster, nothing is written to the container
    const origLocal = shadowBox.localTransform;
    player.draw(0);
    shadowBox.updateLocalTransform();
    const untouched = shadowBox.localTransform === origLocal;

    // While playing: whole moves by (20, -10) without bending
    player.play("Hop", 0, { target: { kind: "element", id: "hero" } });
    player.draw(0);
    shadowBox.updateLocalTransform();
    const movedTx = shadowBox.localTransform.tx;
    const movedTy = shadowBox.localTransform.ty;
    const movedA = shadowBox.localTransform.a;
    player.destroy();
    shadowBox.updateLocalTransform();
    const restoredAfterDestroy =
      Math.abs(shadowBox.localTransform.tx - restShadow.tx) < 1e-6 &&
      Math.abs(shadowBox.localTransform.ty - restShadow.ty) < 1e-6;
    return {
      restMatches: untouched && restoredAfterDestroy,
      deltaX: movedTx - restShadow.tx,
      deltaY: movedTy - restShadow.ty,
      unbentA: movedA,
    };
  }

  // Grouped, rotated & flipped caster vs castBy follower in another group + replaced containers before update()
  const stage = new Container();
  const rigGroup = stage.addChild(new Container());
  const rigParent = rigGroup.addChild(new Container());
  const shadowGroup = stage.addChild(new Container());
  shadowGroup.position.set(20, 30);
  let currentShadow = shadowGroup.addChild(new Container());
  currentShadow.position.set(15, 25);
  currentShadow.scale.set(-1, 1.5);
  currentShadow.rotation = 0.2;
  currentShadow.skew.set(0.1, -0.05);
  const snapshot = (c: Container) => ({
    x: c.position.x,
    y: c.position.y,
    sx: c.scale.x,
    sy: c.scale.y,
    rot: c.rotation,
    kx: c.skew.x,
    ky: c.skew.y,
  });
  const beforeBind = snapshot(currentShadow);
  const rest = new Container();
  const boneOnlyMove: Movement = {
    kind: "movement",
    id: "bone-only",
    name: "BoneOnly",
    target: { kind: "element", id: "hero" },
    length: 1000,
    strength: 1,
    hold: 0,
    easing: "even",
    bones: [
      {
        boneId: "root",
        keys: [
          { at: 0, pose: [0, 0, 0.5, 1, 1] },
          { at: 1, pose: [0, 0, 0.5, 1, 1] },
        ],
      },
    ],
  };
  const moveRight40: Movement = {
    kind: "movement",
    id: "right40",
    name: "Right40",
    target: { kind: "element", id: "hero" },
    length: 1000,
    strength: 1,
    hold: 0,
    easing: "even",
    whole: [
      { at: 0, pose: [40, 0, 0, 1, 1] },
      { at: 1, pose: [40, 0, 0, 1, 1] },
    ],
    bones: [],
  };
  const groupMotion = readMotion({
    schemaVersion: 1,
    rigs: [makeRigFor(vLand)],
    clips: [move, boneOnlyMove, moveRight40],
  });
  const groupPlayer = playMotion(
    {
      layout: scene,
      pictures,
      shownPictures: scenePictures(scene, "landscape"),
      front: () => undefined,
      artwork: (place) =>
        place.kind === "element" && place.id === "hero-shadow"
          ? currentShadow
          : undefined,
      rig: () => ({
        parent: rigParent,
        rest,
        layers: [
          {
            kind: "artwork",
            transform: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
            opacity: 1,
            tint: "#ffffff",
          },
        ],
      }),
    },
    groupMotion,
  );
  const afterBind = snapshot(currentShadow);
  groupPlayer.draw(0);
  const afterRestDraw = snapshot(currentShadow);

  // Bone-only clip does not touch follower
  const bonePlay = groupPlayer.play("BoneOnly", 0, {
    target: { kind: "element", id: "hero" },
  })!;
  groupPlayer.draw(0);
  const afterBoneOnly = snapshot(currentShadow);
  groupPlayer.stop(bonePlay);

  // Move rigGroup DURING clip: 90 deg rotation and 2x scale -> (40, 0) in rig becomes (0, 80) in stage!
  const rightPlay = groupPlayer.play("Right40", 100, {
    target: { kind: "element", id: "hero" },
  })!;
  rigGroup.scale.set(2, 2);
  rigGroup.rotation = Math.PI / 2;
  groupPlayer.draw(100);
  currentShadow.updateLocalTransform();
  const movedDuringGroup = {
    x: currentShadow.position.x,
    y: currentShadow.position.y,
  };
  groupPlayer.stop(rightPlay, 500);
  groupPlayer.draw(620);
  const afterEnd = snapshot(currentShadow);

  groupPlayer.play("Hop", 700, { target: { kind: "element", id: "hero" } });
  groupPlayer.draw(700);
  // Replace container before update()
  const oldShadow = currentShadow;
  currentShadow = shadowGroup.addChild(new Container());
  currentShadow.position.set(5, 8);
  currentShadow.scale.set(-1, 1);
  groupPlayer.update(groupMotion);
  const oldRestored = snapshot(oldShadow);
  groupPlayer.draw(700);
  groupPlayer.destroy();
  const newRestored = snapshot(currentShadow);

  // Glow follower inside a prop
  const glowScene = BuiltScene.parse({
    ...scene,
    looks: undefined,
    hierarchy: {
      roots: ["bg", "prop-hero", "reels"],
      elements: [
        scene.hierarchy.elements[0]!,
        {
          id: "prop-hero",
          name: "Prop",
          kind: "prop",
          assetId: "hero-a",
          variantId: "hero-land",
          children: ["prop-art", "prop-glow"],
        },
        { id: "prop-art", name: "Art", kind: "artwork" },
        {
          id: "prop-glow",
          name: "Glow",
          kind: "glow",
          tint: "#ffffff",
          assetId: "sh-a",
          variantId: "sh-v",
        },
        { id: "reels", name: "Reels", kind: "reels" },
      ],
    },
    layouts: {
      landscape: {
        ...scene.layouts.landscape,
        placements: {
          bg: scene.layouts.landscape.placements.bg!,
          "prop-hero": scene.layouts.landscape.placements.hero!,
          "prop-art": {
            position: { x: 0, y: 0 },
            scaleX: 1,
            scaleY: 1,
            rotation: 0,
            visible: true,
            opacity: 1,
          },
          "prop-glow": {
            position: { x: 3, y: 4 },
            scaleX: 1,
            scaleY: 1,
            rotation: 0,
            visible: true,
            opacity: 1,
          },
          reels: scene.layouts.landscape.placements.reels!,
        },
      },
    },
  });
  const glowStage = new Container();
  const glowParent = glowStage.addChild(new Container());
  const glowBox = glowStage.addChild(new Container());
  glowBox.position.set(10, 20);
  const glowPlayer = playMotion(
    {
      layout: glowScene,
      pictures,
      shownPictures: scenePictures(glowScene, "landscape"),
      front: () => undefined,
      artwork: (place) =>
        place.kind === "element" && place.id === "prop-glow"
          ? glowBox
          : undefined,
      rig: () => ({
        parent: glowParent,
        rest: new Container(),
        layers: [
          {
            kind: "artwork",
            transform: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
            opacity: 1,
            tint: "#ffffff",
          },
        ],
      }),
    },
    readMotion({
      schemaVersion: 1,
      rigs: [
        { ...makeRigFor(vLand), target: { kind: "element", id: "prop-hero" } },
      ],
      clips: [
        {
          ...moveRight40,
          target: { kind: "element", id: "prop-hero" },
        },
      ],
    }),
  );
  glowPlayer.play("Right40", 0, {
    target: { kind: "element", id: "prop-hero" },
  });
  glowPlayer.draw(0);
  const glowMovedX = glowBox.position.x;
  glowPlayer.destroy();

  // Origin + pivot + zero-scale group guard
  const opStage = new Container();
  const opGroup = opStage.addChild(new Container());
  const opRigParent = opGroup.addChild(new Container());
  const opShadow = opStage.addChild(new Container());
  opShadow.position.set(15, 25);
  opShadow.scale.set(-2, 1.5);
  opShadow.rotation = 0.2;
  opShadow.pivot.set(4, 6);
  opShadow.origin.set(10, 5);
  opShadow.updateLocalTransform();
  const opOrigLocal = opShadow.localTransform.clone();
  const opOrigSnapshot = snapshot(opShadow);
  const opPlayer = playMotion(
    {
      layout: scene,
      pictures,
      shownPictures: scenePictures(scene, "landscape"),
      front: () => undefined,
      artwork: (place) =>
        place.kind === "element" && place.id === "hero-shadow"
          ? opShadow
          : undefined,
      rig: () => ({
        parent: opRigParent,
        rest: new Container(),
        layers: [
          {
            kind: "artwork",
            transform: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
            opacity: 1,
            tint: "#ffffff",
          },
        ],
      }),
    },
    groupMotion,
  );
  opPlayer.play("Right40", 0, { target: { kind: "element", id: "hero" } });
  opPlayer.draw(0);
  opShadow.updateLocalTransform();
  const opMovedTx = opShadow.localTransform.tx;
  const opMovedTy = opShadow.localTransform.ty;
  const opExpectedTx = opOrigLocal.tx + 40;
  const opExpectedTy = opOrigLocal.ty;

  // Group scaled to zero -> follower restored, no NaN
  opGroup.scale.set(0, 1);
  opPlayer.draw(0);
  const afterZeroScale = snapshot(opShadow);

  // Restore usable group -> follower moves again
  opGroup.scale.set(1, 1);
  opPlayer.draw(0);
  opShadow.updateLocalTransform();
  const afterRecoverTx = opShadow.localTransform.tx;

  opPlayer.destroy();
  const afterOpDestroy = snapshot(opShadow);

  return {
    landscape: testCombo("landscape"),
    portrait: testCombo("portrait"),
    bonus: testCombo("landscape", "bonus"),
    movedDuringGroup,
    afterBoneOnly,
    beforeBind,
    afterBind,
    afterRestDraw,
    afterEnd,
    oldRestored,
    newRestored,
    glowMovedX,
    opMovedTx,
    opMovedTy,
    opExpectedTx,
    opExpectedTy,
    opOrigSnapshot,
    afterZeroScale,
    afterRecoverTx,
    afterOpDestroy,
  };
}

export function effectPlacesInView() {
  const scene = makeRigFixtureScene();
  scene.layouts.portrait!.placements.reels = {
    position: { x: 15, y: 40 },
    scaleX: 0.8,
    scaleY: 0.8,
    rotation: 0,
    visible: true,
    opacity: 1,
  };
  const origV = scene.variants.find((v) => v.id === "hero-land")!;
  const bigSize = { width: 400, height: 400 };
  scene.variants.push({
    ...origV,
    id: "hero-big-look",
    sourceId: "hero-big-src",
    crop: {
      source: bigSize,
      region: { x: 0, y: 0, ...bigSize },
      output: bigSize,
    },
  });
  scene.looks!.push({
    id: "big-look",
    name: "Big",
    pictures: { hero: "hero-big-look" },
  });
  const sheet = Texture.WHITE;
  const pictures = new Map([["sheet", sheet]]);

  function runEffect(
    place:
      | { kind: "element"; id: string }
      | { kind: "reel"; column: number; row: number },
    view?: { layout?: "landscape" | "portrait"; look?: string },
  ) {
    const front = new Container();
    const player = playMotion(
      {
        layout: scene,
        pictures,
        ...(view ? { view } : {}),
        front: () => front,
        artwork: () => undefined,
        rig: () => undefined,
      },
      readMotion({
        schemaVersion: 1,
        rigs: [],
        clips: [
          {
            kind: "frames",
            id: "f",
            name: "f",
            place,
            sheet: "sheet",
            count: 1,
            columns: 1,
            fps: 1,
            length: 1000,
            repeat: false,
          },
        ],
      }),
    );
    player.play("f", 0);
    player.draw(0);
    const sprite = front.children[0];
    const result =
      sprite instanceof Sprite
        ? { x: sprite.position.x, y: sprite.position.y, sx: sprite.scale.x }
        : undefined;
    player.destroy();
    return result;
  }

  return {
    elemLand: runEffect(
      { kind: "element", id: "hero" },
      { layout: "landscape" },
    ),
    elemPort: runEffect(
      { kind: "element", id: "hero" },
      { layout: "portrait" },
    ),
    cellLand: runEffect(
      { kind: "reel", column: 0, row: 0 },
      { layout: "landscape" },
    ),
    cellPort: runEffect(
      { kind: "reel", column: 0, row: 0 },
      { layout: "portrait" },
    ),
    elemLook: runEffect(
      { kind: "element", id: "hero" },
      { layout: "landscape", look: "big-look" },
    ),
  };
}

export function emptySceneAndMissingSymbol() {
  const emptyScene: BuiltScene = {
    projectId: "judge",
    sceneId: "judge",
    state: "built",
    schemaVersion: 1,
    revisionId: "rev-1",
    hierarchy: { roots: [], elements: [] },
    layouts: {
      landscape: {
        size: { width: 768, height: 768 },
        safeArea: { width: 768, height: 768, x: 0, y: 0 },
        placements: {},
      },
    },
    grid: {
      opening: { width: 768, height: 768, x: 0, y: 0 },
      columns: 1,
      rows: 1,
      symbols: [],
    },
    variants: [],
  };
  const crop = {
    source: { width: 20, height: 20 },
    region: { x: 0, y: 0, width: 20, height: 20 },
    output: { width: 20, height: 20 },
  };
  const v1 = {
    id: "v1",
    assetId: "a",
    sourceId: "s",
    crop,
    pivot: { x: 10, y: 10 },
  };
  const v2 = { ...v1, id: "v2" };
  const pictures = new Map<string, Texture>([
    ["v1", Texture.WHITE],
    ["v2", Texture.WHITE],
  ]);

  function tryTarget(
    target: Rig["target"],
    rigs: Rig[],
    shown?: Map<string, string>,
  ) {
    const move: Movement = {
      kind: "movement",
      id: "m",
      name: "m",
      target,
      length: 1000,
      strength: 1,
      hold: 0,
      easing: "even",
      whole: [
        { at: 0, pose: [10, 0, 0, 1, 1] },
        { at: 1, pose: [10, 0, 0, 1, 1] },
      ],
      bones: [],
    };
    const rest = new Container();
    const parent = new Container();
    let bound: string | undefined;
    const player = playMotion(
      {
        layout: emptyScene,
        pictures,
        ...(shown ? { shownPictures: shown } : {}),
        front: () => undefined,
        artwork: () => undefined,
        rig: (rig) => {
          bound = rig.variant.id;
          return {
            parent,
            rest,
            layers: [
              {
                kind: "artwork",
                transform: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
                opacity: 1,
                tint: "#ffffff",
              },
            ],
          };
        },
      },
      readMotion({ schemaVersion: 1, rigs, clips: [move] }),
    );
    player.play("m", 0, {
      target,
      ...(target.kind === "symbol" ? { position: { column: 0, row: 0 } } : {}),
    });
    player.draw(0);
    const restVisible = rest.renderable;
    player.destroy();
    return { bound, restVisible };
  }

  const elemSingle = tryTarget({ kind: "element", id: "hero" }, [
    makeRigFor(v1),
  ]);
  const symSingle = tryTarget({ kind: "symbol", id: "sym.1" }, [
    { ...makeRigFor(v1), target: { kind: "symbol", id: "sym.1" } },
  ]);
  const symTwoNoMap = tryTarget({ kind: "symbol", id: "sym.1" }, [
    { ...makeRigFor(v1), target: { kind: "symbol", id: "sym.1" } },
    { ...makeRigFor(v2), target: { kind: "symbol", id: "sym.1" } },
  ]);
  const symMissingInMap = tryTarget(
    { kind: "symbol", id: "sym.1" },
    [{ ...makeRigFor(v1), target: { kind: "symbol", id: "sym.1" } }],
    new Map(),
  );
  const elemDuplicateForSamePicture = tryTarget(
    { kind: "element", id: "hero" },
    [makeRigFor(v1), makeRigFor(v1)],
    new Map([["element:hero", "v1"]]),
  );

  // momentAt vs player parity for element with position and sequence with two subjects
  const elemTarget = { kind: "element", id: "hero" } as const;
  const symTarget = { kind: "symbol", id: "sym.1" } as const;
  const moveE: Movement = {
    kind: "movement",
    id: "me",
    name: "me",
    target: elemTarget,
    length: 1000,
    strength: 1,
    hold: 0,
    easing: "even",
    whole: [
      { at: 0, pose: [15, -5, 0, 1, 1] },
      { at: 1, pose: [15, -5, 0, 1, 1] },
    ],
    bones: [],
  };
  const moveS: Movement = { ...moveE, id: "ms", name: "ms", target: symTarget };
  const seq: Sequence = {
    kind: "sequence",
    id: "seq",
    name: "seq",
    length: 1000,
    markers: [],
    blocks: [
      { id: "b1", clipId: "me", start: 0, length: 1000 },
      {
        id: "b2",
        clipId: "ms",
        start: 0,
        length: 1000,
        place: { kind: "reel", column: 0, row: 0 },
      },
    ],
  };
  const parityMotion = readMotion({
    schemaVersion: 1,
    rigs: [makeRigFor(v1), { ...makeRigFor(v1), target: symTarget }],
    clips: [moveE, moveS, seq],
  });
  const shownMap = new Map([
    [targetKey(elemTarget), "v1"],
    [targetKey(symTarget), "v1"],
  ]);
  const expectedMoment = momentAt(parityMotion, seq, 500, {
    pictures: shownMap,
  });
  const expectedElemX =
    expectedMoment.kind === "sequence" &&
    expectedMoment.blocks[0]?.moment.kind === "movement"
      ? expectedMoment.blocks[0].moment.parts[0]?.points[0]?.[0]
      : undefined;
  const expectedSymX =
    expectedMoment.kind === "sequence" &&
    expectedMoment.blocks[1]?.moment.kind === "movement"
      ? expectedMoment.blocks[1].moment.parts[0]?.points[0]?.[0]
      : undefined;

  const pMap = new Map<string, Container>();
  const parityPlayer = playMotion(
    {
      layout: emptyScene,
      pictures,
      shownPictures: shownMap,
      front: () => undefined,
      artwork: () => undefined,
      rig: (rig) => {
        const parent = new Container();
        pMap.set(targetKey(rig.target), parent);
        return {
          parent,
          rest: new Container(),
          layers: [
            {
              kind: "artwork",
              transform: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
              opacity: 1,
              tint: "#ffffff",
            },
          ],
        };
      },
    },
    parityMotion,
  );
  parityPlayer.play("seq", 0);
  parityPlayer.draw(500);
  const meshX = (c: Container | undefined) => {
    const m = c?.children[0]?.children[0]?.children[0];
    return m instanceof Mesh && m.geometry instanceof MeshGeometry
      ? m.geometry.positions[0]
      : undefined;
  };
  const actualElemX = meshX(pMap.get(targetKey(elemTarget)));
  const actualSymX = meshX(pMap.get(targetKey(symTarget)));
  parityPlayer.destroy();

  return {
    elemSingle,
    symSingle,
    symTwoNoMap,
    symMissingInMap,
    elemDuplicateForSamePicture,
    parityMatch:
      actualElemX !== undefined &&
      actualElemX === expectedElemX &&
      actualSymX === expectedSymX,
  };
}

export function rotatedZeroScaleGroups() {
  const scene = makeRigFixtureScene();
  const vLand = scene.variants.find((v) => v.id === "hero-land")!;
  const pictures = new Map([[vLand.id, Texture.WHITE]]);
  const shown = scenePictures(scene, "landscape");
  const motion = readMotion({
    schemaVersion: 1,
    rigs: [{ ...makeRigFor(vLand), target: { kind: "element", id: "hero" } }],
    clips: [
      {
        kind: "movement",
        id: "right40",
        name: "Right40",
        target: { kind: "element", id: "hero" },
        length: 1000,
        strength: 1,
        hold: 0,
        easing: "even",
        whole: [
          { at: 0, pose: [40, 0, 0, 1, 1] },
          { at: 1, pose: [40, 0, 0, 1, 1] },
        ],
        bones: [],
      },
    ],
  });

  // Caster's side: outer group rotated 0.4, child rotated 0.6, outer scale (0, 1)
  const cStage = new Container();
  const cOuter = cStage.addChild(new Container());
  cOuter.rotation = 0.4;
  const cChild = cOuter.addChild(new Container());
  cChild.rotation = 0.6;
  const cShadow = cStage.addChild(new Container());
  cShadow.position.set(15, 25);
  const cPlayer = playMotion(
    {
      layout: scene,
      pictures,
      shownPictures: shown,
      front: () => undefined,
      artwork: (place) =>
        place.kind === "element" && place.id === "hero-shadow"
          ? cShadow
          : undefined,
      rig: () => ({
        parent: cChild,
        rest: new Container(),
        layers: [
          {
            kind: "artwork",
            transform: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
            opacity: 1,
            tint: "#ffffff",
          },
        ],
      }),
    },
    motion,
  );
  cPlayer.play("Right40", 0, { target: { kind: "element", id: "hero" } });
  cPlayer.draw(0);
  cOuter.scale.set(0, 1);
  cPlayer.draw(0);
  const casterZero = { x: cShadow.position.x, y: cShadow.position.y };
  cOuter.scale.set(1, 1);
  cPlayer.draw(0);
  const casterRecovered = { x: cShadow.position.x, y: cShadow.position.y };
  cOuter.scale.set(0.001, 1);
  cPlayer.draw(0);
  const casterSmallScale = { x: cShadow.position.x, y: cShadow.position.y };
  cPlayer.destroy();

  // Follower's side: outer group rotated 0.4, child rotated 0.6, outer scale (0, 1)
  const fStage = new Container();
  const fRigParent = fStage.addChild(new Container());
  const fOuter = fStage.addChild(new Container());
  fOuter.rotation = 0.4;
  const fChild = fOuter.addChild(new Container());
  fChild.rotation = 0.6;
  const fShadow = fChild.addChild(new Container());
  fShadow.position.set(15, 25);
  const fPlayer = playMotion(
    {
      layout: scene,
      pictures,
      shownPictures: shown,
      front: () => undefined,
      artwork: (place) =>
        place.kind === "element" && place.id === "hero-shadow"
          ? fShadow
          : undefined,
      rig: () => ({
        parent: fRigParent,
        rest: new Container(),
        layers: [
          {
            kind: "artwork",
            transform: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
            opacity: 1,
            tint: "#ffffff",
          },
        ],
      }),
    },
    motion,
  );
  fPlayer.play("Right40", 0, { target: { kind: "element", id: "hero" } });
  fPlayer.draw(0);
  fOuter.scale.set(0, 1);
  fPlayer.draw(0);
  const followerZero = { x: fShadow.position.x, y: fShadow.position.y };
  fOuter.scale.set(1, 1);
  fPlayer.draw(0);
  const followerRecovered = { x: fShadow.position.x, y: fShadow.position.y };
  fOuter.scale.set(0.001, 1);
  fPlayer.draw(0);
  const followerSmallScale = { x: fShadow.position.x, y: fShadow.position.y };
  fPlayer.destroy();

  return {
    casterZero,
    casterRecovered,
    casterSmallScale,
    followerZero,
    followerRecovered,
    followerSmallScale,
  };
}

export function updateSubjectBones() {
  const scene = makeRigFixtureScene();
  const vLand = scene.variants.find((v) => v.id === "hero-land")!;
  const vPort = scene.variants.find((v) => v.id === "hero-port")!;
  const pictures = new Map([
    [vLand.id, Texture.WHITE],
    [vPort.id, Texture.WHITE],
  ]);
  const rigLand = {
    ...makeRigFor(vLand),
    target: { kind: "element" as const, id: "hero" },
  };
  const rigPortBase = {
    ...makeRigFor(vPort),
    target: { kind: "element" as const, id: "hero" },
  };
  const rigPortWithExtra = {
    ...rigPortBase,
    bones: [
      ...rigPortBase.bones,
      {
        id: "extra",
        name: "Extra",
        joint: { x: 10, y: 10 },
      },
    ],
  };
  const clip = {
    kind: "movement" as const,
    id: "move-extra",
    name: "MoveExtra",
    target: { kind: "element" as const, id: "hero" },
    length: 1000,
    strength: 1,
    hold: 0,
    easing: "even" as const,
    whole: [
      {
        at: 0,
        pose: [40, 0, 0, 1, 1] as [number, number, number, number, number],
      },
      {
        at: 1,
        pose: [40, 0, 0, 1, 1] as [number, number, number, number, number],
      },
    ],
    bones: [
      {
        boneId: "extra",
        keys: [
          {
            at: 0,
            pose: [0, 0, 0.5, 1, 1] as [number, number, number, number, number],
          },
          {
            at: 1,
            pose: [0, 0, 0.5, 1, 1] as [number, number, number, number, number],
          },
        ],
      },
    ],
  };
  const docWithoutExtra = readMotion({
    schemaVersion: 1,
    rigs: [rigLand, rigPortBase],
    clips: [clip],
  });
  const docWithExtra = readMotion({
    schemaVersion: 1,
    rigs: [rigLand, rigPortWithExtra],
    clips: [clip],
  });

  const parent = new Container();
  const rest = new Container();
  const player = playMotion(
    {
      layout: scene,
      pictures,
      shownPictures: scenePictures(scene, "landscape"),
      front: () => undefined,
      artwork: () => undefined,
      rig: () => ({
        parent,
        rest,
        layers: [
          {
            kind: "artwork",
            transform: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
            opacity: 1,
            tint: "#ffffff",
          },
        ],
      }),
    },
    docWithoutExtra,
  );
  const meshX = () => {
    const m = parent.children[0]?.children[0]?.children[0];
    return m instanceof Mesh && m.geometry instanceof MeshGeometry
      ? m.geometry.positions[0]
      : undefined;
  };
  player.play("MoveExtra", 0, { target: { kind: "element", id: "hero" } });
  player.draw(0);
  const firstX = meshX();

  player.update(docWithExtra);
  player.play("MoveExtra", 0, { target: { kind: "element", id: "hero" } });
  player.draw(0);
  const afterGainX = meshX();

  player.update(docWithoutExtra);
  player.play("MoveExtra", 0, { target: { kind: "element", id: "hero" } });
  player.draw(0);
  const afterLossX = meshX();

  player.destroy();
  return { firstX, afterGainX, afterLossX };
}

export function stanceShadowAndGlow() {
  const base = makeRigFixtureScene();
  const crop = base.variants[0]!.crop;
  const scene = BuiltScene.parse({
    ...base,
    variants: [
      ...base.variants,
      {
        id: "gl-v",
        assetId: "gl-a",
        sourceId: "gl-s",
        crop,
        pivot: { x: 50, y: 90 },
      },
    ],
    hierarchy: {
      roots: [...base.hierarchy.roots, "hero-glow"],
      elements: [
        ...base.hierarchy.elements,
        {
          id: "hero-glow",
          name: "Hero Glow",
          kind: "glow",
          tint: "#ffffff",
          assetId: "gl-a",
          variantId: "gl-v",
          castBy: "hero",
        },
      ],
    },
    layouts: {
      ...base.layouts,
      landscape: {
        ...base.layouts.landscape,
        placements: {
          ...base.layouts.landscape.placements,
          "hero-glow": {
            position: { x: -4, y: -6 },
            scaleX: 1,
            scaleY: 1,
            rotation: 0,
            visible: true,
            opacity: 0.8,
          },
        },
      },
      ...(base.layouts.portrait && {
        portrait: {
          ...base.layouts.portrait,
          placements: {
            ...base.layouts.portrait.placements,
            "hero-glow": {
              position: { x: -4, y: -6 },
              scaleX: 1,
              scaleY: 1,
              rotation: 0,
              visible: true,
              opacity: 0.8,
            },
          },
        },
      }),
    },
  });
  const rig: Rig = {
    target: { kind: "element", id: "hero" },
    variant: scene.variants.find((v) => v.id === "hero-land")!,
    bones: [
      { id: "body", name: "Body", joint: { x: 80, y: 160 } },
      { id: "arm", name: "Arm", parentId: "body", joint: { x: 60, y: 80 } },
    ],
    stance: {
      size: { width: 160, height: 160 },
      offset: { x: -10, y: 5 },
      scale: 0.5,
      turns: { arm: -1.1 },
    },
    parts: [
      {
        id: "body",
        pictureId: "hero-land",
        region: { x: 0, y: 0, width: 160, height: 160 },
        mesh: {
          vertices: [
            [20, 20, [["body", 1]]],
            [140, 20, [["body", 1]]],
            [20, 140, [["body", 1]]],
          ],
          indices: [0, 1, 2],
        },
      },
    ],
  };
  const hop: Movement = {
    kind: "movement",
    id: "hop",
    name: "Hop",
    target: { kind: "element", id: "hero" },
    length: 1000,
    strength: 1,
    hold: 0,
    easing: "even",
    whole: [
      { at: 0, pose: [18, -12, 0, 1, 1] },
      { at: 1, pose: [18, -12, 0, 1, 1] },
    ],
    bones: [],
  };
  const motion = readMotion({ schemaVersion: 1, rigs: [rig], clips: [hop] });
  const stage = new Container();
  const shadowBox = stage.addChild(new Container());
  shadowBox.position.set(10, 12);
  const glowBox = stage.addChild(new Container());
  glowBox.position.set(-4, -6);
  const rest = new Container();
  const parent = stage.addChild(new Container());
  const snap = (c: Container) => ({
    x: c.position.x,
    y: c.position.y,
    sx: c.scale.x,
    sy: c.scale.y,
    rot: c.rotation,
  });
  const initShadow = snap(shadowBox);
  const initGlow = snap(glowBox);
  const player = playMotion(
    {
      layout: scene,
      pictures: new Map([["hero-land", Texture.WHITE]]),
      shownPictures: scenePictures(scene, "landscape"),
      front: () => undefined,
      artwork: (place) =>
        place.kind === "element" && place.id === "hero-shadow"
          ? shadowBox
          : place.kind === "element" && place.id === "hero-glow"
            ? glowBox
            : undefined,
      rig: () => ({
        parent,
        rest,
        layers: [
          {
            kind: "artwork",
            transform: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
            opacity: 1,
            tint: "#ffffff",
          },
        ],
      }),
    },
    motion,
  );
  const atBindShadow = snap(shadowBox);
  const atBindGlow = snap(glowBox);
  player.draw(0);
  const atRestShadow = snap(shadowBox);
  const atRestGlow = snap(glowBox);
  player.play("Hop", 100, { target: { kind: "element", id: "hero" } });
  player.draw(500);
  const atMoveShadow = snap(shadowBox);
  const atMoveGlow = snap(glowBox);
  player.draw(1300);
  const atEndShadow = snap(shadowBox);
  const atEndGlow = snap(glowBox);
  player.destroy();
  return {
    initShadow,
    initGlow,
    atBindShadow,
    atBindGlow,
    atRestShadow,
    atRestGlow,
    atMoveShadow,
    atMoveGlow,
    atEndShadow,
    atEndGlow,
  };
}

export async function particleShapePixels(shape: string, restore = false) {
  const scene = makeRigFixtureScene();
  const app = new Application();
  await app.init({
    width: 200,
    height: 200,
    backgroundColor: 0x101010,
    preference: "webgl",
    autoStart: false,
    preserveDrawingBuffer: true,
  });
  const brightHalf = new Graphics().rect(100, 0, 100, 200).fill(0xb0b0b0);
  app.stage.addChild(brightHalf);
  const front = app.stage.addChild(new Container());
  let player: ReturnType<typeof playMotion> | undefined;
  try {
    const motion = readMotion({
      schemaVersion: 1,
      rigs: [],
      clips: [
        {
          kind: "effect",
          id: "particle",
          name: "particle",
          place: { kind: "screen" },
          length: 1000,
          recipe: {
            kind: "particles",
            emission: { kind: "burst", count: 1 },
            life: [1000, 1000],
            speed: [0, 0],
            angle: [0, 0],
            drag: 0,
            gravity: 0,
            spin: [0, 0],
            size: [[0, 128]],
            opacity: [[0, 0.5]],
            color: [[0, 0x806040]],
            sprite: { kind: "shape", shape },
          },
        },
      ],
    });
    player = playMotion(
      {
        layout: scene,
        pictures: new Map(),
        shownPictures: new Map(),
        front: () => front,
        artwork: () => undefined,
        rig: () => undefined,
      },
      motion,
    );
    player.play("particle", 0);
    player.draw(250);
    const gl = app.canvas.getContext("webgl2");
    if (!gl) throw new Error("Expected WebGL2");
    const sample = () => {
      app.render();
      const pixel = (x: number, y: number) => {
        const rgba = new Uint8Array(4);
        gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
        return Array.from(rgba);
      };
      return {
        centerDark: pixel(99, 100),
        centerBright: pixel(100, 100),
        shoulder: pixel(119, 100),
        rim: pixel(153, 100),
        outside: pixel(165, 100),
      };
    };
    const pixels = sample();
    if (!restore) return { pixels };
    const lose = gl.getExtension("WEBGL_lose_context");
    if (!lose) throw new Error("Expected WEBGL_lose_context");
    await new Promise<void>((resolve) => {
      app.canvas.addEventListener(
        "webglcontextlost",
        (event) => {
          event.preventDefault();
          resolve();
        },
        { once: true },
      );
      lose.loseContext();
    });
    await new Promise(requestAnimationFrame);
    await new Promise<void>((resolve) => {
      app.canvas.addEventListener("webglcontextrestored", () => resolve(), {
        once: true,
      });
      lose.restoreContext();
    });
    return { pixels, restored: sample() };
  } finally {
    player?.destroy();
    app.destroy({ removeView: true }, { children: true });
  }
}

export async function sharedShapePictures() {
  const scene = makeRigFixtureScene();
  const appA = new Application();
  const appB = new Application();
  await appA.init({ width: 120, height: 120, backgroundAlpha: 0 });
  await appB.init({ width: 120, height: 120, backgroundAlpha: 0 });

  const shapes = ["circle", "star", "coin", "light"] as const;
  const makeMotion = () =>
    readMotion({
      schemaVersion: 1,
      rigs: [],
      clips: shapes.map((shape) => ({
        kind: "effect" as const,
        id: `fx-${shape}`,
        name: shape,
        place: { kind: "screen" as const },
        length: 1000,
        recipe: {
          kind: "particles" as const,
          emission: { kind: "burst" as const, count: 6 },
          life: [600, 600] as [number, number],
          speed: [10, 20] as [number, number],
          angle: [0, 6.28] as [number, number],
          drag: 0,
          gravity: 0,
          spin: [0, 0] as [number, number],
          spread: [20, 20] as [number, number],
          size: [
            [0, 24],
            [1, 24],
          ] as [number, number][],
          opacity: [
            [0, 1],
            [1, 1],
          ] as [number, number][],
          color: [[0, 0xffc53a]] as [number, number][],
          sprite: { kind: "shape" as const, shape },
        },
      })),
    });

  const makeBindings = (root: Container): MotionScene => ({
    layout: scene,
    pictures: new Map(),
    shownPictures: scenePictures(scene, "landscape"),
    front: () => root,
    artwork: () => undefined,
    rig: () => undefined,
  });

  const collectShapeTextures = (root: Container): Texture[] => {
    const found: Texture[] = [];
    const walk = (node: Container) => {
      if (
        node instanceof Sprite &&
        node.visible &&
        node.texture !== Texture.EMPTY
      ) {
        found.push(node.texture);
      }
      for (const child of node.children) {
        if (child instanceof Container) walk(child);
      }
    };
    walk(root);
    return found;
  };

  const countOpaquePixels = (app: Application): number => {
    app.render();
    const out = document.createElement("canvas");
    out.width = app.canvas.width;
    out.height = app.canvas.height;
    const ctx = out.getContext("2d")!;
    ctx.drawImage(app.canvas, 0, 0);
    const data = ctx.getImageData(0, 0, out.width, out.height).data;
    let count = 0;
    for (let i = 3; i < data.length; i += 4) {
      if ((data[i] ?? 0) > 10) count += 1;
    }
    return count;
  };

  const results: Record<
    string,
    {
      sharedSimultaneous: boolean;
      intactAfterFirstDestroy: boolean;
      secondStillDraws: boolean;
      sharedSequential: boolean;
    }
  > = {};

  for (const shape of shapes) {
    const rootA = appA.stage.addChild(new Container());
    const rootB = appB.stage.addChild(new Container());
    const playerA = playMotion(makeBindings(rootA), makeMotion());
    const playerB = playMotion(makeBindings(rootB), makeMotion());

    playerA.play(shape, 0);
    playerB.play(shape, 0);
    playerA.draw(200);
    playerB.draw(200);

    const texA = collectShapeTextures(rootA)[0];
    const texB = collectShapeTextures(rootB)[0];
    const sharedSimultaneous = Boolean(
      texA && texB && texA === texB && !texA.destroyed,
    );

    // Destroy player A while player B keeps drawing
    playerA.destroy();
    rootA.destroy({ children: true });
    playerB.draw(350);
    const intactAfterFirstDestroy = Boolean(texB && !texB.destroyed);
    const secondStillDraws = countOpaquePixels(appB) > 20;

    // Sequential third player after A is destroyed must still share the exact same texture
    const rootC = appA.stage.addChild(new Container());
    const playerC = playMotion(makeBindings(rootC), makeMotion());
    playerC.play(shape, 0);
    playerC.draw(200);
    const texC = collectShapeTextures(rootC)[0];
    const sharedSequential = Boolean(
      texB && texC && texC === texB && !texC.destroyed,
    );

    playerB.destroy();
    playerC.destroy();
    rootB.destroy({ children: true });
    rootC.destroy({ children: true });

    results[shape] = {
      sharedSimultaneous,
      intactAfterFirstDestroy,
      secondStillDraws,
      sharedSequential,
    };
  }

  appA.destroy();
  appB.destroy();
  return results;
}

export function edgeParticlesInLayouts() {
  const base = makeRigFixtureScene();
  const scene = BuiltScene.parse({
    ...base,
    layouts: {
      landscape: {
        ...base.layouts.landscape,
        size: { width: 300, height: 160 },
        safeArea: { x: 0, y: 0, width: 300, height: 160 },
      },
      portrait: {
        ...(base.layouts.portrait ?? base.layouts.landscape),
        size: { width: 160, height: 300 },
        safeArea: { x: 0, y: 0, width: 160, height: 300 },
      },
    },
  });
  const makeClip = (id: string, edge: "top" | "bottom") => ({
    kind: "effect" as const,
    id,
    name: id,
    place: { kind: "screen" as const },
    length: 1000,
    recipe: {
      kind: "particles" as const,
      emission: { kind: "burst" as const, count: 24, duration: 0 },
      life: [1000, 1000] as [number, number],
      speed: [0, 0] as [number, number],
      angle: [0, 0] as [number, number],
      drag: 0,
      gravity: 0,
      spin: [0, 0] as [number, number],
      edge,
      size: [[0, 12]] as [number, number][],
      opacity: [[0, 1]] as [number, number][],
      color: [[0, 0xffffff]] as [number, number][],
      sprite: { kind: "shape" as const, shape: "circle" as const },
    },
  });
  const motion = readMotion({
    schemaVersion: 1,
    rigs: [],
    clips: [makeClip("top", "top"), makeClip("bottom", "bottom")],
  });
  const measure = (
    layout: "landscape" | "portrait",
    name: "top" | "bottom",
  ) => {
    const root = new Container();
    const player = playMotion(
      {
        layout: scene,
        pictures: new Map(),
        view: { layout },
        front: () => root,
        artwork: () => undefined,
        rig: () => undefined,
      },
      motion,
    );
    player.play(name, 0, { seed: 42 });
    player.draw(100);
    const view = root.children[0]!;
    const xs: number[] = [];
    const ys: number[] = [];
    for (const child of view.children) {
      if (child.visible) {
        xs.push(view.x + child.x);
        ys.push(view.y + child.y);
      }
    }
    player.destroy();
    root.destroy({ children: true });
    return {
      count: xs.length,
      minX: Math.min(...xs),
      maxX: Math.max(...xs),
      minY: Math.min(...ys),
      maxY: Math.max(...ys),
    };
  };
  return {
    landscapeTop: measure("landscape", "top"),
    landscapeBottom: measure("landscape", "bottom"),
    portraitTop: measure("portrait", "top"),
    portraitBottom: measure("portrait", "bottom"),
  };
}
