import { Application, CanvasSource, Container, Sprite, Texture } from "pixi.js";
import type {
  LiveEffect,
  MotionDocument,
  Movement,
  Pose,
  Rig,
} from "@slotbench/motion";
import { playMotion, type MotionScene } from "@slotbench/motion/pixi";
import type { BuiltScene } from "@slotbench/scene";
import { demoScene } from "../demo/fixture.js";

const baseScene = (): BuiltScene => structuredClone(demoScene(true));

async function makeApp(width = 320, height = 240) {
  const app = new Application();
  await app.init({
    width,
    height,
    backgroundColor: 0x000000,
    antialias: false,
    preference: "webgl",
  });
  return app;
}

function readPixel(
  gl: WebGL2RenderingContext,
  height: number,
  x: number,
  y: number,
): [number, number, number, number] {
  const out = new Uint8Array(4);
  gl.readPixels(x, height - 1 - y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, out);
  return [out[0]!, out[1]!, out[2]!, out[3]!];
}

function makeShapeTexture(
  size: number,
  draw: (ctx: CanvasRenderingContext2D) => void,
) {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const ctx = c.getContext("2d")!;
  draw(ctx);
  return new Texture({ source: new CanvasSource({ resource: c }) });
}

export async function redShapeAndEdgeCases() {
  const app = await makeApp(240, 240);
  const gl = app.canvas.getContext("webgl2")!;
  const tex = makeShapeTexture(128, (ctx) => {
    ctx.fillStyle = "#ff0000";
    ctx.beginPath();
    ctx.arc(64, 64, 24, 0, Math.PI * 2);
    ctx.fill();
  });
  const art = app.stage.addChild(new Sprite(tex));
  art.position.set(56, 56); // center at (120, 120), radius 24 -> edge at x=144

  const layout = baseScene();
  const motion: MotionDocument = {
    schemaVersion: 1,
    rigs: [],
    clips: [
      {
        kind: "effect",
        id: "g1",
        name: "Glow",
        place: { kind: "element", id: "kite" },
        length: 1000,
        recipe: { kind: "glow", color: 0xffb52e, opacity: 0.55, radius: 24 },
      },
    ],
  };
  const scene: MotionScene = {
    layout,
    pictures: new Map([["art", tex]]),
    front: () => app.stage,
    artwork: () => art,
    rig: () => undefined,
  };
  const player = playMotion(scene, motion);
  player.play("Glow", 0);
  player.draw(100);
  app.render();

  const inside = readPixel(gl, 240, 120, 120);
  let maxInteriorDiff = 0;
  for (let y = 120 - 21; y <= 120 + 21; y++) {
    for (let x = 120 - 21; x <= 120 + 21; x++) {
      if ((x - 120) ** 2 + (y - 120) ** 2 > 21 * 21) continue;
      const p = readPixel(gl, 240, x, y);
      maxInteriorDiff = Math.max(
        maxInteriorDiff,
        Math.abs(p[0] - 255),
        Math.abs(p[1]),
        Math.abs(p[2]),
      );
    }
  }
  const outwardR: number[] = [];
  for (let d = 1; d <= 30; d++) {
    outwardR.push(readPixel(gl, 240, 120 + 24 + d, 120)[0]);
  }
  const hasFilter = (art.filters?.length ?? 0) > 0;

  // Check glow texture size (about 128 px on longer side)
  const glowChild = app.stage.children.find((c) => c !== art);
  const glowTexSize =
    glowChild instanceof Sprite
      ? [glowChild.texture.width, glowChild.texture.height]
      : undefined;

  player.destroy();
  tex.destroy(true);
  app.destroy(true);

  return { inside, maxInteriorDiff, outwardR, hasFilter, glowTexSize };
}

export async function halfTransparentPicture() {
  const app = await makeApp(240, 240);
  const gl = app.canvas.getContext("webgl2")!;
  const tex = makeShapeTexture(128, (ctx) => {
    ctx.fillStyle = "rgba(255, 0, 0, 1)";
    ctx.fillRect(32, 32, 32, 64);
    ctx.fillStyle = "rgba(0, 60, 180, 0.5)";
    ctx.fillRect(64, 32, 32, 64);
  });
  const art = app.stage.addChild(new Sprite(tex));
  art.position.set(56, 56);
  const motion: MotionDocument = {
    schemaVersion: 1,
    rigs: [],
    clips: [
      {
        kind: "effect",
        id: "g",
        name: "Glow",
        place: { kind: "element", id: "kite" },
        length: 1000,
        recipe: { kind: "glow", color: 0xffb52e, opacity: 0.85, radius: 20 },
      },
    ],
  };
  const scene: MotionScene = {
    layout: baseScene(),
    pictures: new Map([["art", tex]]),
    front: () => app.stage,
    artwork: () => art,
    rig: () => undefined,
  };
  const player = playMotion(scene, motion);
  app.render();
  const before = new Uint8Array(240 * 240 * 4);
  gl.readPixels(0, 0, 240, 240, gl.RGBA, gl.UNSIGNED_BYTE, before);

  player.play("Glow", 0);
  player.draw(100);
  app.render();
  const after = new Uint8Array(240 * 240 * 4);
  gl.readPixels(0, 0, 240, 240, gl.RGBA, gl.UNSIGNED_BYTE, after);

  const pxAt = (buf: Uint8Array, x: number, y: number) => {
    const i = ((240 - 1 - y) * 240 + x) * 4;
    return [buf[i]!, buf[i + 1]!, buf[i + 2]!] as const;
  };
  let maxOpaqueDiff = 0;
  for (let y = 56 + 35; y <= 56 + 93; y++) {
    for (let x = 56 + 35; x <= 56 + 61; x++) {
      const b = pxAt(before, x, y);
      const a = pxAt(after, x, y);
      maxOpaqueDiff = Math.max(
        maxOpaqueDiff,
        Math.abs(a[0] - b[0]),
        Math.abs(a[1] - b[1]),
        Math.abs(a[2] - b[2]),
      );
    }
  }
  let anyDarker = false;
  let maxBrightened = 0;
  for (let y = 56 + 35; y <= 56 + 93; y++) {
    for (let x = 56 + 67; x <= 56 + 93; x++) {
      const b = pxAt(before, x, y);
      const a = pxAt(after, x, y);
      if (a[0] < b[0] - 1 || a[1] < b[1] - 1 || a[2] < b[2] - 1) {
        anyDarker = true;
      }
      maxBrightened = Math.max(maxBrightened, a[0] - b[0], a[1] - b[1]);
    }
  }
  player.destroy();
  tex.destroy(true);
  app.destroy(true);
  return { maxOpaqueDiff, anyDarker, maxBrightened };
}

export async function addBlendArtwork() {
  const app = await makeApp(200, 200);
  const gl = app.canvas.getContext("webgl2")!;
  const tex = makeShapeTexture(64, (ctx) => {
    ctx.fillStyle = "#ff0000";
    ctx.fillRect(16, 16, 32, 32);
  });
  const art = app.stage.addChild(new Sprite(tex));
  art.blendMode = "add";
  art.position.set(68, 68);
  const motion: MotionDocument = {
    schemaVersion: 1,
    rigs: [],
    clips: [
      {
        kind: "effect",
        id: "g",
        name: "Glow",
        place: { kind: "element", id: "kite" },
        length: 1000,
        recipe: { kind: "glow", color: 0xffb52e, opacity: 0.8, radius: 16 },
      },
    ],
  };
  const scene: MotionScene = {
    layout: baseScene(),
    pictures: new Map([["art", tex]]),
    front: () => app.stage,
    artwork: () => art,
    rig: () => undefined,
  };
  const player = playMotion(scene, motion);
  player.play("Glow", 0);
  player.draw(100);
  app.render();
  const outside = readPixel(gl, 200, 68 + 12, 100)[0];
  player.destroy();
  tex.destroy(true);
  app.destroy(true);
  return { outside };
}

export async function holeAndEdgeTextures() {
  const app = await makeApp(240, 240);
  const gl = app.canvas.getContext("webgl2")!;
  // Ring with hole at center (64,64), outer r=32, inner r=14
  const ringTex = makeShapeTexture(128, (ctx) => {
    ctx.fillStyle = "#ff0000";
    ctx.beginPath();
    ctx.arc(64, 64, 32, 0, Math.PI * 2);
    ctx.arc(64, 64, 14, 0, Math.PI * 2, true);
    ctx.fill();
  });
  // Solid 64x64 touching all edges of its file
  const fullTex = makeShapeTexture(64, (ctx) => {
    ctx.fillStyle = "#ff0000";
    ctx.fillRect(0, 0, 64, 64);
  });

  const ring = app.stage.addChild(new Sprite(ringTex));
  ring.position.set(10, 56); // center (74, 120)
  const full = app.stage.addChild(new Sprite(fullTex));
  full.position.set(150, 88); // [150..214, 88..152]

  const motion: MotionDocument = {
    schemaVersion: 1,
    rigs: [],
    clips: [
      {
        kind: "effect",
        id: "g-ring",
        name: "GlowRing",
        place: { kind: "element", id: "kite" },
        length: 1000,
        recipe: { kind: "glow", color: 0xffb52e, opacity: 0.7, radius: 18 },
      },
      {
        kind: "effect",
        id: "g-full",
        name: "GlowFull",
        place: { kind: "element", id: "background" },
        length: 1000,
        recipe: { kind: "glow", color: 0xffb52e, opacity: 0.7, radius: 18 },
      },
    ],
  };
  const scene: MotionScene = {
    layout: baseScene(),
    pictures: new Map([
      ["ring", ringTex],
      ["full", fullTex],
    ]),
    front: () => app.stage,
    artwork: (p) =>
      p.kind === "element" ? (p.id === "kite" ? ring : full) : undefined,
    rig: () => undefined,
  };
  const player = playMotion(scene, motion);
  player.play("GlowRing", 0);
  player.play("GlowFull", 0);
  player.draw(100);
  app.render();

  const holeInnerEdge = readPixel(gl, 240, 74 + 12, 120); // inside hole near inner rim
  const fullOutside = readPixel(gl, 240, 150 - 5, 120); // 5px left of file edge
  const fullBeyond = readPixel(gl, 240, 150 - 22, 120); // 22px left (> 18)

  player.destroy();
  ringTex.destroy(true);
  fullTex.destroy(true);
  app.destroy(true);

  return { holeInnerEdge, fullOutside, fullBeyond };
}

export async function fifteenPlacesAndFortyRounds() {
  const app = await makeApp(400, 300);
  const gl = app.canvas.getContext("webgl2")!;
  const tex = makeShapeTexture(64, (ctx) => {
    ctx.fillStyle = "#ff0000";
    ctx.fillRect(8, 8, 48, 48);
  });
  const cells = Array.from({ length: 15 }, (_, i) => {
    const col = i % 5;
    const row = Math.floor(i / 5);
    const cell = app.stage.addChild(new Container());
    cell.position.set(20 + col * 72, 20 + row * 80);
    const sp = cell.addChild(new Sprite(tex));
    return { col, row, cell, sp };
  });

  const clips = cells.map(({ col, row }, i) => ({
    kind: "effect" as const,
    id: `g-${i}`,
    name: `Glow${i}`,
    place: { kind: "reel" as const, column: col, row },
    length: 1000,
    recipe: {
      kind: "glow" as const,
      color: 0xffb52e,
      opacity: 0.55,
      radius: 16,
    },
  }));
  const layout = baseScene();
  layout.grid = {
    opening: { x: 0, y: 0, width: 100, height: 90 },
    columns: 5,
    rows: 3,
    symbols: Array<string>(15).fill("sun"),
  };
  const scene: MotionScene = {
    layout,
    pictures: new Map([["sym", tex]]),
    front: () => app.stage,
    artwork: (p) =>
      p.kind === "reel"
        ? cells.find((c) => c.col === p.column && c.row === p.row)?.sp
        : undefined,
    rig: () => undefined,
  };

  const player = playMotion(scene, { schemaVersion: 1, rigs: [], clips });
  for (const gt of player.prepareGlows())
    app.renderer.texture.initSource(gt.source);
  app.render();

  // Count allocations from the very first win and across 40 rounds
  let canvases = 0;
  let texCreates = 0;
  let texUploads = 0;
  let programs = 0;
  const origCreate = document.createElement.bind(document);
  Object.defineProperty(document, "createElement", {
    configurable: true,
    value: (tag: string, opts?: ElementCreationOptions) => {
      if (tag === "canvas") canvases++;
      return origCreate(tag, opts);
    },
  });
  const origCreateTex = gl.createTexture.bind(gl);
  Object.defineProperty(gl, "createTexture", {
    configurable: true,
    value: () => {
      texCreates++;
      return origCreateTex();
    },
  });
  const origTex = gl.texImage2D.bind(gl);
  Object.defineProperty(gl, "texImage2D", {
    configurable: true,
    value: (...args: unknown[]) => {
      texUploads++;
      Reflect.apply(origTex, gl, args);
    },
  });
  const origProg = gl.createProgram.bind(gl);
  Object.defineProperty(gl, "createProgram", {
    configurable: true,
    value: () => {
      programs++;
      return origProg();
    },
  });

  let warmChildren: number;
  try {
    for (let i = 0; i < 15; i++) player.play(`Glow${i}`, 0);
    player.draw(100);
    app.render();
    warmChildren = cells.reduce((s, c) => s + c.cell.children.length, 0);
    for (let r = 1; r <= 40; r++) {
      const t = r * 2000;
      const ids = clips.map((c) => player.play(c.name, t)!);
      player.draw(t + 100);
      app.render();
      for (const id of ids) player.stop(id, t + 200, false);
      player.draw(t + 400);
      player.forget(t + 400);
    }
  } finally {
    Object.defineProperty(document, "createElement", {
      configurable: true,
      value: origCreate,
    });
    Object.defineProperty(gl, "createTexture", {
      configurable: true,
      value: origCreateTex,
    });
    Object.defineProperty(gl, "texImage2D", {
      configurable: true,
      value: origTex,
    });
    Object.defineProperty(gl, "createProgram", {
      configurable: true,
      value: origProg,
    });
  }

  const anyFilter = cells.some(
    (c) => (c.sp.filters?.length ?? 0) > 0 || (c.cell.filters?.length ?? 0) > 0,
  );
  const afterChildren = cells.reduce((s, c) => s + c.cell.children.length, 0);
  player.destroy();
  const destroyedChildren = cells.reduce(
    (s, c) => s + c.cell.children.length,
    0,
  );
  tex.destroy(true);
  app.destroy(true);

  return {
    anyFilter,
    canvases,
    texCreates,
    texUploads,
    programs,
    warmChildren,
    afterChildren,
    destroyedChildren,
  };
}

export async function stopAndCutEasing() {
  const app = await makeApp(200, 200);
  const gl = app.canvas.getContext("webgl2")!;
  const tex = makeShapeTexture(64, (ctx) => {
    ctx.fillStyle = "#ff0000";
    ctx.fillRect(16, 16, 32, 32);
  });
  const art = app.stage.addChild(new Sprite(tex));
  art.position.set(68, 68);
  const motion: MotionDocument = {
    schemaVersion: 1,
    rigs: [],
    clips: [
      {
        kind: "effect",
        id: "g",
        name: "Glow",
        place: { kind: "element", id: "kite" },
        length: 1000,
        recipe: { kind: "glow", color: 0xffffff, opacity: 1, radius: 16 },
      },
    ],
  };
  const scene: MotionScene = {
    layout: baseScene(),
    pictures: new Map([["art", tex]]),
    front: () => app.stage,
    artwork: () => art,
    rig: () => undefined,
  };
  const player = playMotion(scene, motion);
  const id = player.play("Glow", 0)!;
  player.draw(100);
  app.render();
  const full = readPixel(gl, 200, 68 + 14, 100)[0];
  player.stop(id, 200);
  player.draw(199);
  app.render();
  const beforeStop = readPixel(gl, 200, 68 + 14, 100)[0];
  player.draw(200);
  app.render();
  const afterStop = readPixel(gl, 200, 68 + 14, 100)[0];

  // Immediate stop(id) without pre-stopping first removes glow at once.
  const id2 = player.play("Glow", 500)!;
  player.draw(550);
  app.render();
  const secondFull = readPixel(gl, 200, 68 + 14, 100)[0];
  player.stop(id2);
  app.render();
  const afterImmediateStop = readPixel(gl, 200, 68 + 14, 100)[0];

  player.destroy();
  tex.destroy(true);
  app.destroy(true);

  return { full, beforeStop, afterStop, secondFull, afterImmediateStop };
}

export async function animaticaReachSlider() {
  const app = await makeApp(200, 200);
  const gl = app.canvas.getContext("webgl2")!;
  const tex = makeShapeTexture(64, (ctx) => {
    ctx.fillStyle = "#ff0000";
    ctx.fillRect(16, 16, 32, 32);
  });
  const extraTex = [0, 1, 2, 3].map(() =>
    makeShapeTexture(64, (ctx) => {
      ctx.fillStyle = "#00ff00";
      ctx.fillRect(16, 16, 32, 32);
    }),
  );
  const art = app.stage.addChild(new Sprite(tex));
  art.position.set(68, 68);
  const layout = baseScene();
  const baseCrop = layout.variants[0]!.crop;
  layout.symbols = extraTex.map((_, i) => ({
    id: `sym-${i}`,
    name: `Sym ${i}`,
    assetId: `sym-${i}`,
    variantId: `sym-${i}`,
  }));
  layout.variants.push(
    ...extraTex.map((_, i) => ({
      id: `sym-${i}`,
      assetId: `sym-${i}`,
      sourceId: `sym-${i}-src`,
      crop: baseCrop,
      pivot: { x: 0, y: 0 },
    })),
  );
  const makeDoc = (radius: number): MotionDocument => ({
    schemaVersion: 1,
    rigs: [],
    clips: [
      {
        kind: "effect",
        id: "g",
        name: "Glow",
        place: { kind: "element", id: "kite" },
        length: 1000,
        recipe: { kind: "glow", color: 0xffb52e, opacity: 0.55, radius },
      },
      {
        kind: "effect",
        id: "g-unlit",
        name: "UnlitReelGlow",
        place: { kind: "game" },
        length: 1000,
        recipe: { kind: "glow", color: 0xffb52e, opacity: 0.55, radius },
      },
    ],
  });
  const pictures = new Map<string, Texture>([
    ["art", tex],
    ...extraTex.map((t, i) => [`sym-${i}`, t] as const),
  ]);
  const scene: MotionScene = {
    layout,
    pictures,
    front: () => app.stage,
    artwork: (p) => (p.kind === "element" && p.id === "kite" ? art : undefined),
    rig: () => undefined,
  };
  const player = playMotion(scene, makeDoc(10));
  player.play("Glow", 0);
  player.draw(50);
  app.render();

  let created = 0;
  let deleted = 0;
  const origCreate = document.createElement.bind(document);
  Object.defineProperty(document, "createElement", {
    configurable: true,
    value: (tag: string, opts?: ElementCreationOptions) => {
      if (tag === "canvas") created++;
      return origCreate(tag, opts);
    },
  });
  const origDel = gl.deleteTexture.bind(gl);
  Object.defineProperty(gl, "deleteTexture", {
    configurable: true,
    value: (t: WebGLTexture | null) => {
      deleted++;
      origDel(t);
    },
  });

  const updateCanvases: number[] = [];
  const drawCanvases: number[] = [];
  const oldDestroyed: boolean[] = [];
  const deletedPerStep: number[] = [];
  try {
    for (const r of [15, 20, 25, 30]) {
      const prevGlow = app.stage.children.find(
        (c): c is Sprite => c instanceof Sprite && c !== art,
      );
      const prevTex = prevGlow?.texture;
      const prevSource = prevTex?.source;
      const beforeUpdate = created;
      const beforeDel = deleted;
      player.update(makeDoc(r));
      updateCanvases.push(created - beforeUpdate);
      oldDestroyed.push(Boolean(prevTex?.destroyed && prevSource?.destroyed));
      deletedPerStep.push(deleted - beforeDel);
      const beforeDraw = created;
      player.draw(50);
      app.render();
      drawCanvases.push(created - beforeDraw);
    }
  } finally {
    Object.defineProperty(document, "createElement", {
      configurable: true,
      value: origCreate,
    });
    Object.defineProperty(gl, "deleteTexture", {
      configurable: true,
      value: origDel,
    });
  }

  player.destroy();
  tex.destroy(true);
  for (const t of extraTex) t.destroy(true);
  app.destroy(true);
  return { updateCanvases, drawCanvases, oldDestroyed, deletedPerStep };
}

export async function bendingAndGroupedRig() {
  const W = 280;
  const H = 280;
  const app = await makeApp(W, H);
  const gl = app.canvas.getContext("webgl2")!;
  const tex = makeShapeTexture(64, (ctx) => {
    ctx.fillStyle = "#ff0000";
    ctx.fillRect(20, 8, 24, 48);
  });
  const group = app.stage.addChild(new Container());
  group.position.set(140, 150);
  group.rotation = 0.4;
  group.scale.set(1.2, 0.9);
  const art = group.addChild(new Sprite(tex));
  art.position.set(-32, -32);

  // Two-bone rig (root at bottom, upper child bone in middle) with vertices weighted across both bones.
  const rig: Rig = {
    target: { kind: "element", id: "kite" },
    variant: {
      id: "v1",
      assetId: "a",
      sourceId: "s",
      crop: {
        source: { width: 64, height: 64 },
        region: { x: 0, y: 0, width: 64, height: 64 },
        output: { width: 64, height: 64 },
      },
      pivot: { x: 32, y: 32 },
    },
    bones: [
      { id: "root", name: "root", joint: { x: 32, y: 56 } },
      { id: "upper", name: "upper", parentId: "root", joint: { x: 32, y: 32 } },
    ],
    parts: [
      {
        id: "p1",
        pictureId: "art",
        region: { x: 0, y: 0, width: 64, height: 64 },
        mesh: {
          vertices: [
            [20, 8, [["upper", 1]]],
            [44, 8, [["upper", 1]]],
            [
              20,
              32,
              [
                ["root", 0.5],
                ["upper", 0.5],
              ],
            ],
            [
              44,
              32,
              [
                ["root", 0.5],
                ["upper", 0.5],
              ],
            ],
            [20, 56, [["root", 1]]],
            [44, 56, [["root", 1]]],
          ],
          indices: [0, 1, 2, 1, 3, 2, 2, 3, 4, 3, 5, 4],
        },
      },
    ],
  };
  const move: Movement = {
    kind: "movement",
    id: "m1",
    name: "Bend",
    target: { kind: "element", id: "kite" },
    length: 800,
    strength: 1,
    hold: 0,
    easing: "even",
    bones: [
      {
        boneId: "root",
        keys: [
          { at: 0, pose: [0, 0, -0.35, 1, 1] satisfies Pose },
          { at: 0.5, pose: [18, -12, 0.35, 1.15, 0.9] satisfies Pose },
          { at: 1, pose: [-14, 8, -0.25, 0.95, 1.1] satisfies Pose },
        ],
      },
      {
        boneId: "upper",
        keys: [
          { at: 0, pose: [0, 0, -0.5, 1, 1] satisfies Pose },
          { at: 0.5, pose: [0, 0, 0.75, 1, 1] satisfies Pose },
          { at: 1, pose: [0, 0, -0.6, 1, 1] satisfies Pose },
        ],
      },
    ],
  };
  const motion: MotionDocument = {
    schemaVersion: 1,
    rigs: [rig],
    clips: [
      move,
      {
        kind: "effect",
        id: "g",
        name: "Glow",
        place: { kind: "element", id: "kite" },
        length: 1000,
        recipe: { kind: "glow", color: 0xffb52e, opacity: 0.7, radius: 16 },
      },
    ],
  };
  const rigParent = group.addChild(new Container());
  const scene: MotionScene = {
    layout: baseScene(),
    pictures: new Map([["art", tex]]),
    front: () => app.stage,
    artwork: () => art,
    rig: () => ({
      parent: rigParent,
      rest: art,
      layers: [
        {
          kind: "artwork",
          transform: { a: 1, b: 0, c: 0, d: 1, tx: -32, ty: -32 },
          opacity: 1,
          tint: "#ffffff",
        },
      ],
    }),
  };
  const player = playMotion(scene, motion);
  player.play("Bend", 0, { target: { kind: "element", id: "kite" } });
  player.play("Glow", 0);

  const centroid = (pixels: Uint8Array, channel: number) => {
    let sum = 0,
      sx = 0,
      sy = 0;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const v = pixels[((H - 1 - y) * W + x) * 4 + channel]!;
        if (v > 4) {
          sum += v;
          sx += x * v;
          sy += y * v;
        }
      }
    }
    return sum > 0 ? ([sx / sum, sy / sum] as const) : undefined;
  };

  const offsets: number[] = [];
  const artCenters: [number, number][] = [];
  const buf = new Uint8Array(W * H * 4);
  for (let i = 0; i < 8; i++) {
    player.draw(i * 100);
    const root = rigParent.children[0];
    const glowSp = root?.children.find(
      (c): c is Sprite => c instanceof Sprite && c.blendMode === "add",
    );
    const artBand = root?.children.find((c) => c !== glowSp);
    if (!glowSp || !artBand) {
      offsets.push(999);
      continue;
    }
    // Measure drawn pixel centroid of artwork alone, then glow alone.
    glowSp.visible = false;
    artBand.visible = true;
    app.render();
    gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    const ac = centroid(buf, 0);

    glowSp.visible = true;
    artBand.visible = false;
    app.render();
    gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    const gc = centroid(buf, 0);

    artBand.visible = true;
    if (!ac || !gc) {
      offsets.push(999);
    } else {
      artCenters.push([ac[0], ac[1]]);
      offsets.push(Math.hypot(gc[0] - ac[0], gc[1] - ac[1]));
    }
  }
  const travel =
    artCenters.length >= 2
      ? Math.max(
          ...artCenters.map(([x, y]) =>
            Math.hypot(x - artCenters[0]![0], y - artCenters[0]![1]),
          ),
        )
      : 0;
  player.destroy();
  tex.destroy(true);
  app.destroy(true);
  return { offsets, travel };
}

export async function sheenAndGlowAndSeekAndStrength() {
  const app = await makeApp(200, 200);
  const gl = app.canvas.getContext("webgl2")!;
  const tex = makeShapeTexture(64, (ctx) => {
    ctx.fillStyle = "#ff0000";
    ctx.fillRect(16, 16, 32, 32);
  });
  const art = app.stage.addChild(new Sprite(tex));
  art.position.set(68, 68);
  const motion: MotionDocument = {
    schemaVersion: 1,
    rigs: [],
    clips: [
      {
        kind: "effect",
        id: "g",
        name: "Glow",
        place: { kind: "element", id: "kite" },
        length: 1000,
        recipe: { kind: "glow", color: 0xffb52e, opacity: 0.7, radius: 16 },
      },
      {
        kind: "effect",
        id: "s",
        name: "Sheen",
        place: { kind: "element", id: "kite" },
        length: 1000,
        recipe: {
          kind: "sheen",
          angle: 0.3,
          width: 0.25,
          color: 0xffffff,
          opacity: 0.8,
          period: 1000,
        },
      },
    ],
  };
  const scene: MotionScene = {
    layout: baseScene(),
    pictures: new Map([["art", tex]]),
    front: () => app.stage,
    artwork: () => art,
    rig: () => undefined,
  };
  const player = playMotion(scene, motion);
  const gId = player.play("Glow", 0)!;
  const sId = player.play("Sheen", 0)!;
  const times = [100, 250, 400, 550, 700, 850];
  const snap = (t: number) => {
    player.draw(t);
    app.render();
    return app.canvas.toDataURL();
  };
  const expected = times.map(snap);
  const seekMatch = [4, 1, 5, 0, 3, 2].every(
    (i) => snap(times[i]!) === expected[i],
  );
  const bothFilter = (art.filters?.length ?? 0) === 1;
  const outsideWithBoth = readPixel(gl, 200, 68 + 10, 100)[0];

  player.stop(gId);
  player.stop(sId);
  player.play("Glow", 0, { strength: 0 });
  player.draw(100);
  app.render();
  const outsideStrength0 = readPixel(gl, 200, 68 + 10, 100)[0];

  player.destroy();
  tex.destroy(true);
  app.destroy(true);
  return { seekMatch, bothFilter, outsideWithBoth, outsideStrength0 };
}

export async function stanceGlowCenter() {
  const W = 280;
  const H = 280;
  const app = await makeApp(W, H);
  const gl = app.canvas.getContext("webgl2")!;
  const tex = makeShapeTexture(64, (ctx) => {
    ctx.fillStyle = "#ff0000";
    ctx.fillRect(16, 16, 32, 32);
  });

  const centroid = (pixels: Uint8Array, channel: number) => {
    let sum = 0,
      sx = 0,
      sy = 0;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const v = pixels[((H - 1 - y) * W + x) * 4 + channel]!;
        if (v > 4) {
          sum += v;
          sx += x * v;
          sy += y * v;
        }
      }
    }
    return sum > 0 ? ([sx / sum, sy / sum] as const) : undefined;
  };

  const measureOffset = (
    target: Rig["target"],
    place: LiveEffect["place"],
    moveClip?: Movement,
    position?: { column: number; row: number },
  ) => {
    const group = app.stage.addChild(new Container());
    group.position.set(140, 140);
    const art = group.addChild(new Sprite(tex));
    art.position.set(-32, -32);
    const rigParent = group.addChild(new Container());
    const rig: Rig = {
      target,
      variant: {
        id: "picture",
        assetId: "kite",
        sourceId: "source",
        crop: {
          source: { width: 64, height: 64 },
          region: { x: 0, y: 0, width: 64, height: 64 },
          output: { width: 64, height: 64 },
        },
        pivot: { x: 32, y: 32 },
      },
      stance: {
        size: { width: 128, height: 128 },
        offset: { x: -4, y: -4 },
        scale: 0.5,
        turns: { root: 0.4, child: -0.3 },
      },
      bones: [
        { id: "root", name: "root", joint: { x: 72, y: 72 } },
        {
          id: "child",
          name: "child",
          parentId: "root",
          joint: { x: 72, y: 56 },
        },
      ],
      parts: [
        {
          id: "p1",
          pictureId: "art",
          region: { x: 0, y: 0, width: 128, height: 128 },
          mesh: {
            vertices: [
              [40, 40, [["child", 1]]],
              [104, 40, [["child", 1]]],
              [104, 104, [["root", 1]]],
              [40, 104, [["root", 1]]],
            ],
            indices: [0, 1, 2, 0, 2, 3],
          },
        },
      ],
    };
    const motion: MotionDocument = {
      schemaVersion: 1,
      rigs: [rig],
      clips: [
        ...(moveClip ? [moveClip] : []),
        {
          kind: "effect",
          id: "g",
          name: "Glow",
          place,
          length: 1000,
          recipe: { kind: "glow", color: 0x00ff00, opacity: 0.8, radius: 16 },
        },
      ],
    };
    const key =
      target.kind === "element"
        ? `element:${target.id}`
        : `symbol:${target.id}`;
    const scene: MotionScene = {
      layout: baseScene(),
      pictures: new Map([["art", tex]]),
      front: () => app.stage,
      artwork: () => art,
      rig: (r) =>
        (r.target.kind === "element"
          ? `element:${r.target.id}`
          : `symbol:${r.target.id}`) === key
          ? {
              parent: rigParent,
              rest: art,
              layers: [
                {
                  kind: "artwork",
                  transform: { a: 1, b: 0, c: 0, d: 1, tx: -32, ty: -32 },
                  opacity: 1,
                  tint: "#ffffff",
                },
              ],
            }
          : undefined,
    };
    const player = playMotion(scene, motion);
    if (moveClip) {
      player.play(moveClip.name, 0, {
        target: moveClip.target,
        ...(position ? { position } : {}),
      });
    }
    player.play("Glow", 0);
    player.draw(200);
    const root = rigParent.children[0];
    const glowSp = root?.children.find(
      (c): c is Sprite => c instanceof Sprite && c.blendMode === "add",
    );
    const artBand = root?.children.find((c) => c !== glowSp);
    if (!glowSp || !artBand) {
      throw new Error(
        `Missing glow/art: root=${Boolean(root)} children=${root?.children.length ?? 0} glowSp=${Boolean(glowSp)} artBand=${Boolean(artBand)}`,
      );
    }
    const buf = new Uint8Array(W * H * 4);
    glowSp.visible = false;
    artBand.visible = true;
    app.render();
    gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    const ac = centroid(buf, 0);

    glowSp.visible = true;
    artBand.visible = false;
    app.render();
    gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    const gc = centroid(buf, 1);

    if (!ac || !gc) {
      throw new Error(`Missing centroid: ac=${String(ac)} gc=${String(gc)}`);
    }
    const dist = Math.hypot(ac[0] - gc[0], ac[1] - gc[1]);
    player.destroy();
    group.destroy({ children: true });
    return dist;
  };

  const restOffset = measureOffset(
    { kind: "element", id: "kite" },
    { kind: "element", id: "kite" },
  );
  const symbolMove: Movement = {
    kind: "movement",
    id: "sym-move",
    name: "SymMove",
    target: { kind: "symbol", id: "sun" },
    length: 1000,
    strength: 1,
    hold: 0,
    easing: "even",
    whole: [{ at: 0, pose: [24, -18, 0.3, 1, 1] satisfies Pose }],
    bones: [],
  };
  const movingSymbolOffset = measureOffset(
    { kind: "symbol", id: "sun" },
    { kind: "reel", column: 0, row: 0 },
    symbolMove,
    { column: 0, row: 0 },
  );

  tex.destroy(true);
  app.destroy(true);
  return { restOffset, movingSymbolOffset };
}
