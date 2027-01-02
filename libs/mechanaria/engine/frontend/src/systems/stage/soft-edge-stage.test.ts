// What the stage cuts at a soft edge, with meshes that need no screen.
import type { MotionDocument } from "@slotbench/motion";
import wholeGame from "@slotbench/scene/fixtures/whole-game.json" with { type: "json" };
import {
  Container,
  Graphics,
  RenderLayer,
  Mesh,
  Matrix,
  MeshGeometry,
  Shader,
  Sprite,
  Texture,
  TextureSource,
} from "pixi.js";
import { describe, expect, it, vi } from "vitest";
import { readScene, type SceneElement } from "../../scene/index.ts";
import { extractClipFacts } from "../../motion/index.ts";
import { buildScene } from "./build-scene.ts";
import type { DrawnPartGpuHooks } from "./drawn-part.ts";
import type { SymbolGlow } from "./textures.ts";
import { heightInGroup } from "./edge-fade.ts";
import type * as EdgeFade from "./edge-fade.ts";

/** The lines that each stand-in mesh was last cut at. */
const lines = vi.hoisted(
  () => new Map<unknown, { top: number; bottom: number; depth: number }>(),
);

/** How many meshes were made for pictures. */
const made = vi.hoisted(() => ({ count: 0 }));

vi.mock("./edge-fade.ts", async (original) => {
  const actual = await original<typeof EdgeFade>();
  const plain = (texture: Texture) => {
    made.count++;
    const mesh = new Mesh({
      geometry: new MeshGeometry({
        positions: new Float32Array(8),
        uvs: new Float32Array(8),
        indices: new Uint32Array(6),
      }),
      texture,
    });
    // In scene coordinates, as the shader is told them.
    const set = (node: Container, top: number, bottom: number, depth: number) =>
      void lines.set(mesh, {
        top: actual.heightInGroup(node, top),
        bottom: actual.heightInGroup(node, bottom),
        depth,
      });
    return { mesh, shade: { set }, follow: () => {} };
  };
  const isMesh = (node: Container): node is Mesh<MeshGeometry, Shader> =>
    node instanceof Mesh;
  // A clip's shade: the same lines for all its meshes, and warmed as the real one does.
  const createEdgeShade = () => {
    let last = { top: 0, bottom: 0, depth: 0 };
    const apply = (node: Container, warm?: (node: Container) => void) => {
      for (const child of node.children) apply(child, warm);
      if (!isMesh(node)) return;
      if (!node.shader) {
        node.shader = Object.create(Shader.prototype) as Shader;
        warm?.(new Mesh({ geometry: node.geometry, shader: node.shader }));
      }
      lines.set(node, last);
    };
    const set = (
      node: Container,
      top: number,
      bottom: number,
      depth: number,
    ) => {
      last = {
        top: actual.heightInGroup(node, top),
        bottom: actual.heightInGroup(node, bottom),
        depth,
      };
    };
    return { set, apply };
  };
  return {
    ...actual,
    createEdgeShade,
    createEdgeWarmup: () => new Container(),
    createEdgeCut: (sprite: Sprite) => actual.createEdgeCut(sprite, plain),
  };
});

/** A clip's drawing as the graphics would hold it: a mesh with its own geometry. */
const clipMesh = () =>
  new Mesh({
    geometry: new MeshGeometry({
      positions: new Float32Array([0, 0, 9, 0, 9, 9]),
      uvs: new Float32Array(6),
      indices: new Uint32Array([0, 1, 2]),
    }),
    texture: Texture.WHITE,
  });

interface Options {
  readonly portrait?: boolean;
  /** With a symbol that plays a clip, so that each cell has a place for one. */
  readonly symbolClips?: boolean;
  readonly gpuHooks?: DrawnPartGpuHooks;
  /** With a glow baked for every symbol. */
  readonly glows?: boolean;
  /** The nodes of the portrait layout that it does not show. */
  readonly hiddenInPortrait?: readonly string[];
  /** With symbol pictures this much higher, so that they hang over their cells. */
  readonly symbolsRaised?: number;
}

/** The same elements, with the named ones not shown. */
const without = (
  elements: readonly SceneElement[],
  hidden: readonly string[],
): SceneElement[] =>
  elements.map((element) => ({
    ...element,
    children: without(element.children, hidden),
    placement: {
      ...element.placement,
      ...(hidden.includes(element.id) && { visible: false }),
    },
  }));

function table({
  portrait = false,
  symbolClips,
  gpuHooks,
  glows,
  hiddenInPortrait,
  symbolsRaised = 0,
}: Options = {}) {
  const drawn = readScene(wholeGame);
  const read = {
    ...drawn,
    symbols: new Map(
      [...drawn.symbols].map(([id, look]) => {
        const { transform } = look.symbol;
        const ty = transform.ty - symbolsRaised;
        return [
          id,
          {
            ...look,
            symbol: { ...look.symbol, transform: { ...transform, ty } },
          },
        ];
      }),
    ),
  };
  const motion: MotionDocument = {
    schemaVersion: 1,
    rigs: [],
    clips: [
      {
        kind: "movement",
        id: "dot-wins",
        name: "wins",
        target: { kind: "symbol", id: [...read.symbols.keys()][0]! },
        length: 1_000,
        strength: 1,
        hold: 0,
        easing: "even",
        bones: [],
      },
    ],
  };
  const clips = extractClipFacts(motion);
  const whole = symbolClips
    ? {
        ...read,
        clips,
        motion: { document: motion, checksum: "", clips, pictures: [] },
      }
    : read;
  const upright = hiddenInPortrait && {
    ...whole.portrait!,
    elements: without(whole.portrait!.elements, hiddenInPortrait),
  };
  const shown = upright ? { ...whole, portrait: upright } : whole;
  const glow: SymbolGlow = {
    texture: new Texture({ label: "glow", source: new TextureSource() }),
    coreWidth: 100,
    coreHeight: 100,
    padX: 10,
    padY: 10,
  };
  const textures = new Map<string, Texture>();
  const layouts = [
    whole,
    whole.portrait!,
    ...[...whole.looks!.values()].flatMap(({ landscape, portrait }) => [
      landscape,
      portrait!,
    ]),
  ];
  const picture = (id: string) =>
    textures.get(id) ??
    new Texture({
      label: id,
      source: new TextureSource({ width: 100, height: 100 }),
    });
  for (const layout of layouts) {
    for (const { imageId } of layout.elementSprites.values()) {
      textures.set(imageId, picture(imageId));
    }
    for (const { symbol, shadow } of layout.symbols.values()) {
      for (const id of [symbol.id, ...(shadow ? [shadow.id] : [])]) {
        textures.set(id, picture(id));
      }
    }
  }
  const pixels = {
    data: new Uint8ClampedArray(400).fill(255),
    width: 10,
    height: 10,
  };
  const built = buildScene(
    shown,
    textures,
    () => {},
    undefined,
    portrait,
    whole.id,
    () => undefined,
    gpuHooks,
    undefined,
    glows ? (ids) => new Map([...ids].map((id) => [id, glow])) : undefined,
    undefined,
    () => pixels,
  );
  const area = built.elements.get("reels")!;
  return { scene: whole, built, area };
}

const all = (node: Container): Container[] => [
  node,
  ...node.children.flatMap(all),
];

/** The meshes of `root` that are drawn now, with their lines. */
const drawnMeshes = (root: Container) =>
  all(root)
    .filter((node) => node instanceof Mesh && node.visible)
    .map((mesh) => lines.get(mesh)!);

const standing = { rise: 1, opacity: 1, beneath: 1, rolled: 0 };
const playing = { ...standing, clip: { row: undefined, time: 0 } };

/** Warmed and restored as a stage does it, with a clip for the "host" element. */
function graphics() {
  const clips: Mesh[] = [];
  const warmed: unknown[] = [];
  const restores: (() => void)[] = [];
  const gpuHooks: DrawnPartGpuHooks = {
    warm: (node) => {
      if (node instanceof Mesh) warmed.push(node.geometry);
    },
    registerRestore: (restore) => {
      restores.push(restore);
      return () => {};
    },
    tallClips: (_sceneId, elementId) =>
      elementId !== "host"
        ? undefined
        : {
            find: () => ({ name: "opens", opensAt: 0, loops: false }),
            attach: (into) => {
              const mesh = clipMesh();
              clips.push(mesh);
              into.addChild(mesh);
              return {
                draw: () => ({ matrix: new Matrix(), tint: "#ffffff" }),
                destroy: () => {},
              };
            },
          },
  };
  const restore = () => {
    warmed.length = 0;
    for (const one of restores) one();
  };
  return { gpuHooks, clips, warmed, restore };
}

/** The lines of the reels' opening, where the shader measures. */
function openingOf({ area }: ReturnType<typeof table>) {
  const { y, height } = area.grid.opening;
  const parent = area.reel(0).container.parent!;
  return {
    top: heightInGroup(parent, y),
    bottom: heightInGroup(parent, y + height),
    row: height / 3,
  };
}

/** A symbol in the bottom row of the first reel, and the place for its clip. */
function symbolWithClip(
  row: 1 | 2,
  options: Options & { readonly fadeFirst?: boolean } = {},
) {
  const it = table({ ...options, symbolClips: true });
  const box = it.area.grid.cells[0]![row]!;
  const reel = it.area.reel(0);
  if (options.fadeFirst) reel.fadeEdges(0.4);
  const before = new Set(all(it.built.container));
  reel
    .attachSymbol({ x: box.x + box.width / 2, y: box.y + box.height / 2 }, row)
    .show([...it.scene.symbols.keys()][0]);
  const added = all(it.built.container).filter((node) => !before.has(node));
  const sprite = added.find(
    (node) => node instanceof Sprite && node.parent!.children.length > 2,
  )!;
  const clip = clipMesh();
  sprite
    .parent!.children.find((node) => node.constructor === Container)!
    .addChild(clip);
  return { ...it, reel, added, clip, sprite: sprite as Sprite };
}

describe("a soft edge on the stage", () => {
  it("cuts an open reel's tall picture while it runs, and not in the pull-back or once landed", () => {
    const { built, area } = table();
    const reel = area.reel(1);
    const node = reel.attachTall(built.elements.get("host")!);
    reel.fadeEdges(0.4);
    node.show(standing);
    const meshes = () => drawnMeshes(reel.container);
    // While the reel stands, nothing fades.
    for (const { depth } of meshes()) expect(depth).toBe(0);

    // The tall picture fills the reel, so it reaches into both zones.
    reel.roll(3, { distance: 1.5, landsAt: 20 });
    expect(meshes()).toHaveLength(1);
    expect(meshes()[0]!.depth).toBeCloseTo((0.4 * reel.rest.height) / 3);

    reel.roll(3, { distance: -0.1 });
    expect(meshes()).toEqual([]);
    reel.roll(3, { distance: 19.9, landsAt: 20, landed: true });
    expect(meshes()).toEqual([]);
    // On the way to the landing the zone grows shallow.
    reel.roll(3, { distance: 19.9, landsAt: 20 });
    expect(meshes()[0]!.depth).toBeCloseTo((0.1 * reel.rest.height) / 3);
  });

  it("keeps a larger winner whole as its reel leaves, and cuts it at the edge after a way", () => {
    const { scene, built, area } = table();
    // Nothing frames the reels, so a winner is drawn past the opening.
    for (const id of ["overlay", "frame", "frame-shadow"]) {
      built.elements.get(id)?.show(false);
    }
    area.reel(0).fadeEdges(0.4);
    area.setSymbolWin({
      sheetOpacity: 0,
      nonWinnerScale: 1,
      othersBrightness: 0.5,
      fullScale: 2,
      winners: [
        {
          reel: 0,
          row: 2,
          symbol: [...scene.symbols.keys()][0]!,
          brightness: 1,
          glowOpacity: 0,
          scale: 2,
        },
      ],
      trackRoll: true,
    });
    const winners = () => drawnMeshes(built.container);
    const edge = heightInGroup(
      area.reel(0).container.parent!,
      area.grid.opening.y + area.grid.opening.height,
    );
    // A win is not touched while its reel stands.
    expect(winners()).toEqual([]);

    area.reel(0).roll(1, { distance: 0.02, landsAt: 20 });
    const starting = winners();
    expect(starting.length).toBeGreaterThan(0);
    // The line starts where the larger picture ends, past the opening.
    expect(Math.max(...starting.map(({ bottom }) => bottom))).toBeGreaterThan(
      edge,
    );

    area.reel(0).roll(22, { distance: 0.6, landsAt: 20 });
    expect(winners().length).toBeGreaterThan(0);
    for (const { bottom } of winners()) expect(bottom).toBeCloseTo(edge);
  });

  it("starts the line of an own symbol where its picture ends, past the opening", () => {
    const { scene, area } = table();
    const box = area.grid.cells[0]![2]!;
    const reel = area.reel(0);
    reel
      .attachSymbol({ x: box.x + box.width / 2, y: box.y + box.height / 2 }, 2)
      .show([...scene.symbols.keys()][0]);
    reel.fadeEdges(0.4);
    const edge = heightInGroup(
      reel.container.parent!,
      area.grid.opening.y + area.grid.opening.height,
    );

    reel.roll(1, { distance: 0.02, landsAt: 20 });
    const drawn = drawnMeshes(reel.container);
    expect(drawn.length).toBeGreaterThan(0);
    expect(Math.max(...drawn.map(({ bottom }) => bottom))).toBeGreaterThan(
      edge,
    );
  });

  it("fades a symbol's clip where it fades the still picture, and not in the pull-back", () => {
    const it = symbolWithClip(1);
    const { reel, clip } = it;
    reel.fadeEdges(0.4);
    const opening = openingOf(it);

    // Past the way of the zone nothing hangs over, for the clip as for the picture.
    reel.roll(1, { distance: 2, landsAt: 20 });
    const still = drawnMeshes(it.built.container).filter(
      (line) => line !== lines.get(clip),
    );
    expect(still.length).toBeGreaterThan(0);
    for (const line of [...still, lines.get(clip)!]) {
      expect(line.top).toBeCloseTo(opening.top);
      expect(line.bottom).toBeCloseTo(opening.bottom);
      expect(line.depth).toBeCloseTo(0.4 * opening.row);
    }

    reel.roll(2, { distance: -0.1 });
    expect(lines.get(clip)!.top).toBeLessThan(opening.top - opening.row);
    expect(lines.get(clip)!.bottom).toBeGreaterThan(
      opening.bottom + opening.row,
    );
  });

  it("cuts a symbol's shadow with it, and keeps a dimmed symbol's brightness", () => {
    const { reel, built, scene } = symbolWithClip(2);
    const look = [...scene.symbols.values()][0]!;
    expect(look.shadow).toBeDefined();
    reel.fadeEdges(0.4);
    reel.setSymbolPresentation(1, new Set(), undefined, 0.5);
    reel.roll(1, { distance: 0.5, landsAt: 20 });

    const pairs = all(built.container)
      .filter((node): node is Mesh => node instanceof Mesh && node.visible)
      .map((mesh) => {
        const parent = mesh.parent!;
        const sprite = parent.children[parent.getChildIndex(mesh) - 1]!;
        return { mesh, sprite };
      })
      .filter(
        (pair): pair is { mesh: Mesh; sprite: Sprite } =>
          pair.sprite instanceof Sprite,
      );
    expect(pairs.map(({ mesh }) => mesh.texture.label)).toEqual(
      expect.arrayContaining([look.symbol.id, look.shadow!.id]),
    );
    const [first] = pairs;
    for (const { mesh, sprite } of pairs) {
      // In the sprite's place: a cell that darkens its pictures darkens the mesh too.
      expect(sprite.visible).toBe(false);
      expect(mesh.tint).toBe(sprite.tint);
      expect(mesh.alpha).toBe(sprite.alpha);
      expect(lines.get(mesh)!.depth).toBeCloseTo(lines.get(first!.mesh)!.depth);
    }
    // The shadow is darkened by its own tint, having no cell.
    expect(pairs.some(({ mesh }) => mesh.tint !== 0xffffff)).toBe(true);
  });

  it.each([
    { open: 1, portrait: false },
    { open: 3, portrait: false },
    { open: 1, portrait: true },
    { open: 3, portrait: true },
  ])(
    "fades $open open reels that scroll away, with a clip and the picture beneath (portrait: $portrait)",
    ({ open, portrait }) => {
      const { gpuHooks, clips } = graphics();
      const it = table({ portrait, gpuHooks });
      const reels = Array.from({ length: open }, (_, column) =>
        it.area.reel(column),
      );
      for (const reel of reels) {
        const node = reel.attachTall(
          it.built.elements.get("host")!,
          it.built.elements.get("spin"),
        );
        reel.fadeEdges(0.4);
        node.show(playing);
        reel.roll(3, { distance: 1.5, landsAt: 20 });
      }
      const opening = openingOf(it);
      for (const [column, reel] of reels.entries()) {
        const drawn = all(reel.container).filter(
          (node) => node instanceof Mesh && node.visible,
        );
        // The clip, and the still picture beneath it.
        expect(drawn).toContain(clips[column]);
        expect(drawn.length).toBe(2);
        for (const mesh of drawn) {
          expect(lines.get(mesh)!.top).toBeCloseTo(opening.top);
          expect(lines.get(mesh)!.bottom).toBeCloseTo(opening.bottom);
          expect(lines.get(mesh)!.depth).toBeCloseTo(0.4 * opening.row);
        }
      }
    },
  );

  // A game sets the edge first, and attaches tall pictures and symbols after it.
  it("makes and uploads while the game loads, and again after lost graphics", () => {
    const { gpuHooks, clips, warmed, restore } = graphics();
    const it = table({ symbolClips: true, gpuHooks });
    const reel = it.area.reel(0);
    reel.fadeEdges(0.4);
    const meshes = () =>
      all(it.built.container).filter((node) => node instanceof Mesh);
    const before = meshes().length;
    const box = it.area.grid.cells[0]![2]!;
    // A symbol that is empty at rest has what cuts it all the same.
    reel.attachSymbol(
      { x: box.x + box.width / 2, y: box.y + box.height / 2 },
      2,
    );
    expect(meshes().length).toBe(before + 3);
    reel.attachTall(it.built.elements.get("host")!);
    expect(warmed).toContain(clips[0]!.geometry);

    restore();
    expect(warmed).toContain(clips[0]!.geometry);
  });

  it("uploads a symbol clip that a win made, after lost graphics and not in a round", () => {
    const { gpuHooks, warmed, restore } = graphics();
    const it = symbolWithClip(2, { gpuHooks, fadeFirst: true });
    expect(warmed).not.toContain(it.clip.geometry);
    restore();
    expect(warmed).toContain(it.clip.geometry);
  });

  it("measures in the reels' own coordinates, only for a game with a soft edge", () => {
    const groups = () =>
      all(it0.built.container).filter((node) => node.isRenderGroup);
    const it0 = table();
    expect(groups()).toEqual([]);
    it0.area.reel(0).fadeEdges(0.4);
    const [group] = groups();
    // The reels' element, above all that a reel draws.
    expect(all(group!)).toContain(it0.area.reel(0).container);
    expect(groups()).toHaveLength(1);
  });

  it("keeps a lifted tall picture's mesh in the layer that lifts the picture", () => {
    for (const liftedFirst of [false, true]) {
      const it0 = table();
      const reel = it0.area.reel(1);
      const node = reel.attachTall(it0.built.elements.get("host")!);
      const layer = new RenderLayer();
      it0.built.container.addChild(layer);
      const lift = () => reel.liftTall({ layer, brightness: 1 });
      if (liftedFirst) lift();
      reel.fadeEdges(0.4);
      node.show(standing);
      if (!liftedFirst) lift();
      reel.roll(3, { distance: 1.5, landsAt: 20 });
      const [mesh] = all(reel.container).filter(
        (one) => one instanceof Mesh && one.visible,
      );
      expect(mesh!.parentRenderLayer).toBe(layer);
    }
  });

  it("cuts a climbing tall picture once a press ended its pull-back", () => {
    const it0 = table();
    const reel = it0.area.reel(1);
    const node = reel.attachTall(it0.built.elements.get("host")!);
    reel.fadeEdges(0.4);
    node.show(standing);
    reel.roll(1, { distance: -0.1 });
    reel.roll(0, { distance: -1, settled: true });
    node.show({ ...standing, rise: 0.2 });
    const opening = openingOf(it0);
    const drawn = drawnMeshes(reel.container);
    expect(drawn).toHaveLength(1);
    expect(drawn[0]!.bottom).toBeCloseTo(opening.bottom);
  });

  it("reaches past the opening only as far as a symbol's clip hung at rest", () => {
    for (const hang of [0, 10]) {
      const it0 = symbolWithClip(2, { fadeFirst: true });
      const { y, height } = it0.area.grid.opening;
      // The clip's lowest point, at rest, lies this far below the opening.
      it0.clip.position.set(it0.area.grid.opening.x, y + height + hang - 9);
      const opening = openingOf(it0);
      // The reel has moved as far as its frame says.
      it0.reel.roll((0.1 * height) / 3, { distance: 0.1, landsAt: 20 });
      expect(lines.get(it0.clip)!.bottom).toBeCloseTo(
        opening.bottom + hang * 0.75,
      );
      expect(lines.get(it0.clip)!.top).toBeLessThan(opening.top - height);
    }
  });

  it.each([
    // The reels pull back first, which places every cell a row further down.
    { before: "a pull-back", pullBack: true, late: false },
    { before: "nothing to measure", pullBack: false, late: true },
  ])(
    "measures how far a clip hung at rest after $before",
    ({ pullBack, late }) => {
      const it0 = symbolWithClip(2, { fadeFirst: true });
      const { y, height } = it0.area.grid.opening;
      const row = height / 3;
      const hang = 10;
      it0.clip.position.set(it0.area.grid.opening.x, y + height + hang - 9);
      const opening = openingOf(it0);
      const holder = it0.clip.parent!;
      // A clip may come later in a spin than its reel started.
      if (late) it0.clip.removeFromParent();
      if (pullBack) it0.reel.roll(0.98 * row, { distance: -0.02 });
      it0.reel.roll(0.1 * row, { distance: 0.1, landsAt: 20 });
      if (late) {
        holder.addChild(it0.clip);
        it0.reel.roll(0.1 * row, { distance: 0.1, landsAt: 20 });
      }
      expect(lines.get(it0.clip)!.bottom).toBeCloseTo(
        opening.bottom + hang * 0.75,
      );
    },
  );

  it("cuts the bottom cell's clip at the opening in the pull-back, where it lies below", () => {
    const it0 = symbolWithClip(2, { fadeFirst: true });
    const opening = openingOf(it0);
    it0.reel.roll(0.9 * opening.row, { distance: -0.1 });
    const line = lines.get(it0.clip)!;
    expect(line.top).toBeCloseTo(opening.top);
    expect(line.bottom).toBeCloseTo(opening.bottom);
    expect(line.depth).toBeCloseTo(0.1 * opening.row);
  });

  it("leaves a picture hidden that its clip hid", () => {
    const it0 = symbolWithClip(2, { fadeFirst: true });
    const sprite = it0.sprite;
    sprite.renderable = false;
    it0.reel.roll(1, { distance: 0.05, landsAt: 20 });
    expect(sprite.renderable).toBe(false);
  });

  it("keeps a faint copy under every symbol, also what cuts it at the edge", () => {
    const { gpuHooks, restore } = graphics();
    const { scene, area, built } = table({ gpuHooks });
    const reel = area.reel(0);
    const id = [...scene.symbols.keys()][0]!;
    const row = reel.rest.height / 3;
    reel.fadeEdges(0.4);
    reel.prepareTrail?.();
    const box = area.grid.cells[0]![0]!;
    const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    reel.attachSymbol(at, 0).show(id);
    reel.attachSymbol({ x: at.x, y: at.y + row }, 1).show(id);
    const layer = all(reel.container).find(
      (node) => node instanceof RenderLayer,
    ) as RenderLayer;
    const below = () =>
      all(reel.container).filter((node) => node.parentRenderLayer === layer);
    const meshesBelow = () =>
      below().filter((node) => node instanceof Mesh && node.visible);

    reel.roll(row / 2, { distance: 2.5, trail: 0.2 });
    // The top copy passes the edge, so a mesh draws it, and it stays under.
    expect(meshesBelow().length).toBeGreaterThan(0);
    expect(drawnMeshes(reel.container).length).toBeGreaterThan(
      meshesBelow().length,
    );

    // Another symbol in the strip, lost graphics, and a layout rotated and rotated back.
    reel.attachSymbol({ x: at.x, y: at.y + row }, 1).show(id);
    restore();
    built.turn(true);
    built.turn(false);
    reel.roll(row / 4, { distance: 2.75, trail: 0.2 });
    expect(all(reel.container).filter((node) => node === layer)).toHaveLength(
      1,
    );
    const copies = below().filter((node) => node instanceof Sprite);
    expect(copies.length).toBeGreaterThanOrEqual(2);
    expect(layer.parent!.children[0]).toBe(layer);
  });

  it.each([
    ["in the lift", -0.05, { distance: -0.05, trail: 0.05 }, 0],
    ["early in the start", 0.05, { distance: 0.05, trail: 0.08 }, 0],
    ["just before the stop", -0.01, { distance: 12.99, trail: 0.32 }, 0],
    ["below the reel, moved down", 0.3, { distance: 0.3, trail: 0.2 }, 2],
  ] as const)(
    "cuts the faint copy at the opening itself %s",
    (_, y, frame, slot) => {
      const built = table();
      const { scene, area } = built;
      const reel = area.reel(0);
      reel.fadeEdges(0.4);
      // Measured once the reels are their own render group, as the shader does.
      const { top, bottom, row } = openingOf(built);
      reel.prepareTrail?.();
      const box = area.grid.cells[0]![slot]!;
      reel
        .attachSymbol(
          { x: box.x + box.width / 2, y: box.y + box.height / 2 },
          slot,
        )
        .show([...scene.symbols.keys()][0]);
      const layer = all(reel.container).find(
        (node) => node instanceof RenderLayer,
      ) as RenderLayer;

      reel.roll(y * row, { landsAt: 13, ...frame });
      const copies = all(reel.container)
        .filter(
          (node) =>
            node instanceof Mesh &&
            node.visible &&
            node.parentRenderLayer === layer,
        )
        .map((mesh) => lines.get(mesh)!);
      expect(copies).toHaveLength(1);
      expect(copies[0]!.top).toBeCloseTo(top);
      // Higher than its symbol, so it is gone that much before the lower edge.
      expect(copies[0]!.bottom).toBeCloseTo(bottom - 0.187 * row);
    },
  );

  it.each([0.3, 0.6, 0.9])(
    "keeps the faint copy no more visible than its symbol, %f rows out below",
    (out) => {
      const built = table();
      const { scene, area } = built;
      const reel = area.reel(0);
      reel.fadeEdges(0.4);
      reel.prepareTrail?.();
      const { bottom, row } = openingOf(built);
      const box = area.grid.cells[0]![2]!;
      const before = new Set(all(reel.container));
      reel
        .attachSymbol(
          { x: box.x + box.width / 2, y: box.y + box.height / 2 },
          2,
        )
        .show([...scene.symbols.keys()][0]);
      const layer = all(reel.container).find(
        (node) => node instanceof RenderLayer,
      ) as RenderLayer;
      const drawn = () =>
        all(reel.container).filter(
          (node) => !before.has(node) && node instanceof Mesh && node.visible,
        );

      reel.roll(out * row, { distance: out, landsAt: 13 });
      reel.roll(out * row, { distance: out, landsAt: 13, trail: 0.32 });
      const copy = drawn().find((mesh) => mesh.parentRenderLayer === layer)!;
      const symbol = drawn().find((mesh) => !mesh.parentRenderLayer);
      const line = lines.get(copy)!;
      // The same part of both meets its edge at the same moment and fades alike.
      expect(line.bottom).toBeCloseTo(bottom - 0.187 * row);
      if (symbol) {
        expect(lines.get(symbol)!.bottom).toBeGreaterThanOrEqual(bottom - 1e-3);
        expect(lines.get(symbol)!.depth).toBeCloseTo(line.depth);
      }

      // Far enough down that nothing of the symbol is left: nothing of the copy.
      reel.roll(3 * row, { distance: 3, landsAt: 13, trail: 0.32 });
      expect(drawn()).toEqual([]);
      const copies = all(reel.container).filter(
        (node) =>
          node instanceof Sprite &&
          node.parentRenderLayer === layer &&
          node.visible,
      );
      expect(copies).toEqual([]);
    },
  );

  it("widens the opening anew for a layout that frames the reels otherwise", () => {
    const framing = ["overlay", "frame", "frame-shadow"];
    const it0 = table({ hiddenInPortrait: framing });
    it0.area.reel(0).fadeEdges(0.4);
    const top = () =>
      all(it0.built.container).find((node) => node.mask instanceof Graphics)!
        .mask as Graphics;
    const framed = top().bounds.minY;
    it0.built.turn(true);
    expect(top().bounds.minY).toBeLessThan(framed);
  });

  it("makes no mesh in a win, and fades the glow that leaves with its winner", () => {
    const it0 = table({ glows: true });
    for (const id of ["overlay", "frame", "frame-shadow"]) {
      it0.built.elements.get(id)?.show(false);
    }
    it0.area.reel(0).fadeEdges(0.4);
    const loaded = made.count;
    const id = [...it0.scene.symbols.keys()][0]!;
    it0.area.prepareSymbolGlows?.();
    it0.area.setSymbolWin({
      sheetOpacity: 0,
      nonWinnerScale: 1,
      othersBrightness: 0.5,
      fullScale: 2,
      winners: [
        {
          reel: 0,
          row: 2,
          symbol: id,
          brightness: 1,
          glowOpacity: 1,
          scale: 2,
        },
      ],
      trackRoll: true,
    });
    it0.area.reel(0).roll(22, { distance: 0.6, landsAt: 20 });
    expect(made.count).toBe(loaded);
    const glows = all(it0.built.container).filter(
      (node) =>
        node instanceof Mesh && node.visible && node.texture.label === "glow",
    );
    expect(glows).toHaveLength(1);
  });
});

describe("a symbol that moves on its own", () => {
  /** A symbol of the first reel in this row, with everything that is drawn for it. */
  function cellOf(
    row: 0 | 1 | 2,
    zone = 0,
    symbolsRaised = 0,
    gpuHooks?: DrawnPartGpuHooks,
  ) {
    const built = table({
      symbolClips: true,
      symbolsRaised,
      ...(gpuHooks && { gpuHooks }),
    });
    const reel = built.area.reel(0);
    if (zone > 0) reel.fadeEdges(zone);
    reel.prepareTrail?.();
    const before = new Set(all(built.built.container));
    const box = built.area.grid.cells[0]![row]!;
    const symbol = reel.attachSymbol(
      { x: box.x + box.width / 2, y: box.y + box.height / 2 },
      row,
    );
    symbol.show([...built.scene.symbols.keys()][0]);
    const added = all(built.built.container).filter(
      (node) => !before.has(node),
    );
    const sprites = () =>
      added.filter(
        (node): node is Sprite => node instanceof Sprite && node.visible,
      );
    return { ...built, reel, added, sprites, cell: box.height };
  }

  it("takes its shadow and the place of its clip along, and comes back", () => {
    const { reel, added, sprites, cell } = cellOf(2);
    const at = sprites().map((sprite) => sprite.y);
    // The picture and its shadow.
    expect(at).toHaveLength(2);
    const clipPlace = added.find(
      (node) => node.constructor === Container && node.children.length === 0,
    )!;

    reel.moveSlot(2, -1.5);
    expect(sprites().map((sprite) => sprite.y)).toEqual(
      at.map((y) => y - 1.5 * cell),
    );
    expect(clipPlace.position.y).toBeCloseTo(-1.5 * cell);

    reel.moveSlot(2, 0);
    expect(sprites().map((sprite) => sprite.y)).toEqual(at);
    expect(clipPlace.position.y).toBe(0);
  });

  it("fades its clip with its shadow and its picture", () => {
    const { reel, added, sprites } = cellOf(2);
    const clipPlace = added.find(
      (node) => node.constructor === Container && node.children.length === 0,
    )!;
    reel.fadeSlot(2, 0.25);
    expect([...sprites(), clipPlace].map(({ alpha }) => alpha)).toEqual([
      0.25, 0.25, 0.25,
    ]);
  });

  it("has no faint copy while it is away from its place", () => {
    const { reel, sprites } = cellOf(1);
    reel.roll(0, { distance: 2, trail: 0.3 });
    expect(sprites()).toHaveLength(3);
    reel.moveSlot(1, -0.5);
    expect(sprites()).toHaveLength(2);
    reel.moveSlot(1, 0);
    expect(sprites()).toHaveLength(3);
  });

  it("is cut at the top of the opening while it comes from above, and no longer in place", () => {
    const built = cellOf(1, 0.4);
    const { reel } = built;
    const { top, row } = openingOf(built);
    const meshes = () => drawnMeshes(built.built.container);

    // Three rows up, it lies above the opening: nothing of it is drawn.
    reel.moveSlot(1, -3, true);
    expect(meshes()).toEqual([]);
    expect(built.sprites()).toEqual([]);

    // On its way in, the zone at the top is no deeper than the way left.
    reel.moveSlot(1, -1.1, true);
    for (const line of meshes()) expect(line.top).toBeCloseTo(top);
    expect(meshes()[0]!.depth).toBeCloseTo(0.4 * row);

    reel.moveSlot(1, -0.2, true);
    // The zone is thinner, and both pictures are still drawn, by mesh or whole.
    expect(meshes().length + built.sprites().length).toBe(2);
    for (const line of meshes()) expect(line.depth).toBeCloseTo(0.2 * row);

    reel.moveSlot(1, 0, true);
    expect(meshes()).toEqual([]);
    expect(built.sprites()).toHaveLength(2);
  });

  it("lets what hangs over the opening at rest come in with its landing", () => {
    const built = cellOf(0, 0.4, 20);
    const { reel } = built;
    const { top } = openingOf(built);
    // How high each picture reaches at rest.
    const reaches = built
      .sprites()
      .map((sprite) =>
        heightInGroup(
          sprite.parent!,
          sprite.y + sprite.bounds.minY * sprite.scale.y,
        ),
      );
    const over = top - Math.min(...reaches);
    expect(over).toBeGreaterThan(1);
    const highest = () =>
      Math.min(...drawnMeshes(built.built.container).map((line) => line.top));

    reel.moveSlot(0, -0.5, true);
    expect(highest()).toBeCloseTo(top);
    reel.moveSlot(0, -0.2, true);
    expect(highest()).toBeCloseTo(top - over / 2);
    // Almost in place, almost nothing of it is still missing.
    reel.moveSlot(0, -0.004, true);
    expect(highest()).toBeCloseTo(top - over * 0.99);
  });

  it("stays on its way when the graphics are lost and restored", () => {
    const { gpuHooks, restore } = graphics();
    const built = cellOf(1, 0.4, 0, gpuHooks);
    built.reel.moveSlot(1, -1.1, true);
    const drawn = () => ({
      lines: drawnMeshes(built.built.container).map((line) => ({ ...line })),
      places: built.sprites().map(({ y }) => y),
    });
    const before = drawn();
    expect(before.lines.length).toBeGreaterThan(0);
    restore();
    expect(drawn()).toEqual(before);
    built.reel.moveSlot(1, 0, true);
    expect(drawnMeshes(built.built.container)).toEqual([]);
    expect(built.sprites()).toHaveLength(2);
  });

  it("is not cut where it only sinks from one row of the opening to the next", () => {
    const built = cellOf(1, 0.4);
    built.reel.moveSlot(1, -1);
    expect(drawnMeshes(built.built.container)).toEqual([]);
    expect(built.sprites()).toHaveLength(2);
  });
});
