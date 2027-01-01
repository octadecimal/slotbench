// What the stage cuts at a soft edge, with meshes that need no screen.
import wholeGame from "@slotbench/scene/fixtures/whole-game.json" with { type: "json" };
import {
  Container,
  Mesh,
  MeshGeometry,
  Sprite,
  Texture,
  TextureSource,
} from "pixi.js";
import { describe, expect, it, vi } from "vitest";
import { readScene } from "../../scene/index.ts";
import { buildScene } from "./build-scene.ts";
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
    return { mesh, shade: { set } };
  };
  return {
    ...actual,
    createEdgeCut: (sprite: Sprite) => actual.createEdgeCut(sprite, plain),
  };
});

function table() {
  const scene = readScene(wholeGame);
  const textures = new Map<string, Texture>();
  const layouts = [
    scene,
    scene.portrait!,
    ...[...scene.looks!.values()].flatMap(({ landscape, portrait }) => [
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
    scene,
    textures,
    () => {},
    undefined,
    false,
    scene.id,
    () => undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    () => pixels,
  );
  const area = built.elements.get("reels")!;
  return { scene, built, area };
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
});
