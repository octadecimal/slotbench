// What the stage cuts at a soft edge, with meshes that need no screen.
import type { MotionDocument } from "@slotbench/motion";
import wholeGame from "@slotbench/scene/fixtures/whole-game.json" with { type: "json" };
import {
  Container,
  Mesh,
  Matrix,
  MeshGeometry,
  Shader,
  Sprite,
  Texture,
  TextureSource,
} from "pixi.js";
import { describe, expect, it, vi } from "vitest";
import { readScene } from "../../scene/index.ts";
import { extractClipFacts } from "../../motion/index.ts";
import { buildScene } from "./build-scene.ts";
import type { DrawnPartGpuHooks } from "./drawn-part.ts";
import { heightInGroup } from "./edge-fade.ts";
import type * as EdgeFade from "./edge-fade.ts";

/** The lines that each stand-in mesh was last cut at. */
const lines = vi.hoisted(
  () => new Map<unknown, { top: number; bottom: number; depth: number }>(),
);

vi.mock("./edge-fade.ts", async (original) => {
  const actual = await original<typeof EdgeFade>();
  const plain = (texture: Texture) => {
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
}

function table({ portrait = false, symbolClips, gpuHooks }: Options = {}) {
  const read = readScene(wholeGame);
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
    whole,
    textures,
    () => {},
    undefined,
    portrait,
    whole.id,
    () => undefined,
    gpuHooks,
    undefined,
    undefined,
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
function symbolWithClip(row: 1 | 2, options: Options = {}) {
  const it = table({ ...options, symbolClips: true });
  const box = it.area.grid.cells[0]![row]!;
  const reel = it.area.reel(0);
  const before = new Set(all(it.built.container));
  reel
    .attachSymbol({ x: box.x + box.width / 2, y: box.y + box.height / 2 }, row)
    .show([...it.scene.symbols.keys()][0]);
  const added = all(it.built.container).filter((node) => !before.has(node));
  const sprite = added.find(
    (node) => node instanceof Sprite && node.parent!.children.length > 2,
  )!;
  const clip = clipMesh();
  sprite.parent!.children[1]!.addChild(clip);
  return { ...it, reel, added, clip };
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

  it("uploads the clips' geometry again after lost graphics, before the next round", () => {
    const { gpuHooks, clips, warmed, restore } = graphics();
    const it = symbolWithClip(2, { gpuHooks });
    const other = it.area.reel(1);
    other.attachTall(it.built.elements.get("host")!);
    other.fadeEdges(0.4);
    it.reel.fadeEdges(0.4);
    // The open reel's clip is made and uploaded while the game loads.
    expect(warmed).toContain(clips[0]!.geometry);
    // A symbol's clip may be made in a round, where warming it would make a texture.
    expect(warmed).not.toContain(it.clip.geometry);

    restore();
    expect(warmed).toContain(clips[0]!.geometry);
    expect(warmed).toContain(it.clip.geometry);
  });
});
