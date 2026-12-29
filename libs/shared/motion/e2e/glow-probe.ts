import { Application, CanvasSource, Container, Sprite, Texture } from "pixi.js";
import type { MotionDocument, Movement, Pose, Rig } from "@slotbench/motion";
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
  const near = readPixel(gl, 240, 120 + 24 + 4, 120); // d = 4
  const mid = readPixel(gl, 240, 120 + 24 + 12, 120); // d = 12
  const far = readPixel(gl, 240, 120 + 24 + 28, 120); // d = 28 > radius 24
  const hasFilter = (art.filters?.length ?? 0) > 0;

  // Check glow texture size (trimmed empty edges & <= 256)
  const glowChild = app.stage.children.find((c) => c !== art);
  const glowTexSize =
    glowChild instanceof Sprite
      ? [glowChild.texture.width, glowChild.texture.height]
      : undefined;

  player.destroy();
  tex.destroy(true);
  app.destroy(true);

  return { inside, near, mid, far, hasFilter, glowTexSize };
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
        ? cells.find((c) => c.col === p.column && c.row === p.row)?.cell
        : undefined,
    rig: () => undefined,
  };

  const player = playMotion(scene, { schemaVersion: 1, rigs: [], clips });
  for (const gt of player.glowTextures())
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
  player.draw(200);
  app.render();
  const afterStop = readPixel(gl, 200, 68 + 14, 100)[0];

  // Now test cut() ends immediately
  const id2 = player.play("Glow", 500)!;
  player.stop(id2, 600);
  player.cut({ kind: "element", id: "kite" }, 620);
  player.draw(640);
  app.render();
  const afterCut = readPixel(gl, 200, 68 + 14, 100)[0];

  player.destroy();
  tex.destroy(true);
  app.destroy(true);

  return { full, afterStop, afterCut };
}

export async function animaticaReachSlider() {
  const app = await makeApp(200, 200);
  const tex = makeShapeTexture(64, (ctx) => {
    ctx.fillStyle = "#ff0000";
    ctx.fillRect(16, 16, 32, 32);
  });
  const art = app.stage.addChild(new Sprite(tex));
  art.position.set(68, 68);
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
    ],
  });
  const scene: MotionScene = {
    layout: baseScene(),
    pictures: new Map([["art", tex]]),
    front: () => app.stage,
    artwork: () => art,
    rig: () => undefined,
  };
  const player = playMotion(scene, makeDoc(10));
  player.play("Glow", 0);
  player.draw(50);

  let created = 0;
  const origCreate = document.createElement.bind(document);
  Object.defineProperty(document, "createElement", {
    configurable: true,
    value: (tag: string, opts?: ElementCreationOptions) => {
      if (tag === "canvas") created++;
      return origCreate(tag, opts);
    },
  });

  const steps: number[] = [];
  const texCounts: number[] = [];
  try {
    for (const r of [15, 20, 25, 30]) {
      const before = created;
      player.update(makeDoc(r));
      player.draw(50);
      steps.push(created - before);
      texCounts.push(player.glowTextures().length);
    }
  } finally {
    Object.defineProperty(document, "createElement", {
      configurable: true,
      value: origCreate,
    });
  }

  player.destroy();
  tex.destroy(true);
  app.destroy(true);
  return { steps, texCounts };
}

export async function contextLossAndRestore() {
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
        recipe: { kind: "glow", color: 0xffb52e, opacity: 0.55, radius: 16 },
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
  const renderer = app.renderer;
  app.render();
  for (const gt of player.glowTextures())
    renderer.texture.initSource(gt.source);

  const ext = gl.getExtension("WEBGL_lose_context");
  if (!ext) throw new Error("Missing WEBGL_lose_context");
  const restored = new Promise<void>((resolve) => {
    app.canvas.addEventListener("webglcontextrestored", () => resolve(), {
      once: true,
    });
  });
  ext.loseContext();
  await new Promise((r) => setTimeout(r, 50));
  ext.restoreContext();
  await restored;
  await new Promise((r) => requestAnimationFrame(() => r(undefined)));

  for (const gt of player.glowTextures())
    renderer.texture.initSource(gt.source);

  let uploadsDuringWin = 0;
  const origTex = gl.texImage2D.bind(gl);
  Object.defineProperty(gl, "texImage2D", {
    configurable: true,
    value: (...args: unknown[]) => {
      uploadsDuringWin++;
      Reflect.apply(origTex, gl, args);
    },
  });

  try {
    player.play("Glow", 0);
    player.draw(100);
    app.render();
  } finally {
    Object.defineProperty(gl, "texImage2D", {
      configurable: true,
      value: origTex,
    });
  }

  const px = readPixel(gl, 200, 68 + 14, 100);
  player.destroy();
  tex.destroy(true);
  app.destroy(true);
  return { uploadsDuringWin, px };
}

export async function bendingAndGroupedRig() {
  const app = await makeApp(240, 240);
  const gl = app.canvas.getContext("webgl2")!;
  const tex = makeShapeTexture(64, (ctx) => {
    ctx.fillStyle = "#ff0000";
    ctx.fillRect(16, 16, 32, 32);
  });
  const group = app.stage.addChild(new Container());
  group.position.set(120, 120);
  group.rotation = 0.4;
  group.scale.set(1.2, 0.9);
  const art = group.addChild(new Sprite(tex));
  art.position.set(-32, -32);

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
    bones: [{ id: "root", name: "root", joint: { x: 32, y: 32 } }],
    parts: [
      {
        id: "p1",
        pictureId: "art",
        region: { x: 0, y: 0, width: 64, height: 64 },
        mesh: {
          vertices: [
            [16, 16, [["root", 1]]],
            [48, 16, [["root", 1]]],
            [48, 48, [["root", 1]]],
            [16, 48, [["root", 1]]],
          ],
          indices: [0, 1, 2, 0, 2, 3],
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
          { at: 0, pose: [0, 0, 0, 1, 1] satisfies Pose },
          { at: 800, pose: [20, -10, 0.6, 1.3, 0.8] satisfies Pose },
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

  const offsets: number[] = [];
  for (let i = 0; i < 8; i++) {
    player.draw(i * 100);
    app.render();
    const glowSp = rigParent.children[0]?.children.find(
      (c): c is Sprite => c instanceof Sprite && c.blendMode === "add",
    );
    const artMesh = rigParent.children[0]?.children.find(
      (c) => !(c instanceof Sprite),
    );
    if (!glowSp || !artMesh) {
      offsets.push(999);
      continue;
    }
    const gb = glowSp.getBounds();
    const ab = artMesh.getBounds();
    const gcx = (gb.minX + gb.maxX) / 2;
    const gcy = (gb.minY + gb.maxY) / 2;
    const acx = (ab.minX + ab.maxX) / 2;
    const acy = (ab.minY + ab.maxY) / 2;
    offsets.push(Math.hypot(gcx - acx, gcy - acy));
  }
  const px = readPixel(gl, 240, 120, 120);
  player.destroy();
  tex.destroy(true);
  app.destroy(true);
  return { offsets, px };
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
