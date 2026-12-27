import {
  CanvasSource,
  Container,
  Matrix,
  Mesh,
  MeshGeometry,
  Sprite,
  Texture,
} from "pixi.js";
import { moments, openBigWin } from "../demo/big-win.js";
import { previewProof, stageProof } from "../demo/examples.js";
import type { Movement, Pose } from "@slotbench/motion";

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
  let texturesCreated = 0;
  let framebuffersCreated = 0;
  const createBuffer = gl.createBuffer.bind(gl);
  const deleteBuffer = gl.deleteBuffer.bind(gl);
  const createArray = gl.createVertexArray.bind(gl);
  const deleteArray = gl.deleteVertexArray.bind(gl);
  const createTexture = gl.createTexture.bind(gl);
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
    texturesCreated++;
    return createTexture();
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
  const warm = [
    buffers.size,
    arrays.size,
    texturesCreated,
    framebuffersCreated,
  ];
  for (let index = 0; index < 40; index++) round();
  const after = [
    buffers.size,
    arrays.size,
    texturesCreated,
    framebuffersCreated,
  ];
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
