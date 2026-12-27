import { Container, Sprite } from "pixi.js";
import { moments, openBigWin } from "../demo/big-win.js";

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
  const restored = win.rest.renderable;
  player.destroy();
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
  const player = win.player();
  const gl = win.app.canvas.getContext("webgl2")!;
  const { width, height } = win.app.canvas;
  const take = () => {
    win.app.render();
    const pixels = new Uint8Array(width * height * 4);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    return pixels;
  };
  const place = win.bindings.place({ kind: "element", id: "kite" })!;
  const { artwork } = place;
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
