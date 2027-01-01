import {
  Container,
  Mesh,
  MeshGeometry,
  Rectangle,
  Sprite,
  Texture,
} from "pixi.js";
import { describe, expect, it } from "vitest";
import { createEdgeCut } from "./edge-fade.ts";

/** Stands in for the shade, whose shader needs a screen. */
const plain = {
  picture: (texture: Texture) =>
    new Mesh({
      geometry: new MeshGeometry({
        positions: new Float32Array(8),
        uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
        indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      }),
      texture,
    }),
};

/** A picture 100 high with its top at `y`, cut at a zone 20 deep inside 0 to 300. */
function cut(y: number) {
  const parent = new Container();
  const texture = new Texture({
    source: Texture.WHITE.source,
    frame: new Rectangle(0, 0, 10, 100),
  });
  const sprite = new Sprite({ texture, anchor: 0, tint: 0x336699 });
  sprite.position.set(5, y);
  sprite.alpha = 0.5;
  parent.addChild(sprite);
  const edge = createEdgeCut(sprite, plain);
  edge.cut(0, 300, 20);
  const mesh = parent.children[1] as Mesh;
  return { sprite, texture, mesh, edge };
}

describe("the soft edge of a reel", () => {
  it("leaves a picture clear of both zones to its sprite", () => {
    const { sprite, mesh } = cut(100);
    expect(sprite.visible).toBe(true);
    expect(mesh.visible).toBe(false);
  });

  for (const [name, y] of [
    ["top", -30],
    ["bottom", 230],
  ] as const) {
    it(`draws a picture in the ${name} zone by a mesh that looks like it`, () => {
      const { sprite, texture, mesh } = cut(y);
      expect(sprite.visible).toBe(false);
      expect(mesh.visible).toBe(true);
      expect(mesh.texture).toBe(texture);
      expect([mesh.x, mesh.y, mesh.alpha, mesh.tint]).toEqual([
        5,
        y,
        0.5,
        0x336699,
      ]);
      // Adding 0 makes a -0 into 0.
      expect([...mesh.geometry.positions].map((at) => at + 0)).toEqual([
        0, 0, 10, 0, 10, 100, 0, 100,
      ]);
    });
  }

  it("draws nothing of a picture outside the opening", () => {
    const { sprite, mesh } = cut(-120);
    expect(sprite.visible).toBe(false);
    expect(mesh.visible).toBe(false);
  });

  it("leaves a hidden picture hidden, and hides its mesh again", () => {
    const { sprite, mesh, edge } = cut(-30);
    edge.whole();
    expect(mesh.visible).toBe(false);
    sprite.visible = false;
    edge.cut(0, 300, 20);
    expect(mesh.visible).toBe(false);
  });
});
